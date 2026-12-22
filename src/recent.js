/**
 * 群聊上下文缓存。
 *
 * 机器人只被 @ 或者主动接话时，如果只看到当前那一句，很容易答歪
 * （不知道前面在聊什么）。所以每个群维护一小段最近的消息，
 * 回答时一起给模型，让它知道来龙去脉。
 *
 * 只在内存里，重启就清空 —— 这是「当前话题上下文」，不是长期记忆。
 *
 * ⚠️⚠️ 2026-09-17 改：**现在会落盘了**（见下面「落盘」那一节）。
 *    用户原话：「**重启能不能保留上下文**」—— 他说的场景是：
 *    群里先聊过「@某某 能介绍一下嘛」，重启之后再问，她答"不知道"，
 *    因为那条聊天记录**连同被介绍人的名字**一起没了。
 *    机器人一天要重启好几次（改代码 / 看门狗补起 / NapCat 掉线），
 *    每重启一次群里就失忆一次，代价太大。
 *    ⚠️ 但仍然**不是长期记忆**：只存 12 小时以内、每群最多 300 条。
 */
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { config, ROOT, CONFIG_FILE, stateDir, peersFor } from './config.js';
import { log } from './log.js';
import * as persona from './persona.js';
import { castRoleOf } from './knowledge.js';
import * as visionCache from './vision-cache.js';

/** group_id -> [{ name, userId, text, at, atMe, time }] */
const store = new Map();

// ─────────────────────────────────────────────────────────────
// 落盘（2026-09-17 加，见顶部注释）
// ─────────────────────────────────────────────────────────────

const STATE_DIR = join(stateDir());

/**
 * 状态文件落在哪 —— 沿用 `tic.js` / `meal.js` 那套三步优先：
 *   ① `QQBOT_RECENT_FILE` 显式指定（单测）
 *   ② 配置文件带 `test` → 隔离到 `state/__test-*.json`（跑套件自动生效）
 *   ③ 否则才是真实的 `state/recent.json`
 */
function recentStateFile() {
  const explicit = process.env.QQBOT_RECENT_FILE;
  if (explicit) return join(ROOT, explicit);
  const cfgName = basename(CONFIG_FILE ?? '');
  if (/test/i.test(cfgName)) {
    return join(STATE_DIR, `__test-${cfgName.replace(/\.ya?ml$/i, '')}-recent.json`);
  }
  return join(STATE_DIR, 'recent.json');
}

const RECENT_FILE = recentStateFile();

/** 测试/自检用：看它把状态落在哪了 */
export function path() {
  return RECENT_FILE;
}

let saveTimer = null;

function saveNow() {
  try {
    mkdirSync(STATE_DIR, { recursive: true });
    const groups = {};
    for (const [k, list] of store) {
      if (list.length) groups[k] = list.slice(-BUFFER_MAX);
    }
    const tmp = `${RECENT_FILE}.tmp`;
    writeFileSync(tmp, JSON.stringify({ at: Date.now(), groups }), 'utf8');
    renameSync(tmp, RECENT_FILE);
  } catch (e) {
    log.debug(`上下文写盘失败：${e.message}`);
  }
}

/**
 * 节流写。
 *
 * ⚠️ 群消息很密，**每条都落盘会拖慢主流程** —— 所以合并成"最多每 3 秒写一次"。
 *    代价：进程被强杀时最多丢 3 秒的消息（这个代价可以接受）。
 */
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveNow();
  }, 3000);
  saveTimer.unref?.();
}

/**
 * 从磁盘恢复 —— **模块加载时**调（和 `tic.js` / `meal.js` 同一个做法）。
 * 不在这里恢复的话，重启后 `store` 仍是空的，落盘就白做了。
 */
export function reload() {
  try {
    if (!existsSync(RECENT_FILE)) return;
    const j = JSON.parse(readFileSync(RECENT_FILE, 'utf8'));
    const maxAge = bufferMaxAge();
    const now = Date.now();
    const next = new Map();
    for (const [k, list] of Object.entries(j?.groups ?? {})) {
      if (!Array.isArray(list)) continue;
      // ⚠️ 2026-10-03：**按桶判上限**。私聊（`dm:`）那份比群宽（默认 72 小时 vs 12 小时），
      //    这里原来一律用群那份 ⇒ **重启一次就把"前天"的私聊裁掉了**，
      //    而这个功能的意义恰恰是"前一天说的话她得记得" ✗
      const maxAge = /^dm:/.test(String(k))
        ? bufferMaxAge({ message_type: 'private' })
        : bufferMaxAge();
      const keep = list
        .filter((x) => x && typeof x.text === 'string')
        // ⚠️ 只恢复这段窗口以内的 —— 再多就成"假长期记忆"了（那该由群记忆负责）
        .filter((x) => now - (Number(x.time) || 0) < maxAge)
        .slice(-BUFFER_MAX);
      if (keep.length) next.set(String(k), keep);
    }
    store.clear();
    for (const [k, v] of next) store.set(k, v);
    const n = [...next.values()].reduce((a, l) => a + l.length, 0);
    if (n) log.info(`[上下文] 重启恢复：${next.size} 个群 / ${n} 条（只恢复 12 小时内的）`);
  } catch (e) {
    // ⚠️⚠️ 2026-09-20 改 `debug` → **`warn`**：这条原来是 debug，而 `logLevel: info`
    //    ⇒ **它永远不会落盘** —— 于是"重启恢复没生效"这种事故**完全查不到原因**
    //    （实测：`state/recent.json` 里明明有 5 条、过滤条件也全满足，
    //      `reload()` 却恢复 0 条，而日志里一个字都没有。）
    log.warn(`[上下文] 读取失败（当作空的）：${e.message}`);
  }
}

// ⚠️⚠️ 2026-09-20 修（用户问「重启能不能不忘记上下文？」—— 一查发现**从来没生效过**）：
//
//    原来 `reload()` 就调在这一行（模块顶层靠前的位置），可是它内部用到了
//    `const BUFFER_MAX`（`slice(-BUFFER_MAX)`），而那个常量定义在**文件后半段**。
//    `const` **不提升**（TDZ）→ 每次都抛
//      `Cannot access 'BUFFER_MAX' before initialization`
//    → 被 catch 里的 `log.debug` 吞掉（而 `logLevel: info` ⇒ **永远不落盘**）
//    → 表现就是：`state/recent.json` 里明明有 5 条、过滤条件也全满足，
//      重启后她却说「没上下文，不明指向」，而日志里一个字都没有。
//
//    ⇒ 调用**挪到文件末尾**（那时所有常量都已初始化）。
//    ⚠️ 别再挪回上面 —— 这个坑没有报错、没有日志，只能靠"她怎么又失忆了"发现。

/**
 * 语气记录：`group_id -> { challenges, at }`
 *
 * ⚠️⚠️ 为什么需要（2026-09-14反馈：「和人交流的时候有时会出现这种
 *   **不断反驳**的情况…我希望机器人对人**更温柔**」）：
 *
 *   他看到的（某群友在说自己买的 OPPO Watch）——
 *
 *     对方：oppo watch 约等于手机了          → 她：那么小的屏，**打字不累吗**
 *     对方：为了买这个表我上交了半年的零花钱  → 她：半年零花钱**就换这个**？
 *     对方：自带浏览器                       → 她：拿手表刷网页，**图什么呢**
 *
 *   **单看每一句都不算过分，连在一起就是在抬杠。**
 *   对方的体验是"我说什么你都要挑一句" —— 那已经不是傲娇了，是不友好。
 *
 * ⚠️ 光写进人设（`persona.md` 那条「别一直质疑对方」）**不够** ——
 *   模型看不到"我刚连着挑了两句"这件事，每一轮都是**孤立**地生成一句话，
 *   所以它不会觉得自己在抬杠。这里就是补上那个"连着"的视角：
 *   记着**最近连着质疑了几句**，到阈值就往提示词里塞一句"这句必须接住"。
 *
 * 判据（`looksLikeChallenge`）刻意**保守** —— 宁可漏，别乱扣：
 *   · 出现明确的挑刺词（就这 / 图什么 / 值吗 / 不累吗 …）
 *   · 或者句末是问句、而且问的是「你/这/那」（把人推到要解释的位置）
 * 而且**只在对方"不是在问你问题"时才累加** ——
 *   对方真在问你，你回一句反问是正常的，不该算抬杠。
 */
const tone = new Map();

/** 跳转"对方在分享"之后，隔多久算断开了 */
const TONE_WINDOW_MS = 10 * 60 * 1000;

/** 明确的挑刺词 */
const CHALLENGE_RE =
  /(就这|图什么|图啥|值吗|值得吗|值不值|不累吗|不觉得|有什么用|至于吗|至于嘛|何必|亏不亏|你确定|认真的吗|这也能|这也算|有必要|谁会)/;

/**
 * 这句回复是不是"质疑/挑刺"口气？
 * 只看文本，纯启发式 —— 用来发现"连着抬杠"，不拿它当结论。
 */
export function looksLikeChallenge(text) {
  const t = String(text ?? '').trim();
  if (!t) return false;
  if (CHALLENGE_RE.test(t)) return true;
  // 句末是问句，而且问的是「你/这/那」→ 也是在让人辩解
  const isQ = /[？?]\s*$/.test(t) || /[吗呢]\s*$/.test(t);
  if (!isQ) return false;
  return /(你|这|那|不)/.test(t.slice(-10));
}

/** 对方这句是在**问问题**吗？（在问就不算他"在分享"，反问不记仇） */
export function isQuestionLike(text) {
  const t = String(text ?? '').trim();
  if (!t) return false;
  if (/[？?]\s*$/.test(t) || /[吗嘛呢]\s*$/.test(t)) return true;
  return /(怎么|如何|为什么|为啥|多少|哪里|哪个|能不能|可不可以|是不是|有没有)/.test(t);
}

/** 取这个群最后一条"人"说的（跳过机器人自己） */
function lastHuman(key) {
  const list = store.get(key) ?? [];
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].self) continue;
    return list[i];
  }
  return null;
}

/**
 * 更新"连着质疑"的计数。**必须在 push 自己这条之前调用** ——
 * 那时候 `lastHuman()` 才是"刚被回答的那条"。
 */
function noteTone(key, selfText) {
  const prev = lastHuman(key);
  const rec = tone.get(key) ?? { challenges: 0, at: 0 };
  // ⚠️ `!rec.at` 这条不能少 —— 第一次根本没有记录（at 是 0），
  //    光比时间差会算成"隔太久了"，于是**第一句永远计不上**（差一位）。
  const fresh = !rec.at || Date.now() - Number(rec.at) < TONE_WINDOW_MS;

  if (!fresh) {
    rec.challenges = 0;
  } else if (prev && isQuestionLike(prev.text)) {
    // 对方在问你 → 回一句反问是正常的，清零
    rec.challenges = 0;
  } else if (looksLikeChallenge(selfText)) {
    rec.challenges = Number(rec.challenges || 0) + 1;
  } else {
    // 这句接住了 → 断链
    rec.challenges = 0;
  }
  rec.at = Date.now();
  tone.set(key, rec);
}

