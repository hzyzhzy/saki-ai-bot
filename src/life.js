/**
 * 一级随机事件 —— 「祥子今天身上发生的一件小事」。
 *
 * ## 它在这一整套里的位置
 *
 * ```
 * life-events.md（可编辑的事件库 + 时段表）
 *        ↓  按**当前时段**抽一条
 *   plan()   排程：随机 + 冷却 + 每天上限 + 0-7 点不发
 *        ↓
 *   compose()  交给模型，按人设 + **最近的故事线**说成一句群消息
 *        ↓
 *   commit()   记已发 + 排下一次；同时把这件事写进 storyline
 * ```
 *
 * ## 三条设计约束（都不是随手定的）
 *
 * **① 事件库只写「发生了什么」，不写台词。**
 *    这个项目踩过一次：提示词里放了例句，模型逐字抄（TODO 的 K 节）。
 *
 * **② 节奏是「随机 + 冷却」，不是纯随机**（用户 2026-09-15 明确补的）。
 *    纯随机撒点会撞出两条隔八分钟的消息 —— 那比定时还假。
 *    所以：每天先定目标条数 → 在允许时段里**分段随机**取点 →
 *    且**两条之间强制最小间隔**（`cooldownMs`，默认 90 分钟）。
 *
 * **③ 掉线期间不许"迟到补发"。**
 *    这个号每几小时就被踢一次（实测 09-13 / 09-14 各 6 次），
 *    而"午饭被偷"这件事在晚上十点发出来非常怪。
 *    所以错过超过 `lateToleranceMs`（默认 30 分钟）就**直接跳过、重排**。
 *
 * ## 落盘
 *
 * `state/life.json`（`QQBOT_LIFE_FILE` 可改，测试用），原子写。
 */
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { config, ROOT, KNOWLEDGE_DIR, paramsFor, stateDir } from './config.js';
import { log } from './log.js';
import { phrase } from './llm.js';
import * as storyline from './storyline.js';
import * as holiday from './holiday.js';
// ⚠️ 2026-10-09 加：生日（用户要「随机事件和剧情里能出现**互相庆祝生日**的好事」）。
import * as birthday from './birthday.js';
// ⚠️ 2026-10-09 加：**群友**的生日（好感度 90 以上才祝贺）—— 用户：「还可以对好感度 90
//    以上群友庆祝生日，日期直接从个人名片那里取」。
import * as memberBirthday from './member-birthday.js';
import { personaText, castBlock, personaDataFile } from './knowledge.js';
import * as persona from './persona.js';
// ⚠️ 2026-10-04：套话句式（「谁也没喊谁」）的二次改写 —— 见 `src/rewrite.js` 顶部
import { naturalize } from './rewrite.js';
// ⚠️ 2026-10-11 加：生日那一段要**看群里最近说过什么**（跨机器去重靠群消息，见下）
import * as recent from './recent.js'
import * as sleepMode from './sleep.js';

// ⚠️ 2026-09-21：事件库是**角色专属**的（换个角色"今天遇到什么事"完全不同），
//    所以跟着人设包走（`personas/<id>/life-events.md`）。
//    `personaDataFile()` = 人设包优先、共用 `knowledge/` 回落。
//
// ⚠️⚠️ 2026-09-30 修：这里原来是 `const FILE = personaDataFile(...)` ——
//    **模块加载那一刻**就把路径钉死了。后果（实测踩到）：
//      · 用户在界面上**热切换人设包**，FILE 还指着旧包的路径；
//      · 包里缺这份文件时它会回落到 `knowledge/life-events.md`，
//        之后**再把文件补进包里也不会生效**（一直报
//        「日常事件库读不到（ENOENT …knowledge\life-events.md）」，
//        而文件其实已经躺在 `personas/<id>/` 里了）。
//    ⇒ 改成**每次读盘时现算**（`personaDataFile` 自己就是现算的）。
function file() {
  return personaDataFile('life-events.md');
}

const STATE_FILE = process.env.QQBOT_LIFE_FILE
  ? join(ROOT, process.env.QQBOT_LIFE_FILE)
  : join(stateDir(), 'life.json');

/**
 * ⚠️⚠️ 2026-10-13 加（用户截图：同一个群里同一条事件 15 分钟内出现了两遍）：
 *
 *   真因**不在计划器**，在回执 —— 现场日志：
 *     [12:21:05] [分条] 第 1/1 条发送失败：retcode=100 send reply … timed out after 15000
 *     [12:21:05] [日常] 群 X「天台上有别人在，她端着饭换了个地方」→ ❌ 没发出去 → 不记账，顺延重排
 *     [12:36:15] [日常] 群 X「天台上有别人在，她端着饭换了个地方」→ ❌ 没发出去   ← 又抽到同一条
 *   而用户截图里那句话**就在群里** ⇒ 「回执超时」**不等于没发到** ⇒
 *   不记账 + 顺延重排 = 同一句话再发一遍 ✗
 *
 *   ⇒ 发失败（含超时这种"不确定到没到"的）之后，**这条文本在这个群里冷藏 45 分钟**：
 *     `plan()` 抽池子时把它剔掉，重排就会抽到别的事，而不是把同一句再顶上去。
 *   ⚠️ 只冷藏"文本"，**不记账**（`fired` 照旧不加，今天该发的条数不会少）✓
 */
const FAIL_COOLDOWN_MS = 45 * 60 * 1000;

// ─────────────────────────────────────────────────────────────
// 事件库解析
// ─────────────────────────────────────────────────────────────

/** @type {Array<{name:string, startMin:number, endMin:number, templates:Array<{w:number,text:string,tags:string[]}>}>} */
let slots = [];
let loadedAt = 0;

/** 把 `HH:MM` 变成"当天第几分钟" */
function toMin(hh, mm) {
  return Number(hh) * 60 + Number(mm);
}

/**
 * 解析 `life-events.md`（**人设包里那份** —— `personaDataFile('life-events.md')`）。
 *
 * 只认两种行（其余一律忽略，所以你可以在里面随便写注释）：
 *   `### 名字 07:00-09:00`        ← 时段
 *   `- 权重 | 事件内容 #标签`      ← 事件（权重 1-5，`#标签` 可有可无、可多个）
 */
export function parse(text) {
  const out = [];
  let cur = null;
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('<!--')) continue;
    // ⚠️ 2026-11-12 加：**分支行** `> 大凶：…` —— 挂在它上面最近那条事件上。
    //    一条"事情"可以有好几种走向（午饭被偷 / 送晚 / 正常 / 多给小菜），
    //    抽签时先抽事情、再按档位抽走向（见 pickBranch）。
    //    ⚠️ 不匹配这个格式的 `>` 行仍然是注释，照旧跳过（文件里那些 `> 上课。` 就是）。
    const bm = /^>\s*(大凶|大吉|凶|吉|平)\s*[:：]\s*(.+)$/.exec(line);
    if (bm && cur && cur.templates.length) {
      const lastTpl = cur.templates[cur.templates.length - 1];
      let btext = bm[2].trim();
      const btags = [];
      btext = btext.replace(/#([^\s#|]+)/g, (_, tag) => {
        btags.push(String(tag));
        return '';
      });
      btext = btext.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
      if (btext) {
        lastTpl.branches ??= [];
        lastTpl.branches.push({ tier: bm[1], text: btext, tags: btags });
      }
      continue;
    }
    if (line.startsWith('>')) continue;

    const h = /^#{3,4}\s*(.+?)\s+(\d{1,2}):(\d{2})\s*[-~～]\s*(\d{1,2}):(\d{2})\s*$/.exec(line);
    if (h) {
      cur = {
        name: h[1].trim(),
        startMin: toMin(h[2], h[3]),
        endMin: toMin(h[4], h[5]),
        templates: [],
      };
      // ⚠️ 24:00 收尾 → 1440 分钟，正常
      if (cur.endMin <= cur.startMin) cur.endMin = 24 * 60;
      out.push(cur);
      continue;
    }
    // ⚠️ 2026-11-12 改：权重允许**一位小数**（`0.2` 这种）。
    //    原因：大凶 / 大吉要压到「一年四五次」，可整个池子的总权重有三百多 ——
    //    整数最低的 1 就已经是一年 4.5 次 **一条**。要放五六条不同种类的真事，
    //    每条就必须小于 1，否则一年二十几次"真出事"，用户就会觉得"过得太惨"。
    //    整数照旧能解析（向后兼容），不写小数的人和以前一模一样。
    const t = /^-\s*(?:\[(\d+(?:\.\d+)?)\]|(\d+(?:\.\d+)?))\s*\|\s*(.+)$/.exec(line);
    if (t && cur) {
      let body = t[3].trim();
      const tags = [];
      body = body.replace(/#([^\s#|]+)/g, (_, tag) => {
        tags.push(String(tag));
        return '';
      });
      body = body.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
      if (!body) continue;
      // 下限 0.1（不是 0）：0 会让这条永远抽不到，等于"删了但看不出来"
      const w = Math.min(5, Math.max(0.1, Number(t[1] ?? t[2]) || 1));
      cur.templates.push({ w, text: body, tags });
    }
  }
  return out.filter((s) => s.templates.length);
}

/** 读盘（知识库热重载后由 `reload()` 调） */
export function reload() {
  try {
    // ⚠️ 现算路径（见上面 `file()` 那段）：换人设包 / 刚补进包里的文件都要能读到
    slots = parse(readFileSync(file(), 'utf8'));
    loadedAt = Date.now();
    log.debug(
      `日常事件库：${slots.length} 个时段 / ${slots.reduce((n, s) => n + s.templates.length, 0)} 条事件`,
    );
  } catch (e) {
    log.warn(`日常事件库读不到（${e.message}），一级事件将不发`);
    slots = [];
  }
  // ⚠️ 2026-10-14 加（爱音那次）：「文件读不到」和**「读到了但是空的」**要分开报。
  //    原来只有 readFileSync 抛错才 warn，而"这个人设包里压根没有 life-events.md"是回落成空，
  //    表现是「立刻发一条」回一句**「现在这个时刻没有对应时段（0-7 点不发）」** ——
  //    完全看不出真因是**事件库空的**（查了半天才知道）✗
  //    ⇒ 空库在这里就点名，附上它找的那条路径。
  if (!slots.length) log.warn(`日常事件库是空的（${file()}）—— 日常事件不会发，检查这个人设包`);
  // 节日表跟着一起重载（两个都是知识库文件，改完一起生效）
  try {
    holiday.reload();
  } catch (e) {
    log.debug(`节日表重载失败：${e.message}`);
  }
}

