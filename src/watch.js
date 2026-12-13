// 事件触发器（watch）—— 「等服务器有人上线就放歌」这类**条件触发**。
//
// 为什么不复用 `set_reminder`：那个是**时间触发**（到点喊一次）。
// 「等人上线」是**事件**，用 30 分钟定时去碰运气，人上来了它可能早过了、也可能还没到 ✗
//
// ⚠️ 触发之后**不替她执行动作**，而是构造一条和"到点任务"同款的对象交给
//    `bot.runDueTask()` —— 由她自己判断该干什么、自己调面板去做。
//    这样她保留控制权，"放歌放错"的责任链和现在一样（不会变成代码乱发命令）✓
//
// ⚠️ 和已有的 `server-watch.js`（「服务器重新开了 @ 我一下」）**不是一回事，别合并**：
//    · `server-watch.js`：订阅**服务器开关状态**的跃迁（复用 sessions 巡检），
//      命中就发**固定文案** + @ 那个人；
//    · 这个：盯**在线人数**（0→有人 / 有人→0），命中就**叫她**（`runDueTask`），
//      做什么由她自己定。
//    前者只需要知道"服开没开"，后者必须知道"有几个人" ⇒ 数据源不同，各跑各的 ✓
//
// ⚠️ 落盘：`state/watches.json`。重启不该丢条件（用户排的是"等一晚上"那种）。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';

const FILE = process.env.QQBOT_WATCH_FILE || join('state', 'watches.json');
const MAX_ITEMS = 20;
/** 同一条件两次触发的最小间隔（防"踢不掉"时每 30 秒喊她一次） */
const DEFAULT_COOLDOWN_MS = 2 * 60 * 1000;

/** 支持的条件（名字 → 人话）。只认这几种，别让她写别的进来。 */
export const CONDITIONS = {
  player_online: '有人上线（从 0 人变成有人）',
  all_offline: '人走光（从有人变成 0 人）',
  /* ⚠️⚠️ 2026-12-13 加回（用户截图：淅雨霁月说「**伺服器可用时请告诉我一声**」，
   *   她只口头答应「服务器一起来我就跟你说一声」，**一个工具都没调**，还编了句
   *   「刚才在备份，这会儿还离线着」—— 因为她压根没查 ✗）——
   *
   *   我 12-08 删掉过 `server_up`（理由："要另存上次在线状态，半成品"），
   *   但 `baseline` 现在能存"上一轮在不在"了 ⇒ 加回来 ✓ */
  server_up: '服务器开起来（从离线变成在线）',
  server_down: '服务器关掉（从在线变成离线）',
  /* ⚠️⚠️ 2026-12-08 加（用户：「**这个逻辑不对，是有人上服务器的时候才踢，
   *   不是马上检测服务器有没有人**」）——
   *
   *   现场：<主人> 说「检测到小豆上浮，直接执行重复杀死他的指令」，她答
   *   「服务器这会儿空着呢，小豆已经不在里面了」「之前挂着的那个一上来就杀的触发器还在」。
   *
   *   ⚠️ 问题：她挂的是 `player_online`（**任意人**上线），不是"小豆上线"⇒
   *      别人一上来也会触发"杀小豆" ✗（而且人不在就白杀一次）
   *   ⇒ 加这一种：**盯某个具体玩家**（名字对上才算），要 `target` ✓ */
  player_join: '某个指定玩家上线（要填 target 玩家名）',
};

function read() {
  try {
    const o = JSON.parse(readFileSync(FILE, 'utf8'));
    return o && Array.isArray(o.items) ? o : { items: [] };
  } catch { return { items: [] }; }
}

function write(o) {
  try {
    mkdirSync(dirname(FILE), { recursive: true });
    const tmp = FILE + '.tmp';
    writeFileSync(tmp, JSON.stringify(o, null, 2), 'utf8');
    renameSync(tmp, FILE);
    if (readFileSync(FILE)[0] === 0xef) throw new Error('写出 BOM 了');
  } catch (e) {
    throw new Error(`事件条件存不下来：${e.message}`);
  }
}