/**
 * 机器人在这个群**连着质疑了几句**？0 = 没有。
 * 给 `buildSystemPrompt` 用来决定要不要塞"这句接住"的提示。
 */
export function challengeStreak(event) {
  if (!event || event.message_type !== 'group') return 0;
  const rec = tone.get(String(event.group_id));
  if (!rec) return 0;
  if (Date.now() - Number(rec.at || 0) > TONE_WINDOW_MS) return 0;
  return Number(rec.challenges) || 0;
}

/** ⚠️ 测试专用：直接读/清语气记录 */
export function __toneForTest() {
  return tone;
}

/** 一条消息太长就截断，免得把上下文撑爆 */
const MAX_MSG_CHARS = 200;

/**
 * 缓冲区最多留几条（**内部上限**，不是给模型的窗口）。
 *
 * ⚠️⚠️ 2026-09-13反馈后从"按时间裁"改成"按条数留"：
 *
 *   真实踩的（截图）：群里先说「心上江渡轮站那个入口太像足球门了」，
 *   隔了几分钟 <主人> 问「准备改成什么球门」，机器人答「……什么球门，你要改哪个」
 *   —— **它前面那条足球门根本没看到**。
 *
 *   根因：`remember()` 存的时候就**同时按时间裁**（`maxAgeMs` 默认 30 分钟），
 *   那条消息被**物理删掉**了，后面无论怎么取都取不到。
 *
 *   用户的要求（原话）：「看上文不仅要看最近时间的消息，
 *   **只要是多少条范围内都得看进来**」——
 *   也就是**按条数**给窗口，别让"几分钟前"变成看不看得到的界线。
 *
 *   所以现在分工：
 *     · 缓冲区：**按条数**留（下面这个 `BUFFER_MAX`），时间只做很宽的上限兜底
 *     · 给模型的窗口：`contextText()` 取**最后 maxMessages 条**（纯按条数）
 */
const BUFFER_MAX = 300;

/**
 * 上下文存哪个桶：群 → 群号；私聊 → `dm:<QQ号>`。
 * ⚠️ 两种**各存各的** —— 私聊的上下文绝不能让群里看到（跟 dm 记忆同一条规矩）。
 */
export function contextKey(event) {
  if (event?.message_type === 'private') return `dm:${String(event.user_id ?? '')}`;
  return String(event?.group_id ?? '');
}

/**
 * 缓冲区的时间上限 —— 只是兜底，别让它当窗口用。
 * ⚠️ 原来这里直接用 `config.context.maxAgeMs`（默认 30 分钟），
 *    那才是把「足球门」删掉的元凶。现在取一个**很宽**的值（默认 12 小时），
 *    真正决定"看多少"的是条数。
 * ⚠️⚠️ 2026-10-03：**私聊再放宽到 72 小时** —— 用户报的场景是「前一天说睡了、
 *    第二天问睡了多久」，12 小时会把"昨晚"整个删掉，那这个功能就白做了。
 */
function bufferMaxAge(event = null) {
  if (event?.message_type === 'private') {
    const dm = Number(config.context?.dm?.bufferMaxAgeMs);
    if (Number.isFinite(dm) && dm > 0) return dm;
    return 72 * 60 * 60 * 1000;
  }
  const wide = Number(config.context?.bufferMaxAgeMs);
  if (Number.isFinite(wide) && wide > 0) return wide;
  return 12 * 60 * 60 * 1000;
}

/**
 * 「回执空壳句」判据 —— 实现搬到了 `src/echo-receipt.js`（`quest.js` 那边也要用同一份）。
 * ⚠️ 为什么单独一个模块：`quest.js` 要 import 它，直接放这里会绕出
 *    `quest → recent → knowledge` 这种可能成环的依赖。
 */
import { isEchoReceipt } from './echo-receipt.js';
export { isEchoReceipt };

/**
 * 记一条群消息。
 * @param {object} event OneBot 消息事件
 * @param {{text:string, isAtMe:boolean}} parsed
 */
export function remember(event, parsed = {}) {
  if (!config.context?.enable) return;
  // ⚠️⚠️ 2026-10-03 **放开私聊**（用户原话：「前一天和她说睡觉了，后一天问她睡了多久，
  //    也不能计算出来」）。
  //    根因有两层：① 这里一句 `!== 'group' return` 把私聊整个挡在缓冲区外面，
  //    而 `recentContextFor()` 那边也直接返回空 ⇒ **私聊压根没有上下文**，
  //    她连"他昨天说过什么"都不知道；② 就算有，时间标注也不够用（见 `humanWhen`）。
  //    ⇒ 现在私聊也记，存在 `dm:<QQ号>` 这个 key 下（和群各存各的，绝不会串）。
  // ⚠️ 这里原来还有一道 `limit <= 0` 的闸门 —— `limit` 是**给模型的窗口条数**，
  //    不是缓冲区大小。用它当"要不要记"的开关是错位的（窗口调小就不记上文了）。
  //    缓冲区只受 `context.enable` 控制。
  const mt = event?.message_type;
  if (mt !== 'group' && mt !== 'private') return;

  const key = contextKey(event);
  const list = store.get(key) ?? [];
  // ⚠️⚠️ 2026-10-19 加（实测：同一条消息被记了**两遍**）——
  //    现场：接管期间那句「我真的送你一万块钱」在 `recent.json` 里出现两条，
  //    她自己的回复也两条 ⇒ **窗口被重复项占满** ⇒ 更早的真对话被挤出上下文 ✗✗
  //    ⇒ 同一个 `message_id` 只记一次（echo 和正常推送会各来一遍）✓
  const _mid = String(event?.message_id ?? '').trim();
  if (_mid && list.some((m) => String(m.messageId ?? "") === _mid)) return;

  let text = String(parsed.text ?? '').slice(0, MAX_MSG_CHARS);
  if (!text && parsed.isAtMe) text = '（@了机器人）';
  // 纯图片消息也记一笔，让模型知道刚才有人发过图
  if (!text) text = '（发了一张图）';

  /* ⚠️⚠️ 2026-10-26 加：**同类池那个号发的"执行回执"也不许进上下文**
   *
   *    用户截图：Anon 那边还能看到 Saki 的「行，就按这个来，等我一下（」，
   *      然后就照着它接（「行，等你（」）⇒ 两个号在互相接机械回执 ✗
   *
   *    根源：我上一次**只改了 `rememberBot()`**（记**她自己**说的话）——
   *      可这句在 Anon 这边是**对方号**说的 ⇒ 走的是 `remember()`（别人说的话）⇒ 漏了 ✗
   *    ⇒ 在这里补上同一个判据：**发送者是同类池的号 + 短 + 像回执** ✓
   */
  if (mt === 'group') {
    const t1 = String(text ?? '').trim();
    const fromPeer = (() => {
      try {
        const gid = String(event?.group_id ?? '');
        const uid = String(event?.user_id ?? '');
        if (!gid || !uid) return false;
        return peersFor(gid).map(String).includes(uid);
      } catch {
        return false;
      }
    })();
    const receipt =
      t1.length <= 30 &&
      /按这个来|按这个做|等我一下|等我|等你|收到|明白了|知道了|开始了|这就去|这就改|搞定了|完事了|好了|我看看/.test(t1);
    if (fromPeer && receipt) return; // 机械回执：不进上下文（群里照样看得到）
    // ⚠️ 2026-10-26：**不管发送者是谁**，只要整句就是个"等你/等我"的空壳就不记。
    //    为什么这条要独立于 `fromPeer`：她自己的话也会走这条路（回显 / 伪造 event 里
    //    `user_id` 是她自己 ⇒ 不在同类池里 ⇒ `fromPeer=false`）⇒ 单靠上面那条拦不住 ✗
    if (isEchoReceipt(t1)) return;
  }

  // ⚠️⚠️ 2026-09-20 加（用户抓到的真实案例：**她把「白天」记到错的人头上**）：
  //
  //    上下文里引用只显示成 `[引用#-795241984]` —— 模型**看不到被引的是谁、说了什么**，
  //    于是几轮之后就把话归错人。真实链条（群 200000006）：
  //      羽衫: 可是我这边是白天诶          ← 「白天」是**羽衫**说的
  //      …（她正确接了两轮）…
  //      26无线电讯号: 睡觉了 / 她说「白天还睡觉啊」
  //      26无线电讯号: [引用#-795241984] 你跑美国了是吧   ← 引用的其实是**她自己**那句话
  //      她: 谁跑美国了（**是你说白天**，我才问的 ✗      ← 归错人了
  //
  //    ⚠️ 用户还提了「为什么不能把编号换成群昵称加编号」——
  //       我们的做法**比那个更好**：能查到就显示「**引用谁说的 + 原文**」。
  //    ⚠️⚠️ 2026-09-20 再改：**优先用调用方查好的**（`bot.fetchQuoted()` 走 OneBot 的
  //       `get_msg`，连**不在本地缓冲里**的消息也能拿到"谁说的 + 原文"）；
  //       查不到才退回本地缓冲查找。显示见 `contextText()`。
  let replyTo = null;
  {
    const segs0 = Array.isArray(event.message) ? event.message : [];
    const rid = String(segs0.find((s) => s && s.type === 'reply')?.data?.id ?? '').trim();
    const given = parsed.replyTo;
    if (given && (given.name || given.text)) {
      replyTo = {
        id: rid || String(given.id ?? ''),
        self: given.self === true || given.fromBot === true,
        name: String(given.name ?? ''),
        text: String(given.text ?? '').slice(0, 60),
      };
    } else if (rid) {
      const hit = list.find((m) => m.messageId && String(m.messageId) === rid);
      replyTo = hit
        ? {
            id: rid,
            self: hit.self === true,
            name: String(hit.name ?? ''),
            text: String(hit.text ?? '').slice(0, 60),
          }
        : { id: rid }; // 不在缓冲里 → 只留 id（显示成编号，聊胜于无）
    }
  }

  list.push({
    name: event.sender?.card || event.sender?.nickname || String(event.user_id),
    userId: String(event.user_id),
    // ⚠️ 记 message_id：剔除「当前这条」时靠它，别靠文本比对（见 contextText 的注释）
    messageId: event.message_id !== undefined ? String(event.message_id) : '',
    text,
    replyTo,
    atMe: parsed.isAtMe === true,
    time: Date.now(),
    // ⚠️⚠️ 把图片的 `file` 也存下来（2026-09-13 加）。
    //
    //    用户反馈：群里 大豆 发了张「MRT 足铁」的图，陌拜说「神了」，
    //    机器人回「神什么了，发我看」—— **它看不到那张图**。
    //    后来又有人说「神在原后面」（那是接着那张图玩的语序梗），
    //    它还是「这什么暗号，我又不懂了」。
    //
    //    根因：`recent` 只存文本，图片消息被存成「（发了一张图）」——
    //    **`file` 丢了**，所以后面无论谁提那张图，它都没有图可看。
    //
    //    现在把 `file` 存下来，`handle` 里发现「当前消息在指代前面的东西」时
    //    可以把这几张图**补做识别**（见 `recentImages` + bot.js 里那段）。
    imageFiles: Array.isArray(parsed.imageFiles) ? parsed.imageFiles.slice(0, 4) : [],
    // ⚠️⚠️ 2026-09-26 加：**这一条 @ 了谁**（人名，不是 QQ 号）。
    //
    //    用户截图：有人引用她的话、再 `@她 @一个小阿萨 他说的` ——
    //    她答「哪个他，就这么一句他说的，名字呢（」✗。
    //    查 `state/recent.json`，存进去的只有「他说的」：**@ 段被整个丢掉了**，
    //    她确实无从知道"他"是谁。⚠️ 名字只能自己反查 ——
    //    SnowLuma 的 at 段（→事件方向）只给 `qq`、**不给 `name`**。
    //
    //    ⚠️⚠️ **为什么不直接把 `@名字` 拼进 `text`**（我第一版就是这么干的，
    //       被回归打了回来）：`text` **身兼两职** ——
    //         ① 进上下文给她看；② `contextText()` 靠**文本相等**剔除当前这一条。
    //       而 @ 的号**不一定是她自己**，那些 at 段就会变成正文里凭空多出来的
    //       `@某人` ⇒ 下游的关键词 / 表情标记匹配全被打乱 ✗。
    //       （回归实测：`face`「文本正常」「分条后发出了 1 张图（实际 0 张）」、
    //         `follow-up` 等正文超时。）
    //    ⇒ 所以**单独存一个字段**，只在 `contextText()` 往外拼的时候才可见。
    atNames: Array.isArray(parsed.atNames)
      ? parsed.atNames.map(String).filter(Boolean).slice(0, 3)
      : [],
  });

 // ⚠️ 缓冲区**按条数**留（2026-09-13：「只要是多少条范围内都得看进来」）。
  //    时间上限只做很宽兜底 —— 原来这里是 `config.context.maxAgeMs`（默认 30 分钟），
  //    那条「足球门」就是被它删掉的。
  const maxAge = bufferMaxAge(event);
  const now = Date.now();
  const trimmed = list.filter((m) => now - m.time < maxAge).slice(-BUFFER_MAX);
  store.set(key, trimmed);
  scheduleSave();
}

