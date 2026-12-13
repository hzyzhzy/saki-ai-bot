/**
 * **梗/黑话查询**（移植自 [thawline/dsh-memewiki](https://github.com/thawline/dsh-memewiki)，MIT）。
 *
 * 用户要的是「C 方案：代码快判 + 命中就注入一条 + 再给她一个工具」，
 * 并且明确「快判机制要**完全参照原项目**，尽量判得准」——
 * 所以下面的闸门（问梗句式 / 裸词 / 停用词 / 句子成分）是**照原项目 `lib/index.js` 抄的**，
 * 只在两处做了本地化：
 *   ① 唤醒词换成她的叫法（Saki / 小祥 / 祥子 …）；原项目是「小鲸鱼 / 大肥鱼 / deepseek」；
 *   ② `@` 前缀清理兼容 QQ 的 `[at:...]` 文本形式。
 *
 * ## 为什么必须"代码判"（而不是让她自己决定查不查）
 *
 * 判据要么是「这是不是梗」（要查库才知道 ⇒ 死循环），要么是「像不像在问梗/说的是个裸词」
 * —— 后者**代码几行就能判**，而且判完只做**本地查库**（毫秒、不联网、不调模型）。
 * 命中就把**那一条**词条塞进上下文（几百字），没命中什么都不加、零成本 ✓
 *
 * ## 三件事
 *
 * 1. `pickQuery(text)` —— 从一句话里提取候选词；不是问梗/不是裸词 ⇒ 返回 ''
 * 2. `lookup(word)` —— 查本地库：精确 → 别名 → 查询词含标题 → 标题含查询词（≥3 字才启用）
 * 3. `memeBlock(text)` —— 给提示词拼注入段（命中一条就一条）
 *
 * ⚠️ 词库在 `knowledge/memes.db`（17MB，**不进仓库**）；没有这个文件就整体降级成空操作 ✓
 * ⚠️ 用 `node:sqlite`（Node ≥ 22.13 自带，本机 v24）⇒ 零依赖。
 */
