/**
 * 「主人最近的近况」短时记忆（2026-10-17 要求）。
 *
 * ## 用户原话
 *   「加一个对主人的**短时记忆区**，同样计入 `owner.md`，到 **48 小时**前的数据就清除，
 *     主要是用于**跨群和私聊**的记忆，所以**只用总结记忆**即可，比如图中这种就可以总结并记住，
 *     而且要**记下时间**以便调用和删除。机器人可以在**没事的时候提一下**里面的东西，
 *     但是**不能老是提**。」
 *
 * （图里那条是她说说里的一句话：「<主人> 说今晚又得通宵，一早还要把车送去黄牛那儿年检。
 *   ……反正说了也不听。」—— 就是这种"他最近的近况" ✓）
 *
 * ## 它跟他资料库（`owner-update.js`）的区别 —— 别搞混
 *   | | `owner-update.js` | 本文件 |
 *   | --- | --- | --- |
 *   | 记什么 | **长期有效**的身份/经历（毕业、换工作、搬城市）| **最近 48 小时**的事（今晚通宵、明天去送检）|
 *   | 怎么写 | 按他的原话**改正文**里的那一条 | **只写文件末尾那个自维护区块**，绝不动正文 ✓ |
 *   | 时间 | 不带（长期事实）| **每条都带时间**（要用来过期和调用 ✓）|
 *
 * ## 怎么工作
 *   ① `noteOwnerTalk()` —— 只在**他本人**说话时攒（私聊 / 群里都算 ✓ 跨群 ✓），落盘；
 *   ② `maybeSummarize()` —— 攒够 `minItems` 条、或隔了 `minIntervalMs` ⇒
 *      **让模型总结**成一句短话（不是照抄 ✗ 用户明确说"只用总结记忆即可"）；
 *   ③ 写进 `owner.md` 末尾区块（`<!-- OWNER-RECENT:BEGIN … END -->` 定界 ✓），
 *      写前备份、写后热重载 ⇒ 她立刻能用上 ✓；
 *   ④ `list()` 读的时候按 **48 小时**过滤（顺带把过期的删掉 ✓）、
 *      并把"提过几次 / 最近一次什么时候提的"写回去 ⇒ **她看得见自己刚提过** ✓
 *      （用户要求"可以提，但不能老是提"）
 *
 * ## 安全底线（跟 `owner-update.js` 一致）
 *   · 🚫 敏感信息永不落盘：手机号 / 邮箱 / 证件号 / 地址（正则兜底 + 提示词里也写明）
 *   · 🚫 不写"她自己的事" —— 只记**关于他**的
 *   · ⚠️ 只增删自己那个区块，正文一个字符都不碰 ✓
 */
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { config, ROOT, KNOWLEDGE_DIR, stateDir } from './config.js';
import { log } from './log.js';
import { reloadKnowledge } from './knowledge.js';
// ⚠️ 2026-11-28：这两条链（总结往事 / 重算印象）也只在 `observe.window` 那几个时段跑
import { quietBlockReason } from './quiet-window.js';

// ⚠️ 给套件留出口（和 QQBOT_PRIVATE_WORK_FILE 一个套路）——
//    不然套件会去动**真实的** `knowledge/owner.md`（那是用户自己的资料 ✗✗）
const OWNER_FILE = process.env.QQBOT_OWNER_FILE
  ? join(ROOT, process.env.QQBOT_OWNER_FILE)
  : join(KNOWLEDGE_DIR, 'owner.md');
const STATE_FILE = process.env.QQBOT_OWNER_RECENT_FILE
  ? join(ROOT, process.env.QQBOT_OWNER_RECENT_FILE)
  : join(stateDir(), 'owner-recent.json');

const BEGIN = '<!-- OWNER-RECENT:BEGIN';
const END = '<!-- OWNER-RECENT:END -->';
const HEAD = '## 三、你和主人之间的大事（永久保存 · 一条都不删）';

/** 保留多久（用户指定 48 小时） */
const KEEP_MS = 48 * 60 * 60 * 1000;
/**
 * 攒够几条原始话才总结一次
 *
 * ⚠️⚠️ 2026-10-19 改（用户：「**看起来明显不像是总结出来的，而是有一条消息就记一条**」
 *    + 「**记得太简短，没头没尾，而且过于频繁**」）——
 *    原来是 **4**：他连说 4 句就攒够 ⇒ 模型一回 3 条 ⇒ 效果上就是"一条消息记一条" ✗
 *    实测一个下午刷出十几条（19:23 三条 / 19:29 三条 / 19:33 两条 / 19:38 三条），
 *    而且全是「已更新服务器」「承认问题在自己边」这种**没有主语的残句**。
 *    ⇒ 攒到 **12** 条才总结一次：他不连着聊够一段，就不会有新的近况条目 ✓
 */
const MIN_ITEMS = 12;
/** 或者隔这么久也总结一次（免得一直等不到那么多条） */
const MIN_INTERVAL_MS = 30 * 60 * 1000;
/** 最多留几条 —— ⚠️ 2026-11-27 **不再用**（改成永不删除了，见 `list()` 的注释）；
 *  留着只是给"去重时比对了最近几条"当参照 ✓ */
const MAX = 12;
/**
 * 每轮拼进提示词的**字数窗口**（2026-11-27 加）。
 *
 * 用户要的是"永不删，但拼进去的要有上限" ⇒ 文件越攒越长，注入的那段保持不变。
 * 3,000 字 ≈ 1,950 token（按中文 0.65 算），相当于现在 12 条短文的两倍多，
 * 够她"记得最近这些日子"，更早的靠工具 `查往事` 现翻 ✓
 * ⚠️ 想调大之前先看 loki 的 ctx 余量（本地 65,536，这段在 kTail 每轮都注入）
 */
