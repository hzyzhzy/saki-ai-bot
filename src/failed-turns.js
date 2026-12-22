/**
 * 失败回合看守（2026-12-17）
 *   · dualSay 最终没拿到回复（自动重试 10 次仍失败）⇒ 记进按号 state 的 failed-turns.json；
 *   · 每 10 分钟自动把所有失败的轮重试一遍，成功了就用 bot.sendText 补发给客户并移出队列；
 *   · 重启不丢（落盘）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { stateDir } from './config.js';
import { log } from './log.js';

const FILE = String(process.env.QQBOT_FAILED_TURNS_FILE ?? '').trim()
  || path.join(stateDir(), 'failed-turns.json');
// 补回条目 2 小时过期，一条最多补 4 次
const TURN_TTL_MS = 2 * 3600 * 1000;
const MAX_RETRY_TRIES = 4;
const FIRST_RUN_DELAY_MS = 10 * 60 * 1000;

// 只认真实回执；接管/催进度 hold 的假成功（message_id:0 或 swallowed）不算
export function isSendOk(r) {
  if (!r || typeof r !== 'object' || r.swallowed === true) return false;
  const st = String(r.status ?? '').toLowerCase();
  if (st === 'failed' || st === 'async') return false;
  const mid = Number(r.message_id ?? r.data?.message_id ?? 0);
  // message_id 可能是负数，别写成 >0
  const midOk = Number.isFinite(mid) && mid !== 0;
  const fid = String(r.file_id ?? r.data?.file_id ?? r.data?.fid ?? '').trim();
  // status:'ok' 不算数，得有真的 message_id/file_id
  return midOk || !!fid;
}

let items = [];
try {
  const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  if (Array.isArray(j?.items)) items = j.items;
} catch {}

function save() {
  try {
    if (items.length > 100) items = items.slice(-100);
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = `${FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ items: items.slice(-100) }, null, 2), 'utf8');
    fs.renameSync(tmp, FILE);
  } catch (e) {
    log.debug(`[失败回合] 写盘失败：${e.message}`);
  }
}

export function add({ key, uid = '', cwd = '', text = '', why = '' } = {}) {
  const k = String(key ?? '').trim();
  const t = String(text ?? '').trim();
  if (!k || !t) return null;
  const now = Date.now();
  // 每次失败单独记，同一句话失败两次得补两次
  const it = { id: `ft-${now}-${Math.random().toString(36).slice(2, 6)}`, key: k, uid: String(uid || k.replace(/^私聊/, '')), cwd: String(cwd || ''), text: t.slice(0, 1000), why: '', failedAt: now, expiresAt: now + TURN_TTL_MS, tries: 0, retryTries: 0, lastTryAt: 0 };
  items.push(it);
  it.why = String(why || '').slice(0, 300);
  it.failedAt = now;
  it.tries = Number(it.tries || 0) + 1;
  save();
  log.warn(`[失败回合] 记下一条失败的轮（${k}）：${t.slice(0, 40)}｜${it.why}`);
  return it.id;
}

export function list() {
  return items.map((x) => ({ ...x }));
}

export function remove(id) {
  const n = items.length;
  items = items.filter((x) => x && x.id !== String(id));
  if (items.length !== n) save();
}

function bump(id, why) {
  const it = items.find((x) => x && x.id === String(id));
  if (!it) return;
  it.lastTryAt = Date.now();
  it.retryTries = Number(it.retryTries || 0) + 1;
  it.why = String(why || '').slice(0, 300);
  save();
}

export async function retryAll(getBot) {
  const snapshot = items.slice();
  if (!snapshot.length) return;
  let sh;
  try { sh = await import('./shadow-chat.js'); } catch (e) { log.warn(`[失败回合看守] 加载 shadow-chat 失败：${e.message}`); return; }
  for (const it of snapshot) {
    try {
      if (!items.some((x) => x && x.id === it.id)) continue; // 已被别处清掉
      if (Number(it.expiresAt || 0) && Date.now() > Number(it.expiresAt)) {
        log.info(`[失败回合看守] ${it.key} 的失败回合已过期（>2h）⇒ 丢弃，不再补发旧回答`);
        remove(it.id);
        continue;
      }
      if (Number(it.retryTries || 0) >= MAX_RETRY_TRIES) {
        log.warn(`[失败回合看守] ${it.key} 已重试 ${it.retryTries} 次仍失败 ⇒ 放弃（请人工看）`);
        remove(it.id);
        continue;
      }
      // 该客户正在处理新消息 ⇒ 这轮先跳过，不抢当前会话
      try {
        if (await sh.sessionBusy?.(it.key)) {
          log.info(`[失败回合看守] ${it.key} 正在处理别的消息 ⇒ 这条失败的轮这轮先跳过`);
          continue;
        }
      } catch {}
      log.info(`[失败回合看守] 重试失败的轮（${it.key}）：${String(it.text).slice(0, 40)}`);
      const prompt = `【补回】客户刚才发的那条「${String(it.text).slice(0, 300)}」上一轮因为上游出错没回复成功。现在请直接回复客户这条（该做的活接着做完，别重复已做完的）：\n${it.text}`;
      const r = await sh.shadowSay({ key: it.key, cwd: it.cwd, text: prompt, timeoutMs: 180000 });
      if (r?.preempted) {
        log.info(`[失败回合看守] ${it.key} 来了新消息，已由新回合接管 ⇒ 这条下次再看`);
        bump(it.id, 'preempted: 已由新回合接管');
        continue;
      }
      const reply = String(r?.reply ?? '').trim();
      if (r?.ok && reply) {
        const bot = getBot?.();
        if (!bot) { bump(it.id, 'bot 未就绪'); continue; }
        const uid = String(it.uid || it.key.replace(/^私聊/, ''));
        // 先用 qq_send 发过了就别补了
        try {
          const pw = await import('./private-work.js');
          if (pw.agentSentRecently?.(uid, reply)) {
            remove(it.id);
            log.info(`[失败回合看守] ${it.key} 的回复已由发送桥发出过 ⇒ 不重复补发，移出队列`);
            continue;
          }
        } catch {}
        let sent = null;
        try {
          sent = await bot.sendText({ message_type: 'private', user_id: uid }, reply, { reply: false });
        } catch (e) {
          log.warn(`[失败回合看守] 补发失败（${it.key}）：${e.message}`);
        }
        if (isSendOk(sent)) {
          remove(it.id);
          log.info(`[失败回合看守] 重试成功并补发（${it.key}）：${reply.slice(0, 60)}`);
        } else {
          bump(it.id, '补发未获真实回执（被拦住/发送失败）');
          log.warn(`[失败回合看守] 补发没有真实回执（${it.key}）：${JSON.stringify(sent ?? null).slice(0, 120)}`);
        }
      } else {
        bump(it.id, r?.why || '重试失败');
        log.warn(`[失败回合看守] 重试仍失败（${it.key}）：${r?.why || ''}`);
      }
    } catch (e) {
      bump(it.id, e.message);
      log.warn(`[失败回合看守] 重试出错（${it.key}）：${e.message}`);
    }
    await new Promise((res) => setTimeout(res, 1000));
  }
}

let timer = null;
let firstTimer = null;
let inFlight = false;
export function startWatchdog(getBot) {
  if (timer) clearInterval(timer);
  if (firstTimer) clearTimeout(firstTimer);
  const run = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      await retryAll(getBot);
    } catch (e) {
      log.warn(`[失败回合看守] 巡检出错：${e.message}`);
    } finally {
      inFlight = false;
    }
  };
  // 重启后先等一轮再补，旧问题可能已经聊过去了
  firstTimer = setTimeout(() => void run(), FIRST_RUN_DELAY_MS);
  firstTimer.unref?.();
  timer = setInterval(() => void run(), 10 * 60 * 1000);
  timer.unref?.();
  log.info('[失败回合] 看守已启动：每 10 分钟自动重试所有失败的轮（成功则补发给客户）');
}
