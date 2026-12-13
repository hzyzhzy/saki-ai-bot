/**
 * 学习档案：机器人在群里被群主教到的知识存这里。
 *
 * 设计要点：
 *   - 内容插在 `<!-- LEARNED:BEGIN -->` 和 `<!-- LEARNED:END -->` 之间
 *   - 每个条目是一个 `## 主题`，教同一主题会**覆盖**旧的（群主选的行为）
 *   - 但它**不会删除** `hzymtr-server.md` 里的原文，
 *     而是在提示词里声明「learned.md 优先级更高」来实现覆盖
 *   - 每次改动都在「修改记录」里留一行 + 保存被覆盖的旧内容，教错了能回滚
 */
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, KNOWLEDGE_DIR, knowledgePrivateDir } from './config.js';
import { log } from './log.js';
import { backupKnowledge } from './backup.js';
import { phrase } from './llm.js';
// ⚠️ 2026-10-06：教学也要能撤回（用户：「把撤回扩展到教学」）——
//    写成功之后记一份「写之前长什么样」，`/撤回` 或「@她 忘记刚才那个」就能退回来。
//    ⚠️ 是**单向**依赖（observe 不 import learned），不会成环。
import { pushTeachUndo } from './observe.js';

/**
 * ⚠️ 2026-10-07：学习档案是**按号分**的（用户拍板「学习档案分 QQ 控制」）——
 *    `learned.md` 是"她在这个号上被人教过什么"，两个号混在一起会串味。
 *    主号 / 单号时 `knowledgePrivateDir()` 返回的就是 `knowledge/` 本身 ⇒ 路径不变。
 * ⚠️ 但 `server-*.md`（服务器知识）仍是**共用**的 —— 那台服务器只有一个，
 *    见下面 `upsertIntoFile()` 里的分派。
 */
const KDIR = knowledgePrivateDir();
const FILE = join(KDIR, 'learned.md');
const BEGIN = '<!-- LEARNED:BEGIN -->';
const END = '<!-- LEARNED:END -->';
/** 单条知识最大长度，防止有人灌长文 */
const MAX_FACT = 2000;

function read() {
  try {
    return readFileSync(FILE, 'utf8');
  } catch (e) {
    // ⚠️ 2026-10-07 多 QQ 号：**"文件还不存在"是正常情况**，不该报错。
    //    学习档案按号分家之后（`knowledge/accounts/<QQ>/learned.md`），
    //    新加的号第一次跑时那个目录/文件当然还没有 —— 那表示"这个号还没被教过东西"。
    //    ⚠️ 以前只有一份共用的 `learned.md`、它一定存在，所以这里写的是 `log.error`；
    //      分家之后照旧写 ERR 的话，新号的日志会被这条刷屏（真实发生过）。
    if (e.code !== 'ENOENT') log.error(`读取 learned.md 失败: ${e.message}`);
    return '';
  }
}

function write(content) {
  // ⚠️ 改之前先备份 —— 这台机器上没有 git，教错了 / 模型抽错了没法回滚
  //    （真实踩过：把分享卡片里的玩笑话抽成了知识）。
  backupKnowledge(FILE);
  // 先写临时文件再改名，避免写一半断电留下坏文件
  const tmp = FILE + '.tmp';
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, FILE);
}

/**
 * 找出两个标记行的位置。
 * ⚠️ **按整行认，不能用 `indexOf`**（2026-11-27 真踩）：文件头那段说明里只要提一次
 *    `<!-- LEARNED:BEGIN -->` 原文，`indexOf(BEGIN)` 就会命中说明里的那一处 ⇒
 *    取出来的"正文"是半行字 ⇒ 解析出 0 条、而文件看上去完全正常（validateFile 会报
 *    "只有文字但没有 ## 主题"）。按行比值就没事：说明里那处不是一整行。
 */
function markerSpans(text) {
  const s = String(text ?? '');
  const lines = s.split('\n');
  let beginStart = -1;
  let beginEnd = -1;
  let endStart = -1;
  let off = 0;
  for (const line of lines) {
    const val = line.replace(/\r$/, '');
    if (beginStart === -1 && val.trim() === BEGIN) {
      beginStart = off;
      beginEnd = off + line.length;
    } else if (beginStart !== -1 && endStart === -1 && val.trim() === END) {
      endStart = off;
    }
    off += line.length + 1;
  }
  return { beginStart, beginEnd, endStart };
}

/** 取出两个标记之间的正文 */
function extractBlock(text) {
  const { beginEnd, endStart } = markerSpans(text);
  if (beginEnd < 0 || endStart < 0 || endStart < beginEnd) return '';
  return String(text).slice(beginEnd, endStart);
}

/** 把正文按 `## 主题` 切成条目 */
function parseEntries(block) {
  const entries = [];
  const re = /^##\s+(.+?)\s*$/gm;
  const marks = [];
  let m;
  while ((m = re.exec(block)) !== null) {
    marks.push({ title: m[1].trim(), start: m.index, bodyStart: m.index + m[0].length });
  }
  for (let k = 0; k < marks.length; k++) {
    const end = k + 1 < marks.length ? marks[k + 1].start : block.length;
    entries.push({
      title: marks[k].title,
      body: block.slice(marks[k].bodyStart, end).trim(),
    });
  }
  return entries;
}

function renderEntries(entries) {
  if (!entries.length) return '';
  return (
    '\n' +
    entries
      .map((e) => `## ${e.title}\n\n${e.body}`)
      .join('\n\n') +
    '\n\n'
  );
}

/** 读出现有全部条目 */
export function listEntries() {
  const text = read();
  return parseEntries(extractBlock(text));
}

