/**
 * B 站视频分享（2026-10-15 要求）。
 *
 * 用户原话：
 *   「这个插件可以让 bot 也能看到 b 站视频，或者能自己分享视频吗」
 *   →「**A**（只发链接，让 QQ 自己展开），**先直接抓 b 站试试**」
 *   →「在发视频频率设置那里加个**看的视频的关键词**，要不然容易转群友都不感兴趣的视频」
 *   →「关键词是**列表**；**只在一档群发**，和日常事件一样有开启按钮，**默认关闭**」
 *   →「也加一个**立刻发送**按钮」
 *   →「**b站分享也要分群调节**」（← 2026-10-15 最后一条，本文件按这个改的）
 *
 * ## ⚠️ 参数**按群**（跟「日常事件」一套路子）
 *
 * 一律走 `paramsFor('biliShare', 群号)`：
 *   内置默认（`config.biliShare`）→ **`groupParams.<群>.biliShare` 的覆盖** ✓
 * 所以**每个群一套**：开关 / 关键词 / 每天条数 / 时段 / 冷却 / 概率 / 搜几条 ✓
 *
 * ⚠️ 状态（今天发了几条、上次何时发的）也**按群**记 —— 不然 A 群发了 B 群就发不了 ✗
 * ⚠️ 但"**发过哪些视频**"（去重池）是**共用**的 —— 同一条视频没必要发两个群 ✓
 *
 * ## ⚠️ 为什么是链接而不是卡片
 *
 * 2026-10-15 实测：`json` 段（小程序卡）和 `share` 段（链接卡）**协议端都回 ok**，
 * 但 QQ 那边显示「**发送者版本过低，无法展示内容**」⇒ 卡片这条路**被 QQ 封了** ✗
 * ⇒ 只能发**纯链接**（+ 官方样式的标题），让 QQ 自己决定要不要展开 ✓（用户选的 A 方案）
 *
 * ## ⚠️ 那"一句话"（一半概率）
 *
 * 用户：「一半概率会触发的 bot 自己对这个视频想说的话」+「**分条发送**」
 *   ⇒ **两条**：先她那句、隔一会儿再发「【标题】 链接」✓
 *   ⚠️ 想不出来 / 模型挂了 ⇒ **只发链接**（绝不发空消息）✓
 *
 * ## ⚠️ 限流（用户当初的顾虑）
 *
 * 用 `bilibili.js` 的 `topicVideos()` —— 走**搜索接口**，那边注释写明"**稳定可用**"
 * （会被限流的是 `space/arc` 那个）；它自带 `buvid3` 反风控 ✓
 * ⇒ 不需要额外做限流处理，但仍然**别太频**（每天 1 条的量 + 冷却）✓
 */
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync, unlinkSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { config, paramsFor, ROOT, stateDir } from './config.js';
import { log } from './log.js';

/** 这个群这一套参数（内置默认 + 按群覆盖）✓ */
function cfgFor(gid) {
  const p = paramsFor('biliShare', gid);
  return p && typeof p === 'object' ? p : {};
}

/** 有没有**任何一个**群开着（`index.js` 用它决定"要不要挂定时器"）✓ */
export function anyEnabled(groups = []) {
  const list = (Array.isArray(groups) ? groups : []).map(String).filter(Boolean);
  // ⚠️ 没传群就退回"号级那份开着吗"（老调用点 / 模拟面板都走这条）✓
  if (!list.length) return config.biliShare?.enable === true;
  return list.some((g) => cfgFor(g).enable === true);
}

/** 这个群的「B 站分享」开着吗 */
export function enabled(gid = '') {
  return cfgFor(gid).enable === true;
}

const STATE_FILE = process.env.QQBOT_BILI_SHARE_FILE
  ? join(ROOT, process.env.QQBOT_BILI_SHARE_FILE)
  : join(stateDir(), 'bili-share.json');

/* ── 跨号「这个群刚有人发过」的共享时间闸（2026-11-04 定） ──
 *
 * 用户原话：「**我就是说发的时间不要同时发，又没说不让第二个 bot 发**」
 *
 * ⚠️⚠️ 背景（真事故，2026-11-04 17:06）：
 *   `STATE_FILE` 是**按号分**的（主号 `state/bili-share.json`、爱音
 *   `state/accounts/<QQ>/bili-share.json`）⇒ 上面 2026-10-20 加的 `reload()`
 *   「重读共享状态」**根本没共享** ⇒ 两个号都以为自己今天还是 0/1 条 ⇒
 *   同一轮 tick 各发一条：17:06:04.**073** 爱音发 LoveLive 翻跳、
 *   17:06:04.**989** 主号发 LoveLive 合集，**相差 915 毫秒** ✗
 *   （`staggerMs` 那个相位错峰给的偏移太小，两个号正好撞在同一秒里）
 *
 * ✅ 修法（**不合并配额** —— 用户明确说两个号都该能发，只要求**时间错开**）：
 *   单独一个**跨号共用**的目录 `state/bili-share-gap/<群号>/`，只记一件事：
 *   **这个群上一次"开闸发出去"是哪一刻、谁发的**。
 *   · 距上次不足 `crossGapMs`（默认 10 分钟）⇒ 这次跳过，等下一轮（10 分钟后）再发 ✓
 *   · 各号自己的 `fired / target / sent` 一律不动 ⇒ **两个号照样都能发** ✓
 *
 * ⚠️⚠️ 抢闸为什么不用「unlink 再 wx 建锁文件」：
 *   两个进程同时醒来时，A 建好的锁可能被 B 的 `unlink` 删掉再重建
 *   ⇒ **两边都以为抢到了** ✗（今天就死在"同一秒"上，不能再留这种窗口）
 *   ⇒ 改成**插入后重读确认**：各自新建一个**唯一文件名**的记录（永不删别人的），
 *      写完立刻重扫一遍，窗口内**时刻最早**（同时刻按文件名）的那条算赢；
 *      输的那个删掉自己那条、当场让位 ✓
 *   ⚠️ 两个进程用的是**同一个确定性比较规则** ⇒ 结论一致，不会互相认为自己是赢家 ✓
 */
const GAP_DIR = join(ROOT, 'state', 'bili-share-gap');
const GAP_DEFAULT_MS = 10 * 60 * 1000;
const GAP_KEEP_MS = 24 * 3600 * 1000;