/** 加一个条件。`what` 是她到时候该做的事（用她自己的话说清）。 */
export function add({ groupId = '', server = '', condition = '', target = '', what = '', by = '', byName = '', until = 0, cooldownMs = 0 } = {}) {
  const cond = String(condition || '').trim();
  if (!CONDITIONS[cond]) throw new Error(`不认识的条件「${cond}」（只支持：${Object.keys(CONDITIONS).join(' / ')}）`);
  const w = String(what || '').trim();
  if (!w) throw new Error('得说清"到时候做什么"');
  const tgt = String(target || '').trim();
  if (cond === 'player_join' && !tgt) throw new Error('盯某个玩家上线时，必须给玩家名（target）');
  const st = read();
  if (st.items.length >= MAX_ITEMS) throw new Error(`条件已经挂到上限 ${MAX_ITEMS} 条了，先删几条`);
  /* ⚠️⚠️⚠️ 2026-12-13 加**去重**（用户：「**为什么刚才那个定时任务循环了**」）——
   *
   *   现场：`watches.json` 里有 **2 条一模一样的 `server_up`**（同群、同条件、同目的）
   *   ⇒ 22:13:21 和 22:13:22 **连发两条**，看起来就像"循环了" ✗
   *   （其中至少一条是我 18:41 测试时留下的 —— 只清了 `__t9.json`、忘了清 `watches.json`）
   *
   *   ⇒ **同一个群 + 同一个条件 + 同一个 target + 同一句"做什么" ⇒ 已经挂过就不再挂**，
   *     直接把旧的那条返回去（幂等），避免叠成两条同时触发 ✓ */
  const same = st.items.find((x) =>
    String(x.groupId) === String(groupId || '')
    && String(x.condition) === cond
    && String(x.target ?? '').toLowerCase() === tgt.toLowerCase()
    && String(x.what ?? '') === w
    && (!x.until || Date.now() <= x.until));
  if (same) return same;
  const item = {
    id: randomUUID().slice(0, 8),
    groupId: String(groupId || ''),
    server: String(server || '').trim(),
    condition: cond,
    /** ⚠️ 只有 player_join 用：要盯的那个玩家名（大小写不敏感，见 check） */
    target: tgt,
    what: w,
    by: String(by || ''),
    byName: String(byName || ''),
    until: Number(until) || 0,
    /* ⚠️ 2026-12-08 补：这个字段原来**没存** ⇒ 测试传 1ms 也被当成默认 2 分钟，
     *   第二次上线永远触发不了（实测 `再上线 触发: 0`）✗ */
    cooldownMs: Number(cooldownMs) > 0 ? Number(cooldownMs) : DEFAULT_COOLDOWN_MS,
    createdAt: Date.now(),
    // ⚠️ 基线：加进来那一刻的人数。第一次轮询用得上（避免"本来就有 1 人"立刻触发）
    baseline: null,
    /* ⚠️ 不是"触发过就作废"：只记最后一次触发的时间，配合冷却用（条件一直有效） */
    lastFiredAt: null,
    fireCount: 0,
  };
  st.items.push(item);
  write(st);
  return item;
}

export function listAll(groupId = '') {
  const st = read();
  return (groupId ? st.items.filter((x) => x.groupId === String(groupId)) : st.items)
    .filter((x) => !x.until || Date.now() <= x.until);
}

export function cancel(id) {
  const st = read();
  const i = st.items.findIndex((x) => x.id === String(id));
  if (i < 0) return false;
  st.items.splice(i, 1);
  write(st);
  return true;
}

/** 清掉过期的（**不再因为"触发过"就清掉** —— 条件是一直有效的，见 check 的注释） */
export function sweep(now = Date.now()) {
  const st = read();
  const before = st.items.length;
  st.items = st.items.filter((x) => {
    if (x.until && now > x.until) return false; // 期限到才清
    return true;
  });
  const removed = before - st.items.length;
  if (removed) write(st);
  return removed;
}

/**
 * 用"当前在线人数"检查所有条件，返回该触发的项（**不写 firedAt**，调用方成功后再 markFired）。
 * @param {(server: string) => Promise<{count:number, online:boolean}|null>} probe 按服务器名查在线人数
 */