/* ⚠️⚠️⚠️ 2026-11-28 加：**准则类**（用户：「说明白点就是行为准则其实可以做一套，
 *   可以模仿 dsh 现有的 AGENTS.md 逻辑，然后在聊天时自动对准则文件增删改」→
 *   定案「做 1」：只加准则区+预算+注入，不动现有知识区；入口就复用 `记笔记`）。
 *
 *   为什么走"主题前缀"而不是加个新参数：4B 少学一样东西就少错一次，
 *   而「准则：」三个字它照写就行（跟「同一个主题覆盖」是同一套心智）✓
 *
 *   · 准则 = **每轮都读**（放进静态区，跟人设一起）⇒ 一定生效；
 *   · 知识 = 照旧按"沾边"挑几条（`learnedText()`）⇒ 不占额度。
 *   ⚠️ 放在静态区 ⇒ 改一次准则会掉一次缓存，改完就稳定（准则本来就不该老变）✓
 */
export const RULE_PREFIX = '准则：';
/** 准则区硬预算（字）。超了她必须合并同类项才能再写 —— 返回提示，不硬删 ✓ */
export const RULES_BUDGET = 1200;

/** 现有全部**准则**条目（title 去掉前缀，body 保留） */
export function ruleEntries() {
  return listEntries()
    .filter((e) => String(e.title ?? '').startsWith(RULE_PREFIX))
    .map((e) => ({ key: String(e.title).slice(RULE_PREFIX.length).trim(), body: String(e.body ?? '') }));
}

/** 准则区字数（只算正文，标题那点固定开销忽略） */
export function rulesChars() {
  return ruleEntries().reduce((n, e) => n + e.key.length + e.body.length + 4, 0);
}

/**
 * 拼成给模型看的一段（**每轮都注入**）。
 * ⚠️ 不带 `## 准则：` 那么长的标记 —— 每条就一行 `- 主题：判据`，省 token ✓
 */
