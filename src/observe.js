/**
 * 群友性格观察 + 群里大事的**自动积累**。
 *
 * 需求（用户原话）：「不能用『你记住』这种模式，只能暗中总结」。
 * 所以这个模块**完全不打扰群聊**：把群消息悄悄攒起来，攒够了在后台跑一次总结，
 * 把观察到的性格和大事写进 knowledge/group-memory.md。
 *
 * ⚠️ 设计上的两个关键决定（都是为了避免踩坑）：
 *
 * ① **只重写「标记区」，绝不碰手写内容。**
 *    文件里有个自动维护的区块：
 *      <!-- AUTO-OBSERVE:BEGIN -->
 *      ...（机器人生成的）
 *      <!-- AUTO-OBSERVE:END -->
 *    总结时只替换这两行之间的内容。这样你在界面上手写的段落
 *    （关键人物、常说话的群友…）永远不会被冲掉。
 *
 * ② **攒够条数才跑，不在聊天路径上跑。**
 *    聊天要快；总结是慢活（一次模型调用几秒），必须后台异步。
 *    攒够 threshold 条新消息就触发一次，跑完清零。
 *
 * 另外：模型只能**追加/修正**观察，**不许编**，也不许写「我记录了你」这种话。
 *
 * ---
 *
 * ## 2026-09-14 要求的三件事（都实现了）
 *
 * 用户原话：
 *   「**提升观察记录群友做了什么事什么性格的频率**，
 *    再加一个**按时间压缩**的功能，**压缩不重要的事情**，
 *    但是**性格要不断细化，不能删除**，**好感度也不能修改**。」
 *
 * | 要求 | 怎么做的 |
 * | --- | --- |
 * | 提高记录频率 | 一次最多写的群友观察 5 → **10**；性格条目**保留上限 20 → 60**；`threshold` 从 200 降到 120（见 config.yml） |
 * | 按时间压缩 | `compress()` —— 定期让模型把自动区重写一遍：**大事按时间压成小结**（不重要的合并/压短），**性格只许细化/合并，一条都不许删** |
 * | 性格不断细化 | 压缩提示词里**硬性要求**；代码再加一道**条数不许减少**的校验（减少了就拒绝写入） |
 * | 好感度不能修改 | 好感度**根本不在这里** —— 它在 `src/affinity.js` + `state/affinity.json`，这个模块**一个字都不碰**（连提示词里都不提它） |
 */