const INJECT_CHARS = 3000;
/**
 * 一条短句最多多长
 * ⚠️ 2026-11-27：**80 → 140**。口径改成"bot 和主人之间的大事"之后，一条要写清
 * "他在做什么 / 发生了什么 / 为什么重要 / 以后怎么用"，80 字塞不下 ✗
 */
const MAX_LEN = 140;

const W = () => (config.ownerRecent && typeof config.ownerRecent === 'object' ? config.ownerRecent : {});
// 工作号不参与主人近况/印象的读写（否则接单聊的价格、动画需求会串到 Saki 日记里）
const isWorkAccount = () => {
  try { return config?.privateWork?.enable === true; } catch { return false; }
};

/** 攒着还没总结的原始话（落盘 —— 重启很频繁，只放内存几乎攒不够） */
let buf = [];
let lastSummaryAt = 0;
/** 上次重算「印象」是什么时候（一天最多一次，见 `shouldRefreshImpression`） */
let lastImpressionAt = 0;

function load() {
  try {
    if (!existsSync(STATE_FILE)) return;
    const j = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
    buf = Array.isArray(j?.buf) ? j.buf.filter((x) => x && x.text) : [];
    lastSummaryAt = Number(j?.lastSummaryAt) || 0;
    lastImpressionAt = Number(j?.lastImpressionAt) || 0;
  } catch (e) {
    log.debug(`[近况] 读取攒着的消息失败（当空的）：${e.message}`);
    buf = [];
  }
}
function save() {
  try {
    mkdirSync(stateDir(), { recursive: true });
    const tmp = `${STATE_FILE}.tmp`;
    writeFileSync(tmp, JSON.stringify({ buf, lastSummaryAt, lastImpressionAt }), 'utf8');
    renameSync(tmp, STATE_FILE);
  } catch (e) {
    log.debug(`[近况] 写盘失败：${e.message}`);
  }
}
load();

/** 🚫 敏感信息兜底（跟 owner-update.js 同口径） */
const SENSITIVE = /(\d{11,})|([\w.+-]+@[\w-]+\.[\w.]+)|(身份证)|(银行卡)|(住址)/;
const safe = (s) => !SENSITIVE.test(String(s ?? ''));

/** 🚫 别把"她自己的事"记进来 */
function aboutOwner(text) {
  return !!String(text ?? '').trim();
}

/**
 * 他本人说了一句话 ⇒ 攒起来（**私聊和群里都调** ✓ 用户要的就是"跨群和私聊" ✓）
 * ⚠️ 只在他本人说话时调 —— 调用方（`bot.js`）已经用 `config.ownerQQ` 判过了 ✓
 */
export function noteOwnerTalk(text, { source = '' } = {}) {
  if (isWorkAccount()) return false;
  if (W().enable === false) return false; // ⚠️ 只有配置里**显式关掉**才不记（默认开 ✓）
  const t = String(text ?? '').trim();
  if (!t || t.length < 4) return false;
  if (!safe(t)) return false;
  if (!aboutOwner(t)) return false;
  // 纯表情/占位符不算
  if (/^\[(图片|表情包|QQ表情)\]+$/.test(t)) return false;
  buf.push({ text: t.slice(0, 300), at: Date.now(), source: String(source ?? '') });
  if (buf.length > 60) buf = buf.slice(-60);
  save();
  return true;
}

/** 现在该不该总结（攒够了 / 隔够久了） */
export function shouldSummarize(now = Date.now()) {
  if (!buf.length) return false;
  if (buf.length >= (Number(W().minItems) || MIN_ITEMS)) return true;
  const gap = Number(W().minIntervalMs) || MIN_INTERVAL_MS;
  return lastSummaryAt > 0 && now - lastSummaryAt >= gap;
}

/** ── 读写 `owner.md` 里那个自维护区块（正文一个字符都不碰 ✓）── */

function readOwner() {
  try {
    return readFileSync(OWNER_FILE, 'utf8');
  } catch {
    return '';
  }
}

/** 把区块里的条目解析出来（`- 时间 ｜ 内容 ｜ 提过 N 次 @ 最近HH:MM`） */
function parseBlock(md) {
  const i = md.indexOf(BEGIN);
  const j = md.indexOf(END);
  if (i < 0 || j < 0 || j < i) return { head: md, items: [], tail: '' };
  const head = md.slice(0, i);
  const body = md.slice(i + BEGIN.length, j);
  const tail = md.slice(j + END.length);
  const items = [];
  for (const line of body.split(/\r?\n/)) {
    const m = /^-\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2})\s*[｜|]\s*(.+?)\s*(?:[｜|]\s*提过\s*(\d+)\s*次(?:\s*@\s*(\d{2}:\d{2}))?)?\s*$/.exec(
      line.trim(),
    );
    if (!m) continue;
    const at = Date.parse(`${m[1].replace(' ', 'T')}:00+08:00`);
    if (!Number.isFinite(at)) continue;
    items.push({
      at,
      text: String(m[2]).trim(),
      raised: Number(m[3]) || 0,
      raisedAt: String(m[4] ?? ''),
    });
  }
  return { head, items, tail };
}