export function rulesText() {
  const list = ruleEntries();
  if (!list.length) return '';
  /* ⚠️ 条目正文是 `是什么 / 什么时候用 / 别弄错 / 记于…` 那套三段式 ——
   *   准则要**短**，只留「是什么」那句实质内容，其余按结构切掉 ✓ */
  const squeeze = (body) =>
    String(body ?? '')
      .replace(/^是什么[：:]/, '')
      .replace(/(?:什么时候用|别弄错)[：:][\s\S]*$/, '')
      .replace(/>?\s*记于[^\n]*/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  return (
    '\n# 你自己定下的规矩（**这些是你自己写的，每条都要照做**）\n' +  // ⚠️ 别写成"用户要求"
    '（下面是你在聊天里一条条学到的行为准则。做不到就是明知故犯，比不知道更糟。）\n' +
    list.map((e) => `- **${e.key}**：${squeeze(e.body)}`).join('\n') +
    '\n'
  );
}

/**
 * 这条知识跟当前这句话沾不沾边。
 *
 * 判据：**标题的连续片段出现在消息里**。
 * 标题就是主题名（「OP获取链接」「大坝豆圣别名」「上浮的含义」），本身就带着查它的那个词。
 *
 * ⚠️⚠️ 2026-09-17：**第一版按标点拆标题，中文标题拆不开，等于没用**。
 *    探针抓到的：「大坝豆圣是谁」对不上标题「大坝豆圣别名」
 *    —— 因为它不含"大坝豆圣别名"这一整串，而我的拆分只得到这一整串。
 *    所以改成**滑窗**：把标题切成所有 3~6 字的连续片段，任一命中就算沾边。
 *
 * ⚠️ 从 **2 字**起滑窗（第一版从 3 字起，探针立刻抓到：「上浮是什么意思」对不上标题
 *    「上浮的含义」—— 因为"上浮"只有 2 字，3 字起的滑窗全落空了）。
 *    代价是「机器人应答风格」这类标题里的"机器"会经常误命中，但那**只多带一条**
 *    （约 200 字）；而漏掉一条她会**直接答错**。两边代价不对称，所以取宽的。
 *    **宁可多带一条，也不能漏。**
 */
function entryMatches(entry, text) {
  const hay = String(text).toLowerCase();
  const title = String(entry.title ?? '').trim();
  if (title.length < 2) return false;
  // 标题本身很短（2~3 字）时直接整串比，别滑窗
  if (title.length <= 3) return hay.includes(title.toLowerCase());

  for (let len = Math.min(6, title.length); len >= 2; len--) {
    for (let i = 0; i + len <= title.length; i++) {
      if (hay.includes(title.slice(i, i + len).toLowerCase())) return true;
    }
  }
  return false;
}

/** 把一条知识渲染成给模型看的样子 */
const fmtEntry = (e) => `## ${e.title}\n\n${e.body}`;

/**
 * 给模型看的正文（只有条目部分，不含注释和维护说明）。
 *
 * ⚠️⚠️ 2026-09-17：**加了"按需挑"**（原来是无条件全带上，那份 12.4K）。
 *
 *    用户的担心是「上下文太长偶尔会漏掉某一条规则」—— 一份 12.4K 的补充知识
 *    一直挂在提示词里，既稀释了真正该看的规则，也容易让话题被带偏。
 *    而且它是**最高优先级、会覆盖别人**的，一直挂着反而会压住更该说的话。
 *
 *    · **给了 `text`** → 只带**沾边**的那几条（一条都不沾边就返回空串）；
 *    · **没给 `text`** → 照旧全带上（兼容老调用点和界面预览）。
 *
 * @param {string} [text] 对方说的话（用来挑相关条目）
 */
export function learnedText(text = '') {
  const entries = parseEntries(extractBlock(read()));
  if (!entries.length) return '';

  const t = String(text ?? '').trim();
  // 没给文本 = 老行为（全带）。⚠️ 界面上的"预览/统计"就是靠这条路径。
  if (!t) return entries.map(fmtEntry).join('\n\n');

  const hit = entries.filter((e) => entryMatches(e, t));
  // ⚠️ 一条都没命中就返回空串 —— 返回全部的话，这次改造等于白做。
  if (!hit.length) return '';
  return hit.map(fmtEntry).join('\n\n');
}

/**
 * 教学该进哪一份知识库 —— **让模型分**。
 *
 * ⚠️ 2026-09-30 要求：「**以后学习到的知识也直接通过模型自动分到不同资料库**」。
 *
 * ⚠️ 为什么用模型而不是关键词表：教学进来的是**自然语言**
 *    （「东心乡盖楼要谁批」「开了 voxy 会怎么样」），关键词分不准；
 *    而且每加一条新教学就要维护一次规则表，久了没人维护。
 *
 * ⚠️⚠️ **失败一律回落 `other`**（= 写进 `learned.md`）——
 *    宁可位置不理想，也**绝不能因为分类失败把这条知识丢掉**。
 */
const TARGETS = {
  'server-basic': 'server-basic.md',
  'server-rules': 'server-rules.md',
  'server-world': 'server-world.md',
  'server-people': 'server-people.md',
  other: 'learned.md',
};
const CLASSIFY_SYS = `你在给一个 Minecraft 服务器 QQ 机器人的知识库分类。
把这条知识分到唯一一类，只输出 JSON：{"cat":"..."}

- "server-basic"：服务器本身的事（怎么进服、整合包、启动器、模组、版本、配置要求、报错与排障、群内指令、链接、机器人自己能做什么）
- "server-rules"：规则与权限（玩法规则、建设申请与审批、OP、白名单、存档、踢人封禁）
- "server-world"：世界设定（铁路/地铁/高铁线路、车站、行政区划、地名与别名、集团与公司、建设归属、工程改造）
- "server-people"：人的信息（谁是管理员、谁是谁、身份、别名、QQ 名与游戏 ID 的对应）
- "other"：不属于上面任何一类（机器人自己的行为规则、功能设计、临时通知、说不清的）`;

async function classify(topic, fact) {
  try {
    const raw = await phrase({
      system: CLASSIFY_SYS,
      user: `主题：${topic}\n内容：${fact}`,
      maxTokens: 80,
    });
    const m = /server-basic|server-rules|server-world|server-people|other/.exec(String(raw));
    return m ? m[0] : 'other';
  } catch (e) {
    log.warn(`教学分类失败（回落 learned.md）：${e.message}`);
    return 'other';
  }
}

/**
 * 往**任意一份知识库**里写一条（文件里已有同名 `## 主题` 就覆盖它）。
 *
 * ⚠️ 那几份是**散文式知识库**（不像 `learned.md` 有 BEGIN/END 条目结构），
 *    所以这里按 `## ` 切条、按标题替换；找不到同名标题就追加到文件末尾。
 * ⚠️ 覆盖时只替换"这一条到下一个 `## ` 之前"，其余内容一个字不动。
 */
function upsertIntoFile(fileName, title, body) {
  // ⚠️ 2026-10-07：`server-*.md` 是**共用**的（同一台服务器），
  //    只有 `learned.md` 落到"这个号私有"的目录里。别把两者搅在一起。
  const file = join(fileName === 'learned.md' ? KDIR : KNOWLEDGE_DIR, fileName);
  // ⚠️ 2026-10-06：`existed` 要记 —— 撤回时"还原成一份本来不存在的文件"
  //    和"删除这个文件"是两件事（见 `observe.pushTeachUndo` 的 `before: null`）。
  const existed = existsSync(file);
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    text = `# ${fileName}\n`;
  }
  const block = `## ${title}\n\n${body}`;
  const esc = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^##\\s*${esc}\\s*$`, 'm');
  const m = re.exec(text);
  if (!m) {
    backupKnowledge(file);
    const next = text.replace(/\s*$/, '') + '\n\n' + block + '\n';
    writeFileSync(file, next, 'utf8');
    // ⚠️ 返回值里带上 before/after 全文 —— 调用方 `learn()` 靠它记撤回快照。
    return { replaced: false, before: existed ? text : null, after: next };
  }
  const start = m.index;
  const rest = text.slice(start + m[0].length);
  const nextRel = rest.search(/^##\s/m);
  const end = nextRel === -1 ? text.length : start + m[0].length + nextRel;
  backupKnowledge(file);
  const next = text.slice(0, start) + block + '\n\n' + text.slice(end).replace(/^\s+/, '');
  writeFileSync(file, next, 'utf8');
  return { replaced: true, before: existed ? text : null, after: next };
}

/**
 * 她的笔记是三段：是什么 / 什么时候用 / 别弄错。
 *
 * ⚠️ 为什么不再存「他的原话 + 由谁于何时录入」：一份档案里十几条都是那个样子，
 *    读起来像审计日志，模型也只能照条文答（原话还是零散的，比如「明天上号每人发1949绿宝石币」，
 *    过两天"明天"是哪天都没人知道了）。改成三段式才是**她自己的笔记**。
 * ⚠️ 来源（谁教的、哪个群、什么时候）**不进正文** —— 那是审计信息，已经写在
 *    `logs/learned-changelog.md` 里；正文里留着只会每轮占提示词。
 */
const NOTE_PARTS = [
  ['what', '是什么'],
  ['when', '什么时候用'],
  ['warn', '别弄错'],
];

/** 把一则笔记渲染成 markdown 正文（空的那几段直接不写） */
export function renderNote(note = {}) {
  const parts = NOTE_PARTS.map(([k, label]) => {
    const v = String(note[k] ?? '').trim();
    return v ? `${label}：${v}` : '';
  }).filter(Boolean);

  /* ⚠️⚠️ 2026-11-27 加「记下来的日期 + 时效性」（用户：「记得笔记最好加上记下来的日期和
   *   时效性说明，压缩时能够更有方向地压缩」）——
   *
   *   为什么必须有：`memory-compact.js` 每周压一次，代价是"删错 = 记忆丢了"。
   *   而它的判据只能来自这则笔记自己写的东西 —— 没有日期和时效，它只能凭内容猜：
   *   「观影会是 10 月 11 日」是哪一年的？现在还算不算数？⇒ 要么不敢删（越压越多），
   *   要么删错（把还在用的东西丢了）✗
   *   有了 `> 记于 2026-10-05 ｜ 时效：一次性`，它就能按时间直接判 ✓
   *
   *   格式固定成一行引用块，放在正文**最后**（放前面会把「是什么」挤下去）：
   *     > 记于 2026-11-27 ｜ 时效：长期
   * ⚠️ 只用 `>` 引用块、**不用括号** —— 括号那套 `sendText` 会当旁白剥掉（踩过） */
  const meta = [];
  const date = String(note.date ?? '').trim();
  const shelf = String(note.shelf ?? '').trim();
  if (date) meta.push(`记于 ${date}`);
  if (shelf) meta.push(`时效：${shelf}`);
  if (meta.length) parts.push(`> ${meta.join(' ｜ ')}`);

  return parts.join('\n');
}

const NOTE_SYS = `你在整理一个 QQ 机器人的学习笔记：把群友刚教她的一条东西，
写成她自己以后能看懂、能用上的一则笔记。

只输出 JSON，不要别的话：
{"topic":"短标题","what":"是什么","when":"什么时候用得上","warn":"容易搞错的地方","shelf":"时效","merge":"同一条已有笔记的标题"}

判据：
· topic 一眼能认出是什么事，20 字以内；别把原话整句搬过来。
· what 一句话说清这件事（第三人称陈述，120 字以内）。
· when 什么场合该想起它（80 字以内）；想不出就留空串。
· warn 容易搞错的地方 / 以前踩过的坑（80 字以内）；没有就留空串。
· shelf 这条**还能用多久**，只能填这四个词之一：
  · 长期 = 一直有效（服务器规则、人的名字和身份、他的偏好和习惯、模组说明）
  · 短期 = 这阵子有效（本周的安排、最近的状态、临时的计划）
  · 一次性 = 只对某一个时间点有意义（明天要去考试、今晚几点上线、这周日的活动）
  · 待定 = 看不出来
  ⚠️ 拿不准就填「待定」，别为了好看硬填「长期」。
· merge 若这条跟【已有笔记】里某一条其实是同一件事（换个说法，或是对它的更正），
  就填那条的标题，一字不差；不是同一件事就留空串。
⚠️ 他的话里没有的细节一个字都别加；拿不准就照原话写。`;

/** 从模型输出里抠出那五个字段（抠不到就回落成"照原话记"） */
function parseNoteJson(raw, fallback) {
  const s = String(raw ?? '');
  const i = s.indexOf('{');
  const j = s.lastIndexOf('}');
  if (i === -1 || j <= i) return fallback;
  try {
    const o = JSON.parse(s.slice(i, j + 1));
    return {
      topic: String(o.topic ?? '').trim().slice(0, 40) || fallback.topic,
      what: String(o.what ?? '').trim().slice(0, 400) || fallback.what,
      when: String(o.when ?? '').trim().slice(0, 200),
      warn: String(o.warn ?? '').trim().slice(0, 200),
      /* ⚠️ 只认这四个词（`NOTE_SYS` 里那套）；模型瞎写一个别的词就退回「待定」——
       *   压缩那边按这四档判断，多一个野生档位等于没填 */
      shelf: ['长期', '短期', '一次性', '待定'].includes(String(o.shelf ?? '').trim())
        ? String(o.shelf).trim()
        : fallback.shelf,
      merge: String(o.merge ?? '').trim().slice(0, 40),
    };
  } catch {
    return fallback;
  }
}

/** 现有笔记的标题 + 一句话摘要（给改写判断"是不是同一件事"用；界面也用它列目录） */
export function topicList() {
  return listEntries().map((e) => ({
    title: e.title,
    gist: String(e.body ?? '')
      .split('\n')
      .map((x) => x.replace(/^(是什么|什么时候用|别弄错)[：:]\s*/, '').trim())
      .find(Boolean) ?? '',
  }));
}

async function rewriteNote(topic, fact, existing = []) {
  const known = existing.length
    ? existing.map((x) => `- ${x.title}${x.gist ? `：${x.gist.slice(0, 60)}` : ''}`).join('\n')
    : '（还没有）';
  const raw = await phrase({
    system: NOTE_SYS,
    user: `他教的：\n主题：${topic}\n内容：${fact}\n\n【已有笔记】\n${known}`,
    maxTokens: 320,
  });
  return parseNoteJson(raw, {
    topic,
    what: fact,
    when: '',
    warn: '',
    merge: '',
    date: now().slice(0, 10),
    shelf: '待定',
  });
}

/**
 * 生成一则笔记。**任何一步失败都照原话记下来** —— 宁可记得机械，也不能把知识丢了。
 * @param {(topic:string, fact:string, existing:Array)=>Promise<object>} [rewrite] 测试可以注入
 */
async function makeNote(topic, fact, meta = {}) {
  const fallback = {
    topic,
    what: fact,
    when: '',
    warn: '',
    merge: '',
    /* 改写失败也要有日期和时效 —— 宁可是「待定」，也不能没有 */
    date: now().slice(0, 10),
    shelf: '待定',
  };
  try {
    const fn = typeof meta.rewrite === 'function' ? meta.rewrite : rewriteNote;
    const n = await fn(topic, fact, topicList());
    if (!n || typeof n !== 'object') return fallback;
    return { ...fallback, ...n };
  } catch (e) {
    log.warn(`笔记改写失败（照原话记下来）：${e.message}`);
    return fallback;
  }
}

/** 教学来源那一行（只给专题库和变更日志用，不进她的笔记） */
const stamp = (fact, meta) =>
  `${fact}\n\n> 由 ${meta.byName ?? meta.by ?? '未知'} 于 ${now()} 通过 ${
    meta.where ?? '群聊'
  } 教学录入。`;

/**
 * 新增或覆盖一个主题。
 * @param {string} topic 主题名（同名的会被覆盖）
 * @param {string} fact 内容
 * @param {{by?:string, byName?:string, where?:string, rewrite?:Function}} meta 来源信息
 * @returns {{ok:boolean, replaced:boolean, merged?:boolean, error?:string, topic:string}}
 */
export async function learn(topic, fact, meta = {}) {
  const t = String(topic ?? '').trim();
  const f = String(fact ?? '').trim();

  if (!t) return { ok: false, error: '主题为空', topic: t };
  if (!f) return { ok: false, error: '内容为空', topic: t };
  if (t.length > 60) return { ok: false, error: '主题太长（限 60 字）', topic: t };
  if (f.length > MAX_FACT) return { ok: false, error: `内容太长（限 ${MAX_FACT} 字）`, topic: t };

  const text = read();
  const span = markerSpans(text);
  if (span.beginEnd < 0 || span.endStart < 0) {
    return { ok: false, error: 'learned.md 缺少标记行，已被破坏', topic: t };
  }

  /* ⚠️⚠️⚠️ 2026-11-27 加**总量上限**（用户：「learned.md 改成记忆架构…一星期压缩一次」，
   *   并同意加总上限）——
   *
   *   为什么必须有：这份笔记是**每轮全量注入**的（走 `knowledgeText({split:true})` 的
   *   `volatile` → `kTail`）。lite 那边现在余量约 21,000 token，而实测这条：
   *     · 2,506 字（17 条）≈ 1,630 token
   *     · 余量够撑到约 32,000 字
   *   ⇒ 不设上限的话，一直记下去迟早把 ctx 吃满（而且**每轮**都要付这份钱）✗
   *
   *   ⇒ 到 **8,000 字**就拒收（≈5,200 token，占余量的 25%，留足其它段的空间）。
   *   ⚠️ 拒绝时**不是静默丢**：把「先压缩」这个动作明确告诉她，她可以自己压完再记 ✓
   *   ⚠️ 覆盖同名主题时**不占新空间**（长度差不多），所以那条不拦——
   *      真到上限了也允许她改/压缩，否则会卡死 ✗ */
  const MAX_TOTAL = Math.max(2000, Number(meta?.maxTotal) || 8000);
  const isOverwrite = parseEntries(extractBlock(text)).some((e) => e.title === t);
  if (!isOverwrite) {
    const used = extractBlock(text).length;
    if (used + f.length > MAX_TOTAL) {
      return {
        ok: false,
        error: `笔记总量到上限了（现在 ${used} 字 / 上限 ${MAX_TOTAL}）—— 先压缩旧的再记`,
        topic: t,
      };
    }
  }

  /* ⚠️⚠️⚠️ 2026-11-28 加：**准则区单独一道预算**（1200 字）——
   *   准则每条都会被**每轮**读到，比知识贵得多；而且它就该短。
   *   ⚠️ 满了**不硬删**：返回一句"先合并同类项"，让她自己决定删哪条/合哪条 ✓
   *   ⚠️ 覆盖同名准则不拦（改短了/改准了都该允许，否则卡死）✗ */
  if (t.startsWith(RULE_PREFIX) && !isOverwrite) {
    const used = rulesChars();
    const add = t.length + f.length + 4;
    if (used + add > RULES_BUDGET) {
      return {
        ok: false,
        topic: t,
        error:
          `准则区满了（现在 ${used} 字 / 上限 ${RULES_BUDGET}）—— ` +
          '先把两条意思近的合成一条、或者删掉已经不成立的，再记这条',
      };
    }
  }

  const entries = parseEntries(extractBlock(text));

  // ⚠️⚠️ 2026-09-30：**先让模型判断这条该进哪一份**（用户要求
  //    「以后学习到的知识也直接通过模型自动分到不同资料库」）。
  //    分到专题库就直接写那边；说不清 / 分类失败 → 落 learned.md 当她的笔记。
  /* ⚠️ 2026-11-28：**准则不分类** —— 它是"她自己的行为守则"，
   *   必须留在 `learned.md`（分类器可能把它塞进 `server-xxx.md` ⇒ 就进不了准则区 ✗） */
  const cat = t.startsWith(RULE_PREFIX) ? 'other' : await classify(t, f);
  const target = TARGETS[cat] ?? TARGETS.other;

  if (target !== 'learned.md') {
    try {
      const r = upsertIntoFile(target, t, stamp(f, meta));
      insertChangeLog(
        `- ${now()} **${r.replaced ? '覆盖' : '新增'}**「${t}」 by ${meta.byName ?? meta.by ?? '?'} → ${target}`,
      );
      log.info(
        `教学「${t}」→ ${target}（${r.replaced ? '覆盖' : '新增'}，${f.length} 字，分类 ${cat}）`,
      );
      // ⚠️ 2026-10-06：**写成功之后**才记撤回快照（写失败就不该能撤）。
      //    ⚠️ `gid` 传教学发生的那次会话 —— 撤回是按群聊算的，
      //      不然 A 群一句"撤回"会把 B 群刚教的东西抹掉。
      try {
        pushTeachUndo({
          file: join(KNOWLEDGE_DIR, target),
          gid: String(meta.groupId ?? meta.gid ?? ''),
          before: r.before,
          after: r.after,
          title: t,
          added: !r.replaced,
        });
      } catch (e) {
        log.warn(`教学撤回快照没记上（不影响教学本身）：${e.message}`);
      }
      return { ok: true, replaced: r.replaced, topic: t, file: target, cat };
    } catch (e) {
      // ⚠️ 写专题库失败**不能把知识丢了** —— 往下走，写进 learned.md
      log.error(`写入 ${target} 失败: ${e.message}（回落 learned.md）`);
    }
  }

  // ── 落 learned.md：写成一则笔记，同一件事合并进已有那条 ──────────────
  const note = await makeNote(t, f, meta);
  /* ⚠️ 2026-11-29：**准则不参与"合并进已有主题"**（实测踩过：写「准则：接梗不是考试」
   *   被 `note.merge` 并进了另一条「别总强调自己知道的事」⇒ 准则区里一条都没多出来 ✗） */
  const mergedInto =
    !t.startsWith(RULE_PREFIX) && note.merge && entries.some((e) => e.title === note.merge)
      ? note.merge
      : '';
  /* ⚠️⚠️ 2026-11-29：准则的**主题名必须原样用 `t`** —— `makeNote()` 会让模型改写主题名，
   *   实测它把「准则：接梗不是考试」改成了「接梗不是考试」⇒ 前缀一丢就进不了准则区 ✗ */
  const title = mergedInto || (t.startsWith(RULE_PREFIX) ? t : note.topic || t);
  const idx = entries.findIndex((e) => e.title === title);
  const replacedOld = idx !== -1;
  const oldBody = replacedOld ? entries[idx].body : '';

  const entry = { title, body: renderNote(note) };
  if (replacedOld) entries[idx] = entry;
  else entries.push(entry);

  // 重建文件
  let out = text.slice(0, span.beginEnd);
  out += renderEntries(entries);
  out += text.slice(span.endStart);

  insertChangeLog(
    `- ${now()} **${replacedOld ? '覆盖' : '新增'}**「${title}」 by ${
      meta.byName ?? meta.by ?? '?'
    } → learned.md${mergedInto ? `（合并进已有「${mergedInto}」）` : ''}${
      oldBody ? `\n  - 被覆盖的旧内容：${oldBody.split('\n')[0].slice(0, 120)}` : ''
    }`,
  );

  try {
    write(out);
    log.info(`learned.md ${replacedOld ? '覆盖' : '新增'}笔记「${title}」（${f.length} 字${mergedInto ? '，合并' : ''}）`);
    // ⚠️ 2026-10-06：这里也要记撤回快照 —— 分类失败 / 归到 other 的那条走的就是这条路。
    //    ⚠️ `before` 是**这次写之前的整份 learned.md**（`text` 就是函数开头读的那份）。
    try {
      pushTeachUndo({
        file: FILE,
        gid: String(meta.groupId ?? meta.gid ?? ''),
        before: text,
        after: out,
        title,
        added: !replacedOld,
      });
    } catch (e) {
      log.warn(`教学撤回快照没记上（不影响教学本身）：${e.message}`);
    }
    return {
      ok: true,
      replaced: replacedOld,
      merged: Boolean(mergedInto),
      topic: title,
      file: 'learned.md',
      cat,
    };
  } catch (e) {
    log.error(`写入 learned.md 失败: ${e.message}`);
    return { ok: false, error: e.message, topic: t };
  }
}

/**
 * 记一笔变更日志。
 *
 * ⚠️⚠️ 2026-09-30 改（用户说「学到的资料库太混乱，而且占字数也多」）：
 *    这段日志原来**写在 `learned.md` 里**（一个 `## 修改记录` 条目，最新在最上面）——
 *    而 `learned.md` 是**要进聊天提示词**的 ⇒ 一条流水账天天涨
 *    （实测已经 **6310 字，占整份的一半**），可它对回答**一点用都没有**
 *    （里面只有"谁在什么时候教了哪条"）。
 *    ⇒ 改成写 `logs/learned-changelog.md`（logs 不进知识库、也不进版本库）。
 *    ⚠️ 回滚能力不受影响：被覆盖的旧内容仍然存在 `knowledge/_backup/`。
 */
const LOG_FILE = 'logs/learned-changelog.md';
function insertChangeLog(line) {
  try {
    const f = join(ROOT, LOG_FILE);
    const old = existsSync(f)
      ? readFileSync(f, 'utf8')
      : '# learned.md 变更日志\n\n> 机器自动维护，**不进聊天提示词**。最新的在最上面。\n';
    const marker = '> 机器自动维护，**不进聊天提示词**。最新的在最上面。';
    const i = old.indexOf(marker);
    const out =
      i === -1
        ? old + '\n' + line + '\n'
        : old.slice(0, i + marker.length) + '\n\n' + line + old.slice(i + marker.length);
    mkdirSync(join(ROOT, 'logs'), { recursive: true });
    writeFileSync(f, out, 'utf8');
  } catch (e) {
    // ⚠️ 日志写失败**绝不能影响教学本身**
    log.warn(`写变更日志失败（不影响这次教学）：${e.message}`);
  }
}

function now() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(
    d.getMinutes(),
  )}`;
}

/**
 * 校验一份 `learned.md` 的**正文能不能被解析**（给管理界面直接编辑用）。
 *
 * ⚠️ 为什么必须校验（2026-09-14 要求「learned.md 也能修改」）：
 *
 *    这个文件**和别的知识库不一样** —— 它不是纯给模型读的散文，
 *    而是**代码在解析和维护**的：条目必须是 `## 主题`，
 *    而且必须有 `<!-- LEARNED:BEGIN -->` / `END` 两个标记。
 *
 *    界面上一旦把这些改坏（比如标记被删了、`##` 被改成 `#`），
 *    `learn()` / `forget()` / `listEntries()` 会**静默失效**：
 *    `learn()` 会直接返回「learned.md 缺少标记行，已被破坏」，
 *    而群主在群里说「记住：xxx」就没反应了 —— 很难查。
 *
 *    所以保存前先校验，不合格就**拒绝保存并说清原因**，
 *    总比让用户存进去、过几天发现"教了但没记住"要好。
 *
 * @param {string} text 整份文件内容
 * @returns {{ok:boolean, error?:string, entries?:number}}
 */