/**
 * 取「最近这几条消息里附带的图片 file」—— 给「当前消息在指代前面那张图」用。
 *
 * ⚠️ 场景（2026-09-13，用户反馈）：
 *    大豆发了张图 → 陌拜说「神了」 → 机器人回「神什么了，发我看」
 *    → 有人接着说「神在原后面」（接着那张图玩的梗）
 *    **机器人看不到图，所以完全接不上。**
 *    这个函数就是让它在这种时候能把那几张图**补做一次识别**。
 *
 * @param {string} groupId
 * @param {{excludeIds?: string[], maxAgeMs?: number, limit?: number}} [opts]
 * @returns {Array<{file:string, name:string}>}
 */
export function recentImages(groupId, opts = {}) {
  const list = store.get(String(groupId)) ?? [];
  const now = Date.now();
  const maxAge = opts.maxAgeMs ?? 5 * 60 * 1000;
  const exclude = (opts.excludeIds ?? []).map(String);
  const out = [];
  // 从新到旧，最近的优先
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (now - m.time > maxAge) continue;
    if (m.messageId && exclude.includes(m.messageId)) continue;
    for (const f of m.imageFiles ?? []) {
      // ⚠️ 2026-10-02：**把"什么时候发的"一起带出去**（`time`）。
      //    用户问：「我补充的消息是在图片后几条消息之后的，这样能不能进图片补充？」
      //    现实是：图只按"最近 N 张"带进上下文，**不记录"哪句话在说哪张图"** ——
      //    所以他过几条才补一句「这是**昨晚的**照片」时，她只能靠猜是哪张，猜不中就当成现在 ✗
      //    ⇒ 带上时间，让提示词里能写「<主人> 5 分钟前发的这张图」——
      //      那句"昨晚的"就对得上号了（详见 `bot.js` 里拼"来源"那两处）。
      if (f && !out.some((x) => x.file === f)) out.push({ file: f, name: m.name, time: m.time });
    }
    if (out.length >= (opts.limit ?? 2)) break;
  }
  return out.slice(0, opts.limit ?? 2);
}

/**
 * 记一条**机器人自己**发的消息。
 *
 * ⚠️ 这个非常关键：不记自己的发言，模型就不知道上一句自己说了什么，
 *    于是群友说「你刚才说的那句」时它会一脸茫然，甚至把群友的话当成自己的
 *    （真实踩过：它去复述对方的消息，然后反问「你是想说这句吗」）。
 */
/**
 * 把**她自己发出去的话**记进这个群的上下文。
 *
 * @param {object} event 借一个群消息的形状（只用 group_id）
 * @param {string} text 她说的话（不带 @ 段那种）
 * @param {string} [messageId] 这条消息的 `message_id`
 *   ⚠️ 2026-09-15 晚加：**群友引用她**的时候要靠它认出"被引的是她自己发的"
 *      （见 `isOwnMessage` / `bot.isQuoteOfMe`）。能拿到就传 —— 拿不到也只是
 *      少一条兜底（主力判据是 `bot.myMsgIds`）。
 */
/**
 * 回填「这条消息引用的是谁、说了什么」—— 由 `bot.js` 查完 `get_msg` 之后调用。
 *
 * ⚠️⚠️ 2026-09-20 加这个函数的原因（**是我自己引入的回归**）：
 *    我一开始是在 `onRaw` 里先 `await fetchQuoted(payload)` **再** `remember` ——
 *    结果**"记上下文"被一次网络调用拖慢**，而 `handle` 是异步的：
 *    用户连发两条时，第二条刚发出、`remember` 还没跑完，**她就已经在读上下文生成回复了**
 *    ⇒ 表现就是「**没读到上文**」。真实案例（群 200000001，01:06）：
 *      <主人> 发「对」→ 紧接着「f3加f4也可以调」；她只看到前者，
 *      回成「对什么对，都困得只会说单字了（」—— 完全没接 MC 那个话题。
 *    ⇒ 所以改成：**先立刻 `remember`（不等查询）**，查到了再用这个函数**回填**。
 *    ⚠️ 代价：本条消息**自己**的引用信息会晚几十毫秒；但"**别人引用她**"的那些
 *      早在别人发消息时就存好了，回答时用不到本条自己的引用 —— 不影响。
 */
export function fillReplyInfo(groupId, messageId, info) {
  if (!info) return false;
  const list = store.get(String(groupId));
  if (!list?.length) return false;
  const id = String(messageId ?? '');
  if (!id) return false;
  const hit = list.find((m) => m.messageId && String(m.messageId) === id);
  if (!hit) return false;
  hit.replyTo = {
    id: hit.replyTo?.id || '',
    self: info.self === true,
    name: String(info.name ?? ''),
    text: String(info.text ?? '').slice(0, 60),
  };
  scheduleSave();
  return true;
}

