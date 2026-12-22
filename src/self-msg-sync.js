/**
 * 自发消息同步（2026-12-17）
 *   · SnowLuma 的 reportSelfMessage=false（且开着会把全部自发消息推回来，改配置还要重启协议端）；
 *   · 这里直接轮询 OneBot HTTP `get_friend_msg_history`（SnowLuma 已实测支持），
 *     发现「谷雨账号自己发出的文字消息」→ 判断是机器人自己自动发的（sendText 记过）还是人手动用 QQ 客户端发的；
 *     手动发的写进 private-work 的 manualSelfSays，下一轮 DSH 会话会带上「你刚才自己手动发给客户的话」，
 *     避免 DSH 不知道人工已回复而自相矛盾。
 *   · 只同步文字（图片/文件不回显文字，跳过）；启动后首次拉取只建基线，不倒灌历史。
 */
import fs from 'node:fs';
import path from 'node:path';
import { log } from './log.js';
import { ACCOUNT } from './config.js';

const seen = new Set(); // message_id 去重
const initializedUids = new Set();
let timer = null;
let inFlight = false;

function norm(s) {
  // 发送前后可能差：括号里的动作旁白 / [戳一戳] / HTML 注释 —— 比较前一并去掉，
  // 但只做「整句相等」不再做子串模糊匹配（人工发个短句曾被误判成机器人发的而漏同步）。
  return String(s ?? '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\[(戳一戳|戳了戳)\]/g, '')
    .replace(/[（(][^（）()]{1,40}[）)]/g, '')
    .replace(/【[^【】]{1,20}】/g, '')
    .replace(/\s+/g, '')
    .replace(/[，。！？!?~～、,.;；:："'“”‘’（）()]/g, '');
}

function selfQQ() {
  try {
    return String(ACCOUNT?.id ?? process.env.QQBOT_ACCOUNT ?? '').trim();
  } catch {
    return String(process.env.QQBOT_ACCOUNT ?? '').trim();
  }
}

function onebotHttpCfg() {
  try {
    const qq = selfQQ();
    const dir = String(process.env.QQBOT_SNOWLUMA_CONFIG_DIR ?? 'C:/SnowLuma/config').trim();
    const f = path.join(dir, `onebot_${qq}.json`);
    const o = JSON.parse(fs.readFileSync(f, 'utf8'));
    const list = Array.isArray(o?.networks?.httpServers) ? o.networks.httpServers : Object.values(o?.networks?.httpServers ?? {});
    const srv = list.find((x) => x && x.host && x.port);
    if (!srv) return null;
    return { host: String(srv.host), port: Number(srv.port), token: String(srv.accessToken ?? ''), base: `http://${srv.host}:${srv.port}/` };
  } catch {
    return null;
  }
}

async function fetchHistory(uid) {
  const s = onebotHttpCfg();
  if (!s) return null;
  const r = await fetch(`${s.base}get_friend_msg_history`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${s.token}` },
    body: JSON.stringify({ user_id: Number(uid), count: 20 }),
    signal: AbortSignal.timeout(6000),
  });
  const j = await r.json().catch(() => null);
  if (!j || j.status !== 'ok') return null;
  return Array.isArray(j?.data?.messages) ? j.data.messages : [];
}

function msgText(m) {
  const segs = Array.isArray(m?.message) ? m.message : [];
  const parts = [];
  for (const seg of segs) {
    if (seg?.type === 'text') parts.push(String(seg?.data?.text ?? ''));
    else if (seg?.type === 'image' || seg?.type === 'file' || seg?.type === 'face' || seg?.type === 'record' || seg?.type === 'video') continue;
  }
  return parts.join('').trim();
}

function looksBotSent(uid, text, atMs) {
  const cache = Array.isArray(globalThis.__botSentTexts) ? globalThis.__botSentTexts : [];
  const n = norm(text);
  if (!n) return false;
  return cache.some((x) => {
    if (!x || String(x.uid) !== String(uid)) return false;
    if (Math.abs(Number(x.at || 0) - atMs) > 10 * 60 * 1000) return false;
    const b = norm(x.text);
    if (!b) return false;
    return b === n;
  });
}

export async function pollOnce() {
  if (inFlight) return;
  inFlight = true;
  try {
    const pw = await import('./private-work.js');
    const uids = Array.isArray(pw.activeWorkUids?.()) ? pw.activeWorkUids() : [];
    const me = selfQQ();
    for (const uid of uids) {
      let msgs;
      try {
        msgs = await fetchHistory(uid);
      } catch (e) {
        log.debug(`[自发消息同步] 拉取历史失败（${uid}）：${e.message}`);
        continue;
      }
      if (!Array.isArray(msgs) || !msgs.length) continue;
      if (!initializedUids.has(String(uid))) {
        // 首次只建基线：把现有消息记已读，不倒灌旧消息
        for (const m of msgs) seen.add(`${uid}:${m.message_id}`);
        initializedUids.add(String(uid));
        continue;
      }
      // 从旧到新处理，跳过已读
      for (const m of msgs) {
        const id = `${uid}:${m.message_id}`;
        if (seen.has(id)) continue;
        seen.add(id);
        const sender = String(m?.sender?.user_id ?? m?.user_id ?? '');
        if (!me || sender !== me) continue;
        const text = msgText(m);
        if (!text) continue;
        const atMs = Number(m?.time ? m.time * 1000 : Date.now());
        if (looksBotSent(uid, text, atMs)) continue; // 机器人自动发出去的，DSH 本来就知道
        try {
          await pw.noteManualSelfSay?.(uid, text, atMs);
          log.info(`[自发消息同步] 发现你手动发给客户的话（${uid}）：${text.slice(0, 60)}`);
        } catch (e) {
          log.debug(`[自发消息同步] 写入失败：${e.message}`);
        }
      }
      while (seen.size > 5000) {
        const first = seen.values().next().value;
        if (first === undefined) break;
        seen.delete(first);
      }
    }
  } catch (e) {
    log.debug(`[自发消息同步] 巡检出错：${e.message}`);
  } finally {
    inFlight = false;
  }
}

let firstTimer = null;
export function startSelfMsgSync() {
  if (timer) clearInterval(timer);
  if (firstTimer) clearTimeout(firstTimer);
  timer = setInterval(() => void pollOnce(), 3000);
  timer.unref?.();
  firstTimer = setTimeout(() => void pollOnce(), 3000);
  firstTimer.unref?.();
  log.info('[自发消息同步] 已启动：每 3 秒拉一次私聊历史，你手动用 QQ 发给客户的话会同步进 DSH 上下文');
}