export function validateFile(text) {
  const t = String(text ?? '');
  const span = markerSpans(t);
  if (span.beginEnd < 0) {
    return { ok: false, error: `缺少 ${BEGIN} 这一行（这是代码用来定位条目的标记，不能删）` };
  }
  if (span.endStart < 0) return { ok: false, error: `缺少 ${END} 这一行` };
  if (span.endStart < span.beginEnd) return { ok: false, error: `${END} 跑到 ${BEGIN} 前面了` };

  const block = t.slice(span.beginEnd, span.endStart);
  const entries = parseEntries(block);

  // ⚠️ 「有内容但没有一条 `## 主题`」= 解析器眼里的**空档案** —— 内容全丢了，
  //    但文件看着还有字，最容易骗过肉眼。
  if (!entries.length && block.replace(/\s/g, '')) {
    return {
      ok: false,
      error: 'BEGIN/END 之间只有文字，但没有一条 `## 主题` —— 这样代码解析不出任何条目（等于内容丢了）。每条知识都要以 `## 主题` 开头',
    };
  }
  const noBody = entries.find((e) => !e.body);
  if (noBody) return { ok: false, error: `条目「${noBody.title}」下面是空的` };
  const badTitle = entries.find((e) => e.title.includes('#'));
  if (badTitle) return { ok: false, error: `主题名里有 #：「${badTitle.title}」` };

  return { ok: true, entries: entries.length };
}