export function rememberBot(event, text, messageId = '') {
  if (!config.context?.enable) return;
  // ⚠️ 2026-10-03：同 `remember()` —— **私聊也要记她自己说的话**
  //    （不然她说过的"早点睡吧"、答应过的事，第二天自己都不记得）
  const mt = event?.message_type;
  if (mt !== 'group' && mt !== 'private') return;
  // ⚠️⚠️ 2026-10-16 加（用户：「**这种指令相关的消息不要进上下文**，比如按这个来」）——
  //    判据是用户选的：「**上游是主人**」。
  //    群里主人跟她说了话（多半是给活干），她那句回执（「行，就按这个来，等我一下」）
  //    就是**执行回执**，不是聊天内容 ⇒ 不该进上下文 ✗
  //    ⚠️ 实测代价（<主人> 截图，群 200000007）：她在群里回了这么一句，
  //       旁边的爱音把它当台词接，追问「**等我一下是等谁啊**」✗
  //    ⚠️ 消息**照常发出去**（群友看得见）—— 只是**不写进上下文** ✓
  //    ⚠️ 只管**群里**：私聊主人时她的回复照旧记
  //       （不然她就不记得跟主人聊过什么、答应过什么了 ✗）
  // ⚠️⚠️ 2026-10-16 加（用户：「**这种指令相关的消息不要进上下文**，比如按这个来」）——
  //    判据是用户选的「**上游是主人**」。
  //    ⚠️⚠️ 但**光这一条不够宽**（`quest` 套件当场抓到的误伤）：
  //      `sendChatLike`（剧情 / 日常事件 / 主动发言）**伪造的 event** 里 `user_id`
  //      可能就正好是主人（测试里 `ownerQQ` 还跟 `selfId` 撞成同一个占位符）
  //      ⇒ 把她**主动说的话**也一起拦了 ✗（`test/quest.js` 报「sendChatLike 发的句子
  //      进了她自己的聊天上下文」红 ✗）
  //    ⇒ 再加一条：**这句话本身得像个"执行回执"**（短 + 那几种说法）✓
  //      「行，就按这个来，等我一下」✓ 命中；「今天店里有个客人落了包…」✗ 不命中 ✓
  {
    const t1 = String(text ?? '').trim();
    const ownerUp = String(config.ownerQQ ?? '') === String(event?.user_id ?? '');
    /* ⚠️⚠️ 2026-10-25 加：**同类池的号触发的回执，也不该进上下文**
     *
     *    用户：「**行，就往这个方向走，等我一下（ 这种自动回复不应该进上下文，
     *    要不然 bot 会搞不明白**」
     *
     *    现场（截图）：两个号各自都能看见对方的回执 →
     *      Anon：「（这段话怎么听着跟刚才那句一模一样……）」
     *      —— 它把对方那句机械回执当成"台词"在读，当然觉得重复 ✗
     *
     *    根源：上面那条闸只判 `ownerUp`（**主人**触发的才算执行回执）。
     *      可剧情里是**两个机器人互相触发**（同类池）⇒ `ownerUp=false` ⇒ 回执照样进上下文 ✗
     *    ⇒ 把"同类池的号"也算成"上游是机器人"✓
     */
    const peerUp = (() => {
      try {
        const gid = String(event?.group_id ?? '');
        if (!gid) return false;
        const uid = String(event?.user_id ?? '');
        if (!uid) return false;
        return peersFor(gid).map(String).includes(uid);
      } catch {
        return false;
      }
    })();
    const receipt =
      t1.length <= 30 &&
      /按这个来|按这个做|等我一下|等我|等你|收到|明白了|知道了|开始了|这就去|这就改|搞定了|完事了|好了|我看看/.test(t1);
    /* ⚠️⚠️⚠️ 2026-10-26 改（用户：「**就是 bot 回复指令的固定句子进上下文而且还没修好**」）
     *
     *    ① `ownerUp || peerUp` 那道前置**留着**（2026-10-16 定的原行为，别动）；
     *    ② **另加一条不看上游的窄判据** `isEchoReceipt()` —— 因为 `sendChatLike` 那条路
     *       **伪造的 event** 里 `user_id` 往往是她自己 ⇒ 两条都不成立 ⇒ 判据形同虚设 ✗
     *
     *    实证（`state/recent.json`，群 200000010）：
     *      18:29:21 uid=__self__「行，那我等你（」← 从回执抄出来的镜像句，进上下文了
     *      ⇒ 下一轮她又读到，继续"等你"，两个号一路互相接 ✗✗
     *
     *    ⚠️ 窄判据必须是**整句就是个"等你/等我"的空壳**（`isEchoReceipt` 里那几个形态）。
     *      用宽正则不加前置会误杀她正常的短句 —— 实测（2026-10-26 我第一版就踩了）：
     *        「这一遍也没白说，我不是躺好了嘛」「钥匙明天早上我等你，别迟到」
     *        「她要是还盯着你，那就是在等你再往前一点」← 全是**正常剧情台词**，被删了 ✗
     *    ⚠️ 消息**照常发出去**（群里看得见），只是**不写进上下文**。
     */
    if (mt === 'group' && (ownerUp || peerUp) && receipt) return;
    if (mt === 'group' && isEchoReceipt(t1)) return;
  }
  // ⚠️⚠️ 2026-10-16 再加（用户截图：**剧情结算面板**发到了群里，旁边的爱音追问
  //    「你这条是什么东西啊。"好感度 +3"、"参与 2 人"……**你那边还带结算面板的？**」✗）——
  //    她自己那类**系统面板**（`【本次剧情结束·好结局】好感度 +3（参与 2 人）：…`）：
  //    **照发**（用户要看的），但**不进上下文** —— 那是系统信息，不是聊天内容 ✗
  //    不然旁边的号会拿它接话，还会把"好感度 / 参与人数"这种内部词抖到群里 ✗
  //    ⚠️ 判据故意**窄**：以 `【` 打头 **且** 带「好感度 / 参与 N 人 / A → B」这类面板特征，
  //       免得把「【标题】链接」那种正常分享也误杀 ✓
  {
    const t0 = String(text ?? '');
    if (/^\s*【/.test(t0) && /好感度|参与\s*\d+\s*人|\d+\s*→\s*\d+/.test(t0)) return;
  }
  // ⚠️ 这里原来还有一道 `limit <= 0` 的闸门 —— 那个 `limit` 是**给模型的窗口**，
  //    不是缓冲区大小。用它当"要不要记"的开关是错位的（窗口设小一点就不记了）。
  //    缓冲区该不该记，只看 context.enable。

  const key = contextKey(event);
  const list = store.get(key) ?? [];

  const body = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_MSG_CHARS);
  if (!body) return; // 纯表情包不占位，免得刷屏

  // ⚠️ 必须在 push 自己这条**之前**更新语气计数 ——
  //    noteTone 里的 lastHuman() 要拿"刚被回答的那条"。
  noteTone(key, body);

 // ⚠️ 昵称跟着自称走（2026-09-13：「祥子的话遇到没看过 MyGO 的
  //    很容易误认为骆驼祥子」）—— 自己在上下文里显示成「你（Saki）」，
  //    否则模型会照抄那个名字当自称。
  list.push({
    name: `你（${persona.selfName()}）`,
    userId: '__self__',
    text: body,
    atMe: false,
    self: true,
    time: Date.now(),
    // ⚠️ 记下 message_id：群友**引用她**时要靠它认出来（见 `isOwnMessage`）
    messageId: String(messageId ?? '').trim(),
  });

  // 同上：按条数留，时间只做宽兜底
  const maxAge = bufferMaxAge(event);
  const now = Date.now();
  store.set(key, list.filter((m) => now - m.time < maxAge).slice(-BUFFER_MAX));
  scheduleSave();
}

/**
 * 一条消息"是什么时候的" —— 给人（模型）看的写法。
 *
 * ⚠️⚠️ 2026-10-03 改。用户原话：「机器人**不知道上下文具体的对应时间**，
 *    会把**半小时之前的事当成刚发生的**」+「前一天和她说睡觉了，后一天问她睡了多久，
 *    也不能计算出来」。
 *
 *    老写法只有两档：`N秒前` / `N分钟前` ⇒
 *      · 8 小时前那条会写成「**480分钟前**」—— 读起来跟「5 分钟前」没区别；
 *      · **没有绝对时间**可对照 ⇒ 跨天的时间差（昨晚 23:40 → 今早 8:00）根本算不出来 ✗
 *
 *    ⇒ 现在给**绝对时间 + 人话相对时间**：`昨天 23:40（8 小时前）`。
 *      跨天的还会带「昨天 / 前天 / N 天前」。
 */
function humanWhen(t, now = Date.now()) {
  const d = new Date(t);
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const dayStart = (x) => {
    const y = new Date(x);
    y.setHours(0, 0, 0, 0);
    return y.getTime();
  };
  const days = Math.round((dayStart(now) - dayStart(t)) / 86400000);
  /* ALREADY_PATCHED_DAY_TAG — 2026-12-01 改：跨天给**具体日期**，不再给「N 天前」
   *   现场：她在思考链里算出了「今天是 12-01，那个『11月29号』对不上」，
   *   但因为记录里只有「3 天前」，她没法把「后天」换算成日期，最后照旧答了 ✗
   *   ⇒ 昨天/前天保留（短、无歧义），更早的给 `11/29` 这种具体日期。
   *   ⚠️ 字数不变：`3 天前 ` 是 6 字，`11/29 ` 也是 6 字 ✓ */
  const dayTag =
    days <= 0
      ? ''
      : days === 1
        ? '昨天 '
        : days === 2
          ? '前天 '
          : `${d.getMonth() + 1}/${d.getDate()} `;
  /* ⚠️⚠️ 2026-11-27 改（用户：「不可能QQ消息平均字数会到100字每条」）——
   *   原来每条前缀是 `昵称(QQ号)（12:56（10 分钟前））`，光前缀就 30+ 字，
   *   而正文常常只有十来个字 ⇒ 50 条能塞 2648 字，**实际内容只有六七百字** ✗
   *   ⇒ 时间只留 `HH:MM`（跨天带"昨天/前天"）；"几分钟前"这种相对时间
   *     每轮都在变、还占字数，去掉（真要判断远近，看 `最近群里在聊什么` 的顺序就行）✓ */
  return `${dayTag}${hhmm}`;
}

/**
 * 拼成给模型看的上下文文本。
 *
 * ⚠️⚠️ 窗口是**按条数**的，**不按时间**（2026-09-13 要求）。
 *
 *    用户原话：「看上文不仅要看最近时间的消息，**只要是多少条范围内都得看进来**」。
 *
 *    起因（截图）：群里先说「心上江渡轮站那个入口太像足球门了」，
 *    几分钟后 <主人> 问「准备改成什么球门」，机器人答「……什么球门，你要改哪个」。
 *    —— 前一条**不在它看到的上下文里**。
 *
 *    现在取**最后 `context.maxMessages` 条**（默认 15），
 *    一条消息只要还在这 15 条之内，**不管它是几秒前还是半小时前**都会给模型。
 *
 * @param {string} groupId
 * @param {string} excludeText 当前这条消息的内容（避免重复出现）
 * @param {string[]} [excludeIds]
 * @param {{limit?:number}} [opts]
 */
/**
 * 最近 n 条发言「分别是谁说的」（2026-10-05 加）。
 *
 * ⚠️ 用途：判断**群里是不是只剩两个机器人在互相说话**了 ——
 *    见 `bot.js` 的 `botOnlyChain()`。
 *    用户原话：「加个机器人之间的对话到这种**他们自己觉得应该停的时候就停**吧，
 *    要不然会像现在这样**一直发下去**」。
 *
 * @param {string} groupId
 * @param {number} [n]
 * @returns {{userId:string, self:boolean, at:number}[]} 从早到晚
 */
/**
 * 这条消息**引用的是谁**（`{id, self, name, text}`，没引用/查不到就是 null）。
 *
 * ⚠️ 「说话判断」要用它：只看到 `[引用#数字]` 时，judge 会把"有引用"当成
 *    "引用我的话"而放行，于是去接一句本来不该接的（真实踩过）。
 * ⚠️ 归属是异步回填的 ⇒ 判定那一刻可能还是 null，调用方要按"看不出是谁"处理。
 */
export function replyTargetOf(groupId, messageId) {
  const list = store.get(String(groupId ?? ''));
  const id = String(messageId ?? '');
  if (!list?.length || !id) return null;
  const hit = list.find((m) => m.messageId && String(m.messageId) === id);
  return hit?.replyTo ?? null;
}

export function speakers(groupId, n = 8) {  const list = store.get(String(groupId)) ?? [];
  return list.slice(-Math.max(1, n)).map((m) => ({
    userId: String(m.userId ?? ''),
    self: m.self === true,
    at: Number(m.time) || 0,
  }));
}

/**
 * 最近几条消息的**原始条目**（从早到晚）—— 给「该引用哪一条」那段用。
 *
 * ⚠️ 2026-10-13 加（用户要求：「现在该引用哪条也不是很准，因为有时会合并消息，
 *    要引用时也先用模型判定一遍该引用哪条消息吧」）。
 *
 * 为什么不能拿 `contextText()` 凑：那是**给人看的文本**（带时间前缀、
 * 会把当前那条剔除、还会压缩空格），里面**没有 message_id** ——
 * 而引用框要的是 id。所以这里给一份"带 id 的原始列表" ✓
 *
 * ⚠️ **必须原样给**（别在这里筛人）：`self` 过滤交给调用方 ——
 *    她自己的消息也要让模型看见（不然"我在回他上面那句"就断链了），
 *    只是**不许被选成引用目标**（在 `pickQuoteTarget` 里排掉）。
 *
 * @param {string} groupId
 * @param {number} [n] 取最近几条
 * @returns {{messageId:string, name:string, userId:string, text:string, time:number, self:boolean, atMe:boolean}[]}
 */
export function recentItems(groupId, n = 8) {
  const list = store.get(String(groupId)) ?? [];
  return list
    .slice(-Math.max(1, n))
    .map((m) => ({
      messageId: String(m.messageId ?? '').trim(),
      name: String(m.name ?? ''),
      userId: String(m.userId ?? ''),
      text: String(m.text ?? ''),
      time: Number(m.time) || 0,
      self: m.self === true,
      atMe: m.atMe === true,
    }))
    .filter((m) => m.messageId);
}

