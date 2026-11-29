/**
 * 每周一次的「记忆压缩」——**由模型自己决定留什么、删什么**。
 *
 * ## 为什么要有这个文件
 *
 * 记忆（`learned.md` / `knowledge/accounts/<QQ>/learned.md`）是**每轮全量注入**的，
 * 记多了不只是"占点地方"，而是每轮都要为它付一次 prefill；`learned.js` 里那个
 * 8,000 字上限就是为这件事兜底的。但**上限只是拦着不让无限涨**，真到顶了还是得有人压。
 *
 * ⇒ 压的动作交给模型：把现有条目整批给它，让它输出压缩后的版本。
 *   ⚠️ **这里没有任何"第几条先删"的代码判据** —— 哪条该留、哪条该并、哪条已经过时，
 *   由模型按内容判断（和"学习只走工具"是同一条思路：内容的事交给模型，代码只管兜底校验）。
 *
 * ## 什么时候压
 *
 * ① 距上次压缩 ≥ 7 天；
 * ② 落在**凌晨 3~5 点**（低峰：不跟聊天抢本地那个唯一的 KV 槽，也不跟用户抢时间）；
 * ③ 此刻**没有在跑的模型调用**（`activeCalls() === 0`）—— 抢槽会让主请求全量重算，
 *    首字直接从 1.2 秒跳 12 秒 ✗
 * ④ 条目 ≥ 4 条（太少不值得压，白花一次调用）。
 *
 * 没压成（条件不满足 / 模型输出不合格）⇒ **什么都不写**，下一个小时再试。
 * 压缩之后逐条保留"压前 / 压后"的字数与条数进日志，方便回看是不是压狠了。
 *
 * ## 兜底校验（三道，缺一不可）
 *
 * ① `rewriteEntries()` 内部过 `validateFile()` —— 解析不出条目就整批不写；
 * ② **条数不能少一半以上**（模型抽风把 17 条压成 2 条 ⇒ 那是丢记忆，不是压缩）；
 * ③ **压缩后不能比原来长**（比原来长说明它在扩写，不是压缩）。
 *
 * 任一不过 ⇒ 记一条 `skipped`，原文一个字都不动 ✓
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { listEntries, rewriteEntries } from './learned.js';
import { streamChat, activeCalls } from './llm.js';
import { log } from './log.js';

/** 一周 */
const WEEK_MS = 7 * 24 * 3600 * 1000;
/** 允许压缩的小时（含 3，不含 6）—— 凌晨这段时间用户基本不在 */
const HOUR_FROM = 3;
const HOUR_TO = 6;
/** 少于这么多条就不压（压了也省不出什么，白花一次调用） */
const MIN_ENTRIES = 4;

const STATE_FILE = 'state/memory-compact.json';

function readState() {
  try {
    const o = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
    return o && typeof o === 'object' ? o : {};
  } catch {
    return {};
  }
}

function writeState(obj) {
  try {
    mkdirSync(dirname(STATE_FILE), { recursive: true });
    writeFileSync(STATE_FILE, JSON.stringify(obj, null, 2), 'utf8');
  } catch (e) {
    log.warn(`[记忆压缩] 状态落盘失败（不影响压缩本身）：${e.message}`);
  }
}

/** 这个号上次压缩是什么时候（按 selfId 分家 —— 每个号的记忆是各自一份） */
function lastAtFor(selfId) {
  const o = readState();
  return Number(o?.[String(selfId)]?.lastAt) || 0;
}

function markDone(selfId, info) {
  const o = readState();
  o[String(selfId)] = { lastAt: Date.now(), ...info };
  writeState(o);
}

