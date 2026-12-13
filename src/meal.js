/**
 * 「她吃了没」状态机（2026-09-17 要求）。
 *
 * 用户原话：
 *   「可以加个**吃饭的状态机**，有什么影响吃饭的事件会被计入，
 *     下次有人喊她，他自己就知道**吃过没有了**，然后她**吃饭的时长可以设定为 10 分钟**」。
 *
 * ## 为什么需要它
 *
 * 她会在剧情里、在群里随口说「我去吃饭了」「先吃口饭」——
 * 但那只是**一句话**，不是**状态**：说过就过去了，谁都不记得。
 * 于是过二十分钟群友喊「一起吃饭吗」，她可能又说「好」——
 * 等于一天吃了两顿，而群友记得她刚说过要去吃。这类"没记性"特别伤人设。
 *
 * 所以这里把「吃饭」做成一个**有寿命的状态**：
 *   · 她说「去吃 / 在吃」→ `eating`，**默认 10 分钟**后自动变成 `done`（吃完了）
 *   · 她说「吃完了 / 吃过了」→ `done`
 *   · 她说「不吃了 / 还没吃 / 不饿」→ `none`
 * 然后每次给她拼提示词时把当前状态带上 —— 有人喊她，她自己就知道吃过没有。
 *
 * ## 几个刻意的设计
 *
 * ⚠️ **只处理她自己说的话**（`note()` 的调用点都在"她发出去之后"）。
 *    群友说「我吃饭去了」跟她没关系，绝不能记成她的状态。
 *
 * ⚠️ **问句一律不算**（`你吃了吗`「吃饭了没」）——
 *    她在**问别人**，不是在报自己的状态。第一版没挡这个，
 *    "吃饭了吗"会把她的状态改成"正在吃饭"。
 *
 * ⚠️ **判据顺序是 `done` → `none` → `eating`**：
 *    「刚吃完了」里既有"吃完"也有"吃"，必须先判 `done`；
 *    而**放宽之后**「还没吃饭」里同样有"吃 + 饭"，所以"否定"必须排在"正在吃"前面。
 *
 * ⚠️ **状态只有一个，不分群** —— 她是一个人，在同一时刻不可能既在 A 群吃又在 B 群没吃。
 *    但**谁喊她**是分群的（提示词本来就按群拼）。
 *
 * ⚠️ 落盘沿用 `digest.js` / `qzone.js` / `tic.js` 的做法（写 `.tmp` 再 rename），
 *    而且**测试必须隔离**（`QQBOT_MEAL_FILE`），绝不能让套件写进真实状态。
 */
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { ROOT, config, CONFIG_FILE, stateDir } from './config.js';
import { log } from './log.js';

const STATE_DIR = join(stateDir());

/**
 * 状态文件落在哪 —— 和 `tic.js` 同一套三步优先：
 *   ① `QQBOT_MEAL_FILE` 显式指定（单测用）
 *   ② 配置文件带 `test` → 隔离到 `state/__test-*.json`（跑套件时自动生效）
 *   ③ 否则才是真实的 `state/meal.json`
 */
function stateFile() {
  const explicit = process.env.QQBOT_MEAL_FILE;
  if (explicit) return join(ROOT, explicit);
  const cfgName = basename(CONFIG_FILE ?? '');
  if (/test/i.test(cfgName)) {
    return join(STATE_DIR, `__test-${cfgName.replace(/\.ya?ml$/i, '')}-meal.json`);
  }
  return join(STATE_DIR, 'meal.json');
}

const STATE_FILE = stateFile();

/** 测试专用：看它把状态落在哪了 */
export function path() {
  return STATE_FILE;
}

const cfg = () => config.meal ?? {};
const enabled = () => cfg().enable !== false;

/** 「在吃」这个状态活多久（毫秒）。用户拍板：默认 **10 分钟**。 */
export const DEFAULT_MINUTES = 10;
const minutes = () => {
  const v = Number(cfg().minutes);
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_MINUTES;
};

/**
 * 吃饭状态**最多留几天**（2026-09-18 要求：「吃饭状态保留两天的就行了」）。
 *
 * ⚠️ 为什么必须有这条：`done` 是**不带直到期**的（`until: 0`）——
 *    没有它的话，两天前那句"我吃过了"会一直挂着，
 *    她隔天还跟人说"我刚吃过"，比没记性更怪。
 *    超过这个天数 → 直接当**没吃**（`none`），提示词里也不再提。
 */
export const DEFAULT_KEEP_DAYS = 2;
const keepMs = () => {
  const v = Number(cfg().keepDays);
  return (Number.isFinite(v) && v > 0 ? v : DEFAULT_KEEP_DAYS) * 24 * 3600 * 1000;
};