/**
 * ⚠️ 2026-11-30 加：**清掉过期的搜索笔记**（用户：「从搜索工具返回内容放到 learn.md 的内容
 *   应该有定时删除了吧」—— 原来**没有**，搜索结果是临时的，会一直占着 8000 字预算 ✗）。
 *
 * 判据：主题以 `搜索·` 开头 + 正文里 `记于 YYYY-MM-DD` 超过 `days` 天（默认 7 天）。
 * ⚠️ 只动 `搜索·` 开头的，**真笔记一条都不碰** ✓
 * @returns {number} 删了几条
 */
export function pruneSearch({ days = 7 } = {}) {
  let n = 0;
  try {
    const limit = Date.now() - Math.max(1, Number(days) || 7) * 86400e3;
    const 过期的 = [];
    for (const e of listEntries()) {
      const title = String(e?.title ?? '');
      if (!title.startsWith('搜索·')) continue;
      const m = String(e?.body ?? '').match(/记于\s*(\d{4})-(\d{2})-(\d{2})/);
      if (!m) continue;
      const ts = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
      if (Number.isFinite(ts) && ts < limit) 过期的.push(title);
    }
    for (const title of 过期的) {
      try {
        if (forget(title)) n += 1;
      } catch {}
    }
    if (n) log.info(`learned.md 清掉 ${n} 条过期搜索笔记（超过 ${days} 天）`);
  } catch (e) {
    log.debug(`清过期搜索笔记失败（忽略）：${e.message}`);
  }
  return n;
}