/** 该不该压（不真压，只回答"现在是不是时候"）*/
export function shouldCompact(selfId, now = Date.now()) {
  const entries = listEntries() ?? [];
  if (entries.length < MIN_ENTRIES) return { yes: false, why: `只有 ${entries.length} 条，不值得压` };
  const since = now - lastAtFor(selfId);
  if (since < WEEK_MS) {
    const days = Math.floor(since / 86400000);
    return { yes: false, why: `上次压完才 ${days} 天（要满 7 天）` };
  }
  const h = new Date(now).getHours();
  if (h < HOUR_FROM || h >= HOUR_TO) {
    return { yes: false, why: `现在是 ${h} 点，等凌晨 ${HOUR_FROM}~${HOUR_TO - 1} 点再压` };
  }
  const busy = activeCalls();
  if (busy > 0) return { yes: false, why: `还有 ${busy} 个模型调用在跑，别抢那个唯一的槽` };
  return { yes: true, why: '' };
}

const SYS = [
  '你在整理一份长期记忆库 —— 这是一个 Minecraft 服务器 QQ 机器人（她自己也在这个群里）**自己记下来的笔记**。',
  '现在要**压缩**它：把一批笔记条目变短、变少，但不丢真正有用的信息。',
  '',
  '## 每条笔记最后那行 `> 记于 2026-10-05 ｜ 时效：长期`',
  '',
  '这是**先看它、再看内容**的第一依据（记于 = 这则笔记是哪天写下的）：',
  '',
  '· **时效：一次性** —— 只对某个时间点有意义。记的日期已经过去 ⇒ **直接删**，不用留恋',
  '  （「明天要去考试」「这周日的活动」，过了就是噪音）；',
  '· **时效：短期** —— 这阵子的事。记的日期在**两周以前** ⇒ 大概率可以删；',
  '· **时效：长期** —— 除非内容被新条目取代了，否则**留着**；',
  '· **时效：待定** —— 按内容自己判；',
  '· ⚠️ **整条没有这一行**（早期记的、还没来得及补）⇒ 按内容判，🚫 **别因为缺这行就删它**。',
  '· `搜索·` 开头的是**当时查来的资料**：日期在两周以前的，按内容判断还准不准 ——',
  '  具体数字（天气、比分、价格）多半过时了，可删；操作步骤 / 链接 / 规则类的留着。',
  '',
  '## 判断标准（哪些必须保住）',
  '',
  '· **人的身份信息**：称呼、别名、QQ 号、谁是谁、谁负责什么 —— 一个字都不能丢；',
  '· **服务器事实**：IP、端口、版本、群规、报名方式、白名单、指令 —— 数字和专有名词要原样保留；',
  '· **主人对她的要求与偏好**：他希望她怎么说话、什么别做、什么一定要做；',
  '· **她跟谁约过什么**：答应过的事、正在等的事；',
  '· **群里反复出现的梗 / 内部叫法**（这类东西丢了，她下次就不认得那个词了）。',
  '',
  '## 可以删或大幅精简的',
  '',
  '· **一次性的、已经过去的事**（「明天要去国考」「这周末上线」）—— 时间过了就没用了；',
  '· **同一件事的多个版本**：只留最新最准的那条，旧的并进去或删掉；',
  '· **冗余的铺垫与客套**（「他说…然后我说…最后」这种过程叙述）；',
  '· **重复表达**：两条讲的是同一件事，合成一条；',
  '· **明显只对当时那一句话有意义的闲聊**（跟服务器、跟她、跟这些人无关的）。',
  '',
  '## 输出格式（硬要求，别的什么都不许有）',
  '',
  '只输出一个 JSON 数组，每个元素是 `{"title": "主题", "body": "内容"}`：',
  '',
  '· `title` 是她以后能搜到的关键词（保留原条目里的专有名词、名字、数字）；',
  '· `body` 用**她自己的口气**写，2 句以内，不要"由谁于何时教学录入"这类流水账；',
  '· 不要 Markdown 代码块、不要解释、不要前后缀文字；',
  '· 数组里**一条都不能为空**（title 和 body 都要有）。',
  '',
  '## ⚠️ 每条 body 的**最后一行必须原样保留**它是哪条笔记的日期和时效',
  '',
  '就是原来那条结尾的 `> 记于 2026-10-05 ｜ 时效：长期` —— **一字不改**，日期尤其别改。',
  '· 两条合并成一条时，取**日期最早**的那行（那条信息存在得更久）；',
  '· 原条目本来就没有这行 ⇒ 就不用加（别自己编一个日期）。',
].join('\n');

