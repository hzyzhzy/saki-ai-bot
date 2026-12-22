/* ⚠️⚠️⚠️ 2026-12-16 **已停用，别再用** ——
 *   它记的"第一次看到"只在有人调 `看服务器` 时才更新 ⇒ 中间几天没看，
 *   `first` 就停在很久以前 → 实测出现「我看他挂着 255 小时 23 分钟了」✗
 *   （用户截图：她先说「在线才五分钟」，又说「挂了两百多小时」—— 两套时长打架）
 *
 *   真正的在线时长在 `sessions.js`（每 60 秒轮询名单、记 `since`，提示词里的
 *   【在线时长】就是它）。`看服务器` 已改用它，这个文件**不再被 import**。
 *   留着只是备查；要用在线时长，一律走 `sessions.sessionsStatus().since` ✓ */
//
// 记「第一次看到谁在线」—— 桥接只给坐标，不给进服时间，所以只能自己攒。
//
// ⚠️ 措辞是这个模块的命根子：我们**不知道**他真在服里待了多久（saki 不查的时候不记），
//    所以只能说「我看他挂着 X 分钟了」，**不能说**「他上线 X 分钟了」——
//    后者是断言，实际可能更久。第一次看到的人干脆不给数字，只说"我第一次看到他"。
//
// ⚠️ 落盘（`state/mc-presence.json`）：重启不该把计时清零，否则每个人都被当成刚上线。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const FILE = process.env.QQBOT_MC_PRESENCE_FILE || join('state', 'mc-presence.json');

function read() {
  try {
    const o = JSON.parse(readFileSync(FILE, 'utf8'));
    return o && typeof o === 'object' ? o : {};
  } catch { return {}; }
}

function write(obj) {
  try {
    mkdirSync(dirname(FILE), { recursive: true });
    const tmp = FILE + '.tmp';
    writeFileSync(tmp, JSON.stringify(obj), 'utf8');
    renameSync(tmp, FILE);   // 原子替换，写一半断电也不会留个残文件
  } catch { /* 记不下来不影响这次回答 */ }
}

/**
 * 用「当前在线名单」刷新记录（不在名单里的人会被丢掉 ⇒ 下次再看到就是重新计时）。
 * @param {string[]} names
 * @returns {Record<string, {first:number, firstTime:boolean}>} firstTime=true 表示这是第一次看到
 */
export function notePresence(names) {
  const now = Date.now();
  const prev = read();
  const next = {};
  const out = {};
  for (const raw of names) {
    const n = String(raw ?? '').trim();
    if (!n) continue;
    const it = prev[n];
    const first = Number(it?.first) > 0 ? Number(it.first) : now;
    next[n] = { first, last: now };
    out[n] = { first, firstTime: !(Number(it?.first) > 0) };
  }
  write(next);
  return out;
}

/** 把 first 时间戳翻成一句人话（措辞见文件头） */
export function presenceText(info, now = Date.now()) {
  if (!info) return '';
  if (info.firstTime) return '　（这是我第一次看到他，可能早就在了）';
  const mins = Math.max(0, Math.floor((now - info.first) / 60000));
  if (mins < 1) return '　（我看他刚上线）';
  if (mins < 60) return `　（我看他挂着 ${mins} 分钟了）`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `　（我看他挂着 ${h} 小时${m ? ` ${m} 分钟` : ''}了）`;
}