/** 删掉某个主题（群主可以用「忘记：xxx」） */
export function forget(topic, meta = {}) {
  const t = String(topic ?? '').trim();
  const text = read();
  const entries = parseEntries(extractBlock(text));
  const idx = entries.findIndex((e) => e.title === t);
  if (idx === -1) return { ok: false, error: `没有找到主题「${t}」` };

  const removed = entries.splice(idx, 1)[0];
  const span = markerSpans(text);
  let out = text.slice(0, span.beginEnd);
  out += renderEntries(entries);
  out += text.slice(span.endStart);
  insertChangeLog(`- ${now()} **删除**「${t}」`);
  write(out);
  log.info(`learned.md 删除主题「${t}」`);
  // ⚠️ 2026-10-06（用户：「把撤回扩展到教学」）：**删除也算教学写入** ——
  //    删错了（同名主题挑错、或者只是想改一下）能原样退回来。
  try {
    pushTeachUndo({
      file: FILE,
      gid: String(meta.groupId ?? meta.gid ?? ''),
      before: text,
      after: out,
      title: t,
      added: false,
    });
  } catch (e) {
    log.warn(`删除撤回快照没记上（不影响删除本身）：${e.message}`);
  }
  return { ok: true, topic: t, removed: removed.body };
}

export function fileExists() {
  return existsSync(FILE);
}