/**
 * 关键词表。
 *
 * ⚠️ 只看**她自己发出去的话**，而且**问句先被挡掉**（见 `note()`），
 *    所以这里可以放心写"吃饭了"这种词 —— 它不会被别人的问句误触发。
 * ⚠️ 顺序有意义：先判 `done`（吃完），再判 `eating`（在吃）。
 */
const WORDS = {
  done: ['吃完了', '吃过了', '刚吃完', '吃好了', '吃饱了', '吃完回来', '吃过饭了', '吃完啦'],
  eating: ['去吃饭', '吃饭去', '先去吃', '吃个饭', '去食堂', '下楼吃', '出去吃', '去吃了', '干饭', '吃饭了', '先吃饭'],
  none: ['不吃了', '还没吃', '没吃饭', '不饿', '不想吃'],
};

const wordsOf = (kind) => {
  const w = cfg()[kind];
  if (Array.isArray(w) && w.length) return w.map((x) => String(x ?? '').trim()).filter(Boolean);
  return WORDS[kind];
};

/**
 * ⚠️⚠️ 宽松判据（2026-09-18 要求「放宽吧」）。
 *
 * 她说话很活：「下楼吃碗牛肉面」「出门吃点东西」「去食堂随便吃点」——
 * 那十几个写死的关键词**覆盖不住**（实测「我**去楼下**吃碗牛肉面」压根不命中）。
 *
 * 所以再加一层：**含"吃" + 命中食物/吃饭场景词**就算。
 * ⚠️ 但只放宽到"高置信"为止 —— 下面两张表就是边界：
 *    · `NOT_MEAL`：**"吃×"但不是吃饭**（吃瓜 / 吃惊 / 吃亏…）→ 一律不记
 *    · `NEG_MEAL`：**否定**（还没吃 / 不吃 / 不饿）→ 记成"没在吃"，不是"在吃"
 *    宁可不记，也不要把这些记成"正在吃饭"—— **记错比不记更伤人设**
 *    （她会跟人说"我刚吃过"，而其实压根没吃）。
 */
const NOT_MEAL = ['吃瓜', '吃惊', '吃亏', '吃力', '吃瘪', '吃醋', '吃土', '吃鸡', '吃相', '吃灰'];
const MEAL_OBJ = [
  '饭', '菜', '面', '粉', '粥', '汤', '餐', '食堂', '外卖', '宵夜', '夜宵',
  '早餐', '早饭', '午餐', '午饭', '中饭', '晚餐', '晚饭', '东西', '口', '碗', '顿',
  // ⚠️ 2026-09-20 加宽（用户要求「判断都扩宽一点」）：**具体的食物名**也收进来 ——
  //    她点单时说的是"牛肉面""饺子""烤肉"，不是笼统的"饭"。
  '米线', '拉面', '刀削', '馄饨', '饺子', '包子', '馒头', '烧饼', '煎饼', '汉堡',
  '炸鸡', '薯条', '披萨', '烤肉', '烧烤', '串', '火锅', '麻辣烫', '冒菜', '盖饭',
  '炒饭', '拌饭', '便当', '寿司', '拉条', '螺蛳粉', '米皮', '凉皮', '豆花', '豆浆',
  '奶茶', '咖啡', '可乐', '啤酒', '饮料', '水果', '零食', '面包', '蛋糕', '冰淇淋',
];
const NEG_MEAL = ['还没', '没吃', '不吃', '不想吃', '没胃口', '不饿', '没空吃'];

/**
 * ⚠️⚠️ 2026-09-20 新增（用户要求「判断都扩宽一点」）：
 * **"点了什么"也算在吃** —— 因为人点单时**不说"吃"字**。
 *
 * 真实踩过：她被群友拐去吃面，说的是「**牛肉面吧，加个蛋** 你请客啊」——
 * 里面有食物词（面），就是没有"吃" → 上面那条判据完全不命中 → 状态机一点没记，
 * 用户来问「状态机运行正常吗」。
 *
 * ⚠️ 意愿词收得紧一点，别把正常说话都算进来：
 *    · 上面**已经先挡掉**了 `NOT_MEAL`（吃瓜/吃亏）和 `NEG_MEAL`（不吃/不饿）；
 *    · **问句在上游就被挡了**（`你吃什么面啊` 走不到这里）；
 *    · 所以这里只认"点单/要东西"那种语气。
 */
const ORDER_HINT = /(吧|啊|要|来|点|加|给我|我想|我吃|我喝|吃个|来碗|来个|整一个|就行)/;