/** 读这个群的闸目录（按时刻升序；坏了/不存在的跳过） */
function gapScan(gid) {
  const dir = join(GAP_DIR, gid);
  let files = [];
  try { files = readdirSync(dir); } catch { return []; }
  const out = [];
  for (const f of files) {
    try {
      const j = JSON.parse(readFileSync(join(dir, f), 'utf8'));
      out.push({ file: f, at: Number(j?.at) || 0, by: String(j?.by ?? '') });
    } catch { /* 半截文件当没有 */ }
  }
  return out.sort((a, b) => a.at - b.at || (a.file < b.file ? -1 : 1));
}

/**
 * 抢「这个群现在归我发」。
 *
 * @returns {{ok:boolean, why?:string}}
 */
export function claimGap(gid, selfId = '', gapMs = GAP_DEFAULT_MS) {
  const g = String(gid ?? '').trim();
  if (!g) return { ok: false, why: '没给群号' };
  const dir = join(GAP_DIR, g);
  try { mkdirSync(dir, { recursive: true }); } catch { /* 已存在 */ }
  const now = Date.now();

  // 顺手清掉一天前的老记录（只删老到没人可能还在判定的那些）
  for (const x of gapScan(g)) {
    if (x.at && now - x.at > GAP_KEEP_MS) { try { unlinkSync(join(dir, x.file)); } catch { /* ignore */ } }
  }

  // ① 窗口内已经有人发过 ⇒ 这次让位
  const recent = gapScan(g).filter((x) => x.at && now - x.at < gapMs);
  if (recent.length) {
    const prev = recent[recent.length - 1];
    const wait = gapMs - (now - prev.at);
    const who = prev.by && prev.by !== String(selfId) ? `${prev.by} ` : '';
    return { ok: false, why: `这个群 ${Math.ceil(wait / 60000)} 分钟内刚由${who}号发过（时间错开）` };
  }

  // ② 写自己那条（文件名唯一 ⇒ 永不覆盖别人）
  const my = `${now}-${process.pid}-${Math.random().toString(36).slice(2, 8)}.json`;
  try {
    writeFileSync(join(dir, my), JSON.stringify({ at: now, by: String(selfId ?? '') }), 'utf8');
  } catch (e) {
    return { ok: false, why: `写闸失败：${e.message}` };
  }

  // ③ 重读确认：窗口内最早的那条才算赢（同时刻按文件名，两个进程算出同一个赢家）
  const all = gapScan(g).filter((x) => now - x.at < gapMs);
  if (all.length && all[0].file !== my) {
    try { unlinkSync(join(dir, my)); } catch { /* ignore */ }
    const w = all[0].by && all[0].by !== String(selfId) ? `${all[0].by} ` : '';
    return { ok: false, why: `另一个号（${w}号）同一刻也抢到了，它先发 ⇒ 这次让位` };
  }
  return { ok: true };
}

/** 让给下次（挑不到视频 / 发送失败时把闸还回去，别白占 10 分钟）—— 只删**自己**那条 */
export function releaseGap(gid, selfId = '') {
  const g = String(gid ?? '').trim();
  if (!g) return;
  const dir = join(GAP_DIR, g);
  const now = Date.now();
  const list = gapScan(g);
  const mine = list.filter(
    (x) => x.at && now - x.at < 5 * 60 * 1000 && (!selfId || x.by === String(selfId)),
  );
  for (const x of mine) {
    try { unlinkSync(join(dir, x.file)); } catch { /* ignore */ }
  }
}

/**
 * 落盘的状态（重启不能忘）：
 *   · `by[群]` = { fired, target, lastAt } —— **按群**记今天几条 / 上次何时发的 ✓
 *   · `sent`  = 发过的 BV（老的**共用**去重池，最多留 80 条；留着兜底 ✓）
 *   · `sentByGid[群]` = **这个群**发过的 BV（每组留 300 条）✓
 *     ⚠️⚠️ 2026-10-16 加（用户：「**注意同一个群发的视频不要有重复的**」）——
 *        原来只有那个**共用**、只留 80 条的池子 ⇒ 那个群发得多了、老记录被挤掉 ⇒
 *        **同一个群里又推一遍** ✗ ⇒ 现在**按群**记 ✓（跨群重复不再管：那本来就不算重复 ✓）
 */
let st = { day: '', by: {}, sent: [], sentByGid: {}, recent: {}, nowKw: {} };

const PER_GROUP_SENT_MAX = 800;
/** ⚠️ 2026-10-16：「**两个月清一次已发视频记录，要不然会无限堆**」⇒ 保留 60 天 ✓ */
const SENT_KEEP_DAYS = 60;

/**
 * 把"这个群发过的记录"里**太老的**清掉（保留 `keepDays` 天）—— **纯函数**，好测 ✓
 * @param {Array<{id:string, at:number}>} list
 * @returns {Array<{id:string, at:number}>}
 */
export function pruneSentEntries(list, now = Date.now(), keepDays = SENT_KEEP_DAYS) {
  const cut = now - Math.max(1, Number(keepDays) || SENT_KEEP_DAYS) * 24 * 60 * 60 * 1000;
  return (Array.isArray(list) ? list : [])
    .map((x) =>
      typeof x === 'string'
        ? { id: x, at: now } // ⚠️ 老格式（只有 id）⇒ 当"刚记的"看，两个月后自然淘汰 ✓
        : { id: String(x?.id ?? ''), at: Number(x?.at ?? 0) || now },
    )
    .filter((x) => x.id && x.at >= cut)
    .slice(-PER_GROUP_SENT_MAX);
}

function load() {
  try {
    const j = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
    const now = Date.now();
    st = {
      day: String(j?.day ?? ''),
      by: j?.by && typeof j.by === 'object' ? j.by : {},
      sent: Array.isArray(j?.sent) ? j.sent.map(String).slice(-80) : [],
      sentByGid:
        j?.sentByGid && typeof j.sentByGid === 'object' && !Array.isArray(j.sentByGid)
          ? Object.fromEntries(
              Object.entries(j.sentByGid).map(([k, v]) => [String(k), pruneSentEntries(v, now)]),
            )
          : {},
      // ⚠️ 2026-10-15：按群记「刚分享过什么」（标题 / UP / 简介）
      recent: j?.recent && typeof j.recent === 'object' ? j.recent : {},
      // ⚠️ 2026-10-16：界面「立刻发送」那格填过的词 / 评论选框（**按群记** ⇒ 刷新不丢 ✓）
      nowKw: j?.nowKw && typeof j.nowKw === 'object' && !Array.isArray(j.nowKw) ? j.nowKw : {},
    };
    // ⚠️ 老状态（升级前）里**没有** `sentByGid` ⇒ 这时才让那份共用池参与去重 ✓
    gidDataSeen = Object.values(st.sentByGid).some((v) => Array.isArray(v) && v.length > 0);
  } catch {
    /* 第一次还没有 */
  }
}