import { existsSync, statSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { ROOT, KNOWLEDGE_DIR } from './config.js';
import { log } from './log.js';

const DB_FILE = join(KNOWLEDGE_DIR, 'memes.db');

/* ── 闸门：完全照原项目 `lib/index.js` L650-707 ───────────────────────── */

/** 问梗句式（原项目原样） */
const ASK_RE =
  /(?:是)?(?:什么梗|啥梗|什么来头|什么来历|什么出处|什么意思|啥意思|怎么用|怎么接|怎么玩|如何用)(?:啊|呀|呢|的|啊这是)?[？?。！!~～]*$/;
/** 裸词（2~10 个中英文数字/间隔号，原项目原样） */
const BARE_RE = /^[\u4e00-\u9fa5A-Za-z0-9·]{2,10}$/;

/* ⚠️⚠️ 2026-11-30 加：「**查一下 X / 帮我查 X / 搜一下 X**」这类"明说要查"的句式。
 *
 *   现场（他发「@Saki 查一下滚木」）：`ASK_RE` 只认「X 是什么意思」那种，
 *   裸词那条也过不了（整句不是裸词）⇒ `pickQuery` 返回空 ⇒ **梗库压根没注入**，
 *   她的回答是自己现编的（还说「你大半夜不睡就为考我这个」）✗
 *
 *   ⚠️ 只在**去掉引导词后剩 1~12 个字**时才认（"查一下今天天气怎么样"这种长句不管，
 *      那不是梗）✓ 查不到库照旧返回 null ⇒ 什么都不注入，安全 ✓ */
const LOOKUP_RE =
  /^\s*(?:帮我|给我|麻烦|你)?\s*(?:查一下|查一查|查查|查下|搜一下|搜一搜|搜搜|搜下|查|搜)\s*[:：]?\s*(.{1,14}?)\s*[。.!！?？~～]*\s*$/;

/** 无语义词（原项目原样） —— 「这是什么梗」里的 head 是"这"，查不出东西 */
const EMPTY_WORDS = new Set([
  '这', '那', '它', '他', '她', '这个', '那个', '你', '这句话', '那句话', '上面', '刚才', '下文', '前面',
]);

/** 停用词（原项目原样 + 补几个 QQ 群高频的） */
const STOP_WORDS = new Set([
  '在吗', '在不在', '哈哈', '哈哈哈', '笑死', '好的', '好吧', '晚安', '早安',
  '睡觉', '吃饭', '干嘛', '没事', '收到', '谢谢', '好耶', '草', '典', '乐',
  // ⚠️ 本地补：QQ 群里这几个出现频率极高，全都不是梗
  '好', '嗯', '哦', '行', '可以', '来了', '走了', '在的', '早上好', '中午好', '晚上好',
]);

/** 明显是闲聊/问状态的整句（原项目原样 + 本地补） */
const CHITCHAT = new Set([
  '我是谁', '错了', '情绪', '接下一句', '你也学一个', '今天看什么', '到底多少了',
  '搜出来了吗', '来点贴吧评价', '都是同龄人', '你同事', '道德这么高',
  '这是谁的手臂', '比我能串', '宝宝你醒了', '中国人能不能飞', '你现在什么人格',
  // ⚠️ 本地补
  '你好', '在干嘛', '干什么', '怎么了', '有事吗', '你是谁',
]);

/** 含这些成分就不是"裸词"，是句子（原项目原样 + 本地补几个"V不V"式问句） */
const SENTENCE_PART_RE =
  /怎么样|怎么|多少|为什么|能不能|是不是|什么|了吗|了没|一下|你说|要不要|有没有|卡不卡|好不好|行不行|对不对|贵不贵|难不难|累不累|会不会|要不要/;

/** 唤醒词（**本地化**：换成她的叫法） */
const WAKE_WORDS = ['saki', 'Saki', 'SAKI', '小祥', '祥子', '客服小祥', '祥'];

/** 清文本：去 @ 前缀 + 去唤醒词（原项目 L675-685，兼容 QQ 的 at 形式） */
function cleanText(text) {
  let t = String(text ?? '').trim();
  // QQ：`@xxx` 或 `[at:xxx]` / `[at,qq=xxx]`
  t = t.replace(/^(@\S+\s*)+/, '').replace(/^(\[at[:,\][A-Za-z0-9_=,"']*\]+[\s,，]*)+/i, '');
  for (const w of WAKE_WORDS) {
    if (t.startsWith(w)) {
      t = t
        .slice(w.length)
        .trim()
        .replace(/^[，,。.！!？?:：]+|[，,。.！!？?:：]+$/g, '');
      break;
    }
  }
  return t.trim();
}

/**
 * 从一句话里提取候选词条；不像在问梗 ⇒ 返回 ''。
 * ⚠️ 逻辑逐条照抄原项目 `提取查询()`，只在 `head` 清洗后多去一层标点。
 */
export function pickQuery(text) {
  const t = cleanText(text);
  if (!t) return '';
  /* ⚠️ 先试「查一下 X / 帮我查 X」——他**明说要查**，就直接拿后面那截当查询词 */
  const lk = LOOKUP_RE.exec(t);
  if (lk) {
    const w = String(lk[1] ?? '').trim().replace(/[，,。.！!？?~～]+$/g, '');
    if (w && !EMPTY_WORDS.has(w) && !STOP_WORDS.has(w) && w.length >= 1 && w.length <= 12) return w;
  }
  const m = ASK_RE.exec(t);
  if (m) {
    let head = t.slice(0, m.index).replace(/^[ ，,。.！!？?]+|[ ，,。.！!？?]+$/g, '');
    head = head.replace(/^[是]+|[是]+$/g, '').trim();
    head = head.replace(/(这个梗|那个梗|这梗|那梗|这个|那个)$/, '').trim();
    head = head.replace(/(到底|究竟)$/, '').trim();
    if (EMPTY_WORDS.has(head)) return '';
    if (head.length <= 2 && '这那它他她'.includes(head[0])) return '';
    if (head.length > 1 && head.length <= 12) return head;
    return '';
  }
  if (BARE_RE.test(t) && !STOP_WORDS.has(t) && !CHITCHAT.has(t)) {
    if (SENTENCE_PART_RE.test(t)) return '';
    return t;
  }
  return '';
}

/* ── 查库 ─────────────────────────────────────────────────────────── */

let _db = null;
let _dbAt = 0;

/* ⚠️ `node:sqlite` 只能在模块顶层（含顶层 await）拿到同步句柄 ——
 *   下面 `db()` 必须是同步的（每轮拼提示词都会调），所以在这里拿一次、缓存住。
 *   Node < 22.13 没有这个内置模块 ⇒ 捕获后 `DatabaseSyncImpl` 保持 null，
 *   整个梗库降级成空操作（不报错、不影响主流程）✓ */
let DatabaseSyncImpl = null;
try {
  const m = await import('node:sqlite');
  DatabaseSyncImpl = m.DatabaseSync ?? null;
} catch {
  DatabaseSyncImpl = null;
}

/** 懒加载（文件不在 / 打不开 ⇒ null，所有调用方都要能接受这个） */
function db() {
  try {
    if (!DatabaseSyncImpl) return null;
    if (!existsSync(DB_FILE)) return null;
    const mtime = statSync(DB_FILE).mtimeMs;
    if (_db && _dbAt === mtime) return _db;
    _db = new DatabaseSyncImpl(DB_FILE, { readOnly: true });
    _dbAt = mtime;
    return _db;
  } catch (e) {
    log.debug(`[梗库] 打开失败：${e.message}`);
    return null;
  }
}

/**
 * 查一个词。
 * 匹配顺序（照原项目）：精确 title → aliases 里含 → 查询词**包含**某个 title
 * → 某个 title**包含**查询词（查询 ≥ 3 字才启用，避免两个字乱中）
 * @returns {null | {title:string, summary:string, usage:string, origin:string, aliases:string, tags:string}}
 */
export function lookup(word) {
  const q = String(word ?? '').trim();
  if (!q) return null;
  const d = db();
  if (!d) return null;
  try {
    const pick =
      'SELECT title, summary, usage, origin, aliases, tags FROM memes WHERE ';
    const one = (sql, ...args) => {
      try {
        return d.prepare(sql).get(...args) ?? null;
      } catch {
        return null;
      }
    };
    // ① 精确（⚠️ 大小写不敏感：库里是 `Ciallo～(∠・ω< )⌒★`，群里打的是小写 `ciallo`）
    let hit = one(pick + 'lower(title) = lower(?)', q);
    if (hit) return hit;
    // ② 别名（aliases 是逗号分隔）
    hit = one(pick + "lower(aliases) LIKE ? ESCAPE '\\'", `%${q.toLowerCase().replace(/[%_\\]/g, '\\$&')}%`);
    if (hit && String(hit.aliases ?? '').toLowerCase().split(/[,，]/).map((x) => x.trim()).includes(q.toLowerCase())) return hit;
    // ③ 查询词里**包含**某个标题（长标题优先；⚠️ 排除 1 字标题，否则「梗」会乱中）
    hit = one(
      pick + 'instr(lower(?), lower(title)) > 0 AND length(title) >= 2 ORDER BY length(title) DESC LIMIT 1',
      q,
    );
    if (hit) return hit;
    // ④ 标题**包含**查询词（查询 ≥ 3 字，照原项目；同样大小写不敏感）
    if (q.length >= 3) {
      hit = one(
        pick + 'instr(lower(title), lower(?)) > 0 ORDER BY length(title) ASC LIMIT 1',
        q,
      );
      if (hit) return hit;
    }
    return null;
  } catch (e) {
    log.debug(`[梗库] 查询失败：${e.message}`);
    return null;
  }
}

/** 词库状态（排查/设置页用） */
export function wikiStatus() {
  try {
    const d = db();
    if (!d) return { ok: false, count: 0, file: DB_FILE, exists: existsSync(DB_FILE) };
    const c = d.prepare('SELECT COUNT(*) AS c FROM memes').get();
    return { ok: true, count: Number(c?.c ?? 0), file: DB_FILE, exists: true };
  } catch (e) {
    return { ok: false, count: 0, file: DB_FILE, error: e.message };
  }
}

/* ── 拼注入段 ─────────────────────────────────────────────────────── */

/** 一条词条拼成给模型看的样子（约 120~250 字；只在命中时注入） */
function render(entry) {
  const s = String(entry.summary ?? '').trim();
  const u = String(entry.usage ?? '').trim();
  const o = String(entry.origin ?? '').trim();
  /* ⚠️⚠️⚠️ 2026-11-30 改（现场：他发「@Saki 查一下滚木」，她回
   *   「滚木……就是啥也没有、等于不存在的意思呗」+「"奖励滚木"就是白给一场空」
   *   +「**你大半夜不睡，就为考我这个？**」）——
   *
   *   两个毛病：
   *     ① 标题原来写「**你查到了**」⇒ 她以为"这是一次查询任务" ⇒ 答成词条解释（背词典），
   *        还反过来质问"你为什么考我" ✗
   *     ② 就算他说的是「查一下 X」，她也该**查完用自己的话说一句就完**，
   *        而不是把 summary/usage/出处 全念一遍、再点评一句他为什么问 ✗
   *
   *   ⇒ 标题**不再提"查"这个动作**（那会让她当成任务）；改成"这个词你本来就知道"；
   *      再加一条：他说「查一下 X」时怎么答（一句话说清是什么，然后回到聊天）✓ */
  const lines = [`# 他刚说的这个词，你**本来就知道**是什么意思：**${entry.title}**`];
  if (s) lines.push(`- 意思：${s.slice(0, 200)}`);
  if (u) lines.push(`- 平时怎么用：${u.slice(0, 300)}`);
  if (o) lines.push(`- 出处：${o.slice(0, 200)}`);
  lines.push(
    /* ⚠️⚠️⚠️ 2026-11-29 改（现场：他发「@Saki 遥遥领先」，她回
     *   「遥遥领先……这回我可接住了吧」「余承东那句，你拿它来考我，是不是太便宜了点」）——
     *   原来是「别科普、别报这是某某梗、别把解释原样念出来」⇒ 她**知道自己在接梗**了，
     *   于是从"接梗"变成"表演接梗"（证明自己懂），像交答卷 ✗
     *   ⇒ 现在明确：**这不是考点**，别表现出"我知道这个"，直接拿它往下聊 ✓ */
    '⚠️ **这段是给你当背景的，不是考点**：他只是在正常说话，**不是在考你**。\n' +
      '🚫 别说「我接住了」「你考我」「这个我知道」「这是某某的梗」这类**交答卷**的话 —— ' +
      '那听着像考试，不像聊天 ✗\n' +
      '🚫 **也别反问他为什么问**（「你大半夜不睡就为考我这个」那种）—— ' +
      '他要真是在考，你也不该点破；就当正常聊天 ✓\n' +
      '✅ 普通情况：就当他正常说了句话，**用这个词往下聊**（跟着玩、吐槽、接一句），' +
      '🚫 别把它的来历/意思讲出来，也别显摆你认识它 ✓\n' +
      '✅ **只有他明说「查一下 X」「X 是什么意思」时**：用**一句话**说清是什么（用你自己的话，' +
      '不是背词典、不列条目、不念出处），说完就回到聊天 —— 别在这句后面再点评他为什么问 ✓',
  );
  return lines.join('\n');
}

/**
 * 主入口：给一句话，像在问梗/说的是裸词就查库，命中返回注入段（否则 ''）。
 * ⚠️ 纯本地 + 纯字符串匹配，**不调模型、不联网** ⇒ 每轮调都无所谓 ✓
 */
export function memeBlock(text) {
  try {
    const q = pickQuery(text);
    if (!q) return '';
    const hit = lookup(q);
    if (!hit) {
      log.info(`[梗库] 判出「${q}」但库里没有 ⇒ 不注入`);
      return '';
    }
    const block = `\n${render(hit)}\n`;
    log.info(`[梗库] 「${q}」⇒ 命中「${hit.title}」，注入 ${block.length} 字`);
    return block;
  } catch (e) {
    log.debug(`[梗库] 注入失败：${e.message}`);
    return '';
  }
}

/* ── 定时同步（用户选定 C 方案：每周自动从梗站补新词条）───────────────── */

const SYNC_STATE = join(ROOT, 'state', 'meme-sync.json');
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function readSyncState() {
  try {
    return JSON.parse(readFileSync(SYNC_STATE, 'utf8')) || {};
  } catch {
    return {};
  }
}

/**
 * 该不该跑一次词库同步（**不阻塞**：起 detached 子进程就返回）。
 *
 * 节奏与闸门：
 * · 距上次 ≥ **7 天**（11-03→11-05 两天才涨 74 条，一周一次足够）；
 * · ⚠️ **不再看 `observe.window`**（2026-12-09）：那个窗口是给"要调模型、会顶掉 KV 缓存"的
 *   后台任务用的；词库同步起的是 detached 子进程，只做网络请求 + 写 memes.db，
 *   **不占主线程、不碰提示词、不影响缓存命中率** ⇒ 跟着那个窗口走纯属误伤。
 *   真事故：窗口是每天四段各 20 分钟（全天 80 分钟），而检查是每 6 小时的固定相位
 *   ⇒ 启动时刻一偏，四个刻度就永远落不进窗口 ⇒ **11-29 之后连续 9 天一次没跑** ✗
 * · 跑的是 `tools/meme-sync.mjs --no-existing`（**只补新词条、不动已有**，约 4~5 分钟）；
 * · 跑完 `knowledge/memes.db` 的 mtime 变了 ⇒ `db()` 下次自动重开 ⇒ **热生效、不用重启** ✓
 * · 手动触发传 `force: true`（界面/排障用）。
 */
export function maybeSync({ force = false } = {}) {
  try {
    const st = readSyncState();
    if (!force) {
      if (Date.now() - Number(st.lastAt ?? 0) < WEEK_MS) return { skipped: '还没到一周' };
    }
    const child = spawn(process.execPath, [join(ROOT, 'tools', 'meme-sync.mjs'), '--no-existing'], {
      cwd: ROOT,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    writeFileSync(
      SYNC_STATE,
      JSON.stringify({ lastAt: Date.now(), pid: child.pid }, null, 2),
      'utf8',
    );
    log.info(`[梗库] 开始后台同步词库（每周一次，pid=${child.pid}；跑完自动生效，不用重启）`);
    return { started: true, pid: child.pid };
  } catch (e) {
    log.warn(`[梗库] 触发同步失败：${e.message}`);
    return { error: e.message };
  }
}