/**
 * **预览一条**（<主人> 2026-09-15：「日常事件也加一个预览和立即发送」）。
 *
 * ⚠️ 和 `plan()` 的区别：**完全不碰状态** —— 不掷今天的计划、不排下次时间、
 *    不记账、不写故事线。它只是"按现在这个时段抽一条、润色出来给你看"。
 * ⚠️ 会**调一次模型**（润色那一步），所以界面上要写清楚。
 *
 * @param {number} [now]
 * @returns {Promise<{ok:boolean, reason?:string, slot?:string, event?:string, text?:string, unclean?:boolean}>}
 */
export async function preview(now = Date.now(), groupId = '') {
  const gid = gkOf(groupId);
  if (cfgFor(gid).enable === false) return { ok: false, reason: '这个群的日常事件没开' };
  // ⚠️ 2026-10-14 加：**库是空的**和"不在时段内"分开报（见 `reload()` 里那段说明）。
  //    这两件事在界面上原来长得一模一样，爱音那次就是被它带偏的 ✗
  if (!slots.length) {
    return { ok: false, reason: '日常事件库是空的（这个人设包里缺 life-events.md，或者里面一条事件都没有）' };
  }
  const slot = slotAt(now);
  if (!slot) return { ok: false, reason: '现在这个时刻没有对应时段（0-7 点不发）' };
  const { pool, off, holidayEvents } = poolFor(slot, now, gid, bucketOf(gid)?.showToday === true);
  if (!pool.length) return { ok: false, reason: `「${slot.name}」这个时段没有可用事件` };
  // ⚠️ 2026-11-13：预览也要**走走向**（`pickBranch`）。
  //    原来这里只 `pickFrom` ⇒ 预览看到的是"事情"（傍晚的班 / 排练），
  //    而真发出去的是"事情 + 某一档走向"，两者对不上，界面上看着像两套东西。
  /* ⚠️ 2026-11-30：**没睡好就更容易出事** —— 只在「早上」时段给偏置（起床/赶车这些
   *   跟睡眠直接相关），其余时段不掺和 ✓ */
  const bias = slot.name === '早上' ? sleepMode.branchBias() : null
  if (bias) log.info(`[日常] 今天没睡好 ⇒ 早上这条事偏向坏走向（${JSON.stringify(bias)}）`)
  const tpl = pickBranch(pickFrom(pool, Math.random), Math.random, bias);
  let text = '';
  try {
    text = await compose({ template: tpl, slot: slot.name, off, holidayEvents, groupId: gid });
  } catch (e) {
    log.debug(`预览润色失败：${e.message}`);
  }
  return {
    ok: true,
    slot: slot.name,
    event: tpl.text,
    /** 抽中的是哪件事（同一件事有多个走向，event 只是这一次的走向） */
    base: tpl.baseText ?? tpl.text,
    /** 往哪边走：平 / 吉 / 凶 / 大凶 / 大吉（没有分支的事情是空串） */
    tier: String(tpl.tier ?? ''),
    // 润色失败就退回事件原文（和真发时一样，别让预览看起来"坏了"）
    text: text || tpl.text,
    /** 这条是"没润色成功、用的原文"吗（界面上标一下） */
    unclean: !text,
  };
}

export function templateCount() {
  return slots.reduce((n, s) => n + s.templates.length, 0);
}

/** 现在落在哪个时段（`HH:MM` 边界：start ≤ now < end） */
export function slotAt(now = Date.now()) {
  const d = new Date(now);
  const m = toMin(d.getHours(), d.getMinutes());
  return slots.find((s) => m >= s.startMin && m < s.endMin) ?? null;
}

/** 按时段权重抽一条（`rng` 可注入，测试用） */
function pickTemplate(slot, rng) {
  const total = slot.templates.reduce((n, t) => n + t.w, 0);
  let r = rng() * total;
  for (const t of slot.templates) {
    r -= t.w;
    if (r <= 0) return t;
  }
  return slot.templates[slot.templates.length - 1];
}

/**
 * 今天能用的候选事件 = 当前时段的日常事件 **±** 节日专属事件。
 *
 * 三条规则：
 *  1. **放假的日子**（`holiday.on().off`）→ 屏蔽 `#学校` / `#通勤`，
 *     不然会出现"放假还去上课"。
 *  2. 节日的**专属事件**按权重一起进池子（它们会带上节日名当标签，
 *     所以以后能顺着故事线关联到"上次元日我在店里加班"）。
 *  3. 中国节日**不进池子** —— 她不会自己过（见 holiday.js 顶部）。
 */
function poolFor(slot, now, gid = '', showToday = false) {
  let pool = slot.templates.slice();
  let off = false;
  let events = [];
  // ⚠️ 2026-11-13 加：**按工作日 / 周末筛**（周历第一层，用户定的是「先按工作日和周末切」）。
  //    工作日（周一到五）：上学、放学后打工或排练；
  //    周末（周六日）：不上学，上午可能打工、晚上大概率演出。
  //    标签只有两个：`#工作日` / `#周末`；不打标签 = 每天都能出。
  //    ⚠️ 不做“周几”的细分（周二排练、周四排练那种）—— 那要维护一张周表，
  //       现在的收益抵不上复杂度，等真需要了再加。
  const dow = new Date(now).getDay();
  const weekend = dow === 0 || dow === 6;
  const dowOk = (t) => {
    const ts = t.tags ?? [];
    // ⚠️ 2026-11-13 改：日期标签是**并集**，不是同时满足。
    //    `#工作日` = 周一到五，`#周六` = 周六，`#周日` = 周日；
    //    写几个就是哪几天都能出（`#工作日 #周六` = 周一到六，不写 = 每天都出）。
    //    ⚠️ 原来写成"带某个标签就必须是那一天"，结果 `#工作日 #周六` 两边互相排除、
    //       一条都出不来（2026-11-13 实测到的）。
    const days = new Set();
    if (ts.includes('工作日')) [1, 2, 3, 4, 5].forEach((d) => days.add(d));
    if (ts.includes('周六')) days.add(6);
    if (ts.includes('周日')) days.add(0);
    if (days.size && !days.has(dow)) return false;
    // ⚠️ 今天有没有演出（一天定一次，见 rollDay）：两边的起因互斥
    if (ts.includes('演出日') && showToday !== true) return false;
    if (ts.includes('无演出') && showToday !== false) return false;
    return true;
  };
  pool = pool.filter(dowOk);
  try {
    // ⚠️ 2026-09-16：「节日生效」也**按群**（全局那张卡删了，界面上在「按群设定」里设）。
    //    `holiday.enabled()` 保留当总闸（config.life.holidays，默认开）。
    if (cfgFor(gid).holidays !== false && holiday.enabled()) {
      const h = holiday.on(now);
      off = h.off;
      events = h.events ?? [];
      // ⚠️ 2026-11-13 加：**节日事件也按时段筛**。
      //    原来是把节日事件整块拼进池子 ⇒ 早上 7 点能抽到「快到十二点单子才停」，
      //    晚上 9 点能抽到「一大早去神社参拜」。节日一年才几次，撞一次就很显眼。
      //    约定：事件带 `#早 / #午 / #晚` 就只在那半天出现；不带 = 全天可用。
      const part = slot.startMin < 12 * 60 ? '早' : slot.startMin < 17 * 60 ? '午' : '晚';
      events = events.filter((e) => {
        const ts = e.tags ?? [];
        const timed = ts.some((x) => x === '早' || x === '午' || x === '晚');
        return !timed || ts.includes(part);
      });
      if (off) {
        const before = pool.length;
        // ⚠️ 2026-11-13：放假时**连场景是学校那边的也一起屏蔽** ——
        //    标签加了 `#场景-教室` 之后，光按 `#学校`/`#通勤` 筛不干净
        //    （「自带饭」只有 `#吃饭`，但它是学校午饭）。
        //    ⚠️ **电车 / 车站 / 路上 不在这张表里**：那几件事真正的问题是"上学路上"，
        //       已经有 `#通勤` 管着；按场景筛反而会误伤「手机上的推送」这种放假也该有的事。
        const offScene = /^场景-(教室|校门口|操场|音乐室|学校)$/;
        pool = pool.filter(
          (t) => !t.tags.some((x) => x === '学校' || x === '通勤' || (typeof x === 'string' && offScene.test(x))),
        );
        if (pool.length < before) log.debug(`[日常] 今天放假，屏蔽了 ${before - pool.length} 条学校/通勤事件`);
      }
      pool = pool.concat(events);
    }
  } catch (e) {
    log.debug(`节日判断失败（当普通日子）：${e.message}`);
  }
  // 全被屏蔽完了（比如早上只有学校/通勤）→ 退回原始池子，宁可出得普通也别不出
  // ⚠️ 2026-11-13：**周末 / 放假都不退回** —— 周日早上本来就该没有“赶电车”这种事，
  //    放假的日子更不该"上课"；这一格空着就不发。退回原池子等于白筛。
  if (!pool.length) {
    if (weekend || off) return { pool: [], off, holidayEvents: events.length };
    pool = slot.templates.slice();
  }
  return { pool, off, holidayEvents: events.length };
}

/** 按权重从池子里抽一条 */
function pickFrom(pool, rng) {
  const total = pool.reduce((n, t) => n + t.w, 0);
  let r = rng() * total;
  for (const t of pool) {
    r -= t.w;
    if (r <= 0) return t;
  }
  return pool[pool.length - 1];
}

/**
 * 各档位在「**这一次往哪边走**」里的默认权重（只用来相对比较，加起来是 100）。
 * ⚠️ 这是"没有日运的时候"的默认分布；日运接上之后会按当天运势在这上面乘系数。
 * ⚠️ 大凶 / 大吉压得很低（2 / 1）——"一年四五次"那种事，落到某一件具体事情上更要稀。
 * ⚠️ 2026-11-12 用户调过：凶 30→24、吉 12→18（"凶也太凶了"）——
 *    凶比吉多一点就够，不能凶到"一共四个走向两个是坏的"。
 */
const TIER_W = { 大凶: 2, 凶: 24, 平: 55, 吉: 18, 大吉: 1 };

/**
 * 抽**走向**：事情已经抽定了，这一次它往哪边发展。
 *
 * ⚠️ **只在这条事情真会有的档位里抽** —— 午饭没有"大吉"就不给它大吉，
 *    起床没有"大凶"就不会被抽到大凶。缺的档位不参与归一化。
 * ⚠️ 没有分支的事情原样返回（老条目一条都不用改，行为跟以前一模一样）。
 */
