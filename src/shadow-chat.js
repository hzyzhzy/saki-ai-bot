/**
 * 影子模式（shadow）—— 私聊工作号专用：把客户这句话喂给 **DSH 0.3.0** 的一个真会话，
 * 拿到它这一轮说的第一段话返回给调用方（调用方决定发不发）。
 *
 * ⚠️⚠️ 2026-12-17 改（用户：「**影子连新的 dsh 0.3.0 实例**」）——
 *   以前走的是 0.1.5 那套 `@deepseek-ai/dsh-host-apiproxy` 的
 *   `POST /api/session.create` + `/api/events.mux` 长连接；0.3.0 换成了
 *   typert API Gateway：
 *     · 请求：`POST /api/<namespace>/<method>`，body = `{ type:'client-request', rpcId, method, payload:{ args } }`
 *     · 鉴权：同一份 `~/.dsh/.credentials.yaml` 的浏览器会话签名密钥离线铸造 Cookie（不变）✓
 *     · 回复：用一元 `session/wait` 直接取 `assistant/message` 记录（不再维护事件流 mux）✓
 *   旧协议的那个客户端实测对 10726 报 `HTTP 404`（`workspace/list`），所以整段换掉。
 *
 * 设计约束（和以前一样）：
 *   1. **只返回文本**，绝不发送 —— 发不发是调用方（dual-chat / private-work）的事；
 *   2. **每个客户一个会话**（`key = 私聊<QQ>`），落盘在 `state/shadow-sessions.json`；
 *      ⚠️ 旧文件里存的是 0.1.5 的会话 id，0.3 里查不到 ⇒ 校验失败后自动丢掉重建 ✓
 *   3. **失败一律降级**（返回 `{ ok:false }`），绝不影响 bot 自己回话那条路 ✓
 *
 * 底层 DSH 地址：`QQBOT_DSH_BASE` 环境变量，默认 `http://127.0.0.1:10726`（0.3.0 的 web 实例）。
 */
import { log } from './log.js';
import { resolveDshBase } from './dsh-base.js';
import { config, stateDir } from './config.js';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { discoverDshSessionCookie } from './dsh-client.js';

/** 工作模式专用的 DSH agent preset（2026-12-17 新建，见 ~/.dsh/profiles/0.3.0-rc.2/cordis.patch.yml）。 */
export const WORK_PRESET = 'guyu-work';

/** 会话落盘（重启后接着用）。文件形如 `{ sessions:{key:sid}, presets:{key:presetId} }`。 */
const SESSIONS_FILE = path.join(stateDir(), 'shadow-sessions.json');

function loadSavedFile() {
  try {
    const j = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'));
    return {
      sessions: j && typeof j === 'object' && j.sessions && typeof j.sessions === 'object' ? j.sessions : {},
      presets: j && typeof j === 'object' && j.presets && typeof j.presets === 'object' ? j.presets : {},
    };
  } catch {
    return { sessions: {}, presets: {} };
  }
}

function loadSavedSessions() {
  return loadSavedFile().sessions;
}

function savedPresetOf(key) {
  return String(loadSavedFile().presets[String(key)] ?? '');
}

