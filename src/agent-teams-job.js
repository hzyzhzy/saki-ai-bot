/**
 * AgentTeams 接单执行器（DSH 0.3.0）—— private-work.js 的 startJob 通过 runAgentOnce 调到这里。
 *
 * 2026-12-17 改：回话 = shadow-chat.js 那条影子会话（每客户一条）；
 * 干活 = 这里：每客户一条独立的工作团队会话（DSH 0.3，cwd 还是同一个客户工作区），
 * 提示词要求它用 AgentTeams 插件当队长拆活、派成员、汇总。
 * 契约和旧 agent-bridge.runTask 一样：返回 { promise, kill }，
 * promise 解析成 { code, killed, stdout, sessionId }。
 *
 * DSH 地址：QQBOT_DSH_BASE，默认 http://127.0.0.1:10726。
 * 会话映射落盘在 state/teams-sessions.json（可按 QQBOT_TEAMS_SESSIONS_FILE 覆盖）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { log } from './log.js';
import { resolveDshBase } from './dsh-base.js';
import { stateDir } from './config.js';
import { discoverDshSessionCookie } from './dsh-client.js';
import { ensureShadowSession } from './shadow-chat.js';

/** 工作模式专用的 DSH agent preset（和影子会话同一个）。 */
const WORK_PRESET = 'guyu-work';

function dshBase() {
  return resolveDshBase();
}

const SESSIONS_FILE = String(process.env.QQBOT_TEAMS_SESSIONS_FILE ?? '').trim()
  || path.join(stateDir(), 'teams-sessions.json');

function loadSessions() {
  try {
    const j = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'));
    return j && typeof j === 'object' && j.sessions && typeof j.sessions === 'object' ? j.sessions : {};
  } catch {
    return {};
  }
}

function saveSession(key, sid) {
  try {
    const o = loadSessions();
    // 记下 preset：只有 guyu-work 的会话才复用（旧口吻的丢掉重建）
    o[String(key)] = { sessionId: String(sid), preset: WORK_PRESET };
    fs.mkdirSync(path.dirname(SESSIONS_FILE), { recursive: true });
    const tmp = `${SESSIONS_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ sessions: o }, null, 2), 'utf8');
    fs.renameSync(tmp, SESSIONS_FILE);
  } catch (e) {
    log.debug(`[工作团队] 会话映射落盘失败：${e.message}`);
  }
}

let cookieCache = { base: '', value: '', at: 0 };

async function getCookie(base) {
  if (cookieCache.base === base && cookieCache.value && Date.now() - cookieCache.at < 50 * 60 * 1000) {
    return cookieCache.value;
  }
  try {
    const c = await discoverDshSessionCookie(base);
    if (!c) return null;
    cookieCache = { base, value: c, at: Date.now() };
    return c;
  } catch (e) {
    log.debug(`[工作团队] 铸 Cookie 失败：${e.message}`);
    return null;
  }
}

/** 0.3 的一元 RPC：POST /api/<endpoint>，body = client-request。 */
async function rpc(endpoint, args = {}, { timeoutMs = 60000 } = {}) {
  const base = dshBase();
  const cookie = await getCookie(base);
  if (!cookie) throw new Error('拿不到 DSH 0.3 的会话 Cookie（DSH 没起？）');
  const rpcId = randomUUID();
  const body = { type: 'client-request', rpcId, method: endpoint, payload: { args: args ?? {} } };
  const res = await fetch(`${base}/api/${endpoint}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(Math.max(1000, Number(timeoutMs) || 60000)),
  });
  if (!res.ok) {
    if (res.status === 401) cookieCache = { base: '', value: '', at: 0 };
    throw new Error(`${endpoint}: HTTP ${res.status}`);
  }
  const j = await res.json();
  const r = j?.result;
  if (!r) throw new Error(`${endpoint}: 响应里没有 result`);
  if (!r.ok) {
    const e = r.error || {};
    throw new Error(`${e.code || endpoint}: ${e.message || 'RPC 失败'}`);
  }
  return r.value;
}