export async function check(probe, now = Date.now()) {
  const st = read();
  const hits = [];
  let dirty = false;
  for (const x of st.items) {
    /* ⚠️⚠️ 2026-12-08 改（用户：「**我没说重复啊，我就说下次检测到才踢啊**」）——
     *
     *   我上一版把它做成**一次性**的（触发就 `firedAt`，之后永久跳过）⇒
     *   小豆被踢下去、下次再上线就**不会再动**了 ✗
     *   用户要的是：**这个条件一直有效** —— 每次他上线都要触发。
     *
     *   ⇒ 不再用 `firedAt` 排除；改成 `lastFiredAt` + **冷却**：
     *     同一条件在冷却期内不重复触发（防"踢不掉"时每 30 秒喊一次），
     *     过了冷却、且**重新满足跃迁条件**（下线又上线）就照常再触发 ✓ */
    if (x.until && now > x.until) continue;
    let cur = null;
    try { cur = await probe(x.server); } catch { cur = null; }
    if (!cur) continue; // 查不到就这轮不动（别把"没查到"当成"没人"）
    // ⚠️ 2026-12-08：`player_join` 盯的是**名字**（大小写不敏感），不是人数
    const names = (cur.names ?? []).map((n) => String(n).toLowerCase());
    const tgt = String(x.target ?? '').toLowerCase();
    const hasTgt = !!tgt && names.includes(tgt);
    /* ⚠️ 2026-12-13：`server_up` / `server_down` 盯的是**开关状态**（0=离线 1=在线） */
    const isOn = cur.online !== false;
    const isStateCond = x.condition === 'server_up' || x.condition === 'server_down';
    const baseOf = () => (x.condition === 'player_join' ? (hasTgt ? 1 : 0)
      : isStateCond ? (isOn ? 1 : 0)
        : (Number(cur.count) || 0));
    // 第一次见到这个条件 ⇒ 只记基线，不触发（避免"本来就在里面"立刻炸）
    if (x.baseline === null || x.baseline === undefined) {
      x.baseline = baseOf();
      dirty = true;
      continue;
    }
    const was = Number(x.baseline) || 0;
    const nowN = Number(cur.count) || 0;
    /* ⚠️⚠️⚠️ 2026-12-08 修（实测踩到）：
     *   **冷却必须放在"更新基线"之后**。放到前面的话，冷却期那次检查会 `continue`，
     *   基线就停在旧值 —— 实测：触发后立刻"下线"，那一次被冷却挡掉 ⇒ baseline 还是 1 ⇒
     *   他再上线时看不到 0→1 的跃迁 ⇒ **第二次上线不会再触发** ✗✗
     *   （日志：`下线后 baseline=1`）
     *   ⇒ 基线是**事实**，每轮都要更新；冷却只管"要不要喊她" ✓ */
    const fired =
      (x.condition === 'player_online' && was === 0 && nowN > 0) ||
      (x.condition === 'all_offline' && was > 0 && nowN === 0) ||
      /* ⚠️ 只在"上一轮不在 → 这一轮在"那一刻触发（不是"现在在"），
       *    所以不会每秒都喊她；也不管别人上线（只认 target）✓ */
      (x.condition === 'player_join' && was === 0 && hasTgt) ||
      (x.condition === 'server_up' && was === 0 && isOn) ||
      (x.condition === 'server_down' && was === 1 && !isOn);
    // 基线：player_join / server_* 记 0/1，其余记人数
    x.baseline = baseOf();
    dirty = true;
    if (!fired) continue;
    const cool = Number(x.cooldownMs) || DEFAULT_COOLDOWN_MS;
    if (Number(x.lastFiredAt) > 0 && now - Number(x.lastFiredAt) < cool) continue;
    hits.push({ ...x });
  }
  if (dirty) write(st);
  return hits;
}

export function markFired(id, at = Date.now()) {
  const st = read();
  const it = st.items.find((x) => x.id === String(id));
  if (!it) return false;
  /* ⚠️ 只记时间和次数，**不删、不作废** —— 条件一直有效，下次他再上线还要触发 ✓ */
  it.lastFiredAt = at;
  it.fireCount = (Number(it.fireCount) || 0) + 1;
  write(st);
  return true;
}

export function status() {
  const st = read();
  const now = Date.now();
  const live = st.items.filter((x) => !x.until || now <= x.until);
  return { total: st.items.length, live: live.length, items: live };
}