/**
 * 这个群**最后一条消息**是什么时候（2026-10-05 加）。
 *
 * ⚠️ 用途：「同类机器人」主动搭话要用它判**冷场**（见 `src/peer-chat.js`）。
 * ⚠️ 只要时间戳、不要内容 —— 那边不需要 `contextText` 那一大套清洗。
 *
 * @returns {number} 毫秒时间戳；没有记录时返回 0
 */
/**
 * **我自己**上次在这个群说话是什么时候（毫秒时间戳；没有返回 0）。
 *
 * ⚠️ 2026-10-06 加（用户：「**为什么 saki 没有主动接上这句话**」）：
 *    用来区分两种"同类说话"——
 *      · 她**刚跟它说过话**（她 @ 了它 / 它回她）⇒ 那是她自己挑起的对话，**要接**；
 *      · 她**没说话、它自己在那儿演剧情** ⇒ **不接**（接了就变成两边互相接剧情台词）。
 */
/* ⚠️⚠️⚠️ 2026-11-28 加：**跨场景最近消息**（用户点名的设计）——
 *
 *   用户原话：「要同步的话可以只同步固定字数的消息，在私聊就把在群里的我和她回复我的消息
 *   拼进最近聊天历史，在群聊则相反，但是要标注这是群聊或者私聊，
 *   要不然容易和当前聊天的历史弄混」。
 *
 *   为什么单独做这一层：（`owner-recent` 那条是"大事"，6 小时攒一次，来不及解决
 *   「他刚在群里说了句、转头私聊问我」这种即时断层）。
 *
 *   · 在**私聊** ⇒ 取**所有群**里「他说的 + 她回的」最近几轮
 *   · 在**群聊** ⇒ 取**私聊**里「他说的 + 她回的」最近几轮
 *   · 字数固定上限（默认 800 字），超了从最旧的开始丢
 *   · ⚠️ **必须带来源标注**：不标她就当成"你俩刚聊天说的"，会把两边混成一段对话 ✗
 *   · ⚠️ 只收**他和她**（别人的话不跨场景搬，那属于群聊该管的事）
 */
export function crossSceneText(event, { maxChars = 800, ownerQQ = '' } = {}) {
  try {
    if (!config.context?.enable) return '';
    const isDm = String(event?.message_type ?? '') === 'private';
    const who = String(ownerQQ || config.ownerQQ || '');
    const cap = Math.max(200, Number(maxChars) || 800);
    const rows = [];
    const push = (m, tag) => {
      const tx = String(m?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
      if (!tx) return;
      /* ⚠️ 纯占位符不收（`[图片]` / `[表情包]` / `（发了张图）` 这类）——
       *   它们占 800 字的额度、却一个字的有效信息都没有 ✗ */
      if (/^[\[（(【][^\[\]（）()【】]{0,12}[\])）】]$/.test(tx)) return;
      if (/^（[^（）]{0,12}）$/.test(tx) && /图|表情|语音|视频|文件/.test(tx)) return;
      const own = !!m.self;
      // 只收「他说的」和「她自己说的」
      if (!own && (!who || String(m.userId ?? '') !== who)) return;
      rows.push({ t: Number(m.time) || 0, tag, own, tx });
    };
    if (isDm) {
      // 私聊 ⇒ 翻所有群桶
      for (const [key, arr] of store) {
        if (/^dm:/.test(String(key))) continue;
        const gid = String(key);
        for (const m of arr ?? []) push(m, `群${gid.slice(-4)}`);
      }
    } else {
      // 群聊 ⇒ 翻私聊桶（这里只认主人那个）
      if (who) {
        for (const m of store.get(`dm:${who}`) ?? []) push(m, '私聊');
      }
    }
    if (!rows.length) return '';
    rows.sort((a, b) => a.t - b.t);
    // 从最新往回累加，装不下就停（保证"最近的"一定在）
    const picked = [];
    let used = 0;
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const line = `${rows[i].tag}｜${rows[i].own ? '你' : '他'}：${rows[i].tx}`;
      if (used + line.length > cap) break;
      used += line.length + 1;
      picked.unshift(line);
    }
    if (!picked.length) return '';
    const head = isDm
      ? '【⚠️ 下面这些是**刚才在群里**说的，**不是这个私聊里**的 —— 别当成你俩刚聊的】'
      : '【⚠️ 下面这些是**刚才在私聊里**说的，**不是这个群里**的 —— 别当成群里刚聊的】';
    return `\n${head}\n${picked.join('\n')}\n`;
  } catch {
    return '';
  }
}

export function lastSelfAt(groupId) {
  const list = store.get(String(groupId)) ?? [];
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].self) return Number(list[i].time) || 0;
  }
  return 0;
}

export function lastAt(groupId) {
  const list = store.get(String(groupId)) ?? [];
  const last = list[list.length - 1];
  return Number(last?.time) || 0;
}