/**
 * **原样**写一条进 `learned.md`：不分类、不让模型改写。
 *
 * ⚠️ 为什么要单开一个（`learn()` 不是也能写吗）：`learn()` 要先调两次模型
 *    （分类 + 整理成笔记），写一次就是两次往返；而**搜索结果**这种东西
 *    「内容就是查到的那些字」，本来就不要模型再加工一遍 ——
 *    多花的两次调用还会抢本地那个唯一的 KV 槽（主请求因此全量重算）✗
 *
 * ⚠️ 同名主题**覆盖**（不是追加）：搜索是"同一个问题，最新答案才有用"，
 *    老答案留着只会占注入的字数。日期写在正文里，所以还看得出是哪天查的 ✓
 *
 * @param {string} topic 主题（同名覆盖）
 * @param {string} fact 内容（原样落盘，不加工）
 * @param {{by?:string, byName?:string, where?:string, groupId?:string,
 *          date?:string, shelf?:string}} meta
 *   `date` / `shelf` 不传就补当天 + 「待定」（每条笔记都要能看出"什么时候记的、还能用多久"，
 *   压缩靠这个判断该不该删）
 */
export function appendRaw(topic, fact, meta = {}) {
  const t = String(topic ?? '').trim();
  const raw = String(fact ?? '').trim();
  if (!t) return { ok: false, error: '主题为空', topic: t };
  if (!raw) return { ok: false, error: '内容为空', topic: t };
  if (t.length > 60) return { ok: false, error: '主题太长（限 60 字）', topic: t };

  /* ⚠️ 元信息行（日期 + 时效）—— 已经带了就不重复加（调用方自己拼过就随它） */
  const date = String(meta.date ?? '').trim() || now().slice(0, 10);
  const shelf = String(meta.shelf ?? '').trim() || '待定';
  const f = /^\s*>.*记于/m.test(raw) ? raw : `${raw}\n\n> 记于 ${date} ｜ 时效：${shelf}`;
  if (f.length > MAX_FACT) return { ok: false, error: `内容太长（限 ${MAX_FACT} 字）`, topic: t };

  const text = read();
  const span = markerSpans(text);
  if (span.beginEnd < 0 || span.endStart < 0) {
    return { ok: false, error: 'learned.md 缺少标记行，已被破坏', topic: t };
  }
  const entries = parseEntries(extractBlock(text));
  const idx = entries.findIndex((e) => e.title === t);

  // ⚠️ 总量上限跟 `learn()` 同一套（有了每周压缩才敢一直写，见 `memory-compact.js`）
  const MAX_TOTAL = 8000;
  if (idx === -1) {
    const used = extractBlock(text).length;
    if (used + f.length > MAX_TOTAL) {
      return {
        ok: false,
        error: `笔记总量到上限了（现在 ${used} 字 / 上限 ${MAX_TOTAL}）—— 先压缩旧的再记`,
        topic: t,
      };
    }
  }

  const entry = { title: t, body: f };
  if (idx !== -1) entries[idx] = entry;
  else entries.push(entry);

  const out = text.slice(0, span.beginEnd) + renderEntries(entries) + text.slice(span.endStart);
  const v = validateFile(out);
  if (!v.ok) return { ok: false, error: `写入前校验失败：${v.error}`, topic: t };

  write(out);
  insertChangeLog(`- ${now()} **${idx !== -1 ? '覆盖' : '新增'}**「${t}」 by ${meta.byName ?? meta.by ?? '?'} → learned.md（原样）`);
  log.info(`learned.md ${idx !== -1 ? '覆盖' : '新增'}原始笔记「${t}」（${f.length} 字）`);
  return { ok: true, replaced: idx !== -1, topic: t, file: 'learned.md' };
}