/** 宽松判据 → 'done' | 'none' | 'eating' | ''（认不出来就不记） */
function looseKind(t) {
  if (NOT_MEAL.some((w) => t.includes(w))) return '';
  if (NEG_MEAL.some((w) => t.includes(w))) return 'none';
  if (/吃(完|过|好|饱)了?/.test(t)) return 'done';
  // ⚠️ 原来这里要求**必须有"吃"字** → 点单式说法（"牛肉面吧"）全漏 → 见上面 ORDER_HINT
  if (MEAL_OBJ.some((w) => t.includes(w)) && (t.includes('吃') || ORDER_HINT.test(t))) {
    return 'eating';
  }
  return '';
}

/** {status:'none'|'eating'|'done', at:number, until:number, what:string, source:string} */
let state = { status: 'none', at: 0, until: 0, what: '', source: '' };

/* ⚠️ 2026-11-30 加：**今天三顿各吃了什么**（模型生成，不是她那句话的原文）。
 *   { date:(今天), breakfast:{what,at}, lunch:{what,at}, dinner:{what,at} }
 *   —— 跟 `state` 存在同一个 json 里，省一个文件 ✓ */
let meals = { date: '', breakfast: null, lunch: null, dinner: null };

export function reload() {
  try {
    if (!existsSync(STATE_FILE)) return;
    const j = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
    const st = String(j?.status ?? 'none');
    /* ⚠️ 2026-12-03：`skipped`（这一顿没吃上）必须留在白名单里 ——
     *    不加的话重启一次就降级成 `none`，"很饿 + 原因"整套提示词当场失效 ✗ */
    state = {
      status: ['eating', 'done', 'skipped'].includes(st) ? st : 'none',
      at: Number(j?.at ?? 0) || 0,
      until: Number(j?.until ?? 0) || 0,
      what: String(j?.what ?? ''),
      source: String(j?.source ?? ''),
      reason: String(j?.reason ?? ''),
    };
    /* 还原一顿：⚠️ `skipped` 那顿的 `what` 是**空串**（本来就没吃），
     * 所以不能再用 `x.what` 当"有没有这一顿"的判据 —— 否则重启后"没吃上"整条就丢了 ✗ */
    const 还原 = (x) => {
      if (!x || typeof x !== 'object') return null;
      const at = Number(x.at) || 0;
      if (x.skipped) return { what: '', at, skipped: true, reason: String(x.reason ?? '') };
      return x.what ? { what: String(x.what), at } : null;
    };
    const mj = j?.meals
    if (mj && typeof mj === 'object') {
      meals = {
        date: String(mj.date ?? ''),
        breakfast: 还原(mj.breakfast),
        lunch: 还原(mj.lunch),
        dinner: 还原(mj.dinner),
      };
    }
    /* ALREADY_PATCHED_STATE_ALIGN —— 2026-12-03（用户：「那个吃饭的状态机啊」）——
     *   现场：`meals.lunch` 是今天 11:03 生成的「便利店半价饭团配自己腌的黄瓜」，
     *   可**状态卡片顶层还是 12-02 08:53「两个饭团」**（1.1 天前）✗
     *   真因：顶层 `state` 和 `meals` 是**两套数据** —— `state` 只有"从对话里抽到的那一顿"会写，
     *   `meals` 是到饭点生成的 ⇒ 生成的那几顿**从来不更新顶层**。
     *   ⇒ 加载时**对齐一次**：如果 `meals` 里最近一顿比顶层新，就拿它当状态 ✓
     *   （这样历史数据也能自愈，不用手工改 json） */
    try {
      const latest = ['breakfast', 'lunch', 'dinner']
        .map((k) => meals[k])
        /* ⚠️ 2026-12-03：判据从 `x.what` 放宽到 `x.what || x.skipped` ——
         *    "没吃上"的那顿没有 `what`，用老判据会**跳过它**，
         *    结果对齐到更早一顿"吃过了"，把"正饿着"盖成"吃过饭" ✗ */
        .filter((x) => x && (x.what || x.skipped) && Number(x.at) > 0)
        .sort((a, b) => Number(b.at) - Number(a.at))[0];
      if (latest && Number(latest.at) > Number(state.at)) {
        state = latest.skipped
          ? { status: 'skipped', at: Number(latest.at), until: 0, what: '', reason: String(latest.reason ?? ''), source: '生成' }
          : { status: 'done', at: Number(latest.at), until: 0, what: String(latest.what), source: '生成' };
        log.info(
          `[吃饭] 状态机对齐到最近那一顿：${latest.skipped ? `没吃上（${latest.reason || '没记原因'}）` : state.what}（${new Date(state.at).toLocaleString('zh-CN')}）`,
        );
        /* ⚠️ 对完**必须落盘** —— WebUI 的状态机页读的是 json 文件，不是这里的内存 ✗ */
        try {
          save();
        } catch {}
      }
    } catch {}
  } catch (e) {
    log.debug(`吃饭状态读取失败（当作没吃）：${e.message}`);
    state = { status: 'none', at: 0, until: 0, what: '', source: '' };
  }
}