export function contextText(groupId, excludeText = '', excludeIds = [], opts = {}) {
  if (!config.context?.enable) return '';
  const stored = store.get(String(groupId)) ?? [];
  if (!stored.length) return '';

  // ⚠️ **按条数**取窗口（用户要求）。原来直接把整个 buffer 都塞进去，
  //    而 buffer 是被时间裁的 —— 等于窗口由时间决定。
  // ⚠️ 2026-10-03：**私聊用自己的默认条数**（更宽，默认 40）——
  //    私聊一天可能就说十几句，"最后 15 条"挡不住「昨天那句」。
  const isDm = /^dm:/.test(String(groupId ?? ''));
  const want = Number.isFinite(Number(opts.limit))
    ? Math.max(1, Number(opts.limit))
    : Math.max(
        1,
        Number(isDm ? (config.context?.dm?.maxMessages ?? 40) : (config.context?.maxMessages ?? 15)),
      );

  /* ⚠️⚠️ 2026-11-27 加（用户：「最好分段固定变化，例如攒够多少再删多少旧的，
   *   不会一直破坏缓存率」）——
   *
   *   原来是 `stored.slice(-want)`（滑窗：每来一条新消息整段左移一格）+ 外层再按字数截尾
   *   ⇒ 提示词里这段历史**每轮逐字全变** ⇒ 尾部永远缓存不上、每轮重算整段 ✗
   *   （云端把历史开到 5 万字之后，这一笔尤其贵。）
   *
   *   改成**按时间桶对齐**（默认 10 分钟一桶，`context.bucketMs` 可调）：
   *   · 同一条消息的桶号由**它自己的时间戳**算出来 ⇒ **已经定了的桶，内容永远不变** ✔
   *   · 新消息只追加进"当前桶"，桶满了自然固定
   *   · 只有"整桶加上去会超字数上限"时才丢掉**最旧的一整个桶**（一次删一段，
   *     而不是每轮挪一格）⇒ 稳定期里历史段逐字不变、缓存一直命中 ✓
   *
   *   ⚠️ 调用方明确给了 `opts.limit`（说话判定那条路只要几百字的气味）⇒ 仍走老的滑窗，
   *      它不在乎缓存，而且桶可能比 limit 大得多 ✗
   */
  /* ⚠️⚠️ 2026-12-02 加（用户：「那就用对齐啊，直接满 30 条再删掉前面 20 条」）——
   *   **按条数的批量滑窗**（比"每来一条挪一格"稳定得多）：
   *     · 没满 `capItems`（30）⇒ 全都给 —— 新消息只追加在末尾 ⇒ 前面的前缀逐字不动 ⇒ 缓存命中 ✓
   *     · 满了 ⇒ **一次性**砍到最近 `keepItems`（10）条 ⇒ 一次 miss，之后二十来轮又都命中 ✓
   *   平均命中率 ≈ 20/21，比逐条滑窗（几乎 0）好得多。
   *   ⚠️ 只给"明确传了 capItems"的调用方用（现在是说话判断那条路）；
   *     主聊天不传 ⇒ 照旧走下面的时间桶 + 字数上限，行为不变 ✓ */
  const capItems = Number(opts.capItems) > 0 ? Math.max(2, Number(opts.capItems)) : 0;
  const keepItems =
    Number(opts.keepItems) > 0 ? Math.max(1, Number(opts.keepItems)) : Math.max(1, Math.floor(capItems / 3));

  let list;
  if (capItems) {
    list = stored.length > capItems ? stored.slice(-keepItems) : stored;
  } else if (Number.isFinite(Number(opts.limit))) {
    list = stored.slice(-want);
  } else {
    const BUCKET_MS = Math.max(60000, Number(config.context?.bucketMs) || 10 * 60 * 1000);
    const charCap =
      Number(opts.maxChars) > 0
        ? Number(opts.maxChars)
        : Number(isDm ? (config.context?.dm?.maxChars ?? 3000) : (config.context?.maxChars ?? 1200));
    // 按时间桶分组（key 只由时间戳决定，锚点固定）
    const buckets = [];
    for (const m of stored) {
      const k = Math.floor((Number(m.time) || 0) / BUCKET_MS);
      const last = buckets[buckets.length - 1];
      if (!last || last.key !== k) buckets.push({ key: k, msgs: [m] });
      else last.msgs.push(m);
    }
    // 从最新桶往前收；超字数 / 超条数就**丢掉整桶**（边界始终对齐）
    const picked = [];
    let usedChars = 0;
    let usedMsgs = 0;
    for (let i = buckets.length - 1; i >= 0; i -= 1) {
      const b = buckets[i];
      const bChars = b.msgs.reduce((n, m) => n + String(m.text ?? '').length, 0);
      if (picked.length && usedChars + bChars > charCap) break;
      if (picked.length && usedMsgs + b.msgs.length > want) break;
      picked.unshift(b);
      usedChars += bChars;
      usedMsgs += b.msgs.length;
      if (usedChars >= charCap || usedMsgs >= want) break;
    }
    list = picked.flatMap((b) => b.msgs);
  }

  const now = Date.now();
  const lines = [];
  /* ⚠️ 2026-11-27：同一段里**同名不同人**的才需要带 QQ 号（见下面 lines.push 那里） */
  {
    const byName = new Map();
    for (const m of list) {
      const nm = String(m?.name ?? "").trim();
      const uid = String(m?.userId ?? "").trim();
      if (!nm || !uid) continue;
      if (!byName.has(nm)) byName.set(nm, new Set());
      byName.get(nm).add(uid);
    }
    for (const m of list) {
      const nm = String(m?.name ?? "").trim();
      m.__needId = (byName.get(nm)?.size ?? 0) > 1;
    }
  }
  // ⚠️ 2026-10-05：这次上下文里出现的「同款机器人」（见下面 `who` 那段）——
  //    收集起来在最前面统一解释一句。
  const botHits = [];
  // ⚠️ 2026-10-06：`peers` 池里那些"一起的号"（见下面 `isPeer`）—— 单独收集，单独解释
  const peerHits = [];
  // ⚠️⚠️ 2026-10-06 再加（用户：「同类池 + 昵称是**剧中人物名字** ⇒ 自动识别为
  //    **同世界的人**、放行并**识别角色**」）：认得出角色的那些号，单独收集 ——
  //    它们不是"一起的同类"这种笼统说法，而是**有名有姓的同世界的人**（素世、睦…）。
  const roleHits = [];
  for (const m of list) {
    // ⚠️ 跳过「当前这条」。**优先按 message_id 排除** —— 文本比对太脆弱：
    //    @机器人的剥离方式、tidy 的空格处理、连发消息合并，
    //    都会让两边的文本微妙不等，结果当前这句话又出现在上下文里，
    //    模型把它当成「前面有人说过」，于是答非所问（真实踩过）。
    //    文本比对只留作兜底。
    if (m.messageId && excludeIds.length && excludeIds.map(String).includes(String(m.messageId))) {
      continue;
    }
    if (excludeText && m.text === excludeText.slice(0, MAX_MSG_CHARS)) continue;
    // ⚠️ 2026-10-03：改成**绝对时间 + 人话相对时间**（`昨天 23:40（8 小时前）`）——
    //    老写法只有「N分钟前」，几小时前那条会被读成"刚发生"（见 `humanWhen` 的注释）。
    const when = humanWhen(m.time, now);
    // 自己发的要**显式标出来**，否则模型分不清哪句是自己说的
    //
    // ⚠️⚠️ 2026-10-05 加（用户：「saki 们并没有发现另一个人说话方式和自己很像，
    //    而且好像还把对面说的话当作自己说的话了」）：
    //    群里有**第二个用同一套人设跑的号**（用户让小豆也接入了 saki bot）。
    //    它说的话跟她**同名同款**（都自称 Saki、都在客服室上班）⇒
    //    上下文里只写「是der的小豆：…**它又不替我回消息**」的时候，模型会把
    //    它的立场/经历**当成她自己的**。实测：它说「想让它顶**我的班**啊」，
    //    她顺着答「让它顶**我的班**，我倒是没意见」—— 把别人的班当成了自己的 ✗
    //    ⇒ 名单里的号（`config.teach.bots`，调用方通过 `opts.isBot` 传进来）
    //      一律打上显眼标记，并在最前面统一解释清楚（见下面的 `head`）。
    const isBot = !m.self && m.userId && typeof opts.isBot === 'function' && opts.isBot(m.userId);
    // ⚠️⚠️ 2026-10-06 加（用户：「**要根据池里的QQ号昵称判断是群友还是一起的什么角色**」）：
    //    `peers`（按群配的同类池 —— 比如黑祥那个号）**以前没被标**，于是它在上下文里
    //    被当成**群友** ⇒ 她不知道那是"一起的另一个号"（实测：把人称说成了「他」）。
    //    ⇒ 单独标一类，而且**带昵称**：池里换了号、改了名，按当前昵称呈现就对了。
    const isPeer =
      !m.self && m.userId && typeof opts.isPeer === 'function' && opts.isPeer(m.userId);
    // ⚠️⚠️ 2026-10-06 加：**这个同类号是剧中的哪个角色**（昵称命中 `cast.md` 名册，
    //    判据在 `bot.peerRoleOf()` 里）。命中 ⇒ 它**不是一个含糊的"同类"**，
    //    而是她**认识的那个人**（素世、睦…）—— 标注要直接把名字写出来。
    const peerRole =
      isPeer && typeof opts.peerRole === 'function'
        ? String(opts.peerRole(m.userId, m.name || '') || '')
        : '';
    if (isBot) botHits.push(String(m.name || m.userId));
    if (isPeer) peerHits.push(String(m.name || m.userId));
    if (peerRole) roleHits.push(`${m.name || m.userId} = ${peerRole}`);
    const who = m.self
      ? '【你自己说的】'
      : peerRole
        ? `【⚠️ 「${m.name || m.userId}」是**${peerRole}** —— 你**认识的人**、跟你**活在同一个世界**，不是你、也不是普通群友】`
        : isPeer
          ? `【⚠️ 「${m.name || m.userId}」是**跟你一起的那个同类**（同类池里配的），不是你、也不是群友】`
          : isBot
            ? '【⚠️ 另一个在模仿你的家伙，不是你】'
            : '';
    /* ⚠️⚠️ 2026-11-30 改（现场 200000009 01:48）——
     *   提示词里明明写着 `<主人>（01:39）[@了你] 真的吗`，她的思考链却写「**这次没有@我**」
     *   ⇒ 判成"不该接"、去调了 `不接` 那个工具（被闸门拒了，白烧一轮思考 ✗）
     *   `[@了你]` 夹在「时间」和正文中间，太不起眼 ⇒ 换成 ❗ 开头，一眼能看见 ✓ */
    const at = m.atMe ? '❗@了你 ' : '';
    // ⚠️ 带上 QQ 号。用户反馈「多人高密度发言时还是认错人」——
    //    只给昵称的话，一堆人同时说话时很容易把事对错人。
    //    自己那行不用带（已经标了【你自己说的】）。
    const id = m.self || !m.userId ? '' : `(${m.userId})`;
    // ⚠️⚠️ 2026-09-19 修（用户报：她在群里字面发出 `[图片]` / `[表情包]`）：
    //    **根因是她照着上下文学**——别人发的图在我们这边是占位符 `[图片]`，
    //    她看到"是bro的大豆：[图片]"，就以为**方括号是能用的标记**，
    //    自己回复时也写一个 → 而那不是表情库里的名字 → 解析不出来 → 字面发进群 ✗
    //    （用户指出的关键：那几张图**不是同一张**、根本没触发斗图复读，
    //      所以这纯粹是"她模仿了占位符"，不是复读功能的问题。）
    //    ⇒ 给模型看的文本里**别用方括号**，直接说人话：`（发了张图）`。
    //      这样她学不到"方括号=标记"这个错概念；真要发表情，写法由表情清单单独教。
    // ⚠️⚠️ 2026-09-20 加：把 `[引用#id]` 换成**看得懂**的（被引内容在 remember() 里就存好了）。
    //    案例见 `remember()` 里那段注释：别人引用**她自己**说的话，而她的上下文里只有
    //    一个编号 ⇒ 看不到引的是谁 ⇒ 把「白天」归错了人。
    let body = String(m.text ?? '');
    if (m.replyTo?.id) {
      const who = m.replyTo.self
        ? '【引用你自己说的】'
        : m.replyTo.name
          ? `【引用${m.replyTo.name}说的】`
          : '【引用】';
      const quote = m.replyTo.text ? `：${m.replyTo.text}` : `（#${m.replyTo.id}）`;
      body = `${who}${quote} ${body.replace(/\[引用#[^\]]*\]/g, '').trim()}`.trim();
    }
    /* ⚠️⚠️ 2026-11-24 改（用户：「**表情包也要识图，但是要有分类**」）——
     *   原来所有图都换成同一句「（发了张图）」⇒ 她分不清那是**表情包**还是**截图/照片**，
     *   于是一个表情包也可能被她当成"他发我的图"去描述 ✗
     *   ⇒ 拆成两类，各给人话说法；**表情包那条必须放前面**（否则被图片那条先吃掉）✓ */
    body = body.replace(
      /\[(表情包|动画表情|贴纸|sticker)\]/gi,
      '（发了个表情包）',
    );
    body = body.replace(/\[(图片|照片|动图|gif|img|image)\]/gi, '（发了张图）');
    // ⚠️ 2026-09-29 加（用户截图：她复读群友那句时把 emoji 变成了字面的
    //    `[QQ表情][QQ表情][QQ表情]`，群友以为"她不能发表情"✗）：
    //    `QQ表情` 原来**漏在**上面那条正则外面 ⇒ 上下文里一直是方括号形式
    //    ⇒ 她既可能**复读出去**（已在 `repeat.js` 那边修掉），也可能**照着学**。
    //    ⇒ 一起换成人话。
    body = body.replace(/\[QQ表情\]/gi, '（发了个 QQ 表情）');
    // ⚠️ 2026-09-26：**这一条 @ 了谁** —— 和上面的 `[@了你]` 同一个位置、同一个口径。
    //    没有它的话，「他说的」这种话她根本无从知道在指谁
    //    （用户截图那次就是这个：`@她 @一个小阿萨 他说的` → 她答「哪个他…名字呢」✗）。
    const atWho =
      Array.isArray(m.atNames) && m.atNames.length ? `[@了${m.atNames.join('、')}] ` : '';
    /* ⚠️⚠️⚠️ 2026-12-20 加（用户：「**不是末尾，是图片在历史的哪里就拼到哪里**」）——
     *   这条消息带了图、而且 visionCache 里有识图描述 ⇒ 描述**直接接在这一行后面**
     *   （图片在聊天记录里在哪一行，描述就在哪一行）✓
     *   以前是另拼一段「群里早前发过的图」塞在末尾，跟消息对不上位置 ✗ */
    if (Array.isArray(m.imageFiles) && m.imageFiles.length) {
      try {
        const _imgs = visionCache.cachedDescriptions(m.imageFiles);
        if (_imgs.length) {
          const _d = _imgs
            .map((c) => String(c.desc ?? '').replace(/\s+/g, ' ').trim().slice(0, 500))
            .filter(Boolean)
            .join(' / ');
          if (_d) body += `（图里：${_d}）`;
        }
      } catch { /* 拿不到描述就照旧，仅有占位符 */ }
    }
    /* ⚠️ 2026-11-27：**QQ 号只在重名时才带** —— 原来每条都挂 `(10000004)`，
     *   10 个字省下来就是一段话；真重名了（两个"Anon"）才加号区分 ✓ */
    lines.push(`${who}${m.name}${m.__needId ? id : ""}（${when}）${at}${atWho}${body}`);
  }
  if (!lines.length) return '';
  // ⚠️⚠️ 2026-10-03 加（用户：「会把**半小时之前的事当成刚发生的**」）：
  //    跨度大的时候，光靠每条后面的括号还不够 —— 模型会把整段当成"刚刚的对话"。
  //    这里在**最前面**明确说一句：这些不是刚说的，按括号里的时间理解。
  const times = list.map((m) => Number(m.time) || 0).filter(Boolean);
  const oldest = times.length ? Math.min(...times) : now;
  const spanMs = now - oldest;
  const head =
    spanMs >= 3600000
      ? /* ALREADY_PATCHED_OLDEST_BUCKET —— 2026-12-03（用户：「最后一次缓存率还是在 80」）——
         *   实测两轮提示词的**唯一分歧**就是这句里的 `最早一条在 00:03` → `00:05`
         *   （聊天记录多了一条，`oldest` 跟着变）⇒ 从这里往后**整段全废** ✗
         *   ⇒ 这一处的时间也按 10 分钟桶取整（`11:03` → `11:00`），同一桶内多轮一字不变 ✓
         *   ⚠️ 只改这一处（"最早一条"本来只是粗粒度提示，不需要精确到分）；
         *     别处 `humanWhen` 照旧给精确时间。 */
        `（⚠️ 下面这些**不是刚刚发生的**：最早一条在 ${(() => {
          const dd = new Date(oldest);
          const mmb = String(Math.floor(dd.getMinutes() / 10) * 10).padStart(2, '0');
          return humanWhen(oldest, now).replace(/\d{2}$/, mmb);
        })()}，` +
        `离现在 **${Math.round(spanMs / 3600000)} 小时**。**按每条括号里的时间理解**，` +
        '别把它们当成刚说的事；他问"多久 / 多长时间"时，直接用括号里那个相对时间回答。）\n'
      : '';
  // ⚠️⚠️ 2026-10-06 加（用户：「要根据池里的QQ号昵称判断是群友还是一起的什么角色」）：
  //    `peers` 池里那些号（比如「黑祥」）和 `teach.bots`（别的机器人）是**两回事**，
  //    分开说 —— 池里的那个是"跟你一起演的那条线"，不是模仿者。
  // ⚠️⚠️ 2026-10-06 再改（用户问「拉个素世的 bot 填进同类池，她会认成一个世界的人吗」）：
  //    这里原来写的是「**跟你一起的那个同款号**」—— 那是**为黑祥一个号定制的措辞**
  //    （黑祥 = 另一个版本的她自己）⇒ 换一个**不是"另一个我"的角色**（比如素世）填进池里，
  //    这话就**把她带偏了**（她会以为对方是自己）。⇒ 改成中性的「**跟你一起的同类**」，
  //    具体是谁（另一个我 / 同住的人 / 同一个世界的人）由**人设**和昵称去说。
  const peerNote = peerHits.length
    ? (() => {
        const uniq = [...new Set(peerHits)];
        // ⚠️⚠️ 2026-10-16 加（用户截图，**当场露馅**）：
        //    她对同类说「**爱音就在我旁边呢**，我还能带上谁」——
        //    可**对面那个号就是爱音本人**（昵称 `Anon`）⇒ 对面直接问
        //    「诶？？？……等一下，祥祥。**你旁边那个爱音，是谁**」✗
        //    根因：这里只说了"是跟你一起的同类"，**没说"他就是剧里那个人"** ⇒
        //    模型把**昵称（Anon）**和**角色名（爱音）**当成两个人了 ✗
        //    （`cast.md` 里明明有「千早爱音 / 爱音 / Anon」这条对照 —— 但那份是**数据文件，不进聊天**）
        //    ⇒ 在这里用 `castRoleOf(昵称)` 把对照**当场点出来** ✓
        //    ⚠️ 这跟 AGENTS 那条铁律是同一件事：「角色的名字**就是他自己**，
        //      别当成第三个人」—— 对人设生效，对**同类号**同样要生效 ✓
        const pairs = uniq
          .map((n) => {
            let role = '';
            try {
              role = String(castRoleOf(n) || '').trim();
            } catch {}
            return role && role !== n ? `\`${n}\` 就是 **${role}**` : '';
          })
          .filter(Boolean);
        return (
          '⚠️ 下面提到的 —— **' +
          uniq.join('、') +
          '** 是**跟你一起的那个同类**（同类池里配的），**不是你、也不是群友**：\n' +
          (pairs.length
            ? '  · ⚠️⚠️ **他们各自就是剧里的那个人本人**：' +
              pairs.join('、') +
              ' —— 🚫 **别把他的名字当成第三个人** ✗\n' +
              '    （实测露馅：你说「爱音就在我旁边」，可对面那个号**就是爱音本人** ✗）\n'
            : '') +
          '  · 它演的剧情是**它自己那条线**；你自己的线在另一处，**别把两条当成一条**；\n' +
          '  · 谁先开口哪条线就归谁（代码里已经这么做了：后开口的一边会让位）；\n' +
          '  · ⚠️ **它跟你活在同一个世界里**（同一个住处 / 同一条时间线）——\n' +
          '    它说「家里」「门口」指的是**你们共用的那个地方**，不是它在别处；\n' +
          '  · 🚫 别把它说的当成你自己说的，也别把它当成普通群友去招呼。\n'
        );
      })()
    : '';
  // ⚠️ 2026-10-05：这次上下文里有「同款机器人」→ 最前面统一交代一遍。
  //    只靠行内那个标记不够显眼 —— 模型很容易顺着它的"我"继续说下去
  //    （用户看到的就是这个：对面说「顶我的班」，她答「顶我的班」）。
  const botNote = botHits.length
    ? '⚠️ 下面那位 —— **' +
      `${[...new Set(botHits)].join('、')}** 是**另一个跟你同名同款的号**，**不是你**：\n` +
      '  · 它说的「我」是**它自己** —— 它的班、它的活、它的东西、它做过的事，**都不是你的**；\n' +
      '  · 🚫 别顺着它说「我的…」，也别把它的经历当成你经历过的；\n' +
      '  · 别人说「你」的时候，先看清是在跟你说话、还是在跟它说话；\n' +
      // ⚠️ 2026-10-05 加（用户：「机器人之间的对话…该停的时候就停，要不然会一直发下去」）：
      //    代码那边有硬闸（`botOnlyChain`），这里再让她**自己意识上**也收着点 ——
      //    用户要的是"他们**自己觉得**应该停的时候就停"。
      '  · 🚫 **别陪着它一句一句来回刷** —— 搭一两句、没话了就停；\n' +
      '    真人有话要说的时候，你自然会接（不用靠一直跟它聊来显得热闹）。\n'
    : '';
  // ⚠️⚠️ 2026-10-06 加（用户：「同类池 + 昵称是剧中人物名 ⇒ 自动识别为同世界的人、
  //    放行并识别角色」）：**认得出角色的那些号 = 名册里的那个人本人**。
  //    这一段比 `peerNote` 更具体，所以放在它**前面**（模型先读到"这是素世本人"）。
  const roleNote = roleHits.length
    ? '⚠️⚠️ 这个群里有**你本来就认识的人**：**' +
      `${[...new Set(roleHits)].join('、')}** ——\n` +
      '  · 它**就是你故事里的那个人本人**（同名同一个人），**不是同名群友**，也不是"在模仿它的人"；\n' +
      '  · 所以跟它说话**按你们本来的关系来**（什么关系、什么口气，看你的人物名册里写的）；\n' +
      '  · 🚫 但**别做自我介绍**、别解释"你怎么会在群里" —— 就当它本来就在这儿；\n' +
      '  · 🚫 也别把它当成"跟着你的那个同类号"那种含糊说法 —— 它有名有姓。\n'
    : '';
  /* ⚠️⚠️ 2026-11-24 加（用户：「**群历史聊天给模型参考的时候要有权重，从近到远**」）——
   *   这里原来只有**顺序**（旧→新），没有任何"哪句是刚说的"标注 ⇒ 模型按篇幅平均看，
   *   经常放着最近那句不接。现场（截图）：他先回了个「对」、紧接着只 @ 了她一下，
   *   她回「啧，怎么又@我」，那个「对」完全没接 ✗
   *   ⇒ 把**最后一行**（最新那句）显式标出来，和 lite 那条路的标记口径一致 ✓
   * ⚠️ 2026-11-24 再改（用户：「**最新信息权重最高，历史权重随时间下降，不是不看，
   *   可能最新的消息和之前的消息有联系**」）——
   *   原来标的是「**先接它**」⇒ 她真的只接那一句、把它复述一遍（截图：Nova 说「图还没刷
   *   出来」，她回「诺斯那几张我这边也没刷出来」，纯复述，连带「几张」都是编的）✗
   *   ⇒ 改成"**权重最高**"，而不是"只管它" ✓ */
  if (lines.length) lines[lines.length - 1] += '　←（最近这句，权重最高；前面几句可能跟它是同一件事）';
  /* ⚠️⚠️⚠️ 2026-12-07 加 dayNote（用户：「还是有很多地方完全没有时间提示，
   *   老是把以前的事当作今天发生的」）——
   *   每条括号里**本来就有时间**（humanWhen 给了「昨天 23:40」「前天」「11/29」），
   *   但从来没交代"拿它来判断是哪天" ⇒
   *   现场（截图）：12-04 问过的事，12-06 她答成「他今天问的那些问题」✗
   *   ⇒ 常驻一句判据。⚠️ 这句**不含任何变量**（每轮一字不变）⇒ 不吃缓存 ✓ */
  const dayNote =
    '（⚠️ 每条开头括号里的时间就是**他说那句话的时候**：只有「HH:mm」= 今天；' +
    '带「昨天 / 前天 / 几月几日」的**不是今天** —— 提它们用「那天」「前几天」，' +
    '🚫 不许说成「今天」「刚才」。）\n';
  return roleNote + peerNote + botNote + dayNote + head + lines.join('\n');
}