/** 这个群发过这条没有（**按群**判定 ✓） */
function isSent(gid, bvid) {
  const g = String(gid ?? '');
  const id = String(bvid ?? '');
  if (!id) return false;
  const mine = pruneSentEntries(st.sentByGid?.[g]);
  if (mine.some((x) => x.id === id)) return true;
  // ⚠️⚠️ 老状态兜底（**只在"按群记账"这套还没启用时**才看那份共用池）——
  //    升级前发的那些仍然挡得住（不会一升级又把最近 80 条推一遍 ✓）；
  //    一旦**任何**群按群记过一笔（`gidDataSeen`）⇒ 就彻底按群判 ⇒
  //    同一个视频**发到另一个群不算重复** ✓（用户要的就是"**同一个群**别重复"）
  if (!gidDataSeen && Array.isArray(st.sent) && st.sent.includes(id)) return true;
  return false;
}

/** "按群记账"这套有没有真的启用过（老状态升级用；见 `isSent`）✓ */
let gidDataSeen = false;

/** 记一笔"这个群发过这条" ✓（顺手把两个月前的老记录清掉 —— 用户要求 ✓） */
function markSent(gid, bvid) {
  const g = String(gid ?? '');
  const id = String(bvid ?? '');
  if (!g || !id) return;
  st.sentByGid ??= {};
  const cur = pruneSentEntries(st.sentByGid[g]);
  st.sentByGid[g] = pruneSentEntries([...cur.filter((x) => x.id !== id), { id, at: Date.now() }]);
  // ⚠️ 老那份共用池照旧维护（别的老代码/界面还看它 ✓）—— 但**不再参与去重**（见 `isSent`）
  st.sent = [...new Set([...st.sent, id])].slice(-80);
  gidDataSeen = true;
}

function save() {
  try {
    mkdirSync(stateDir(), { recursive: true });
    const tmp = `${STATE_FILE}.tmp`;
    writeFileSync(tmp, JSON.stringify(st, null, 2), 'utf8');
    renameSync(tmp, STATE_FILE);
  } catch (e) {
    log.debug(`[B站分享] 状态写不进去：${e.message}`);
  }
}
load();

/** 某个群的状态格子（没有就建） */
function slot(gid, create = true) {
  const g = String(gid ?? '').trim();
  if (!g) return null;
  if (!st.by[g] && create) st.by[g] = { fired: 0, target: 0, lastAt: 0, planAt: 0 };
  return st.by[g] ?? null;
}