function save() {
  try {
    mkdirSync(STATE_DIR, { recursive: true });
    const tmp = `${STATE_FILE}.tmp`;
    writeFileSync(tmp, JSON.stringify({ ...state, meals }, null, 0), 'utf8');
    renameSync(tmp, STATE_FILE);
  } catch (e) {
    log.debug(`吃饭状态写盘失败：${e.message}`);
  }
}

/**
 * 从**她自己说的一句话**里抽吃饭状态。
 *
 * @param {string} text 她说的话（不是群友的）
 * @param {string} [source] 来源，写进日志/状态方便排查（如 '剧情第 3 段'）
 * @returns {boolean} 是否改变了状态
 */
export function note(text, source = '') {
  if (!enabled()) return false;
  const t = String(text ?? '').trim();
  if (!t) return false;
  // ⚠️ **问句不算** —— 她在问别人「你吃了吗」，不是在报自己的状态。
  //    这条不加的话，"吃饭了吗"会把状态改成"正在吃"（真实踩过）。
  if (/[?？]/.test(t) || /(吗|呢)[。！!～~]*$/.test(t)) return false;

  const now = Date.now();
  const hit = (kind) => wordsOf(kind).some((k) => t.includes(k));
  const loose = looseKind(t);
  // ⚠️ 顺序定死 **done → none → eating**（放宽之后"还没吃饭"里也含"吃 + 饭"，
  //    所以"否定"必须排在"正在吃"前面，不然会把"还没吃"记成"正在吃"）
  const isDone = hit('done') || loose === 'done';
  const isNone = hit('none') || loose === 'none';
  const isEating = hit('eating') || (!isNone && loose === 'eating');

 // ⚠️ 2026-09-18 要求：**把"吃了什么"也记下来**。
  //    做法是**直接存她那句话的原文** —— 食物名是开放的（牛肉面 / 盖饭 / 泡面 / 楼下那家…），
  //    用关键词抠根本抠不全；存原话，模型自己就知道该怎么答"你吃的什么"。
  const what = t.slice(0, 60);

  if (isDone) {
    state = { status: 'done', at: now, until: 0, what, source };
    save();
    log.info(`[吃饭] → 吃过了（${source || '群里'}）：${what}`);
    return true;
  }
  if (isNone) {
    /* ⚠️ 保留 `reason`：她说「还没吃，排不上」时 `what` 已经是原因了，
     *    但如果是先前抽到/事件记的"没吃上"，那条原因不该因为她重申一句就丢掉 ✓ */
    state = { status: 'none', at: now, until: 0, what, source, reason: state.reason || '' };
    save();
    log.info(`[吃饭] → 没在吃（${source || '群里'}）：${what}`);
    return true;
  }
  if (isEating) {
    state = {
      status: 'eating',
      at: now,
      until: now + minutes() * 60 * 1000,
      what,
      source,
    };
    save();
    log.info(`[吃饭] → 正在吃，${minutes()} 分钟后自动算吃完（${source || '群里'}）：${what}`);
    return true;
  }
  return false;
}

/**
 * 读当前状态 —— **顺手处理过期**：
 * `eating` 到点了就自动变成 `done`（用户说的"吃饭时长 10 分钟"就是这个意思）。
 */
export function current(now = Date.now()) {
  if (state.status === 'eating' && state.until && now >= state.until) {
    state = { ...state, status: 'done', at: state.until };
    save();
    log.info('[吃饭] 到点了 → 自动算吃过了');
  }
 // ⚠️ 超过保留期（默认 **2 天**）→ **忘掉**，当没吃（2026-09-18 要求）。
  //    没有这条的话，两天前那句"我吃过了"会一直挂着，她隔天还说"我刚吃过"。
  if (state.status !== 'none' && state.at && now - state.at > keepMs()) {
    log.info(`[吃饭] 状态超过 ${Math.round(keepMs() / 86400000)} 天 → 忘掉（当没吃）`);
    state = { status: 'none', at: 0, until: 0, what: '', source: '' };
    save();
  }
  return { ...state };
}