/**
 * 取**上一条人类（非机器人）消息**。
 *
 * ⚠️ 为什么需要（2026-09-13 真实踩过）：
 *   用户分两条发 ——
 *     ①「现在服务器也可以导入地图画了，按 i 导入，按 p 放置」   ← 要记的内容
 *     ②「@机器人 记一下」                                      ← 只是触发词
 *   教学逻辑**只拿当前这条**去抽知识，于是「记一下」里没有可记的内容 →
 *   机器人回「这话里我没找出能记下来的信息。你直接说内容就行」——
 *   **明明内容就在上一句**。
 *
 * 所以教不出内容时，回退到上一条人类消息试试。
 *
 * @param {string|number} groupId
 * @param {{excludeIds?:string[], maxChars?:number}} [opts]
 * @returns {{name:string, text:string, userId:string, atMe:boolean, time:number, messageId:string}|null}
 */
export function lastHumanMessage(groupId, opts = {}) {
  const list = store.get(String(groupId)) ?? [];
  if (!list.length) return null;
  const exclude = (opts.excludeIds ?? []).map(String);
  const maxChars = opts.maxChars ?? MAX_MSG_CHARS;
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (m.self) continue; // 跳过自己说的
    if (m.messageId && exclude.includes(String(m.messageId))) continue;
    const text = String(m.text ?? '').trim();
    // ⚠️⚠️ 2026-09-18 修（用户截图：他**只 @ 了她一下**，她回「嗯？」而没接上一条）：
    //    「只 @ 她、一个字没打」的消息在缓冲里存成的是**占位符**「（@了机器人）」——
    //    它**不是空串**（6 个字 ≥ 4），于是把**真正有内容的那条挡住了**
    //    （他上一条是「起来看日出」，追接逻辑却拿到「（@了机器人）」→ 她当然只能回「嗯？」）✗
    //    修法：**去掉括号里的东西就什么都不剩**的，一律当成"没内容"跳过
    //    （「（图片）」「（表情）」这类也一并跳过 —— 它们同样不是可以接的话）。
    if (!text.replace(/[（(][^）)]*[）)]/g, '').trim()) continue;
    // 太短的（「对」「嗯」）不像知识内容
    if (text.length < 4) continue;
    if (text.length > maxChars * 2) continue;
    return {
      name: m.name ?? '',
      text,
      userId: String(m.userId ?? ''),
      atMe: !!m.atMe,
      // ⚠️ 2026-09-15 晚加：剧情那边要判断"她接的这句话是不是**这一段之后**才来的"
      //    （不是的话说明早就消化过了，别再塞回去）—— 所以时间戳和 message_id 都得带出来
      time: Number(m.time ?? 0),
      messageId: String(m.messageId ?? ''),
    };
  }
  return null;
}