function today(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 换天就把**所有群**的计数清掉（⚠️ 每次判定前都要调） */
function rollDay() {
  const t = today();
  if (st.day !== t) {
    st.day = t;
    for (const g of Object.keys(st.by)) {
      st.by[g].fired = 0;
      st.by[g].target = 0;
      st.by[g].lastAt = 0;
      st.by[g].planAt = 0;
    }
    save();
  }
}

/** 这个群今天打算发几条（`minPerDay`~`maxPerDay` 随机，**一天只摇一次**） */
function targetToday(gid) {
  rollDay();
  const s = slot(gid);
  if (!s) return 0;
  if (s.target > 0) return s.target;
  const w = cfgFor(gid);
  const lo = Math.max(0, Number(w.minPerDay) || 0);
  const hi = Math.max(lo, Number(w.maxPerDay) ?? lo);
  s.target = hi > 0 ? lo + Math.floor(Math.random() * (hi - lo + 1)) : lo;
  save();
  return s.target;
}

/**
 * **这个群**现在该不该发（纯判定，不发东西 —— 方便套件测）。
 *
 * @returns {{due:boolean, why:string}}
 */
export function due(gid, now = Date.now()) {
  const g = String(gid ?? '').trim();
  if (!g) return { due: false, why: '没给群号' };
  if (!enabled(g)) return { due: false, why: '这个群没开' };
  rollDay();
  // ① 关键词是空的 ⇒ 没法挑（用户明确要求"要有关键词，否则会转群友不感兴趣的"）
  const kws = keywordsOf(g);
  if (!kws.length) return { due: false, why: '这个群没配关键词（配了才会发）' };
  // ② 今天够了没
  const want = targetToday(g);
  if (want <= 0) return { due: false, why: '这个群今天的条数是 0' };
  const s = slot(g);
  if (!s) return { due: false, why: '没状态' };
  if (s.fired >= want) return { due: false, why: `这个群今天已经发够 ${s.fired}/${want} 条` };
  // ③ 时段（默认 9~23 点；⚠️ 半夜不发）
  const w = cfgFor(g);
  const dNow = new Date(now);
  const lo = Math.min(23, Math.max(0, Number(w.startHour ?? 9) || 0));
  const hi = Math.min(24, Math.max(1, Number(w.endHour ?? 23) || 23));
  const dLo = new Date(dNow); dLo.setHours(lo, 0, 0, 0);
  const dHi = new Date(dNow); dHi.setHours(hi, 0, 0, 0);
  const wStart = dLo.getTime();
  const wEnd = dHi.getTime();
  if (now < wStart || now >= wEnd) return { due: false, why: `不在时段（${lo}~${hi} 点）` };
  /* 2026-12-22：每天每群每条在 [startHour, endHour) 里随机排一个时刻（planAt，落盘），
   * 到点前不发；发完清掉 planAt，下一条重新随机，避免都挤在开窗那一刻 */
  const hm = (ts) => { const d = new Date(ts); const p = (n) => String(n).padStart(2, '0'); return `${p(d.getHours())}:${p(d.getMinutes())}`; };
  if (!s.planAt || s.planAt < wStart || s.planAt >= wEnd) {
    const from = Math.max(wStart, now);
    s.planAt = from + Math.floor(Math.random() * Math.max(1, wEnd - from));
    save();
  }
  if (now < s.planAt) return { due: false, why: `今天随机排到 ${hm(s.planAt)}（还没到）` };
  // ④ 冷却（两条之间至少隔这么久，默认 4 小时；**按群**算）
  const cool = Math.max(0, Number(w.cooldownMs ?? 4 * 3600 * 1000) || 0);
  if (s.lastAt && now - s.lastAt < cool) {
    s.planAt = 0;
    save();
    return { due: false, why: `冷却中（还要 ${Math.round((cool - (now - s.lastAt)) / 60000)} 分钟）` };
  }
  return { due: true, why: `该发（这个群今天第 ${s.fired + 1}/${want} 条，随机时刻 ${hm(s.planAt)}）` };
}

/** 这个群的关键词列表（一行一个；也认逗号/顿号分隔）✓ 去空、去重、太短的丢掉 */
export function keywordsOf(gid = '') {
  const raw = cfgFor(gid).keywords;
  const arr = Array.isArray(raw) ? raw : String(raw ?? '').split(/[\n,，、]/);
  const seen = new Set();
  const out = [];
  for (const x of arr) {
    const k = String(x ?? '').trim();
    // ⚠️ 去重这一步**必须和 `normalizeCfg` 一致** —— 不然"手写 yml 写重了"和
    //    "界面上填重了"会得到不一样的结果（套件【2】抓到的就是这个）✗
    if (k.length < 2 || seen.has(k)) continue;
    seen.add(k);
    out.push(k);
  }
  return out;
}

/** 所有**开着**并且**今天还没发够**的群（`index.js` 逐群看这个）✓ */
export function pendingGroups(groups = []) {
  return (Array.isArray(groups) ? groups : [])
    .map(String)
    .filter(Boolean)
    .filter((g) => due(g).due);
}

/**
 * 挑一条视频（关键词随机 ⇒ 搜 ⇒ **排除发过的** ⇒ 挑播放量最高的）。
 *
 * ⚠️⚠️ 2026-10-16 加（用户：「**把立即发送一条独立出来，单独给它加个关键词框，
 *    这样就不用动自动发送那里的设置了**」）——
 *    ⇒ `kws` 可以**临时传进来**（界面上"立刻发送"那格填的词）：
 *      只影响这一次手动发送，**不碰**这个群配置里的关键词 ✓
 *
 * @param {string} gid
 * @param {string[]} [kwsOverride] 这次就用这几个词（不给就按这个群的设置来）
 * @returns {Promise<{title:string, up:string, play:number, url:string, bvid:string, keyword:string}|null>}
 */
export async function pick(gid = '', kwsOverride = null) {
  if (pickerImpl) return pickerImpl(gid);
  return pickReal(gid, kwsOverride);
}

/** ⚠️ 套件要能换掉"真去搜 B 站"这一步（不然跑套件会真打接口）✓ 和项目里别的模块一个路子 */
let pickerImpl = null;
export function __setPicker(fn) {
  pickerImpl = typeof fn === 'function' ? fn : null;
}

async function pickReal(gid = '', kwsOverride = null) {
  const kws = (Array.isArray(kwsOverride) ? kwsOverride : []).map(String).filter(Boolean);
  const limit = Math.max(4, Math.min(20, Number(cfgFor(gid).maxResults ?? 8) || 8));
  const deny = cfgFor(gid).deny ? new RegExp(String(cfgFor(gid).deny)) : null;

 // ⚠️⚠️ 2026-10-16 说清了两者的区别：
  //   「和自动发送的框不同，那个是**每次发视频选一个关键词**，这个**是一次选多个关键词**」
  //   ⇒ · 自动那份：**随机挑一个**词搜，命中就拿（老逻辑 ✓）
  //      · 界面"立刻发送"那格填的：**这几个词一起搜**，
  //        从**合起来的结果**里挑播放量最高的那条 ✓（要一次试好几个词时不用来回改设置 ✓）
  if (kws.length) {
    const bili = await import('./bilibili.js');
    log.info(`[B站分享] 这次用**临时关键词一起搜**：${kws.join('、')}（不动群设置 ✓）`);
    const all = [];
    for (const kw of kws) {
      try {
        const list = await bili.topicVideos(kw, { limit, deny });
        for (const v of list ?? []) {
          if (v?.url && !isSent(gid, bvidOf(v.url))) all.push({ v, kw });
        }
      } catch (e) {
        log.warn(`[B站分享] 搜「${kw}」失败：${e.message}`);
      }
    }
    return bestOf(all);
  }

  const use = keywordsOf(gid);
  if (!use.length) return null;
  const bili = await import('./bilibili.js');
  // ⚠️ 打乱后依次试：某个关键词搜不到（或结果全发过）就换下一个 ✓
  const order = use.slice().sort(() => Math.random() - 0.5);
  for (const kw of order) {
    try {
      const list = await bili.topicVideos(kw, { limit, deny });
      const fresh = list.filter((v) => v.url && !isSent(gid, bvidOf(v.url)));
      if (!fresh.length) {
        log.info(`[B站分享] 「${kw}」搜到的都发过了，换下一个关键词`);
        continue;
      }
      // ⚠️ 挑**播放量最高的**那条（"播放量像样的" —— 太冷门的转过去群友没兴趣 ✗）
      return bestOf(fresh.map((v) => ({ v, kw })));
    } catch (e) {
      log.warn(`[B站分享] 搜「${kw}」失败：${e.message}`);
    }
  }
  return null;
}

/**
 * 从一堆候选里挑**播放量最高的那条** —— **纯函数**（多关键词合并那条路要用，也好测 ✓）
 * @param {Array<{v:object, kw:string}>} cands
 */
export function bestOf(cands = []) {
  const list = (Array.isArray(cands) ? cands : []).filter((x) => x?.v?.url);
  if (!list.length) return null;
  list.sort((a, b) => Number(b.v.play ?? 0) - Number(a.v.play ?? 0));
  const { v, kw } = list[0];
  return {
    title: v.title,
    up: v.up,
    play: v.play,
    url: v.url,
    bvid: bvidOf(v.url),
    keyword: kw,
    // ⚠️ 2026-10-15（用户：「bot 要知道视频大概讲了什么」）—— 简介来自搜索接口，
    //    不用额外打 view 接口（见 bilibili.js 的 biliSearch）
    desc: String(v.desc ?? ''),
  };
}

/** 从链接里抠出 BV 号（去重用） */
function bvidOf(url) {
  const m = /(BV[\w]{8,})/.exec(String(url ?? ''));
  return m ? m[1] : String(url ?? '');
}

/**
 * **她自己对这个视频想说的话**（2026-10-15 要求：「一半概率会触发」+「分条发送」）。
 *
 * @returns {Promise<string>} 没触发 / 想不出来 ⇒ `''`（那就只发链接那一条）✓
 */
async function myTake(gid, v, { force = null } = {}) {
  // ⚠️⚠️ 2026-10-16 加（用户：「**再独立加一个是否配 bot 自己评论的选框**」）——
  //    手动那一下可以**明确要带 / 明确不带**（`force:true/false`）✓
  //    ⚠️ 只影响这一次手动发送，**不动**这个群配置里那个概率 ✓
  if (force === false) return '';
  const w = cfgFor(gid);
  if (force !== true) {
    const chance = Math.min(1, Math.max(0, Number(w.chance ?? 0.5)));
    if (chance <= 0) return '';
    if (Math.random() >= chance) return ''; // ⚠️ 一半概率触发（用户要的"有时候才说"✓）
  }
  if (takeImpl) return takeImpl(gid, v); // 套件用
  try {
    const { phrase } = await import('./llm.js');
    let style = '';
    try {
      const persona = await import('./persona.js');
      style = String(persona.promptText?.('styleLine') ?? '');
    } catch {}
    const system = [
      '有个 QQ 群客服，刚在 B 站刷到一个视频，想把它**分享到群里**，先在群里**顺口说一句**她自己对这个视频的想法，等一下才把标题和链接贴出来。',
      style ? `\n她的说话风格（照这个来）：\n${style}` : '',
      '',
      '⚠️ 硬要求：',
      '- **一句话，12 个字以内** —— 就是随手打的那种，别长',
      '- 可以有态度：好笑 / 无语 / 感兴趣 / 看不上 / 吐槽，都行',
      '- 🚫 **别测评、别安利** —— 不要「值得一看」「强烈推荐」「这个视频讲了」这种',
      '- 🚫 别复述标题、别提"视频""播放量""我刷到""分享"这些字眼',
      '- 🚫 不加引号、不加书名号、不加表情符号，也不要写"我想说"',
      '- 只回那一句话本身，别的什么都别写 ✓',
    ]
      .filter((x) => x !== '')
      .join('\n');
    const user =
      `视频标题：${v.title}\nUP 主：${v.up}\n播放量：${v.play}\n` +
      (v.desc ? `简介：${v.desc}\n` : '') +
      `\n你打算把它**分享到群里给她们看**，先顺口说一句。`;
    const line = String((await phrase({ system, user, maxTokens: 60, timeoutMs: 8000 })) ?? '')
      .replace(/^["'「『]+|["'」』]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return line.slice(0, 40);
  } catch (e) {
    log.debug(`[B站分享] 想自己的话失败（那就只发链接）：${e.message}`);
    return '';
  }
}

/** ⚠️ 套件要能换掉"真去问模型"这一步（不然跑套件会真调模型）✓ */
let takeImpl = null;
export function __setTake(fn) {
  takeImpl = typeof fn === 'function' ? fn : null;
}

/**
 * 跑一次。
 *
 * · **定时那条路**（`force` 不给）：传进来的每个群**各判各的**，谁该发就发谁 ✓
 * · **界面上点「立刻发送」**（`force: true`）：跳过时段/冷却判定，**只发指定的那个群** ✓
 *   （仍然排除发过的、仍然记账 —— 手动发的也是"那个群今天的一条"）
 *
 * @param {object} bot
 * @param {string[]} groups 1 档群（**只在这些群里发**）
 * @param {{force?:boolean, groupId?:string}} [opts]
 * @returns {Promise<{sent:boolean, why:string, url?:string, gid?:string}>}
 */
export async function runOnce(bot, groups = [], { force = false, groupId = '', keywords = null, take = null } = {}) {
  const list = (Array.isArray(groups) ? groups : []).map(String).filter(Boolean);

  // ① 界面上手动点发：**就发它选的那个群**（没给群号才从 1 档群里随便挑）✓
  //    ⚠️ `keywords` / `take`：界面上"立刻发送"那两格填的**临时**选择 ⇒ 只影响这一次 ✓
  if (force) {
    const gid = String(groupId ?? '').trim() || list[0] || '';
    if (!gid) return { sent: false, why: '没有 1 档群' };
    return await sendOne(bot, gid, { force: true, keywords, take });
  }

  // ② 定时：逐群看谁该发（顺序随机，免得永远先照顾排前面的群）✓
  if (!list.length) return { sent: false, why: '没有 1 档群' };
  // ⚠️⚠️ 2026-10-20（用户：「两个 bot 会同时转发视频」）：判定前**先重读共享状态** ——
  //    每个号是独立进程，内存里那份是启动时读的；别的号刚发完落盘的 `lastAt`
  //    不重读就看不见 ⇒ 三个号一起判"该发" ⇒ 同时转发 ✗（重读后共享冷却真正生效 ✓）
  //    ⚠️ 只重读这条**定时**路；「立刻发送」在上面那个分支里已经 return 了，
  //       不会被这里拦（用户手动点的就该发 ✓）
  reload();
  const order = list.slice().sort(() => Math.random() - 0.5);
  let lastWhy = '今天都不用发';
  for (const gid of order) {
    const r = await sendOne(bot, gid, { force: false });
    if (r.sent) return r;
    lastWhy = r.why;
  }
  return { sent: false, why: lastWhy };
}

/** 给一个群发一条（判定 + 挑 + 发 + 记账） */
async function sendOne(bot, gid, { force = false, keywords = null, take = null } = {}) {
  const g = String(gid ?? '').trim();
  const d = force ? { due: true, why: '界面上手动点发' } : due(g);
  if (!d.due) return { sent: false, why: d.why, gid: g };

 /* ── 跨号时间闸（2026-11-04：「发的时间不要同时发，又没说两个号不能都发」）──
   *   · 手动点发：**优先**，把位子直接拿过来（它本来就不该被规则拦）
   *   · 定时：抢不到就这次不发，等下一轮（10 分钟后）✓
   *   ⚠️ 这里**不看、也不动**本号自己的 `fired/target` ⇒ 两个号照样都能发 ✓
   */
  const gapMs = Math.max(60000, Number(cfgFor(g).crossGapMs ?? GAP_DEFAULT_MS) || GAP_DEFAULT_MS);
  if (force) {
    // 手动点发：**只占位、不看闸**（用户点的那条就该发；后面定时的会被挡掉）
    claimGap(g, bot?.selfId, 0);
  } else {
    const gap = claimGap(g, bot?.selfId, gapMs);
    if (!gap.ok) {
      log.info(`[B站分享] 群 ${g} 这次不发：${gap.why}`);
      return { sent: false, why: gap.why, gid: g, gap: true };
    }
  }

  const v = await pick(g, keywords);
  if (!v) {
    releaseGap(g, bot?.selfId); // 没挑到视频 ⇒ 把位子还回去，别白占 10 分钟
    return { sent: false, why: '没挑到能发的视频', gid: g };
  }

  // ⚠️⚠️ 2026-10-16 兜底一道（用户：「**注意同一个群发的视频不要有重复的**」）——
  //    `pickReal` 里已经按群过滤过一次，这里**再挡一道**：
  //      · "立刻发送"那条路可以带着**临时关键词**走，套件/别处也可能直接调 `pick`；
  //      · 真正的重复对群友来说是**一眼可见**的尴尬 ⇒ 多一道就多一层保险 ✓
  //    ⚠️ **只挡同一个群** —— 同一个视频发到**另一个**群不算重复（本来就不算 ✓）
  if (isSent(g, v.bvid ?? bvidOf(v.url))) {
    log.info(`[B站分享] 群 ${g} 已经发过「${v.title}」⇒ 跳过（不重复发 ✓）`);
    releaseGap(g, bot?.selfId); // 没真发出去 ⇒ 闸还回去
    return { sent: false, why: '这条在这个群发过了', gid: g, dup: true };
  }

  // ⚠️ 只发**链接 + 标题**（用户选的 A 方案 —— 卡片发不出去，见文件头那段实测）✗
  //
 // ⚠️⚠️ 2026-10-15给了**真实样例**（他自己复制的一条 B 站分享）：
  //    「【余承东:尊界…】 https://www.bilibili.com/video/BV1ropy6HEGw/?share_source=copy_web&vd_source=4cc0…」
  //    ⇒ 两处照抄：
  //      ① 「**【标题】 链接**」这个样式 ✓
  //      ② 链接带上 **`?share_source=copy_web`** —— 那才是"复制来的分享"的样子 ✓
  //    ⚠️ **`vd_source` 不抄** —— 那是**用户个人**的分享追踪码（每个人不一样）✗

  // ⚠️⚠️ 用户：「再加一个**一半概率**会触发的 bot 自己对这个视频想说的话」+「**分条发送**」
  //    ⇒ **两条**：先一句她自己的话（像随手打的），隔一会儿再甩出「【标题】 链接」✓
  const take2 = await myTake(g, v, { force: take });
  if (take2) {
    try {
      await bot.sendText({ message_type: 'group', group_id: g }, take2);
    } catch (e) {
      log.warn(`[B站分享] 那句想法没发出去（不影响发链接）：${e.message}`);
    }
    // ⚠️ 分条间隔：**像人打完一句再贴链接** —— 带随机抖动，别每次都一个数 ✓
    const gap = Math.max(300, Number(cfgFor(g).gapMs ?? 1500) || 1500);
    await new Promise((r) => setTimeout(r, gap * (0.7 + Math.random() * 0.6)));
  }

  const base = String(v.url ?? '');
  const shareUrl = base.includes('?')
    ? base
    : `${base}${base.endsWith('/') ? '' : '/'}?share_source=copy_web`;
  const text = `【${v.title}】 ${shareUrl}`;
  try {
    await bot.sendText({ message_type: 'group', group_id: g }, text);
  } catch (e) {
    log.warn(`[B站分享] 发到群 ${g} 失败：${e.message}`);
    releaseGap(g, bot?.selfId); // 没发成功 ⇒ 闸还回去（否则这个群白等 10 分钟）
    return { sent: false, why: `发送失败：${e.message}`, gid: g };
  }
  const s = slot(g) ?? { fired: 0, target: 0, lastAt: 0, planAt: 0 };
  s.fired += 1;
  s.lastAt = Date.now();
  s.planAt = 0;
  st.sent = [...st.sent, v.bvid].slice(-80);
  // ⚠️ 2026-10-16：**按群**也记一笔（同一个群不许重复发同一条 ✓，见 `isSent`）
  markSent(g, v.bvid);
  // ⚠️⚠️ 2026-10-15 加（用户：「**bot 要知道她自己在分享视频，也要知道视频大概讲了什么**」）：
  //    把这次分享的内容按群记下来 —— 之后有人问「祥祥你发这个干嘛」，
  //    拼提示词时会通过 `shareNote()` 注入回去 ✓
  st.recent = {
    ...(st.recent ?? {}),
    [g]: {
      bvid: v.bvid,
      title: v.title,
      up: v.up,
      play: v.play,
      desc: String(v.desc ?? ''),
      at: Date.now(),
    },
  };
  save();
  log.info(
    `[B站分享] 群 ${g} 发了第 ${s.fired} 条（关键词「${v.keyword}」｜${v.up}｜${v.play} 播放）：${v.title}`,
  );
  return { sent: true, why: d.why, url: v.url, gid: g, title: v.title };
}

/**
 * ⚠️⚠️ 2026-10-16 加（用户：「**独立视频发送那里的关键词框还是没有被保存**」）——
 *
 * 那个框（界面上的「立刻发送一条」）本来是**纯临时**的：填完点发送、一刷新就空了 ✗
 * ⇒ 现在**按群记下来**（落盘 ⇒ 重启也不忘 ✓）：
 *   · 填过就记住，打开界面时填回框里 ✓
 *   · ⚠️ 记住的只是**那个框里的内容** —— **不动**自动发送那份设置
 *     （那正是用户要的："这样就不用动自动发送那里的设置了" ✓）
 *
 * @returns {{keywords:string, take:boolean|null, at:number}}
 */
export function nowPick(gid = '') {
  const g = String(gid ?? '').trim();
  const one = g ? st.nowKw?.[g] : null;
  return {
    keywords: String(one?.keywords ?? ''),
    take: typeof one?.take === 'boolean' ? one.take : null,
    at: Number(one?.at ?? 0) || 0,
  };
}

/** 把"立刻发送"那格的内容记下来（**空字符串也记** —— 他清空了就该记住是空的 ✓） */
export function saveNowPick(gid = '', { keywords, take } = {}) {
  const g = String(gid ?? '').trim();
  if (!g) return false;
  st.nowKw ??= {};
  const cur = st.nowKw[g] ?? {};
  st.nowKw[g] = {
    keywords: keywords === undefined ? String(cur.keywords ?? '') : String(keywords ?? ''),
    // ⚠️ `take` 不给（没传 / 传了 null）⇒ 沿用上次那个选框 ✓
    take: typeof take === 'boolean' ? take : typeof cur.take === 'boolean' ? cur.take : null,
    at: Date.now(),
  };
  save();
  return true;
}

/** 状态（界面上那个"当天状态"用它 —— 按群看）✓ */
export function status(gid = '') {
  rollDay();
  const g = String(gid ?? '').trim();
  const s = g ? slot(g) : null;
  const p = nowPick(g);
  return {
    enable: g ? enabled(g) : config.biliShare?.enable === true,
    keywords: keywordsOf(g),
    fired: s?.fired ?? 0,
    target: g ? targetToday(g) : 0,
    // ⚠️ 2026-10-16：给群号时报**这个群**去重池的条数（按群去重、**只留两个月** ✓）
    sentCount: g ? pruneSentEntries(st.sentByGid?.[g]).length : st.sent.length,
    sentKeepDays: SENT_KEEP_DAYS,
    lastAt: s?.lastAt ?? 0,
    // ⚠️⚠️ 2026-10-16 加（用户：「**独立视频发送那里的关键词框还是没有被保存**」）——
    //    手动那格填的词 / 那个评论选框**按群记下来**，界面打开时填回去 ✓
    nowKeywords: p.keywords,
    nowTake: p.take,
    next: g ? due(g) : { due: false, why: '没给群号' },
  };
}

export function __reset() {
  st = { day: '', by: {}, sent: [], sentByGid: {}, recent: {}, nowKw: {} };
  gidDataSeen = false; // 重置后"按群记账"从头开始 ⇒ 老兜底那道也恢复（套件要用 ✓）
  save();
}

/** ⚠️ 仅供套件：拿到**内部状态**的引用（生产代码不要用 —— 和 `recent.js` 的 `__storeForTest` 同一个惯例） */
export function __stForTest() {
  return st;
}

/**
 * ⚠️⚠️ 2026-10-20 加（用户：「**转发视频的随机时间还有点问题，有时候两个 bot 会同时转发视频**」）：
 *
 * **根因**：每个 QQ 号是一个**独立进程**，各自的 `st`（冷却 / 条数 / 去重池）都只在
 *   **启动那一刻**从共享文件读一次 ⇒ 三个号各自判"该发了"，谁先挑到谁就发 ——
 *   表现就是**两个号几乎同时转发视频** ✗（发完各自写回同一个文件，后写的还把先写的
 *   `lastAt` 冲掉 ⇒ 连冷却都被冲没了）。
 *
 * 状态文件本来就是**三个进程共用**的（`state/bili-share.json`）⇒ 修法不是新建文件，
 *   而是**每次判定前重读一遍**：A 号刚发完落盘的 `lastAt`，B 号重读后立刻看得见 ⇒
 *   共享冷却真正生效 ✓
 *
 * ⚠️ 只在**定时判定**这条路上重读（`runOnce` 非 force）：
 *   · 「立刻发送」是用户手动点的，**就该发**（重读反而可能把它拦掉 ✗）；
 *   · 文件很小（几十 KB），10 分钟一次的重读开销可以忽略 ✓
 */
export function reload() {
  load();
}

/**
 * **号间错峰**：同一个 tick 时间点，三个号的进程会**同时**醒来判定 ⇒
 *   即便共享了状态，同一秒内的两次判定还是会互相看不见（竞态窗口）。
 * ⇒ 给每个号一个**固定的、互不相同的**相位偏移（拿号的尾巴算哈希，
 *   稳定 —— 重启之后同一号还是同一个偏移），把"同时醒"错开成"先后醒" ✓
 *
 * @param {string} selfId 这个号的 QQ
 * @param {number} every 定时器间隔（毫秒；偏移不会超过它的一半）
 * @returns {number} 毫秒偏移（0 ~ every/2）
 */
export function staggerMs(selfId, every = 10 * 60 * 1000) {
  const s = String(selfId ?? '').trim();
  const span = Math.max(60000, Math.floor(Number(every) / 2));
  if (!s) return 0;
  // 号尾三位当种子 —— 简单、稳定、不同号之间够分散
  let h = 0;
  for (const ch of s.slice(-3)) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return h % span;
}

/**
 * **她刚刚在这个群里分享过什么**（2026-10-15 要求）。
 *
 * 用户原话：「**bot 要知道她自己在分享视频，也要知道视频大概讲了什么**」。
 * 起因：她在群里甩了条标着「爱祥」的链接，爱音跑来问「你发这个干嘛呀」，
 * 而她自己**不知道那条是自己分享的、也不知道视频讲的是什么** ✗
 *
 * @param {string} gid
 * @param {number} [withinMs] 多久之内算「刚刚」（默认 6 小时 —— 隔夜了就别再当「刚发的」）
 * @returns {{bvid:string,title:string,up:string,play:number,desc:string,at:number}|null}
 */
export function recentShareFor(gid = '', withinMs = 6 * 3600 * 1000) {
  const g = String(gid ?? '').trim();
  if (!g) return null;
  const r = st.recent?.[g];
  if (!r || !r.title) return null;
  if (Date.now() - Number(r.at ?? 0) > withinMs) return null;
  return r;
}

/** 上一轮 `warmBiliLinks()` 抓到的东西（同一轮内马上用，不跨轮） */
let _lastLinkInfo = [];

/**
 * 把这几段文字里的 B 站链接**先抓一遍**（2026-10-16 加）。
 *
 * 用户截图：「**saki 回应的有点不对，最好 saki 也去看一遍视频的大概再回**」——
 *   群里（群友 / 同类）甩链接时，她原来只知道"有个链接"，不知道视频讲什么 ⇒
 *   只能回「你笑点是不是有点低」这种没接内容的话 ✗
 *
 * ⚠️ **必须在拼提示词之前 await 它**（拼提示词那儿是同步的）。
 * ⚠️ 只抓**没缓存过的**、**只抓最新那一条**（⚠️ 别列多条 —— 用户：「不要对甩过来的视频**计数**，不像人类」✗） —— 它挡在回复前面，别把节奏拖住 ✗
 * ⚠️ 失败就算了（返回空，不影响回话）✓
 */
export async function warmBiliLinks(texts = []) {
  _lastLinkInfo = [];
  try {
    const bili = await import('./bilibili.js');
    const bvs = [];
    for (const t of Array.isArray(texts) ? texts : []) {
      for (const bv of bili.pickVideoIds(t)) if (!bvs.includes(bv)) bvs.push(bv);
      if (bvs.length >= 1) break;
    }
    for (const bv of bvs.slice(0, 1)) {
      const info = await bili.videoInfo(bv);
      if (info) _lastLinkInfo.push(info);
    }
  } catch (e) {
    log.debug(`[B站分享] 预热链接失败：${e.message}`);
  }
  return _lastLinkInfo;
}

/**
 * 把刚抓到的链接信息拼成一段提示词（没有就返回空串）。
 *
 * ⚠️ 跟 `shareNote()` 分工不同：那个说的是"**你自己**分享的"，
 *    这个说的是"**群里刚才那条链接**"（**谁发的都可能**）✓
 */
export function linkNote() {
  if (!_lastLinkInfo.length) return '';
  const lines = _lastLinkInfo.map((v) => {
    const bits = [`《${v.title}》`];
    if (v.up) bits.push(`UP：${v.up}`);
    if (v.desc) bits.push(`简介：${v.desc}`);
    return `- ${bits.join('｜')}`;
  });
  return [
    '',
    '## ⚠️ 群里刚才那条 B 站链接，**你点开看过了**',
    ...lines,
    '',
    '⚠️ 规矩：',
    '- 上面就是**那支视频大概是什么** —— 有人甩链接、或者聊到它的时候，**照这个接** ✓',
    '- 🚫 **别把简介念出来**、别逐条复述、也别写"视频简介说…"这种话 ✗',
    '- ✅ 就当你自己刷到过：可以评一句、可以吐槽、可以只接半句 —— 跟平时说话一样 ✓',
    '',
  ].join('\n');
}

/**
 * 把「你刚分享过这个视频」拼成一段提示词（没分享过就返回空串）。
 *
 * ⚠️ 三条讲究：
 *   · 点明**那是她自己发的** —— 不然她会当成「群友丢过来一条链接」；
 *   · 把**简介**给她 —— 有人问「这视频讲啥的」她答得上来；
 *   · 🚫 但**别让她复述简介** —— 她是随手分享、顺口聊两句，不是念说明书 ✓
 */
export function shareNote(gid = '') {
  const r = recentShareFor(gid);
  if (!r) return '';
  const mins = Math.max(1, Math.round((Date.now() - Number(r.at ?? 0)) / 60000));
  const ago = mins < 60 ? `${mins} 分钟前` : `${Math.round(mins / 60)} 小时前`;
  return [
    '',
    '## ⚠️ 你刚刚自己在这个群里分享过一个视频',
    `（${ago} —— 那条「**【标题】** + 链接」是**你自己**发的，不是群友发的）`,
    `- 标题：${r.title}`,
    r.up ? `- UP 主：${r.up}` : '',
    r.desc ? `- 简介（这视频大概讲什么）：${r.desc}` : '- 简介：这个视频没写简介',
    '',
    '⚠️ 规矩：',
    '- 那是**你自己**分享的（刷到个东西顺手甩群里）—— 别问「谁发的」「这是什么」✗',
    '- 有人问起，就**照上面那点内容**说一句，或者照你的性格含糊过去；',
    '- 🚫 **别复述简介原文**、别安利、别一本正经点评；跟平时在群里说话一个样子 ✓',
    '',
  ]
    .filter((x) => x !== '')
    .join('\n');
}

/**
 * 界面上填的那些值 ⇒ **规范化之后的配置**（夹取范围 + 去空去重）。
 *
 * ⚠️ 抽出来放这儿（而不是写在 webui 里）的理由：**界面和配置文件两条路要同一套规矩** ——
 *    否则手写 yml 的人能填出界面填不出来的值（比如 `maxPerDay: 999`）✗
 *
 * @param {object} body 界面发来的原始值
 * @returns {object} 可以直接写进 `groupParams.<群>.biliShare` 的覆盖项
 */
export function normalizeCfg(body = {}) {
  const b = body && typeof body === 'object' ? body : {};
  // 关键词：数组 / 字符串（换行、逗号、顿号都认）⇒ 去空、去重、封顶 30 个
  const rawKw = Array.isArray(b.keywords) ? b.keywords : String(b.keywords ?? '').split(/[\n,，、]/);
  const seen = new Set();
  const keywords = [];
  for (const x of rawKw) {
    const k = String(x ?? '').trim();
    if (k.length < 2 || k.length > 40 || seen.has(k)) continue;
    seen.add(k);
    keywords.push(k);
    if (keywords.length >= 30) break;
  }
  const num = (v, lo, hi, dflt) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return dflt;
    return Math.min(hi, Math.max(lo, Math.round(n)));
  };
  let lo = num(b.minPerDay, 0, 20, 1);
  let hi = num(b.maxPerDay, 0, 20, 1);
  if (hi < lo) [lo, hi] = [hi, lo]; // 写反了也不倒着算 ✓
  let sh = num(b.startHour, 0, 23, 9);
  let eh = num(b.endHour, 1, 24, 23);
  if (eh <= sh) eh = Math.min(24, sh + 1);
  return {
    enable: b.enable === true,
    keywords,
    minPerDay: lo,
    maxPerDay: hi,
    startHour: sh,
    endHour: eh,
    // 冷却：最短 10 分钟（再短就是刷屏了），最长 24 小时
    cooldownMs: num(b.cooldownMinutes, 10, 1440, 240) * 60 * 1000,
    maxResults: num(b.maxResults, 4, 20, 8),
    // ⚠️ 界面上填的是**百分比**（0~100），存的是 0~1 ✓（用户说的"一半概率"= 50）
    chance: num(b.chancePercent, 0, 100, 50) / 100,
    deny: String(b.deny ?? '').trim().slice(0, 80),
  };
}

/** 给界面看的**可编辑值**（冷却换算成分钟 —— 界面上填分钟比填毫秒友好）✓ 按群 */
export function uiCfg(gid = '') {
  const w = cfgFor(gid);
  return {
    enable: w.enable === true,
    keywords: keywordsOf(gid),
    minPerDay: Number(w.minPerDay ?? 1),
    maxPerDay: Number(w.maxPerDay ?? 1),
    startHour: Number(w.startHour ?? 9),
    endHour: Number(w.endHour ?? 23),
    cooldownMinutes: Math.round(Number(w.cooldownMs ?? 4 * 3600 * 1000) / 60000),
    maxResults: Number(w.maxResults ?? 8),
    chancePercent: Math.round(Math.min(1, Math.max(0, Number(w.chance ?? 0.5))) * 100),
    deny: String(w.deny ?? ''),
  };
}