function writeSavedFile(obj) {
  try {
    fs.mkdirSync(path.dirname(SESSIONS_FILE), { recursive: true });
    const tmp = `${SESSIONS_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ sessions: obj?.sessions ?? {}, presets: obj?.presets ?? {} }, null, 2), 'utf8');
    fs.renameSync(tmp, SESSIONS_FILE);
  } catch (e) {
    log.debug(`[影子] 会话落盘失败：${e.message}`);
  }
}

function saveSavedSession(key, sid) {
  const cur = loadSavedFile();
  cur.sessions[String(key)] = String(sid);
  cur.presets[String(key)] = WORK_PRESET;
  writeSavedFile(cur);
}

function dropSavedSession(key) {
  const cur = loadSavedFile();
  delete cur.sessions[String(key)];
  delete cur.presets[String(key)];
  writeSavedFile(cur);
}

/** DSH 0.3 的 web 实例地址（默认 10726）。 */
function dshBase() {
  return resolveDshBase();
}

/**
 * bot 配置里的 provider → DSH 0.3 的 provider id。
 * ⚠️ 0.3 里中转站的 id 是 `chihaya2`（不再是 0.1.5 的 `chihaya`）；本地 Qwen4 是 `qwen4`。
 */
const PROVIDER_BY_HOST = [
  ['example', 'chihaya2'],
  ['generativelanguage', 'google'],
  ['googleapis', 'google'],
  ['api.deepseek.com', 'deepseek-official'],
  ['127.0.0.1:8080', 'qwen4'],
  ['127.0.0.1:18084', 'local'],
  ['api.minimaxi.com', 'minimax'],
  ['api.88api.ai', 'zzz'],
];

/** 影子会话的候选模型链（顺序 = 优先级）：工作模式专用模型 → bot 的 providers → 兜底中转站。 */
function candidates() {
  // 2026-12-17：思考模式（reasoningEffort）可在 WebUI「工作模式用的模型」里选（privateWork.ai.reasoningEffort），
  //   没选过就用环境变量 QQBOT_DSH_EFFORT，再不行 low（保持原来行为）
  const cfgEffort = String(config?.privateWork?.ai?.reasoningEffort ?? '').trim();
  const effort = cfgEffort || String(process.env.QQBOT_DSH_EFFORT ?? 'low');
  const out = [];
  const push = (provider, model) => {
    if (!provider || !model) return;
    if (out.some((x) => x.provider === provider && x.model === model)) return;
    out.push({ provider, model: String(model), effort });
  };
  const map = (url) => {
    const u = String(url ?? '').trim().toLowerCase();
    if (!u) return '';
    const hit = PROVIDER_BY_HOST.find(([host]) => u.includes(host));
    return hit ? hit[1] : '';
  };
  // ① 私聊工作模式专用的那个排第一（`privateWork.ai = { baseURL, model }`）
  {
    const ai = config?.privateWork?.ai;
    const pv = map(ai?.baseURL);
    if (pv && ai?.model) push(pv, ai.model);
  }
  // ② bot 的 provider 列表（顺序 = 优先级）
  for (const p of Array.isArray(config?.llm?.providers) ? config.llm.providers : []) {
    const pv = map(p?.baseURL);
    if (pv) push(pv, p?.model);
  }
  // ③ 扁平字段（没配 providers 时）
  if (!out.length) {
    const pv = map(config?.llm?.baseURL);
    if (pv) push(pv, config?.llm?.model);
  }
  // ④ 兜底：中转站 + 已验证可用的模型
  push('chihaya2', 'deepseek-v4.1-flash');
  return out;
}

// ── 0.3 RPC 客户端（很薄的一层）───────────────────────────────────────────────
let cookieCache = { base: '', value: '', at: 0 };
let connected = false;
let connectLogged = false;
const badCombos = new Set();
let degradeIndex = 0;
let degradeUntil = 0;
const HOLD_MS = 2 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 60000;

/** 拿（并缓存）0.3 的会话 Cookie。失败返回 null。 */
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
    log.debug(`[影子] 铸 Cookie 失败：${e.message}`);
    return null;
  }
}

/**
 * 发一个 0.3 的一元 RPC：`POST /api/<endpoint>`。
 * 返回 `result.value`；服务端 `result.ok=false` 时抛错（带 code）。
 */
async function rpc(endpoint, args = {}, { timeoutMs = 60000 } = {}) {
  const base = dshBase();
  const cookie = await getCookie(base);
  if (!cookie) throw new Error('拿不到 DSH 0.3 的会话 Cookie（DSH 没起？）');
  const rpcId = randomUUID();
  const body = {
    type: 'client-request',
    rpcId,
    method: endpoint,
    payload: { args: args ?? {} },
  };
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
  if (!connected) {
    connected = true;
    if (!connectLogged) {
      connectLogged = true;
      log.info(`[影子] 已连上 DSH 0.3（${base}）✓（协议 session/* RPC）`);
    }
  }
  return r.value;
}

/** 从 wait 的 records 里找 assistant 的文本（只认 assistant/message，别认 chunk）。 */
function extractAssistant(records) {
  const texts = [];
  let thinking = '';
  let usage = null;
  for (const r of Array.isArray(records) ? records : []) {
    const ev = r?.event ?? r;
    if (ev?.type !== 'assistant/message') continue;
    const content = ev?.data?.message?.content;
    const t = Array.isArray(content)
      ? content.filter((c) => c?.type === 'text').map((c) => String(c?.text ?? '')).join('').trim()
      : '';
    if (t) texts.push(t);
    // 思考内容（如果模型产出了）：DSH 的 content block 可能是 thinking / reasoning 类型
    if (Array.isArray(content)) {
      for (const c of content) {
        if (!c || c.type === 'text') continue;
        const x = String(c.thinking ?? c.text ?? c.reasoning ?? '').trim();
        if (x) thinking += (thinking ? '\n' : '') + x;
      }
    }
    const u = ev?.data?.usage;
    if (u) {
      const cur = usage ?? { in: 0, out: 0, cache: 0, steps: 0 };
      cur.in += Number(u.inputTokens || 0);
      cur.out += Number(u.outputTokens || 0);
      cur.cache += Number(u.cacheReadTokens || 0);
      cur.steps += 1;
      usage = cur;
    }
  }
  return { texts, thinking, usage };
}

function costTagOf(u) {
  return u ? `｜新${u.in}+缓存${u.cache}｜出${u.out}｜${u.steps}步` : '';
}

/** key → sessionId（内存缓存）；key → 排队链（同一会话的调用串行）。 */
const sessions = new Map();
const chains = new Map();
/** key → 正在建的会话 Promise（并发 ensureSession 只建一条）。 */
const ensuring = new Map();
/** 2026-12-17：每客户当前正在生成的批次（新消息到达可打断 + 合并） */
const liveBatches = new Map();
/** sessionId → 'provider/model'（thinking 卡片上要显示用的哪个模型） */
const selectedModels = new Map();

/**
 * 拿/建这个私聊在 0.3 里的会话。工作区 = 那个客户自己的工作区（agent 能看到他的文件）。
 */
async function ensureSession(key, cwd) {
  const k = String(key);
  const old = sessions.get(k);
  if (old) return old;
  if (ensuring.has(k)) return ensuring.get(k);
  const p = ensureSessionInner(k, cwd).finally(() => { try { ensuring.delete(k); } catch {} });
  ensuring.set(k, p);
  return p;
}

async function ensureSessionInner(key, cwd) {
  const old = sessions.get(String(key));
  if (old) return old;

  // 先试上次落盘的那个会话（校验它还活着：session/state 能读到就复用）
  const saved = loadSavedSessions()[String(key)];
  // 只复用按 guyu-work preset 建的会话（旧版/<主人> preset 的会话口吻不对 ⇒ 重建）
  if (saved && savedPresetOf(key) === WORK_PRESET) {
    try {
      await rpc('session/state', { request: { sessionId: String(saved) } }, { timeoutMs: 15000 });
      await ensureWorkPermission(String(saved));
      // 复用前也把模型选一遍（会话可能还停在旧模型 / xhigh 思考）
      await pickModel(String(saved));
      sessions.set(String(key), String(saved));
      log.info(`[影子] **复用上次的会话** ${key} → ${saved}（0.3，历史接着用 ✓）`);
      return String(saved);
    } catch (e) {
      const msg = String(e?.message ?? e);
      if (/fetch failed|ECONNREFUSED|ECONNRESET|ETIMEDOUT|timeout|abort|ENOTFOUND|EAI_AGAIN/i.test(msg)) {
        log.warn(`[影子] 连不上 DSH（${msg}）⇒ 保留旧会话映射、等重试`);
        throw e;
      }
      log.info(`[影子] 上次的会话用不了了（${msg}）⇒ 重建一个`);
      dropSavedSession(key);
    }
  }

  if (saved && savedPresetOf(key) !== WORK_PRESET) {
    log.info(`[影子] 上次的会话不是 ${WORK_PRESET} preset（旧口吻）⇒ 丢掉重建`);
    dropSavedSession(key);
  }
  const v = await rpc('session/create', { request: { cwd: String(cwd), agentPreset: WORK_PRESET } }, { timeoutMs: 20000 });
  const sid = String(v?.sessionId ?? '');
  if (!sid) throw new Error('session/create 没回 sessionId');
  try {
    await rpc('session/rename', { request: { sessionId: sid, title: `影子｜${key}` } }, { timeoutMs: 10000 });
  } catch {}
  await ensureWorkPermission(sid);
  await pickModel(sid);
  sessions.set(String(key), sid);
  saveSavedSession(key, sid);
  log.info(`[影子] 建了会话 ${key} → ${sid}（0.3，工作区 ${cwd}）`);
  return sid;
}

/**
 * 工作模式会话的权限预设：danger-full-access（沙箱 full + approval never）。
 * ⚠️ 2026-12-17：这台机器的 Windows 沙盒在 C:\Temp 建临时授权目录会失败
 *   (SetNamedSecurityInfoW Win32 5)，workspace-write 下队长一跑 pwsh 就申请升级审批、
 *   又没人应答 ⇒ 会话卡死在 approval/asked。这里统一用 full-access（不弹审批）。
 */
async function ensureWorkPermission(sid) {
  try {
    await rpc('permissionPresets/set', { request: { sessionId: String(sid), preset: 'danger-full-access' } }, { timeoutMs: 15000 });
  } catch (e) {
    log.debug(`[影子] 设权限预设失败（不影响）：${e.message}`);
  }
}

async function pickModel(sid) {
  if (degradeIndex > 0 && Date.now() > degradeUntil) {
    degradeIndex = 0;
    log.info('[影子] 降级保持到点了 ⇒ 回主模型再试一次');
  }
  const list = candidates();
  let picked = null;
  for (let i = Math.min(degradeIndex, list.length - 1); i < list.length; i++) {
    const cand = list[i];
    // 先把全局黑名单里的跳过
    if (badCombos.has(`${cand.provider}|${cand.model}|${cand.effort}`)) continue;
    try {
      await rpc(
        'session/selectModel',
        { request: { sessionId: sid, provider: cand.provider, model: cand.model, reasoningEffort: cand.effort } },
        { timeoutMs: 20000 },
      );
      picked = cand;
      selectedModels.set(String(sid), `${cand.provider}/${cand.model}`);
      if (i !== degradeIndex) {
        degradeIndex = i;
        degradeUntil = Date.now() + HOLD_MS;
        log.warn(`[影子] 模型降级到第 ${i + 1}/${list.length} 个：${cand.provider}/${cand.model}`);
      } else if (i === 0) {
        log.info(`[影子] 用主模型 ${cand.provider}/${cand.model}（思考强度 ${cand.effort}）`);
      }
      break;
    } catch (e) {
      const msg = String(e?.message ?? e);
      // 永久性错误才拉黑
      if (/does not support|model-unavailable|not found|unknown model|invalid model|no such model/i.test(msg)) {
        badCombos.add(`${cand.provider}|${cand.model}|${cand.effort}`);
      }
      log.warn(`[影子] ${cand.provider}/${cand.model} 选不上（${msg}）⇒ 试下一个`);
    }
  }
  if (!picked) throw new Error('候选链上一个模型都选不上');
}

export async function shadowSay({ key, cwd, text, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const k = String(key ?? '');
  let b = liveBatches.get(k);
  if (!b) {
    b = { texts: [], owner: null, running: false, restart: false, sid: '', cwd, timeoutMs };
    liveBatches.set(k, b);
  }
  b.texts.push(String(text ?? ''));
  if (b.owner) {
    // 2026-12-17：上一条回复还没发出去（owner 还在等 DSH 结果）⇒ 打断它，把新旧两条合并成一次请求
    const prev = b.owner;
    try {
      prev.resolve({ ok: false, preempted: true, why: '新消息到达，已打断上一条回复并合并', sessionId: b.sid || '' });
    } catch {}
    b.restart = true;
    if (b.sid) {
      rpc('session/cancel', { request: { sessionId: b.sid } }, { timeoutMs: 8000 }).catch(() => {});
      log.info(`[影子] 新消息到达 ⇒ 打断上一条回复（${k}，session ${String(b.sid).slice(0, 16)}…）并合并 ${b.texts.length} 条`);
    }
  }
  const mine = new Promise((resolve) => {
    b.owner = { resolve };
  });
  if (!b.running) {
    b.running = true;
    void runBatch(k, b);
  }
  return mine;
}

async function runBatch(k, b) {
  try {
    for (;;) {
      b.restart = false;
      const owner = b.owner;
      // 已送进 DSH 的旧文本不再重发；preempt 后只把新增的文本合并成下一轮
      const sentCount = b.texts.length;
      const text = b.texts.join('\n');
      const r = await shadowSayInner({ key: k, cwd: b.cwd, text, timeoutMs: b.timeoutMs, shouldAbort: () => b.restart, onSession: (sid) => { b.sid = sid; } });
      if (b.restart) {
        // 生成期间又来了新消息：旧结果作废，用合并后的文本重新生成
        const rest = b.texts.slice(sentCount);
        if (rest.length) b.texts = rest;
        await new Promise((res) => setTimeout(res, 200));
        continue;
      }
      if (!owner || b.owner !== owner) continue;
      b.texts = [];
      b.owner = null;
      try { owner.resolve(r); } catch {}
      if (b.texts.length && b.owner) continue;
      break;
    }
  } catch (e) {
    log.warn(`[影子] 批次异常（${k}）：${e?.message || e}`);
    try {
      if (b.owner) b.owner.resolve({ ok: false, why: `内部异常: ${String(e?.message || e).slice(0, 160)}`, sessionId: b.sid || '', preempted: false });
    } catch {}
    b.owner = null;
  } finally {
    b.running = false;
    liveBatches.delete(k);
  }
}

/**
 * 拿/建某个 key 的影子会话（导给 agent-teams-job 用）——
 * 2026-12-17 起「影子会话 = 队长会话」：AgentTeams 队长就用这一条会话，
 * 既负责在 QQ 上回客户，也负责指挥队员（同一 cwd、同一份工作区文件）。
 */
export async function ensureShadowSession(key, cwd) {
  return ensureSession(String(key), String(cwd));
}

const MAX_SHADOW_RETRIES = (() => {
  const n = Number(process.env.QQBOT_SHADOW_RETRIES ?? 10);
  return Number.isFinite(n) && n >= 0 ? Math.min(10, Math.floor(n)) : 10;
})();

/** 发送提示之前可重试的瞬时错误（DSH 没起/重启窗口/5xx/Cookie 文件短暂不可读）。 */
function isTransientDshError(e) {
  const msg = String(e?.message ?? e ?? '');
  return /fetch failed|ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT|ETIMEOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network|aborted|abort|timed out|timeout|HTTP (?:5\d\d|429)|Cookie|拿不到 DSH|wait-timeout/i.test(msg);
}

async function shadowSayInner({ key, cwd, text, timeoutMs = DEFAULT_TIMEOUT_MS, shouldAbort = null, onSession = null } = {}) {
  const t0 = Date.now();
  const limit = Math.max(5000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS);
  const hardDeadline = t0 + limit;
  const aborted = () => {
    try { return Boolean(shouldAbort?.()); } catch { return false; }
  };
  let sid = '';
  let usage = null;
  let thinking = '';
  let lastWhy = '';
  let lastErr = '';
  const modelName = () => selectedModels.get(String(sid)) || '';
  const preempted = () => ({ ok: false, preempted: true, why: '新消息到达，已合并', sessionId: sid, ms: Date.now() - t0, usage, thinking, model: modelName(), costTag: costTagOf(usage) });
  const promptText = `${String(text ?? '')}\n\n[系统提示] 工作模式：回复客户的话直接写在你的最终回复里（系统会自动发出并进思考链），不要用 qq_send 发聊天文字（会重复两遍）；qq_send 只用来发图片/文件/压缩包。阶段变化请调用 qq_work 填状态（to=客户 QQ，工作目录名里有）。接活前先问清是否真要/用途/交付形式/截止时间再报价，只有客户明确说“做/行/可以”才算确认；不接恶搞、真人肖像、替考或违法内容。 句末不要打句号「。」；可偶尔用流行语（捏=句末语气词，对方带/读着硬时一条最多一个；牛魔/草/离谱/好家伙/就这？/少来 等回怼一次一个，别扎堆，不真骂人，正经办事别用）。 只说给客户听的话：不要自言自语/工作笔记（先记一下、哪些我还得问一下、我想想该问什么、我来查一下、先确认一下都别说），直接问/答/报价；一次问 1~2 个最关键的问题。 任务中途客户追加/修改需求：除了给团队发消息、改《要交的东西.md》，必须同步更新 AgentTeams 实现任务与验收任务的任务描述/验收标准（edit_plan update_task / amend_task），别让 checker/reviewer 按旧标准验收；建团队前先查状态，别重复建同名团队。 客户说取消/不做了时：只自然平和地确认这单先停（如“行，那这单先不做了，之后有需要再找我”），别阴阳/赌气；🚫 不要补“也不会把东西发给你/做好了也不发你”这类容易让客户误解或不舒服的话，也不要再继续做。 交付后客户提修改意见：小修改（改文字/颜色/大小/位置/标题/按钮样式等）先改好并截图，只用 qq_send kind:image 发预览截图给客户看并问“你看这样行不/还要改哪”，等客户明确说可以/就这样/发我吧，再 qq_send 最终文件并填 done；客户确认前不许把修改后的文件发出去；客户说不用看预览直接发才可直接发。 像人总则：不客服腔（不说您好/很高兴为您服务/请问还有什么可以帮您/已为您/感谢您的耐心等待/有问题随时联系我/作为AI助手），不书面腔（少用分号/破折号/星号/123编号/长段），一条回复通常1~3条短句，先直接回应再补一句就停，同一个口头禅别每轮复读。客户像电脑小白问怎么打开/怎么用/打不开：先安抚没坏，再用大白话给1~2步具体操作（比如右键文件→打开方式→选浏览器，或把文件拖进已打开的浏览器窗口），别讲术语（渲染/缓存/本地存储/前端/路径/配置/状态/设计），一次别讲太多，问他哪步卡住再接着教；WPS显示英文代码就让关掉不保存，关网页归零是正常的。 像人的工作节奏：不许秒交——新单至少 8 分钟、修改发文件至少 3 分钟、修改预览截图至少 90 秒；这段时间别空等，按“做→停一下/换角度自查→实际打开点一遍/截图→找边界 bug→修→再复查”至少走 2 轮（连点/归零/刷新/切后台/手机窄屏/不同浏览器/逐条对照需求），可适当 pwsh Start-Sleep 30~60 秒隔一会儿再回看，主要时间真花在检查和打磨上；如果 qq_send 返回 ok:false 且提到“还太早/再等 N 秒/too_early”，不要告诉客户失败、不要马上硬重试，继续复查或分批等待剩余秒数后再发；给客户报时间按真实节奏（普通小网页 20~40 分钟、小修改 5~15 分钟），别答应 1 分钟就交。 写代码/交付物时注释要像人写：只在踩坑、为什么这么绕、临时凑合、TODO/FIXME 或参考链接处写一两句短的；别逐行解释、别每个函数配 docstring/模板注释头、别写“// 1. 初始化…”步骤清单、别用 emoji 或教程口吻，简单代码基本不写注释，变量名正常短一点。【报价硬规则】PPT 和纯文档报价必须低于 20 元（只能报 10~19 元，绝不能报 20 及以上）；课设/网页小游戏 20~40，简单小改 5~15。做 PPT 优先加载 ppt-master-pro（说人话+去AI味+原生可编辑pptx）+ humanizer，并可按风格叠加 guizang-ppt-skill / ppt-skill / mck-ppt-design 作版式参考；不要默认只套旧 ppt-master 模板。【对客户只说人话 · 硬规则】对客户说话（最终回复、qq_send 的文字）禁止出现：AI、人工智能、智能体、智能体团队、团队、工作团队、Agent/agent、DSH、模型、大模型、提示词、工作流、自动化流程、代码仓库、审计、复审、复核、验收、测试。问进度/没做完只用人话（比如“快弄完了”“我再看一眼，没问题就发你”“改好了，等下发你”“弄好了就发你”，别每次同一句）；不要提文件修复、复审结果、测试通过这类内部过程；客户问是不是 AI 就一句带过，不承认不解释。`;
  const sendPrompt = async () => {
    await rpc(
      'session/prompt',
      {
        request: {
          requestId: randomUUID(),
          sessionId: sid,
          mode: 'queue',
          content: [{ type: 'text', text: promptText }],
        },
      },
      { timeoutMs: 20000 },
    );
  };

  const fail = (why, extra = {}) => ({ ok: false, why: why || lastWhy || '失败', sessionId: sid || sessions.get(key), ms: Date.now() - t0, usage, thinking, model: modelName(), costTag: costTagOf(usage), ...extra });
  // 重试只发生在「还没有把本轮 prompt 送进 DSH」之前（建会话 / 读光标）。
  // prompt 一旦送出，绝不重发同一条（会重复派活/重复建团队/重复副作用）；失败只交给上层看守。
  let sent = false;
  let afterSeq;
  let latestText = '';
  for (let attempt = 0; attempt <= MAX_SHADOW_RETRIES; attempt++) {
    if (aborted()) return preempted();
    lastErr = '';
    try {
      sid = await ensureSession(key, cwd);
      try { onSession?.(sid); } catch {}
      if (aborted()) return preempted();
      // 本轮之前的光标：只认这之后的新 assistant 输出。读不到光标就不发 prompt（否则会把全部历史当本轮答复）。
      if (!sent && afterSeq === undefined) {
        const st0 = await rpc('session/state', { request: { sessionId: sid } }, { timeoutMs: 15000 });
        if (!Number.isFinite(Number(st0?.cursor))) throw new Error('session/state 没有 cursor，不能确定本轮起点');
        afterSeq = Number(st0.cursor);
      }
      if (!sent) {
        sent = true;
        await sendPrompt();
      }
      let waitFailures = 0;
      for (;;) {
        if (aborted()) return preempted();
        const left = hardDeadline - Date.now();
        if (left <= 0) {
          lastWhy = latestText ? '等它说完超时（已有中间文本不当作最终答复）' : '等它说完超时';
          return fail(lastWhy);
        }
        let w;
        try {
          w = await rpc(
            'session/wait',
            { request: { sessionId: sid, afterSeq, timeoutMs: Math.min(left, 8000), maxMessages: 50 } },
            { timeoutMs: Math.min(left, 8000) + 15000 },
          );
        } catch (e) {
          if (aborted()) return preempted();
          waitFailures++;
          // 只续等，不重发 prompt；瞬时错退避后继续等，其余或连续失败直接返回
          if (!isTransientDshError(e) || waitFailures > 2) {
            lastWhy = `等待出错（${e.message}）`;
            return fail(lastWhy);
          }
          await new Promise((res) => setTimeout(res, Math.min(8000, 500 * 2 ** (waitFailures - 1))));
          continue;
        }
        waitFailures = 0;
        const recs = w?.output?.records || [];
        for (const rr of recs) {
          const ev = rr?.event ?? rr;
          if (ev?.type === 'turn/end' && ev?.data?.reason?.kind === 'error') {
            const eo = ev.data.reason.error || {};
            lastErr = String(eo.message || eo.code || 'error').slice(0, 160);
          }
        }
        const got = extractAssistant(recs);
        if (got.thinking) thinking += (thinking ? '\n' : '') + got.thinking;
        if (got.usage) {
          const cur = usage ?? { in: 0, out: 0, cache: 0, steps: 0 };
          cur.in += got.usage.in; cur.out += got.usage.out; cur.cache += got.usage.cache; cur.steps += got.usage.steps;
          usage = cur;
        }
        // records 是 newest-first：texts[0] 是截至目前最新的一条 assistant 文本
        if (got.texts.length) latestText = got.texts[0];
        const st = w?.state || {};
        const curCursor = Number(st.cursor);
        if (Number.isFinite(curCursor) && curCursor >= Number(afterSeq ?? 0)) afterSeq = curCursor;
        const pending = Array.isArray(st.pendingInput) ? st.pendingInput.length : 0;
        const queued = Array.isArray(st.queue) ? st.queue.length : 0;
        const active = st.running === true || queued > 0 || pending > 0;
        // DSH 真实枚举是 idle | input-required | timeout（没有 pending-input）。
        // input-required（审批/提问挂起）绝不重试、不再排队同一 prompt，立即以明确状态返回。
        if (w?.reason === 'input-required' || (!active && pending > 0)) {
          lastWhy = '会话在等待审批/输入（input-required）';
          return fail(lastWhy, { blocked: 'input-required' });
        }
        // 只有本轮真正结束（idle）才把最新 assistant 文本当最终答复；8 秒 timeout 带回来的中间话只做记录。
        if (!active && (w?.reason === 'idle' || w?.reason === 'timeout')) {
          if (aborted()) return preempted();
          if (latestText) {
            return { ok: true, reply: latestText, sessionId: sid, ms: Date.now() - t0, usage, thinking, model: modelName(), costTag: costTagOf(usage) };
          }
          lastWhy = lastErr ? `这一轮出错（${lastErr}）` : '这一轮没有正文（idle）';
          return fail(lastWhy);
        }
        // 还在跑（或只是 8 秒超时）⇒ 继续等，afterSeq 已推进不会重复累加 usage/thinking
      }
    } catch (e) {
      if (aborted()) return preempted();
      lastWhy = `调用出错（${e.message}）`;
      if (sent) return fail(lastWhy); // prompt 已发出（或不确定是否发出）⇒ 不重发
      if (!isTransientDshError(e)) return fail(lastWhy);
      if (attempt < MAX_SHADOW_RETRIES && Date.now() < hardDeadline) {
        const backoff = Math.min(8000, 500 * 2 ** attempt);
        log.warn(`[影子] 第 ${attempt + 1} 次发送前失败（${lastWhy}）⇒ ${backoff}ms 后重试（${attempt + 2}/${MAX_SHADOW_RETRIES + 1}）（${key}）`);
        await new Promise((res) => setTimeout(res, backoff));
        continue;
      }
      log.warn(`[影子] 发送前重试仍失败（${lastWhy}）（${key}）`);
      return fail(lastWhy);
    }
  }
  return fail('重试耗尽');
}

/** 影子模式现在有几个会话（给面板/日志看） */
export function shadowStatus() {
  return { connected, sessions: sessions.size, waiting: 0 };
}

/** 2026-12-17：该客户的 DSH 会话现在是不是在跑（面板实时显示“在做/队长正在处理”） */
export async function sessionBusy(key) {
  try {
    const saved = loadSavedSessions()[String(key)];
    const sid = sessions.get(String(key)) || (saved ? String(saved) : '');
    if (!sid) return false;
    const st = await rpc('session/state', { request: { sessionId: sid } }, { timeoutMs: 3000 });
    return st?.running === true;
  } catch {
    return false;
  }
}
