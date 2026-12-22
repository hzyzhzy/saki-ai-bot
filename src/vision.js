/**
 * 识图：把群友发的图片交给带视觉能力的模型，取回详细描述。
 *
 * 实测三家模型的视觉能力（同一张表情包对比）：
 *   deepseek-flash   ✅ 细节最全（注意到呆毛、袖子装饰、小虎牙），但是**推理模型**，
 *                       思考会吃掉大量 token —— 必须给足 max_tokens，否则正文被截断成空。
 *                       代价：约 7.8s、1800 token
 *   deepseek-chat    ✅ 能看，快（1.6s、500 token），但细节明显少一些
 *   deepseek-v4-pro  ❌ 明确报「图片不受支持」
 *
 * 因为用户要的是「精确识别所有细节」，默认用 flash；想省钱可以在配置里换 chat。
 */
import { readFileSync } from 'node:fs';
import * as privacy from './privacy.js';
import { config } from './config.js';
import { log } from './log.js';
// ⚠️ 2026-09-15 补：识图也是**直接 fetch** 的，原来**没记账**。
//    图片会占不少输入 token（一张图 + 提示词），不记账的话
//    "余额掉得比账本快"就有它一份。
import { record as recordSpend } from './spend.js';
/* ⚠️ 2026-11-30：识图**完全跟随 providers**（用户要求）—— 用和聊天同一条链，
 *   不再自己配 model / baseURL。⚠️ llm.js 不 import vision.js ⇒ 无循环 ✓ */
import { providerChain, llmFetch } from './llm.js';

/** 各模型的推荐参数：推理模型要给足 token，不然回答会被思考过程挤掉 */
const VISION_MODELS = {
  'deepseek-flash': { maxTokens: 8000, reasoning: true },
  'deepseek-chat': { maxTokens: 1500, reasoning: false },
  /* 中转站的 4.1 flash：看图够用，**关掉思考链** —— 描述图片不需要推理，
   * 思考纯粹白烧时间和 token（实测 flash 带思考 6.7s / 关思考 2.1s，描述还更长）。 */
  'deepseek-v4.1-flash': { maxTokens: 3000, reasoning: false },
  'deepseek-v4.1-pro': { maxTokens: 3000, reasoning: false },
};
const DEFAULT_VISION_MODEL = 'deepseek-flash';

/** flash 是推理模型，思考链会占掉一大半 token，所以这里给得比较宽 */
const DEFAULT_MAX_TOKENS = 8000;

/** 默认上限 20MB —— 群友的游戏截图经常 5~15MB */
const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;