/**
 * 用一整批条目**替换** BEGIN/END 之间的正文（每周压缩用）。
 *
 * ⚠️ 为什么单开一个（而不是让调用方自己拼文件）：`write()` 里有**备份 + 原子写**，
 *    而标记行的定位只在这里面才对（`markerSpans` 按整行认）。外面拼字符串很容易
 *    把 `<!-- LEARNED:BEGIN -->` 的说明文字也当成标记 ⇒ 写入后条目全丢 ✗
 * ⚠️ 写之前先 `validateFile()`：压缩是**模型给的文本**，宁可整批不写，也不能写进一份
 *    解析不出条目的文件（那等于把她的记忆清空）✗
 *
 * @param {Array<{title:string, body:string}>} entries
 * @returns {{ok:boolean, before?:number, after?:number, entries?:number, error?:string}}
 */
export function rewriteEntries(entries) {
  const list = (Array.isArray(entries) ? entries : [])
    .map((e) => ({ title: String(e?.title ?? '').trim(), body: String(e?.body ?? '').trim() }))
    .filter((e) => e.title && e.body);
  if (!list.length) return { ok: false, error: '压缩结果一条都不剩了，不敢写（按"没压成"处理）' };

  const text = read();
  const span = markerSpans(text);
  if (span.beginEnd < 0 || span.endStart < 0) {
    return { ok: false, error: 'learned.md 缺少标记行，不敢覆盖' };
  }
  const body = renderEntries(list);
  const next = text.slice(0, span.beginEnd) + body + text.slice(span.endStart);
  const v = validateFile(next);
  if (!v.ok) return { ok: false, error: `压缩结果不合格：${v.error}` };

  const before = extractBlock(text).length;
  write(next);
  return { ok: true, before, after: body.length, entries: list.length };
}
