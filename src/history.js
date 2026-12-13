import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { config, stateDir } from './config.js';
import { log } from './log.js';

/** 每个会话（私聊用户 / 群）保留的最近若干轮对话 */
const store = new Map(); // key -> { role, content }[]

/**
 * 内存里**最多留几轮**（比"喂给模型看的"多留几倍）。
 *
 * ⚠️⚠️ 2026-10-22 加（用户：「**剧情时上下文的窗口要拉长一点**」）：
 *    原来 `remember()` 按 `historyRounds * 2` **一边写一边裁** ⇒ 想"剧情时临时多要几轮"
 *    是**补不回来的**（早被 shift 掉了）✗
 *    ⇒ 现在内存里留 `KEEP_FACTOR` 倍，`getHistory()` 再按需截取：
 *      · 日常聊天：`trigger.historyRounds` 轮（行为一个字没变 ✓）
 *      · 剧情进行中：`questHistoryRounds()` 轮（见下）✓
 */
const KEEP_FACTOR = 3;

/* ══════════════════════════════════════════════════════════════════════════
 * 落盘（2026-11-23 加）
 *
 * ⚠️⚠️ 起因：「**重启不要清历史对话**」——
 *   这个 `store` 原来**纯内存**，一重启就清零，日志里那句
 *   `[历史] lite 取：store 0 条` 就是这么来的 ⇒ 后果三连：
 *     ① 她忘了刚才聊了什么（同一句话会被问两遍）
 *     ② lite 提示词里的历史段突然变空 ⇒ **提示词结构跟前一轮不同** ⇒
 *        重启后第一轮的缓存命中率必然掉下去（实测 96% → 86%）
 *     ③ 每次改代码重启都在丢，一天丢好几次
 *
 * ⇒ 现在按号落盘到 `<stateDir>/history.json`：
 *   · **惰性加载**（第一次用到才读，模块 import 时不碰磁盘）
 *   · **防抖 1.5 秒**再写（群里消息密集时不至于每条都刷盘）
 *   · **原子写**（先写 `.tmp` 再 rename，断电/被杀不会留半个 JSON）
 *   · 退出时再同步 flush 一次，尽量不丢最后一两句
 * ══════════════════════════════════════════════════════════════════════════ */

/** 最多记多少个会话（超出丢最久没动的，防文件无限长） */
const MAX_KEYS = 50;
/** 每个会话最多落盘多少条
 *  ⚠️ 2026-11-23：80 → **400**。全量模式现在要 160 条（`historyRounds: 80`），
 *     剧情中更是 180 条 —— 落盘只存 80 的话，重启后那些会被**当场砍掉一半** ✗ */
const MAX_PER_KEY = 400;
/** 落盘时每条正文截多少字（内存里仍是全文；这只是防单个会话把文件撑爆） */
const SAVE_CHAR_LIMIT = 800;

let _file = '';
function filePath() {
  if (!_file) _file = join(stateDir(), 'history.json');
  return _file;
}

let _loaded = false;
/** 第一次用到历史时从磁盘灌回来 */
function ensureLoaded() {
  if (_loaded) return;
  _loaded = true;
  try {
    const f = filePath();
    if (!existsSync(f)) return;
    const raw = readFileSync(f, 'utf8');
    const o = JSON.parse(raw || '{}');
    let n = 0;
    for (const [k, v] of Object.entries(o ?? {})) {
      if (!Array.isArray(v) || !v.length) continue;
      const list = v
        .filter((m) => m && typeof m.content === 'string')
        .map((m) => ({
          role: m.role === 'assistant' ? 'assistant' : 'user',
          content: String(m.content).slice(0, 2000),
          // ⚠️ 2026-12-12：**读盘也要把 `at` 带回来** —— 否则存了也白存（同 save 那处）
          ...(Number(m.at) > 0 ? { at: Number(m.at) } : {}),
        }));
      if (list.length) {
        store.set(k, list);
        n++;
      }
    }
    if (n) log.info(`[历史] 从磁盘恢复了 ${n} 个会话的对话（重启不再清空）`);
  } catch (e) {
    log.warn(`[历史] 读历史文件失败（按空处理）：${e.message}`);
  }
}

let _timer = null;

