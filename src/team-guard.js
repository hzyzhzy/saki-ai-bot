/**
 * 团队失败回合看守（2026-12-17）
 *   · 每 60 秒扫一遍活跃的 AgentTeams 团队（<rootDir>/私聊/<QQ>/.agent-teams/<team>/team.json）；
 *   · 发现成员任务 status=failed（例如子智能体这一轮 TRANSPORT 断流）⇒ 自动给队长会话发一条系统提示，
 *     要求它用 agent_teams_reassign_task 重新派活重试并回复客户；
 *   · 同一失败任务 10 分钟内不重复催；每条任务最多自动催 10 次；记录落盘在 state/accounts/<号>/team-guard.json。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { stateDir } from './config.js';
import { log } from './log.js';
import { resolveDshBase } from './dsh-base.js';
import { discoverDshSessionCookie } from './dsh-client.js';

const FILE = String(process.env.QQBOT_TEAM_GUARD_FILE ?? '').trim()
  || path.join(stateDir(), 'team-guard.json');
const RETRY_GAP_MS = 10 * 60 * 1000;
const MAX_NUDGES = 10;

let checks = {};
try {
  const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  if (j && typeof j.checks === 'object' && j.checks) checks = j.checks;
} catch {}

function save() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = `${FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ checks }, null, 2), 'utf8');
    fs.renameSync(tmp, FILE);
  } catch (e) {
    log.debug(`[团队看守] 写盘失败：${e.message}`);
  }
}

let cookieCache = { base: '', value: '', at: 0 };
async function getCookie(base) {
  if (cookieCache.base === base && cookieCache.value && Date.now() - cookieCache.at < 50 * 60 * 1000) return cookieCache.value;
  const c = await discoverDshSessionCookie(base);
  if (c) cookieCache = { base, value: c, at: Date.now() };
  return c;
}

async function rpc(endpoint, args = {}, { timeoutMs = 20000 } = {}) {
  const base = resolveDshBase();
  const cookie = await getCookie(base);
  if (!cookie) throw new Error('拿不到 DSH 会话 Cookie');
  const body = { type: 'client-request', rpcId: randomUUID(), method: endpoint, payload: { args: args ?? {} } };
  const res = await fetch(`${base}/api/${endpoint}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(Math.max(1000, Number(timeoutMs) || 20000)),
  });
  if (!res.ok) {
    if (res.status === 401) cookieCache = { base: '', value: '', at: 0 };
    throw new Error(`HTTP ${res.status}`);
  }
  const j = await res.json();
  const r = j?.result;
  if (!r) throw new Error('响应里没有 result');
  if (!r.ok) throw new Error(`${r.error?.code || endpoint}: ${r.error?.message || 'RPC 失败'}`);
  return r.value;
}

export async function scanOnce() {
  const root = String((await import('./private-work.js')).rootDir?.() || '').trim();
  if (!root) return;
  const dmRoot = path.join(root, '私聊');
  let uids = [];
  try {
    uids = fs.readdirSync(dmRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return;
  }
  const activeKeys = new Set();
  let dirty = false;
  for (const uid of uids) {
    const baseDir = path.join(dmRoot, uid, '.agent-teams');
    let teams = [];
    try {
      teams = fs.readdirSync(baseDir, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== 'archive').map((d) => d.name);
    } catch {
      continue;
    }
    for (const tn of teams) {
      let team;
      try {
        team = JSON.parse(fs.readFileSync(path.join(baseDir, tn, 'team.json'), 'utf8'));
      } catch {
        continue;
      }
      const sid = String(team?.captainSessionId ?? '').trim();
      if (!sid) continue;
      const tasks = Array.isArray(team?.tasks) ? team.tasks : [];
      // 同一任务只按「团队:任务」记账（不再把 updatedAt 混进 key —— 真实插件每次失败/重试都会改它，
      // 旧写法会让冷却和 10 次上限形同虚设、checks 无限增长）。任务不再是 failed 的键会被清掉。
      const failed = tasks.filter((t) => t && String(t.status || '') === 'failed' && t.id);
      for (const t of failed) activeKeys.add(`${String(team.id || tn)}:${String(t.id)}`);
      // 团队被停止/停在草案（插件不会调度）⇒ 不催办
      if (team?.halted === true || team?.phase === 'staged' || team?.phase === 'completed' || team?.phase === 'archived') continue;
      const now = Date.now();
      const due = [];
      for (const t of failed) {
        const key = `${String(team.id || tn)}:${String(t.id)}`;
        const rec = checks[key] && typeof checks[key] === 'object' ? checks[key] : { count: 0, lastAt: 0 };
        if (Number(rec.count) >= MAX_NUDGES) continue;
        if (Number(rec.count) > 0 && now - (Number(rec.lastAt) || 0) < RETRY_GAP_MS) continue;
        due.push({ key, t, rec });
      }
      if (!due.length) continue;
      // 同一团队一次扫描只发一条合并催办（3 个任务失败不再排 3 条 prompt 进队长会话）
      for (const d of due) {
        d.rec.count = Number(d.rec.count || 0) + 1;
        d.rec.lastAt = now;
        checks[d.key] = d.rec;
      }
      dirty = true;
      save();
      const lines = due.map(({ t, rec }) => `- 成员 ${t.assignee || ''} 的任务 ${t.id}「${String(t.subject || '').slice(0, 80)}」这一轮失败了（${String(t.output || 'error').slice(0, 160)}）[第 ${rec.count} 次催办]`);
      const prompt = `【自动看守】以下团队成员任务这一轮失败了：\n${lines.join('\n')}\n请立刻用 agent_teams_reassign_task 把这些任务重新派给成员重试（不要放弃、不要空着）；同一任务若连续失败多次就改派别的成员或自己接手；完成后更新任务状态并回复客户。`;
      try {
        await rpc('session/prompt', {
          request: { requestId: randomUUID(), sessionId: sid, mode: 'queue', content: [{ type: 'text', text: prompt }] },
        });
        log.warn(`[团队看守] 团队 ${team.name || team.id || tn} 有 ${due.length} 个失败任务 ⇒ 已合并成一条催队长重试（${due.map((d) => `${d.t.id}#${d.rec.count}`).join(',')}）`);
      } catch (e) {
        for (const d of due) {
          d.rec.count = Math.max(0, Number(d.rec.count || 0) - 1);
        }
        save();
        log.warn(`[团队看守] 催队长重试失败（${team.name || tn}）：${e.message}`);
      }
    }
  }
  // 清理已不再失败/已不存在的旧键（含旧格式带 updatedAt 的残留键）
  for (const k of Object.keys(checks)) {
    if (!activeKeys.has(k)) {
      delete checks[k];
      dirty = true;
    }
  }
  if (dirty) save();
}

let timer = null;
let firstTimer = null;
let inFlight = false;
export function startTeamGuard() {
  if (timer) clearInterval(timer);
  if (firstTimer) clearTimeout(firstTimer);
  const run = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      await scanOnce();
    } catch (e) {
      log.warn(`[团队看守] 巡检出错：${e.message}`);
    } finally {
      inFlight = false;
    }
  };
  firstTimer = setTimeout(() => void run(), 25000);
  firstTimer.unref?.();
  timer = setInterval(() => void run(), 60 * 1000);
  timer.unref?.();
  log.info('[团队看守] 已启动：每 60 秒扫活跃团队，失败成员任务自动催队长重试（同任务 10 分钟一次，最多 10 次）');
}