/** 从模型输出里抠出 JSON 数组（它常带代码块或前后废话） */
function parseArray(raw) {
  const s = String(raw ?? '');
  const i = s.indexOf('[');
  const j = s.lastIndexOf(']');
  if (i < 0 || j <= i) return null;
  try {
    const arr = JSON.parse(s.slice(i, j + 1));
    return Array.isArray(arr) ? arr : null;
  } catch {
    return null;
  }
}

/**
 * 压一次。
 * @param {{selfId?:string, force?:boolean, dryRun?:boolean}} opts
 *   `force` 绕过"满 7 天 / 凌晨 / 空闲"这三道闸（手动跑用），但仍会做兜底校验
 *   `dryRun` 只调模型看结果，**不写盘**
 */
export async function compactMemory(opts = {}) {
  const selfId = String(opts.selfId ?? '');
  const entries = listEntries() ?? [];
  if (entries.length < 2) {
    return { ok: false, skipped: true, why: `只有 ${entries.length} 条，不压` };
  }

  const before = entries.reduce((n, e) => n + String(e.title).length + String(e.body).length, 0);
  log.info(`[记忆压缩] 开始：${entries.length} 条 / 约 ${before} 字`);

  const payload = entries.map((e) => ({ title: e.title, body: e.body }));

  let raw = '';
  try {
    for await (const d of streamChat(
      [
        { role: 'system', content: SYS },
        { role: 'user', content: `现有 ${entries.length} 条：\n\n${JSON.stringify(payload, null, 1)}` },
      ],
      undefined,
      // ⚠️ 压缩的输出可能和原文一样长（8,000 字笔记 ≈ 3,000 汉字 ≈ 2,000 token）
      //    ⇒ 给足 4,000，别让它写一半被截断（截断的 JSON 解析不出来 = 白跑一次）
      { maxTokens: 4000, timeoutMs: 180000, noLite: true },
    )) {
      raw += d;
    }
  } catch (e) {
    log.warn(`[记忆压缩] 模型调用失败（原文不动，下次再试）：${e.message}`);
    return { ok: false, error: e.message };
  }

  const arr = parseArray(raw);
  if (!arr) {
    log.warn(`[记忆压缩] 模型输出不是 JSON 数组（原文不动）：${String(raw).slice(0, 120)}`);
    return { ok: false, error: '模型没输出可解析的 JSON 数组' };
  }

  const clean = arr
    .map((e) => ({ title: String(e?.title ?? '').trim(), body: String(e?.body ?? '').trim() }))
    .filter((e) => e.title && e.body);
  if (!clean.length) {
    log.warn('[记忆压缩] 压完一条都不剩 ⇒ 按"没压成"处理（原文不动）');
    return { ok: false, error: '压缩结果为空' };
  }
  // 兜底 ①：条数不能少一半以上（那是丢记忆，不是压缩）
  const minCount = Math.max(1, Math.ceil(entries.length / 2));
  if (clean.length < minCount) {
    log.warn(
      `[记忆压缩] 压完只剩 ${clean.length} 条（原来 ${entries.length} 条，下限 ${minCount}）⇒ 不写，原文不动`,
    );
    return { ok: false, error: `条数掉太多（${entries.length} → ${clean.length}）` };
  }
  // 兜底 ②：压完不能比原来长（那是扩写）
  /* ⚠️⚠️ 2026-11-27 加：**把 `> 记于 … ｜ 时效：…` 那行补回去**（用户：「记得笔记最好加上
   *   记下来的日期和时效性说明，压缩时能够更有方向地压缩」）——
   *
   *   实测（18 条 → 15 条那次）：模型压缩时把那行**整条丢了** ⇒ 一周压一次、连压几周，
   *   所有笔记的日期和时效就全没了，压缩下一轮又退化成"凭内容猜"✗
   *
   *   ⇒ 代码兜底（模型不可靠）：压完缺这行的，按**标题**去原条目里找同一行补上。
   *     标题被改写（「技术讨论」→「群里常聊的模型版本与技术话题」）就找不到了 ——
   *     那时**不编日期**，只补「时效：待定」，等下次真记东西时自然会带上日期 ✓
   *     ⚠️ 宁可是「待定」，也不能编一个假日期（编了就永远删不掉）。 */
  /* ⚠️ 只认**带完整日期**的（`> 记于 2026-11-27 …`）：
   *   模型压缩时常把它写残（只剩一个 `> 记于`），那种要当"没有"，让下面按标题补回来 */
  const stampOf = (body) => {
    const s = String(body ?? '');
    return (
      s.match(/^\s*>.*记于\s*\d{4}-\d{2}-\d{2}.*$/m)?.[0] ??
      s.match(/^\s*>.*时效：.*$/m)?.[0] ??
      ''
    );
  };
  const oldStamp = new Map();
  for (const e of entries) {
    const s = stampOf(e.body);
    if (s) oldStamp.set(String(e.title).trim(), s);
  }
  for (const c of clean) {
    if (stampOf(c.body)) continue;
    const s = oldStamp.get(String(c.title).trim());
    c.body = `${c.body}\n\n${s || '> 时效：待定'}`;
  }

  // 兜底 ②：压完不能比原来长（那是扩写）
  const after = clean.reduce((n, e) => n + e.title.length + e.body.length, 0);
  if (after > before) {
    log.warn(`[记忆压缩] 压完 ${after} 字比原文 ${before} 字还长 ⇒ 不写，原文不动`);
    return { ok: false, error: `压完反而变长（${before} → ${after}）` };
  }

  if (opts.dryRun) {
    log.info(`[记忆压缩] dryRun：${entries.length} 条 ${before} 字 → ${clean.length} 条 ${after} 字（没写盘）`);
    return { ok: true, dryRun: true, before, after, from: entries.length, to: clean.length, entries: clean };
  }

  const w = rewriteEntries(clean);
  if (!w.ok) {
    log.warn(`[记忆压缩] 写回失败（原文不动）：${w.error}`);
    return { ok: false, error: w.error };
  }
  markDone(selfId, { before, after, from: entries.length, to: clean.length });
  log.info(
    `[记忆压缩] ✅ 完成：${entries.length} 条 ${before} 字 → ${clean.length} 条 ${after} 字` +
      `（省 ${before - after} 字）`,
  );
  return { ok: true, before, after, from: entries.length, to: clean.length };
}

/** 每小时看一眼该不该压（不满足条件就什么都不做）
 * @param {() => string} getSelfId 现取机器人自己的号（`bot.selfId` 要等登录后才有，
 *   ⚠️ 别在启动时抓一次存下来 —— 那时还是空串）
 */
export function startMemoryCompactTick(getSelfId, intervalMs = 3600 * 1000) {
  const tick = async () => {
    try {
      const selfId = String((typeof getSelfId === 'function' ? getSelfId() : getSelfId) ?? '');
      if (!selfId) return; // 还没登录就别算（下一轮再说）
      const r = shouldCompact(selfId);
      if (!r.yes) {
        log.debug(`[记忆压缩] 这次不压：${r.why}`);
        return;
      }
      await compactMemory({ selfId });
    } catch (e) {
      log.warn(`[记忆压缩] 出错（不影响别的功能）：${e.message}`);
    }
  };
  // 开机 5 分钟后先看一次（别刚启动就抢着调模型），之后每小时
  const first = setTimeout(tick, 5 * 60 * 1000);
  first.unref?.();
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  return timer;
}

export { WEEK_MS, MIN_ENTRIES, HOUR_FROM, HOUR_TO };