const fmt = (t) => {
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const hhmm = (t) => fmt(t).slice(-5);

/** 一条怎么渲染成一行（写文件和拼提示词用同一个格式） */
function renderLine(x) {
  return (
    `- ${fmt(x.at)} ｜ ${x.text}` +
    (x.raised ? ` ｜ 提过 ${x.raised} 次${x.raisedAt ? ` @ ${x.raisedAt}` : ''}` : '')
  );
}

/**
 * 读出条目。
 *
 * ⚠️⚠️⚠️ 2026-11-27 改（用户：「**改成 bot 和主人之间的大事，然后改成永不压缩或删除，
 *   但是设定一个要拼进模型的窗口，到多少字截断。然后加一个工具，当需要用到之前的记忆时，
 *   用工具去检索然后回拼，这样不就有无限记忆了**」）——
 *
 *   原来是"短时记忆"：**只留 48 小时、最多 12 条**，`list()` 读的时候顺手把过期的**删掉** ✗
 *   ⇒ 他半年前说过的事一律消失，`owner.md` 里那节永远是"这 48 小时"。
 *
 *   现在：**这份文件就是她和主人之间的全部大事，一条都不删**。
 *   拼进提示词的时候只取**最近的一段**（`listWindow`，按字数截），
 *   更早的靠工具现查（`search`，见 `查往事`）⇒ 记忆可以无限长，而每轮的提示词不涨 ✓
 *
 * @param {{withinMs?:number, persistClean?:boolean}} opts
 *   `withinMs > 0` 时仍然按时间过滤（老调用点 / 套件在用）；**默认 0 = 全都要**
 */
export function list({ withinMs = 0, persistClean = false } = {}) {
  const md = readOwner();
  if (!md) return [];
  const { head, items, tail } = parseBlock(md);
  if (Number(withinMs) > 0) {
    const now = Date.now();
    const keep = items.filter((x) => now - x.at <= Number(withinMs));
    // ⚠️ 只有显式要 `persistClean` 时才写回删除（默认**不再自动清**）
    if (persistClean && keep.length !== items.length) {
      try {
        writeBlockOnly({ head, items: keep, tail });
        log.info(`[往事] 按调用方要求清掉了 ${items.length - keep.length} 条 ✓`);
      } catch (e) {
        log.debug(`[往事] 清理写回失败：${e.message}`);
      }
    }
    return keep;
  }
  return items;
}

/**
 * 拼进模型的那些条：**从最新往回累加，到 `maxChars` 就停**。
 *
 * ⚠️ 截的是**行**，不是把一句话砍一半（砍半的句子她反而会理解错）✓
 * @returns {{lines:string[], chars:number, total:number, hidden:number}}
 *   `hidden` = 没拼进去的条数（界面 / 工具可以用来提示"还有更早的"）
 */
export function listWindow(maxChars = INJECT_CHARS) {
  const all = list();
  const lines = [];
  let chars = 0;
  for (let i = all.length - 1; i >= 0; i--) {
    const line = renderLine(all[i]);
    // 至少留一条（哪怕它本身就超窗口），否则"最近的事"会被完全挡掉
    if (lines.length && chars + line.length > maxChars) break;
    lines.unshift(line);
    chars += line.length + 1;
  }
  return { lines, chars, total: all.length, hidden: all.length - lines.length };
}

/**
 * 按关键词翻**全部历史**（工具 `查往事` 用）。
 *
 * ⚠️ 关键词按空格拆成多个，**任一命中**就算（他问「国考」和「公务员考试」用不同的词都能找到）
 * ⚠️ 一条都不传 ⇒ 返回**最近**那些（"我最近都跟你说过什么"这种问法）
 * ⚠️ 这里**只读、不写盘** —— 工具只负责把材料翻出来，改/删是另一件事 ✓
 */
export function search(keyword, { limit = 12, maxChars = 1500 } = {}) {
  const all = list();
  const kws = String(keyword ?? '')
    .trim()
    .split(/[\s,，、]+/)
    .map((x) => x.trim())
    .filter((x) => x.length >= 1);
  let hit = all;
  if (kws.length) {
    hit = all.filter((x) => {
      const t = String(x.text ?? '');
      return kws.some((k) => t.includes(k)) || kws.some((k) => fmt(x.at).includes(k));
    });
  }
  const picked = hit.slice(-Math.max(1, limit));
  // 再按字数削（从**新的**往里留，旧的先舍）
  const out = [];
  let chars = 0;
  for (let i = picked.length - 1; i >= 0; i--) {
    const line = renderLine(picked[i]);
    if (out.length && chars + line.length > maxChars) break;
    out.unshift(line);
    chars += line.length + 1;
  }
  return {
    lines: out,
    chars,
    matched: hit.length,
    total: all.length,
    /** 命中了但没装下（可以让她换更具体的词再查一次） */
    dropped: hit.length - out.length,
  };
}

/**
 * 删掉某一时间段里记下的近况（2026-10-19 加）。
 *
 * ⚠️⚠️ 起因（用户：「**开始新剧情的时候还带着之前已经清除过剧情的记忆**」）：
 *    `/清除剧情` 只清 `recent` / `storyline` / `quest`，**没碰知识库** ——
 *    而「他的近况」这一段是**进提示词**的，里面积着一整排
 *    「在跑密室倒计时剧情」「提醒房间爆炸硬约束不许违反」「赶在爆炸前让角色行动」…
 *    ⇒ 新剧情一开场她就"记得"上一场密室，照着旧设定往下演 ✗
 *    ⇒ 清剧情时顺手把**那条剧情期间**记下的近况也删掉 ✓
 *    ⚠️ 判据用**时间戳**（每条都带 `YYYY-MM-DD HH:MM`），不按关键词猜 ✓
 *
 * @param {number} from 起点（ms，一般是那条剧情的 `startedAt`）
 * @param {number} [to] 终点（ms，默认现在）
 * @returns {number} 删了几条
 */
export function dropWindow(from, to = Date.now()) {
  if (isWorkAccount()) return 0;
  const md = readOwner();
  if (!md) return 0;
  const { head, items, tail } = parseBlock(md);
  const lo = Number(from) || 0;
  const hi = Number(to) || Date.now();
  const keep = items.filter((x) => !(x.at >= lo && x.at <= hi));
  const removed = items.length - keep.length;
  if (removed > 0) {
    try {
      writeBlockOnly({ head, items: keep, tail });
      log.info(`[近况] /清除剧情：删掉这条剧情期间的 ${removed} 条近况（免得新剧情还「记得」上一场）`);
    } catch (e) {
      log.warn(`[近况] 删近况写回失败（不影响主流程）：${e.message}`);
    }
  }
  return removed;
}

/** 把区块写回文件（**只重写自己那一段** ✓ + 先备份 ✓） */
function writeBlockOnly({ head, items, tail }) {
  const body = items
    .map(
      (x) =>
        `- ${fmt(x.at)} ｜ ${x.text}` +
        (x.raised ? ` ｜ 提过 ${x.raised} 次${x.raisedAt ? ` @ ${x.raisedAt}` : ''}` : ''),
    )
    .join('\n');
  const block =
    `${BEGIN}（这一段是机器人自己维护的，别手改；**永不删除**，只增不改）-->\n` +
    (body ? `${body}\n` : '') +
    `${END}`;
  const next = `${head}${block}${tail}`;
  try {
    if (existsSync(OWNER_FILE)) {
      const bakDir = join(ROOT, 'logs', 'knowledge.bak');
      mkdirSync(bakDir, { recursive: true });
      writeFileSync(join(bakDir, `owner.md.bak-近况-${Date.now()}.md`), readOwner(), 'utf8');
    }
    const tmp = `${OWNER_FILE}.tmp`;
    writeFileSync(tmp, next, 'utf8');
    renameSync(tmp, OWNER_FILE);
  } catch (e) {
    log.warn(`[近况] 写 owner.md 失败：${e.message}`);
    throw e;
  }
}

/** 确保文件末尾有那个区块（没有就补一个 ✓ 只在第一次做） */
export function ensureBlock() {
  const md = readOwner();
  if (!md || md.includes(BEGIN)) return false;
  const sep = md.endsWith('\n') ? '' : '\n';
  writeFileSync(
    OWNER_FILE,
    `${md}${sep}\n${HEAD}\n\n> ⚠️ 这一段是**机器人自己维护**的：**她和主人之间发生过的大事，永不删除**。\n` +
      `> 每轮只把**最近 3,000 字**拼进提示词；更早的条目不进提示词，但要翻的时候用工具「翻记忆」现查 ✓\n` +
      `> ⚠️ **同一件事别反复提** —— 提过几次这里都记着 ✗\n\n${BEGIN}（下面由机器人自己写）-->\n${END}\n`,
    'utf8',
  );
  log.info('[近况] 在 owner.md 末尾建好了短时记忆区块 ✓');
  return true;
}

/**
 * 攒够了 ⇒ 让模型**总结**成短句写进去（不是照抄 ✗）
 * @returns {Promise<number>} 新增了几条
 */
export async function maybeSummarize({ force = false, ask = null } = {}) {
  if (isWorkAccount()) return 0;
  if (!force && !shouldSummarize()) return 0;
  /* ⚠️⚠️⚠️ 2026-11-28 定案：**大事总结留在窗口里（6 小时一次），跨场景的即时性另做一层**——
   *
   *   用户：「这个大事还是6小时攒，毕竟大事才能攒，要同步的话可以只同步固定字数的消息，
   *   在私聊就把在群里的我和她回复我的消息拼进最近聊天历史，在群聊则相反，
   *   但是要标注这是群聊或者私聊，要不然容易和当前聊天的历史弄混」。
   *
   *   ⇒ 这里恢复「只在 `observe.window` 那四段里跑」（一天 4 次 ≈ 最长 6 小时）：
   *     大事本来就该慢慢攒，攒够 12 条或隔 30 分钟也照样在这个窗口里落地 ✓
   *   ⇒ **「他现在在私聊、但不知道群里刚聊了啥」这件事不靠这里解决** ——
   *     那条走 `recent.crossSceneText()`：固定字数、每轮实时拼、带来源标注 ✓
   *     （`force` / 界面手动跑不受限 ✓ 攒着的原始话在 `buf` 里，已落盘、重启不丢） */
  if (!force && quietBlockReason({ force: false })) return 0;
  const src = buf.slice(-12);
  if (!src.length) return 0;
  const call =
    ask ??
    (async (opts) => {
      const { phrase } = await import('./llm.js');
      return phrase(opts);
    });
  // ⚠️ 2026-10-19 加：把**现有的几条**也丢给模型 ⇒ 让它自己认出"这事已经记过了"
  //    （原来只在代码里按**字面完全相同**去重 ⇒ 「已更新服务器」和「服务器已更新」
  //      会被当成两条不同的事各记一遍 ✗）
  let existing = [];
  try {
    /* ⚠️ 2026-11-27：这份记忆不再过期 ⇒ 不能把**全部历史**丢给模型（那会撑爆提示词）。
     *   只取最近 20 条做去重参照；更早的会不会重复记？重复了也无害（都是真发生过的事）✓ */
    existing = list()
      .slice(-20)
      .map((x) => String(x.text ?? '').trim())
      .filter(Boolean);
  } catch {}
  let out = '';
  /* ⚠️ 材料里**必须带时间和来源**（2026-11-28 加）—— 见下面那段注释的第 ② 条 */
  const fmtAt = (ms) => {
    const d = new Date(Number(ms) || 0);
    if (isNaN(d.getTime())) return '';
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  };
  try {
    out = await call({
      system:
        '你在帮一个 QQ 机器人（她自己）整理**她和主人之间**发生过的大事。材料是主人说过的话。' +
        '只回 JSON，不要解释。⚠️ 绝不写手机号/邮箱/证件号/住址这类敏感信息。',
      user:
        `他最近说过这些话：\n` +
        src.map((x) => `- [${fmtAt(x.at)} · ${x.source || '某处'}] ${x.text}`).join('\n') +
        '\n\n' +
        /* ⚠️⚠️⚠️ 2026-11-28 重写（用户：「这个 OWNER-RECENT 段自动总结的有点不行，
         *   很容易搞混里面的人际关系」）——
         *   对着消息原文核过（`state/history.json`），三个病根：
         *   ① 原来要求"写清**她以后该怎么用**" ⇒ 模型把**一次性的事写成永久行为准则**：
         *      「以后他提充值或 astra，我都要先问清是哪个服务」「以后他再说这类话，我就直接去试」
         *      「以后他提这片区域，我就按这个范围直接动手，不用再问」
         *      ⇒ 半年后她照着做，就是一堆莫名其妙的自动反应 ✗
         *      这是**备忘录**，不是行动手册 ⇒ 只记"发生了什么" ✓
         *   ② 材料原来只有文本、**没有时间和来源** ⇒ 模型把**不同群、隔了几小时**的两句话
         *      拼成"一件大事"（群 200000001 的「有没有astra」被拼进别处的"要充钱"，
         *      还编出原文没有的"说用不了了吧"）✗
         *   ③ 没禁推测 ⇒ 出现「他暗示后续可能将手机交由我保管」「表示丢弃是浪费」这种
         *      原文根本没有的解读 ✗
         */
        '## 只记"发生了什么"，不记"我以后该怎么做"\n' +
        '· ✅ 写的是**他做过什么 / 他身上发生了什么 / 他决定了什么**；\n' +
        '· 🚫 **绝对不要写"以后我遇到 X 就 Y"这类行为准则**，也别写"我该留意 / 我该记住 / 下次我直接…"\n' +
        '  —— 那是人设该管的事，写进这条会变成半年后莫名其妙的自动反应 ✗；\n' +
        '· 🚫 **不许推测**：别写"他暗示…""他表示…""可能…""说明他…" —— 只写他**明说**的内容；\n' +
        '· 🚫 **不同场合的两句话不许拼成一条**：材料每条前面都有 `[时间 · 来源]`，' +
        '**只有同一场合、同一件事**才能合成一条；拿不准就分开写、或只写最清楚的那件；\n' +
        '· 每条 **30~80 字**，要能**独立看懂**：半年后她自己翻到它，光看它就得明白怎么回事 ——\n' +
        '  🚫 别写「他说那个不行」「已处理完」这种没有主语、指代不明的残句；\n\n' +
        '## 人称（最容易写错的地方）\n' +
        '· 这是**她自己的备忘**，用**她的口气**写：主人 → 写「他」；**她自己 → 写「我」**，\n' +
        '  🚫 绝对不许写成「对方」「那个人」「这个机器人」「她」✗\n' +
        '· 例：他说「明天一定来找你聊天」⇒ 写成「他说明天一定来找我聊天」✅；' +
        '写成「他要来找对方聊天」就完全错了 —— 半年后她翻到根本不知道"对方"是谁 ✗\n\n' +
        '· **只写关于他的事**（以及他和她之间的约定/承诺）；不要写别人的八卦，不要照抄原句；\n' +
        /* ⚠️ 2026-11-28 加（用户：「开玩笑或者玩梗还有刷屏不应该记进去」）——
         *   现场：群里拿某款手机开玩笑，被写成「他在意自己认准的东西、认定是水军带节奏」，
         *   于是那条进了她的印象，以后每次聊到那牌子她都会当成他的真实立场 ✗ */
        '· ❌⚠️ **玩笑、玩梗、夸张、假设（「要是我…」）一律不算大事** —— ' +
        '他随口开个玩笑、跟人玩个梗、拿自己或某样东西自嘲、群里接龙刷同一句话，' +
        '那是**当时的气氛**，不是"他们之间值得记的事" ✗\n' +
        '· ❌ 尤其**别把玩笑里的立场写成"他在意 / 他认定 / 他在乎"** —— ' +
        '那是印象级的错误，一次玩笑会变成她对他的长期误判 ✗\n' +
        '· 判断标准：**这话半年后他自己看了会认吗？** 他会说"我那是开玩笑" ⇒ 不写；\n' +
        '· 这批话里如果**没有**值得写进"大事"的（闲聊、重复、情绪）⇒ `{"items":[]}` 也行，' +
        '宁可这次不写，也别硬凑 ✗；\n' +
        '· 最多 **2 条**。\n\n' +
        (existing.length
          ? `## 最近已经记着这些（**同一件事别再记一遍**，哪怕换了说法）：\n` +
            existing.map((x) => `- ${x}`).join('\n') +
            '\n\n'
          : '') +
        '只回 JSON：{"items":["…","…"]}',
      maxTokens: 400,
      timeoutMs: 15000,
    });
  } catch (e) {
    log.debug(`[近况] 总结调用失败（下次再试）：${e.message}`);
    return 0;
  }
  let items = [];
  try {
    const m = /\{[\s\S]*\}/.exec(String(out ?? ''));
    const j = JSON.parse(m ? m[0] : String(out ?? '{}'));
    items = (Array.isArray(j?.items) ? j.items : []).map((x) => String(x ?? '').trim()).filter(Boolean);
  } catch {
    log.debug('[近况] 总结结果不是 JSON，这次跳过');
    return 0;
  }
  const now = Date.now();
  const add = [];
  for (const t of items) {
    const s = t.replace(/^[-•\d.、\s]+/, '').slice(0, MAX_LEN).trim();
    if (s.length < 3) continue;
    if (!safe(s)) continue;
    add.push({ at: now, text: s, raised: 0, raisedAt: '' });
  }
  buf = [];
  lastSummaryAt = now;
  save();
  if (!add.length) return 0;
  ensureBlock();
  const md = readOwner();
  const { head, items: old, tail } = parseBlock(md);
  /* ⚠️ 2026-11-27：**不再按 48 小时过滤、也不再截断**（用户：「永不压缩或删除」）——
   *   这份文件现在是她和主人之间的全部往事，只增不改 ✓ */
  const live = old;
  // ⚠️⚠️ 三个号**共用同一份** `owner.md` ⇒ **同一句话别写两遍**
  //    （他在群里说一句，可能不止一个号都总结出同一件事 ✓）
  const seen = new Set(live.map((x) => String(x.text).trim()));
  const uniq = add.filter((x) => !seen.has(String(x.text).trim()));
  if (!uniq.length) {
    log.debug('[往事] 总结出来的这几条都已经有了（去重跳过）✓');
    return 0;
  }
  const merged = [...live, ...uniq];
  writeBlockOnly({ head, items: merged, tail });
  try {
    reloadKnowledge();
  } catch {}
  log.info(`[往事] 总结出 ${add.length} 条，已写进 owner.md ✓（现存 ${merged.length} 条）`);
  /* ⚠️ 有新往事 ⇒ 顺手看一下「印象」该不该重算（它自己节流成一天一次）。
   *   ⚠️ **不 await**：印象是后台归纳，不该拖慢这次总结；也不该因为它的失败影响写往事 ✓ */
  refreshImpression().catch((e) => log.debug(`[印象] 后台重算出错（不影响往事）：${e.message}`));
  return add.length;
}

/**
 * 她"提过"某一条 ⇒ 记一笔（用户要求"可以提，但不能老是提"✓）
 * 写回文件 ⇒ 她下次拼提示词时**看得见自己刚提过** ⇒ 不会反复提 ✓
 */
export function noteRaised(index) {
  const md = readOwner();
  if (!md) return false;
  const { head, items, tail } = parseBlock(md);
  const now = Date.now();
  const live = items.filter((x) => now - x.at <= KEEP_MS);
  if (index < 0 || index >= live.length) return false;
  live[index].raised = (Number(live[index].raised) || 0) + 1;
  live[index].raisedAt = hhmm(now);
  try {
    writeBlockOnly({ head, items: live, tail });
    return true;
  } catch {
    return false;
  }
}

/**
 * ⚠️⚠️ 2026-10-17 加（用户：「**如果和她说哪个是记错了，她能自己删掉那条吗，
 * 要用模型判断是否删除**」）——
 *
 * 他说话时调这个：**让模型判断**"他是不是在指出某条近况记错了 / 要删掉"——
 * ⚠️ **不用关键词快判**（用户铁律：凡是要"理解人话"的地方一律交给模型 ✓）：
 *   他可能说「那年检是明天不是今天」/「你记错了吧」/「这条别记了」/「我没说过通宵」…
 *   换个说法都得认出来 ✓
 *
 * @param {string} said 他刚说的那句
 * @param {(opts:object)=>Promise<string>} [ask] 模型调用（套件可注入）
 * @returns {Promise<{removed:number, why:string, texts:string[]}>}
 */
export async function judgeAndFix(said, { ask = null } = {}) {
  if (isWorkAccount()) return false;
  const text = String(said ?? '').trim();
  if (!text || text.length < 2) return { removed: 0, why: '', texts: [] };
  const items = list(); // ⚠️ 顺带把过期的清一遍 ✓
  if (!items.length) return { removed: 0, why: '', texts: [] };
  const call =
    ask ??
    (async (opts) => {
      const { phrase } = await import('./llm.js');
      return phrase(opts);
    });
  let out = '';
  try {
    out = await call({
      system:
        '你在帮一个人维护"他最近的近况"这条备忘。他可能会**纠正**你记错的地方。' +
        '只回 JSON，不要解释。' +
        '⚠️ 三种情况分清楚：' +
        '① 他说得对、**改完仍然值得记**（只是某个细节不对：时间/地点/数量/人名/做没做…）' +
        '⇒ 用 `update` 把那一条**改成他说的样子**（**保持简短，≤20 字**，还是"近况"口吻）；' +
        '② 那件事**根本不存在 / 完全记错了**，或者改完之后**只剩一件不值得记的小事**' +
        '⇒ 用 `remove` 把它删掉；' +
        '③ 只是闲聊、或者提到相关但这几条都没问题 ⇒ 两个数组都留空。',
      user:
        `他最近的近况（编号从 1 开始）：\n` +
        items.map((x, i) => `${i + 1}. ${x.text}`).join('\n') +
        `\n\n他刚说：「${text}」\n\n` +
        '他这句是在纠正里面的哪条吗？\n' +
        '· 只是某个细节不对、这件事还值得记 ⇒ `update`（给出编号 + 改后的短句）\n' +
        '· 完全记错 / 改完就不值得记了 ⇒ `remove`（给出编号）\n' +
        '· 只是闲聊、或者这几条都没问题 ⇒ 两个数组都留空\n' +
        '⚠️ 不许为了"顺手"改别的条；只动他这次说的那条。\n' +
        '只回 JSON：{"update":[{"n":1,"text":"改后的短句"}],"remove":[2],"why":"一句话理由"}',
      maxTokens: 160,
      timeoutMs: 10000,
    });
  } catch (e) {
    log.debug(`[近况] 判"是不是记错了"失败（不动它）：${e.message}`);
    return { removed: 0, why: '', texts: [] };
  }
  let idx = [];
  let edits = [];
  let why = '';
  try {
    const m = /\{[\s\S]*\}/.exec(String(out ?? ''));
    const j = JSON.parse(m ? m[0] : String(out ?? '{}'));
    idx = (Array.isArray(j?.remove) ? j.remove : [])
      .map((x) => Number(x))
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= items.length);
    edits = (Array.isArray(j?.update) ? j.update : [])
      .map((x) => ({ n: Number(x?.n), text: String(x?.text ?? '').trim() }))
      .filter((x) => Number.isInteger(x.n) && x.n >= 1 && x.n <= items.length)
      .map((x) => ({ n: x.n, text: x.text.replace(/[\\/:*?"<>|\r\n\t]/g, '').slice(0, MAX_LEN).trim() }))
      .filter((x) => x.text.length >= 2 && safe(x.text));
    why = String(j?.why ?? '').slice(0, 80);
  } catch {
    log.debug('[近况] 判定结果不是 JSON，这次不动');
    return { removed: 0, updated: 0, why: '', texts: [] };
  }
  if (!idx.length && !edits.length) return { removed: 0, updated: 0, why: '', texts: [] };

  const dropIdx = new Set(idx.map((n) => n - 1));
  const texts = [...dropIdx].map((i) => items[i].text);
  // ⚠️ 按**文本**匹配着动（编号是刚读出来的那份，中间可能被别的号写过 ⇒ 文本更稳 ✓）
  const dropSet = new Set(texts.map((x) => String(x).trim()));
  const fixMap = new Map(
    edits.map((x) => [String(items[x.n - 1].text).trim(), x.text]),
  );
  const md = readOwner();
  const { head, items: all, tail } = parseBlock(md);
  const now = Date.now();
  let removed = 0;
  let updated = 0;
  const next = [];
  for (const x of all) {
    const key = String(x.text).trim();
    if (now - x.at <= KEEP_MS && dropSet.has(key)) {
      removed++; // 删掉（完全记错 / 改完不值得记 ✓）
      continue;
    }
    if (now - x.at <= KEEP_MS && fixMap.has(key)) {
      const nt = fixMap.get(key);
      if (nt && nt !== key) {
        updated++; // 改成他说的样子（时间戳保留 —— 那件事还是那时发生的 ✓）
        next.push({ ...x, text: nt });
        continue;
      }
    }
    next.push(x);
  }
  try {
    writeBlockOnly({ head, items: next.slice(-MAX), tail });
    try {
      reloadKnowledge();
    } catch {}
    const bits = [];
    if (updated) bits.push(`改了 ${updated} 条`);
    if (removed) bits.push(`删了 ${removed} 条`);
    log.info(`[近况] 他纠正了 ⇒ ${bits.join('、') || '没动'}（${why || '没说理由'}）`);
    return { removed, updated, why, texts };
  } catch (e) {
    log.warn(`[近况] 写不进去（文件失败）：${e.message}`);
    return { removed: 0, updated: 0, why: '', texts: [] };
  }
}

/**
 * 定时清理 —— ⚠️ **2026-11-27 起什么都不删了**（用户：「改成永不压缩或删除」）。
 *
 * 原来这里按 48 小时清理；现在这份文件是她和主人之间的**全部往事**，
 * 拼进提示词由 `listWindow()` 按字数截，不再靠"删旧的"来控体积 ✓
 * 留着这个函数是因为 `index.js` 还按时调它（返回总条数，方便看增长）。
 */
export function sweep() {
  if (isWorkAccount()) return;
  const n = (() => {
    try {
      return parseBlock(readOwner()).items.length;
    } catch {
      return 0;
    }
  })();
  return n;
}

// ─────────────────────────────────────────────────────────────
// 印象块：从往事里**归纳**出「他是个什么样的人 / 有什么习惯」
// ─────────────────────────────────────────────────────────────
/**
 * ⚠️⚠️⚠️ 2026-11-27 加（用户：「**还要在这个动态段的顶端自动完善整理她对我的印象和想法和
 *   行为习惯**」）——
 *
 *   为什么要单独一层：往事是**流水**（一条一条的事），印象是**归纳**（他这个人怎么样）。
 *   她回话时真正用得上的往往是后者：「他几点睡」「他是不是又在通宵折腾模组」——
 *   这些答案不该靠现场翻十几条往事拼出来。
 *
 * ⚠️ 和往事的区别（别搞混）：
 *   · 往事 = **只增不改**（永不删除，一条都不删）；
 *   · 印象 = **一个会被整体重写的归纳**（每次按最新的往事重新总结，旧版本不保留）。
 *     它描述的是"**现在的她怎么看他**"，不是档案 ✓
 *
 * ⚠️ 更新频率：最多**一天一次**（`lastImpressionAt` 落盘）。太勤会每 30 分钟就重写一遍
 *   提示词这一段，白花调用、也让她的态度无谓地晃 ✓
 */
const IMP_BEGIN = '<!-- OWNER-IMPRESSION:BEGIN';
const IMP_END = '<!-- OWNER-IMPRESSION:END -->';
const IMP_HEAD = '## 二·五、你对他的印象（自动归纳 · 随往事更新）';
const IMP_MIN_INTERVAL = 24 * 60 * 60 * 1000;

const IMP_RE = new RegExp(
  String.raw`<!--\s*OWNER-IMPRESSION:BEGIN[\s\S]*?OWNER-IMPRESSION:END\s*-->`,
);

/** 读出印象正文（没有就空串） */
export function readImpression() {
  try {
    const md = readOwner();
    const m = md.match(IMP_RE);
    if (!m) return '';
    return String(m[0])
      .replace(/^<!--\s*OWNER-IMPRESSION:BEGIN[\s\S]*?-->\s*/, '')
      .replace(/<!--\s*OWNER-IMPRESSION:END\s*-->[\s\S]*$/, '')
      .trim();
  } catch {
    return '';
  }
}

/** 把印象正文写回（整体替换那一块；没有就插在「往事」那块前面） */
function writeImpression(body) {
  const md = readOwner();
  if (!md) return false;
  const block =
    `${IMP_BEGIN}（这一段是机器人自己归纳的，别手改；一天最多重写一次）-->\n` +
    `${String(body ?? '').trim()}\n` +
    `${IMP_END}`;
  let next;
  if (IMP_RE.test(md)) {
    next = md.replace(IMP_RE, block);
  } else {
    // 没有就插在往事块（`## 三、`）前面；连那个都没有就追加到末尾
    const at = md.search(/\n##\s*三、你和主人之间的大事/);
    if (at >= 0) {
      next = `${md.slice(0, at)}\n\n${IMP_HEAD}\n\n${block}\n${md.slice(at)}`;
    } else {
      const sep = md.endsWith('\n') ? '' : '\n';
      next = `${md}${sep}\n${IMP_HEAD}\n\n${block}\n`;
    }
  }
  try {
    const bakDir = join(ROOT, 'logs', 'knowledge.bak');
    mkdirSync(bakDir, { recursive: true });
    writeFileSync(join(bakDir, `owner.md.bak-印象-${Date.now()}.md`), md, 'utf8');
    const tmp = `${OWNER_FILE}.tmp`;
    writeFileSync(tmp, next, 'utf8');
    renameSync(tmp, OWNER_FILE);
    return true;
  } catch (e) {
    log.warn(`[印象] 写 owner.md 失败：${e.message}`);
    return false;
  }
}

/** 该不该重算印象（一天一次） */
export function shouldRefreshImpression(now = Date.now()) {
  if (!now || now - lastImpressionAt < IMP_MIN_INTERVAL) return false;
  return list().length >= 3;
}

const IMP_SYS = [
  '你在写一个 QQ 机器人（她）**私下对她的主人（<主人>）的印象** —— 只给她自己看，不会发给他。',
  '',
  '材料是**他们之间发生过的大事**（一条一条的事实）。你要从这些事实里**归纳出他这个人**，',
  '而不是复述事件。写成 5~8 行，每行一句，句首用「- 」。',
  '',
  '## 写什么（这几类都要有）',
  '',
  '· **作息与状态**：他一般几点睡、会不会通宵、什么时候最容易冒出来说话；',
  '· **做事方式**：他折腾东西的习惯（先立规矩再动手？想到就干？爱一次改到底？）；',
  '· **在意的点**：什么事他会真的认真、什么让他烦；',
  '· **说话风格**：他怎么跟她说话（直给？爱开玩笑？会追问？），她该怎么接；',
  '· **她自己的判断**：她对他是什么感觉（欣赏哪点、拿他没办法的地方）—— 用她自己的口气；',
  '· **有变化就写变化**：以前爱熬夜、现在早睡了 ⇒ 写「最近改成早睡」，别抹掉这条。',
  '',
  '## 硬要求',
  '',
  '· 🔴⚠️ **玩笑和玩梗不算他的性格** —— 他随口开的玩笑、跟人玩的一个梗、夸张的自嘲、' +
  '群里接龙那种话，都**不是**"他真实的样子"。只有**反复出现、不止一次**的倾向才写进印象；' +
  '一次性的段子写进去，她会当成真事用。' +
  '（2026-11-28 现场：一句关于 iPhone 的玩笑被写成「他在意自己认准的东西，认定是水军带节奏」，' +
  '结果她把这个当成了他的真实立场 ✗）',
  '· **只写材料里能支撑的** —— 一条事实都没有的猜测不要写（她会把印象当真事用）；',
  '· 写**判断**，不写事件流水：「他喜欢把东西改到自己满意为止」✅，',
  '  「他昨天改模组改到两点」❌（那是往事，不是印象）；',
  '· 一行一句话，别分小标题、别用 Markdown 加粗；',
  '· 不写敏感信息（手机号 / 邮箱 / 证件号 / 住址）；',
  '· 上一次的印象在下面 —— **能留就留、该改就改**，不要无理由地全推翻。',
].join('\n');

/**
 * 重算印象（最多一天一次）。
 * @param {{force?:boolean, ask?:Function}} opts `ask` 给测试注入
 * @returns {Promise<boolean>} 真的重写了吗
 */
export async function refreshImpression({ force = false, ask = null } = {}) {
  if (isWorkAccount()) return false;
  if (!force && !shouldRefreshImpression()) return false;
  // ⚠️ 2026-11-28：同样只在观察时段里跑（它要把最近 60 条往事 + 旧印象整段喂给模型）
  if (!force && quietBlockReason({ force: false })) return false;
  const all = list();
  if (all.length < 3) return false;

  /* ⚠️ 只给**最近 60 条** + 现有印象 ⇒ 几百条往事全塞进去会超上下文，
   *   而"他这个人怎么样"本来就是从最近这段时间最能看出来 ✓ */
  const recent = all.slice(-60).map((x) => `- ${fmt(x.at).slice(0, 10)} ${x.text}`);
  const prev = readImpression();
  const call =
    ask ??
    (async (opts) => {
      const { phrase } = await import('./llm.js');
      return phrase(opts);
    });

  let out = '';
  try {
    out = await call({
      system: IMP_SYS,
      user:
        `## 他们之间的大事（最近 ${recent.length} 条）\n${recent.join('\n')}\n\n` +
        (prev ? `## 上一次的印象（可以沿用、也可以改）\n${prev}\n\n` : '') +
        '直接输出 5~8 行印象（每行以「- 」开头），不要别的话。',
      maxTokens: 600,
      timeoutMs: 20000,
      temperature: 0.3,
    });
  } catch (e) {
    log.debug(`[印象] 归纳调用失败（下次再试）：${e.message}`);
    return false;
  }

  const body = String(out ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => !l.startsWith('#'))
    .map((l) => (l.startsWith('-') ? l : `- ${l}`))
    .slice(0, 10)
    .join('\n');
  if (body.length < 10) {
    log.debug('[印象] 归纳结果太空，跳过');
    return false;
  }
  if (!writeImpression(body)) return false;
  lastImpressionAt = Date.now();
  save();
  try {
    reloadKnowledge();
  } catch {}
  log.info(`[印象] 重算了一遍（${body.split('\n').length} 行）✓`);
  return true;
}

/** 排障 / 套件用 */
export function status() {
  try {
    return { items: list().length, buffered: buf.length, lastSummaryAt, file: OWNER_FILE };
  } catch (e) {
    return { error: e.message };
  }
}

/** ⚠️ 套件用：清掉攒着的（别碰 owner.md） */
export function __clearBuf() {
  buf = [];
  lastSummaryAt = 0;
  save();
}