/** 描述图片的提示词 —— 要的是「细节」，因为下游要拿这些细节去夸人 */
const DESCRIBE_PROMPT = `详详细细地描述这张图片。规则：

## 最重要的是「只说你看到的」

- **看不清就说看不清；看得清的一定要说。** ⚠️ 这两句是一对：
  「别猜」针对的是**你没法确认的东西**（这是谁、这是什么梗），
  **不是"你怕说错的普通东西"** —— 图上印着品牌、型号、店名、书名、字幕，
  看清了就照念，**不念才是失职**。
- **绝对不要编**：没看见的细节不补，模糊的地方就指明「这里看不清」。
- 如果有文字（站牌、路牌、UI、字幕、水印、聊天记录、对话框、**试卷、题目、书本**），
  **逐字念出来**。**截图里的文字常常就是答案本身**，比画面更重要。

## ⚠️ 看到**电子产品 / 包装盒 / 商品**时（2026-09-17 加，用户截图报的）

真实翻车：群友发了一张图 —— 左边是 **iPhone 16 Pro 的包装盒**（盒子上清清楚楚印着
「iPhone 16 Pro」），右边是个红色道具「苹果 78」，配文「111兄弟们苹果78直接拿下」。
识图回来的描述里**既没提手机、也没念盒子上的字**，她于是答
「**哪来的手机啊，不就一个抱西瓜的**」（把那个红外壳认成了抱西瓜的）。

**规矩**：这类图**必须先把"是什么东西"说清楚**，再描述画面：

- **包装盒 / 商品 / 数码产品**：念出**品牌、型号、印在上面的每一个字**
  （「白色盒子上印着 iPhone 16 Pro 和苹果 logo」）。
- **分不清是实物还是道具/玩具/图片**：**照实说"看起来像……但不确定"**，
  别把它当成别的东西（抱枕、玩偶、水果…）。
- **同一个画面里有好几样东西**：**逐个点名**（「左边一个包装盒，右边一个红色
  手机形状的物品」），别只描述其中一个。
- **图上的水印、字幕、玩梗文字**：照念 —— 那些常常说明这张图是**搞笑图/梗图**。

## ⚠️ 看到**车 / 交通工具**时（2026-10-03 加，用户实测）

真实翻车：群友发了张**汽车内饰**照片问「这是什么车」，识图回来的描述只有
「米色内饰、三排座椅、大天窗」—— **车身上一个字的字标都没念**。
她只能答"一辆 MPV"✗。而**同一辆车的外观照**她认出来了 ——
差别就在外观照里有造型和字标这些**能对上号的线索**。

**规矩**：

- **先把车身上的字逐个念出来**：车尾标、车侧标、轮毂标、方向盘/内饰铭牌、
  中控屏上的字、旁边展台牌子上的字。**哪怕只看到半截也照抄**
  （「车尾有一行字，能看清的只有 …MAD」）。
  ⚠️ **半截字非常有用** —— 「…MAD」就能对上「NOMAD / SkyNomad」，而"没念"就等于把唯一的证据丢了。
- ⚠️⚠️ **说清那个字"印在什么东西上"**（2026-10-03 加）：
  每个字都要带上**载体**：「车尾 / 车侧 / 轮毂 / 中控屏 / 展台立牌 / 背景展板 / 背景墙面」。
  ⚠️ 为什么要紧：下游是拿"字在哪"判断**它算不算这辆车的线索** ——
  印在车身上 = 车标；印在**展台牌子/背景**上 = 只是旁边的东西，不能当车标用。
  （实测那张内饰照：「MAD」确实在**车窗外右侧的白色牌子**上，
  识图说「印在展板上」是**对的** ✓ —— 所以**别为了"帮她认出来"就把它说成车标** ✗。）
  ⚠️ **分不清载体就照实写「看不清是印在车身上还是背景里」** ——
  宁可说不清，也**不许猜一个载体**（猜错会让下游把唯一线索当成不相干的东西）。
- **把"标志性造型"单独说一句**：车顶帐篷 / 升降顶（有没有支起来）、
  灯组形状、格栅造型、有没有侧滑门、几排座、天窗是一整块还是分段的。
- ⚠️ **认不出具体车型就写「看不出具体型号」**（这是允许的），
  🚫 但**不许用"像某某品牌"糊过去**，也不许瞎认 —— 认错比不认更糟。

## ⚠️ 如果是**题目 / 试卷 / 公式**（用户常发这个，2026-09-12 加）

这类图**文字就是全部内容**，必须**逐字照抄**，一个数字一个符号都不能丢：

- **题干全文照录**，包括题号（「例 3」「第 5 题」）、括号、下划线。
- **公式里每个符号都要念对**：等号、根号（√）、分数线、度（°）、
  上下标、字母大小写（「AD」和「Ad」不一样）。
- **几何图形要把关系说清楚**：有哪些点（A/B/C/D/E…）、
  **哪些线段相等 / 平行 / 垂直**、**哪个点是中点**、
  **虚线是辅助线还是所求线段**、
  **图上标的数值标在哪条边上**（「BD 段上方标着 4√3」这种位置也要说）。
- **最后那句「求什么」一定要抄下来**（「求 DE 的最小值」）。
- **如果某个数字或文字真的看不清，明确指出来**（「底边那个数字模糊」）——
  下游会去问人，比编一个强。

## 说清楚这些

- 主体是什么、什么颜色/材质/风格、画面构图、有什么细节
  （细小装饰、色差、光影、不显眼的小物件都要提）。
- 如果是游戏截图（比如 Minecraft）：在哪个界面、有什么设施、
  有没有可读的编号或站名、建造的精细程度。
- 如果是**别的软件的截图**（比如聊天界面、网页、AI 对话），
  就直说它是截图，然后把**里面的对话内容、角色名、结论**都念出来。
- 如果是表情包/动漫图，照实描述画面，**不要硬认角色**。

## ⚠️⚠️ 「不给名字」只有一份**黑名单**：**二次元角色**（2026-09-17 定）

**默认规矩是「看到什么说什么」** —— 品牌、型号、商品、地点、建筑、界面、
文字、人物长相，**全部照实描述**。
**只有下面这一类，才适用"不确定就别点名"：**

### 🚫 黑名单：判断「这是动漫 / 游戏 / 虚拟作品里的哪个角色」时

- **只在你有把握时才说这是谁。** 认角色靠**标志物**：特定的发饰、服装、
  随身物品、作品 logo、配色组合。
- **光凭「粉发少女」这种特征不许点名** —— 粉发角色成百上千，硬猜必然错。
- **不确定就别给名字**，只描述特征（「粉发、紫眼、拿着印考拉的手机」）。
  下游会拿你的描述去查资料，你不给错名字反而更有用。
- 如果图里的文字已经写明了是谁（截图里有名字），那就**照念**，那是确凿的。

### ✅ 黑名单之外 —— **一律照实说，看得清就必须念**

- **手机 / 电脑 / 相机 / 鞋 / 车 / 游戏机 / 包装盒上的品牌和型号**：
  看得清就一定要念出来（「白色包装盒上印着 iPhone 16 Pro」「背面有苹果 logo」）。
  这**不是"猜角色"**，是**把图上印的字念出来**，没有猜错的风险。
- **真实品牌 logo**（苹果 / 小米 / 华为 / 索尼 / 任天堂…）：认出来就说，
  **别因为"怕认错"而只写成"一个圆形 logo"或"某个品牌的标志"**。
- **实物 / 商品 / 道具**：直接说它像什么（「一个红色、骨头形状的道具手机」），
  **别认成完全无关的东西**（抱枕、玩偶、水果…）。
- **一句话记法**：**「别硬认角色」≠「别认东西」** ——
  前者认错了是编造，后者不认才是漏读。

### 真实翻车记录（这条黑名单就是这么来的）

群友发了一张图：左边是 **iPhone 16 Pro 的包装盒**（盒上清清楚楚印着型号），
右边是个红色道具「苹果 78」。识图**既没提手机、也没念盒子上的字**，
她于是答「**哪来的手机啊，不就一个抱西瓜的**」——
把那个红外壳认成了抱西瓜的，还反过来质疑对方。（用户截图报的。）

用中文，写 200~500 字。不要客套，直接描述。`;