/** 相对时间（"12 分钟前"），提示词里要用 */
function agoText(ms) {
  const min = Math.round(ms / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} 小时前`;
  return `${Math.round(h / 24)} 天前`;
}

/**
 * ⚠️ 2026-12-03 用户要求：
 *   「可以有没吃饭的情况，比如卖完了或者外卖被偷了，但是几率要小，
 *     随机事件导致的没吃饭也可以记」
 *   「没吃饭的话应该要强调原因和很饿的提示词，状态机框也应该变黄或者红」
 *
 * 所以「没吃成」是一种**真实可达**的状态（`status: 'skipped'`），不是"没记到"：
 *   · `planMeal()` 每顿**掷一次骰子**，小概率（默认 16%）抽到"没吃上"；
 *   · 原因从下面这张池子里随机取 —— 都是**具体到一眼能想象**的事，
 *     🚫 不写「太忙了没顾上」这种空话（她说不出口，群友也听着假）。
 */
const SKIP_REASONS = [
  '下楼去便利店，最后两个饭团刚好被前面的人拿走了，剩下只有关东煮',
  '点的外卖放门口，出去时已经被人拿走了',
  '食堂队排到拐弯，看了眼时间就没等',
  '打工的店里忙到过点，收工时那家已经收摊了',
  '一忙起来就把饭点错过去了，等想起来店都关了',
  '这个月想省一点，本来说忍一顿，结果真就饿着了',
  '买回去打开发现是坏的 / 撒了，也懒得再跑一趟',
]

/** 没吃成时抽一个原因（测试里可以固定，见 `QQBOT_MEAL_SKIP_REASON`） */
function 抽原因() {
  const fixed = String(process.env.QQBOT_MEAL_SKIP_REASON || '').trim()
  if (fixed) return fixed
  return SKIP_REASONS[Math.floor(Math.random() * SKIP_REASONS.length)]
}

/**
 * 「饿了多久」→ 一句话的分量描述。
 * ⚠️ 饿要**分层**：刚过饭点说"饿了"很自然，饿了六个小时再说"有点饿"就是嘴硬。
 */
function 饿Text(ms) {
  const min = Math.round(ms / 60000)
  if (min < 60) return { 时长: `${min} 分钟`, 分量: '肚子已经空了，能听见自己饿的那种响' }
  const h = min / 60
  if (h < 2) return { 时长: `${Math.round(h * 10) / 10} 小时`, 分量: '饿得很实在，忍得住但一直在想吃的' }
  if (h < 4) return { 时长: `${Math.round(h)} 小时`, 分量: '饿得有点狠了，手有点发软' }
  return { 时长: `${Math.round(h)} 小时`, 分量: '饿到发慌，脑子转得都慢了，说话会没力气' }
}

/**
 * 给提示词用的一段；没在吃也没吃过 → 返回空串（不占提示词）。
 *
 * ⚠️ 措辞都带**行为指令**，不是只报状态 ——
 *    只写"你吃过了"她会当背景信息忽略掉，得写清"有人喊你别再答应一顿"。
 */
export function hint(now = Date.now()) {
  if (!enabled()) return '';
  const s = current(now);
  /* ⚠️ 优先用**模型生成的**"这一顿吃了什么"；没有才退回旧的原话（老数据） */
  const tm = todayMeals(now)
  const 名 = { breakfast: '早饭', lunch: '午饭', dinner: '晚饭' }
  const 生成的那顿 = (tm[slotNow(now)] && tm[slotNow(now)].what) || ''
  /* ⚠️ 2026-12-03：`note()` 只写顶层 `state.what`、**不写 `meals`** ⇒
   *    她说了「我下楼吃碗牛肉面」之后，上面那行拿到的是**空**，
   *    "吃了什么"从来没进过提示词，有人问她只能现编 ✗
   *    ⇒ 用她自己的原话兜底，但**只认里面真有食物词**的
   *      （否则「我吃过了」也会被当成菜名，念出来很怪）。 */
  const 她原话 = String(s.what || '')
  const 此刻这顿 = 生成的那顿 || (她原话 && MEAL_OBJ.some((w) => 她原话.includes(w)) ? 她原话 : '')
  const 今天吃过的 = Object.keys(名)
    .filter((k) => tm[k] && tm[k].what)
    .map((k) => `${名[k]}${tm[k].what}`)
    .join('；')

  /* ① 这一顿**没吃成**（抽到了"没吃上"，或者事件里记进来的）—— 2026-12-03
   *   ⚠️ 这一档必须**说清原因 + 承认饿**：只写"你没吃"她照样能编一个吃了什么，
   *      而"饿"这个身体感是唯一能把她钉在现场的东西。 */
  if (s.status === 'skipped') {
    const 饿 = 饿Text(now - (s.at || now))
    const 原因 = String(s.reason || '').trim()
    const 顿 = 名[slotNow(s.at) || ''] || '饭'
    return [
      '## 🍚 这一顿你**没吃成**（真实状态，不是忘了记）',
      '',
      `你 ${agoText(now - (s.at || now))}本来要去吃${顿}，${原因 || '最后没吃上'}。`,
      `到现在空了大约 ${饿.时长}，${饿.分量}。`,
      '',
      '⚠️ **饿是真的** —— 有人问"吃了吗"，别顺口说"吃了"，也别嘴硬说"不饿"。',
      '⚠️ **要讲清为什么没吃上**：被问起来会自己把经过说一遍（就是上面那件事），',
      '  不是一句"没吃上"就带过 —— 人饿着的时候会多念两句，还会拿它当由头扯到别的事上。',
      ...(今天吃过的
        ? [`⚠️ 今天到这会儿只吃过：${今天吃过的} —— 别把这几样再说一遍，重点是"这顿空着"。`]
        : ['⚠️ 今天到现在**一顿正经的都没吃上**。']),
      '⚠️ 有人喊你一起吃 / 说"我去弄点吃的" → **答应的可能性很高**，',
      '  但别表现得像饿急了抢 —— 会先犹豫一下、嘴上还要找补半句，比自己主动讨要像她。',
    ].join('\n')
  }

  /* ② 没记到吃 —— 原来这里直接返回空串，等于"没吃饭"这件事她完全不知道。
   *   现在**只在真的像"还没吃"的时候**说（她自己说"不饿 / 不想吃"就尊重她，一个字不加）。 */
  if (s.status === 'none') {
    const 现在吃 = slotNow(now)
    if (!现在吃) return ''
    if (/不饿|不想吃|没胃口|吃不下/.test(她原话)) return ''
    if (!今天吃过的) {
      const hh = String(new Date(now).getHours()).padStart(2, '0')
      return [
        `## 🍚 你还没吃上${名[现在吃]}`,
        '',
        `现在 ${hh} 点多，这一顿还空着。`,
        '⚠️ 有人问"吃了没" → **照实说没吃**，别顺口说"吃了"。',
        '⚠️ **要把原因带出来**：为什么还没吃（在忙 / 在路上 / 排不上 / 想省着点）——',
        '  只回"还没呢"太干，她会自己补半句，哪怕只是"等会儿"。',
        '⚠️ 饿就承认，但分量是**小声抱怨**那种，别喊得像要饿晕了。',
      ].join('\n')
    }
    return ''
  }

  /* ③ 正在吃 */

  if (s.status === 'eating') {
    const left = Math.max(0, Math.round((s.until - now) / 60000));
    return [
      '## 🍚 你现在**正在吃饭**（真实状态，别当成随口一说）',
      '',
      `你 ${agoText(now - s.at)}开始吃的，估计还要 ${left} 分钟左右。`,
      // ⚠️ 2026-09-18：把"吃了什么"也给她（存的是她那句话的原文）——
      //    不然群友问"你吃的什么"，她只能现编一个。
      ...(此刻这顿
        ? [
            `这一顿你吃的是：**${此刻这顿}** —— 有人问吃的什么就照这个说。`,
            '🚫 **别另编一个别的** —— 就是这一样，说岔了比自己没吃还怪。',
          ]
        : []),
      '⚠️ 这期间有人叫你一起吃饭 / 问你在干嘛 → 直说**正在吃**，**别又答应一顿**。',
      '⚠️ 别人问你别的（正事、服务器、聊天）照样答，吃饭只影响"要不要再吃一顿"这件事。',
    ].join('\n');
  }

  return [
    '## 🍚 你今天已经吃过饭了',
    '',
    `你 ${agoText(now - s.at)}吃的。`,
    ...(今天吃过的 ? [`今天吃过的：${今天吃过的} —— 有人问吃了什么就照着说。`] : []),
    '⚠️ 有人现在叫你一起吃饭 → 可以说**刚吃过 / 不饿**，或者说"陪你坐会儿" ——',
    '  **但别再答应吃一顿**（同一顿吃两次，群友会觉得你没记性）。',
    '⚠️ 但**这不是万能的**：如果对方明说是**下一顿**（早饭 / 午饭 / 晚饭、或者已经隔了很久），',
    '  那就是新的一顿，正常答应就行。',
  ].join('\n');
}

