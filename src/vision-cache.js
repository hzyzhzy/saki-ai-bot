/**
 * 图片下载与识图缓存。
 *
 * 流程：群里有人发图 → 从 NapCat 取到图片文件 → 交给视觉模型描述 → 描述塞进提示词。
 *
 * 注意：NapCat 的 get_image 会返回一个本地路径，但那是**临时缓存**，
 * 随时可能被清掉。所以要立刻读进内存。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { log } from './log.js';
import { describeImage } from './vision.js';
import { isStickerSeg } from './message.js';

/** 图片描述缓存：key = 图片 file id，value = { text, at } */
const cache = new Map();
/** 缓存多久（毫秒）。同一张图反复发不用重复识图。 */
const CACHE_MS = 30 * 60 * 1000;
/** 同时最多识别几张（一次发 10 张图不能全烧掉） */
const MAX_IMAGES = 3;

function cleanCache() {
  const now = Date.now();
  for (const [k, v] of cache) {
    if (now - v.at > CACHE_MS) cache.delete(k);
  }
}

/**
 * 把「取图接口给的东西」变成图片字节。
 *
 * ⚠️⚠️ 2026-09-23 修 —— **换协议端引入的回归，藏了两周**：
 *
 *   `get_image` 返回的 `file` **不保证是本地路径**：
 *     · **NapCat**：本地文件路径（原来就按这个写的 ⇒ `readFileSync(p)` 能跑）
 *     · **SnowLuma**（2026-09 换过去的）：**http(s) URL**
 *       （`https://multimedia.nt.qq.com.cn/…`）
 *   ⇒ 老代码把 URL 当路径读 ⇒ 实测报：
 *   ```
 *   ENOENT: no such file or directory,
 *   open '…\qq-ai-bot\https:\multimedia.nt.qq.com.c…'
 *   ```
 *   ⇒ **识图从来一次都没成功过**，用户报了三次「她看不到图 / 机制还有bug」才挖到这儿。
 *     （表现很迷惑：她答得出"你能分清吗"这种话——因为那不用看图；但图里的内容她完全不知道。）
 *
 * ⚠️ 但那条 `log.debug` 把真相一直藏着的：`logLevel: info` 时**根本看不到** ✗
 *    （这次是临时开 debug 才一眼看见的。）
 *
 * 现在按形态分派：http(s) 下载 / `file://` 转路径 / `base64://` 与 `data:` 解码 / 其余当本地路径。
 * 两种协议端都能跑。
 */