/** 立即写盘（原子写） */
function flushNow() {
  try {
    const out = {};
    // Map 的插入顺序 ≈ 越靠后越新 ⇒ 只留最后 MAX_KEYS 个
    for (const k of [...store.keys()].slice(-MAX_KEYS)) {
      const v = store.get(k);
      if (!Array.isArray(v) || !v.length) continue;
      /* ⚠️ 落盘时**每条截 SAVE_CHAR_LIMIT 字** —— 内存里留全文（全量模式要 160 条原文），
       *   但文件不能跟着涨（400 条 × 2,000 字 × 50 群 ≈ 40MB ✗） */
      out[k] = v.slice(-MAX_PER_KEY).map((m) => ({
        role: m?.role === 'assistant' ? 'assistant' : 'user',
        content: String(m?.content ?? '').slice(0, SAVE_CHAR_LIMIT),
        /* ⚠️⚠️⚠️ 2026-12-12 修（用户第二次报「又读到好久以前的聊天了」）——
         *   真因就是这里：`remember()` 明明 push 了 `at`（12-07 加的），
         *   **但落盘这个 map 只留 role/content，把 `at` 丢掉了** ⇒
         *   文件里 7 个会话 **0 条有 at** ⇒ 我前一天加的 `whenTag()` 一个都吃不到 ✗✗
         *   ⇒ 这里必须原样带出去。⚠️ 只有真有 at 才写（旧条目别塞个假时间）✓ */
        ...(Number(m?.at) > 0 ? { at: Number(m.at) } : {}),
      }));
    }
    const f = filePath();
    mkdirSync(dirname(f), { recursive: true });
    const tmp = `${f}.tmp`;
    writeFileSync(tmp, JSON.stringify(out), 'utf8');
    renameSync(tmp, f);
  } catch (e) {
    log.debug(`[历史] 落盘失败：${e.message}`);
  }
}

/** 防抖保存：1.5 秒内多次改动只写一次 */
function scheduleSave() {
  if (_timer) return;
  _timer = setTimeout(() => {
    _timer = null;
    flushNow();
  }, 1500);
  _timer.unref?.();
}

/* 进程正常退出时补一次（`kill -9` 抓不到，最多丢 1.5 秒） */
try {
  process.once('exit', () => {
    if (_timer) {
      clearTimeout(_timer);
      _timer = null;
      flushNow();
    }
  });
} catch {}

/** 剧情进行中要几轮上下文（默认是日常的 3 倍） */
export function questHistoryRounds() {
  const base = Math.max(1, Number(config.trigger?.historyRounds) || 6);
  const factor = Math.max(1, Number(config.quest?.historyRoundsFactor) || 3);
  return Math.round(base * factor);
}

export function sessionKey(event) {
  return event.message_type === 'group'
    ? `group:${event.group_id}`
    : `private:${event.user_id}`;
}

/**
 * 取这个会话的对话历史。
 *
 * @param {string} key
 * @param {{rounds?:number}} [opts] 要几轮（不给 = `trigger.historyRounds`；剧情时传 `questHistoryRounds()`）
 */