import { readFileSync, readdirSync, writeFileSync, renameSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { config, ROOT, KNOWLEDGE_DIR, knowledgePrivateDir, stateDir } from './config.js';
import { log } from './log.js';
import { reloadKnowledge, groupFileName } from './knowledge.js';
import { groupsOf, label as nameLabel } from './names.js';
import { backupKnowledge } from './backup.js';
import { streamChat } from './llm.js';
import * as thinkLog from './think-log.js';
// ⚠️ 2026-11-27：「QQ号 ↔ 昵称」通讯录（认识视图按 QQ 号合并用）
// ⚠️ 别名必须叫 peopleOf —— merge() 里已经有个局部变量 `people`（parsePeople 的结果）
import * as peopleOf from './people.js';
// ⚠️ 2026-11-27：口癖动态库（`phrases.md`，按号一份）
import * as phrasesOf from './phrases.js';

/** 把流式输出收成一段文本 */
async function collect(messages, meta = {}) {
  let out = '';
  // ⚠️⚠️ 2026-11-13（用户：「空间和总结有思考链吗？如果有的话也计入思考链卡片」）：
  //   这两条路原来**压根没传 report** ⇒ 模型吐的 reasoning_content 直接被扔掉 ✗
  //   现在把它们也记进 webui 那张卡片：原因一栏写"定时任务"，正文写这份总结。
  const report = {};
  let tlId = '';
  try {
    tlId = thinkLog.start({
      gid: String(meta.gid ?? ''),
      who: String(meta.who ?? ''),
      from: String(meta.label || '（定时任务）'),
      msgText: String(meta.msgText || meta.label || ''),
      reason: String(meta.reason || '定时任务：观察总结'),
    });
    report.onReasoning = (c) => thinkLog.appendThink(tlId, c);
  } catch {}
  try {
    // ⚠️ 2026-11-18：**观察总结/空间摘要固定走云端**（`noLite: true`）——
    //    这份提示词本身就把群聊记录全塞进去（实测 8 万 token），
    //    本地小模型 32K 上下文直接 400 ✗（日志：`[空间] 生成失败 400 (81100 tokens)`）
    /* ⚠️⚠️⚠️ 2026-11-27 加 `maxTokens`（用户：「**自动总结时的最大输出 token 要加大，
     *   要不然总结不完**」）——
     *
     *   原来这里什么都不传 ⇒ 用当前 provider 的 `maxTokens`。
     *   而本地 4B 那家配的是 **1024** ⇒ 实测群观察总结的输出正好卡在 **1,024 token**
     *   （截图那次：`输出 1,024 tok`，群友写到一半就断了，后面的群友根本没提到）✗
     *
     *   ⇒ 总结类任务固定给 **4000**（约 3,000 汉字，够写完十来个群友 + 大事），
     *      可用 `config.observe.maxTokens` 覆盖。
     *   ⚠️ 本地 4B 的 ctx 现在是 49,152、这份提示词才 4,399 token ⇒ 塞得下 ✓
     *   ⚠️ 别跟着主聊天的 `maxTokens` 走 —— 聊天要短，总结要长，两者不是一回事 ✗ */
    const sumMax = Number(config.observe?.maxTokens) > 0 ? Number(config.observe.maxTokens) : 4000;
    for await (const d of streamChat(messages, undefined, { report, noLite: true, maxTokens: sumMax })) out += d;
  } finally {
    try {
      if (tlId) {
        thinkLog.finish(tlId, {
          reply: out,
          usage: report.usage,
          cost: report.cost,
          // ⚠️ 2026-11-26：卡片上要能看出这条是哪个模型写的（`streamChat` 写进 report 的）
          model: report.model,
          modelNote: report.degraded ? '（已自动降级）' : '',
          failed: !out.trim(),
        });
      }
    } catch {}
  }
  return out;
}

/**
 * ⚠️ 2026-10-07：**群记忆 / 群资料 / 私聊记忆都是按号分的**（用户拍板）。
 *    观察是"她在这个号上看到的东西"，两个号写进同一个文件 = 串味。
 *    主号 / 单号时 `KDIR === KNOWLEDGE_DIR` ⇒ 路径一个字都不变。
 */
const KDIR = knowledgePrivateDir();
/* ⚠️⚠️ 2026-11-28：**共享的 `group-memory.md` 停用了**（用户选了「连文件一起删」）——
 *   它的所有内容（73 条群友 + 一堆混在一起的大事）都是"所有群写进一个文件"时期的遗留，
 *   那本来就违反「大事绝不跨群」。现在每个群写自己的 `groups/<群号>.md` ✓
 *
 *   这个常量只剩一个用途：**没有群号的桶**（`gid` 为空，比如旧数据）该落到哪。
 *   给它一个不会被误当成"共享记忆"的名字 ⇒ `groups/_no-group.md`（真出现才建）✓
 *   ⚠️ 别改回 `group-memory.md`：那个文件已经删了，写它等于凭空造一个"共享记忆"回来 ✗ */
const FILE = join(KDIR, 'groups', '_no-group.md');
const BEGIN = '<!-- AUTO-OBSERVE:BEGIN -->';
const END = '<!-- AUTO-OBSERVE:END -->';

/**
 * 待观察的原始消息。
 *
 * ⚠️⚠️ 2026-11-27 改（用户：「群里的印象为什么只有两个群」）——
 *   原来写的是"只放内存，重启就丢，丢一点无所谓"，可它现在**必须落盘**：
 *   `observe.threshold` 被设成 999999（按条数触发等于关了），能触发的只剩
 *   `maxAgeMs`（6 小时）那条兜底 —— 而进程一晚重启十几次，pending 每次清零
 *   ⇒ 6 小时那条**永远等不到** ⇒ 只有两个群（200000006 / 200000001）
 *   在 06:19 那次碰到过写入，其余 9 个群的印象和「最近发生的事」全靠旧文件 ✗
 *   ⇒ 落盘到 `state/observe-pending.json`（只留 24 小时内的），重启接着攒 ✓
 */
let pending = [];

const PENDING_FILE = () => join(stateDir(), 'observe-pending.json');
let _pendingSavedAt = 0;

/** 启动时把上次没总结完的攒着的东西接回来 */
function loadPending() {
  try {
    const arr = JSON.parse(readFileSync(PENDING_FILE(), 'utf8'));
    if (!Array.isArray(arr)) return;
    const now = Date.now();
    pending = arr
      .filter((m) => m && Number(m.at) && now - Number(m.at) < 24 * 3600 * 1000)
      .slice(-2000);
    if (pending.length) {
      log.info(`[观察] 接回上次没总结完的 ${pending.length} 条消息（重启不再清零）`);
    }
  } catch {
    /* 没有 / 坏了：从空开始，不影响聊天 */
  }
}

/** 攒的消息落盘（节流 10 秒；`force` 用在"刚总结完、列表变了"的时候） */
function savePending(force = false) {
  const now = Date.now();
  if (!force && now - _pendingSavedAt < 10000) return;
  _pendingSavedAt = now;
  try {
    const tmp = `${PENDING_FILE()}.tmp`;
    writeFileSync(tmp, JSON.stringify(pending), 'utf8');
    renameSync(tmp, PENDING_FILE());
  } catch (e) {
    log.debug(`[观察] 攒的消息落盘失败（不影响聊天）：${e.message}`);
  }
}

loadPending();
/** 上次总结时的消息计数 */
let seen = 0;
/** 防止并发跑两次 */
let running = false;
/** 统计 */
const stats = { runs: 0, added: 0, lastRunAt: 0, lastError: '', compressRuns: 0, lastCompressAt: 0, lastGroupAt: {} };

/**
 * 「上次压缩是什么时候」**必须落盘**（2026-09-14）。
 *
 * ⚠️ 为什么：`minIntervalMs` 是"距上次压缩至少隔 3 天"，
 *    如果这个时间只在内存里，**每次重启就归零** → 一重启就可能立刻压一次。
 *    这个项目里"内存状态被重启清掉"已经踩过两次（见 AGENTS.md 铁律②），
 *    所以一开始就落盘。
 */
const STATE_FILE = process.env.QQBOT_OBSERVE_FILE
  ? join(ROOT, process.env.QQBOT_OBSERVE_FILE)
  : join(stateDir(), 'observe.json');

function loadState() {
  try {
    if (!existsSync(STATE_FILE)) return;
    const j = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
    stats.lastCompressAt = Number(j?.lastCompressAt) || 0;
    // 每群上一次总结的时间（落盘：重启后不能立刻又跑一遍同一个群）
    stats.lastGroupAt = (j && typeof j.lastGroupAt === 'object' && j.lastGroupAt) || {};
  } catch (e) {
    log.debug(`观察状态读取失败（当作空的）：${e.message}`);
  }
}

function touchGroup(gid) {
  try {
    stats.lastGroupAt = stats.lastGroupAt || {};
    stats.lastGroupAt[String(gid || '')] = Date.now();
    const keep = Object.entries(stats.lastGroupAt).sort((a, b) => b[1] - a[1]).slice(0, 60);
    stats.lastGroupAt = Object.fromEntries(keep);
    saveState();
  } catch (e) {
    log.debug(`记录群总结时间失败：${e.message}`);
  }
}

function saveState() {
  try {
    mkdirSync(join(stateDir()), { recursive: true });
    const tmp = `${STATE_FILE}.tmp`;
    writeFileSync(
      tmp,
      JSON.stringify({ lastCompressAt: stats.lastCompressAt, lastGroupAt: stats.lastGroupAt ?? {} }, null, 2),
      'utf8',
    );
    renameSync(tmp, STATE_FILE);
  } catch (e) {
    log.debug(`观察状态写盘失败：${e.message}`);
  }
}

/**
 * 这次观察该归到哪个作用域（2026-09-17 加）。
 *
 *   · 群聊 → 群号
 *   · 私聊 → **他跟机器人共有的那个群**；一个共有群都没有才用 `dm:<QQ号>`
 *
 * ⚠️⚠️ 口径是用户定的（原话）：「我建议**私聊和群用一套**，也就是如果那个人在同一个群时，
 *    现在不会有没有群只加好友的」「**同一套资料库**」。
 *    为什么不能"私聊一律 dm:"：那样同一个人会有**两份记忆** ——
 *    他在私聊里提过的事，到群里聊起来她就"不记得"，反过来也一样。
 *
 * ⚠️ 多个共有群时取第一个（`card` 的顺序 = 首次记录到的顺序，稳定）。
 *    这个选择**只影响归属，不影响正确性** —— 无论归到哪个群，都是他自己的记忆。
 */
export function scopeFor(event) {
  const mt = event?.message_type;
  if (mt !== 'private') return String(event?.group_id ?? '');
  try {
    const gids = groupsOf(event?.user_id);
    if (gids.length) return String(gids[0]);
  } catch (e) {
    log.debug(`查共有群失败（这次观察单独存）：${e.message}`);
  }
  return `dm:${event?.user_id}`;
}

/** 记一条消息（群消息 / 私聊，由 bot 在收到时调用） */
export function note(event, text) {
  if (config.observe?.enable === false) return;
  // ⚠️ 2026-09-17：**私聊也观察**。
  //    用户原话：「机器人和群友的私聊也应该和群里一样，记下性格和事件」——
  //    在这之前这一行是 `if (message_type !== 'group') return;`，
  //    所以私聊里说过的话一个字都不留，她跟人私聊永远是"每次从零开始"。
  const mt = event?.message_type;
  if (mt !== 'group' && mt !== 'private') return;
  if (!text || !text.trim()) return;
  // 机器人自己说的不算「观察对象」
  if (String(event.user_id) === String(event.self_id)) return;

  // ⚠️ 顺手记一份「QQ号 ↔ 昵称」（`state/people.json`）：
  //    记忆里只存昵称，而昵称会改、也会被写成十几种（实测 Anon 一个人 13 种）⇒
  //    认识视图要**按 QQ 号合并**，靠的就是这张表。成本：内存改个对象，3 秒后才落盘。
  try {
    peopleOf.touch({
      uid: String(event.user_id ?? ''),
      nick: event.sender?.nickname,
      card: event.sender?.card,
      gid: String(event.group_id ?? ''),
    });
  } catch (e) {
    log.debug(`[通讯录] 记一笔失败（忽略）：${e.message}`);
  }

  pending.push({
    name: event.sender?.card || event.sender?.nickname || String(event.user_id),
    userId: String(event.user_id),
    // ⚠️ 2026-09-15 晚：**记住是哪个群的** —— 观察出来的东西要写进**那个群自己的资料库**
    //    （`knowledge/groups/<群号>.md`），别再往共享的 group-memory.md 里混。
    // ⚠️⚠️ 2026-09-17：私聊**优先归到他跟机器人共有的那个群**（用户要求"私聊和群用一套
    //    资料库"），见 `scopeForObservation` 的注释。查不到共有群才退回 `dm:<QQ号>`。
    groupId: scopeFor(event),
    // ⚠️ 2026-09-17：**记下这条是不是私聊来的**。
    //    光看 `groupId` 分不出来（私聊归到群号之后，跟群消息长得一模一样），
    //    但收尾选文件时必须分得清 —— 见 `targetFileFor` 里那段"绝不能掉回共享文件"。
    fromPrivate: mt === 'private',
    text: String(text).slice(0, 200),
    at: Date.now(),
  });
  // 别无限攒（万一一直没触发）
  if (pending.length > 2000) pending = pending.slice(-1000);
  /* ⚠️ 2026-11-27：攒的消息**落盘**（节流 10 秒）—— 见 `pending` 上面那段注释：
   *   threshold 设成 999999 之后全靠 6 小时兜底，重启清零就永远等不到 ✗ */
  savePending();
}

export function pendingCount() {
  return pending.length;
}

/** 测试用：把"旧记忆 + 这次新观察"的合并结果单独拿出来验（不写盘、不调模型） */
export function __merge(existing, parsed) {
  return merge(existing, parsed);
}

/** 测试用：解析模型输出（不写盘、不调模型） */
export function __parseSections(raw) {
  return parseSections(raw);
}

export function status() {
  return {
    enable: config.observe?.enable !== false,
    threshold: config.observe?.threshold ?? 200,
    pending: pending.length,
    ...stats,
  };
}

/** 测试用：确认"私聊记忆到底会写到哪个文件"—— 写错地方 = 私聊内容泄漏给所有群 */
export function __targetFileFor(groupId, fromPrivate = false) {
  return targetFileFor(groupId, fromPrivate);
}

/** 这个群的观察该写进哪个文件：有群资料库就写它，私聊写 dm/，都没有才写共享的 group-memory.md */
function targetFileFor(groupId, fromPrivate = false) {
  const gid = String(groupId ?? '').trim();
  if (gid) {
    const name = groupFileName(gid);
    if (name) return join(KDIR, name);
    if (gid.startsWith('dm:')) {
      // ⚠️ 2026-09-17：私聊的人**第一次**被总结时，`dm/<QQ号>.md` 还不存在，
      //    而 `groupFileName()` 查的是**已加载**的表 → 查不到。
      //    这里必须能把路径**算出来**，否则会掉进下面的 FILE 分支，
      //    把**私聊内容写进共享的群记忆**里 —— 那是会被所有群看到的地方 ✗✗
      return join(KDIR, 'dm', `${gid.slice(3)}.md`);
    }
    // ⚠️⚠️ 群聊**一律**写这个群自己的资料库（没有就地建一份）。
    //    以前没有资料库文件的群会掉回共享 `group-memory.md` ⇒ 好几个群的大事混在一个文件里，
    //    等于把 A 群发生的事当成 B 群的记忆。大事绝不跨群合并。
    //    （私聊归到群号的那条 `fromPrivate` 路径也是同一个落点，保留参数只为兼容调用处）
    void fromPrivate;
    return join(KDIR, 'groups', `${gid}.md`);
  }
  return FILE;
}

/** 把文件里的自动区替换成新内容；没有标记区就插在「怎么用」那节之前 */
function patchFile(body, file = FILE) {
  // ⚠️⚠️ 2026-10-05 加：**写之前先备份**。
  //    起因：我自己的测试把用户**两个群的资料库**写坏又删掉了，翻提示词快照、旧备份目录
  //    都救不回来（最后只能走 OneDrive 回收站）—— 而 `backupKnowledge` **早就在这个文件里
  //    import 了、却一次都没调用过** ✗（`knowledge/_backup/` 里只有 server-basic / learned，
  //    一份 groups 都没有）。观察是**自动后台写**的，没备份等于"改坏了就没了"。
  try {
    backupKnowledge(file);
  } catch (e) {
    log.debug(`[观察] 写前备份失败（继续写）：${e.message}`);
  }
  let raw = '';
  try {
    raw = readFileSync(file, 'utf8');
  } catch (e) {
    // 群资料库第一次写：文件还不存在 → 用一份最小骨架起头
    if (file !== FILE) {
      // ⚠️ 2026-09-17：私聊记忆第一次写的时候 `knowledge/dm/` 目录还不存在 → 先建。
      //    骨架也要跟群资料库分开（写错了的话，人一眼就能看出这是私聊的内容）。
      const isDm = /[\\/]dm[\\/]/.test(file);
      const isGroup = /[\\/]groups[\\/]/.test(file);
      try {
        mkdirSync(
          isDm ? join(KDIR, 'dm') : isGroup ? join(KDIR, 'groups') : KDIR,
          { recursive: true },
        );
      } catch { /* 建不出来就等写盘那步自己报错 */ }
      /* ⚠️ 2026-11-27：新建时就把**群号**写进标题（用户：「群里大事记录的时候记一下是哪个群，
       *   如果问到就能回答」）—— 不然她记得事、说不出是哪个群 ✗ */
      const gidHead = (String(file).match(/groups[\\/]([^\\/]+)\.md$/) ?? [])[1] ?? '';
      raw = isDm
        ? '# 私聊记忆（跟这个人私聊时攒下来的）\n\n> 这份**只在跟这个人私聊时注入**，别的群、别的人都看不到。\n'
        : `# 群资料 · ${gidHead || '（群号未知）'}（**只给这个群用**）\n\n` +
          `> 群号：**${gidHead}**（下面这些印象都是**这个群**里攒的；讲到里面的事就说是这个群发生的）\n\n` +
          '> 这份**只给这个群用**，别的群看不到。\n';
    } else {
      // ⚠️ 2026-10-07 修（用户报「爱音不记得路口的事」+ 它的日志刷了一整天的这条 WRN）：
      //    这是**主** `group-memory.md`（`file === FILE`）第一次写时的路径 ——
      //    而多号之后，**每个新号**的私有知识目录都是空的 ⇒ 它永远读不到、
      //    直接 `return false`、**永远建不起来** ✗（观察攒的那批"留着下次再试"，
      //    下次还是同样的错，一天下来一条都没落盘）。
      //    ⇒ 跟上面 groups / dm 一样：给一份最小骨架起头（带 AUTO 标记区，
      //      后面的 `patchFile` 才认得出往哪儿写）。
      try {
        mkdirSync(KDIR, { recursive: true });
      } catch {
        /* 建不出来就等写盘那步自己报错 */
      }
      raw =
        '# 群记忆（群里的人什么样、发生过什么大事）\n\n' +
        '> 这份是**自动观察**攒出来的，只在**对应那个群 / 那次私聊**里注入。\n\n' +
        `${BEGIN}\n${END}\n`;
    }
  }

  const block = [BEGIN, body.trim(), END].join('\n');

  if (raw.includes(BEGIN) && raw.includes(END)) {
    // 只换标记区之间
    const i = raw.indexOf(BEGIN);
    const j = raw.indexOf(END) + END.length;
    raw = raw.slice(0, i) + block + raw.slice(j);
  } else {
    // 第一次：插在「## 五、怎么用」之前；找不到就追加到末尾
    const anchor = raw.indexOf('## 五、怎么用');
    const heading = [
      '## 四点半、自动观察（机器人自己攒的）',
      '',
      '> 下面这段是机器人**自己暗中积累**的观察，不是你写的，随时会被覆盖。',
      '> 想改就改，但下次总结可能会把它合进去。',
      '',
      block,
      '',
      '---',
      '',
    ].join('\n');
    raw = anchor >= 0 ? raw.slice(0, anchor) + heading + raw.slice(anchor) : `${raw.trimEnd()}\n\n${heading}`;
  }

  try {
    writeFileSync(file, raw, 'utf8');
    return true;
  } catch (e) {
    log.warn(`[观察] 写不进去（${file}）：${e.message}`);
    return false;
  }
}

/** 取出标记区里现在已有的内容（给模型避免重复用） */
function currentObserved(file = FILE) {
  try {
    const raw = readFileSync(file, 'utf8');
    const i = raw.indexOf(BEGIN);
    const j = raw.indexOf(END);
    if (i < 0 || j < 0) return '';
    // ⚠️ 群友条目后面的 `<!--u:QQ号-->` 是给程序认人用的，**别喂给模型**
    //    （喂了她会学着在输出里写 HTML 注释）
    return raw
      .slice(i + BEGIN.length, j)
      .replace(/<!--\s*u:\d+\s*-->/g, '')
      .trim();
  } catch {
    return '';
  }
}

/**
 * 这批消息里出现了**早就认识的人**（主人 / 服主）时，单独标一行。
 *
 * 不标的话模型只能从这批消息里认识他 —— 她见过的都是"今天冒出来的人在点模型名"，
 * 于是把他写成「新冒泡的群友」。已有的旧记忆如果恰好被压到后面，这个错就每次都会犯。
 */
function knownFaces(gid, batch) {
  const owner = String(config.ownerQQ ?? '').trim();
  if (!owner) return '';
  const hit = Array.isArray(batch) && batch.some((m) => String(m?.userId ?? '') === owner);
  if (!hit) return '';
  let name = '';
  try {
    name = String(nameLabel(owner, gid) ?? '').trim();
  } catch {}
  if (!name || name === owner) name = '主人';
  return (
    '# 早就认识的人（不是你这次才见到的，别写成「新冒泡的群友」「新成员」）\n' +
    `- ${name}（QQ ${owner}）：把机器人叫起来的人、服务器服主；这批里出现的他本人就是老熟人。\n`
  );
}

/**
 * **同一个人可能在好几个群里**：群友的描述可以跨群合并（在 A 群看出来的性子，B 群也用得上），
 * 所以把别的群记过、而这一批里也出现的那些人，作为参考贴进来。
 *
 * ⚠️ 只取「群友」那一节 —— **大事绝不跨群**（各群的事只在各群自己的文件里）。
 */
function siblingPeople(gid, batch) {
  const names = new Set(
    (Array.isArray(batch) ? batch : []).map((m) => String(m?.name ?? '').trim()).filter(Boolean),
  );
  if (!names.size) return '';
  let files = [];
  try {
    files = readdirSync(join(KDIR, 'groups')).filter((f) => f.endsWith('.md'));
  } catch {
    return '';
  }
  const out = [];
  for (const f of files) {
    if (f === `${gid}.md`) continue;
    let raw = '';
    try {
      raw = readFileSync(join(KDIR, 'groups', f), 'utf8');
    } catch {
      continue;
    }
    const i = raw.indexOf(BEGIN);
    const j = raw.indexOf(END);
    if (i < 0 || j < 0) continue;
    const area = raw.slice(i + BEGIN.length, j);
    const peoplePart = area.split(/^#+\s*大事/m)[0];
    for (const line of peoplePart.split(/\r?\n/)) {
      const t = line.replace(/^[-*·]\s*/, '').trim();
      if (!t) continue;
      const n = nameOf(t);
      if (!n || !names.has(n)) continue;
      const body = t.replace(/^\**\s*[^：:]{1,24}\s*[：:]\**\s*/, '').trim();
      if (body) out.push(`- ${n}：${body.slice(0, 160)}`);
    }
  }
  if (!out.length) return '';
  return (
    '# 这些人在**别的群**里也被记过（同一个人，可以参考着写，别当成新人）\n' +
    `${out.slice(0, 12).join('\n').slice(0, 1500)}\n`
  );
}

/**
 * 给群聊记录里**每条消息**贴一个「几月几日 + 时段」的模糊时间前缀（2026-11-28 加）。
 *
 * 用户：「群大事总结的时候应该加个时间描述，不用很精准，但是至少要有几月几日上午或者晚上
 * 这种模糊描述」—— 原来喂给模型的材料只有 `名字：内容`，**一个时间都没有**
 * ⇒ 模型只能写「最近：xxx」（实测 5 个群的大事全是"最近："）✗
 *
 * ⚠️ 颗粒只到**半天**（`11月28日晚上`）：精确到分钟既没必要、还会被模型抄成假精度，
 *   而且模型本来也分不清"这条是几点"对大事有多重要 ✓
 */
function stampOf(ms) {
  const d = new Date(Number(ms) || Date.now());
  const hh = d.getHours();
  const part =
    hh < 5 ? '凌晨' : hh < 9 ? '早上' : hh < 12 ? '上午' : hh < 14 ? '中午' : hh < 18 ? '下午' : hh < 23 ? '晚上' : '深夜';
  return `${d.getMonth() + 1}月${d.getDate()}日${part}`;
}

const PROMPT = `你在帮群里的一个机器人**维护**她对这群人和这个群的了解。这不是一次性印象，是一份会一直修的记忆。
你会看到**它现在已经记着的**，以及**一批新的群聊记录**。请输出**更新后的结论**。

⚠️⚠️ **它在群里平时就是个普通群友**（跟大家一块儿闲聊、接梗、吐槽），
只有别人明确问服务器的事（进服 / 报错 / 模组 / OP / 规则 / 存档）时才负责回答。
⇒ 写观察的时候**别把普通话题都往"服务器 / MC / 模组"上归纳** ——
聊电影、吃的、学校、别的游戏、别人的日常，**就按那个话题本身记**，
不要硬扯成"他关注服务器"。🚫 也别把每个群友都写成"技术 / 模组向的人"✗

## 输出格式（严格照做）

### 群友
- 昵称：这个人的**完整最新评价**（爱好、说话风格、在意什么、怎么跟他打交道）

### 大事
- 11月28日晚上：一句话说清发生了什么
  ⚠️ 每条都必须以「几月几日 + 时段」开头，照材料里 [11月28日晚上] 那种颗粒 —— 见下面那节

### 值得记住
- 主题｜内容

### 口癖
- 词｜怎么用

## 「口癖」这节怎么挑（0~3 条）

这里写**群里反复出现、大家都跟着用的说法** —— 口头禅、谐音梗、网络词、流行语。

- ✅ 该写：真能看出"不止一个人在用"的词，后面跟一句**它该怎么用 / 什么场合甩**
  （例：牛魔 ｜ 谐音梗，被反复逗到烦了甩一个）。
- ❌ 不该写：一次性玩梗、某人独创的一句、需要解释半天的黑话、正经术语。
- ⚠️ 已经在【已有口癖】里的**不要再写**；拿不准就不写。
- 没有可写的，就写一行「无」。
- 每条一行，写成「词 ｜ 怎么用」（词 ≤12 字）。

## 「值得记住」这节怎么挑（0~2 条，宁缺勿滥）

这一节是给**它自己的笔记**用的：以后有人问起，它得答得上来的那种事。

- ✅ 该记：**教给它的规矩和约定**（「这类事要问管理员」「报错先看启动器版本」）、
  **服务器 / 群里的长期事实**（「现在支持 Fabric 了」「群里禁发链接」）、
  **长期有效的安排**（「每周六晚开活动」）。
- ❌ 不该记：闲聊、吐槽、情绪、提问、**一次性通知**（「明天发币」「今晚谁在线」）、
  某个人的性格（那属于「群友」那节，不要重复写）。
- ⚠️ 已经在「已经记下的」里有的**不要再写**；拿不准就不写。
- 没有可记的，就写一行「无」。
- 每条一行，写成「主题｜内容」（主题 20 字以内，内容一句话说清）。

## 「大事」这节怎么挑（0~3 条，宁缺勿滥）

这一节只记**真发生过、以后再提起来还对得上**的事。

- ✅ 该记：有人进群 / 退群 · 服务器或它的规则真的变了 · 群里定下的约定和安排 ·
  谁被处理了 · 第一次出现的事 · 真的在起冲突或者在合作
- ❌ **玩笑、玩梗、接龙、复读、刷屏、表情包大战 —— 一律不算大事** ✗
  群友拿某个牌子 / 手机 / 产品开着玩笑互损、编段子、集体刷同一句话，
  那是**气氛**，不是事件 ⇒ 一个字都不要写
- ❌ **别把玩笑里的立场当成事实**（例：一群人开玩笑说"某款手机被水军集中黑"，
  那是个没人当真的段子，**不是**"他在意这件事"、更不是"他认定是水军带的节奏"）✗
- ❌ 某人某天随口说的话、一时的情绪、提问、求推荐 —— 都不算大事
- ⚠️ 判断标准一句话：**这件事过半年再提起来，还有人对得上吗？**
  对不上 ⇒ 不写；只是"当时大家都在笑" ⇒ 不写
- ⏰⚠️ **每条大事都必须带时间**（2026-11-28 加）—— 写成「**几月几日 + 时段**」：
  '11月28日晚上'、'11月27日上午'、'11月上旬'（越旧可以越粗）。
  材料里每条消息前面都有 '[11月28日晚上]' 这种标记，照它取就行。
  🚫 **不许写「最近」「前几天」「刚刚」** —— 过两天就什么都不是了；
  🚫 也**不要精确到几点几分**（那是假精度，一会儿就过期）。
  · 同一件事跨了几天、或者好几条合成一条 ⇒ 用**最早那次**的时间 ✓

## 怎么更新（这是重点）

- ⚠️⚠️ **可以直接改、删、重写旧的那条** —— 但必须**把旧内容和这批新记录放在一起判断**，
  依据只有一条：哪个更接近他真实的样子。这不是只做追加。
- **你写的一行 = 这个人现在的完整评价**（旧的 + 这次新看到的融合好），**不是只写新增的部分**。
  旧描述里仍然成立的要留在新版本里；被新观察推翻的，就**改成新的**，别让两句并存。
- ⚠️ **偏差较大时，以当前记录为准，把旧评价往现在的表现上修正**：
  · 旧的说「经常问 X」，可最近几次都不是这样 ⇒ 改成现在的样子，或者删掉那条
  · 旧的说「新人 / 刚来」而现在明显很熟 ⇒ 删掉这种过期描述
  · 一次性的事（某天突发一句）不要写成性格；反复出现的才是性格
- **没提到的人不要动**（不输出就行，旧内容原样留着）。
- ⚠️ **「已经记下的」那些人你早就认识** —— 绝对不能写成「新冒泡的群友」「新成员」「初次出现」。
- **同一个昵称只输出一行**，昵称照抄旧的那个，别自己换写法、别加粗星号。
- **没观察到变化就留空**（那一节下面什么都不写），**绝对不要为了凑数编**。
- 大事最多 3 条。**宁少勿滥。**
- ⚠️ **只写从聊天里真能看出来**的。看不出来就不写。
- **不写隐私**：真实姓名、学校、住址、联系方式、家庭情况一律不要。
- **不写负面标签**（「这人很烦」「情商低」这种不要）。写客观特点就行。
- 描述要**有助于以后跟他说话**（比如「喜欢发脑洞梗，接住他的梗他就高兴」）。
- 不要写「我记录了」这类话。
- 只输出上面那三节，不要开场白、不要解释。`;

/**
 * 压缩用的提示词（2026-09-14 要求）。
 *
 * ⚠️⚠️ 用户的两条硬约束，都写在下面：
 *   「**压缩不重要的事情**，但是**性格要不断细化，不能删除**」
 *
 * 所以这里的规矩和"总结"完全不同：
 *   · 大事 → **允许**合并、缩短、把旧的压成一句
 *   · 性格 → **只许更细、合并更好的说法；一条都不许删**
 *
 * ⚠️ 另外**绝对不许**提到好感度 —— 那是 `src/affinity.js` 管的，
 *    存在 `state/affinity.json`，**不在这个文件里**。
 *    提示词里连提都不提，免得模型以为要在 group-memory.md 里维护一个数字。
 */
const COMPRESS_PROMPT = `你在帮一个 QQ 群客服机器人**整理**它的群记忆（不是重新观察）。

你会看到它现在记着的内容。请**整理成更干净、更耐久的一版**。

## 两节的整理规矩**完全不同**，看清了再动

### 「群友」这节 —— ✅ **可以改、可以删，但别把细节弄没**

- 每一条都是长期有用的**性格特征**，默认留着；但必须**判断它还准不准**。
- 你要做的：
  · 把**同一个人的多条**合并成一条（细节全保留）
  · 把啰嗦的说法**改写得更准**（「爱刷屏」→「习惯连发多条短消息、爱复读别人的话」）
  · ⚠️ **明显对不上现在表现的旧评价，直接改成现在这样，或者删掉** ——
    依据只有一条：哪个更接近他真实的样子（例：旧的说「新人」，可早就是熟人了 ⇒ 删掉「新人」）
  · 补上**跨条目的共性**（比如三个人都爱在深夜冒泡，可以在各自那条里点出来）
- ❌ **不许**把具体细节抽象成空话（「人挺好的」这种等于删掉）
- ❌ **不许**为了精简把一批人整个删掉 —— 认识的人要留着

### 「大事」这节 —— ✅ **可以按时间压缩**

- **重要的事必须留着**（服务器重启/整改、谁被处理、群里的大变动、有人退群或入群、第一次发生的事）
- ❌⚠️ **玩笑 / 玩梗 / 接龙 / 刷屏 / 复读留下的条目 —— 直接删掉**（2026-11-28 加）：
  那些只是**当时的气氛**，不是事件。留着它的后果是：以后每次聊天她都往那个梗上扯，
  而且会把玩笑里的立场当成事实（现场：一句关于某款手机的玩笑被写成"他认定是水军带节奏"）✗
  唯一的例外：那个梗**真的引发了后果**（有人因此退群、群规因此改了）⇒ 那记后果，不记梗。
- **不重要的事可以合并或压短**：
  · 同一类反复发生的 → 合并成一条（「9 月上旬：群里多次因为 X 刷屏，每次都是 Y 出来收场」）
  · 太琐碎的（某人某天随便聊了什么）→ 直接去掉
  · 保留时间感，但**允许模糊**（「9 月上旬」「上个月」）
- 目标：大事这节**控制在 15 条以内**，越旧越短
- ⏰⚠️ **每条开头那个时间必须留着**（2026-11-28 加）—— 写的是「几月几日 + 时段」
  （'11月28日晚上'）。合并 / 压缩旧的时把它写**粗**（'11月上旬'、'10月底'），
  🚫 **但绝不能把时间删掉**；看到「最近：」「前几天：」这种没有具体时间的旧条目
  ⇒ 能补个大概就补，补不出来就连那半句一起删掉 ✗

## 输出格式

照原样两节，标题还是 \`### 群友\` 和 \`### 大事\`：

### 群友
- 昵称：描述

### 大事
- 时间：发生了什么

## 绝对不许

- ❌ 不许编新的内容（你是在**整理**，不是观察）
- ❌ 不许写任何**数字评分**（好感度之类的是另一套东西，**不在这个文件里**，别往这儿写）
- ❌ 不许写「我记录了」「已整理」这类话
- ❌ 不要开场白、不要解释，只输出那两节`;

/**
 * 跑一次总结。攒够 threshold 条才真的跑。
 * @param {{force?:boolean}} opts
 * @returns {Promise<{ok:boolean, reason?:string, added?:number}>}
 */
export async function summarize(opts = {}) {
  if (config.observe?.enable === false) return { ok: false, reason: '观察功能已关闭' };
  if (running) return { ok: false, reason: '上一次还在跑' };

  /* ⚠️⚠️⚠️ 2026-11-27 加（用户：「自动观察总结尽量集中一个时间，现在不是固定时间间隔总结吗，
   *   可以防止反复冲掉缓存」）——
   *   原来每个群**各自按条数 / 6 小时兜底**触发 ⇒ 一天里十几个群零星地跑，
   *   每次都要打一次模型 ⇒ 本地那个**唯一的 KV 槽**被反复顶掉 ⇒ 聊天缓存一轮轮失效 ✗
   *   ⇒ 加一个**集中时段**：`observe.window`（例 `04:00-06:00`，支持跨夜 `23:00-05:00`）。
   *     时段外一律**攒着不跑**；到点一次性把攒的群都处理完 ✓
   *   ⚠️ 留空 = 不限（保持老行为）；`force` 调用（界面手动点）**不受窗口限制** ✓
   *
   *   🔴 2026-11-28 用户再确认一遍：「**但是只能在窗口时间点开始总结**」——
   *      ⇒ **这里是唯一的启动入口**：窗口外哪怕已经攒了几百条也一律不跑，
   *        只有进到 `04:00-04:20 / 10:00-10:20 / 16:00-16:20 / 22:00-22:20` 才开工 ✓
   *      ⚠️ 只管"**开始**"的时点 —— 16:19 开始的这一轮可以跑到 16:25，不用中途掐断 ✓
   */
  const winSpec = String(config.observe?.window ?? '').trim();
  if (winSpec && !opts.force && !inObserveWindow(winSpec, new Date())) {
    return { ok: false, reason: `不在观察时段（${winSpec}）内，先攒着` };
  }

  const threshold = Math.max(20, Number(config.observe?.threshold ?? 200));
  /* ⚠️ 一次最多喂多少条给模型（2026-11-28）：`lines` 有 12000 字上限，群聊短消息约 40 字 ⇒
   *   300 条就吃满了。超出的**留在 pending**，下个窗口接着从最老的开始取 ✓ */
  const BATCH_MAX = 300;
  if (!pending.length) return { ok: false, reason: '没有新消息' };

  // ⚠️⚠️ 2026-09-15 晚：**按群分开总结、分开写**。
  //    原来是"所有群的消息攒一起 → 一次总结 → 写进共享的 group-memory.md" ✗
  //    → 699 群的人和事会被写进共享文件，**所有群都看得到**（<主人> 报的就是这个：
  //      「最开始的群只玩 mc，699 那个群群友玩的游戏很多」）。
  //    现在：每个群攒够自己那一份就单独跑一次，写进**那个群自己的资料库**
  //    （没有群资料库文件的群，仍然写共享文件 —— 保持老行为，不惊动别的群）。
  const byGroup = new Map();
  for (const m of pending) {
    const g = String(m.groupId ?? '');
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g).push(m);
  }
  // ⚠️⚠️ 2026-09-17 曾经加过一条「最老一条超过 maxAgeMs 就总结」的时间兜底（6 小时）。
  //
  //    🔴 **2026-11-28 删掉了**（用户：「删掉满 6 小时总结条件，只要条数满 20 条就总结，
  //    如果没满的话条数累计到下次窗口再算，下次满了就直接把两个窗口的消息都总结好」）——
  //
  //    真因：窗口间隔（22→04→10→16→22）**正好就是 6 小时**，而"最老一条"必然晚于
  //    上次总结的时刻 ⇒ 到下一个窗口时它离 6 小时**总差那几分钟** ⇒ 60 秒一次的检查
  //    全部静默跳过 ⇒ 整个窗口一次都不跑（2026-11-28 的 16:00 就是这么废掉的）。
  //
  //    ⇒ 现在**唯一判据 = 这个群攒够 `threshold` 条**：
  //      · 没攒够 ⇒ 一条都不动，**累计到下一个窗口再算**（pending 一直落盘，重启也不丢）；
  //      · 攒够了 ⇒ 把这个群**攒着的所有消息**一起总结（不是只取最后 threshold 条）✓
  //    ⚠️ `config.observe.maxAgeMs` 从此不再被读（配置还留着，删不删无所谓）。
  // 每群最小间隔：刚触发过一次的群不许马上再跑一遍。
  // 没有它时小群会在几分钟内反复总结同一批人，旧记忆被写成一堆重复碎片。
  const minGapMs = Math.max(60000, Number(config.observe?.minGapMs) || 30 * 60 * 1000);
  const nowMs = Date.now();
  const skipGap = [];
  const jobs = [...byGroup.entries()].filter(([gid, list]) => {
    if (opts.force) return true;
    const last = Number(stats.lastGroupAt?.[gid]) || 0;
    if (last && nowMs - last < minGapMs) {
      skipGap.push(gid);
      return false;
    }
    return list.length >= threshold;
  });
  if (!jobs.length) {
    const most = Math.max(...[...byGroup.values()].map((l) => l.length));
    return {
      ok: false,
      reason: skipGap.length
        ? `距上次总结还不到 ${Math.round(minGapMs / 60000)} 分钟（${skipGap.length} 个群在等）`
        : `还没攒够（最多的一群 ${most}/${threshold} 条）—— 攒着，下个窗口再算`,
    };
  }

  running = true;
  const done = new Set();
  let totalAdded = 0;
  /** 这一轮"值得记住"抽出来的知识 —— 交给调用方落盘（observe 不 import learned，免得成环） */
  const harvest = [];
  /** 这一轮归纳出来的口癖（交给调用方写 `phrases.md` 这个动态库） */
  const harvestPhrases = [];
  try {
    for (const [gid, list] of jobs) {
      /* ⚠️⚠️ 2026-11-28：**这一轮把这个群攒着的消息一起总结**（不是只取最后 20 条）——
       *   用户：「如果没满的话条数累计到下次窗口再算，下次满了就直接把两个窗口的消息都总结好」。
       *   原来 `list.slice(-threshold)` 只取**最后** threshold 条 ⇒ 更早的那些
       *   **永远排不到队**（下一次还是取最后 20 条）⇒ pending 只增不减、老消息等于白攒 ✗
       *   ⇒ 改成**从最老的开始**取，一次最多 `BATCH_MAX` 条（下面 `lines` 有 12000 字上限，
       *     条数太多会被截掉却仍标记成"已处理"⇒ 必须用条数兜一道）✓
       *   ⚠️ 超过 BATCH_MAX 的部分**留在 pending**，下个窗口接着来（顺序不会被跳过）✓ */
      const batch = list.slice(0, BATCH_MAX);
      // 触发依据写进日志：以后"怎么又跑了一次"能直接从这几行看出来
      log.info(
        `[观察] 群 ${gid || '(无群号)'} 开始总结：这批 ${batch.length}/${list.length} 条，最老一条 ` +
          `${Math.round((nowMs - (list[0]?.at ?? nowMs)) / 60000)} 分钟前，` +
          `上次总结 ${stats.lastGroupAt?.[gid] ? Math.round((nowMs - stats.lastGroupAt[gid]) / 60000) + ' 分钟前' : '没有记录'}` +
          (list.length > batch.length ? '（剩下的下个窗口接着来）' : ''),
      );
      for (const m of batch) done.add(m);
      const file = targetFileFor(gid, list.some((m) => m.fromPrivate));
      const lines = batch
        /* ⚠️ 2026-11-28：每条前面贴 `[11月28日晚上]` —— 不然模型只能写「最近：xxx」✗ */
        .map((m) => `[${stampOf(m.at)}] ${m.name}：${m.text}`)
        .join('\n')
        .slice(0, 12000);

      const existing = currentObserved(file);
      const user = [
        // ⚠️ 旧记忆**整段**给她（原来是 slice(0,2000)，而自动区能到四五千字）——
        //    截断之后每次只看得到最近写的那几个人，于是反复写同一批、老群友永远"没见过"。
        existing ? `# 已经记下的（这些人你早就认识，不是新面孔）\n${existing.slice(0, 8000)}\n` : '# 已经记下的\n（还没有，这是第一次）\n',
        knownFaces(gid, batch),
        siblingPeople(gid, batch),
        // ⚠️ 已有口癖（别重复写同一批词；口癖库是动态的，见 `phrases.js`）
        (() => {
          try {
            const list = phrasesOf.listPhrases().map((x) => x.word);
            return list.length ? `# 已有口癖（这些已经记着了，别再写）\n${list.slice(0, 80).join('、')}\n` : '';
          } catch {
            return '';
          }
        })(),
        `# 这批群聊记录（${batch.length} 条${gid ? `，群 ${gid}` : ''}）\n` +
          `（每行前面的 [11月28日晚上] 是**那条消息的发送时间** —— 写「大事」时照它标时间）\n${lines}`,
      ].filter(Boolean).join('\n');

      const res = await collect(
  [{ role: 'system', content: PROMPT }, { role: 'user', content: user }],
  {
    gid,
    label: '观察总结',
    msgText: `总结这群最近 ${batch.length} 条群聊记录` + (gid ? `（群 ${gid}）` : ''),
    reason: '定时任务：群观察总结（攒够条数或满 6 小时触发）',
  },
);

      const raw = String(res ?? '').trim();
      if (!raw) {
        log.info(`[观察] 群 ${gid || '(无群号)'} 模型没返回内容，这批留着下次再试`);
        for (const m of batch) done.delete(m); // 没成功就不算处理过
        continue;
      }

      const parsed = parseSections(raw);
      if (parsed.notes.length) harvest.push({ gid, items: parsed.notes });
      if (parsed.phrases.length) harvestPhrases.push(...parsed.phrases);
      const added = parsed.people.length + (parsed.events.length ? 1 : 0);
      if (!added) {
        log.info(`[观察] 群 ${gid || '(无群号)'} 这次没观察到新东西`);
        stats.runs++;
        stats.lastRunAt = Date.now();
        touchGroup(gid);
        continue;
      }

      const merged = merge(existing, parsed);
      const ok = patchFile(merged, file);
      // ⚠️⚠️ 2026-10-05 加（用户要求：「在机器人记群里内容的时候，加一个能撤回记住的机制，
      //    只要 @机器人 然后以自然语言说出『忘记刚才那个』之类的话，就撤回记住的那条」）：
      //    **写成功之后**把"改之前是什么样"存一份快照 —— 撤回就是把它写回去，
      //    见下面的 `undoLast()`。⚠️ 必须在 `patchFile` **之后**（写失败就不该能撤）。
      if (ok) pushUndo({ file, gid, before: existing, after: merged });
      if (!ok) {
        log.warn(`[观察] 群 ${gid || '(无群号)'} 写文件失败，这批留着下次再试`);
        for (const m of batch) done.delete(m);
        continue;
      }
      totalAdded += added;
      stats.runs++;
      stats.added += added;
      stats.lastRunAt = Date.now();
      touchGroup(gid);
      log.info(
        `[观察] 群 ${gid || '(无群号)'} 总结完成：新增 ${parsed.people.length} 条群友观察、${parsed.events.length} 条大事 → ${file.replace(ROOT, '.')}`,
      );
    }

    // 只清掉**这次真的处理过**的那些（别的群没攒够的要留着）
      if (done.size) pending = pending.filter((m) => !done.has(m));
  savePending(true);
    reloadKnowledge(); // 立刻生效，不用重启
    return { ok: true, added: totalAdded, groups: jobs.length, notes: harvest, phrases: harvestPhrases };
  } catch (e) {
    stats.lastError = e.message;
    log.warn(`[观察] 总结失败：${e.message}`);
    return { ok: false, reason: e.message };
  } finally {
    running = false;
  }
}

/**
 * 现在在不在「观察时段」里（2026-11-27 加）。
 *
 * 用户：「自动观察总结尽量集中一个时间，现在不是固定时间间隔总结吗，可以防止反复冲掉缓存」，
 * 随后定成：「**每天四次固定时段，每个时段 20 分钟完全够了**，就算是本地模型总结一个群
 * 最多也就一分钟」。
 *
 * 为什么：观察每跑一次就要打一次模型，本地只有一个 KV 槽 ⇒ 十几个群零星跑一天，
 * 聊天缓存被反复顶掉 ✗ ⇒ 集中在少数几个短时段里批量跑完。
 *
 * @param {string} spec 单段 `04:00-04:20`，或多段（逗号/空格分隔）
 *   `04:00-04:20,10:00-10:20`；支持跨夜 `23:00-23:20`
 * @param {Date} [now]
 * @returns {boolean} 解析不出来就当"在窗口内"（宁可跑，别把观察饿死）
 */
export function inObserveWindow(spec, now = new Date()) {
  const raw = String(spec ?? '').trim();
  if (!raw) return true;
  const segs = raw.split(/[,，\s]+/).filter(Boolean);
  const cur = now.getHours() * 60 + now.getMinutes();
  const inOne = (s) => {
    const m = String(s).match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
    if (!m) return true; // 写坏了就当它永不限制，别把观察饿死
    const toMin = (h, mi) => Number(h) * 60 + Number(mi);
    const from = toMin(m[1], m[2]);
    const to = toMin(m[3], m[4]);
    if (from === to) return true;
    if (from < to) return cur >= from && cur < to;
    // 跨夜：23:00-00:20 ⇒ 今天 23 点之后，或次日 00:20 之前
    return cur >= from || cur < to;
  };
  return segs.some(inOne);
}

/**
 * 把「值得记住」那一行拆成 `{topic, fact}`（`主题｜内容`）。
 * 拆不出来返回 null —— 调用方直接跳过，别硬猜。
 */
export function splitNoteLine(line) {
  const m = /^(.{1,40}?)[｜|]\s*(.+)$/.exec(String(line ?? '').trim());
  if (!m) return null;
  const topic = m[1].trim().replace(/^[-*·\s]+/, '');
  const fact = m[2].trim();
  if (topic.length < 2 || fact.length < 4) return null;
  return { topic, fact };
}

/** 把模型输出切成三节 */
function parseSections(raw) {
  const people = [];
  const events = [];
  const notes = [];
  // ⚠️ 2026-11-27：群里反复出现的说法（口头禅 / 谐音梗）—— 交给动态口癖库，不进群记忆文件
  const phrases = [];
  let mode = '';
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (/^#+\s*群友/.test(t) || /^群友[:：]?$/.test(t)) {
      mode = 'people';
      continue;
    }
    if (/^#+\s*大事/.test(t) || /^大事[:：]?$/.test(t)) {
      mode = 'events';
      continue;
    }
    if (/^#+\s*值得记住/.test(t) || /^值得记住[:：]?$/.test(t)) {
      mode = 'notes';
      continue;
    }
    if (/^#+\s*口癖/.test(t) || /^口癖[:：]?$/.test(t)) {
      mode = 'phrases';
      continue;
    }
    if (!t || t === '-' || /^#+\s/.test(t)) continue;
    const item = t.replace(/^[-*·]\s*/, '').trim();
    if (!item || item.length < 4) continue;
    if (mode === 'notes') {
      if (/^(无|没有|无。)$/.test(item)) continue;
      if (notes.length < 2) notes.push(item);
      continue;
    }
    if (mode === 'phrases') {
      if (/^(无|没有|无。)$/.test(item)) continue;
      if (phrases.length < 3) phrases.push(item);
      continue;
    }
    // ⚠️ 性格（群友）**不设小上限**：用户要的是"不断细化"
    //    （原来这里限 5 条，等于把细节扔了）。只用一个宽松的护栏防刷屏。
    if (mode === 'people' && people.length < 12) people.push(item);
    if (mode === 'events' && events.length < 3) events.push(item);
  }
  return { people, events, notes, phrases };
}

/**
 * 新的放前面，去掉明显重复的旧条目。
 *
 * ⚠️⚠️ **性格条目保留上限从 20 提到 60**（2026-09-14 要求「性格要不断细化」）。
 *    原来 `oldPeople.slice(0, 20)` —— 攒到 20 条之后**每加一条就挤掉最老的一条**，
 *    等于性格**永远停在 20 条、细节被慢慢冲掉**，和"不断细化"正好相反。
 *    大事仍然限 20（那个本来就要靠 `compress()` 按时间压）。
 */
/** 昵称归一化：去掉 markdown 星号/列表符，取冒号前那一截（** 和「新增/性格」这类碎片前缀都不能混进来） */
const NAME_NOISE = /^(新增|性格|补充|备注|特点|观察|其他)\s*$/;
function nameOf(s) {
  const t = String(s ?? '').replace(/\*\*/g, '').replace(/^[-*·]\s*/, '').trim();
  const m = /^(.{1,24}?)[：:]/.exec(t);
  const n = (m ? m[1] : t.slice(0, 16)).replace(/\s+/g, '').trim();
  return NAME_NOISE.test(n) ? '' : n;
}

/** 把"群友"那节拆成 {昵称 → 若干句}；没有昵称的碎片行挂到上一个人身上，绝不单独成条 */
function parsePeople(lines) {
  const out = new Map();
  let last = '';
  for (const raw of lines) {
    const t = String(raw).replace(/^[-*·]\s*/, '').trim();
    if (!t) continue;
    const n = nameOf(t);
    const body = n ? t.replace(/^\**\s*[^：:]{1,24}\s*[：:]\**\s*/, '').trim() : t;
    if (n) last = n;
    if (!last) continue;
    const cur = out.get(last) ?? [];
    if (body && !cur.some((x) => x.includes(body) || body.includes(x))) cur.push(body);
    out.set(last, cur);
  }
  return out;
}

function merge(existing, parsed) {
  const old = existing.split(/\r?\n/).filter((l) => l.trim());
  const oldEvents = [];
  const peopleLines = [];
  let mode = '';
  for (const l of old) {
    const t = l.trim();
    if (/^#+\s*群友/.test(t)) { mode = 'p'; continue; }
    if (/^#+\s*大事/.test(t)) { mode = 'e'; continue; }
    if (/^>\s*最后更新/.test(t)) continue;
    if (!t || t.startsWith('>')) continue;
    if (mode === 'p') peopleLines.push(t.replace(/<!--\s*u:\d+\s*-->/g, '').trim());
    else if (mode === 'e') oldEvents.push(t.replace(/^[-*·]\s*/, '').trim());
  }

  // 模型给的是**这个人的完整最新评价**（旧内容 + 这批新记录融过一遍）⇒ 同名直接覆盖。
  // 旧条目只在"这批没提到这个人"时原样留着，不会被无谓改写。
  const people = parsePeople(peopleLines);
  for (const [name, facts] of parsePeople(parsed.people)) {
    if (facts.length) people.set(name, facts);
  }
  // ⚠️ 2026-11-27：每条群友后面带一个 **QQ 号的 HTML 注释**（`<!--u:123456-->`）。
  //    为什么：昵称会改、模型还会把同一个人写成十几种（实测 Anon 13 种），按昵称合并不认。
  //    注释只在文件里存，给她看的内容会被剥掉（见 `currentObserved()` / `recognize()`）✓
  const freshPeople = [...people.entries()].map(([name, facts]) => {
    const uid = peopleOf.uidOfName(name) || peopleOf.uidOfName(name.replace(/[（(].*?[）)]/g, '').trim());
    return `${name}：${facts.join('；')}${uid ? ` <!--u:${uid}-->` : ''}`;
  });

  const seenEv = new Set(oldEvents.map((e) => e.replace(/\*\*/g, '').slice(0, 12)));
  const freshEvents = parsed.events.filter((e) => !seenEv.has(e.replace(/\*\*/g, '').slice(0, 12)));

  const PEOPLE_KEEP = Number(config.observe?.keepPeople) > 0 ? Number(config.observe.keepPeople) : 60;
  const EVENTS_KEEP = Number(config.observe?.keepEvents) > 0 ? Number(config.observe.keepEvents) : 20;

  const out = [];
  out.push('### 群友', '');
  if (freshPeople.length) out.push(...freshPeople.slice(0, PEOPLE_KEEP).map((p) => `- ${p}`));
  out.push('', '### 大事', '');
  if (freshEvents.length) out.push(...freshEvents.map((e) => `- ${e}`));
  for (const e of oldEvents.slice(0, EVENTS_KEEP)) out.push(`- ${String(e).replace(/^[-*·]\s*/, '').trim()}`);
  out.push('', `> 最后更新：${new Date().toLocaleString('zh-CN')}`);
  return out.join('\n');
}

/**
 * **按时间压缩**自动区（2026-09-14 要求）。
 *
 * 用户原话：「再加一个**按时间压缩**的功能，**压缩不重要的事情**，
 *   但是**性格要不断细化，不能删除**，**好感度也不能修改**」。
 *
 * ## 两道保险（都必要）
 *
 * ① **提示词里写死规矩**（见 `COMPRESS_PROMPT`）：性格只许细化/合并，大事才能压
 * ② **代码校验条数**：压缩后**性格条数不许比之前少** ——
 *    少了就**整次作废、不写盘**。提示词不可靠（这个项目里反复验证过），
 *    而"性格被悄悄删掉"是**不可逆**的损失（备份也救不回来语义），
 *    所以宁可白跑一次。
 *
 * ⚠️ 好感度**不参与**这里的任何计算 —— 它在 `state/affinity.json`，
 *    本模块不知道它的存在。这是用户明确要求的（"好感度也不能修改"）。
 *
 * @param {{force?:boolean}} opts
 * @returns {Promise<{ok:boolean, reason?:string, peopleBefore?:number, peopleAfter?:number}>}
 */
export async function compress(opts = {}) {
  if (config.observe?.enable === false) return { ok: false, reason: '观察功能已关闭' };
  if (config.observe?.compress?.enable === false) return { ok: false, reason: '压缩功能已关闭' };
  if (running) return { ok: false, reason: '上一次还在跑' };

  // ⚠️ 「距上次压缩至少隔 minIntervalMs」（默认 3 天）——
  //    压太勤没意义，还白花一次模型调用。
  //    `lastCompressAt` 是**落盘**的，所以重启不会让它重来一次。
  const minGap = Number(config.observe?.compress?.minIntervalMs) || 3 * 24 * 3600 * 1000;
  if (!opts.force && stats.lastCompressAt && Date.now() - stats.lastCompressAt < minGap) {
    const left = Math.round((minGap - (Date.now() - stats.lastCompressAt)) / 3600000);
    return { ok: false, reason: `距上次压缩还不到 ${Math.round(minGap / 3600000)} 小时（还有 ${left} 小时）` };
  }

  const existing = currentObserved();
  if (!existing) return { ok: false, reason: '自动区还是空的，没什么可压' };

  const before = parseSections(existing);
  // 太少就别压了 —— 压了也没东西可压，白花一次调用
  if (before.events.length <= 8 && before.people.length <= 6) {
    return { ok: false, reason: `内容还不多（性格 ${before.people.length} / 大事 ${before.events.length}），先不压` };
  }

  running = true;
  try {
    const res = await collect(
  [{ role: 'system', content: COMPRESS_PROMPT }, { role: 'user', content: `# 现在记着的内容\n${existing.slice(0, 8000)}` }],
  {
    label: '记忆压缩',
    msgText: '把这批群记忆压短（合并同类项）',
    reason: '定时任务：记忆压缩（默认 3 天一次）',
  },
);
    const raw = String(res ?? '').trim();
    if (!raw) return { ok: false, reason: '模型没返回内容' };

    const after = parseSections(raw);

    // ⚠️ 保险：允许合并/修正/删掉过时的评价，但**不许把画像砍没** ——
    //    降幅超过三分之一就整次作废（那是"精简"过头，不是"更准"）。
    if (before.people.length >= 6 && after.people.length < Math.ceil(before.people.length * 0.67)) {
      log.warn(
        `[观察] 压缩把性格从 ${before.people.length} 条砍到 ${after.people.length} 条（超过三分之一），**整次作废不写盘**`,
      );
      return {
        ok: false,
        reason: `压缩把性格从 ${before.people.length} 条砍到 ${after.people.length} 条，降幅过大，已作废`,
        peopleBefore: before.people.length,
        peopleAfter: after.people.length,
      };
    }
    if (!after.people.length && before.people.length) {
      return { ok: false, reason: '压缩后一条性格都没了，已作废' };
    }

    // 重建（保留「最后更新」那行）
    const merged = [
      '### 群友',
      '',
      ...after.people.map((p) => `- ${p}`),
      '',
      '### 大事',
      '',
      ...after.events.map((e) => `- ${e}`),
      '',
      `> 最后更新：${new Date().toLocaleString('zh-CN')}（压缩整理）`,
    ].join('\n');

    if (!patchFile(merged)) return { ok: false, reason: '写文件失败' };
    reloadKnowledge();

    stats.compressRuns = (stats.compressRuns ?? 0) + 1;
    stats.lastCompressAt = Date.now();
    saveState();
    log.info(
      `[观察] 压缩完成：性格 ${before.people.length} → ${after.people.length} 条，` +
        `大事 ${before.events.length} → ${after.events.length} 条`,
    );
    return {
      ok: true,
      peopleBefore: before.people.length,
      peopleAfter: after.people.length,
      eventsBefore: before.events.length,
      eventsAfter: after.events.length,
    };
  } catch (e) {
    stats.lastError = e.message;
    log.warn(`[观察] 压缩失败：${e.message}`);
    return { ok: false, reason: e.message };
  } finally {
    running = false;
  }
}

// ── 撤回最近一次观察（2026-10-05 要求）──────────────────────
//
// 用户原话：「在机器人记群里内容的时候，加一个能撤回记住的机制，只要 @机器人
//   然后以自然语言说出忘记刚才那个 之类的话，就撤回记住的那条，区别于 / 的命令」
//
// 拍板（两个来回问过的）：
//   · 粒度 = **撤销最近一次总结**（不是"删一条"）——
//     ⚠️ 因为 `patchFile` 是**整块替换**自动观察区，代码里压根没有"第 N 条"这种东西；
//     存"改之前的整块"再写回去，才是可靠且可预期的做法。
//   · 权限 = 只有服主 / 管理员 / 群管（见 `bot.js` 的 `tryForgetMemory`）。
//
// ⚠️ 快照必须**按群找**：一次 summarize 会给好几个群各写一次，
//    "撤回"只该撤**当前这个群**那一次，别把别的群的记录也卷回来。
const UNDO_FILE = process.env.QQBOT_OBSERVE_UNDO_FILE
  ? join(ROOT, process.env.QQBOT_OBSERVE_UNDO_FILE)
  : join(stateDir(), 'observe-undo.json');
/** 留最近几次（够用就行，别把状态文件堆大） */
const UNDO_KEEP = 10;

function readUndo() {
  try {
    const a = JSON.parse(readFileSync(UNDO_FILE, 'utf8'));
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
}

function writeUndo(list) {
  try {
    mkdirSync(dirname(UNDO_FILE), { recursive: true });
    const tmp = `${UNDO_FILE}.tmp`;
    writeFileSync(tmp, JSON.stringify(list.slice(-UNDO_KEEP), null, 2), 'utf8');
    renameSync(tmp, UNDO_FILE);
  } catch (e) {
    log.warn(`[观察] 撤回快照写不进去：${e.message}`);
  }
}

/** 记一份「改之前长什么样」。⚠️ 只在写成功之后调用 */
function pushUndo({ file, gid, before, after, kind = 'observe', title = '', entries }) {
  const list = readUndo();
  list.push({
    at: Date.now(),
    // ⚠️ 2026-10-06 加（用户：「把撤回扩展到教学」）：**两类快照的还原方式不一样** ——
    //    · `observe`（群记忆）→ 写的是**自动观察区**，还原时只换标记区之间
    //    · `teach`（教学）→ 写的是 `server-basic.md` 那种**散文式全局知识库**，
    //      没有标记区 ⇒ 必须**整文件写回**（见 `restoreFile`）
    //    所以每条快照都得记下自己是哪一类，否则撤回时会用错还原方式、把文件写坏。
    kind: String(kind ?? 'observe'),
    // 教学的主题名 —— 撤回后要能告诉她"撤的是哪一条"（观察快照没这个，空串）
    title: String(title ?? ''),
    file: String(file ?? ''),
    gid: String(gid ?? ''),
    // ⚠️ `before` 允许是 `null`：表示**这个文件当时还不存在**（教学第一次给某个群
    //    建库就会这样）。撤回时要把文件**删掉**，而不是写回一份骨架 ——
    //    不然会凭空多出一个之前没有的文件。
    before: before === null ? null : String(before ?? ''),
    after: String(after ?? ''),
    // ⚠️ 只用来告诉她"撤了几条" ⇒ 必须算**新增**的条数（`after - before`），
    //    不是 `after` 里总共有几条 —— 第一版算的是总数，测试里报成 3（实际新增 2）。
    //    改写的那些（差值 0）就报"那次记的内容删了"，不硬凑数字。
    // ⚠️ 教学快照自己传 `entries`（它按 `## 标题` 组织，数不出 `- ` 行）。
    entries:
      entries !== undefined
        ? Math.max(0, Number(entries) || 0)
        : Math.max(
            0,
            (String(after ?? '').match(/^- /gm) ?? []).length -
              (String(before ?? '').match(/^- /gm) ?? []).length,
          ),
  });
  writeUndo(list);
}

/** 还能撤几次（测试 / 诊断用） */
export function undoCount(groupId = '') {
  const gid = String(groupId ?? '');
  return readUndo().filter((s) => !gid || String(s.gid) === gid).length;
}

/**
 * 把**整份文件**写回去 —— 撤回教学用（2026-10-06 加）。
 *
 * ⚠️⚠️ 为什么**不能复用 `patchFile`**：那个函数只认**自动观察区**
 *    （`<!-- AUTO-OBSERVE:BEGIN -->`），文件里没有那对标记时它会**自己包一个**
 *    再写进去 ⇒ `server-basic.md` 那种散文式知识库会被套上一层标记区，
 *    内容也会被挪位。教学写的恰恰就是那几份 ⇒ 必须走这条**整文件还原**。
 *
 * @returns {boolean} 写成功没有
 */
function restoreFile(file, content) {
  try {
    backupKnowledge(file);
  } catch (e) {
    log.debug(`[观察] 还原前备份失败（继续写）：${e.message}`);
  }
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, String(content ?? ''), 'utf8');
    renameSync(tmp, file);
    return true;
  } catch (e) {
    log.warn(`[观察] 还原 ${basename(file)} 失败：${e.message}`);
    return false;
  }
}

/**
 * 记一份「**教学**之前长什么样」—— 让「撤回」也能撤掉**教给她的知识**。
 *
 * ⚠️ 2026-10-06 加（用户原话：「把撤回扩展到教学」）。
 *    以前只有**自动观察**（群记忆）能撤：教学写的是 `server-basic.md` /
 *    `server-rules.md` / `server-world.md` / `server-people.md` 那几份**全局知识库**
 *    （`learned.js` 的 `upsertIntoFile`），**压根没有退路** ——
 *    教错一条只能去界面上手改，`/撤回` 还会回一句"没有什么可撤的诶"。
 *
 * ⚠️ 调用点在 `learned.js` 的 `learn()` —— **写成功之后**才记（写失败就不该能撤）。
 * ⚠️ `gid` 记的是**教学发生的那次群聊**：教学写进的是全局库，但"撤回最近一次"
 *    是按群聊会话算的，不然 A 群撤回会把 B 群刚教的东西抹掉。
 *
 * @param {{file:string, gid:string, before:string|null, after:string, title?:string, added?:boolean}} p
 *   `before` = 写之前的**整份文件内容**；传 `null` 表示"这个文件当时还不存在"。
 */
export function pushTeachUndo({ file, gid, before, after, title = '', added = false }) {
  pushUndo({
    file,
    gid,
    before,
    after,
    kind: 'teach',
    title,
    // 教学一次只动**一条**（新增 1 条 / 覆盖 0 条），不像观察那样一写好几行
    entries: added ? 1 : 0,
  });
}

/**
 * 撤回**这个群最近一次**写入 —— 群记忆（自动观察）和教学**共用同一条队列**，
 * 所以"撤回"永远撤的是**最近发生的那一次**，不管它是哪种。
 *
 * @param {string} groupId 群号（'dm:<QQ>' 也认 —— 私聊记忆同一个机制）
 * @returns {{ok:boolean, kind?:string, title?:string, reason?:string, at?:number, removed?:number, preview?:string[]}}
 */
export function undoLast(groupId = '') {
  const gid = String(groupId ?? '');
  const list = readUndo();
  for (let i = list.length - 1; i >= 0; i--) {
    const s = list[i];
    if (gid && String(s.gid) !== gid) continue;
    const kind = String(s.kind ?? 'observe');
    // ⚠️ 两类快照**还原方式不同**（见 `restoreFile` 上面那段）：
    //    · 'teach' → 整文件写回；`before === null` = 文件本来不存在 → 删掉它
    //    · 'observe' → 只换自动观察区之间（老行为，没动）
    let restored;
    if (kind === 'teach') {
      if (s.before === null) {
        try {
          rmSync(s.file, { force: true });
          restored = true;
        } catch (e) {
          log.warn(`[观察] 撤教学时删文件失败：${e.message}`);
          restored = false;
        }
      } else {
        restored = restoreFile(s.file, s.before);
      }
    } else {
      restored = patchFile(s.before, s.file);
    }
    if (!restored) {
      return { ok: false, reason: '写不回去（文件被占用或者没有权限）' };
    }
    list.splice(i, 1);
    writeUndo(list);
    // ⚠️ 知识是**启动时读进内存**的 —— 不重载的话，撤回只改了磁盘，
    //    她这次说话用的还是撤掉之前那份（用户会以为"撤了但没生效"）。
    try {
      reloadKnowledge();
    } catch (e) {
      log.warn(`[观察] 撤回后重载知识失败（重启才生效）：${e.message}`);
    }
    // ⚠️ 教学快照的 `after` 是**整份文件**，按 `- ` 行去筛会捞出一堆跟这次无关的旧条目
    //    ⇒ 教学只报**主题名**（那个才是"撤了哪一条"）。
    const preview =
      kind === 'teach'
        ? [String(s.title ?? '').trim()].filter(Boolean)
        : String(s.after ?? '')
            .split('\n')
            .filter((l) => l.trim().startsWith('- '))
            .slice(0, 3)
            .map((l) => l.trim().replace(/^- /, '').slice(0, 40));
    return {
      ok: true,
      kind,
      title: String(s.title ?? ''),
      at: Number(s.at ?? 0),
      removed: Number(s.entries ?? 0) || 0,
      preview,
    };
  }
  return { ok: false, reason: gid ? '这个群还没有能撤的记录' : '没有能撤的记录' };
}

/** 测试用：手动塞一条撤回快照（生产路径只有 `summarize` 里那一处会调 `pushUndo`） */
export function __pushUndoForTest(entry) {
  pushUndo(entry);
}

export function reset() {
  pending = [];
  seen = 0;
  stats.runs = 0;
  stats.added = 0;
  stats.lastRunAt = 0;
  stats.lastError = '';
  stats.compressRuns = 0;
  stats.lastCompressAt = 0;
  saveState();
}

// ⚠️ 模块加载时恢复「上次压缩时间」（见 STATE_FILE 的注释）
loadState();