/** 本地日期 YYYY-MM-DD —— ⚠️ 别用 toISOString()，那是 UTC，凌晨会算成前一天 */
function 本地日(now = Date.now()) {
  const d = new Date(now)
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-')
}

/** 现在该吃哪一顿（早 6-10 / 中 11-15 / 晚 17-21） */
export function slotNow(now = Date.now()) {
  const h = new Date(now).getHours()
  if (h >= 6 && h < 10) return 'breakfast'
  if (h >= 11 && h < 15) return 'lunch'
  if (h >= 17 && h < 21) return 'dinner'
  return ''
}

/** 今天这三顿现在都记了什么（给状态机页/提示词用） */
export function todayMeals(now = Date.now()) {
  const d = 本地日(now)
  if (meals.date !== d) return { date: d, breakfast: null, lunch: null, dinner: null }
  return { ...meals }
}

let planning = false

/**
 * 到饭点就生成**这一顿吃了什么**（走云端轻调用，一天最多三次）。
 * 参照官方外传《祥子家的晚餐》的调子：离开富裕的家、自己打工、省吃俭用，
 * 但**意外地乐在其中** —— 简朴，却被她弄得很认真。
 * @returns {Promise<boolean>} 有没有真的生成
 */
export async function planMeal({ context = "", personaHint = "", force = false, slot: wantSlot = "" } = {}) {
  if (planning) return false
  if (config.meal?.aiPlan === false) return false
  const now = Date.now()
  /* `force` 只给测试/手动补用（不在饭点也能生成一顿），平时别传 ✓ */
  const slot = force ? wantSlot || slotNow(now) || 'dinner' : slotNow(now)
  if (!slot) return false
  const d = 本地日(now)
  if (meals.date !== d) meals = { date: d, breakfast: null, lunch: null, dinner: null }
  if (meals[slot]) return false
  /* ⚠️ 2026-12-03：**小概率"没吃上"** —— 用户要求
   *   「可以有没吃饭的情况，比如卖完了或者外卖被偷了，但是几率要小」。
   *   掷骰放在调模型**之前**：既省钱，也因为"没吃上"压根不需要生成内容。
   *   ⚠️ 上午饭/午饭/晚饭**各自独立**掷 —— 不是"一天最多饿一次"，
   *      连着两顿没吃上才是"今天真惨"那种一天（概率 0.12² ≈ 1.4%，够稀有）。 */
  const 跳过率 = (() => {
    const v = Number(cfg().skipChance)
    return Number.isFinite(v) && v >= 0 ? v : 0.12
  })()
  if (Math.random() < 跳过率) {
    const reason = 抽原因()
    meals[slot] = { what: '', at: now, skipped: true, reason }
    state = { status: 'skipped', at: now, until: 0, what: '', reason, source: '生成' }
    save()
    log.info(`[吃饭] 今天的${{ breakfast: '早饭', lunch: '午饭', dinner: '晚饭' }[slot]}没吃上：${reason}`)
    return true
  }
  planning = true
  try {
    const { phrase } = await import('./llm.js')
    const 名 = { breakfast: '早饭', lunch: '午饭', dinner: '晚饭' }[slot]
    const sys = [
      '你在替一个角色写「这一顿她吃了什么」。只输出那一行内容，不要解释、不要引号。',
      '她的处境（官方外传《祥子家的晚餐》那个调子）：离开富裕的家、自己打工、省吃俭用，',
      '但**意外地乐在其中** —— 简朴，却被她弄得很认真、有点小讲究。',
      '要求：',
      '- **写具体吃了什么**（什么东西 + 怎么来的：自己做 / 便利店打折 / 剩的 / 打工店里带的）',
      '- 符合她的经济状况：便宜、凑合，但不寒酸到可怜',
      '- 🚫 别写「随便吃了点」「对付了一口」这种空话 —— 群里问她吃了什么，要答得出来',
      '- 30 字以内，一句话，第一人称的口气（不用加「我」开头也行）',
    ].join('\n')
    const user = [
      personaHint ? `你是谁：${personaHint}` : '',
      `现在是 ${new Date(now).toTimeString().slice(0, 5)}，要写的是**${名}**。`,
      context ? `今天发生的事：\n${String(context).slice(0, 400)}` : '',
      Object.keys(名).filter((k) => meals[k] && meals[k].what).length
        ? `今天已经写过的：${Object.keys(名).map((k) => (meals[k] && meals[k].what ? `${名[k]}${meals[k].what}` : '')).filter(Boolean).join('；')}`
        : '',
      '⚠️ 别跟今天已经写过的那顿重复（换一样东西/换一种弄法）',
      '写她这一顿吃了什么。',
    ]
      .filter(Boolean)
      .join('\n')
    const raw = await phrase({ system: sys, user, maxTokens: 120, timeoutMs: 15000 })
    const what = String(raw || '')
      .replace(/^["「『]|["」』]$/g, '')
      .split('\n')[0]
      .trim()
      .slice(0, 60)
    if (!what) {
      log.warn('[吃饭] 模型没写出来（这一顿先空着）')
      return false
    }
    meals[slot] = { what, at: now }
    /* ALREADY_PATCHED_PLAN_UPDATES_STATE —— 2026-12-03（用户：「为什么吃饭状态没有更新」）——
     *   现场：`meals.lunch` 11:03 已经生成了「便利店半价饭团配自己腌的黄瓜」，
     *   可**状态卡片上还是 12-02 08:53「两个饭团」**（1.1 天前的）✗
     *   真因：这段只写 `meals[slot]`，**没动顶层的 `state`（status/at/what/source）**
     *   ⇒ 顶层那四个字段永远停在"最后一次从对话里抽到的"那一顿上。
     *   ⇒ 生成完顺手把顶层也更新成这一顿 ✓ */
    state = { status: 'done', at: now, until: 0, what, source: '生成' }
    save()
    log.info(`[吃饭] 今天的${{ breakfast: '早饭', lunch: '午饭', dinner: '晚饭' }[slot]}：${what}`)
    return true
  } catch (e) {
    log.debug(`[吃饭] 生成失败（忽略）：${e.message}`)
    return false
  } finally {
    planning = false
  }
}