export function getHistory(key, { rounds, maxChars } = {}) {
  ensureLoaded();
  const list = store.get(key) ?? [];
  const r = Number(rounds) > 0 ? Number(rounds) : Number(config.trigger?.historyRounds) || 0;
  const limit = Math.max(0, r) * 2;
  const MAXC = Math.max(0, Number(maxChars ?? config.trigger?.historyMaxChars) || 0);
  /* ⚠️⚠️⚠️ 2026-11-27 改（用户：「**删掉条数限制，只留字数限制**」）——
   *   `historyRounds` 现在只是"**存多少**"的容量参考（`remember()` 里用它），
   *   不再当"取多少"的闸：
   *     · 配了 `historyMaxChars` ⇒ 轮数写 0 也照样取（按字数削）
   *     · 两个都没配 ⇒ 老行为（轮数 0 = 不给）
   *   ⚠️ 以前 `limit <= 0` 直接 `return []` ⇒ 那也是一种条数闸，现在不许它拦字数 ✓ */
  if (limit <= 0 && !MAXC) return [];
  let out = limit > 0 ? (limit >= list.length ? list.slice() : list.slice(-limit)) : list.slice();
  /* ⚠️⚠️⚠️ 2026-11-27 加**字数上限**（用户：「把全量聊天上下文限制也改成等量字数限制吧，
   *   **消息限制太机械了**」）——
   *
   *   原来全量这边只按「轮数 × 2」取条数 ⇒ 真人聊天长短差很多：
   *   短句时 60 条才 1 千多字（窗口浪费），长句时 60 条能有 8 千字（把 ctx 顶爆）✗
   *
   *   ⇒ 取完条数后再按**总字数**从新往旧削，上限走 `config.trigger.historyMaxChars`
   *      （不配 = 只按条数，老行为不变）。
   *   ⚠️ 从**最新那条往回**累加 ⇒ 保证"最近的话一定在" ✓
   *
   * ⚠️⚠️⚠️ 2026-12-03 20:30 改成**按桶削**（用户：「**history 的首字也做成按桶更新不行吗**」）——
   *   上面那套"逐条从新往旧累加"有个要命的副作用：**每轮超出的字数略有不同**
   *   ⇒ 每轮砍在**不同位置** ⇒ 服务端的前缀缓存**每轮都从不同处断** ⇒ history 那 9 千 token
   *   一次都拿不到缓存（实测 20:05 / 20:08 两次 `100% 相同` 的 system 仍然只有 82.8%）✗
   *   ⇒ 改成**桶对齐**：每 `BUCKET` 条算一桶，要削就**整桶整桶地削**（永远从最旧那头）。
   *     这样两次调用之间**桶边界完全一样**，差的只有末尾那几条 ⇒ 前缀能命中 ✓
   *     （跟 `ctx` 那套"按 10 分钟分桶"是同一个思路，只是粒度换成"条数"）
   *   ⚠️ 上限仍是 `historyMaxChars`，只是**削的粒度**变了 ⇒ 条数可能多一两条，可接受 ✓ */
  /* ⚠️ 桶大小 = 12 条（6 轮）。实测（`tools/__hist-bucket-test.mjs`）：
   *   BUCKET=6 时"连推 3 轮里有 2/3 次前缀稳定" ⇒ 也就是**每 3 轮断一次**，命中率只有 2/3 ✗
   *   调到 12 ⇒ 每 6 轮才断一次（5/6），而一次只丢 12 条（`historyMaxChars 10000` 下约 720 字，
   *   占 7%）⇒ 丢的是旧对话，代价可接受 ✓ */
  const BUCKET = 12;
  /* ⚠️⚠️⚠️ 2026-12-03 20:52 —— **加"高水位"，平时根本不丢**（用户：「**我不是说了按窗丢头部吗**」）。
   *   实测（`tools/__bucket-cache-proof.mjs`，真打 API）：
   *     · **只追加、不丢窗口** ⇒ miss **168**（**99.9%** 命中）✅
   *     · 窗口满了整体换窗    ⇒ miss 1,198（99.0%）
   *     · 每轮都削一点（上面那版）⇒ 每次都得重算整个 history ✗
   *   关键：**丢头部 = 前缀断**。只要这一轮不丢，history 就只是"末尾追加"，
   *   缓存能一路吃到倒数第二条 ✓
   *   ⇒ 触发条件从「超过 MAXC 就削」改成「超过 **MAXC × 1.25** 才削」：
   *     绝大多数轮次一个字都不丢，只有攒到高水位才整桶丢一次 ⇒ 命中率 ≈ 99% ✓
   *   （代价：条数在 MAXC~1.25MAXC 之间浮动，多出来那点 token 远小于"每次全量重算"） */
  const HIGH = Math.round(MAXC * 1.25);
  if (MAXC) {
    const 字数 = (arr) => arr.reduce((s, x) => s + String(x?.content ?? '').length + 6, 0);
    /* 平时不动 —— 没到高水位就直接返回（**这是命中的关键**） */
    if (字数(out) > HIGH) {
      /* 先把"不满一桶的尾巴"摘出来 —— 尾巴每轮都在长，不参与削的决策 */
      let 满 = out.length - (out.length % BUCKET);
      if (满 <= 0) 满 = 0;
      let 头 = out.slice(0, 满);
      const 尾 = out.slice(满);
      const 尾字数 = 字数(尾);
      /* 从最旧那头整桶整桶地丢，丢到 ≤ MAXC 为止 */
      while (头.length > 0 && 字数(头) + 尾字数 > MAXC) {
        头 = 头.slice(BUCKET);
      }
      /* 万一只剩尾巴还超（尾巴太长）⇒ 退化成老的逐条削，保证不超限 */
      if (字数(头) + 尾字数 > MAXC && 尾.length) {
        let sum = 0;
        let cut = 尾.length;
        for (let i = 尾.length - 1; i >= 0; i--) {
          const len = String(尾[i]?.content ?? '').length + 6;
          if (sum + len > MAXC) break;
          sum += len;
          cut = i;
        }
        return 尾.slice(cut);
      }
      out = 头.concat(尾);
    }
  }
  return out;
}