/** 追加在派活提示词后面的团队要求（队长协议由 AgentTeams 插件自己注入，这里只说要干什么）。 */
const TEAMS_RULES = [
  '',
  '## 这一单用 AgentTeams 组织团队来做（强制）',
  '这个 DSH 加载了 AgentTeams 插件，工具是 agent_teams_*（create / add_member / create_task / status 等）。你是队长。',
  '1. 先用 agent_teams_status 看这个工作区里有没有正在进行的团队；有就接着用，不要重复建。',
  '2. 没有就 agent_teams_create：把成员计划和任务依赖图一起传进去，并传 approval: "automatic"。',
  '   不要停在草案等确认（客户在等）；如果建出来仍停在草案，立刻用 agent_teams_approve 确认启动。',
  '   成员数按活的大小来（简单活 1~2 个，复杂活 2~4 个，最多 8 个）；每个任务写清 objective / acceptance，',
  '   实现/修复类还要 inScope、verify。',
  '3. 成员在同一个工作区里干活，产物放工作区根目录（或 产物/）；别改工作区以外的文件。',
  '4. 派完任务就结束这一轮，不要原地等 —— 成员汇报会自动叫醒你；客户在 QQ 上发话也会叫醒你。',
  '   被叫醒时先 agent_teams_status 看一眼进度；全部任务结束后核对产物、归档团队，并说清楚做完了什么。',
  '5. 你是队长，也是 QQ 上回客户的那个人：客户问进度就现查 agent_teams_status + 工作区里刚改过的文件，别凭印象说。',
  '   客户想看当前效果时，可以用无头浏览器给产物截图（命令见工作区 AGENTS.md 的「要现在的页面的图时」）。',
].join('\n');

/** 扫 <cwd>/.agent-teams/<teamId>/team.json（含 archive/ 下已归档的团队）。 */
function scanTeams(cwd) {
  const root = path.join(cwd, '.agent-teams');
  const out = [];
  const collect = (dir) => {
    let names = [];
    try {
      names = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    } catch {
      return;
    }
    for (const name of names) {
      if (name === 'archive' || name === 'inbox') continue;
      const f = path.join(dir, name, 'team.json');
      try {
        const st = fs.statSync(f);
        const j = JSON.parse(fs.readFileSync(f, 'utf8'));
        out.push({ ...j, id: String(j.id || name), _mtime: st.mtimeMs });
      } catch {}
    }
  };
  collect(root);
  collect(path.join(root, 'archive'));
  return out;
}

const TERMINAL_TASK = new Set(['completed', 'failed', 'cancelled']);
function teamSettled(t) {
  return !!t && t.phase !== 'staged' && Array.isArray(t.tasks) && t.tasks.length > 0
    && t.tasks.every((x) => TERMINAL_TASK.has(String(x?.status)));
}

/** 拿/建这个工作区的「工作团队」会话（每客户一条，复用）。 */
async function ensureWorkSession(cwd) {
  const key = path.resolve(cwd).toLowerCase();
  // ⚠️ 2026-12-17：客户目录（agentwork/私聊/<QQ>）的工作会话 = 那条影子会话（队长会话）
  //   优先拿影子会话的 id —— 于是「回话」「指挥队员」就是同一条会话（联系紧密）✓
  const base = path.basename(path.resolve(cwd));
  if (/^\d{5,12}$/.test(base)) {
    try {
      const sid = await ensureShadowSession(`私聊${base}`, cwd);
      if (sid) {
        saveSession(key, sid);
        return String(sid);
      }
    } catch (e) {
      log.warn(`[工作团队] 拿影子会话失败（${e.message}）⇒ 退下另建工作会话`);
    }
  }
  const saved = loadSessions()[key];
  const savedId = saved && typeof saved === 'object' ? String(saved.sessionId || '') : String(saved || '');
  const savedPreset = saved && typeof saved === 'object' ? String(saved.preset || '') : '';
  if (savedId && savedPreset === WORK_PRESET) {
    try {
      await rpc('session/state', { request: { sessionId: savedId } }, { timeoutMs: 15000 });
      return savedId;
    } catch (e) {
      log.info(`[工作团队] 上次的会话用不了了（${e.message}）⇒ 重建一个`);
    }
  }
  const v = await rpc('session/create', { request: { cwd: String(cwd), agentPreset: WORK_PRESET } }, { timeoutMs: 20000 });
  const sid = String(v?.sessionId ?? '');
  if (!sid) throw new Error('session/create 没回 sessionId');
  try {
    await rpc('session/rename', { request: { sessionId: sid, title: `工作团队｜${path.basename(path.resolve(cwd))}` } }, { timeoutMs: 10000 });
  } catch {}
  // 2026-12-17：Windows 沙盒在 C:\Temp 的 ACL 授权会失败（Win32 5）⇒ 统一用 full-access（approval never）
  try {
    await rpc('permissionPresets/set', { request: { sessionId: sid, preset: 'danger-full-access' } }, { timeoutMs: 15000 });
  } catch {}
  saveSession(key, sid);
  log.info(`[工作团队] 建了会话 ${sid}（0.3，工作区 ${cwd}）`);
  return sid;
}