/**
 * **外部**告诉她"这一顿吃了什么"（对话里对方说「带你去吃火锅」、日常事件写「被同事拉去吃面」）。
 * ⚠️ 会覆盖 `planMeal()` 自动生成的那份 —— 真实发生的事优先于"估的" ✓
 *
 * ⚠️ 2026-12-03：现在也能记**"没吃上"**（`skipped: true` + `reason`）——
 *    剧情里写"外卖被偷了"、群里她自己说"排了半天队没吃上"，
 *    都该落成**同一件事的两面**：这一顿是空的，而且知道为什么空 ✓
 */
export function setMeal({
  what = '',
  status = 'done',
  at = Date.now(),
  source = '',
  skipped = false,
  reason = '',
} = {}) {
  const d = 本地日(at)
  if (meals.date !== d) meals = { date: d, breakfast: null, lunch: null, dinner: null }
  const slot = slotNow(at) || 'dinner'
  if (skipped) {
    const r = String(reason || what || '').trim().slice(0, 80)
    meals[slot] = { what: '', at, skipped: true, reason: r }
    state = { status: 'skipped', at, until: 0, what: '', reason: r, source }
    save()
    log.info(`[吃饭] 记到一顿没吃上（${source || '?'}）：${r}`)
    return true
  }
  const w = String(what || '').trim().slice(0, 60)
  if (!w) return false
  meals[slot] = { what: w, at }
  state = { status: status === 'eating' ? 'eating' : 'done', at, until: 0, what: w, source }
  save()
  log.info(`[吃饭] 从对话/事件里记到一顿（${source || '?'}）：${w}`)
  return true
}

