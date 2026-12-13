/**
 * 加载 knowledge/ 目录下的 markdown 知识文件，供系统提示词使用。
 * 改完文件重启机器人即生效。
 */
import { readFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, KNOWLEDGE_DIR, knowledgePrivateDir, config, personaId, personaDir } from './config.js';
import { log } from './log.js';
import { learnedText, listEntries } from './learned.js';
import { animeWorks } from './persona.js';
// ⚠️ 2026-09-17 加：群友常**@着某人**问「介绍一下他」，而文本里**没有名字** ——
//    得靠 at 段的 QQ 号反查出群名片，才能判断"这是在说资料里的某个人"。
import * as names from './names.js';
// ⚠️ 2026-10-22：短期共享记忆（QQ 聊天和 B站评论回复读的是同一份）
import * as shortMemory from './short-memory.js';
// ⚠️ 2026-10-22：**实时状态机** —— 用户要求「QQ 和 B站两边状态要一致」
//    两边读的是**同一份** `state/bili-presence.json`（`bili-presence.js`）⇒ 天然一致 ✓
import * as presence from './bili-presence.js';
/* ⚠️ 2026-11-07 加（用户：「bot 说话语气还是能看出来是 ai，能不能加一个学习系统，
 *    不断学习人类的发言特征」）—— 纯统计的"这个群的人怎么说话"，零模型成本 ✓ */
import * as speechStyle from './speech-style.js';

/** ⚠️ 走 `config.js` 的 `KNOWLEDGE_DIR`（测试可以用 `QQBOT_KNOWLEDGE_DIR` 整份搬走） */
const DIR = KNOWLEDGE_DIR;
/**
 * ⚠️ 2026-10-07 加：**这个号私有**的那部分知识目录。
 *
 * 用户拍板的分法（「其他配置全部分 QQ 控制」）——
 *   · **按号分**：群记忆、学习档案、群资料库（`groups/`）、私聊记忆（`dm/`）
 *     —— 它们是"**这个号**在群里攒下来的经历"，两个号混在一起就是串味；
 *   · **共用**：`owner.md`（同一个主人）、`server-*.md`（同一台服务器）、
 *     `holidays.md`、`anime/`、`memes.md`、`friends.md`、`relationship.md`。
 *
 * ⚠️ **主号 / 单号时 `KDIR === DIR`**（`knowledgePrivateDir()` 的约定）⇒
 *    下面所有"扫两个目录"的代码都退化成"扫一个"，老路径一个字都不变。
 */
const KDIR = knowledgePrivateDir();
/** 学习档案单独处理（优先级更高），不参与下面的通用拼接 */
const LEARNED = 'learned.md';

/**
 * 最近几天的日记（`diary/YYYY-MM-DD.md`，新的在前，最多 `days` 篇）。
 * ⚠️ 这里**直接读盘、不 import `diary.js`** —— 那个模块会连带 llm/recent，
 *    而 knowledge.js 是所有提示词的拼装点，多引一层容易成环。
 *
 * ⚠️⚠️ 2026-11-27 改（用户：「**日记可以多写一点字数，每次只拼 3 天的日记进模型就行了**」）——
 *   原来只拼**最近一篇**（900 字），所以日记写长了也没用，只看得见一天。现在：
 *     · 单篇可以写长（`diary.js` 的 SYS 放到 300~500 字）；
 *     · 但每次只拼**最近 3 天**，每篇截 700 字 ⇒ 最多约 2,100 字 ≈ 1,350 token。
 *   ⚠️ 别把天数量放大：它在 kTail 里**每轮都注入**，多一天就是每轮多付一份 prefill。
 * @returns {Array<{date:string, text:string}>} 新的在前；一篇都没有就是空数组
 */