/** 起一次 AgentTeams 派活。返回 { promise, kill }（和旧 agent-bridge.runTask 同契约）。 */
export function runTeamsJob(prompt, hooks = {}) {
  const cwd = String(hooks.cwd ?? '').trim();
  const timeoutMs = Math.max(60000, Number(hooks.timeoutMs) || 900000);
  // 测试隔离：套件设了 QQBOT_DUAL_CHAT=off（不连真 DSH）——这里也不许去起真会话 ✗
  if (process.env.QQBOT_DUAL_CHAT === 'off') {
    return {
      promise: Promise.resolve({ code: 1, killed: false, stdout: '测试隔离：QQBOT_DUAL_CHAT=off，不连 DSH 0.3', sessionId: '' }),
      kill() {},
    };
  }
  let sid = '';
  let recId = '';
  let jobEpoch = '';
  const startedMs = Date.now();
  let cancelled = false;
  let killCalled = false;

  const rawPromise = (async () => {
    try {
      sid = await ensureWorkSession(cwd);
      try { hooks.onSetup?.({ sessionId: sid }); } catch {}
      try {
        const wt = await import('./work-team-tasks.js');
        recId = wt.start({
          task: `【开工】${String(hooks.taskTitle ?? '').trim() || '帮忙做一件事'}`,
          by: String(hooks.uid ?? ''),
          byName: String(hooks.custName ?? '私聊'),
          sessionId: sid,
        });
        jobEpoch = wt.epochOf?.(recId) || '';
      } catch {}

      // 这一轮开始前的光标 + 团队快照（只认这一轮之后的变动）
      let afterSeq;
      try {
        const st = await rpc('session/state', { request: { sessionId: sid } }, { timeoutMs: 15000 });
        afterSeq = Number(st?.cursor ?? 0);
      } catch {}
      const beforeTeams = new Map(scanTeams(cwd).map((t) => [t.id, t._mtime]));

      await rpc(
        'session/prompt',
        { request: { requestId: randomUUID(), sessionId: sid, mode: 'queue', content: [{ type: 'text', text: `${String(prompt ?? '')}\n\n${TEAMS_RULES}` }] } },
        { timeoutMs: 30000 },
      );
      log.info(`[工作团队] 开跑：${sid}（超时 ${Math.round(timeoutMs / 60000)} 分钟）`);

      const deadline = Date.now() + timeoutMs;
      let lastText = '';
      // 空闲按墙钟计（30 秒）：会话 idle 瞬间返回时连数两次会在毫秒级误判「这一轮结束」
      const IDLE_SETTLE_MS = 30000;
      let idleSince = 0;
      let stagedNudges = 0;

      for (;;) {
        if (cancelled) return { code: 0, killed: true, stdout: lastText, sessionId: sid };
        if (Date.now() > deadline) {
          log.warn(`[工作团队] 超时 ${Math.round(timeoutMs / 60000)} 分钟 ⇒ 取消这一轮（${sid}）`);
          try { await rpc('session/cancel', { request: { sessionId: sid } }, { timeoutMs: 15000 }); } catch {}
          return { code: 0, killed: true, stdout: lastText, sessionId: sid };
        }
        let w = null;
        for (let wt = 0; wt < 3 && !w; wt++) {
          try {
            w = await rpc(
              'session/wait',
              { request: { sessionId: sid, ...(afterSeq !== undefined ? { afterSeq } : {}), timeoutMs: 8000, maxMessages: 50 } },
              { timeoutMs: 25000 },
            );
          } catch (e) {
            if (cancelled) return { code: 0, killed: true, stdout: lastText, sessionId: sid };
            if (wt >= 2) throw e;
            log.warn(`[工作团队] session/wait 瞬时失败（${e.message}）⇒ 续等重试 ${wt + 1}/2`);
            await new Promise((res) => setTimeout(res, 1000 * (wt + 1)));
          }
        }
        const recs = w?.output?.records || [];
        for (const r of recs) {
          const ev = r?.event ?? r;
          if (ev?.type !== 'assistant/message') continue;
          const content = ev?.data?.message?.content;
          const t = Array.isArray(content)
            ? content.filter((c) => c?.type === 'text').map((c) => String(c?.text ?? '')).join('').trim()
            : '';
          if (t) lastText = t;
        }
        const st = w?.state || {};
        afterSeq = Number(st.cursor ?? afterSeq ?? 0);
        const pending = Array.isArray(st.pendingInput) ? st.pendingInput.length : 0;
        const queued = Array.isArray(st.queue) ? st.queue.length : 0;
        const active = st.running === true || queued > 0 || pending > 0;

        const nowTeams = scanTeams(cwd);
        const changed = nowTeams.filter((t) => !beforeTeams.has(t.id) || beforeTeams.get(t.id) !== t._mtime);
        const staged = changed.filter((t) => t.phase === 'staged' && !teamSettled(t));
        const inFlight = changed.filter((t) => !teamSettled(t) && t.phase !== 'staged');
        const finished = changed.filter((t) => teamSettled(t));
        // 本轮开始前就存在的未终态团队（复用旧团队 / 被叫醒继续干）也算在跑，不再只看 mtime 变了的；
        // halted / 无任务的空团队不算（否则会死等到 deadline）。
        const activeTeams = nowTeams.filter((t) => !teamSettled(t) && t.phase !== 'staged' && t?.halted !== true && Array.isArray(t.tasks) && t.tasks.length > 0);

        if (!active) {
          if (staged.length && stagedNudges < 3) {
            // 团队停在草案（没自动批准）⇒ 催它自己确认启动
            stagedNudges++;
            log.warn(`[工作团队] 团队停在草案（${staged.map((t) => t.id).join(',')}）⇒ 催队长确认启动（第 ${stagedNudges} 次）`);
            try {
              const nudgeText = '刚才的团队还在草案（staged）。请立刻用 agent_teams_approve 确认启动（或重新 agent_teams_create 并传 approval: "automatic"），然后等成员做完、核对产物。';
              await rpc(
                'session/prompt',
                { request: { requestId: randomUUID(), sessionId: sid, mode: 'queue', content: [{ type: 'text', text: nudgeText }] } },
                { timeoutMs: 30000 },
              );
            } catch {}
            idleSince = 0;
            continue;
          }
          if (inFlight.length || activeTeams.length) {
            // 团队还在跑（成员在干活）⇒ 队长会话可能闲着，等团队成员完成
            idleSince = 0;
            continue;
          }
          if (finished.length) {
            log.info(`[工作团队] 团队任务都到终态了（${finished.map((t) => t.id).join(',')}）⇒ 这一轮算完`);
            return { code: 0, killed: false, stdout: lastText, sessionId: sid };
          }
          // 没有团队变动、会话也闲着 —— 必须连续空闲 30 秒才收尾（队长可能只是先回句话、马上建团队）
          if (!idleSince) idleSince = Date.now();
          if (Date.now() - idleSince >= IDLE_SETTLE_MS) {
            log.info(`[工作团队] 会话空闲、没见到团队 ⇒ 这一轮就按它的最后一句收尾（${sid}）${lastText ? '' : '（无正文，按正常收尾，不当作崩溃）'}`);
            // 队长只调了工具没输出正文不是崩溃：不再返回 code 1 触发 startJob 无限重开
            return { code: 0, killed: false, stdout: lastText, sessionId: sid };
          }
        } else {
          idleSince = 0;
        }
      }
    } catch (e) {
      return { code: 1, killed: false, stdout: String(e?.message || e), sessionId: sid };
    }
  })();

  const promise = rawPromise.then(async (res) => {
    try {
      if (recId) {
        const wt = await import('./work-team-tasks.js');
        let arts = [];
        try {
          const outDir = path.join(cwd, '产物');
          for (const f of fs.readdirSync(outDir)) {
            try {
              const st = fs.statSync(path.join(outDir, f));
              if (st.isFile() && st.mtimeMs >= startedMs - 5000) arts.push({ name: f, size: st.size });
            } catch {}
          }
        } catch {}
        wt.finish(recId, {
          status: res?.code === 0 && !res?.killed ? 'done' : res?.killed ? 'killed' : 'failed',
          text: String(res?.stdout ?? ''),
          arts,
          sessionId: res?.sessionId || sid || '',
          ...(jobEpoch ? { epoch: jobEpoch } : {}),
        });
      }
    } catch {}
    return res;
  });

  const kill = () => {
    if (killCalled) return;
    killCalled = true;
    cancelled = true;
    if (sid) {
      rpc('session/cancel', { request: { sessionId: sid } }, { timeoutMs: 8000 }).catch(() => {});
    }
  };
  return { promise, kill };
}