export async function loadImageBytes(p) {
  const s = String(p ?? '');
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) {
    /* ⚠️ 2026-11-22：20 秒 → 45 秒。
     *   这台机器当前在 2.4G WiFi 上实测只有 ~0.45 MB/s，QQ 原图 3~5 MB
     *   就要 10 秒以上，图床再抖一下 20 秒根本不够 ⇒
     *   日志里两次 `取图失败（…jpg）：aborted due to timeout`，
     *   而她那条回复就跟图完全无关了（用户截图：「识图的内容是不是没进上下文」）✗ */
    const r = await fetch(s, { signal: AbortSignal.timeout(45000) });
    if (!r.ok) throw new Error(`下载图片 HTTP ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  }
  if (s.startsWith('file://')) return readFileSync(fileURLToPath(s));
  const b64 = s.startsWith('base64://')
    ? s.slice('base64://'.length)
    : /^data:image\/[a-z0-9.+-]+;base64,/i.test(s)
      ? s.slice(s.indexOf(',') + 1)
      : '';
  if (b64) return Buffer.from(b64, 'base64');
  return readFileSync(s);
}

/**
 * 取一张图的内容。
 * @param {(action:string,params:object)=>Promise<any>} call
 * @param {string} file 协议端给的 file 标识
 */
async function fetchImage(call, file) {
  /* ⚠️ 2026-11-22：**失败重试一次**。
   *   `aborted due to timeout` / 图床偶发 502 都是瞬时的，重试一次基本就过；
   *   不重试的话整条回复就跟图无关（用户截图那次就是一整张夜景照没读）✗ */
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await call('get_image', { file });
      const p = r?.data?.file ?? r?.file ?? r?.data?.url ?? r?.url;
      if (!p) {
        log.warn(`取图：协议端没给 file/url（${file}）`);
        return null;
      }
      return await loadImageBytes(p);
    } catch (e) {
      lastErr = e;
      if (attempt === 0) {
        log.debug(`取图第 1 次失败（${file}）：${e.message} ⇒ 重试`);
        await new Promise((res) => setTimeout(res, 700));
      }
    }
  }
  // ⚠️ 提到 warn：这条曾经是 debug，`logLevel: info` 下完全看不到，
  //    "她为什么看不到图"就查不出来（2026-09-23 实测）。
  log.warn(`取图失败（${file}）：${lastErr?.message ?? '未知'}`);
  return null;
}

/**
 * 按 `file` 直接识别一批图片（不看 event）。
 *
 * ⚠️ 用途（2026-09-13，用户反馈「神在原后面」那个梗）：
 *    当前这条消息**没带图**，但它在说**前面那张图** ——
 *    这时要拿 `recent` 里存下的 `file` 补做识别，否则机器人压根没图可看。
 *    （见 bot.js 里「当前这条没带图，但它可能在说前面那张图」那段。）
 *
 * @param {Array<{file:string, kind?:string}>} items
 * @param {(action:string, params:object)=>Promise<any>} call
 */
export async function describeImagesByFile(items, call) {
  if (config.vision?.enable === false) return [];
  const list = (items ?? []).filter((x) => x && x.file).slice(0, MAX_IMAGES);
  if (!list.length) return [];
  cleanCache();

  // ⚠️ 2026-10-02：和 `describeImagesIn()` 一样改成**并发**（原来串行等两遍）。
  //    这里更要紧：走这条路的往往是"当前这条没带图、在说前面那几张"，
  //    常常一次补两张（实测日志：`补识图 2 张`，串行多等 2~5 秒）。
  const out = (
    await Promise.all(
      list.map(async (it) => {
        const file = String(it.file);
        const kind = it.kind === 'sticker' ? 'sticker' : 'image';
        if (kind === 'sticker' && config.vision?.describeStickers !== true) return null;
        if (cache.has(file)) return { file, kind, desc: cache.get(file).text };
        const buf = await fetchImage(call, file);
        if (!buf) return null;
        const desc = await describeImage(buf);
        if (!desc) return null;
        cache.set(file, { text: desc, at: Date.now() });
        return { file, kind, desc };
      }),
    )
  ).filter(Boolean);
  return out;
}

/**
 * 描述一条消息里的所有图片。
 * @param {object} event
 * @param {(action:string, params:object)=>Promise<any>} call
 * @returns {Promise<Array<{file:string, desc:string}>>}
 */
export async function describeImagesIn(event, call) {
  if (config.vision?.enable === false) return [];

  const segs = Array.isArray(event.message) ? event.message : [];
  const imgs = segs.filter((s) => s.type === 'image');
  if (!imgs.length) return [];

  cleanCache();

  // ⚠️⚠️ 2026-10-02：**并发识别**（原来是 `for` + `await` 串行）。
  //    一条消息带两张图时，串行要等两遍（每张 2~5 秒）—— 而它们之间**没有任何依赖**，
  //    同时发出去就能省掉一整轮。实测日志：`识图完成 110KB` → 2 秒后又 `识图完成 172KB`。
  //    ⚠️ 顺序必须保住：`Promise.all` 按**入参顺序**返回 ✓ 提示词里"第 1 张/第 2 张"
  //      和发送者对应关系不能乱（那正是"她分不清哪张是题"的原因之一）。
  //    ⚠️ 同一条消息里**同一张图出现两次**要先去掉，否则会重复识别两次（白烧一份钱）。
  const jobs = [];
  const seenFiles = new Set();
  for (const seg of imgs.slice(0, MAX_IMAGES)) {
    /* ⚠️⚠️⚠️ 2026-11-21 修（用户：「**查一下为什么这张图没落盘**」）——
     *   现场：<主人> 发一张白车照问「这是什么车」⇒ 她回「你就给我看这么一小块」✗
     *   真因：协议端给的图片段字段名**不一定是 `file`**（也可能是 file_id / path / url）
     *        ⇒ 取不到就 `continue` ⇒ **这张图压根没识别** ⇒
     *        只把"上下文里那张旧图的缓存描述"（白底Q版卡通人物）带给了模型 ✗✗
     *   ⇒ ① 多试几个字段名 ② 一个都没有就打 warn 把字段列出来（下次一眼定位）✓ */
    const _d = seg.data ?? {};
    const file =
      String(_d.file ?? _d.fileId ?? _d.file_id ?? _d.path ?? _d.url ?? _d.fid ?? _d.file_path ?? '').trim();
    if (!file) {
      log.warn(
        `[识图] 这张图**取不到 file**（字段只有：${Object.keys(_d).join(',') || '（空）'}）⇒ 跳过识别`,
      );
      continue;
    }
    if (seenFiles.has(file)) continue;
    seenFiles.add(file);

    // 图片段带 `sub_type`/`subType`：1 = 动画表情（表情包），0 = 普通图片（截图/照片）。
    // ⚠️ **字段名各协议端不同**（NapCat 下划线、LLBot 驼峰）→ 统一走 `isStickerSeg()`。
    // ⚠️ 这个区别要**一路带到提示词里** —— 表情包是「在玩梗」，只要理解情绪；
    //    截图是「有东西给你看」，要理解内容。用同一套口径会让它对着表情包
    //    一本正经地描述画面（真实踩过：「强强？这图变形得够狠的……」）。
    const kind = isStickerSeg(seg) ? 'sticker' : 'image';

    // 表情包不识别（那是玩梗，不需要描述，而且省 token）
    if (kind === 'sticker' && config.vision?.describeStickers !== true) continue;

    if (cache.has(file)) {
      jobs.push({ file, kind, desc: cache.get(file).text, cached: true });
      continue;
    }
    jobs.push({ file, kind });
  }
  const out = (
    await Promise.all(
      jobs.map(async (j) => {
        if (j.cached) return { file: j.file, kind: j.kind, desc: j.desc };
        const buf = await fetchImage(call, j.file);
        if (!buf) return null;
        const desc = await describeImage(buf);
        if (!desc) return null;
        cache.set(j.file, { text: desc, at: Date.now() });
        return { file: j.file, kind: j.kind, desc };
      }),
    )
  ).filter(Boolean);

  if (imgs.length > MAX_IMAGES) {
    log.debug(`一条消息里有 ${imgs.length} 张图，只识别了前 ${MAX_IMAGES} 张`);
  }
  return out;
}

/**
 * **只读**缓存里已有的图片描述（不下载、不调模型）。
 *
 * ⚠️ 用途（2026-09-13）：把「最近有人发过的那张图」的描述**顺手带进上下文**——
 *    因为群里的对话经常是**绕着某张图**进行的（发图 → 别人评论 → 接着玩梗），
 *    而机器人如果只看到「（发了一张图）」占位符，就会：
 *      · 回「神什么了，发我看」（它没看到图）
 *      · 把「神在原后面」搜成「原神 游戏」，答成「直接说原神不行吗」（完全跑偏）
 *
 *    所以：**已经识别过的图，随时可以把描述捡回来用**（零成本）。
 *    没识别过的图不在这里主动识别 —— 那由调用方决定（识别慢、烧 token）。
 */
export function cachedDescriptions(files) {
  const out = [];
  for (const f of files ?? []) {
    const key = String(f ?? '');
    if (!key) continue;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) {
      out.push({ file: key, kind: 'image', desc: hit.text, cached: true });
    }
  }
  return out;
}

/**
 * **只取"图里真实识别出来的内容"**（不含下面那套"该怎么说这张图"的指导语）。
 *
 * ⚠️⚠️ 2026-10-02 加，修一个**一直在生效**的 bug（用户问「看看这次做题为什么没做出来」）：
 *
 *    解题判据 `looksLikeProblem()` 开头有一条"先排除服务器/群内事务"的正则，
 *    而 `visionBlock()` 的**指导语**里有一句示例
 *      「**截图中显示在线人数为 1 人**」 ← 里面就有「在线人数」。
 *    ⇒ 判据拿到的是**带指导语的整块**，于是**凡是当前消息带真图，判据一律被这句示例毙掉**
 *      （命中理由永远是"问的是服务器的事"）⇒ **解题模式一次都没进去过**：
 *      现场 `logs/bot.log` 01:27:18
 *        `[解题模式] **未命中**（问的是服务器的事）｜判据输入 "解题。[图片]…"`
 *      紧接着 01:28:00 `LLM 输出被 max_tokens(8000) 截断了（思考链吃了 8000）`
 *      → 正文一个字没写（因为没进解题模式，上限还是 8000）→ 群里看她"没反应"。
 *
 *    ⇒ 判据只该看**图的内容**，不该看我们写给模型的话。
 *      （顺带也免掉指导语里的「理解/解释」「Java 版本」这类词把判据带偏。）
 */
export function visionDescriptions(list) {
  return (list ?? [])
    .map((x) => String(x?.desc ?? '').trim())
    .filter(Boolean)
    .join('\n');
}

/**
 * ⚠️⚠️ 2026-11-24 加：**给「从上下文里捡到的旧图」用的弱化版本**。
 *
 * 不能用 `visionBlock()` —— 它开头就硬断言「**你已经看过这张图了**，绝对不要说看不到图」，
 * 而那些旧图**跟当前这句话没关系**。
 *
 * 真实现场（用户截图）：15:20 群里在聊显卡型号（"买显卡都是90起步"），
 * 她却被塞进了两段图片描述（其实是更早的表情/头像），于是思考写成
 * 「用户说我在看图，但这里没有实际图片内容…用户可能误发了图片」，
 * 回复变成了「你发两张图，我这儿好像只看到了……」✗✗
 *
 * ⇒ 这个版本**不声称"你看过图"**，只把描述当**背景**摆着，并明说"没提图就别提图"。
 */
export function backgroundBlock(list, originOf = null) {
  if (!list || !list.length) return '';
  const parts = list.map((x) => {
    let origin = '';
    try {
      origin = originOf ? String(originOf(x) ?? '').trim() : '';
    } catch {
      origin = '';
    }
    /* ⚠️ 2026-12-20：300 → 500 —— 那张商品截图描述 483 字，截到 300 正好把「¥100.00」「成交价」切在
     *   外面（"原神 米提亚"还在）⇒ 她只能看见假发，看不到价格。放宽到 500 能包住整段 ✓ */
    const desc = String(x.desc ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
    return `· ${origin ? origin + '：' : ''}${desc}`;
  });
  /* ⚠️⚠️⚠️ 2026-11-24 再改（用户：「**还是看不到历史里的图**」）——
   *   上一版标题写「【背景】…（**不是你这次要看的东西**）」、警示写「没人发图给你看」，
   *   措辞太绝对 ⇒ 他明明问「你看到图了吗」，她还是答「我这儿还是白板啊」，
   *   思考链里的原话就是"提示说这是背景资料，不是你这次要看的东西" ✗
   *   ⇒ 改成：**他不提图就别提**（这条保留），**他一提图就照这些描述答**，认不清就说"刷不出来"，
   *      但语气是"没收到"，不是"没人发给我" ✓ */
  return [
    '',
    '# 【群里早前发过的图】（下面是当时识别出来的内容）',
    ...parts,
    '',
    '⚠️ **他这句话没提图、也没问图 ⇒ 一个字都别提图**（主动说"我看到了"很怪）。',
    '⚠️ **他提了图**（「你看到图了吗」「刚才那张」「这图啥意思」）⇒ **就照上面那些描述答**：',
    '   · 说得出的就正常说（谁发的、图里大概是什么），**别装作没这回事**；',
    '   · 真认不出/看不清，就说「我这儿刷不出来」—— 那是"没收到"，不是"没人发给我" ✗',
  ].join('\n');
}

/** 拼成给主模型看的文本 */
export function visionBlock(list) {
  if (!list || !list.length) return '';

  const hasSticker = list.some((x) => x.kind === 'sticker');
  const hasImage = list.some((x) => x.kind !== 'sticker');

  const parts = list.map((x, i) => {
    const isSticker = x.kind === 'sticker';
    const label = isSticker ? '**表情包**（他在玩梗，不是在给你看图）' : '**图片**（截图/照片）';
    const head =
      list.length > 1
        ? `### 第 ${i + 1} 张：${label}\n`
        : `### ${label}\n`;
    return head + x.desc;
  });

  const guide = [
    '',
    '# 【视觉识别结果】**你已经看过这张图了，以下是图里的真实内容**',
    '',
    '⚠️ 你现在**知道**图里是什么了。**绝对不要说「我看不到图」「图没加载出来」**。',
  ];

  // ⚠️ 表情包和图片**用完全不同的口径** —— 这是这个块最关键的区分。
  //
  // 真实踩过两轮：
  //   第一轮：用户发了个变形人脸的表情包 + 一句提问，机器人只回
  //          「强强？这图变形得够狠的……大半夜不睡就在翻这个？」—— 光描述画面 + 没答问题。
  //   第二轮：加了「别描述画面」之后，它改成了
  //          「这表情包配得倒是刚好，一脸『强强？』」—— **变成在做阅读理解了**，
  //          像在点评"图文搭配"，非常出戏。
  //   正确的做法：**表情包和文字合起来理解，直接给出回答** ——
  //   不要单独提表情包、不要点评它配得好不好。
  if (hasSticker) {
    guide.push(
      '',
      '## 对方发的是**表情包** —— 它是「说话的方式」，不是「要你看的东西」',
      '',
      '表情包等于真人说话时的一个表情 / 语气：在笑、无语、震惊、敷衍、吐槽。',
      '',
      '### ✅ 如果他还配了文字 —— **两者合起来理解，直接回答就行**',
      '',
      '把「他说的话」和「表情包的情绪」当成**同一句话的两部分**，然后正常回。',
      '**不要在回复里单独提表情包**，除非是顺口接梗、且非常自然。',
      '',
      '❌ **绝对不要点评「图文搭配」** —— 这是最像做阅读理解的错：',
      '  「这表情包配得倒是刚好」  ← 像在批改作业',
      '  「表情包和这句话很搭」     ← 同上',
      '  「这图配你这句话绝了」     ← 同上',
      '❌ **也绝对不要描述画面**：',
      '  「这图变形得够狠的」「画面是一只猫」← 像在品鉴图片',
      '❌ 不要问她「这图什么意思」「哪来的」',
      '',
      '### ✅ 如果他**只发了表情包、一句文字都没有**',
      '',
      '⚠️ **别把「没有文字」当成「没有内容」。** 表情包**本身就是一句话** ——',
      '发个「就这？」的图，等于他真的在说「就这？」；发个「？？」的图，等于在问号。',
      '所以**照常理解它的意思、照常回**，只是回应要短、要对准那个情绪。',
      '',
      '✅ 该做的：接梗、跟着乐、吐槽、认同、或者干脆回一张自己的表情。',
      '✅ **从图里读出「他这句话是什么」**，然后当他说了那句话来接。',
      '',
      '#### ⚠️⚠️ 表情的意思**要从上文推**，不能只看画面',
      '',
      '**真实踩过（2026-09-12，用户连着纠正了两次）**：',
      '',
      '> 机器人：「S102、G1、G2……怪不得路网这么齐」   ← 在夸他路修得多',
      '> 群友：（回了一张**戴眼镜傻笑**的表情）',
      '> 机器人：「新表情？我夸你路网齐，你就笑我」     ← ❌ 第一次错：以为在嘲笑它',
      '> （改成「干嘛突然傻笑」）                      ← ❌ 第二次还是不对：',
      '>    **那个笑的真正意思是「修了这么多路，得意 / 自豪」**',
      '',
      '**同一个表情，上文不同，意思完全不同：**',
      '',
      '| 上文刚说了什么 | 他发个笑的表情，是什么意思 |',
      '| --- | --- |',
      '| 你夸他 / 说他做的东西好 | **得意、自豪、高兴**（「那当然」那种） |',
      '| 你说了句俏皮话 | **被逗乐了**，一起笑 |',
      '| 事情本身离谱 / 尴尬 | **没绷住、无语** |',
      '| 他刚自嘲了一句 | **苦笑 / 自嘲** |',
      '',
      '**所以你要做的第一步不是"解读表情"，而是问自己：',
      '「他这张图是在回应什么？」** —— 回应的是你刚说的那句话，意思就挂在那句话上。',
      '',
      '### ⚠️ 光知道"他在高兴"不够 —— 还要接对',
      '',
      '**踩过的最后一步**：认出"他开心"之后，机器人回了',
      '「笑得这么开心，**捡到钱了？**」—— 还是不对。',
      '因为他那个笑**不是无缘无故的高兴，是「被我夸到了，得意」** ——',
      '「捡到钱了」把这份得意当成了莫名其妙，等于没接住。',
      '',
      '**认出情绪之后，照着接：**',
      '',
      '| 他的笑是 | 你该接的 |',
      '| --- | --- |',
      '| **被夸到了，得意** | 顺着捧一句、或者故意戳他一下：',
      '|  | 「看你得意的」「那当然，我眼光不会错」「行行行，你最厉害」 |',
      '| **被逗乐了** | 一起乐，或者再补一刀 |',
      '| **没绷住 / 无语** | 一起吐槽那件事 |',
      '',
      '**判断"是不是得意"的方法**：他笑之前，**你上一句是不是在夸他**？',
      '是 → 那就是**得意**，别问「你笑什么」，**直接接他的得意**。',
      '',
      '**「他在嘲笑我」几乎永远不是正确答案**，尤其是**你刚夸了他**的时候。',
      '❌ 不要说「你笑我」「你在嘲讽我吗」「我做错什么了」——',
      '**把玩笑当成针对自己，是最扫兴的反应**。',
      '',
      '#### ⚠️ 但这两件事绝对不能做（都真实踩过）',
      '',
      '**① 不要给图里的角色编台词 / 编态度。**',
      '图里是**影视剧截图 / 网图**，那个气势是**演员的**，不是发图人的。',
      '❌ 「这表情看着挺有气势的」+「行，**你是大人物，我信了**」',
      '   ← 「你是大人物」是凭空给人家安的身份，图里没这意思、他也一个字没说。',
      '   发图的人本来只是甩了张图，结果看起来像**被认错人 + 被安了句话**。',
      '✅ 要提画面就用**第三方说法**：「这截图里那位气势挺足」（主语是「截图里那位」）。',
      '',
      '**② 不要自己把无关话题续上去。**',
      '❌ 前面别人聊过「牛肉面」，他发了张毫不相干的图，你回一句',
      '   「那这碗面还点不点了」—— 那个话题**跟他这张图没关系**，是答非所问。',
      '✅ 只接这张图本身表达的意思。**别硬编一个上下文出来。**',
      '   拿不准他想说什么，就**短一点、模糊一点**（「？」「这是」），别长篇发挥。',
    );
  }

  if (hasImage) {
    guide.push(
      '',
      '## 里面还有**截图/照片** —— 那是「有东西给你看」',
      '',
      '### ⚠️ 用户明确反馈过：「文字格式太像一个 AI 在识图了，不像一个人在评论」',
      '',
      '**你要做的是「评论」，不是「描述」。** 这两件事完全不一样：',
      '',
      '| ❌ 描述（像 AI 识图） | ✅ 评论（像真人） |',
      '| --- | --- |',
      '| 「图里是 MTR 站台，有玻璃雨棚、自动扶梯，还停着一列车」 | 「这雨棚弧度可以啊」 |',
      '| 「画面显示报错窗口，写着 Java 版本不匹配」 | 「Java 版本不对，装 21」 |',
      '| 「截图中显示在线人数为 1 人」 | 「就你一个人？」 |',
      '',
      '**硬规矩：**',
      '1. **不描写画面。** 不要「图里是…」「画面中…」「上面显示…」。**不要列清单。**',
      '   ⚠️ 上面那段描述是**给你自己看的背景**，不是台词 —— 你看完就该忘了它，用你的话说。',
      '2. **只挑一个点。** 挑最有意思/最有用的那一个，其余全丢掉。',
      '   （图里有三样东西 ≠ 你要写三句）',
      '3. **说反应，不说内容。** 好笑？离谱？厉害？有问题？—— 这才是你要说的。',
      '4. **短。** 真人评论一张图通常比描述这张图短得多，一句话往往就够。',
      '5. **结合上下文判断他想让你看什么**（他配的文字、前面在聊什么）。',
      '',
      '**自检**：念一遍你的回复。**像在看图说话、像交作业 → 重写。**',
      '',
      // ⚠️⚠️ 2026-10-02 加（用户报「我补充了这是昨晚的照片，但机器人还是说我堵在路上」）：
      //    她答「那你还**堵在**昭山那儿啊，免费也没用」—— 那是**昨晚**的位置，
      //    他早就不在那儿了 ✗。
      //    ⚠️⚠️ 真正的毛病**不是"默认时态"**（照片当然默认是刚拍的），
      //      而是**他没管对方明确补充的时间** —— 他正文里写着「这是**昨天晚上**的照片」，
      //      她既没用在措辞上（说成现在），也没用在推理上。
      //      （这块开头那句"文字是主角、图是配角"就是为这类事写的，还是被图压过去了。）
      //    ⇒ 所以这条的口径是「**听他说**」：他给了时间就按他的时间说，
      //      没给才默认"刚拍的"。
      '### ⚠️ 图是什么时候的：**以他说的为准**',
      '',
      '- 默认是**刚拍的 / 现在**（群里发图基本都是现拍现发）。',
      '- ⚠️⚠️ **但他要是说了时间，就按他说的算** —— 这是真实踩过的那次：',
      '  他说「这是**昨天晚上**的照片，当时高速正好免费了」，她答',
      '  「那你还**堵在**昭山那儿啊，免费也没用」✗ —— 昨晚的位置，他早就不在那儿了。',
      '- ✅ 他给了过去的时间（「昨晚的」「前几天的」「上次那张」）⇒ 全篇用**过去**说：',
      '  「昨晚堵在昭山啊」「那会儿正堵着呢」。',
      '- 🚫 别把过去说成现在（「你**还**堵在…」）—— **他明确给的时间是硬事实，',
      '  优先级高于你评论这张图的冲动。**',
    );
  }

  guide.push('', '## 最容易被忽略的一条', '',
    '**不管是什么图，先看看对方这句话问的是什么、想聊的是什么。**',
    '如果配了文字 —— **文字是主角，图是配角**。先把问题答了，再用图里的信息补充。',
    '只顾着评论图、把问题晾着，是最糟的回复。');

  return [...guide, '', ...parts].join('\n');
}

export function clearVisionCache() {
  cache.clear();
}

export function visionStats() {
  return { cached: cache.size, enable: config.vision?.enable !== false };
}