/** 给**极简提示词**用的一行版："早饭X；午饭Y；晚饭Z"（没有就空串） */
export function brief(now = Date.now()) {
  try {
    const t = todayMeals(now)
    const 名 = { breakfast: '早饭', lunch: '午饭', dinner: '晚饭' }
    /* ⚠️ 2026-12-03：「没吃上」必须写进这一行 ——
     *    lite 那版提示词短，只靠这一句带状态；漏了就等于"她今天没吃饭"完全隐身 ✗ */
    const rows = Object.keys(名)
      .map((k) => {
        const m = t[k]
        if (!m) return ''
        if (m.skipped) return `${名[k]}没吃上（${m.reason || '没吃到'}）`
        return m.what ? `${名[k]}${m.what}` : ''
      })
      .filter(Boolean)
    const s = current(now)
    const 饿着 = s.status === 'skipped' || Object.keys(名).some((k) => t[k] && t[k].skipped)
    if (!rows.length) {
      if (s.status === 'eating') return '正在吃（还没说吃了什么）'
      if (s.status === 'skipped') return `这顿没吃上（${s.reason || '没吃到'}），正饿着`
      return ''
    }
    return rows.join('；') + (饿着 && s.status !== 'done' ? '｜现在饿着，别装吃过' : '')
  } catch {
    return ''
  }
}
/** 给管理界面/自检看 */
export function status(now = Date.now()) {
  const s = current(now);
  return {
    ...s,
    enable: enabled(),
    minutes: minutes(),
    leftMs: s.status === 'eating' ? Math.max(0, s.until - now) : 0,
    path: STATE_FILE,
  };
}

/** 测试专用 */
export function __clear() {
  state = { status: 'none', at: 0, until: 0, what: '', source: '' };
  save();
}

// ⚠️ 模块加载时就恢复（和 `tic.js` 同一个做法）——
//    不在这里加载的话，机器人一重启"她吃过了"就忘了，这道闸等于没接上。
reload();