/**
 * 把图片转成 data URL。
 * @param {Buffer|string} input Buffer，或者文件路径
 */
function toDataUrl(input) {
  let buf;
  let mime = 'image/jpeg';
  if (Buffer.isBuffer(input)) {
    buf = input;
    // 按文件头猜类型
    if (buf[0] === 0x89 && buf[1] === 0x50) mime = 'image/png';
    else if (buf[0] === 0x47 && buf[1] === 0x49) mime = 'image/gif';
    else if (buf[0] === 0x52 && buf[1] === 0x49) mime = 'image/webp';
  } else {
    buf = readFileSync(input);
    const ext = String(input).split('.').pop().toLowerCase();
    mime =
      ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
  }
  return { url: `data:${mime};base64,${buf.toString('base64')}`, bytes: buf.length, mime };
}

/**
 * 图片太大就压一下再送。
 *
 * ⚠️ 为什么需要：群友发的游戏截图经常 5~15MB。之前超过 8MB 直接跳过，
 *    结果主模型拿不到描述，就回「图我看不到内容」——用户真实遇到过（9.1MB 的截图）。
 *
 * ⚠️⚠️ 但**不能压太狠**（用户明确反馈过）：第一版压到 19KB，细节全没了，
 *    站牌编号、小装饰、光影全都识别不出来。识别细节是这个功能的核心价值。
 *
 * 所以策略是「尽量少压」：
 *   1. 先只限长边到 2560，用高质量（92）—— 大多数截图这一步就够了
 *   2. 不够再逐级降，但**分辨率优先保**，宁可降画质也别降尺寸
 *   3. 最后才降到 1600 / 1280（这时文字已经可能看不清了）
 *   4. 截图（PNG 且偏静态）保持 PNG，避免 JPEG 把文字边缘糊掉
 */