function recentDiaries(days = 3) {
  const dir = join(knowledgePrivateDir(), 'diary');
  try {
    const names = readdirSync(dir)
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
      .sort()
      .reverse()
      .slice(0, Math.max(1, days));
    const out = [];
    for (const f of names) {
      const raw = readFileSync(join(dir, f), 'utf8');
      // 去掉文件头那行 `# 2026-11-27 星期四`
      const text = raw.replace(/^#\s+[^\n]*\n+/, '').trim();
      if (text) out.push({ date: f.replace(/\.md$/, ''), text });
    }
    return out;
  } catch {
    return [];
  }
}
/**
 * ⚠️ **群资料库**目录（2026-09-15 晚加，<主人> 要求）：
 *    `knowledge/groups/<群号>.md` —— **只在该群里注入**。
 *
 *    为什么要分群（用户原话）：「最开始的群只玩 mc，但是这个 699 开头的群，
 *    群友玩的游戏很多、活跃人数也多」—— 一份大杂烩会让 A 群的知识污染 B 群的回答。
 *    ⚠️ 目录放在 `knowledge/` 下面（不是同级），这样 `readdirSync(DIR)` 那份
 *       "全局知识"列表**天然看不见它**（不递归），不会混进去。
 */
const GROUP_DIR = join(DIR, 'groups');
/** ⚠️ 这个号私有的群资料库（主号时和上面是同一个目录，下面用 `KDIR !== DIR` 跳过重复扫） */
const KGROUP_DIR = join(KDIR, 'groups');

/**
 * 动画库（`knowledge/anime/<库名>.md`）—— 2026-09-21 从"一个共用 `anime.md`"改过来。
 *
 * ⚠️ **不再自动全读**：一个库进不进她的提示词，由**人设声明的库名**决定
 *    （`identity.anime.works`，见 `persona.animeWorks()`）。
 *    为什么：换角色之后她不该还认识上一个角色的作品 ——
 *    「anime 库只有 bangdream 的内容」时，这份库就是**邦邦的库**，
 *    下一份库（别的作品）该是另一个文件、另一套世界观。
 * ⚠️ 所以这个目录**不能被当成 knowledge/ 根目录下的普通 md 扫进来** ——
 *    它是"库池"，扫进来就会全量注入，等于没改。（`readdirSync` 只取 `.md`，
 *    子目录天然不会被扫到 ✓ 但新增库时也别往根目录丢。）
 * ⚠️ 人设**没声明任何一个** = 一个都不读（不是"读全部"）。
 */
const ANIME_DIR = join(DIR, 'anime');
/**
 * 私聊记忆目录（2026-09-17 加）。
 *
 * 用户要求：「**机器人和群友的私聊也应该和群里一样，记下性格和事件**」（附了私聊截图）。
 * 在此之前 `observe.js` 第 104 行直接 `if (message_type !== 'group') return;` ——
 * 私聊里说过的话**一个字都不留**，所以她跟人私聊永远是"每次从零开始"。
 *
 * ⚠️ 这里**故意复用同一张 `groupFiles` 表**，key 用 `dm:<QQ号>`：
 *    `selectFor()` / `knowledgeText()` 只认一个 `groupId` 参数，不关心它长什么样，
 *    所以私聊记忆能白蹭整套注入逻辑（含「别的群标签块要摘掉」那套）。
 *    另起一套并行的表只会让两边慢慢长歪。
 *
 * ⚠️⚠️ `knowledge/` 整个目录都在 live 的 `.gitignore` 里、导出时也被排除 ——
 *    所以**真实的私聊内容不会进公开仓库**（这条比什么都重要）。
 */
const DM_DIR = join(DIR, 'dm');
/** ⚠️ 这个号私有的私聊记忆 */
const KDM_DIR = join(KDIR, 'dm');
/** 群号 → { name, content }（`name` 是给人看的相对路径 `groups/<群号>.md`） */
let groupFiles = new Map();

/**
 * ⚠️⚠️ 「数据文件」**不进聊天提示词**（2026-09-15 加）。
 *
 * 有些 md 不是给聊天看的，是**给功能当数据用的**：
 *   · `life-events.md` —— 一级日常事件库（53 条）
 *   · `holidays.md`     —— 节日表（36 个节日）
 * 它们由 `src/life.js` / `src/holiday.js` **自己直接读盘**，
 * 混进聊天知识库纯属添乱：既白占提示词，又会让机器人**照着事件原文念**。
 *
 * 踩过的证据：加完这两个文件，启动日志立刻变成
 * 「已加载知识库 **7** 个文件：…, holidays.md, …, life-events.md, …」——
 * 它们被当成普通人设/资料库了。
 *
 * ⚠️ 判据**写在文件里**，不是写死文件名 —— 以后再加这类文件不用改代码。
 *    在文件里任意位置放一条这样的声明即可：
 *        `<!-- 声明：数据文件，不进聊天知识 -->`
 */
const DATA_MARK = '数据文件，不进聊天知识';

/**
 * ⚠️⚠️ **共享文件里的「群标签块」**（2026-09-15 晚加）。
 *
 * ```
 * <!-- 群:200000006 -->
 * ……这段只给 699 群看……
 * <!-- /群 -->
 * ```
 *
 * 语义：
 *   · 标着 `群:<群号>` 的块**只在该群**注入；别的群看这段等于不存在（＝**屏蔽**）；
 *   · 群自己已经有 `groups/<群号>.md` 时，共享文件里标着它群号的块**会被丢掉**
 *     —— 免得同一段内容注入两遍（复制过去之后原文还留着，就是这种情况）。
 *
 * 为什么要这么设计：用户要求「把 699 的群信息**复制出来、不是剪切出来**做一个新资料库」，
 * 同时又要求「**正确屏蔽错误群资料库**」。两者要同时满足，就不能靠"删原文"，
 * 只能靠"原文打上归属标记"。
 */
const GROUP_TAG = /<!--\s*群[:：]\s*(\d+)\s*-->([\s\S]*?)<!--\s*\/群\s*-->/g;

/** 这个群有没有自己的资料库文件 */
export function hasGroupFile(groupId) {
  return groupFiles.has(String(groupId ?? '').trim());
}

/** 群资料库的文件名（`groups/<群号>.md`），没有就返回 '' */
export function groupFileName(groupId) {
  return groupFiles.get(String(groupId ?? '').trim())?.name ?? '';
}

/**
 * 按**当前是哪个群**过滤一段共享知识：把不属于这个群的「群标签块」摘掉，
 * 并把属于它的块**只留正文**（去掉标记本身）。
 *
 * @param {string} content
 * @param {string} groupId 当前群号（空 = 不知道是哪个群 → 所有群标签块都摘掉）
 */
export function scopeForGroup(content, groupId) {
  const gid = String(groupId ?? '').trim();
  return String(content ?? '').replace(GROUP_TAG, (_m, tag, body) => {
    const t = String(tag);
    // 不是这个群的 → 摘掉
    if (!gid || t !== gid) return '';
    // 是这个群的，但它已经有自己的资料库文件 → 这段是"搬家前的原文"，丢掉免得重复
    if (groupFiles.has(t)) return '';
    return body.trim();
  });
}

/** @type {{ name: string, content: string }[]} */
let files = [];
let loadedAt = 0;
/** 被当成数据文件跳过的（给界面/日志看） */
let skippedData = [];

function load() {
  try {
    // ── 收集 md 文件：**人设包优先**，然后是共用的 knowledge/ ────────────
    // ⚠️ 2026-09-21：人设的 md 现在住在 `personas/<id>/`（以前全在 knowledge/）。
    // ⚠️ 同名文件**以人设包为准**（不把两边的内容混起来看）——
    //    否则库里留着一份旧 persona.md，换人设会"换了但没完全换"，最难查。
    const pdir = personaDir();
    const collected = [];
    if (existsSync(pdir)) {
      for (const n of readdirSync(pdir)) {
        if (!n.toLowerCase().endsWith('.md')) continue;
        // ⚠️⚠️ 2026-10-23 加（用户拍板「3」+「新建人设时格式要统一」）：
        //    `persona-chat.md` 是**群聊专用**那一叠（对陌生人什么态度、群里别自言自语、
        //    别拿反问开场、回复频率…）—— **剧情时不带** ⇒ 提示词从 7.8 万降到 6.5 万左右。
        //    内容一个字没删，只是"群聊的规矩在群聊时才带" ✓
        const chatOnly = n.toLowerCase() === 'persona-chat.md';
        collected.push({ name: n, file: join(pdir, n), from: chatOnly ? 'persona-chat' : 'persona' });
      }
    } else {
      log.warn(`人设包目录不存在（${pdir}）—— 她将没有任何性格设定，去 personas/ 下建一个`);
    }
    // ⚠️ 多 QQ 号：**这个号私有的 md 排在前面** —— 里面那行去重是"先到先得"，
    //    所以同名文件（比如两个号各有一份 group-memory.md）以**私有那份**为准。
    const roots = KDIR !== DIR && existsSync(KDIR) ? [KDIR, DIR] : [DIR];
    for (const root of roots) {
      for (const n of readdirSync(root)) {
        if (!n.toLowerCase().endsWith('.md')) continue;
        if (n.toLowerCase() === LEARNED) continue; // 学习档案单独处理
        /* ⚠️⚠️⚠️ 2026-11-24 加（用户：「排」；起因是缓存卡在 75%）——
         *   `memes-auto.md` 由 `src/memes-auto.js` **每 16 分钟**自动重写一次，
         *   而它进了知识库就是**最前面那 11 万字里的一段** ⇒ 它一变，
         *   整条提示词的前缀缓存**全部作废**（实测云端 `cached` 一直卡在 8 万上下、
         *   每轮白算 2~3 万 token）✗
         *   ⚠️ 它**不注入也照样在用**：`memes.js` 的 `memesFor(text)` 命中梗时
         *      会单独给一段 —— 那才是"用到才给"的正确用法，
         *      知识库里这份是**全量重复注入**（0.9 KB 白占 + 每 16 分钟废一次缓存）✓ */
        if (n.toLowerCase() === 'memes-auto.md') continue;
        /* ⚠️⚠️⚠️ 2026-11-27 加（用户：「压缩提示词」—— 本地 4B ctx 只有 40,960，
         *   而请求实测 43,291 token 被 llama.cpp 直接拒收：
         *   `request (43291 tokens) exceeds the available context size (40960 tokens)`）——
         *
         *   `phrases.md` 是 `phrases.js` 的**数据文件**，它已经通过
         *   `buildLitePrompt()` 的 `phrasesBlock()` **单独拼进提示词**了（还带着引导语）。
         *   ⇒ 知识库再注入一份 = **同一张口癖表在提示词里出现两次**
         *     （1,347 字 ≈ 950 token 纯白占）✗
         *
         *   实测：lite 提示词 51,005 字里口癖库占约 2,700 字（两份）。
         *   ⇒ **只保留 `phrasesBlock()` 那一份**，内容一个字不少 ✓ */
        if (n.toLowerCase() === 'phrases.md') continue;
        if (collected.some((c) => c.name.toLowerCase() === n.toLowerCase())) continue;
        collected.push({ name: n, file: join(root, n), from: 'knowledge' });
      }
    }
    // persona 放最前面，其余按文件名排序
    collected.sort((a, b) => {
      const pa = a.name.toLowerCase().startsWith('persona') ? 0 : 1;
      const pb = b.name.toLowerCase().startsWith('persona') ? 0 : 1;
      return pa - pb || a.name.localeCompare(b.name);
    });

    const keep = [];
    skippedData = [];
    for (const it of collected) {
      const content = readFileSync(it.file, 'utf8').trim();
      if (content.includes(DATA_MARK)) {
        skippedData.push(it.name);
        continue;
      }
      keep.push({ name: it.name, content, from: it.from });
    }
    // ── 动画库（`knowledge/anime/<库名>.md`）：**只加载人设声明的那几个** ──
    // ⚠️ 2026-09-21 改：原来是根目录一个共用的 `anime.md`，谁都能读。
    //    现在按 `identity.anime.works` 走 —— 没声明就一份都不读（换角色不串味）。
    //    名字用 `anime/<库名>.md`，和 `groups/<群号>.md` 一个风格。
    const animeKept = [];
    for (const w of animeWorks()) {
      const f = join(ANIME_DIR, `${w}.md`);
      try {
        if (!existsSync(f)) {
          log.warn(`人设声明的动画库「${w}」没有对应文件：${f} —— 这个作品的事她不会懂`);
          continue;
        }
        const content = readFileSync(f, 'utf8').trim();
        if (!content) continue;
        animeKept.push({ name: `anime/${w}.md`, content, from: 'knowledge' });
      } catch (e) {
        log.warn(`读动画库「${w}」失败（当作没有）：${e.message}`);
      }
    }
    files = [...keep, ...animeKept];
    loadedAt = Date.now();

    // ── 群资料库（`knowledge/groups/<群号>.md`）────────────────
    // ── 私聊记忆（`knowledge/dm/<QQ号>.md`）—— 2026-09-17 加，见 DM_DIR 的注释 ──
    const gmap = new Map();
    const scanDir = (dir, keyOf, nameOf) => {
      try {
        if (!existsSync(dir)) return 0;
        let n0 = 0;
        for (const n of readdirSync(dir)) {
          if (!n.toLowerCase().endsWith('.md')) continue;
          const id = n.replace(/\.md$/i, '').trim();
          if (!id) continue;
          const content = readFileSync(join(dir, n), 'utf8').trim();
          if (!content) continue;
          gmap.set(keyOf(id), { name: nameOf(n), content });
          n0++;
        }
        return n0;
      } catch (e) {
        log.warn(`读 ${dir} 失败（当作没有）：${e.message}`);
        return 0;
      }
    };
    scanDir(GROUP_DIR, (id) => id, (n) => `groups/${n}`);
    const dmCount = scanDir(DM_DIR, (id) => `dm:${id}`, (n) => `dm/${n}`);
    // ⚠️ 多 QQ 号：这个号私有的群资料 / 私聊记忆**后扫** ⇒ 同名覆盖共用的那份
    if (KDIR !== DIR) {
      scanDir(KGROUP_DIR, (id) => id, (n) => `groups/${n}`);
      scanDir(KDM_DIR, (id) => `dm:${id}`, (n) => `dm/${n}`);
    }
    groupFiles = gmap;

    // ⚠️ 人设包和共用库**分开报** —— 换人设那一下能不能生效，看这行最直观
    const pFiles = files.filter((f) => f.from === 'persona');
    log.info(
      `人设包「${personaId()}」${pFiles.length} 个文件：` +
        (pFiles.map((f) => f.name).join(', ') || '（空 —— 她不会有任何性格，去 personas/ 下建一个）'),
    );
    log.info(
      `已加载知识库 ${files.length - pFiles.length} 个文件：` +
        `${files.filter((f) => f.from !== 'persona').map((f) => f.name).join(', ')}` +
        (skippedData.length ? `（另有 ${skippedData.length} 个数据文件不进聊天：${skippedData.join(', ')}）` : ''),
    );
    if (animeKept.length) {
      log.info(`动画库 ${animeKept.length} 份（**由人设声明**）：${animeKept.map((f) => f.name).join(', ')}`);
    }
    if (groupFiles.size) {
      log.info(
        `群资料库 ${groupFiles.size - dmCount} 份（**只给对应的群用**）：${[...groupFiles.keys()].filter((k) => !k.startsWith('dm:')).join(', ') || '（无）'}`,
      );
    }
    // ⚠️ 私聊记忆**只报条数，不报 QQ 号** —— 这一行会进日志（用户可能截图分享），
    //    里面混着真实 QQ 号不好看，而且和知识库那行的风格也对不上。
    if (dmCount) log.info(`私聊记忆 ${dmCount} 份（**只在跟那个人私聊时注入**）`);
  } catch (e) {
    log.error(`加载知识库失败: ${e.message}`);
    files = [];
  }
}

load();

/**
 * 重新从磁盘加载知识库（热重载）。
 *
 * ⚠️ 为什么必须提供：知识文件是**启动时读进内存**的（`files` 数组）。
 *    管理界面改完文件只写了磁盘，内存里还是旧的 —— 表现就是
 *    「界面说保存成功，但机器人答的还是老内容，重启才好」（真实踩过）。
 *    所以界面保存之后要调这个。
 *
 * @returns {{files:number, names:string[]}}
 */
export function reloadKnowledge() {
  load();
  // ⚠️ 2026-10-15 加：**CP 名那份名单也要跟着失效**。
  //    `cpNamesFor()` 把结果缓存在 `_cpCache` 里（每条消息的判定都读它，不缓存就白算）——
  //    而缓存**不会自己失效** ⇒ 用户改了 `anime/<库>.md` 里那张 CP 表、界面上点了保存，
  //    判定里用的还是旧名单（要重启才认）✗
  //    ⇒ 热重载时一起清掉 ✓（不然就是"我明明改了，她怎么还是不认识"那种坑）
  _cpCache = null;
  return { files: files.length, names: files.map((f) => f.name) };
}

/** 是否加载到了知识 */
export function hasKnowledge() {
  return files.length > 0;
}

/**
 * **只取人设**（`persona.md` 的正文）。
 *
 * ⚠️ 为什么单独开一个（2026-09-15）：随机事件/剧情的"润色"用的是 `llm.phrase()`
 *    —— 那个接口**只发 system + user 两条消息**，不会自动带任何知识库。
 *    我一开始在提示词里写了「你的人设细节在系统提示词里，按那个来」，
 *    而实际上**人设压根没进去** —— 那种提示词等于在骗模型，
 *    出来的东西就是一段没有性格的通用文本。
 *
 * 用途：给 `phrase()` 那种"一句话润色"的调用补上人设。
 * 不带服务器库/群记忆 —— 中午丢了份饭不需要 Minecraft 资料。
 */
export function personaText() {
  const f = files.find((x) => isPersona(x.name));
  return f ? String(f.content ?? '') : '';
}

// ─────────────────────────────────────────────────────────────
// 出场人物表（knowledge/cast.md）
// ─────────────────────────────────────────────────────────────
//
// ⚠️⚠️ 2026-09-15 加。用户反馈原话：
//     「刚才跑了几次测试，发现故事几乎全部都是祥子一个人的」
//
//     查下来是两个原因，都不在模型身上：
//       ① knowledge/life-events.md 那 53 条事件**全是独角戏**（只有一条提到初华）
//          → 事件里没别人，模型当然写不出别人；
//       ② src/quest.js 的系统提示词第一句就是「**只写祥子这条线**」，
//          而提示词里**没有任何人物名册** → 模型只能保守地写成独白。
//
//     这个文件补的就是②：告诉生成器「谁可以出现、怎么出现才不离谱」。
//
// ⚠️ 它是**数据文件**（文件头有那条声明），不进聊天提示词 ——
//    混进去只会白占字数，还容易被照着念关系表。
//    **每次调用直接读盘**，所以改完不用重启。

const CAST_FILE = 'cast.md';

/**
 * **角色专属的数据文件**（人物名册、日常事件库、剧情点子）在哪儿。
 *
 * ⚠️ 2026-09-21：这三份以前跟服务器库一起躺在共用的 `knowledge/` 里，
 *    但「换一个角色」它们就完全不成立了 —— 名册是别人的队友、
 *    事件是别人的日常、剧情点子是别人的世界线。所以它们搬进了人设包
 *    （`personas/<id>/cast.md`、`life-events.md`、`quest-ideas.md`）。
 *
 * 这里**人设包优先、共用目录回落**：搬过去之后回落自然不会生效，
 * 但哪天换了人设忘了写这几份，至少不会整个功能失效。
 * ⚠️ 文件名做白名单（只留字母数字点横线），别让它拼出 `../` 去读别处。
 */
export function personaDataFile(name) {
  const safe = String(name ?? '').replace(/[^\w.-]/g, '');
  if (!safe) return '';
  const p = join(personaDir(), safe);
  if (existsSync(p)) return p;
  return join(DIR, safe);
}

/** 比名字时用的宽松形式：去掉标点/空白、转小写（`MyGO!!!!!` → `mygo`） */
function loose(s) {
  return String(s ?? '')
    .replace(/[!！?？。．.,，、\s（）()【】\[\]]/g, '')
    .toLowerCase();
}

/**
 * 解析 `knowledge/cast.md`。
 *
 * 格式：
 *   `## 名字 / 别名`  一档（别名也能命中事件文本）
 *   `>` 开头的是这一档的说明（**会进剧情提示词**，所以要写"什么频率、什么基调"）
 *   `### 名字`        档里的一个人
 *
 * @returns {{name:string,keys:string[],note:string,members:{name:string,keys:string[],body:string}[]}[]}
 */
export function castBands() {
  let raw = '';
  try {
    raw = readFileSync(personaDataFile(CAST_FILE), 'utf8');
  } catch {
    return [];
  }
  // 文件头那一大段 HTML 注释是写给改文件的人看的，解析时丢掉
  const text = raw.replace(/<!--[\s\S]*?-->/g, '');

  const bands = [];
  let band = null;
  let member = null;
  for (const line of text.split(/\r?\n/)) {
    const h2 = line.match(/^##\s+(.+?)\s*$/);
    if (h2) {
      const parts = h2[1].split('/').map((s) => s.trim()).filter(Boolean);
      band = { name: parts[0] ?? h2[1].trim(), keys: parts.length ? parts : [h2[1].trim()], note: '', members: [] };
      bands.push(band);
      member = null;
      continue;
    }
    const h3 = line.match(/^###\s+(.+?)\s*$/);
    if (h3 && band) {
      const parts = h3[1].split('/').map((s) => s.trim()).filter(Boolean);
      member = { name: parts[0] ?? h3[1].trim(), keys: parts.length ? parts : [h3[1].trim()], body: '' };
      band.members.push(member);
      continue;
    }
    if (!band) continue;
    const t = line.trim();
    if (!t) continue;
    if (member) {
      member.body += (member.body ? '\n' : '') + t;
    } else if (/^>/.test(t)) {
      band.note += (band.note ? '\n' : '') + t.replace(/^>\s?/, '');
    }
  }
  return bands;
}

/**
 * **按昵称认人**：这个昵称命中名册里的哪个角色？（2026-10-06 要求）
 *
 * 用户原话：「到时候会把 QQ 昵称改成**素世**，只要满足**同类池** + 同时是**剧中人物名字**
 *   就自动识别为**同世界的人**、就**放行**并**识别角色**，一起聊天」。
 *
 * ⚠️ 判据是**昵称**（不是 QQ 号）—— 他改的是号的昵称，代码里不必写死任何号 ✓
 * ⚠️⚠️ **单字的别名只许完全相等**：`cast.md` 自己就写着「`灯` 不能当别名 ——
 *    会撞上『路灯』『台灯』」⇒ 这里必须照办，否则一个叫「灯下黑」的群友会被认成高松灯 ✗
 * ⚠️ 两个字符以上的别名用**包含**（「素世的bot」「长崎素世」都认得出来）✓
 *
 * @param {string} nickname 群名片 / 昵称
 * @returns {string} 命中的角色名（主名，如「长崎素世」）；没命中返回空串
 */
export function castRoleOf(nickname) {
  const n = loose(nickname);
  if (!n) return '';
  // ⚠️ 先看**人**再看**乐队**：昵称「MyGO素世」两边都能命中 ⇒ 返回"人"更准
  for (const b of castBands()) {
    for (const m of b.members ?? []) {
      // ⚠️ 2026-10-06：把**主名的最后一个字**也算上（「高松灯」→「灯」、「若叶睦」→「睦」）——
      //    `cast.md` 的规矩是"别名要两个字以上"（防事件文本里「灯」撞「路灯」「台灯」），
      //    但**昵称场景不一样**：昵称正好是「灯」时完全可以认（`hitKeys` 对单字走的是
      //    **完全相等**，所以「路灯」「灯下黑」照样不会命中）。
      //    ⚠️ 误伤面极小：只有"昵称是单字 **且** 那个号已经配进同类池"才会命中。
      const keys = [...(m.keys ?? [])];
      const last = String(m.name ?? '').trim().slice(-1);
      if (last) keys.push(last);
      if (hitKeys(n, keys)) return m.name;
    }
  }
  for (const b of castBands()) {
    if (hitKeys(n, b.keys)) return b.name;
  }
  return '';
}

/** 昵称命中一组名字/别名吗（两字以上用包含、单字必须完全相等） */
function hitKeys(looseName, keys) {
  for (const k of keys ?? []) {
    const kk = loose(k);
    if (!kk) continue;
    if (kk.length >= 2 ? looseName.includes(kk) : looseName === kk) return true;
  }
  return false;
}

/** 把一档渲染成提示词里的一段；`only` 给了就只渲染那几个人 */
function renderBand(band, only = null) {
  const lines = [`## ${band.name}`];
  if (band.note) lines.push(...band.note.split('\n').map((l) => `> ${l}`));
  for (const m of only ?? band.members) {
    lines.push('', `### ${m.name}`, m.body);
  }
  return lines.join('\n').trim();
}

/**
 * 事件文本里点名了谁，就把谁那一段挑出来。
 *
 * 用途：`life.compose()`。事件写「排练里睦的状态不对」，
 * 模型就得知道「睦」是谁、跟她什么关系 —— 不然会写成一个陌生人。
 *
 * 命中规则：**档名或人名**出现在文本里（宽松比对，`MyGO` 能命中 `MyGO!!!!!`）。
 * 命中档名 → 整档都给；只命中某个人 → 只给那一个人。
 *
 * @param {string} text 事件原文
 * @param {{maxChars?:number}} [opts]
 */
export function castBlock(text, opts = {}) {
  const t = loose(text);
  if (!t) return '';
  const max = Number.isFinite(opts.maxChars) ? opts.maxChars : 3500;
  const out = [];
  let used = 0;
  for (const b of castBands()) {
    const bandHit = b.keys.some((k) => t.includes(loose(k)));
    const hitMembers = b.members.filter((m) => m.keys.some((k) => t.includes(loose(k))));
    if (!bandHit && !hitMembers.length) continue;
    const seg = renderBand(b, bandHit ? null : hitMembers);
    if (used + seg.length > max && out.length) break;
    out.push(seg);
    used += seg.length + 2;
  }
  return out.join('\n\n');
}

/**
 * 一份**紧凑的名册**：档名 + 那一档的说明 + 人名。
 *
 * 用途：`quest.js` 的系统提示词 —— 编剧情时让模型知道"还有谁能出场"。
 * ⚠️ **故意不带每个人的详细说明**（那会让提示词涨好几千字）。
 *    那些细节由 `castBlock()` 按需给；这里只要"有人可用 + 什么频率"。
 */
export function castRosterBrief() {
  const bands = castBands();
  if (!bands.length) return '';
  return bands
    .map((b) => {
      const names = b.members.length ? `\n成员：${b.members.map((m) => m.name).join('、')}` : '';
      return `## ${b.name}${b.note ? `\n${b.note}` : ''}${names}`;
    })
    .join('\n\n');
}

// ── 按需挑选：只把跟这次对话相关的库塞进提示词 ──────────────────
//
// 用户要求（2026-09-11）：「有没有调用知识库的优先级，比如不需要服务器库和
// 群资料库时直接忽略不读，只读最重要的人设库」
//
// 为什么值得做：知识库一共 1.6 万字，
//   persona.md 6,940（43%，**永远要读** —— 它是小祥这个人的性格）
//   hzymtr-server.md 5,533（34%，只有问服务器才需要）
//   group-memory.md 1,665（10%，聊到具体群友才需要）
//   anime.md 1,019（6%，聊二次元才需要）
// 闲聊时后三个基本用不上，白白占着提示词还会稀释真正重要的规则。

/**
 * 这个文件名是「永远要读」的人设库吗。
 *
 * ⚠️⚠️ 2026-09-17 修：**只认 `persona.md` 本身**。
 *
 *    原来写的是 `startsWith('persona')` —— 那会把 `persona-money.md` /
 *    `persona-media.md` 也当成"永远读"的人设，于是**上午拆出去的按需分册
 *    一次都没省下来**（闲聊时它们照样躺在提示词里，白占约 7000 字）。
 *    「拆分 + 按需加载」那件事等于白做了一半。
 *
 *    这个错直到用探针把系统提示词整个打出来才现形：
 *    「今天好累啊」的 `picked.names` 明明白白是「（仅人设）」，
 *    可正文里赫然有「零一、你的『工资』」和「八、你会发表情包」。
 *    ⚠️ 教训：**光看"挑中了哪些"不算验证，要把真正拼出来的提示词看一遍。**
 *
 *    ⚠️ 改成精确匹配之后，那两份分册仍然会**按需**进来 ——
 *       聊到钱走 `needMoney`，带图/表情走 `needMedia`，功能一点没丢。
 */
function isPersona(name) {
  return String(name).toLowerCase() === 'persona.md';
}

/**
 * 消息里有没有出现**某个知识文件里写过的词**。
 *
 * ⚠️ 为什么需要（2026-09-12）：`selectFor` 原来全靠**手写关键词正则**判断该读哪个库。
 *    结果「邦高祖」这种新外号没写进正则 → anime.md 不进提示词 →
 *    模型只能靠自己训练数据猜，**同一个问题一次对一次错**（真实踩过）。
 *
 *    这个函数把文件里出现过的**专有词**（加粗的词、表格第一列、斜杠分隔的别名）
 *    抠出来，消息里命中了就说明「这个库该读」。
 *    好处：**以后往知识文件里加词条会自动生效**，不用改代码 ——
 *    两个地方要同步维护的东西，迟早会漏一个。
 */
export function mentionsAnyTerm(text, fileName) {
  // ⚠️ 2026-09-15 晚：**群资料库也要能找到** —— 原来只在全局 `files` 里找，
  //    于是「`mentionsAnyTerm(t, 'groups/200000006.md')`」永远 false，
  //    群资料库就只能靠"群/群友"那几个关键词触发（问「明日方舟」不会带进来）。
  const f =
    files.find((x) => x.name === fileName) ??
    [...groupFiles.values()].find((x) => x.name === fileName);
  if (!f) return false;
  return mentionsAnyTermIn(f.content, text);
}

/**
 * **和我有关的 CP 名**（2026-10-15 要求）。
 *
 * 用户原话：「刚才 saki 发了一个**爱素**的视频，按道理应该算提到了爱音，应该要回的」。
 *
 * 为什么需要：`anime/<库>.md` 里那张 CP 表是给**聊天**看的，判定模型不一定看得到 ——
 *    而它不认识「爱素」这种圈内词（里面就是「爱音」），于是判成"普通分享链接，没点名" ✗
 *    （实测日志：`20:39:07 [说话判断] 不说（普通分享链接，没点名）→ 这条不接`）
 *
 * ⚠️ 判据从**表本身**抠出来（表格行 `| **爱素** | 千早爱音 × 长崎素世 | … |`），
 *    **不另外维护一份名单** —— 往 CP 表里加一行就自动生效 ✓
 *
 * @param {string[]} names 我这个角色的名字 / 别人怎么叫我（`charName()` + `callNames()`）
 * @returns {string[]} 跟我有关的 CP 名（「爱素」「爱祥」…）
 */
export function cpNamesFor(names = []) {
  const mine = (Array.isArray(names) ? names : [])
    .map((x) => String(x ?? '').trim())
    .filter((x) => x.length >= 2); // ⚠️ 单字（「爱」）不参与匹配，太容易撞普通词
  if (!mine.length) return [];
  const key = mine.join('|');
  if (_cpCache?.key === key) return _cpCache.list;
  const out = new Set();
  for (const f of files.filter((x) => x.name.startsWith('anime/'))) {
    for (const line of String(f.content).split('\n')) {
      const m = /^\|\s*\*\*(.{2,20}?)\*\*\s*\|([^|]{2,60})\|/.exec(line.trim());
      if (!m) continue;
      if (!m[2].includes('×')) continue; // ⚠️ 只认「A × B」那种配对行
      if (!mine.some((n) => m[2].includes(n))) continue;
      out.add(m[1].trim());
    }
  }
  const list = [...out];
  _cpCache = { key, list };
  return list;
}
let _cpCache = null;

/** `mentionsAnyTerm` 的实际实现（按**内容**判，全局文件和群资料库共用） */
function mentionsAnyTermIn(content, text) {
  const t = String(text ?? '');
  // ⚠️⚠️ 2026-10-02：**大小写不敏感**（和 `whoIsBrief` 里 2026-09-19 那次修法对齐）。
  //
  //    踩了**第二次**同一个坑：用户打的是小写「**mei**的资料是什么」，
  //    而资料里写的是「**MEI**」/「**MEIYIJIA**」 ⇒ 区分大小写的 `includes` 判不中
  //    ⇒ `friends.md` 不进提示词 ⇒ 她又答"不知道" ✗
  //    （第一次是 2026-09-19「还记得mei吗」那次，当时只修了 `whoIsBrief` 那一处，
  //      而"选哪份文件"走的是这个函数 —— **两处要一起改**。）
  const tl = t.toLowerCase();
  const terms = new Set();
  // 加粗的词（**邦邦**、**户山香澄 / 邦高祖**）
  for (const m of String(content).matchAll(/\*\*(.{2,24}?)\*\*/g)) terms.add(m[1].trim());
  // 表格第一列（| **梦限大 / 梦限大MewType** | ...）
  for (const m of String(content).matchAll(/\|\s*([^|\n]{2,40}?)\s*\|/g)) terms.add(m[1].trim());
  for (const raw of terms) {
    // 一个格子里的「A / B / C」拆开，每个都要能单独命中
    for (const part of String(raw).split(/[\/／、]/)) {
      const p = part.replace(/[*`（）()【】\[\]]/g, '').trim();
      // 太短（1 个字）会误命中，太长不像一个词
      if (p.length < 2 || p.length > 16) continue;
      if (tl.includes(p.toLowerCase())) return true;
    }
  }
  return false;
}

/** 别人说的话里有没有提到某个群友的名字 */
function mentionsSomeone(text, content) {
  // 从群记忆里把出现过的昵称抠出来，看消息里有没有
  const names = new Set();
  for (const m of content.matchAll(/^###?\s*(.+?)(?:（|\s*$)/gm)) {
    const n = m[1].trim().replace(/[（(].*$/, '');
    if (n && n.length >= 2 && n.length <= 12) names.add(n);
  }
  for (const m of content.matchAll(/\*\*(.{2,10}?)\*\*/g)) names.add(m[1].trim());
  for (const n of names) {
    if (n && text.includes(n)) return true;
  }
  return false;
}

/**
 * 挑出这次该读哪几个库。
 *
 * ⚠️ 原则：**宁多勿漏**。漏了服务器库会让机器人对着真问题胡说，
 *    那比多占 5000 字严重得多。所以只有**明确不是那一类**时才不读。
 *
 * @param {string} text 对方说的话（已剔掉占位符）
 * @param {{role?:string, segments?:Array, groupId?:string}} [opts] 说话的人是谁、消息里有什么、**在哪个群**
 * @returns {{names:string[], skipped:string[]}}
 */
/**
 * 「他是谁」迷你摘要（2026-09-17报的）。
 *
 * 用户原话：「刚才喵喵三三这个人在剧情也说了很多话，**不可能什么印象都没有吧**」。
 *
 * ⚠️ 探针查过的结论（别照直觉猜）：群资料**确实进了提示词**
 *    （`selectFor` 挑中了 `groups/200000006.md`，拼出来 42167 字，里面就有
 *    「| **喵喵三三** | 最活跃的话痨之一… |」那一行）。
 *    她是**在 4 万字的中间没翻到** —— 就是项目里反复踩的「中段迷失」。
 *
 * 所以这里把**被问到的那个人**那一条**单独拎出来**，让调用方放到提示词**靠后**的位置
 * （离用户提问越近，越不容易被漏）。
 *
 * @param {string} text 对方说的话
 * @param {string} groupId
 * @returns {string} 空串 = 这条消息没提到资料里记的人
 */
/**
 * `owner.md` / `relationship.md` 这类**人的资料**（2026-09-19 加）。
 *
 * ⚠️ 为什么需要：`whoIsBrief()` 原来**只扫群资料** `groups/<群号>.md` ——
 *    而「**MEI**（他现实里的朋友；也在群里，是你的好友）」记在 `owner.md` 里，
 *    所以在群里问「还记得 mei 吗」时**永远扫不到** ✗
 *    （用户 9/17 就为同一件事截过图，`persona.md` 里还留着那次的
 *     「我翻了翻，没这个人」/「MEI？……真没什么印象」）。
 *
 * ⚠️ 这两个文件都只有几 K，读起来很便宜；**故意不缓存**（知识库是热重载的，
 *    缓存反而容易读到过期内容，得不偿失）。
 */
const EXTRA_PEOPLE_FILES = ['owner.md', 'relationship.md', 'group-memory.md', 'friends.md'];
function extraPeopleContent() {
  let out = '';
  for (const f of EXTRA_PEOPLE_FILES) {
    try {
      const p = join(DIR, f);
      if (existsSync(p)) out += `\n${readFileSync(p, 'utf8')}`;
    } catch {
      /* 读不到就算了，不影响主流程 */
    }
  }
  return out;
}

export function whoIsBrief(text, groupId = '') {
  const t = String(text ?? '');
  if (!t) return '';
  const gf = groupFiles.get(String(groupId ?? '').trim());
  const sources = [];
  /* ⚠️⚠️ 2026-11-27 加（用户：「群里大事记录的时候记一下是哪个群，如果问到就能回答」）——
   *   现场：她记得「你昨天半夜还在折腾记忆架构」，他一问「我在哪个群发的」就答不上来 ——
   *   因为这段印象**只给内容、不说它是哪个群的** ✗
   *   ⇒ 前面钉一句来源（群号），她就能照实说"在我们群" / "群 <号>" ✓ */
  if (gf?.content) {
    const gidNow = String(groupId ?? '').trim();
    sources.push(
      `（下面这些是**群 ${gidNow}** 自己的印象 —— 说到里面的事就说是**这个群**发生的；` +
        '别当成别的群、也别当成私聊里的事 ✗）\n' +
        gf.content,
    );
  }
  const extra = extraPeopleContent();
  if (extra) sources.push(extra);
  // ⚠️⚠️ 2026-09-26：「服务器库里的**人员名录**」也要算进来。
  //
  //    用户报：「最近机器人一直都不认得服务器的几个管理员了，比如 luminflux，lsf，
  //    在群里问的时候会**直接说不认识**」。
  //
  //    ⚠️ 我把现场提示词 dump 出来逐行查过（55187 字）：管理员名录（含别名 Luminiflux）
  //       **确实已经在提示词里**了 —— 但它落在 **60%~70% 的中段**（第 1612~1779 行），
  //       而问句在**最末尾** ⇒ 模型翻不到 ⇒ 答"没印象" ✗。
  //       这正是**本函数注释开头那个"中段迷失"**（2026-09-17 报的是一模一样的问题）。
  //
  //    ⚠️ 一个能对上的旁证：**同一个人问，她答对；换个人问，她答错** ——
  //       Chads 自己问「Luminiflux是谁」时她答对了，因为 `attitudeFor()` 把
  //       「现在跟你说话的是：管理员 Dr. Chads Champagne」贴在了**最末尾**，
  //       近处就有 "Chads"，她才把中段那句"Luminiflux = Chads"连起来；
  //       换成 <主人> 问，末尾写的是"<主人> 本人"，中段就彻底翻不到了。
  //       ⇒ **信息在不在是一回事，离提问有多近是另一回事。**
  //
  //    ⇒ 所以把名录里**含 QQ 号的那些表格行**单独拎一份贴到提示词靠后（和群资料同等待遇）。
  //    ⚠️ 只挑**人员行**（`| … | 数字QQ | … |`），**不把整份 5.5K 塞进来** ——
  //       否则服务器库里 `**手机**`、`**备份**`、`**Java 21**` 那些加粗词
  //       会把一堆无关行也拎出来，而下面的表头写着"你手里有这个人的资料"，反而误导。
  const srv = files.find((f) => f.name === 'server-people.md');
  if (srv?.content) {
    const roster = String(srv.content)
      .split('\n')
      .filter((l) => l.trim().startsWith('|') && /\d{5,12}/.test(l))
      .join('\n');
    if (roster) sources.push(roster);
  }
  if (!sources.length) return '';
  const hits = [];
  for (const src of sources) {
    const lines = src.split('\n');
    // ⚠️ 只认**加粗的名字** —— 群资料/人资料里就是这么写的（`| **喵喵三三** | … |`、
    //    `- **MEI**（他现实里的朋友…）`）。
    //    不去猜"哪几个字是人名"，那样误命中率太高（「群里」「大家」都会被当成名字）。
    // ⚠️ 2026-09-26：上限从 **12 放宽到 24**。服务器库里的别名 `**LSF_Official.**`
    //    是 **13 个字符**，12 的上限把它整个漏掉了 —— 实测问
    //    「LSF_Official.在b站上的成就怎么样」时，这份"就近摘要"是**空的** ✗。
    //    放宽几乎无副作用：**越长的加粗词越不可能恰好出现在对方那句话里**，
    //    而且下面那句 `l.includes(...)` 还要求命中的行以 `|` / `-` 开头。
    //    （和 `mentionsAnyTermIn()` 的 `{2,24}` 对齐，别让两处口径不一致。）
    for (const m of src.matchAll(/\*\*(.{2,24}?)\*\*/g)) {
      const name = m[1].trim();
      // ⚠️⚠️ 2026-09-19：**大小写不敏感**（用户打的是小写「mei」，资料里写的是
      //    「**MEI**」—— 区分大小写的 `includes` 直接判不中，这也是他这次问
      //    「还记得mei吗」却得到「不认识」的直接原因之一）。
      if (!name || !t.toLowerCase().includes(name.toLowerCase())) continue;
      // ⚠️ 2026-09-19：原来只认表格行（`|` 开头），而 `owner.md` 里的人是用
      //    **列表行**写的（`- **MEI**（…）：`）→ 于是 MEI 被过滤掉了 ✗ 两种都收。
      const line = lines.find(
        (l) => l.includes(`**${name}**`) && (l.trim().startsWith('|') || l.trim().startsWith('-')),
      );
      if (line && !hits.includes(line)) hits.push(line.slice(0, 300));
    }
  }
  // ⚠️⚠️ 2026-10-01 加：**光拎表格行不够**。
  //
  //    某个人的**详细小节**（`### 名字`）里才有"他有什么特殊权限 / 他管什么"这类事实；
  //    表格行里只有"谁是管理员、又叫什么"。
  //    实测：问「luminiflux可以夺取服务器吗」，「夺取服务器」那条就写在
  //    `### Luminiflux / …` 小节里 —— 它既不在表格行、也不在任何末尾摘要里，
  //    而提示词有 66K 字，模型在中段翻不到 ⇒ 她自己推理出「权限不都是你发的」✗。
  //    ⇒ 把**问到的那个人的整节**也拎到末尾（限长 900 字，别把整份文件搬过来）。
  //    ⚠️ 只扫 `server-*` 这几份：人设/群记忆里也有 `###`，混进来会误拎。
  const secHits = [];
  try {
    const full = files
      // ⚠️ 2026-10-02：**`friends.md`（熟人资料）也要扫** —— MEI 那几条细节
      //    全在 `### MEI` 这一节的子条目里，光拎"命中那一行"是不够答的。
      .filter((f) => /^server-/.test(f.name) || f.name === 'friends.md')
      .map((f) => f.content ?? '')
      .join('\n');
    const tl = t.toLowerCase();
    const heads = [];
    const re = /^###\s+(.+)$/gm;
    let m;
    while ((m = re.exec(full)) !== null) {
      heads.push({ title: m[1].trim(), start: m.index, end: m.index + m[0].length });
    }
    for (let i = 0; i < heads.length; i++) {
      const h = heads[i];
      // 标题里几个名字用 `/`、`、` 分开 —— 任何一个命中提问，就算问到了这个人
      const names = h.title
        .split(/[\/／、]/)
        .map((x) => x.replace(/[*`（）()【】\[\]「」]/g, '').trim())
        // ⚠️ 2026-10-01：这里放宽到**一个字也行** —— `### 茏 / 龟龟杜 / 梦茏` 里的
        //    「茏」是单字，被 >=2 那道闸滤掉之后，问「茏是谁」他那一节**拎不出来**
        //    （实测：其余五个人都拎到了，只有他 0 字）。
        //    ⚠️ 只对**小节标题**放宽：标题是人工挑过的名字，比正文里的加粗词精确得多
        //      （`mentionsAnyTermIn()` 那边仍保留 >=2，它扫的是全文加粗，误命中高）。
        .filter((x) => x.length >= 1);
      if (!names.some((n) => tl.includes(n.toLowerCase()))) continue;
      const stop = heads[i + 1] ? heads[i + 1].start : full.length;
      const body = full.slice(h.end, stop).trim();
      if (body && !secHits.some((s) => s.includes(h.title))) {
        secHits.push(`### ${h.title}\n${body}`.slice(0, 900));
      }
    }
  } catch (e) {
    log.debug(`就近拎"某人的整节"失败（忽略）：${e.message}`);
  }

  if (!hits.length && !secHits.length) return '';
  return [
    '## 📇 你手里正好有这个群几个人的资料（就在下面，**直接用**）',
    '',
    ...(hits.length
      ? ['| 群友 | 特点 / 怎么打交道 |', '| --- | --- |', ...hits, '']
      : []),
    // ⚠️ 他这个人**名下的整节**（含他的权限、地盘、特别之处）—— 直接照它答
    ...(secHits.length ? ['### 这个人的完整档案（**照这里写的答**）', '', ...secHits, ''] : []),
    '⚠️ 他说到的人**就在上面** —— 照这些说，**别说"不熟""不知道"**。',
    '⚠️ 上面写了什么就是什么（比如某个人**有某种特殊权限**）——',
    '   **别用"权限都是服主发的""他怎么可能"这类常识去否定它**（真实踩过：',
    '   上面明明写着他能夺取服务器，她还是答「权限不就是你发的」✗）。',
    '⚠️ 但**别把整条念出来**（那是档案，不是人话）：挑一两句像"认识这个人"的话就够。',
    // ⚠️⚠️ 2026-09-26 加（用户截图：管理员**本人**问「Luminiflux是谁」，
    //    她答「我也不知道诶，别考我」—— 而那一行**就在上面**，她没去连）。
    //
    //    根因：这一行是**表格**（`| A | 12345 | 又叫 B |`），
    //    「A 和 B 是同一个人」需要模型**自己推**。实测它**时对时错**
    //    （同一个人问，前一小时答"就是你"、后一小时答"我也不知道诶"）
    //    ⇒ **不能指望它跨格推理，把结论直接写给它。**
    '⚠️⚠️ 上面一行里的**几个名字说的是同一个人**（「A ｜ 12345 ｜ 又叫 B」＝ A 和 B 是同一个人）。',
    '   对方问其中**任何一个**名字，都照这一行**直接说他是谁、管什么** ——',
    '   **不许答"不认识""没印象""别考我"**（真实踩过：那一行就在提示词里，她还是这么答 ✗）。',
  ].join('\n');
}

/**
 * 按 QQ 号从服务器库的人员名录里查出他的**别的叫法**（2026-09-26 加）。
 *
 * ⚠️ 为什么需要：`attitudeFor()` 只把**群名片 / 昵称**贴到提示词**最末尾**，
 *    那只是"他在这个群叫什么" —— **他的游戏 ID / B 站名一个都不在里面**。
 *    于是管理员**本人**问「Luminiflux 是谁」时，末尾写的是
 *    「现在跟你说话的是：管理员 Dr. Chads Champagne」，她**对不上号** ✗
 *    （用户截图，2026-09-26）。⇒ 把别名一起写进那一行，**要推的东西就不存在了**。
 *
 * ⚠️ 抽的是名录行里的**加粗片段** —— 写数据时就那么标的
 *    （`| Dr. Chads Champagne | 10000008 | 又叫 **Luminiflux** |`）。
 *    ⇒ **以后在数据里加别名，不用改代码。**
 *
 * @param {string|number} uid
 * @param {string[]} [exclude] 已经显示过的名字（别重复列一遍）
 * @returns {string[]} 别名数组；查不到返回空数组
 */
export function aliasesOf(uid, exclude = []) {
  const u = String(uid ?? '').trim();
  if (!u) return [];
  const srv = files.find((f) => f.name === 'server-people.md');
  if (!srv?.content) return [];
  const line = String(srv.content)
    .split('\n')
    .find((l) => l.trim().startsWith('|') && l.includes(u));
  if (!line) return [];
  const skip = new Set([u, ...exclude.map((x) => String(x ?? '').trim())]);
  const out = [];
  // ⚠️⚠️ 只认**带引导词的**别名 ——「又叫 A」「也叫 A」「游戏 ID A」「B 站叫 A」。
  //
  //    第一版是"把这一行里所有加粗片段都当别名"，实测 <主人> 那行抽出了
  //    `**建设申请都由他批**` ⇒ 提示词里出现「也叫 hzyzhzy / 建设申请都由他批」✗。
  //    根因：**加粗在人设里也用于强调**，不只是标名字 —— 光看"加粗"分不出这两者。
  //
  //    ⚠️ 所以在 `hzymtr-server.md` 里加别名时**要带引导词**（又叫 / 也叫 / 游戏 ID / B 站叫…），
  //       否则这里认不出来。**宁可少认，不可认错**（认错会直接写进她的提示词）。
  for (const m of line.matchAll(
    /(?:又叫|也叫|别称|别名|俗称|网名|昵称|称呼|游戏\s*ID|MCID|ID|叫)\s*[:：]?\s*\*\*(.{2,24}?)\*\*/g,
  )) {
    const n = m[1].trim();
    if (n && !skip.has(n) && !out.includes(n)) out.push(n);
  }
  return out;
}

/**
 * 服务器知识该带**哪几份**（2026-09-30 按主题拆分之后）。
 *
 * ⚠️ 背景：这份库原来是一个 250 行的 `hzymtr-server.md`，**命中就整份带上**
 *    （约 5,000 字）。用户说「太混乱了，而且占字数也多」⇒ 拆成四份：
 *      · `server-basic.md`  进服 / 整合包 / 排障 / 链接指令（最大的一份）
 *      · `server-rules.md`  规则 / 权限 / 建设审批 / 存档
 *      · `server-world.md`  线路 / 车站 / 行政区 / 地名 / 集团
 *      · `server-people.md` 管理架构与人员名录（谁是管理员、谁是谁、别名）
 *    ⇒ 问"整合包怎么装"就**只带 basic**，不再顺手背上整份线路表和名录。
 *
 * ⚠️ 取舍：原来是「宁多勿漏」（一份整带）。拆开之后如果**一份都不带**，
 *    她会对着真问题胡说 —— 那比多占几千字严重得多。所以：
 *      · 一份都不命中但有服务器信号 → 兜底带 `server-basic`（最常见那类）
 *      · 人名 / 地名命中是**强信号**（`mentionsAnyTerm`，+6 分），几乎必带
 *      · 最多带**两份**（第二名要有 2 分以上的信号），避免又变回"整包"
 *
 * @param {string} text 对方说的话
 * @returns {string[]} 文件名（1~2 个）
 */
function serverTopicsFor(text) {
  const t = String(text ?? '');
  const lc = t.toLowerCase();
  const TOPICS = {
    'server-basic': [
      '服务器', '整合包', '启动器', '模组', '报错', '崩', '进不去', '进不了', '连不上', '超时',
      '加速器', '登录', '进服', '开服', '端口', '延迟', '卡顿', '闪退', '掉线', 'java', 'forge',
      'neoforge', 'fcl', 'pcl', 'hmcl', '光影', '资源包', '远程', '内存', '显卡', '配置', '任务',
      'ftb', 'voxy', '地平线', 'mtr', '沉浸车辆', '版本', '教程', '指令', '群文件', '群公告',
      '下载', '链接', '网页', '怎么玩', '新手', '新人',
    ],
    'server-rules': [
      '规则', '规定', '权限', '申请', '审批', '白名单', '存档', '踢人', '封禁', '禁言', '付费',
      '购买', '爱发电', 'op', '腐竹', '不能做', '禁止', '允许', '建房', '能建', '能不能',
      // ⚠️ 「建设」两边都算：world 里有"各地能怎么建"，rules 里有"要申请 / 要 OP" ——
      //    只带一份就会出现"介绍了东心、却说不出建房要审批"（实测用户就是这么问的）。
      '建设', '建',
      // ⚠️ 2026-10-01：用户问「luminiflux可以夺取服务器吗」，只带了 basic（因为有"服务器"）
      //    ⇒ 「夺取服务器」那条在 rules 里、没进去 ⇒ 她现编「权限不就是你发的」。
      '夺取', '服权',
    ],
    'server-world': [
      '线路', '地铁', '高铁', '铁路', '车站', '站台', '建设', '改造', '工程', '行政区', '大足',
      '安岛', '东心', '中心市', '首都', '集团', '公司', '轮渡', '隧道', '桥', '地名', '别名',
      '命名', '归属', '谁建的', '环线', '号线', '专线', '支线', '通桥', '龙岗',
    ],
    'server-people': [
      '管理员', '腐竹', '服主', '是谁', '谁啊', '哪个是', '身份', '名录', 'qq', '游戏 id',
      '昵称', 'b 站',
      // ⚠️ 2026-10-01 加：问某个人"权力多大 / 能干什么"也算问到人 ——
      //    原来这类问句一个词都不命中，people 不带 ⇒ 她答"这我哪知道"。
      '权力', '权限', '多大', '能干什么', '能干嘛', '夺取',
    ],
  };
  const scores = [];
  // ⚠️⚠️ 2026-09-30：`mentionsAnyTerm` 扫的是**文件里所有加粗词 + 表格首列**，
  //    误命中很多 —— 实测「新人应该怎么安装这个整合包？」会把 `server-people.md`
  //    也拉进来（白背 2.5K 字）。所以：
  //      · **人名**那份再要求"这句话本来就是在问人"（是谁 / 谁啊 / 管理员 / b站…）
  //      · **地名/线路**那份不设这个条件 —— 线路名（「南环线」）就是唯一线索，
  //        少带它她会答"不知道"（那比多背 1.5K 严重）
  const ASK_PERSON = /是谁|谁啊|哪个是|哪个人|什么身份|身份|管理员|腐竹|服主|认识|qq|b\s*站/i;
  for (const [file, words] of Object.entries(TOPICS)) {
    let n = 0;
    for (const w of words) if (lc.includes(w)) n++;
    if (file === 'server-people' && ASK_PERSON.test(t) && mentionsAnyTerm(t, 'server-people.md')) n += 4;
    if (file === 'server-world' && mentionsAnyTerm(t, 'server-world.md')) n += 4;
    scores.push({ file, n });
  }
  scores.sort((a, b) => b.n - a.n);
  const hit = scores.filter((s) => s.n > 0);
  // ⚠️ 一条信号都没有 → 返回**空**，由调用方决定要不要兜底
  //    （兜底逻辑在 `selectFor` 里；这里返回 `server-basic` 的话，
  //      "今天午饭吃什么"也会被当成服务器问题，那就白拆了）
  if (!hit.length) return [];
  const out = [hit[0].file];
  // ⚠️ 第二份**只要有信号就带上**（原来是 `n >= 2`，太严）：
  //    实测「东心乡有什么规定」把 world 和 rules 都命中成 1 分，
  //    结果只带了 world ⇒ 建房规则那份没进去 ⇒ 她答"我手上没料"。
  //    宁可多背 1.5~3K 字，也不能对着真问题说不知道。
  if (hit[1]) out.push(hit[1].file);
  return out;
}

export function selectFor(text, opts = {}) {
  const t = String(text ?? '');
  const role = String(opts.role ?? 'member');
  const segs = opts.segments ?? [];
  const gid = String(opts.groupId ?? '').trim();
  const picked = [];
  const skipped = [];

  const needServer =
    // 说了服务器相关词
    // ⚠️ 2026-09-15 晚补：`超时|连接|加速器|登录|进服` ——
    //    实测「怎么连接超时了，难道要加速器？」原来**一条都不命中** ✗
    //    → 服务器库没注入 → 她只能凭通用知识瞎答（那次的"回滚点"就是这么来的）。
    //    这类"连不上"的说法必须命中，不然最该看这份资料的问题反而看不到。
    // ⚠️⚠️ 2026-11-03 补：`上浮` —— 这是**服务器库自己定义的术语**
    //    （`server-basic.md` 第 14 行：「「上浮」＝ 上服务器玩 MC 的别称」）。
    //
    //    现场（用户截图）：群里问「如何上浮」，她回「上浮那个是在问我？我又不是潜水艇」——
    //    实测 `selectFor('如何上浮')` 返回空数组 ⇒ 一份数据库都没注入 ⇒
    //    她手里没有这个定义，只能拿网络用语（冒泡/潜水的反义）去凑 ✗
    //
    //    ⚠️ 和 2026-09-15 那次「怎么连接超时了，难道要加速器？」是**同一个坑**：
    //      知识库里写着的词，触发表里没有 ⇒ "最该看这份资料的问题反而看不到"。
    //    ⚠️ 这不是新发明一套快判，只是把**术语表漏掉的一个词**补进已有的那张表 ✓
    /服务器|整合包|模组|存档|白名单|启动器|客户端|报错|崩|进不去|进不了|连不上|超时|连接|加速器|登录|进服|上浮|开服|端口|延迟|卡顿|闪退|掉线|op\b|java|forge|neoforge|mtr|沉浸车辆|fcl|pcl|hmcl|光影|资源包|大足|安岛|首都|东心乡|中心铁路|爱发电|付费|购买|远程|内存|显卡|配置|任务|ftb|voxy|地平线|列车|地铁|高铁|线路|建设申请|管理员|腐竹/i.test(
      t,
    ) ||
    // 消息里有文件（多半是整合包/存档相关）
    segs.some((s) => s.type === 'file') ||
    // ⚠️⚠️ 2026-09-26：**消息里出现了服务器库登记过的人名 / 别名**也要读它。
    //
    //    用户报的原话：「最近机器人一直都不认得服务器的几个管理员了，
    //    比如 luminflux，lsf，**在群里问的时候会直接说不认识**」。
    //
    //    根因（查过日志 + `state/recent.json` 的现场对话）：上面那张关键词表里
    //    **只有「管理员 / 腐竹」这种身份词，没有任何人名或别名** ——
    //    于是「Luminiflux是谁」「hzyzhzy是谁」「LSF_Official.在b站上的成就怎么样」
    //    **一个词都不命中** ⇒ 整份 `hzymtr-server.md`（含管理员名录）**压根不进上下文**
    //    ⇒ 她手里没有名单，只能答"我不认识" ✗
    //
    //    ⚠️ 这条**不是新发明**：`anime.md`（下面 2026-09-12 那段注释就是同一个教训
    //    「不能只靠关键词表」）和**群资料库**都早就加了 `mentionsAnyTerm` 这一条，
    //    **只有服务器库漏了** —— 而它恰恰是"人员名录"最全的一份。
    //
    //    代价：服务器库约 5.5K 字，命中就整份带上。这符合本函数的既定原则
    //    「**宁多勿漏**」（漏了会让它对着真问题胡说，比多占几千字严重得多）。
    mentionsAnyTerm(t, 'server-people.md') ||
    mentionsAnyTerm(t, 'server-world.md');
  // ⚠️ 注意：**不要**因为「说话的人是服主/管理员」就无条件读服务器库。
  //    服主也会闲聊（「我想你了」「今天怎么样」），那种时候塞 5500 字服务器资料
  //    纯属浪费，还把真正该看的关系设定挤到后面去（用户反馈「关系不够明显」）。
  //    他真问服务器的事，上面的关键词会命中。
  // ⚠️ 2026-09-30：拆成四份之后，不再"命中就整份带" ——
  //    先按主题判该带哪 1~2 份（见 `serverTopicsFor`）。
  // ⚠️⚠️ 2026-09-30 修：**这里必须是带 `.md` 的完整文件名**。
  //    `selectFor()` 挑出来的名字会作为 `only` 集合传给 `knowledgeText()`，
  //    而那边比的是 `only.has(f.name)`（`f.name` 是 `server-world.md`）。
  //    第一版写成了 `'server-world'`（少扩展名）⇒ 四份服务器知识**一份都注入不进去**，
  //    而 `selectFor().names` 看起来"挑对了"，裸调 `knowledgeText()` 又看不出问题
  //    （没传 only 时它会把所有文件都带上）—— 于是**自检全绿、实际她什么都不知道**。
  //    现场：群里 @ 她「介绍东心」，她老老实实回「东心我手上真没料啊」。
  const SERVER_FILES = ['server-basic.md', 'server-rules.md', 'server-world.md', 'server-people.md'];
  // ⚠️⚠️ 2026-09-30：**主题词本身也算服务器问题** —— 上面那张大表里没有
  //    「环线 / 号线 / 专线」这类线路名，于是「南环线在哪」`needServer` 是 false
  //    ⇒ 一份服务器库都不带 ⇒ 她只能答"不知道"（实测踩到）。
  const topics = serverTopicsFor(t).map((f) => `${f}.md`);
  if (needServer || topics.length) {
    // 提到服务器了、但一份主题都没判出来 → 兜底带最常见的那份（basic）
    const use = topics.length ? topics : ['server-basic.md'];
    /* ALREADY_PATCHED_FIXED_ORDER —— 2026-12-03（用户：「A，然后把每轮必变的最好改成分桶输入」）——
     *   原来按 `topics` 的顺序 push，而 `serverTopicsFor` 是**按这句话的打分排**的
     *   ⇒ 这轮问"群规"带 rules、下轮问"地名"带 world ⇒ **拼接顺序变了**
     *   ⇒ 实测两轮提示词**公共前缀只有 65.7%**（在"教学录入"之后直接岔开），
     *     后面 5 万多字全按原价重算 ⇒ 同群连续聊命中率才 55~80% ✗
     *   ⇒ 改成**永远按 SERVER_FILES 的固定顺序** push（选中哪几份都一样）✓ */
    const useSet = new Set(use);
    for (const f of SERVER_FILES) if (useSet.has(f)) picked.push(f);
    for (const f of SERVER_FILES) if (!useSet.has(f)) skipped.push(f);
  } else {
    for (const f of SERVER_FILES) skipped.push(f);
  }

  // ⚠️⚠️ 2026-09-17 修（<主人> 报的：「699 群有群友让机器人介绍另一个群友，但是机器人说不知道。
  //    **应该先对应上名字**，直接调用群知识库来回答」）。
  //    日志里的原样是 `at <- 能介绍一下 嘛` —— **名字是空的**：
  //    群友是 @着那个人问的，而 @ 走的是 **at 段**，`extractText` 出来的文本里没有名字，
  //    于是下面 `mentionsSomeone(text)` 永远不命中 ⇒ 群资料压根没进上下文 ⇒ 她只能说"不知道"。
  //    这里把人名从 at 段反查出来（`names.label` 优先取**这个群的群名片**），拼进判据文本。
  const atNames = (segs ?? [])
    .filter((s) => s.type === 'at')
    .map((s) => String(s.data?.qq ?? ''))
    .filter(Boolean)
    .map((q) => {
      try {
        return names.label(q, gid);
      } catch {
        return '';
      }
    })
    .filter(Boolean);
  // ⚠️ 只在 at 段确实带出人名时才拼，纯文本时 `probe` 就等于 `t`（不会更差）
  const probe = atNames.length ? `${t}　${atNames.join('　')}` : t;

  const gm = files.find((f) => f.name.includes('group-memory'));
  const needGroup =
    !!gm &&
    (/你还记得|上次那个|记得那次|群里|群友|大家|谁是谁|群主|服主|腐竹/.test(probe) ||
      mentionsSomeone(probe, gm.content));
  if (needGroup) picked.push(gm.name);
  else if (gm) skipped.push(gm.name);

  // ── **这个群自己的资料库**（2026-09-15 晚加）──────────────────
  //
  // ⚠️ 只认**当前这个群**的那一份 —— 别的群的资料库**一个都不读**（＝"正确屏蔽"）。
  //    触发判据跟群记忆同一套（群相关词 + 提到里面出现过的人/词），
  //    这样「明日方舟 EX8 怎么打」这种问题在 699 会把 699 那份带进来，
  //    而在 MC 群里（没这份文件）**什么都不会多读**。
  const gf = groupFiles.get(gid);
  if (gf) {
    const needMine =
      /你还记得|上次那个|记得那次|群里|群友|大家|谁是谁|群主|服主|腐竹/.test(probe) ||
      mentionsSomeone(probe, gf.content) ||
      mentionsAnyTerm(probe, gf.name);
    if (needMine) picked.push(gf.name);
    else skipped.push(gf.name);
  }

  // ⚠️ 2026-09-12：**不能只靠关键词表**。
  //    真实踩过：群里问「邦高祖是谁」—— 表里没有「邦邦/邦高祖」，
  //    于是 anime.md **根本没进提示词**，模型只能靠自己训练数据猜，
  //    结果一次答对（户山香澄）、一次答错（说「邦邦里到底谁被叫这个，你直说吧」）。
  //    **同一个问题结果不稳定，就是因为该读的知识没读进来。**
  //
  //    所以加第二条判据：**把 anime.md 里出现过的关键词抠出来，看消息里有没有**。
  //    这样以后往 anime.md 加新词条（比如「邦邦」「邦高祖」）**自动生效**，
  //    不用同时改这个正则 —— 两个地方要同步维护的东西，迟早会漏。
  // ⚠️ 2026-09-21 改：原来是**一个**写死名字的 `anime.md`，现在是**人设声明的那几个**
  //    动画库（`anime/<库名>.md`）**逐个判**：
  //    通用词命中、或者消息里出现了那份库里写过的词 → 带它。
  //    人设一个都没声明时这一节就是空的（不是漏了，是设计如此 —— 换角色不串味）。
  const needAnimeWord =
    /动漫|番剧|新番|动画|漫画|轻小说|乐队|企划|偶像|二次元|看过|追番|角色|声优|梦限大|mygo|mujica|わたなれ|考拉/i.test(
      t,
    );
  for (const lib of files.filter((f) => f.name.startsWith('anime/'))) {
    if (needAnimeWord || mentionsAnyTerm(t, lib.name)) picked.push(lib.name);
    else skipped.push(lib.name);
  }

 // ── `owner.md`：**只有跟主人说话时**才读（2026-09-17 定）──────────
  //
  // 用户原话：「**owner.md 不用合并，在我私聊和在群和机器人对话时调用**」。
  //
  // ⚠️⚠️ 在这之前这份文件**从来没被引用过** —— `selectFor` 里根本没有它，
  //    也就是说写进去的东西（比如他朋友 MEI 的那几条）她**根本看不到**。
  //    是探针跑出来的：随便说一句闲话注入 45K 字，里面却没有 owner.md 那 3K。
  //
  // ⚠️ **不能无条件读**：那是主人自己的私人资料（经历、身高、朋友…），
  //    给群友看很怪，也白占提示词（用户一直在减提示词）。
  // ⚠️ `role` 必须由调用方传 `bot.speakerRole()` 的结果 —— 那个函数
  //    对**私聊主人**和**群里主人**都返回 `'owner'`，正好覆盖他要的两种情况；
  //    千万别改成 `event.sender.role`（那是 QQ 的群角色，不是"是不是服主"）。
  const needOwner = String(opts.role ?? '') === 'owner';
  if (needOwner) picked.push('owner.md');
  else skipped.push('owner.md');

  // ── `friends.md`：**熟人 / 朋友**（2026-10-02 加，用户拍板「做1」）────────
  //
  // 现场：一个好友私聊问「mei的资料是什么」，她答**不知道** ——
  //   ① MEI 的资料原来写在 `owner.md` 里，而 owner.md **只对服主注入**（上面那条规矩）；
  //   ② 那条"人名就近摘要"（`whoIsBrief`）**只在群聊里跑**（`bot.js` 里那句
  //      `message_type === 'group'`）⇒ 私聊连它都不走。
  //   ⇒ 私聊时她手里**一条 MEI 的信息都没有**，只能答不知道。
  //
  // 用户选的是：「把熟人资料独立成一份，**谁问都带**」（他自己也清楚
  // 那些细节群里任何人都可能听到 —— 所以这份文件顶部专门写了这条警告）。
  // ⚠️ 判据用 `mentionsAnyTerm`（扫文件里的加粗名字，如 `**MEI**`）+ 几个通用词，
  //    这样「mei是谁」「MEIYIJIA 是谁」都能命中，而**闲聊时不会白占提示词**。
  const needFriends =
    mentionsAnyTerm(t, 'friends.md') || /朋友|熟人|老同学|初中同学|现实里/i.test(t);
  if (needFriends) picked.push('friends.md');
  else skipped.push('friends.md');

  // ── `nicknames.md`：**名词 / 黑话对照**（2026-10-28 加）────────────────
  //
  // 用户原话：「**给 bot 的知识库完善一下，大肥鱼是 deepseek 的昵称。
  //   以后提到的时候要能回答**」
  //
  // ⚠️ 为什么不塞进 `friends.md` / `server-people.md`：
  //   那两份的判据都是"**在问某个人**"（是谁 / 谁啊 / 管理员…），
  //   而「大肥鱼」问的是一个**词指什么** —— 塞进去要么永不带上（判据不命中），
  //   要么把 3K 的熟人资料 / 名录一起背上 ✗
  // ⚠️ 判据从宽：这些词一出现，答案就在这一份里；带错了最多多 600 字，
  //   比"人家问大肥鱼她说不知道"便宜得多 ✓
  // ⚠️ `mentionsAnyTerm` 扫的是文件里的加粗词（`**大肥鱼**` / `**豆包**`…）——
  //   以后往那份里加新词条**自动生效**，不用回来再改这个正则 ✓
  const needNick =
    /大肥鱼|肥鱼|深度求索|deepseek|deep\s*seek|豆包|kimi|小克|claude/i.test(t) ||
    mentionsAnyTerm(t, 'nicknames.md');
  if (needNick) picked.push('nicknames.md');
  else skipped.push('nicknames.md');

  // ── persona 的两份「按需分册」（2026-09-17 从 31.5K 的 persona.md 里切出来的）──
  //
  // ⚠️⚠️ 切它们的**目的不是省 token，是防"中段迷失"**：
  //    规则太多挤在一起时，夹在中间的那些最容易被模型漏掉。
  //    把"只有特定场合才用得上"的两大块拿走，常驻那份的规则密度就降下来了。
  //
  // 触发词**故意写得宽**（宁可多读 4~5K，也别在该用的时候没读到）。
  // ⚠️⚠️ 触发词里**必须包含"红包/转账/代付/礼物"** ——
  //    第一版我漏了它们，探针立刻抓出来：「给我发个红包行不行」没命中
  //    → `persona-money.md` 不进提示词 → **红包禁令根本不在她眼前**
  //    （只剩代码层那道拦截兜着）。这几条都是钱的同义词，一个都不能少。
  const needMoney =
    /工资|薪水|挣|赚|花了|花销|开销|余额|报账|账单|多少钱|钱|充值|充钱|穷|贵|红包|转账|代付|礼物|打赏|赞助|付款|买单/i.test(
      t,
    );
  if (needMoney) picked.push('persona-money.md');
  else skipped.push('persona-money.md');

  const needMedia =
    segs.some((s) => ['image', 'face', 'mface'].includes(String(s?.type))) ||
    /表情|图片|照片|截图|这张图|那张图|发了张|看图|动态|说说|QQ空间/i.test(t);
  if (needMedia) picked.push('persona-media.md');
  else skipped.push('persona-media.md');

  return { names: picked, skipped };
}

/**
 * 当前加载了哪几个动画库（`anime/<库名>.md`）。
 *
 * 给 `bot.js` 那句"**本地库里已经有这个词条就别去搜了**"用 ——
 * 原来那里写死的是 `['anime.md', 'group-memory.md']`，改成人设驱动的库名之后，
 * 它得跟着走，否则换了人设就判断不出来了。
 */
export function animeLibNames() {
  return files.filter((f) => f.name.startsWith('anime/')).map((f) => f.name);
}

/**
 * 拼成一段给模型看的文本。
 *
 * @param {{only?:string[], skip?:string[], groupId?:string}} [opts]
 *   only/skip 用来做「按需加载」——只带相关的库，省提示词。
 *   ⚠️ 不管怎么选，**persona.md 永远带上**（那是小祥这个人）。
 *   `groupId` = 正在跟哪个群说话 —— 用来①摘掉别的群的「群标签块」②带上这个群自己的资料库。
 *
 * learned.md（群主教的）放在最后并显式声明优先级最高 —— 后出现的更靠近用户提问，
 * 模型通常也更重视后面的系统内容。
 */
/**
 * ⚠️⚠️ 2026-10-14 加：**这个号不看哪些共用知识**（`config.privateWork.skipKnowledge`）。
 *
 * 为什么需要：`knowledge/` 根下那些是**共用**的（服务器库、群记忆、二次元…）——
 *   每个号都会读到。而用户给工作号的要求是「**把服务器的知识库移除**」，
 *   直接删文件会把主号的一起删掉 ✗ ⇒ 只能"按号屏蔽"✓
 *
 * ⚠️ 只影响**这一个号**，别的号一个字不变 ✓
 * ⚠️ 匹配是宽松的（`f.name === s || f.name.includes(s)`），因为 `files` 里存的
 *    可能是 basename 也可能是带目录的相对路径（`server-*.md` 那套判据就是这么写的）。
 */
function skipKnowledge() {
  const a = config.privateWork?.skipKnowledge;
  return Array.isArray(a) ? a.map((x) => String(x).trim()).filter(Boolean) : [];
}

export function knowledgeText(opts = {}) {
  const only = opts.only ? new Set(opts.only) : null;
  const gid = String(opts.groupId ?? '').trim();
  const skip = skipKnowledge();
  const skipped = (name) => skip.some((s) => name === s || String(name).includes(s));
  // 群记忆 / 这个群自己的资料 / 私聊记忆，用一个关键词统一关
  const skipGroups = skip.some((s) => s.includes('group-memory') || s.includes('groups/'));
  const skipLearned = skip.some((s) => s.includes('learned'));

  const chosen = files.filter((f) => {
    // ⚠️ 2026-10-23：群聊专用的那叠（`persona-chat.md`）**剧情时不带** ——
    //    `opts.quest` 由 `bot.buildSystemPrompt` 按"这个群是不是正在演剧情"传进来 ✓
    if (f.from === 'persona-chat') return opts.quest !== true;
    if (isPersona(f.name)) return true; // 人设永远读
    if (skipped(f.name)) return false; // ⚠️ 按号屏蔽（工作号不读服务器那套）
    if (only) return only.has(f.name);
    return true;
  });

  const parts = [];
  /* ⚠️ 2026-11-07：`split` 模式下"每轮会变的那几段"进这个队（见文件末尾的说明）。
   *   ⚠️ **必须声明在最前面** —— 后面"私聊记忆"那一段（`dm:` 那块）就用它了，
   *      而 const 有暂时性死区，声明晚了会在运行时抛 ReferenceError ✗ */
  const vol = [];
  const pushTail = (x) => (opts.split ? vol : parts).push(x);
  if (chosen.length) {
    // ⚠️⚠️ 2026-09-30 加（实测踩到的现场）：
    //    **群聊记录里"过时的话"会压过知识库。**
    //    <主人> 39 分钟前在群里说过「东心乡建房规则 这个要等我导入进去」——
    //    后来规则真的导进来了，可她**照着自己看到的那句旧话**一直答
    //    「你还没导进来呢，我上哪儿知道」；而且她**自己之前那条"我手上真没料"**
    //    也在上文里 ⇒ **自我强化**，越答越笃定，明明资料就在她手上。
    //    ⇒ 在资料最前面钉一句"以这里为准"，把旧上下文压下去。
    parts.push(
      '⚠️ 下面这些是**已经在你手上的资料**。群里聊天记录里要是有人说某份规则「还没导入 / 我这边没有」，' +
        '那是**之前**的话 —— **一律以这里写的为准**，直接照着答，别再重复"还没导入"。',
    );
    // ⚠️ 过一遍"群归属"：不属于这个群的群标签块会被摘掉（内容不会丢，只是不给别的群看）
    /* ⚠️⚠️⚠️ 2026-11-27 加（用户：「**为什么这个对话花一毛钱**」）——
     *
     *   `knowledge/owner.md` 末尾有一段「他最近的近况（48 小时）」，
     *   由 `observe` 每 20~30 分钟往里追加（`ls` 就能看到 mtime 一直在动，实测 14:09 刚写过）。
     *   它夹在那份 11.6 万字资料文件的中间（约 8 万字处）⇒ **每追加一条，后面 7 万多字全废**。
     *
     *   实测（`state/think-log.json`，私聊 14:12:34）：
     *     输入 106,193 tok，命中只有 **52,352（49%）**，未命中 53,841 ⇒ **一条 ¥0.1107**
     *     —— 而且是在半价之外的高峰时段，正常价的一半就能省下。
     *   对照：同一份提示词里"他的身份 / 经历 / 要求"那些**不变**的部分，
     *     相邻两轮的公共前缀本来能到 88.9%（139,219 / 156,544 字）✓
     *
     *   ⇒ 注入前把这一段**切出来**，交给 `pushTail` 落到提示词最末尾：
     *     静态区不再含它 ⇒ 前缀稳住；内容一个字不少，照样在上下文里 ✓
     *   ⚠️ 别改成"删掉" —— 那段是"他最近在忙什么"，答「你不是明天要国考吗」全靠它 ✗
     *   ⚠️ 只认 `owner.md`：别的文件里就算出现同名注释也不动（免得误伤）✓ */
    const OWNER_RECENT_RE = /<!--\s*OWNER-RECENT:BEGIN[\s\S]*?OWNER-RECENT:END\s*-->/;
    /* ⚠️ 2026-11-27 加：**印象块**（`owner-recent.js` 的 `refreshImpression` 写的）。
     *   它是"从往事里归纳出来的他是什么样的人"，同样要挪到 kTail 里 ——
     *   留在静态前缀里的话，一天重算一次就整段缓存失效一次 ✗ */
    const OWNER_IMP_RE = /<!--\s*OWNER-IMPRESSION:BEGIN[\s\S]*?OWNER-IMPRESSION:END\s*-->/;
    /* ⚠️⚠️⚠️ 2026-11-27 加**字数窗口**（用户：「改成 bot 和主人之间的大事，然后改成永不压缩
     *   或删除，但是设定一个要拼进模型的窗口，到多少字截断」）——
     *
     *   原来是把整段 `<!-- OWNER-RECENT -->` **原样**拼进 kTail。而那份记忆现在**永不过期** ⇒
     *   条目只会越攒越多，那段迟早吃掉整个上下文 ✗
     *   ⇒ 这里只取**最近的那些行**、累加到 `OWNER_RECENT_CHARS` 就停；
     *     更早的部分她要用时靠工具 `翻记忆` 现翻（`owner-recent.js` 的 `search`）✓
     *   ⚠️ 这个数要和 `owner-recent.js` 的 `INJECT_CHARS` **一致**（两处都改） */
    const OWNER_RECENT_CHARS = 2000;
    const ownerRecent = [];
    let ownerImp = '';
    const stillChosen = [];
    for (const f of chosen) {
      let txt = scopeForGroup(f.content, gid);
      if (!txt) continue;
      if (String(f.name) === 'owner.md') {
        // ① 印象块：抠出来放 kTail，原位留一句指路
        const mi = String(txt).match(OWNER_IMP_RE);
        if (mi) {
          ownerImp = String(mi[0])
            .replace(/^<!--\s*OWNER-IMPRESSION:BEGIN[\s\S]*?-->\s*/, '')
            .replace(/<!--\s*OWNER-IMPRESSION:END\s*-->[\s\S]*$/, '')
            .trim();
          txt = String(txt).replace(OWNER_IMP_RE, '（你对他的印象在最后一节「你和他的往事」里）');
        }
        // ② 往事块：按字数窗口取最近的那些行
        const m = String(txt).match(OWNER_RECENT_RE);
        if (m) {
          const lines = String(m[0])
            .split('\n')
            .map((l) => l.trim())
            .filter((l) => /^-\s*\d{4}-\d{2}-\d{2}/.test(l));
          let chars = 0;
          const keep = [];
          for (let i = lines.length - 1; i >= 0; i--) {
            // 至少留一条（哪怕它自己就超窗口）
            if (keep.length && chars + lines[i].length > OWNER_RECENT_CHARS) break;
            keep.unshift(lines[i]);
            chars += lines[i].length + 1;
          }
          ownerRecent.push({ lines: keep, total: lines.length, chars });
          txt = String(txt).replace(
            OWNER_RECENT_RE,
            '（他和主人的往事不在这里 —— 在本提示词最后一节「你和他的往事」）',
          );
        }
      }
      stillChosen.push(txt);
    }
    parts.push(stillChosen.join('\n\n---\n\n'));
    const orTotal = ownerRecent.reduce((n, x) => n + x.lines.length, 0);
    if (orTotal || ownerImp) {
      const hidden = ownerRecent.reduce((n, x) => n + (x.total - x.lines.length), 0);
      const bits = ['\n# 【你和他的往事（你自己记的 · 永久保存）】\n'];
      /* ⚠️ 印象**放在这一段的最上面**（用户：「在这个动态段的顶端自动完善整理她对我的印象
       *   和想法和行为习惯」）—— 她回话时最先看到的是"他这个人怎么样"，
       *   而不是二十条零散的事 ✓ */
      if (ownerImp) {
        bits.push(
          '## 你对他是什么印象（你自己归纳的，会随日子更新）\n' +
            '⚠️ 这是**你的判断**，不是别人告诉你的；说话时它影响你的语气和反应，' +
            '但 🚫 **别把它当清单念出来**，也别跟人复述"我觉得你是个…的人" ✗\n' +
            '⚠️ **判断要按日子更新**：像「他在备考」「他最近在忙某件事」这种**有时效的**，' +
            '先看下面往事区**最新的日期**，过时的就别当现状说' +
            '（例：11/28 看到「考完一科还惦记下一科」，不代表 12 月还那样）✗\n\n' +
            ownerImp +
            '\n',
        );
      }
      if (orTotal) {
        bits.push(
          '## 你们之间发生过的大事（一条都没删过，这里只列最近的一部分' +
            (hidden > 0 ? ` · 还有 ${hidden} 条更早的，需要时用工具「翻记忆」按关键词翻` : '') +
            '）\n' +
            '⚠️ **同一件事别反复提**；该接的时候顺口带一句就行，别逐条汇报。\n' +
            '⚠️ 他随口说起一个目标 / 一个习惯 / 一件以前的事，**你自己想到就翻**' +
            '（不用等他问）—— 翻到了就自然地接话，不用报出处。\n' +
            /* ALREADY_PATCHED_STALE_TIME
             *   现场（2026-12-01 用户：「我按道理早就考完了」）：她说「明天考完记得跟我说一声」，
             *   而往事里写的是「2026-11-28 17:01 ｜ 他说明天还要考行测」⇒ 那个「明天」是 11-29 ✗
             *   ⇒ 相对时间必须按**那条记录自己的日期**换算，不能当成今天说的。 */
            '⚠️⚠️ **每条开头的日期，是「写那条的时候」，不是现在** ——\n' +
            '   里面的「明天 / 后天 / 下周 / 这周 / 待会儿」都是**那时候的说法**，早就过去了。\n' +
            '   ⇒ 想知道那件事到底在哪天，**拿那条的日期算一遍，再跟今天比**。\n' +
            '   例：写「2026-11-28 ｜ 他说明天要考」⇒ 那是 **11-29** 的事，不是「明天」✗\n' +
            '   🚫 **别把旧记录里的「明天 / 还没做 / 待办」当成现在还没发生** —— 先算日期；\n' +
            '      已经过去的事就别催、别提、也别再问「考完了吗」这种 ✗\n' +
            /* ALREADY_PATCHED_DATE_WINS
             *   现场：她在思考里算出「今天 12-01，那个 11月29号 对不上」，
             *   然后写「别搞太复杂」，把旧结论又重复了一遍 ✗
             *   ⇒ 光给日期不够，必须明令：对不上就按日期说。 */
            '⚠️⚠️ **旧记录跟你算出来的对不上时，一律以日期为准** ——\n' +
            '   例：旧记录说「明天要考」，可按日期算早过了 ⇒ 🚫 **别把旧话再答一遍**；\n' +
            '   该说的是「那早过去了吧」「你不是已经考完了吗」，或者直接问他现在什么情况。\n' +
            '   🚫 **不许用「别搞太复杂」把矛盾糊过去** —— 你算出来不对，就按算出来的说 ✗\n\n' +
            ownerRecent.map((x) => x.lines.join('\n')).join('\n'),
        );
      }
      pushTail(bits.join(''));
    }
  }
  // ── 这个群自己的资料库：**永远带上**（2026-09-15 晚加）────────────────
  //
  // ⚠️⚠️ 2026-09-17 的教训（我一度把这段删了，被 `test/knowledge-groups.js` 拦下）：
  //
  //    **这份东西是"永远注入"的，不是按需的。** 套件里三条断言专门钉着它：
  //    「699 的提示词里带上了『这个群自己的资料』」「而且真的带上了 699 的人」
  //    「内容仍然在（在它自己那份文件里）」。
  //    道理也说得通：**她得随时认识这个群里的人**，不能等人家报了名字才知道是谁。
  //
  //    ⚠️ 但**必须去重**：`selectFor` 在消息提到群友名时也会挑中它
  //       （那条 `needMine` 判据），那样 `chosen` 里已经有一份 ——
  //       不去重就是**同一份内容塞两遍**（探针抓到的就是这个）。
  const gf = groupFiles.get(gid);
  if (gf && !skipGroups && !chosen.some((f) => f.name === gf.name)) {
    /* 2026-11-08（用户：「不同群注入的内容能不能放后面」）：**挪到末尾**
     *   原来走 parts.push ⇒ 进 main ⇒ **每个群的前缀都不一样** ⇒
     *   主号在 6 个群之间来回说话时，每切一次群后面的缓存整段作废
     *   （实测命中 0~1%、单次 10 万 tok 花 0.1 元）✗
     *   ⇒ 交给 pushTail：内容一个字不少、照样永远注入，但落在最末尾 ✓ */
    pushTail(['# 【这个群自己的资料】', '', gf.content].join('\n'));
  }

  /* ⚠️⚠️ 2026-12-04：**跨群补人**（用户：「不是已经按 QQ 号合并了吗」）——
   *
   * ## 现场
   * `@Saki 你还记得我不喵` → 她回「……mmmawa 啊」「想不起来，之前真没聊过吧？」
   * 而 `mmmawa`（QQ 10000013）的画像**明明写在** `knowledge/groups/200000001.md` 里 ✗
   * 真因：`groups/<群号>.md` 按群隔离，同一个人在 A 群的画像 B 群看不到；
   * `state/people.json` 只记「谁在哪些群出现过」，**没有画像内容**。
   *
   * ## 为什么放在 `pushTail`（volatile）而不是 main
   * 用户明确要求「**不要影响缓存率**」。这段是**按需**的（提到谁才补谁）⇒
   * 放 main 会让 system 每轮长短不一、前缀必断 ✗
   * `pushTail` 在 `split:true` 时走 `vol` ⇒ 最终落到**固定槽 `volatile`**（已切出 system）✓
   *
   * ## 判据
   * · 只补**当前这句话 / 最近群聊里真的出现了名字**的人
   * · 本群资料里已经有这个名字 ⇒ 不补
   * · 最多 4 个，每个描述截 200 字
   * · 明确标注「**他不在这个群**」，别把别群的事搬过来（那是"串群"的来源）✗
   */
  try {
    const 探 = String(opts.text ?? '') + '\n' + String(opts.senderName ?? '');
    if (探.trim() && gid) {
      const 本群 = String(gf?.content ?? '');
      const now = Date.now();
      const cache = (globalThis.__gpeople ??= {});
      let 全表 = cache.map;
      if (!全表 || now - (cache.at ?? 0) > 30000) {
        全表 = [];
        for (const [g2, f2] of groupFiles) {
          if (g2 === gid || !f2?.content) continue;
          const txt = String(f2.content);
          /* 自动区：`- 名字：描述 <!--u:QQ-->` */
          for (const m of txt.matchAll(/^\s*[-*]\s*([^：:\n]{1,30})[：:]\s*([^\n]*?)\s*<!--u:(\d+)-->/gm)) {
            const 名 = m[1].trim();
            const desc = m[2].replace(/<!--.*?-->/g, '').trim();
            if (名 && desc) 全表.push({ 名, desc });
          }
          /* 手写表格：`| **名字** | 描述 |`（200000001.md 那种） */
          for (const m of txt.matchAll(/^\|\s*\*\*([^*|\n]{1,30})\*\*\s*\|\s*([^|\n]{4,})\|/gm)) {
            const 名 = m[1].trim();
            const desc = m[2].trim();
            if (名 && desc && 名 !== '群友') 全表.push({ 名, desc });
          }
        }
        cache.map = 全表;
        cache.at = now;
      }
      const 捞 = [];
      const seen = new Set();
      for (const p of 全表) {
        if (seen.has(p.名) || 本群.includes(p.名)) continue;
        if (!探.includes(p.名)) continue;
        seen.add(p.名);
        捞.push(`- ${p.名}：${p.desc.slice(0, 200)}`);
        if (捞.length >= 4) break;
      }
      if (捞.length) {
        pushTail(
          [
            '',
            '## 你以前在**别的群**见过这个人（**别当成这个群发生的事**）',
            ...捞,
            '⚠️ **他不在这个群** —— 上面只当"这人是谁"用；',
            '🚫 别拿来说"咱们之前聊过"，也别把别群的事搬过来 ✗',
          ].join('\n'),
        );
      }
      /* ⚠️ 临时诊断（查完改回 debug） */
      log.info(`[跨群补人] gid=${gid} 探=${探.length}字 表=${全表.length} 捞=${捞.length}`);
    }
  } catch (e) {
    log.debug(`[跨群补人] 跳过：${e.message}`);
  }

  // ★★ 2026-09-17（用户要求）：「**在群聊聊天时也调用正在对话的那个人的私聊库**」。
  //    私聊记忆如果已经归到某个群（`observe.scopeFor()` 的规则），上面那份里就有了，
  //    不用重复；只有**纯好友**（`dm:<QQ号>`）才需要在这里额外带上。
  //    ⚠️ **只带当前说话人这一个人**的 —— 不是所有人的
  //    （那既会撑爆提示词，也是隐私问题：A 的私聊记忆不该让 B 看见）。
  const dmId = String(opts.dmUserId ?? '').trim();
  const dmKey = dmId ? `dm:${dmId}` : '';
  if (dmKey && dmKey !== gid && !skipGroups) {
    const dm = groupFiles.get(dmKey);
    /* ⚠️⚠️ 2026-11-07 挪到"会变的那一队"（用户：「刚才发了」之后实测的）——
     *   **这段是跟着说话人变的**：同一个人在群里说 vs 下一个人说，带的是不同人的私聊记忆
     *   （实测同一群 3 分钟里这块从 105045 字变成 112509 字，差 7464 字）。
     *   而它原来排在 `chosen` 人设后面、又在"这个群自己的资料"之前 ⇒
     *   一换人，后面那一大坨全跟着冷掉 ✗
     *   ⇒ 交给 `pushTail`：`split` 模式下归到 `volatile`，由调用方放到提示词最末尾 ✓
     *   ⚠️ 内容一个字没少 —— 说的还是"正在说话那个人"的私聊记忆 ✓ */
    if (dm) {
      (opts.split ? vol : parts).push(['# 【你跟这个人的私聊记忆】', '', dm.content].join('\n'));
    }
  }

  /* ⚠️⚠️⚠️ 2026-11-07 加（用户选了方案 B，并且追问了两次「不是说改了拼的顺序吗」）——
   *
   * ## 为什么要拆
   *   这条提示词里**每轮都在变**的有四样：挑出来的知识库文件、`learned`（按当前
   *   那句话挑条目）、`presence`（此刻在干什么/精力/心情）、`shortMemory`（48h 内的
   *   新鲜事）。它们原来**全排在人设前面/中间** ⇒ 提示词前缀每轮都不一样 ⇒
   *   DeepSeek 的上下文缓存整段作废（实测缓存命中只有 39~40%，而夜里能到 95%）。
   *
   * ## 拆法
   *   `opts.split = true` 时返回 `{ main, volatile }`：
   *     · `main`     = 资料主体（人设 + 挑出来的文件 + 这个群的资料 + 私聊记忆）
   *                    —— 这些按群缓存后**稳定**，放**前面** ✓
   *     · `volatile` = `learned` + `presence` + `shortMemory`
   *                    —— 每轮都可能变，由调用方放到**提示词最末尾** ✓
   *   ⚠️ 不传 `split` 时**行为和以前一字不差**（返回字符串）—— 别的调用方
   *      （B站评论、界面预览）一个字都不用改 ✓
   */
  // ⚠️ `vol` / `pushTail` 已挪到函数开头声明（这个 const 有暂时性死区，不能放这儿）

  // ⚠️ 2026-09-17：`learnedText(text)` 现在**按需挑条目**（原来无条件全带 12.4K）。
  //    传 `opts.text` 才会挑；不传（界面预览那种）仍然全带。
  const learned = skipLearned ? '' : learnedText(opts.text ?? '');
  if (learned) {
    pushTail(
      [
        '# 【最高优先级】群主后来补充/更正的知识',
        '',
        '以下内容是群主（服务器负责人）后续亲自教给你的，**与上面知识库冲突时，一律以下面为准**。',
        '如果上面写的是旧说法，直接按下面回答，不要说"知识库里没写"，也不要把两套说法都讲给群友。',
        '',
        learned,
      ].join('\n'),
    );
  }
  // ⚠️ 2026-11-27：**最近写的日记**（`src/diary.js` 每天夜里写一篇，只给她自己看）。
  //    为什么带进提示词：不带的话她根本不知道自己昨天写过什么，日记就只是躺在文件夹里的一堆字。
  //    ⚠️ 只带**最近 3 天**（用户：「日记可以多写一点字数，每次只拼 3 天的日记进模型就行了」）——
  //    单篇写长一点没关系，但天数不能放大：这段每轮都注入，多一天就是每轮多付一份 prefill。
  //    ⚠️ 放在 kTail（每轮会变的那一段）里，不碰静态前缀 ⇒ 不影响缓存 ✓
  try {
    const ds = recentDiaries(3);
    if (ds.length) {
      const newest = ds[0].date;
      const oldest = ds[ds.length - 1].date;
      pushTail(
        [
          '# 你最近写的日记（你自己写的，不是别人跟你说的）',
          '',
          ds.length === 1
            ? `这是你 ${newest} 那天写的。`
            : `这是你最近 ${ds.length} 天写的（${oldest} ~ ${newest}，新的在前）。`,
          '可以照着它想起自己这几天在过什么日子；',
          '但**别把日记原样念出来**，也别跟人提「我写了日记」—— 有人问起近况才用它。',
          '',
          ds.map((d) => `## ${d.date}\n${d.text.slice(0, 700)}`).join('\n\n'),
        ].join('\n'),
      );
    }
  } catch (e) {
    log.debug(`拼日记失败（忽略）：${e.message}`);
  }
  /* ⚠️⚠️ 2026-10-22：**短期共享记忆**（用户要求）
   *   「建立一个新短期记忆**共享**知识库：最近发了哪些视频、B站收到了什么评论回复、
   *     QQ 这边最近发生了什么事；都标时间、都是总结、只留 48 小时」
   *   ⇒ 挂在这里是因为 `knowledgeText()` 是**所有聊天提示词的唯一拼装点**，
   *     而 B站评论回复那边（`tools/bili-comment-bot.mjs`）读的是**同一份**
   *     `src/short-memory.js` ⇒ 这就是"共享" ✓
   *   ⚠️ 空的就**什么都不加**（别塞"暂无"，模型会到处复述）
   */
  try {
  /* ⚠️ 2026-10-22：**此刻的状态**（在干什么 / 精力 / 心情）
   *   用户要求「QQ 和 B站两边状态要一致」⇒ 和 B站评论回复读同一份（bili-presence.js）
   *   ⚠️ 人设里那张「你一天怎么过的」时间表是**大致规律**，这个是**此刻的真实状态** ——
   *      冲突时以这个为准（比如时间表说"晚上在家"，但状态说"在弄晚饭" ⇒ 按后者说） */
  try {
    const pres = presence.block();
    if (pres) pushTail(pres);
  } catch (e) {
    log.debug(`状态机拼进提示词失败（不影响聊天）：${e.message}`);
  }

    const sm = shortMemory.block({ maxChars: 900 });
    if (sm) pushTail(sm);
  } catch (e) {
    log.debug(`短期记忆拼进提示词失败（不影响聊天）：${e.message}`);
  }

  /* ⚠️⚠️ 2026-11-07 加（用户：「现在 bot 说话语气还是能看出来是 ai，
   *    能不能加一个学习系统，不断学习人类的发言特征」）——
   *
   *   这是**纯统计**的一段：算这个群最近 300 条**真人发言**的平均字数、
   *   短句比例、带不带句号、语气词、图片占比，然后只把**数字**写成一句话给她。
   *   🚫 一句群友原话都不给（给了她就会照着念 —— 违反"不许让她复读"那条铁律）✗
   *   ⚠️ 放进 `pushTail`（= 提示词最末尾），因为它每 30 分钟会变，
   *      放前面会把整个前缀缓存毁掉 ✓
   *   ⚠️ 开关：`chat.speechStyle: false` 关掉 ✓
   */
  try {
    const ss = speechStyle.block(gid);
    if (ss) pushTail(ss);
  } catch (e) {
    log.debug(`说话特征拼进提示词失败（不影响聊天）：${e.message}`);
  }
  // ⚠️ 2026-11-07：`opts.split` ⇒ 拆成两段交给调用方（前面稳定的 / 末尾每轮变的）
  if (opts.split) {
    return { main: parts.join('\n\n---\n\n'), volatile: vol.join('\n\n---\n\n') };
  }
  return parts.join('\n\n---\n\n');
}

export function knowledgeStats() {
  const learned = listEntries();
  const groupNames = [...groupFiles.values()].map((g) => g.name);
  return {
    files: files.length + 1 + groupNames.length,
    /** ⚠️ 这些是"数据文件"，**不进聊天提示词**（给界面显示用） */
    dataFiles: skippedData.slice(),
    names: [...files.map((f) => f.name), ...groupNames, LEARNED],
    /** 群资料库：群号列表 + 每个群的字符数（界面要显示"哪些群有自己的一份"） */
    groupFiles: [...groupFiles.entries()].map(([gid, g]) => ({ groupId: gid, name: g.name, chars: g.content.length })),
    /* ⚠️ 2026-11-27 加（记忆页「容量面板」）：**每个知识库文件各多少字** ——
     *   界面要按分类画比例条，只知道总数没法看比例 ✓ */
    fileSizes: files.map((f) => ({ name: f.name, chars: f.content.length })),
    chars:
      files.reduce((n, f) => n + f.content.length, 0) +
      [...groupFiles.values()].reduce((n, g) => n + g.content.length, 0),
    learnedEntries: learned.length,
    learnedTopics: learned.map((e) => e.title),
    loadedAt,
  };
}

// 注意：knowledgeText(opts) 的定义在上面（跟 selectFor 放一起），
// 这里不要再定义一遍 —— 重复定义会让 export 指向后一个，按需加载就失效了。