export function pickBranch(tpl, rng, bias = null) {
  const branches = Array.isArray(tpl?.branches) ? tpl.branches : [];
  if (!branches.length) return tpl;
  // ⚠️ 同一档位**可以有多条**（"吉"有两句话可选）—— 必须**先按档抽、再在档内挑**。
  //    直接按条数加权会让"这一档写了两句"变成"这一档概率翻倍"（12% → 24%）。
  const byTier = new Map();
  for (const b of branches) {
    if (!byTier.has(b.tier)) byTier.set(b.tier, []);
    byTier.get(b.tier).push(b);
  }
  const tiers = [...byTier.keys()];
  /* ⚠️ `bias` 是**档位倍率**（`{凶:2.5, 大凶:1.5}`）—— 没睡好的时候让坏事更容易发生。
   *   ⚠️ 缺省 null ⇒ 权重一个都不动，行为和以前完全一样 ✓ */
  const wOf = (k) => (TIER_W[k] || 1) * (bias && Number(bias[k]) > 0 ? Number(bias[k]) : 1)
  const total = tiers.reduce((n, k) => n + wOf(k), 0);
  let r = rng() * total;
  let chosen = tiers[tiers.length - 1];
  for (const k of tiers) {
    r -= wOf(k);
    if (r <= 0) {
      chosen = k;
      break;
    }
  }
  const list = byTier.get(chosen);
  const b = list[Math.floor(rng() * list.length)] || list[0];
  return { ...tpl, text: b.text, baseText: tpl.text, tier: b.tier, branchTags: b.tags || [] };
}

// ─────────────────────────────────────────────────────────────
// 状态（⚠️ 2026-09-16 起 **按群分桶**）
// ─────────────────────────────────────────────────────────────
//
// 用户要求：「把日常事件的节奏设置和二级事件的参数也加一个下拉群菜单分群调节，
//   …**不同群的数据一定不要混在一起**」。
//
// 所以：**每个群各有自己的** `{ day, target, fired, lastFireAt, nextAt, recent }` ——
//   · 参数（每天几条、两条之间隔多久、时段）走 `paramsFor('life', 群号)`
//   · 计数 / 排程 **各群各算**（A 群发过一条，不该让 B 群少发一条）
// ⚠️ 没给群号时落到 `''` 这个桶（老用法 / 测试），语义和 `quest.js` 的 `gbucket('')` 一致。

const stats = { fired: 0, skipped: 0, lastError: '', lastFireAt: 0 };

const emptyBucket = () => ({
  day: '',
  target: 0,
  fired: 0,
  lastFireAt: 0,
  nextAt: 0,
  recent: [],
  /** 刚发失败（含回执超时）的**事件文本** → 失败时刻（45 分钟内重排不再抽它，见 `FAIL_COOLDOWN_MS`） */
  tried: {},
  /**
   * ⚠️ 2026-11-13 加：今天**已经出过事件的时段名**。
   * 一个时段一天只出一条 —— 否则一天 8 条时，傍晚有一半的日子会被落两次，
   * 变成「同一天既打工又排练」这种自相矛盾的生活。
   */
  firedSlots: [],
  /**
   * ⚠️ 2026-11-13 加：**事情 → 上次出现的时刻**（跨天保留，`rollDay` 不清）。
   * 保底机制用它算"多久没露面"（见 plan() 里的 STARVE_DAYS）。
   */
  seen: {},
});
/** 群号 → 状态桶 */
let buckets = new Map();

const gkOf = (gid) => String(gid ?? '').trim();

function readBucket(v) {
  /** @type {Record<string, number>} */
  const tried = {};
  if (v?.tried && typeof v.tried === 'object') {
    for (const [k, ts] of Object.entries(v.tried)) {
      const n = Number(ts);
      if (k && Number.isFinite(n)) tried[k] = n;
    }
  }
  return {
    day: String(v?.day ?? ''),
    target: Number(v?.target) || 0,
    fired: Number(v?.fired) || 0,
    lastFireAt: Number(v?.lastFireAt) || 0,
    nextAt: Number(v?.nextAt) || 0,
    recent: Array.isArray(v?.recent) ? v.recent.slice(-20) : [],
    tried,
    // ⚠️ 2026-11-13 加：今天已经出过事件的**时段名**（一个时段一天只出一条）
    firedSlots: Array.isArray(v?.firedSlots) ? v.firedSlots.filter((x) => typeof x === 'string').slice(-20) : [],
    seen: (() => {
      /** @type {Record<string, number>} */
      const out = {};
      if (v?.seen && typeof v.seen === 'object') {
        for (const [k, ts] of Object.entries(v.seen)) {
          const n = Number(ts);
          if (k && Number.isFinite(n) && n > 0) out[k] = n;
        }
      }
      return out;
    })(),
    showToday: v?.showToday === true,
  };
}

/** 拿某个群的状态桶（`create` 时会顺手建一个） */
function bucketOf(gid, create = false) {
  const k = gkOf(gid);
  let b = buckets.get(k);
  if (!b && create) {
    b = emptyBucket();
    buckets.set(k, b);
  }
  return b ?? null;
}

function loadState() {
  try {
    if (!existsSync(STATE_FILE)) return;
    const j = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
    if (j?.byGroup && typeof j.byGroup === 'object') {
      buckets = new Map(Object.entries(j.byGroup).map(([k, v]) => [String(k), readBucket(v)]));
      return;
    }
    // ⚠️⚠️ 老形状（分群之前）：顶层就是那一份状态，而且当时是**所有 1 档群共用**的
    //    —— 同一件事一次性发到所有群，这里只记一次。
    //    所以迁移时要**复制给每个 1 档群**（而不是只留一份）：
    //    不然分群之后每个群都从 0 开始，今天会一口气补发好几轮。
    const old = readBucket(j);
    if (!old.day && !old.fired) return;
    buckets.set('', old);
    for (const g of targetGroups()) buckets.set(g, { ...old, recent: [...(old.recent ?? [])] });
    // 老文件备份一份（和好感度分群时一个套路）
    try {
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
      writeFileSync(
        join(stateDir(), `life.备份-分群前-${stamp}.json`),
        JSON.stringify(j, null, 2),
        'utf8',
      );
    } catch {}
    log.info(
      `[日常] 状态从"全局一份"迁到**分群**：${buckets.size} 个桶` +
        '（1 档群各继承了今天的进度，不会重复发）',
    );
    save();
  } catch (e) {
    log.debug(`一级事件状态读取失败（当作空的）：${e.message}`);
  }
}

function save() {
  try {
    mkdirSync(join(stateDir()), { recursive: true });
    const byGroup = {};
    for (const [k, b] of buckets) byGroup[k] = b;
    const tmp = `${STATE_FILE}.tmp`;
    writeFileSync(tmp, JSON.stringify({ byGroup }, null, 2), 'utf8');
    renameSync(tmp, STATE_FILE);
  } catch (e) {
    log.warn(`一级事件状态写盘失败：${e.message}`);
  }
}

/**
 * **这个群**的日常事件参数 = 内置默认 + `groupParams["<群号>"].life` 的覆盖。
 *
 * ⚠️⚠️ 分群参数**必须走这里**。直接读 `config.life` 的话，界面上按群设的值
 *    一个都不会生效（用户 2026-09-16 专门强调：「修改的参数**一定要能真正保存**」）。
 */
const cfgFor = (gid) => paramsFor('life', gid);
/** 没指定群时的参数（老用法；就是内置默认那套） */
const cfg = () => config.life ?? {};
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