/**
 * 把某个历史时刻变成短标签：`[19:41] ` / `[昨天 19:41] ` / `[11/29 19:41] `
 *
 * ⚠️⚠️⚠️ 2026-12-11 加（用户：「**为什么现在还是会根据好几天前的消息来回话，
 *   是历史消息的时间标记还不够明显吗**」）——
 *
 *   查证：`remember()` 从 2026-12-07 起就**存了 `at`**（那条注释还写着"拼进 messages 时
 *   再加回去"），**但那一步从来没做** ⇒ `at` 跟着消息进 `messages` 却没人读，等于白存 ✗
 *   而 `recent`（ctx 段）那边一直有完整时间标记 —— **只有 history 这条路没时间**，
 *   于是几天前那句「我去睡了」看起来和刚说的一样 ✗
 *
 *   ⚠️ 时刻是**存下来就固定**的 ⇒ 历史文本一字不变 ⇒ **不影响前缀缓存** ✓
 *   ⚠️ 旧记录没有 `at` ⇒ 返回空串，不加前缀（不报错、不瞎编时间）✓
 */
export function whenTag(at, now = Date.now()) {
  const t = Number(at) || 0;
  /* ⚠️⚠️ 2026-12-12（用户第二次报「又读到好久以前的聊天了」）——
   *   存量条目（12-07 之前记的）**一条 at 都没有**，而它们恰恰就是"好久以前"的那批 ✗
   *   ⇒ **不能返回空串**（空串 = 不加标记 = 看起来和刚说的一样）。
   *   也不许瞎编时间 ⇒ 统一标一个诚实的 `[较早] `：模型至少知道"这不是刚才那句" ✓ */
  if (!t) return '[较早] ';
  const d = new Date(t);
  const dayStart = (x) => {
    const y = new Date(x);
    y.setHours(0, 0, 0, 0);
    return y.getTime();
  };
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const days = Math.round((dayStart(now) - dayStart(t)) / 86400000);
  if (days <= 0) return `[${hm}] `;
  if (days === 1) return `[昨天 ${hm}] `;
  if (days === 2) return `[前天 ${hm}] `;
  return `[${d.getMonth() + 1}/${d.getDate()} ${hm}] `;
}

export function remember(key, userText, assistantText) {
  ensureLoaded();
  const keep = Math.max(0, Number(config.trigger?.historyRounds) || 0) * 2;
  if (keep <= 0) return;

  const list = store.get(key) ?? [];
  /* ⚠️⚠️⚠️ 2026-12-07 加 at：**历史必须能看出是哪天说的**。
   *   现场（用户：「老是把以前的事当作今天发生的」）：
   *   拼给模型的历史只有「名字：内容」，一条时间都没有 ⇒ 昨天的事被当成刚发生的 ✗
   *   ⇒ 存的时候带上时刻；拼进 messages 时再加回去（旧记录没有 at 就不加，不报错）。
   *   ⚠️ 时刻存下后就固定 ⇒ 历史文本稳定，不影响前缀缓存 ✓ */
  const now = Date.now();
  list.push({ role: 'user', content: userText, at: now });
  list.push({ role: 'assistant', content: assistantText, at: now });

  // 只保留最近 cap 条（cap 是"给模型看的"的 KEEP_FACTOR 倍，留给剧情时拉长用）
  // ⚠️ 还要**至少够剧情那一档**（`quest.historyRoundsFactor` 被调大时不能反而拿不到）✓
  const cap = Math.max(keep * KEEP_FACTOR, questHistoryRounds() * 2);
  while (list.length > cap) list.shift();
  store.set(key, list);
  scheduleSave();
}

export function clearHistory(key) {
  ensureLoaded();
  store.delete(key);
  scheduleSave();
}

export function clearAll() {
  ensureLoaded();
  store.clear();
  scheduleSave();
}

export function stats() {
  ensureLoaded();
  return { sessions: store.size };
}