/** 清掉某个群的上下文（比如被要求「清空对话」时） */
export function clear(groupId) {  store.delete(String(groupId));  tone.delete(String(groupId));
}

/**
 * ⚠️ 2026-10-07 加（用户：「**现在重点是聊天不要死磕一个点，要有进展变化**」）：
 * 取这个群**最近几条"机器人说的话"**（她自己的 + 传进来的那几个号）。
 *
 * 用途：剧情进行中，把这几条塞回给她看，并明说「这些已经说过了、别重复」——
 * 光在提示词里写"要有新东西"压不住，得让它**看见自己刚说过什么** ✓
 *
 * @param {string} groupId
 * @param {{n?:number, uids?:string[]}} opts `uids` = 另一个机器人的号
 * @returns {string[]} 由旧到新的正文
 */
export function lastBotLines(groupId, { n = 6, uids = [] } = {}) {
  const g = String(groupId ?? '');
  const arr = store.get(g);
  if (!Array.isArray(arr) || !arr.length) return [];
  const set = new Set((uids ?? []).map(String).filter(Boolean));
  return arr
    .filter((m) => m?.self === true || set.has(String(m?.userId ?? '')))
    .slice(-Math.max(1, Number(n) || 6))
    .map((m) => String(m?.text ?? '').trim())
    .filter(Boolean);
}

/**
 * ⚠️⚠️ 2026-11-06 加（用户：「**如果冷场的话应该去接同类的话，而不是自己新开话题**」）
 *
 * 拿**某个号**在窗口里最后说的 n 句。
 *
 * ⚠️ 为什么不复用 `lastBotLines`：那个函数的筛法是
 *   `m?.self === true || set.has(userId)` —— **她自己说的话也会混进来** ✗
 *   而这里要的正是"对方刚才说了什么"，混进自己的就成了自言自语。
 *   ⇒ 这里精确按 `userId` 匹配，并且**排除 `self === true`**（自己发的旁白 / 回话）✓
 *
 * @param {string} groupId
 * @param {string|number} uid 那个号的 QQ
 * @param {number} [n] 最多取几句（时间正序返回）
 * @returns {string[]}
 */
/**
 * ⚠️⚠️ 2026-11-25 加：**她自己**最近说过的话（`self === true`）。
 * ⚠️ 别用 `lastFromUid` —— 它明确排除她自己（`m?.self !== true`），取不到 ✗
 */
export function lastSelfText(groupId, n = 1) {
  const g = String(groupId ?? '');
  const arr = store.get(g);
  if (!Array.isArray(arr) || !arr.length) return [];
  return arr
    .filter((m) => m?.self === true)
    .slice(-Math.max(1, Number(n) || 1))
    .map((m) => String(m?.text ?? '').trim())
    .filter(Boolean);
}

export function lastFromUid(groupId, uid, n = 3) {
  const g = String(groupId ?? '');
  const u = String(uid ?? '').trim();
  if (!u) return [];
  const arr = store.get(g);
  if (!Array.isArray(arr) || !arr.length) return [];
  return arr
    .filter((m) => String(m?.userId ?? '') === u && m?.self !== true)
    .slice(-Math.max(1, Number(n) || 3))
    .map((m) => String(m?.text ?? '').trim())
    .filter(Boolean);
}

/**
 * ⚠️ 2026-10-07 加（`/清除剧情` 用）：把**某一段时间里、某几个人说的话**从上下文里抹掉。
 *
 * 用户报：「**清除剧情之后她们还在说推柜子出房间**」——
 * 光清剧情状态不够：**上下文里那些台词还在**（500 条窗口里留着），
 * 她们顺着上文接着演 ✗ 实测那一下 `recent` 里带"柜子"的有 **31 条**。
 *
 * @param {string} groupId
 * @param {{from?:number, to?:number, uids?:string[]}} opts
 *   `uids` 为空 = 窗口内**所有**人的消息都抹；给了就只抹这几个号说的（真人发言保留）
 * @returns {number} 抹掉几条
 */
export function dropWindow(groupId, { from = 0, to = 0, uids = [] } = {}) {
  const g = String(groupId ?? '');
  const arr = store.get(g);
  if (!Array.isArray(arr) || !arr.length) return 0;
  const set = new Set((uids ?? []).map(String).filter(Boolean));
  const f = Number(from) || 0;
  const t = Number(to) || Date.now();
  const keep = arr.filter((m) => {
    const at = Number(m?.time ?? 0) || 0;
    if (at < f || at > t) return true; // 窗口外 ⇒ 留着
    if (set.size && !set.has(String(m?.userId ?? ''))) return true; // 不是这几个号 ⇒ 留着
    return false; // 命中 ⇒ 抹掉
  });
  const n = arr.length - keep.length;
  if (n) {
    store.set(g, keep);
    scheduleSave();
  }
  return n;
}

/**
 * 这个群最近见过这条消息吗（按 `message_id`）。
 *
 * ⚠️ 用途（2026-09-15）：**掉线补看要去重**。
 *    重连之后会去拉群历史，把"掉线期间 @ 她的"补回来 ——
 *    但历史里也包含**这条连接已经处理过的**消息，
 *    不按 id 去重就会**同一个问题答两遍**。
 *    （另一道保险是 `time < listenStartedAt`，见 `bot.catchUpMissed()`。）
 */
export function hasMessageId(groupId, id) {
  const want = String(id ?? '');
  if (!want) return false;
  const list = store.get(String(groupId)) ?? [];
  return list.some((m) => m.messageId && String(m.messageId) === want);
}

/**
 * 这条 `message_id` 是不是**她自己发的**（缓冲里 `self: true` 那些）。
 *
 * ⚠️ 用途（2026-09-15 晚）：群友**引用她**的消息时要知道被引的是不是她 ——
 *    「引用但是没有 @ 机器人，应该也要直接回话」（<主人> 原话）。
 *    光靠 `bot.myMsgIds` 不够：那份只在内存、重启就空；
 *    这里再从上下文缓冲里兜一层（她自己发的都会进缓冲，见 `rememberBot`）。
 */
export function isOwnMessage(groupId, messageId) {
  const want = String(messageId ?? '').trim();
  if (!want) return false;
  const list = store.get(String(groupId)) ?? [];
  return list.some((m) => m.self && m.messageId && String(m.messageId) === want);
}

/**
 * 某条消息**后面还有几条**别人的消息（＝这条被"刷下去"了没有）。
 *
 * ⚠️ 2026-09-15 晚加（<主人> 截图：「有个 bug，**相邻消息引用了**」）：
 *    光看"她上次说话隔了几条"会误判 —— 她可能 7 分钟没说话，但**她要回的那条
 *    就是群里最新的一条**，这时候引用纯属多余（她的话紧跟着那句话，谁都看得出来）。
 *    所以"该不该引用"还要看：**她要回的那条后面有没有人再说话**。
 *
 * @returns {number} 后面的条数；`0` = 它就是最新的（＝相邻）；
 *   **-1 = 这条不在缓冲里**（不知道，调用方别当成"相邻"，也别当成"被刷下去了"）
 */
export function messagesAfterMe(groupId, messageId) {
  const want = String(messageId ?? '').trim();
  if (!want) return -1;
  const list = store.get(String(groupId)) ?? [];
  const i = list.findIndex((m) => m.messageId && String(m.messageId) === want);
  if (i < 0) return -1;
  return list.length - 1 - i;
}

/**
 * 她上一次说话之后，群里又来了**几条别人的消息**。
 *
 * ⚠️⚠️ 用途（2026-09-15 晚 <主人> 要求）：
 *    「如果检测到机器人自己发出的话距离要回复的那条消息已经**间隔 4 条以上**，
 *      就要**引用那条正在回复的消息**，这就是引用最有用的时候」。
 *    间隔大了，群里的人根本看不出她在答哪一句 —— 这时候引用才是真的有用。
 *
 * @returns {number} 别人的消息条数（**含当前这条**）；
 *   ⚠️ **缓冲里她压根没说过话 → 返回 -1（"不知道"）**，调用方**别把它当"间隔很大"**：
 *      用户的原话是「**检测到**间隔 4 条以上」—— 没检测出来就不该触发。
 *      不这么写的话，新群 / 刚重启（缓冲是空的）会变成"每条回复都引用"，
 *      又回到"满屏引用框像工单系统"那个老毛病（`e2e` 套件就是盯着这条的）。
 */
export function messagesSinceBotLast(groupId) {
  const list = store.get(String(groupId)) ?? [];
  let n = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].self) return n; // 数到她自己那条为止
    n++;
  }
  return -1; // 不知道（她在这个窗口里没说过话）
}

/**
 * 这个群**最后一条消息**是什么时候（毫秒时间戳）；没有记录返回 0。
 *
 * ⚠️ 用途（2026-09-13 要求）：工资余额抱怨要「**没人说话时**」才发 ——
 *    群里正聊得热闹的时候插一句"我工资没了"很突兀，
 *    而且会打断当前话题。所以在冷场时自言自语才自然。
 *
 * ⚠️ 注意这只反映**内存里最近 15 条**（`context.maxMessages`）的时间范围 ——
 *    最后一条就是最新的，够用。
 */
export function lastMessageAt(groupId) {
  const list = store.get(String(groupId)) ?? [];
  if (!list.length) return 0;
  return Number(list[list.length - 1].time) || 0;
}

export function clearAll() {
  store.clear();
  tone.clear();
}

/**
 * ⚠️ **测试专用**：直接拿到内部 store（或者把某条消息的时间改老）。
 *
 * 为什么需要：要验"25 分钟前的消息还在不在"这种逻辑，
 * 总不能真等 25 分钟 —— 必须能把时间戳往回拨。
 * 别的模块也有类似的口子（`spend.reload` / `balance.setLastForPreview`）。
 *
 * 生产代码**不要用它**。
 */
export function __storeForTest() {
  return store;
}

export function stats() {
  let total = 0;
  for (const list of store.values()) total += list.length;
  return { groups: store.size, messages: total };
}

// ⚠️⚠️ **恢复必须放在文件最后** —— 见上面那段「2026-09-20 修」的注释：
//    `reload()` 内部用 `const BUFFER_MAX`，而它定义在上面（253 行附近）。
//    放在它前面会抛 TDZ（`Cannot access 'BUFFER_MAX' before initialization`），
//    而且**没有任何日志**，只会表现为"重启又失忆了"。
reload();