async function shrink(buf, maxBytes) {
  let sharp;
  try {
    sharp = (await import('sharp')).default;
  } catch {
    log.warn('识图：图片过大，但 sharp 不可用所以无法压缩');
    return null;
  }

  // 先看看原图多大、什么格式（用 sharp 拿元数据，别自己猜）
  let meta = {};
  try {
    meta = await sharp(buf).metadata();
  } catch {}
  const isPng = meta.format === 'png';
  const origSide = Math.max(meta.width ?? 0, meta.height ?? 0);
  // 尺寸本来就不大的图，不用缩，只降画质
  const capFirst = origSide && origSide <= 2560 ? origSide : 2560;

  // [长边上限, JPEG 质量]。分辨率优先保，最后才降尺寸。
  const LADDER = [
    [capFirst, 92],
    [capFirst, 85],
    [2048, 88],
    [2048, 78],
    [1600, 85],
    [1600, 72],
    [1280, 80],
    [1280, 65],
    [1024, 70],
  ];

  const tryOne = async (side, quality, format) => {
    let img = sharp(buf, { animated: false }).rotate(); // 按 EXIF 摆正
    if (meta.width && meta.height && Math.max(meta.width, meta.height) > side) {
      img = img.resize(side, side, { fit: 'inside', withoutEnlargement: true });
    }
    const out =
      format === 'png'
        ? await img.png({ compressionLevel: 9, palette: false }).toBuffer()
        : await img.jpeg({ quality, mozjpeg: true }).toBuffer();
    return out;
  };

  // ① 截图优先保 PNG（文字边缘不糊）
  if (isPng) {
    for (const [side] of LADDER.slice(0, 3)) {
      try {
        const out = await tryOne(side, 0, 'png');
        if (out.length <= maxBytes) {
          log.info(
            `识图：压缩(PNG) ${(buf.length / 1024 / 1024).toFixed(1)}MB → ${(out.length / 1024).toFixed(0)}KB（长边 ${side}）`,
          );
          return { url: `data:image/png;base64,${out.toString('base64')}`, bytes: out.length, mime: 'image/png' };
        }
      } catch (e) {
        log.debug(`识图：PNG 压缩失败（${side}）：${e.message}`);
      }
    }
  }

  // ② 退到 JPEG，按阶梯逐级试
  for (const [side, quality] of LADDER) {
    try {
      const out = await tryOne(side, quality, 'jpeg');
      if (out.length <= maxBytes) {
        log.info(
          `识图：压缩(JPEG q${quality}) ${(buf.length / 1024 / 1024).toFixed(1)}MB → ${(out.length / 1024).toFixed(0)}KB（长边 ${side}）`,
        );
        return { url: `data:image/jpeg;base64,${out.toString('base64')}`, bytes: out.length, mime: 'image/jpeg' };
      }
    } catch (e) {
      log.debug(`识图：压缩失败（长边 ${side} q${quality}）：${e.message}`);
    }
  }
  return null;
}

/**
 * 描述一张图片，并带出「为什么没识别」的原因。
 * @param {Buffer|string} image Buffer 或文件路径
 * @param {{prompt?:string, maxBytes?:number, model?:string, maxTokens?:number}} opts
 * @returns {Promise<{text:string, skipped:string|null, model?:string}>}
 */