/** 当天 00:00 的时间戳 */
function dayStart(now) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function dayKey(now) {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 允许发消息的时间窗（默认 07:00 - 次日 00:00） */
function windowOf(now, gid) {
  const c = cfgFor(gid);
  const s = dayStart(now);
  return {
    start: s + num(c.startHour, 7) * 3600000,
    end: s + num(c.endHour, 24) * 3600000,
  };
}

const cooldownMs = (gid) => Math.max(60000, num(cfgFor(gid).cooldownMs, 90 * 60 * 1000));
const lateToleranceMs = (gid) => Math.max(0, num(cfgFor(gid).lateToleranceMs, 30 * 60 * 1000));

/** 新的一天：定今天的目标条数（min~max 随机），清计数（⚠️ **只动这个群自己的桶**） */
function rollDay(day, now, rng, gid) {
  const c = cfgFor(gid);
  const lo = Math.max(1, num(c.minPerDay, 3));
  const hi = Math.max(lo, num(c.maxPerDay, 5));
  const b = bucketOf(gid, true);
  const recent = b.recent ?? [];
  // ⚠️ 2026-11-13 加：**今天有没有演出**（周末六成有）。
  //    15:00 的「演出前」和 16:30 的「演出 / 没演出的周末晚上」都读这一个值 ——
  //    否则会出现"今天没演出，她却在后台调琴"这种矛盾。
  //    ⚠️ 一天只掷一次（跟 target 一起掷），重启也保持同一个答案。
  const dow = new Date(now).getDay();
  const showToday = (dow === 0 || dow === 6) && rng() < 0.6;
  Object.assign(b, {
    day,
    target: lo + Math.floor(rng() * (hi - lo + 1)),
    fired: 0,
    lastFireAt: 0,
    nextAt: 0,
    recent,
    showToday,
    firedSlots: [],
  });
  log.debug(`[日常] ${gkOf(gid) || '(没指定群)'} 新的一天 ${day}：今天计划发 ${b.target} 条${showToday ? '（有演出）' : ''}`);
}

/**
 * 排下一个时间点。
 *
 * ⚠️ 这是「**随机 + 冷却**」的核心：
 *   · 下界取 max(现在, 上次+冷却, 时段开始) ← **冷却在这里强制生效**
 *   · 上界取"下界 + 剩余窗口/剩余条数" ← **分段随机**，所以不会全挤到最后
 *   · 中间均匀取一个随机数 ← 所以**不是计划表**
 */
function pickNext(now, rng, gid) {
  const b = bucketOf(gid, true);
  const { start, end } = windowOf(now, gid);
  const remaining = Math.max(1, b.target - b.fired);
  const cd = cooldownMs(gid);
  const lo = Math.max(now, (b.lastFireAt || 0) + cd, start);
  // ⚠️⚠️ 最后一条别贴着午夜发（2026-09-15 修）。
  //
  //    踩过的真 bug：原来上界是 `end`，于是最后一条可能被随机推到 23:59 ——
  //    而定时器每 5 分钟才 tick 一次，午夜前的那几次 tick 接不住它，
  //    到 00:00 又出了窗口 → **"今天目标 3 条，实际只发了 2 条"**（回归里 12 天崩了 1 天）。
  //
  //    修法：**最后一条最晚发在「午夜前一个冷却」**（默认 90 分钟 → 22:30）。
  //    这也更自然 —— 没人会在半夜十一点五十九发自己今天的生活。
  //    ⚠️ 2026-11-13 改：余量从「整个冷却」缩到 **30 分钟**。
  //       原来写的是 `end - cd`（90 分钟）⇒ 最后一条最晚 22:30，
  //       而「睡前 23:00-24:00」那一格**永远排不到**（写了等于没写）。
  //       真正要防的只是"贴着午夜那一两分钟"，留一个 tick 间隔（5 分钟）就够，
  //       30 分钟是给它留的宽松余量。
  const LATE_MARGIN = 30 * 60 * 1000;
  const latest = end - Math.min(cd, LATE_MARGIN);
  if (latest <= lo) return end; // 今天实在放不下了（冷却比窗口还长这类极端配置）
  const span = Math.max(60000, (latest - lo) / remaining);
  const hi = Math.min(latest, lo + span);
  return Math.floor(lo + rng() * Math.max(1, hi - lo));
}

/**
 * 把「今天的目标条数」夹回**当前配置**的 [minPerDay, maxPerDay]。
 *
 * ⚠️⚠️ 2026-09-16 加的（用户报的真问题）：
 *   「为什么我改成日常事件每日3条，**现在还是6条**」
 *
 * 根因：当天的计划条数（`b.target`）是**当天第一次检查时随机定下并落盘的**
 * （`rollDay()`），而 `plan()` 只在"跨天"时才重新定 ——
 * 于是**改配置当天完全不生效，要等第二天**。用户看着就是"改了没用"。
 *
 * 修法：每次检查（以及界面查状态）都把 target 夹回当前配置范围：
 *   · **调小 → 立刻压下来**（他改小就是因为嫌吵，要马上安静）
 *   · 调大 → 只在低于下界时才提，不因为改配置就打乱今天的节奏
 *   · 已经发够了（`fired >= target`）→ `plan()` 那边自然就"今天发完了"
 *
 * @returns {boolean} 有没有真的改（没改就是 `false`，不写盘、不打日志）
 */
export function syncTarget(groupId = '') {
  const c = cfgFor(groupId);
  const b = bucketOf(groupId, true);
  const lo = Math.max(1, num(c.minPerDay, 3));
  const hi = Math.max(lo, num(c.maxPerDay, 5));
  const cur = Math.max(1, num(b.target, lo));
  const next = Math.min(Math.max(cur, lo), hi);
  if (next === cur) return false;
  b.target = next;
  save();
  log.info(
    `[日常] ${gkOf(groupId) || '(没指定群)'} 配置改了：**今天**的目标条数 ${cur} → ${next} 条` +
      `（现在的配置是 ${lo}~${hi} 条/天；已发 ${b.fired} 条）`,
  );
  return true;
}

/**
 * 到点了吗？（⚠️ **按群各问各的** —— 每个群一套参数、一套计数、一套排程）
 *
 * @param {number} [now]
 * @param {() => number} [rng] 可注入（测试用固定序列）
 * @param {string} [groupId] 哪个群；不给 = `''` 那个桶（老用法/测试）
 * @returns {{fire:boolean, reason:string, template?:object, slot?:string, nextAt?:number}}
 */
/* ── 日常事件的**跨群去重**（2026-10-10 用户报：「刚才为什么 200000002 又发了一遍」）──
 * 实测（今天，日志原文）：
 *   [11:07:54] 群 200000007「上课打瞌睡被老师点起来回答问题」→ 已发
 *   [11:12:53] 群 200000002「上课打瞌睡被老师点起来回答问题」→ 已发   ← 同一条，5 分钟内两个群各一遍 ✗
 * 设计上"每个群各排各的"没错，但**两个群他都在** ⇒ 看着就是复读机 ✗
 * ⇒ 同一天里**同一条事件文本只发一次**（哪个群先用算哪个）✓
 *   库存 114 条、一天最多 4 群 × 3 条 = 12 条 ⇒ 够用，不会"没得发" ✓
 *   ⚠️ 万一某天真的全发过了（库小的号）⇒ 调用方退回原池，别让日常事件停摆 ✓
 *   ⚠️ 只在**真的发出去之后**才记（没发成不记 —— 和"不记账，顺延重排"那条一致）✓
 */
const SENT_FILE = process.env.QQBOT_LIFE_SENT_FILE
  ? join(ROOT, process.env.QQBOT_LIFE_SENT_FILE)
  : join(stateDir(), 'life-sent.json');

function _readSent() {
  try {
    return JSON.parse(readFileSync(SENT_FILE, 'utf8')) ?? {};
  } catch {
    return {};
  }
}

function _writeSent(j) {
  try {
    mkdirSync(stateDir(), { recursive: true });
    const t = `${SENT_FILE}.tmp`;
    writeFileSync(t, JSON.stringify(j), 'utf8');
    renameSync(t, SENT_FILE);
  } catch {}
}

/** 这条事件**今天在别的群发过了吗**（按文本比） */
export function sentToday(text, now = Date.now()) {
  const t = String(text ?? '').trim();
  if (!t) return false;
  return (_readSent()[dayKey(now)] ?? []).includes(t);
}

/** 记下"这条今天发过了"（**发出去之后**才调） */
export function markSent(text, now = Date.now()) {
  const t = String(text ?? '').trim();
  if (!t) return false;
  try {
    const j = _readSent();
    const k = dayKey(now);
    const arr = Array.isArray(j[k]) ? j[k] : [];
    if (!arr.includes(t)) arr.push(t);
    j[k] = arr.slice(-400);
    // ⚠️ 只留最近 3 天（不然文件一直长）
    for (const key of Object.keys(j)) {
      if (key === k) continue;
      const d = Date.parse(`${key}T00:00:00`);
      if (Number.isFinite(d) && now - d > 3 * 86400000) delete j[key];
    }
    _writeSent(j);
    return true;
  } catch {
    return false;
  }
}

/** 测试用 */
export function __resetSent() {
  try {
    _writeSent({});
  } catch {}
}

export function plan(now = Date.now(), rng = Math.random, groupId = '') {
  const gid = gkOf(groupId);
  const b = bucketOf(gid, true);
  if (cfgFor(gid).enable === false) return { fire: false, reason: '日常事件没开' };
  if (!slots.length) return { fire: false, reason: '事件库是空的（知识库没读到）' };

  const day = dayKey(now);
  if (b.day !== day) rollDay(day, now, rng, gid);
  // ⚠️ 改了配置要**当天立刻生效**（2026-09-16 用户报的「改成 3 还是 6 条」）
  syncTarget(gid);

  const { start, end } = windowOf(now, gid);
  if (now < start || now >= end) {
    // 0-7 点完全不发（用户明确要求）
    return {
      fire: false,
      reason: `不在允许时段（${num(cfgFor(gid).startHour, 7)}:00 才开始）`,
      nextAt: 0,
    };
  }
  if (b.fired >= b.target) {
    return { fire: false, reason: '今天的条数已经发完了', nextAt: 0 };
  }

  if (!b.nextAt) {
    b.nextAt = pickNext(now, rng, gid);
    save();
  }
  if (now < b.nextAt) {
    return { fire: false, reason: '还没到点', nextAt: b.nextAt };
  }
  // ★ 迟到了就跳过，不补发 —— 免得"午饭被偷"在半夜发出来
  if (now - b.nextAt > lateToleranceMs(gid)) {
    b.skipped = (b.skipped || 0) + 1;
    stats.skipped++;
    b.nextAt = pickNext(now, rng, gid);
    save();
    return { fire: false, reason: '错过了，跳过（不补发）', nextAt: b.nextAt };
  }

  const slot = slotAt(now);
  if (!slot) return { fire: false, reason: '现在这个时刻没有对应时段', nextAt: b.nextAt };

  // ⚠️ 2026-11-13 加：**一个时段一天只出一条**。
  //    不加这条的话，一天 8 条时有近一半的日子傍晚会被落两次 ——
  //    「傍晚的班」和「排练」同时出现 = 她同一天又打工又排练，自相矛盾。
  //    到点撞上已用过的时段 ⇒ 顺延到这一格的结尾，等下一个时段再抽。
  if ((b.firedSlots ?? []).includes(slot.name)) {
    return {
      fire: false,
      reason: `「${slot.name}」今天已经出过一条了（一个时段一天只出一条）`,
      nextAt: dayStart(now) + slot.endMin * 60000,
    };
  }

  const { pool, off, holidayEvents } = poolFor(slot, now, gid, b.showToday === true);
  // ⚠️⚠️⚠️ 2026-10-10 加（用户报：「**刚才为什么 200000002 又发了一遍**」）：
  //    跨群去重 —— 同一天里**同一条事件文本只发一次**（哪个群先用算哪个）✓
  //    实测那条重复：「上课打瞌睡被老师点起来回答问题」11:07 在 200000007、
  //    11:12 在 200000002 —— 同一条，两个群各一遍 ✗（两个群他都在，看着就是复读）
  //    ⚠️ 兜底：当天**全都发过了**就退回原池，别让日常事件停摆 ✓
  const fresh = pool.filter((t) => !sentToday(t?.text, now));
  const usePool = fresh.length ? fresh : pool;
  // ⚠️ 2026-10-13：**发失败过的、45 分钟内不再抽**（那次回执超时其实已经发到群里了，
  //    重排又抽到同一条 ⇒ 群里同一句话出现两遍，见 `FAIL_COOLDOWN_MS`）。
  //    ⚠️ 全被冷藏了就退回 `usePool` —— 宁可重复一次，也别让日常事件停摆。
  const usable = usePool.filter((t) => !triedRecently(b?.tried, t?.text, now));
  const finalPool = usable.length ? usable : usePool;
  // ⚠️ 2026-11-13：周历筛完可能是空的（周日早上没有学校事件，也没有周末版的）
  //    ⇒ 这一格**不发**，而不是硬凑一条。
  if (!finalPool.length) {
    return { fire: false, reason: '这个时段今天没有可发的事件（周末/休息日）', nextAt: 0 };
  }
  if (finalPool !== usePool) {
    log.debug(`[日常] 群 ${gid || '(默认)'} 跳过 ${usePool.length - usable.length} 条刚发失败的事件`);
  }
  // ⚠️ 2026-11-12：**先抽事情、再抽走向** —— 抽到的那条如果有分支，
  //    这一步决定"这一次它往哪边发展"（午饭被偷 / 送晚 / 正常 / 多给小菜）。
  //    没有分支的条目原样返回，行为完全不变。
  // ⚠️ 2026-11-13：**保底**（用户原话「稀有剧情又难得触发了」）。
  //    ⚠️ 试过"按多久没出加权"，实测**反而更差**（210 → 210+ 天）：稀有的那几条
  //       一起慢慢变老、互相抢那个加成，等于排队更久。
  //    改成**到点硬给**：这一格里有超过 60 天没露面的，就直接给它。
  //       实测最慢从 210 天压到 111 天，而且只影响"本来就该偶尔出现"的那几条。
  //    ⚠️ 从没出现过的（新加进库的）age 记成无穷大 → 一定会被轮到一次。
  const STARVE_DAYS = 60;
  let starved = null;
  for (const t of finalPool) {
    const at = Number(b?.seen?.[t.text]) || 0;
    const age = at ? (now - at) / 86400000 : 1e9;
    if (age > STARVE_DAYS && (!starved || age > starved.age)) starved = { t, age };
  }
  const tpl = pickBranch(starved ? starved.t : pickFrom(finalPool, rng), rng);
  return {
    fire: true,
    reason: '',
    groupId: gid,
    slot: slot.name,
    template: tpl,
    off,
    holidayEvents,
    nextAt: 0,
  };
}

/** 这条文本是不是**刚试过但没发成**（含回执超时那种"不确定到没到"） */
function triedRecently(tried, text, now) {
  const t = String(text ?? '').trim();
  if (!t || !tried) return false;
  const at = Number(tried[t]);
  return Number.isFinite(at) && at > 0 && now - at < FAIL_COOLDOWN_MS;
}

/**
 * 记下"**这条刚发失败了**"（调用方：`index.js` 的日常发送分支）。
 *
 * ⚠️ 和 `markSent()` 是两件事，别混：
 *   · `markSent()` = 真发出去了（跨群去重用，**不**冷却本群，因为它本来就不该再发）；
 *   · `noteFailed()` = 没发出去**或回执超时**（本群 45 分钟内不再抽它 —— 防重复）。
 * ⚠️ 两者都**不**加 `fired`（不记账 = 今天该发的条数不会少，会顺延重排）✓
 *
 * @param {string} groupId
 * @param {string} text 事件库原文（`plan.template.text` —— 抽池子是按它抽的）
 * @param {number} [now]
 */
export function noteFailed(groupId = '', text = '', now = Date.now()) {
  const t = String(text ?? '').trim();
  if (!t) return false;
  try {
    const gid = gkOf(groupId);
    const b = bucketOf(gid, true);
    const tried = (b.tried ??= {});
    tried[t] = now;
    // 过期的顺手清掉，别让状态文件一直长
    for (const [k, v] of Object.entries(tried)) {
      if (!Number.isFinite(Number(v)) || now - Number(v) > FAIL_COOLDOWN_MS) delete tried[k];
    }
    save();
    log.info(
      `[日常] 群 ${gid || '(默认)'} 这条刚发失败 → ${Math.round(FAIL_COOLDOWN_MS / 60000)} 分钟内不再抽它：` +
        `「${t.slice(0, 24)}」`,
    );
    return true;
  } catch (e) {
    log.debug(`记"发失败"出错（不影响发送）：${e.message}`);
    return false;
  }
}

/**
 * 润色成祥子的一句话（**失败返回空串**，调用方退回事件原文）。
 *
 * ⚠️⚠️ 关联往事那一段是「群友的话能影响以后」的落点：
 *    群友教她"外卖改个地址"会被写进故事线（带同一个 `#外卖` 标签），
 *    下次再抽到外卖事件时，这段往事就跟着进提示词 ——
 *    于是模型会写成"改了地址又被偷"，而不是把同一件事重演一遍。
 */
/** 完整当前时间（日期 + 星期 + 时分），用于"事件是否和时间对得上" */
function nowFullText(now = Date.now()) {
  const d = new Date(now);
  const wd = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} 星期${wd} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * 生成完后拿**完整当前时间**核一遍：事件里说的时段、下课放学、午休、吃饭、打工等
 * 和现在对不上 ⇒ 打回重写。用模型判（不做关键词快判），只回「符合」或「不符合：原因」。
 */
async function checkEventAgainstTime(text, now = Date.now()) {
  const sys = [
    '你是时间核对员：判断一条「今天的小事」跟当前完整时间是否一致。',
    '只看**时间上的矛盾**：提到的时段（早上/上午/中午/下午/傍晚/晚上/深夜）、上课/下课/放学/午休/晚自习/打工/吃饭等，必须与当前日期（星期几）和现在时刻相符。',
    '例：现在周二上午 10:55，却写「刚下课」「放学路上」→ 不符合；周末写「在学校上课」→ 不符合；深夜写「去食堂吃午饭」→ 不符合。',
    '没提具体时间，或写的是此刻正在/刚刚发生且对得上 → 符合。',
    '只回一行：`符合` 或 `不符合：<一句话原因>`，不要别的。',
  ].join('\n');
  try {
    const out = await phrase({
      system: sys,
      user: `此刻完整时间：${nowFullText(now)}\n\n小事：「${String(text ?? '').slice(0, 400)}」\n\n判断：`,
      maxTokens: 80,
      timeoutMs: 20000,
    });
    const s = String(out ?? '').trim();
    if (/^符合/.test(s)) return { ok: true, why: '' };
    if (/不符合/.test(s)) return { ok: false, why: s.replace(/^不符合[：:\s]*/, '').slice(0, 120) || '与当前时间不符' };
    return { ok: !/矛盾|不一致|不对/.test(s), why: s.slice(0, 120) };
  } catch (e) {
    log.debug(`[日常事件] 时间核对调用失败（当通过）：${e.message}`);
    return { ok: true, why: '' };
  }
}

export async function compose(planObj, extra = {}) {
  const tpl = planObj?.template;
  if (!tpl) return '';
  // ⚠️⚠️ 2026-10-09：**群号要从这两个地方拿** —— 生日那段要按群查"今天谁生日"，
  //    而我第一版直接写了 `groupId`：`compose()` 的作用域里**根本没有这个变量** ⇒
  //    `ReferenceError` 被下面那个 `catch {}` 吞掉 ⇒ 生日段永远为空，
  //    表现是"预览出来还是别的小事"（查了两轮才找到）✗
  //    `plan()` 的返回值里本来就带 `groupId`（见它 `fire: true` 那个 return）✓
  const gidBd = String(extra?.groupId ?? planObj?.groupId ?? '');
  const related = relatedPast(tpl, 4);

  // ⚠️ 2026-09-15：事件里点名了谁，就把谁那一段设定补进提示词。
  //    用户反馈「故事几乎全部都是祥子一个人的」—— 事件文本里写了「睦」「初华」，
  //    但提示词里没有这些人的任何资料，模型只能保守地写成独白。
  //    这里按需注入（**不是**把人设全书塞进去），所以提示词不会涨太多。
  let cast = '';
  try {
    cast = castBlock(tpl.text);
  } catch (e) {
    log.debug(`取出场人物失败：${e.message}`);
  }

  // 今天是什么日子（节日专属事件会带上 `holiday` 字段）
  let todayLine = '';
  try {
    if (holiday.enabled()) {
      const h = holiday.on();
      const isHol = tpl.holiday || (h.local.length && (planObj?.holidayEvents ?? 0) > 0);
      if (isHol || h.noteText) {
        const bits = [];
        // ⚠️ 2026-11-13：`noteText` 每行都是「节日名：说明」——
        //    名字已经在里面了，前面**别再拼一遍「今天是X」**，
        //    否则出来是「今天是中秋节，中秋节：团圆的日子。」（实测就是这德行）。
        const covered = h.names.length > 0 && h.names.every((n) => h.noteText.includes(n));
        if (covered) {
          // 名字已经在 noteText 里了 → 只补一句「放假」，别再重复节日名
          todayLine = [h.off ? '今天放假，不用上学。' : '', h.noteText].filter(Boolean).join('');
        } else {
          const bits = [];
          if (tpl.holiday) bits.push(`今天是${tpl.holiday}`);
          else if (h.names.length) bits.push(`今天是${h.names.join('、')}`);
          if (h.off) bits.push('（放假，不用上学）');
          if (h.noteText) bits.push(h.noteText);
          todayLine = bits.join('，');
        }
      }
    }
  } catch (e) {
    log.debug(`节日上下文失败：${e.message}`);
  }

  // ⚠️⚠️ 2026-10-01（用户原话：「随机事件现在还是太单调了，而且『谁也没喊谁』这句话经常出现。
  //    随机事件应该**完全随机由模型生成**，而不是由模板限定太多」）
  //
  //    查下来单调有两个原因，都在"模板限定太死"：
  //      ① 下面那句 `今天发生的事：${tpl.text}` 是**逐字剧本** —— 模型只能照它铺开，
  //         于是每天同一类事翻来覆去（「谁也没喊谁」就是照着
  //         「两个人谁都没先开口」这类模板长出来的句式）；
  //      ② 模板就那么几十条，一个月里同一条要撞好几次。
  //    ⇒ 三件事一起做：
  //      ① 模板**降级成"方向"**，明说具体那一下完全由她定、可以换成同一类的别的小事；
  //      ② 把**最近发过的几条**摆出来，要求"别重复同类事、也别用同样的句式"；
  //      ③ 再随一个**随机方向**（地点 / 细节 / 落点），逼出多样性。
  const noRepeat = [];
  try {
    const b = bucketOf(gkOf(planObj?.groupId ?? ''), false);
    for (const r of (b?.recent ?? []).slice(-5)) {
      const ev = String(r.event ?? '').trim();
      const said = String(r.text ?? '').trim();
      if (ev || said) {
        noRepeat.push(`· ${ev}${said ? `（她当时说的是：「${said.slice(0, 40)}」）` : ''}`);
      }
    }
  } catch (e) {
    log.debug(`取最近事件失败：${e.message}`);
  }
  // ⚠️ 2026-11-13：**场景标签当成硬约束**塞进提示词。
  //    实测过一条"傍晚在**天台**吹风"——她那个点在客服室，天台是学校的东西。
  //    事情上标了 `#场景-客服室`，就明确告诉模型"别挪地方"。
  const sceneTag = (tpl.tags ?? []).find((x) => String(x).startsWith('场景-'));
  const place = sceneTag ? String(sceneTag).slice(3) : '';
  const ROLL = {
    在哪: ['教室里', '走廊上', '回家路上', '便利店里', '楼梯间', '天台上', '自己房间里', '校门口', '电车上', '窗边'],
    一个细节: ['一个声音', '一束光', '一股味道', '别人的一句话', '手机屏幕', '手上的东西', '天气', '时间'],
    落点: ['有点烦', '无所谓', '想扎人', '累', '不想说话', '突然停了一下'],
  };
  // ⚠️ 有场景标签时**不能掷"在哪"** —— 那会直接跟场景打架
  //    （2026-11-13 实测：提示词里一边写"在客服室"，一边掷出"在哪：便利店里"，
  //     模型只好折中，写出了"傍晚在天台吹风"）。
  const roll = Object.entries(ROLL)
    .filter(([k]) => !(place && k === '在哪'))
    .map(([k, arr]) => `${k}：${arr[Math.floor(Math.random() * arr.length)]}`)
    .join('；');

  // ⚠️⚠️ 2026-10-09（用户要的是「**随机事件**和剧情可以出现**互相庆祝生日**的好事」）：
  //    光把"今天谁生日"塞进去**不够** —— 实测预览两次，出来的还是"电车上小孩盯我屏幕"
  //    「去月之森送东西」这种跟生日八竿子打不着的小事：**事件模板那句更具体，模型就跟着它走了** ✗
  //    ⇒ 生日当天改成**由生日主导**：下面"今天发生的事"那句直接换成生日方向，
  //      并把模板降级成"不用跟着走"。这样那天至少有一条日常事件是过生日 ✓
  let bdLine = '';
  try {
    // ⚠️⚠️⚠️ 2026-10-10 加（用户：「**那个生日的日常事件还是太多了，一天最多两条就够了**，
    //    除非那个过生日的人或者 bot 在群内」）：
    //    ⇒ 默认一天最多 `birthday.LIFE_CAP`（2）条"生日主导"的日常事件；
    //      **寿星本人（那个群友 / 那个 bot 号）就在这个群里 ⇒ 不限** ✓
    //    ⚠️ 计数按**群 + 天**落盘（重启不重置 —— 不然重启一次又能多刷两条）✓
    const selfId0 = String(config.persona?.id ?? '');
    let peers0 = [];
    try {
      peers0 = (config.groupParams?.[gidBd]?.peers ?? []).map(String);
    } catch {}
    // 群友生日：`memberBirthday.today(gid)` 非空 ⇒ **那个人真的在这个群里** ✓
    let memberToday = [];
    try {
      memberToday = memberBirthday.today(gidBd) ?? [];
    } catch {}
    const starInGroup =
      memberToday.length > 0 ||
      birthday.lifeStarInGroup(gidBd, { selfId: selfId0, peers: peers0 });
    const used = birthday.lifeCount(gidBd);
    // ⚠️⚠️⚠️ 2026-10-11 加（用户报：「**saki 刚才又发了一次生日**」）：
    //    现场：**黑祥 16:37 在群里说「宇田川巴今天生日…」**，而 saki 17:20 的日常事件
    //    又顺着生日写（位置还标了"买炸鸡"）⇒ 群里看着就是"生日被说了两遍" ✗
    //    真因：**两台机器各自生成日常事件** —— 我上次做的"跨群去重"是**本机文件**
    //    （`state/life-sent.json`），**跨机器无效** ✗（黑祥在另一台机器上）
    //    ⇒ 改用**群消息**判 —— 那是两台机器**天然共享**的：
    //      最近 30 分钟里群里已经有人提过"生日" ⇒ 这条**别再提** ✓
    //    ⚠️ 覆盖不了的情况：两台机器同一分钟各发一条（窗口里都还没看到对方的）——
    //      那种只能靠共享文件，先不管 ✓
    let saidBirthday = false;
    try {
      const ctx = recent.contextText(gidBd, '', [], { maxChars: 3000 });
      saidBirthday = /生日/.test(String(ctx ?? ''));
    } catch {}
    if (saidBirthday) {
      log.info(`[生日] 群 ${gidBd} 最近已经有人提过生日 → 这条**不再提**（跨机器也管得住）`);
    }
    if (!saidBirthday && (starInGroup || used < birthday.LIFE_CAP)) {
      bdLine =
        birthday.lifeNote(Date.now(), { selfId: selfId0 }) + memberBirthday.note(gidBd);
      if (bdLine) {
        bdLine +=
          '\n⚠️ **今天这条就围绕生日写**（挑礼物 / 被叫去对方家里 / 顺路买个蛋糕 /' +
          '路上碰见说一句）—— 今天最特别的就是这件事，别写成别的小事。';
        birthday.bumpLife(gidBd); // 拼了就计数（拼了就会生成）✓
      }
    } else {
      log.info(
        `[生日] 群 ${gidBd} 今天生日事件已到上限（${birthday.LIFE_CAP} 条，寿星不在群内）→ ` +
          '这条走普通事件',
      );
    }
  } catch (e) {
    log.debug(`[生日] 判定失败（当没生日）：${e.message}`);
  }

  // ⚠️ 2026-11-13：**场景也要进提示词**。
  //    原来这里只放 `tpl.text`（走向），而走向常常只有"具体那一下" ——
  //    比如「一晚上没几个单子」，模型不知道说的是**打工的晚上**，
  //    于是正文会写成一句悬空的话（<主人>提的「这件事是什么和怎么开始的」就是这个）。
  //    ⇒ 写成「【场景】里，具体那一下」，两个都给，模型自己接得上。
  const sceneText = String(tpl.baseText ?? '').trim();
  const eventDesc =
    sceneText && sceneText !== tpl.text ? `【${sceneText}】里，${tpl.text}` : tpl.text;
  // （`place` 在上面掷随机方向之前就算好了，见那段注释）
  /* ⚠️⚠️⚠️ 2026-12-08 加（用户：「**状态机的信息应该还要注入日常**」——
   *   查证：`where` / `meal` / `scene` 三个状态机原来**只在主聊天**（`buildSystemPrompt`
   *   的 `_tailSlot`）注入，**日常事件这条路一个都没有** ✗
   *   ⇒ 她会写出"我刚吃饱"但其实今天还没吃饭、或者把位置写回日程上的教室。
   *
   *   ⚠️ `scene`（湿/到顶/衣/攻）**故意不注入** —— 那是剧情现场状态，
   *      日常事件里冒出来很怪（而且会被当成她主动提那件事）。
   *   ⚠️ 用动态 import + try 包裹：这两个模块挂了也不能让日常事件整体失败。 */
  let whereHintL = '';
  let mealHintL = '';
  try {
    const w = await import('./where.js');
    whereHintL = String(w.hint?.() ?? '');
  } catch { /* 位置状态机不可用就当没有 */ }
  try {
    const m = await import('./meal.js');
    mealHintL = String(m.hint?.() ?? '');
  } catch { /* 吃饭状态机不可用就当没有 */ }
  const lines = [
    todayLine ? `今天是：${todayLine}` : '',
    `⏰ 现在是：${nowFullText()} —— 事件里提到的时间（时段/上课下课/放学/午休/吃饭等）必须和这个时间对得上。`,
    bdLine,
    bdLine
      ? `今天发生的事（**只是个方向**）：**今天有人过生日**（见上面那段）——` +
        `具体写哪一下你自己定，**不用跟着「${tpl.text}」走**。`
      : `今天发生的事（**只是个方向，不是逐字剧本**）：${eventDesc}`,
    // ⚠️ 场景是**硬约束**（见上面 sceneTag 那段注释）
    place
      ? `📍 这件事发生在【${place}】—— **别把地方挪走**（别写成天台、教室、家里这种别处），` +
        `那里有什么、旁边是谁，都要跟【${place}】对得上。`
      : '',
    // ⚠️ 2026-12-08：**她此刻的真实状态**（位置 / 吃饭）—— 以前这两条只进主聊天，
    //    日常事件完全不知道她在哪、吃过没有 ⇒ 会写出前后矛盾的事 ✗
    whereHintL ? `\n${whereHintL}` : '',
    mealHintL ? `\n${mealHintL}` : '',
    '⚠️⚠️ 上面「你此刻在哪 / 吃过没有」是**事实** —— 这件事要跟它对得上：',
    '   🚫 别写成还在别的地方、也别在这件小事里莫名其妙"刚吃完饭"或"还没吃"（除非上面那条说了）。',
    '⚠️⚠️ 上面那句**别原样复述** —— 具体那一下到底怎么样（在哪儿、旁边有没有人、你心里怎么想）',
    '   **完全由你自己定**，也可以换成同一类的别的小事。',
    '   ⚠️ **每次都写出不一样的那一下** —— 别像在填模板，也别用「谁也没…」这种套话开头。',
    `🎲 这次随机到的方向（用一两个就行，不必全用）：${roll}`,
    noRepeat.length
      ? `⚠️ 最近已经发过这些（**别再写同一类事、也别用同样的句式**）：\n${noRepeat.join('\n')}`
      : '',
    // ⚠️ 2026-09-15：**别把这个时段提示当句子开头用**。
    //    实测它会把模型带成「下午房东来催房租，回了句知道了」这种
    //    —— 以时间开头、而且**把主语省掉了**（读起来像房东回的话）。
    planObj.slot ? `（时间段：${planObj.slot} —— 只是告诉你这事发生在什么时候，**别拿它当句子开头**）` : '',
    cast
      ? `\n⚠️ **这件事里出场的人**（是你认识的人，按下面的设定来，别写得像陌生人）：\n${cast}`
      : '',
    related.length
      ? `\n⚠️ 和这件事**有关联的往事**（你记得，要体现出前后呼应，别当成第一次）：\n${related
          .map((e) => `· ${e.text}`)
          .join('\n')}`
      : '',
    // ⚠️⚠️ 2026-09-18 加（用户截图：「为什么感觉这个事件有点怪」）：
    //    事件库那条只写了「放学直接去打工，校服都没换」，她扩写成
    //    「围裙一系就开工，**粉笔灰**还在袖口上」——**围裙**（她的工作场所是客服室，
    //    不是后厨/食堂）、**粉笔灰**（那是老师的画风）**全是模型自己加的**，
    //    而且跟人设打架。所以钉一条：事件里没写的东西，别自己补。
    // ⚠️⚠️ 2026-09-18 加（用户截图：她发了一条一级事件「隔了一条马路，立希在对面，
    //    两个人谁也没停」，群友回「不相干」，她答「**行，我编的**，你还真回头核对（」）。
    //    ⚠️ 一级事件是**她今天真的经历的小事**（系统按当前时段抽的）——
    //    设定上**真发生过**，所以**不许说"我编的"**：那既否定了她自己的经历，
    //    也会让群友觉得"原来她说的都是编的"，人设直接塌。
    '⚠️⚠️ **这件事是真的发生过的**（就在今天、那个时段）—— 所以：',
    '   · 🚫 **绝不许说「我编的」「我瞎说的」「随便说的」** —— 那是自己拆自己的台；',
    '   · 群友说「不相干」「这跟刚才聊的没关系」只是在说**话题跳了** ——',
    '     可以「嗯」一声、可以嘴硬（「谁说一定要有关系」）、也可以不理，**但别认成"我编的"**；',
    '   · 被追问细节就照实说（不知道的部分就说不知道），**别改口**。',
    '⚠️ **但别自己发明身份 / 场所**：你是什么身份、平时在哪儿，**以你的人设设定为准** ——' +
      '别凭空加围裙、餐盘、粉笔灰、讲台这种跟你设定不符的东西。' +
      '（**细节可以自由补**：地点、声音、天气、心里那一下都行；能改的只是细节，身份和场所的类别不能改。）',
    extra.extraHint ? `\n${extra.extraHint}` : '',
  ].filter(Boolean);

  // ⚠️ 2026-11-13：调试用 —— 传 `{ dryRun: true }` 只把提示词交出来，不调模型。
  //    用来核对"提示词到底长什么样"，或者把同一段提示词喂给别的模型比输出。
  if (extra.dryRun) return { system: extra.system ?? buildSystem(), user: lines.join('\n') };

  /* 生成 → 润色 → 用完整当前时间核对；对不上就带着原因打回重写（最多 4 次，仍不对不发） */
  const now0 = Date.now();
  const sys = extra.system ?? buildSystem();
  let lastWhy = '';
  let prevText = '';
  for (let attempt = 0; attempt < 4; attempt++) {
    const retryHint =
      attempt && lastWhy
        ? `\n\n⚠️ 上一次写的「${prevText.slice(0, 120)}」跟当前时间对不上（${lastWhy}）。` +
          `现在的时间是 ${nowFullText(now0)} —— 必须按这个时间重写一句，别写这个点上不可能发生的事。`
        : '';
    let raw = '';
    try {
      raw = await phrase({ system: sys, user: lines.join('\n') + retryHint, maxTokens: 260, timeoutMs: 25000 });
    } catch (e) {
      log.warn(`[日常事件] 生成失败（第 ${attempt + 1} 次）：${e.message}`);
      lastWhy = `生成失败：${e.message}`;
      continue;
    }
    const tidied = tidyLifeText(raw);
    const candidate = await naturalize(tidied, { where: '一级事件' });
    const chk = await checkEventAgainstTime(candidate, now0);
    if (chk.ok) return candidate;
    lastWhy = chk.why || '与当前时间不符';
    prevText = String(candidate ?? '');
    log.info(
      `[日常事件] 生成内容对不上现在的时间（${nowFullText(now0)}）⇒ 打回重写（第 ${attempt + 1} 次）：${lastWhy} ｜「${prevText.slice(0, 60)}」`,
    );
  }
  log.warn(`[日常事件] 连续 4 次都对不上当前时间（${lastWhy}）→ 这次不发`);
  return '';
}

/**
 * ⚠️ 2026-10-03 加（用户截图问「为什么这两句连一起了」）：
 *
 *   现场那条一级事件的文本是：
 *     `……那个新来的，已经在群里把话往我这儿引了 我还在门口站着呢，她先来敲门了……`
 *   注意「引了」和「我还在」之间**只有一个空格，没有标点** —— 读起来是病句。
 *
 *   提示词里明明写着「标点只用：。 ， ？ ！ …… ~」，但模型偶尔还是会漏一个。
 *   ⇒ 代码兜底：**汉字 + 空格 + 汉字 ⇒ 补一个「。」**
 *     （中文聊天里这个位置出现空格本来就不是正常用法；
 *       ⚠️ 只认**空格/全角空格**，不碰换行 —— 她真分了行就别动它。）
 */
function tidyLifeText(t) {
  const s = String(t ?? '').trim();
  if (!s) return s;
  return s.replace(/([\u4e00-\u9fa5])[ \u3000]+([\u4e00-\u9fa5])/g, '$1。$2');
}

/**
 * 拼这个调用用的 system。
 *
 * ⚠️⚠️ 2026-09-15 修的真问题：**原来人设根本没进提示词**。
 *
 *    `llm.phrase()` 只发 system + user 两条消息，**不会自动带任何知识库** ——
 *    而我第一版在提示词里写了「你自己的人设细节在系统提示词里，按那个来」，
 *    等于在骗模型。出来的就是一段没有性格的通用文本（"今天午饭被偷了，好倒霉"）。
 *
 *    现在把 `persona.md` 真的拼进来。只取人设，不带服务器库/群记忆 ——
 *    中午丢了份饭不需要 Minecraft 资料（而且省提示词）。
 */
function buildSystem() {
  let persona = '';
  try {
    persona = personaText();
  } catch (e) {
    log.debug(`取人设失败：${e.message}`);
  }
  if (!persona) return LIFE_SYSTEM;
  return `${persona}\n\n---\n\n${LIFE_SYSTEM}`;
}

/**
 * 「主群」—— `config.chat.group`。
 *
 * ⚠️ 分群之后（2026-09-15），有几处**只能挑一个群**来用，统一挑主群：
 *   · 润色一级事件时看的"同类往事"（因为**文案是所有群共用一份**，见 `commit()`）；
 *   · 主动私聊（私聊不属于任何群，用她"主战场"那条世界线）。
 */
function mainGroup() {
  return String(config.chat?.group ?? '');
}

/** 和这次事件同类的往事（按标签对上就算） */
function relatedPast(tpl, n = 4) {
  const tags = new Set(tpl.tags ?? []);
  if (!tags.size) return [];
  return storyline
    .recent(60, mainGroup())
    .filter((e) => (e.tags ?? []).some((t) => tags.has(t)) || [...tags].some((t) => e.text.includes(t)))
    .slice(-n);
}

const LIFE_SYSTEM = `你是「${persona.charName()}」（自称 ${persona.selfName()}）。现在要你**主动在群里说一句**，内容是你今天遇到的一件小事。

⚠️ 规矩（按重要性）：

1. **这就是一条群消息**，不是日记、不是独白、不是旁白。
   **视角是你自己**（第一人称，直接说），别加括号动作描写。
   ⚠️ 只是"视角是你" —— **别人当然可以出现，而且该出现就出现**，
   别把每一件事都写成你一个人扛。
   ⚠️ **下面给你的「今天发生的事」是用第三人称写的（「她」「她的」）—— 那个「她」就是你自己**，
      写出来一律换成「我」。别把「她」当成别人、也别原样搬到正文里。
      （2026-11-13 加：节日说明那段原来全是「她那天…」，直接当今天的事实交给你，人称容易串。）
2. **长度：一到两句，最好 30 字以内。** 长了就不像随手发的了。
   ⚠️ 但"短"不是目的 —— **先让人看懂**。实在一两句说不清，就多写几个字，
   别为了压字数把"谁、干了什么"都省掉（省掉就变成看不懂的半截话）。
3. ⚠️⚠️ **群里的人不知道这件事**（<主人> 2026-09-15 截图反馈：「这个很明显，群友看不懂在说什么」）。
   这是这条消息**最容易犯的错**，单独列一条：
   · ⚠️⚠️ **每一句都要有主语：你做的动作必须写出「我」。**
     中文口语习惯省主语，但这条是**给群里看**的消息 —— 省了主语就会变成
     "不知道是谁做的"，甚至被读成"是对方做的"（实测「房东来催房租，回了句知道了」
     就被读成**房东**回了句知道了，想说的其实是"我"）。别人的动作就写清是谁。
   · 🚫 **不能只提"那条消息""那个东西""那个事"** —— 群里没人知道你在说哪个；
   · 🚫 **别写成"事件摘要"或旁白**（把给你的设定换个说法复述一遍），那不是说话；
   · ✅ 要像**把刚发生的事讲给群里听**：**谁 + 干了什么 + 结果或者你的反应**，
     一个都不能缺；
   · ⚠️⚠️ **不许只给中间那一截**（<主人> 2026-11-13：「发出来容易感觉有点没头没尾的」）：
     **有头** = 是什么引起来的（谁来了、发生什么、我先在做什么）；
     **有尾** = 后来怎么样了、我什么反应。
     只写「一晚上没几个单子」「班排得正常，到点交班」这种，就是没头没尾的一截。 ✅ 「刚坐下就来了一单，处理完又没动静了，一晚上就这么几个」；
   · ⚠️⚠️ **开头得有个说话的起头**（<主人> 2026-11-13：「一般群友聊天的时候不会直接说事，会有个起头的句式」）：
     ✅ 像「今天」「刚」「刚才」「说起来」「对了」「我」「你们猜」这种口语的开口，
        或者先说个场景（「刚从店里出来」）。
     🚫 别一上来就是报告体（「组长让她加班半小时」「一晚上没几个单子」直接丢出来）。
     🚫 但也别每条都用「今天」开头、也别老用同一个起头 —— 会腻。
   · ⚠️ **别在对白里再套引号**（一句话里塞一句带引号的话，读起来像文档不像聊天）；
   · ⚠️ 代词要能落地：第一次提到的人/东西**说清楚是什么**，后面才可以用"他""那个"。
   · ⚠️ **别省主语**。中文口语爱省主语，但这里省了容易读成"是别人做的" ——
     实测出过「房东来催房租，回了句知道了」这种：读起来像**房东**回了句知道了。
     谁做的动作就写清是谁做的。
4. 语气是**她自己的**：表面淡、底子温柔、偶尔自嘲。**不诉苦**，不卖惨，
   也不许总结升华（「生活还是美好的」这类一律不许）。
5. 🚫 不要用破折号、不要用书名号、不要用 markdown。
   标点只用：。 ， ？ ！ …… ~
   ⚠️ **一律用简体字**，别写繁体（实测出过「音樂祭」这种 —— 混在简体里很扎眼）。
6. 🚫 不要问"你猜怎么着"这种吊人胃口的开场；**直接说事**。
7. 如果给了「有关联的往事」，**要让人看出你记得**（可以更气、可以自嘲"又来"），
   但**别复述往事本身**。
8. 只输出那一句话，**不要引号、不要任何解释**。
9. ⚠️ 上面如果给了「这件事里出场的人」，那就是**真的有人在场** ——
   要么提到她，要么这句话是因为她说的/做的事才说的。**别把给了你的人丢掉不写。**
   称呼按设定来，**别解释她是谁、别加身份说明**（群里没人需要你介绍）。
10. ⚠️⚠️ **听你说话的人是群友，不是那些出场的人。**
   ${persona.promptText('castNames')}她们是**你在跟群友讲的事里的人** ——
   🚫 别写成你在对她们说话、吩咐她们、或者跟她们你一句我一句。
   （真实踩过：<主人> 截图反馈「最后一句有点问题，说话对象应该是群友，
     而不是对${persona.narrativeName()}队友说的」——那次是把给队友下的命令直接发到群里了。）

⚠️ 如果上面给了「今天是：…」，那是**她今天的处境**，要自然融进去
（放假就别提上学；节日就带一点那天她自己的感受）。
⚠️ 上面那些人设条目是你的**事实底子**，不是让你背的 —— 别复述设定，
只按它来说话。`;

/**
 * 记下"发了"，并排下一次。
 *
 * @param {object} planObj `plan()` 返回的对象
 * @param {string} text 真正发出去的话
 * @param {number} [at]
 * @param {{skipStoryline?:boolean}} [opts]
 *   `skipStoryline`：**只消费这个每日槽位，但不写一级故事线**。
 *   ⚠️ 二级剧情用它 —— 槽位被剧情占了，那一级事件其实**没有发生**，
 *      写进去就等于故事线里凭空多了一件没发生过的小事。
 */
/**
 * 记下"发了"，并排下一次。
 *
 * @param {object} planObj `plan()` 返回的对象
 * @param {string} text 真正发出去的话
 * @param {number} [at]
 * @param {{skipStoryline?:boolean, groups?:string[]}} [opts]
 *   `skipStoryline`：**只消费这个每日槽位，但不写一级故事线**。
 *   `groups`：**只给这几个群写故事线**（分群之后用得上：这一格有些群走剧情去了，
 *     它们不该再记一条"日常小事"）。
 */
export function commit(planObj, text, at = Date.now(), opts = {}) {
  // ⚠️ 分群之后：**记到哪个群由 opts.groupId 说了算**（没给就退回 `''` 桶 / planObj 里带的）
  const gid = gkOf(opts.groupId ?? planObj?.groupId ?? '');
  const b = bucketOf(gid, true);
  b.fired = (b.fired || 0) + 1;
  b.lastFireAt = at;
  b.nextAt = 0; // 下次 plan() 会按"上次+冷却"重排
  // ⚠️ 记下"这个时段今天用过了"（一个时段一天只出一条，见 plan()）
  if (planObj?.slot) {
    b.firedSlots = Array.isArray(b.firedSlots) ? b.firedSlots : [];
    if (!b.firedSlots.includes(planObj.slot)) b.firedSlots.push(planObj.slot);
  }
  // ⚠️ 2026-11-13：记下"这个**事情**什么时候出现过"（保底机制用，见 plan() 的 STARVE_DAYS）
  const seenKey = String(planObj?.template?.baseText ?? planObj?.template?.text ?? '').trim();
  if (seenKey) {
    b.seen = b.seen && typeof b.seen === 'object' ? b.seen : {};
    b.seen[seenKey] = at;
    // 只留一年内的，别让这个对象一直长大
    const cutoff = at - 365 * 86400000;
    for (const [k, ts] of Object.entries(b.seen)) if (!(Number(ts) > cutoff)) delete b.seen[k];
  }
  const line = String(text ?? '').slice(0, 200);
  // ⚠️ 文案为空 = 这一格**没发任何日常**（全被剧情占了）→ 不往 recent 里塞空条目
  if (line) {
    b.recent = [
      ...(b.recent ?? []),
      { at, slot: planObj?.slot ?? '', event: planObj?.template?.text ?? '', text: line },
    ].slice(-20);
  }
  stats.fired++;
  stats.lastFireAt = at;
  save();
  if (opts.skipStoryline) return;
  // 写进故事线（一级，重要度按权重）
  //
  // ⚠️⚠️ 每个群**各记各的**（这个项目里"分群隔离"踩过好几次）：
  //     文案可以是一份、发到几个群，但**每个群都要在自己那条世界线里记一笔**，
  //     否则 B 群的下一件事就看不到"这件事在 B 群也发生过"。
  //     ⚠️ `opts.groups` 给了就只写那几个（有些群这一格走剧情去了）。
  const gs = Array.isArray(opts.groups)
    ? opts.groups.map(String)
    : gid
      ? [gid]
      : targetGroups();
  for (const g of gs) {
    try {
      storyline.note({
        tier: 1,
        imp: planObj?.template?.w ?? 2,
        text: planObj?.template?.text ?? text,
        tags: planObj?.template?.tags ?? [],
        at,
        groupId: g,
      });
    } catch (e) {
      log.debug(`写故事线失败（群 ${g}）：${e.message}`);
    }
  }
  if (!gs.length) log.debug('[日常] 没有要写的群 → 没写故事线');
}

/** 这个事件该发到哪些群 —— 一级群（档位 1）+ 在 `trigger.allowGroups` 里 */
/**
 * 这个事件该发到哪些群 —— 一级群（档位 1）+ 在 `trigger.allowGroups` 里。
 *
 * ⚠️ 2026-09-15 **分群参数**：还能用 `groupParams["<群号>"].life.enable = false`
 *    把**某个群**单独关掉（它就不收日常事件了）。
 *    例：大群不想刷屏、小群想多发几条 —— 用这个，不用动全局。
 */
/**
 * **进事件系统的群**（= 档位 1 + 在 `trigger.allowGroups` 里）—— **不管 `life.enable`**。
 *
 * ⚠️⚠️ 2026-10-15 抽出这个函数（用户报：「**另一个群也是 1 级群，为什么这里没显示**」）。
 *    起因：**B站分享**要的是「1 档群」，我当时却接了 `targetGroups()` ——
 *    那个是**「现在开着日常事件的群」**（末尾多一条 `life.enable !== false` 的过滤）✗
 *    ⇒ 用户把某个群的日常事件关掉之后，那个群就从 B站分享的下拉里**消失了** ✗
 *    ⚠️ 这两套判据本来就说好是分开的 —— 见下面 `isEventGroup` 的注释：
 *      「`life.enable=false` 的群**仍然算"进事件系统"**（只是被单独关掉了日常事件）」。
 *    ⇒ 要「1 档群」用**这个**；要「现在该发日常事件的群」用 `targetGroups()` ✓
 */
export function eventGroups() {
  const allow = (config.trigger?.allowGroups ?? []).map(String);
  const lv = config.trigger?.groupRespondTo ?? {};
  return Object.keys(lv)
    .map(String)
    .filter((g) => Number(lv[g]) === 1)
    .filter((g) => !allow.length || allow.includes(g));
}

/**
 * 日常事件该发到哪些群 —— **1 档群，再排掉自己单独关掉日常事件的那些**。
 * ⚠️ 只在 `life.js` 内部（和「今天该发几条」那套）用；要「1 档群」的场合
 *    （B站分享、手动开剧情…）请用 `eventGroups()` —— 别再用这个（2026-10-15 栽过一次）✗
 */
export function targetGroups() {
  return eventGroups().filter((g) => config.groupParams?.[g]?.life?.enable !== false);
}

/**
 * 这个群**进不进事件系统**（= 是不是 1 档群、而且在白名单里）。
 *
 * ⚠️ <主人> 2026-09-15：「**挡位 2 不能进事件系统，只有 1 才能设置**」。
 *    所以「按群设定」那张表、手动开剧情、以及事件/剧情的分群参数，
 *    **都只认这里返回 true 的群** —— 2 档群只是"她会在那儿说话"，不参与事件系统。
 *    ⚠️ `life.enable=false` 的群**仍然算"进事件系统"**（只是被单独关掉了日常事件），
 *       所以这里用的是**没过滤 enable 的那套判据**。
 */
export function isEventGroup(groupId) {
  const g = String(groupId ?? '').trim();
  if (!g) return false;
  const allow = (config.trigger?.allowGroups ?? []).map(String);
  const lv = config.trigger?.groupRespondTo ?? {};
  if (Number(lv[g]) !== 1) return false;
  return !allow.length || allow.includes(g);
}

export function status(groupId = '') {
  const gid = gkOf(groupId);
  // ⚠️ 界面查状态时也对一次齐 —— 不然界面上显示的还是旧的目标条数（2026-09-16）
  try {
    syncTarget(gid);
  } catch {}
  const b = bucketOf(gid, true);
  const { start, end } = windowOf(Date.now(), gid);
  let today = [];
  let off = false;
  try {
    const h = holiday.on();
    today = h.names;
    off = h.off;
  } catch {}
  return {
    // ⚠️ 这个状态是**哪个群**的（分群之后界面上要显示得清）
    groupId: gid,
    enable: cfgFor(gid).enable !== false,
    slots: slots.length,
    templates: templateCount(),
    loadedAt,
    day: b.day,
    target: b.target,
    fired: b.fired,
    nextAt: b.nextAt,
    lastFireAt: b.lastFireAt,
    today,
    off,
    window: `${num(cfgFor(gid).startHour, 7)}:00-${num(cfgFor(gid).endHour, 24)}:00`,
    cooldownMs: cooldownMs(gid),
    lateToleranceMs: lateToleranceMs(gid),
    nowInWindow: Date.now() >= start && Date.now() < end,
    targets: targetGroups(),
    // ⚠️ 2026-10-15 加：**1 档群**（不管日常事件开没开）—— B站分享的下拉用它 ✓
    targetsAll: eventGroups(),
    // ⚠️⚠️ `fired` 一律是「**这个群今天记账了几条**」（= `todayPlan().fired`）。
    //
    //    2026-09-15 修：原来 `...stats` 放在最后，把 `fired` **覆盖**成了
    //    「**这个进程跑了几条**」——于是每次重启，启动日志都显示「今天 0/5 条」，
    //    看着像状态没读进来（我为此查了一轮，还怀疑过状态丢盘）。
    //    进程内的计数改成 `statsFired`，别再叫 `fired`。
    fired: b.fired,
    skipped: stats.skipped,
    statsFired: stats.fired,
    lastError: stats.lastError,
    // ⚠️ 分群之后顺手把**每个群**的进度也带上（界面上那张"按群"的表直接用）
    byGroup: targetGroups().map((g) => {
      const x = bucketOf(g);
      return {
        groupId: g,
        day: x?.day ?? '',
        target: x?.target ?? 0,
        fired: x?.fired ?? 0,
        nextAt: x?.nextAt ?? 0,
      };
    }),
  };
}

/** ⚠️ 测试专用：清空所有群的桶 */
export function __clear() {
  buckets = new Map();
  stats.fired = 0;
  stats.skipped = 0;
  stats.lastError = '';
}

/** ⚠️ 测试专用：重新读盘（用来验证"老格式 → 分群"那次迁移） */
export function __reloadState() {
  buckets = new Map();
  loadState();
}

/** ⚠️ 测试专用：直接塞某个群（默认 `''` 桶）的状态 */
export function __setState(patch = {}, groupId = '') {
  const b = bucketOf(groupId, true);
  Object.assign(b, patch);
}

/** 给管理界面看的：**这个群**今天还剩几条、下次大概什么时候 */
export function todayPlan(groupId = '') {
  const b = bucketOf(groupId, true);
  return {
    groupId: gkOf(groupId),
    day: b.day,
    target: b.target,
    fired: b.fired,
    remaining: Math.max(0, (b.target || 0) - (b.fired || 0)),
    nextAt: b.nextAt || 0,
    recent: (b.recent ?? []).slice(-10).reverse(),
  };
}

reload();
loadState();