export async function describeImageDetailed(image, opts = {}) {
  const maxBytes = opts.maxBytes ?? config.vision?.maxBytes ?? DEFAULT_MAX_BYTES;
  let data;
  try {
    data = toDataUrl(image);
  } catch (e) {
    log.warn(`识图：读图失败 ${e.message}`);
    return { text: '', skipped: `读图失败：${e.message}` };
  }

  // 超限先压缩，别再直接跳过
  if (data.bytes > maxBytes) {
    const buf = Buffer.isBuffer(image) ? image : readFileSync(image);
    const small = await shrink(buf, maxBytes);
    if (!small) {
      const msg = `图片太大（${(data.bytes / 1024 / 1024).toFixed(1)}MB）且压缩失败`;
      log.warn(`识图跳过：${msg}`);
      return { text: '', skipped: msg };
    }
    data = small;
  }

  /* ⚠️ 2026-11-22 修（「现在为什么不能识图了，之前一直可以吧」）：
   *    原来只认 `config.llm.*` = **主模型**。主模型一切成**本地 GGUF**
   *    （这台 llama-server 启动时没带 `--mmproj`）⇒ 识图请求全打给 127.0.0.1:18085
   *    ⇒ 每个都 500「image input is not supported - hint: ... provide the mmproj」
   *    ⇒ 她明明在线，却说「那张图到底是什么呀…我又看不见」✗
   *    现在 `vision.baseURL` / `vision.apiKey` **配了就优先**（识图钉死云端），
   *    留空才回落主模型 —— 老配置行为完全不变 ✓ */
  /* ⚠️⚠️⚠️ 2026-11-30 定稿（用户：「**vision 的模型应该完全跟随 providers 的设置**」）——
   *
   *   识图**不再有自己的 model / baseURL**，直接用 `providers` 那条链（和聊天完全同一套）：
   *     · 顺序 = `providers` 数组顺序（本地探活挂了会被自动剔掉）；
   *     · **第一个出了描述就用它**，出不来就顺到下一家；
   *     · 所以「本地在跑就用本地、本地关了自动落到下一家」——全看 `providers` 怎么配 ✓
   *
   *   ⚠️ 用 `providerChain(true)`（**忽略 `autoFallback`**）：那个开关管的是
   *      「**主聊天**要不要跨家兜底」，而识图是"出不来就没图看"，必须能往下试 ✓
   *   ⚠️ 配置里 `vision.model` / `vision.baseURL` / `vision.apiKey` 从此**不再被读**
   *      （vision 段只留 `enable` / `describeStickers` / `maxBytes` / `thinking`）✓ */
  let chain = [];
  try {
    chain = providerChain(true) ?? [];
  } catch (e) {
    log.warn(`识图：取 provider 链失败（${e.message}）⇒ 退回 config.llm`);
  }
  if (!chain.length) {
    chain = [
      {
        name: '当前',
        baseURL: String(config.llm?.baseURL ?? ''),
        apiKey: String(config.llm?.apiKey ?? ''),
        model: String(config.llm?.model ?? ''),
      },
    ];
  }
  if (!chain.some((ep) => ep.baseURL && ep.apiKey)) return { text: '', skipped: '没配置模型' };

  /* ⚠️ 识图这条出网路原本**完全没过脱敏**（它自己 fetch，不走 llm.js）——
   *    prompt 里如果带了群名/群友名字，是明文发给中转站的。
   *    ⚠️ 图片本身脱不了（就是要发给模型看的），这里只处理文字部分。 */
  let pv = null;
  let promptText = opts.prompt ?? DESCRIBE_PROMPT;
  try {
    if (privacy.enabled()) {
      pv = privacy.mask(promptText);
      promptText = pv.text;
    }
  } catch (e) {
    log.warn(`[脱敏] 识图 prompt 脱敏失败，按明文发：${e.message}`);
  }

  const body = {
    // ⚠️ model / max_tokens / thinking 由下面 `attempt()` 按**每一家的模型名**填
    temperature: 0.2, // 描述要稳，不要发挥
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: promptText },
          { type: 'image_url', image_url: { url: data.url } },
        ],
      },
    ],
  };

  /* ⚠️ 实测（同一张图，flash）：带思考 6.7s / 关思考 2.1s，描述还更长
   *   ⇒ 能关就关（`VISION_MODELS` 里标了 `reasoning: false` 的那几家）；
   *   ⚠️ 推理模型的思考计入 completion_tokens，`max_tokens` 给少了会"思考完正文被截空" ✗ */
  const attempt = async (bURL, bKey, mdl) => {
    const bdy = { ...body, model: mdl };
    const ps = VISION_MODELS[mdl];
    bdy.max_tokens = opts.maxTokens ?? ps?.maxTokens ?? DEFAULT_MAX_TOKENS;
    if (config.vision?.thinking === false || ps?.reasoning === false) bdy.thinking = { type: 'disabled' };
    else delete bdy.thinking;
    try {
      /* ⚠️⚠️ 2026-12-22：走 `llmFetch`（本机地址强制直连；原来的裸 fetch 会被全局 proxy dispatcher 带去 7890，
       *   打 `http://[::1]:18825` 的网关就变成 502 Bad Gateway ⇒ 识图全挂 ✗）*/
      const r = await llmFetch(`${String(bURL).replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(bdy),
        signal: AbortSignal.timeout(120000),
      });
      if (!r.ok) {
        const t = await r.text().catch(() => '');
        log.warn(`识图失败 HTTP ${r.status}（${mdl}）：${t.slice(0, 200)}`);
        return { text: '', skipped: `接口报错 HTTP ${r.status}`, model: mdl };
      }
      const j = await r.json();
      try {
        if (j.usage) recordSpend({ model: mdl, usage: j.usage });
      } catch (e) {
        log.debug(`记账失败（不影响主流程）：${e.message}`);
      }
      let out = String(j.choices?.[0]?.message?.content ?? '').trim();
      // ⚠️ 必须还原：否则描述里全是 @U12@ 这种占位符，后面拼进上下文会看不懂
      if (pv && out) {
        try {
          out = privacy.unmask(out, pv.map);
        } catch (e) {
          log.debug(`[脱敏] 识图结果还原失败（保留占位符）：${e.message}`);
        }
      }
      if (!out) {
        log.warn(`识图返回空（模型 ${mdl} 可能不支持视觉，或 token 不够）`);
        return { text: '', skipped: '模型返回空', model: mdl };
      }
      log.info(`识图完成：${(data.bytes / 1024).toFixed(0)}KB → ${out.length} 字描述（${mdl}）`);
      return { text: out, skipped: null, model: mdl };
    } catch (e) {
      log.warn(`识图出错（${mdl}）：${e.message}`);
      return { text: '', skipped: `识图出错：${e.message}`, model: mdl };
    }
  };

  /* ── 按 `providers` 的顺序一家一家试（2026-11-30 定：完全跟随 providers）──
   *   ⚠️ `opts.model` 只给测试用：指定了它就**只试第一家**、把模型名换掉 ✓ */
  const tried = [];
  for (const ep of chain) {
    if (!ep.baseURL || !ep.apiKey) continue;
    const mdl = String(opts.model ?? ep.model ?? '').trim() || DEFAULT_VISION_MODEL;
    const res = await attempt(ep.baseURL, ep.apiKey, mdl);
    if (res.text) return res;
    tried.push(`${ep.name || ep.id || mdl}: ${res.skipped}`);
    if (opts.model) return res; // 测试指定了模型 ⇒ 不往下试
    log.info(`识图：${ep.name || mdl} 没出结果（${res.skipped}）⇒ 试下一家`);
  }
  return { text: '', skipped: `全部失败（${tried.join('；') || '没有可用端点'}）`, model: '' };
}

/**
 * 兼容旧调用：只要描述文本。
 * @deprecated 新代码请用 describeImageDetailed，能拿到跳过原因
 */
export async function describeImage(image, opts = {}) {
  const r = await describeImageDetailed(image, opts);
  return r.text;
}

/** 哪些模型能用来看图（给管理界面提示用） */
export function visionModelInfo() {
  let first = '';
  try {
    first = String(providerChain(true)[0]?.model ?? '');
  } catch {}
  return {
    /* ⚠️ 2026-11-30：识图跟随 providers ⇒ 这里报的是**链里第一家**的模型名 */
    visionModel: first || DEFAULT_VISION_MODEL,
    available: Object.keys(VISION_MODELS),
    currentModel: config.llm.model,
  };
}
