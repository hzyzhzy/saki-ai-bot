/**
 * 「她的作息 / 精神状态」状态机（2026-11-30）。
 *
 * 第一版是**写死的时段**（01:30 睡 / 08:30 起），用户当场纠正：
 *   「睡觉起床时间应该是和随机事件一样模型生成的，会被随机事件和消息影响，
 *     然后给她发消息就会吵醒她，第二天影响随机事件，可能会赖床或者迟到」
 *
 * ⇒ 现在改成**每天由模型定一次**，并且带因果链：
 *
 *   ① `plan()`：模型看「今天发生了什么 + 昨晚被吵醒几次 + 疲劳」⇒ **估**她今天从几点开始犯困、大概几点醒
 *      再给一句她自己的理由（跟 `life.js` 生成日常事件是同一套做法，都走 `llm.phrase()`）
 *   ② `now()`：用**模型定的**作息判状态；睡着时有人说话 ⇒ **被吵醒**，`wokeCount++`、疲劳涨
 *   ③ 疲劳高 ⇒ 起床时间往后推（赖床）
 *   ④ `text()`：拼进提示词的那一段（睡着被吵醒 / 刚醒 / 困了 / 缺觉没精神）
 *
 * ⚠️ 正常醒着且不困 ⇒ `text()` 返回**空串**，白天一个字节都不占提示词 ✓
 * ⚠️ 只给判据和方向，不给能照着念的句子（铁律）。
 * ⚠️ 放 `kTailLate`（每轮会变的那段）⇒ 不碰静态前缀，缓存不受影响。
 * ⚠️ 落盘沿用 meal.js 那套：写 `.tmp` 再 rename；测试用 `QQBOT_SLEEP_FILE` 隔离。
 */
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'node:fs'
import { join, basename } from 'node:path'
import { ROOT, config, CONFIG_FILE, stateDir } from './config.js'
import { log } from './log.js'

const STATE_DIR = join(stateDir());

function stateFile() {
  const explicit = process.env.QQBOT_SLEEP_FILE;
  if (explicit) return join(ROOT, explicit)
  const cfgName = basename(CONFIG_FILE ?? '');
  if (/test/i.test(cfgName)) {
    return join(STATE_DIR, `__test-${cfgName.replace(/\.ya?ml$/i, '')}-sleep.json`);
  }
  return join(STATE_DIR, 'sleep.json');
}

const STATE_FILE = stateFile();

/** 兜底作息（模型还没生成过 / 生成失败时用） */
const 默认 = { bedtime: '01:30', wakeAt: '08:30' }

let state = {
  day: '',
  bedtime: 默认.bedtime,
  wakeAt: 默认.wakeAt,
  reason: '',
  wokeCount: 0,
  fatigue: 0,
  lastPokeAt: 0,
  lastTickAt: 0, // 上次结算疲劳的时刻（避免每轮重复累加）
}

/** `'1:30'` / `'01:30'` → `'01:30'`；认不出就退回默认 */
function 归一时刻(v, def) {
  const m = String(v ?? '').trim().match(/^(\d{1,2})[:：](\d{2})$/);
  if (!m) return def
  const h = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(mm) || h > 23 || mm > 59) return def
  return `${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function reload() {
  try {
    if (!existsSync(STATE_FILE)) return
    const j = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
    state = {
      day: String(j?.day ?? ''),
      bedtime: 归一时刻(j?.bedtime, 默认.bedtime),
      wakeAt: 归一时刻(j?.wakeAt, 默认.wakeAt),
      reason: String(j?.reason ?? ''),
      wokeCount: Math.max(0, Number(j?.wokeCount) || 0),
      fatigue: Math.max(0, Math.min(100, Number(j?.fatigue) || 0)),
      lastPokeAt: Number(j?.lastPokeAt) || 0,
      lastTickAt: Number(j?.lastTickAt) || 0,
    }
  } catch (e) {
    log.debug(`[作息] 读取失败（用默认作息）：${e.message}`);
  }
}

function save() {
  try {
    mkdirSync(STATE_DIR, { recursive: true });
    const tmp = `${STATE_FILE}.tmp`;
    writeFileSync(tmp, JSON.stringify(state), 'utf8');
    renameSync(tmp, STATE_FILE);
  } catch (e) {
    log.debug(`[作息] 写盘失败：${e.message}`);
  }
}

const 到分 = (hhmm) => {
  const [h, m] = String(hhmm || '').split(':').map(Number);
  return (Number(h) || 0) * 60 + (Number(m) || 0);
}
const 分钟数 = (d = new Date()) => d.getHours() * 60 + d.getMinutes()
const hhmm = (d = new Date()) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
const 今天 = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** 疲劳高就赖床：起床时间往后推（最多 40 分钟） */
function 实际起床() {
  const base = 到分(state.wakeAt);
  const 推 = state.fatigue >= 80 ? 40 : state.fatigue >= 50 ? 20 : 0;
  const m = (base + 推) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** 现在是不是睡觉时段（跨午夜：bedtime ~ 实际起床） */
function 在睡时段(d = new Date()) {
  const sb = 到分(state.bedtime);
  const wk = 到分(实际起床());
  const m = 分钟数(d);
  if (sb === wk) return false
  return sb > wk ? m >= sb || m < wk : m >= sb && m < wk;
}

/** 睡前那段（准备睡了但还没到 bedtime） */
function 困了时段(d = new Date()) {
  const sb = 到分(state.bedtime);
  const from = (sb - 60 + 1440) % 1440;
  const m = 分钟数(d);
  if (from < sb) return m >= from && m < sb
  return m >= from || m < sb;
}

/**
 * 当前精神状态。
 * @returns {{kind:'asleep'|'woken'|'just-woke'|'sleepy'|'tired'|'awake', label:string, hhmm:string}}
 */
export function now() {
  const d = new Date();
  const t = d.getTime();
  /* ⚠️ 2026-11-30 加：**熬夜本身就是累的** —— 原来疲劳只在"被吵醒"时涨，
   *   结果熬到凌晨三点疲劳还是 0 ✗。现在过了 bedtime 还没睡就按时间涨
   *   （每分钟 +0.4，一小时约 +24）；用 lastTickAt 结算，重复调用不会重复加 ✓ */
  if (state.lastTickAt && t > state.lastTickAt) {
    const dtMin = Math.min(30, (t - state.lastTickAt) / 60000) // 一次最多补算 30 分钟
    /* ⚠️ 熬夜起点：**过了 0 点还没睡就算熬夜**（凌晨熬夜最伤）；
     *   其余时间从她自己的犯困点起算。原来只认 bedtime，
     *   结果 01:23（她 02:48 才犯困）疲劳还是 0，用户当场指出 ✗ */
    const 现在分 = 分钟数(d);
    const 起点 = 现在分 < 6 * 60 ? 0 : 到分(state.bedtime);
    const 过了睡点 = 现在分 > 起点
    if (过了睡点 && !在睡时段(d)) {
      const 加 = dtMin * 0.4;
      if (加 > 0.05) {
        state.fatigue = Math.min(100, state.fatigue + 加);
        state.lastTickAt = t;
        save();
      }
    } else {
      state.lastTickAt = t;
    }
  } else if (!state.lastTickAt) {
    state.lastTickAt = t;
  }

  // ① 睡着中 —— 被叫醒就记一笔（30 分钟内算同一次）
  if (在睡时段(d)) {
    if (!state.lastPokeAt || t - state.lastPokeAt > 30 * 60000) {
      state.lastPokeAt = t;
      state.wokeCount += 1;
      state.fatigue = Math.min(100, state.fatigue + 15);
      save();
      log.info(`[作息] ${hhmm(d)} 她在睡，被叫醒（今晚第 ${state.wokeCount} 次，疲劳 ${state.fatigue}）`);
    }
    return {
      kind: 'woken',
      label: state.wokeCount > 1 ? `睡着了·被吵醒（今晚第 ${state.wokeCount} 次）` : '睡着了·被吵醒',
      hhmm: hhmm(d),
    }
  }

  // ② 刚被吵醒、还没到起床点
  if (state.lastPokeAt && t - state.lastPokeAt < 30 * 60000) {
    return { kind: 'woken', label: '刚被吵醒·还没缓过来', hhmm: hhmm(d) }
  }

  // ③ 刚起床（起床点之后 40 分钟内；疲劳高会更钝）
  {
    const wk = 到分(实际起床());
    const m = 分钟数(d);
    if (m >= wk && m < wk + 40) {
      return { kind: 'just-woke', label: state.fatigue >= 50 ? '刚醒·没睡够' : '刚醒', hhmm: hhmm(d) }
    }
  }

  // ④ 准备睡了 —— ⚠️ 分两档：『开始犯困』(前 3 小时~前 1 小时) 和『困了』(前 1 小时内)
  if (困了时段(d)) return { kind: 'sleepy', label: '困了', hhmm: hhmm(d) }
  {
    const sb = 到分(state.bedtime);
    const m = 分钟数(d);
    const 还差 = (sb - m + 1440) % 1440;
    if (还差 > 60 && 还差 <= 180) return { kind: 'slightly-sleepy', label: '开始犯困', hhmm: hhmm(d) }
  }

  // ⑤ 白天但缺觉
  if (state.fatigue >= 60) return { kind: 'tired', label: `没精神（疲劳 ${state.fatigue}）`, hhmm: hhmm(d) }

  return { kind: 'awake', label: '正常', hhmm: hhmm(d) }
}

/**
 * 拼进提示词的那一段。⚠️ 正常醒着 ⇒ 返回**空串**。
 */
export function text() {
  const s = now();
  if (s.kind === 'awake') return ''

  if (s.kind === 'woken') {
    return [
      '',
      '# 【你现在是睡着的 / 刚被吵醒】',
      `- 现在是 **${s.hhmm}**，你 ${state.bedtime} 上下就开始犯困、后来睡着了。脑子是懵的：`,
      '  · 回得**短**（一两个词、半句都行），别解释、别展开、别分条',
      '  · 可以带起床气（不耐烦、嫌吵、想接着睡），但**别演过头**、别骂人',
      '  · 🚫 别问「怎么了呀」「什么事呀」这种打完鸡血的句子 —— 困的人是敷衍的',
      '  · 他要是真有急事，你**照样会管**，只是语气钝、短、懒得铺垫',
      '  · 不用主动说「我被吵醒了」—— 表现成语气，别当台词报出来',
      '',
    ].join('\n');
  }

  if (s.kind === 'just-woke') {
    const rows = [
      '',
      '# 【你刚醒，还没完全清醒】',
      `- 现在是 **${s.hhmm}**，你 ${state.wakeAt} 前后醒的：说话还带着刚醒的钝感，句子短一些，`,
      '  对细节反应慢半拍（可能听漏、可能答得不全）；不用刻意表演，别写成抒情。',
    ];
    if (state.fatigue >= 50) rows.push('  · 而且昨晚没睡好（被吵醒过），今天整个人是钝的、容易走神。')
    rows.push('');
    return rows.join('\n');
  }

  if (s.kind === 'slightly-sleepy') {
    return [
      '',
      '# 【你开始犯困了】',
      `- 现在是 **${s.hhmm}**，天不早了，困意上来了但还能撑：回话会短一点、
      顺着聊还行，主动开新话题的劲头不大；不用说出来，表现成语气就行。`,
      '',
    ].join('\n');
  }

  if (s.kind === 'sleepy') {
    return [
      '',
      '# 【你困了，准备睡】',
      `- 现在是 **${s.hhmm}**，你 ${state.bedtime} 上下开始犯困了：话变短、开始收尾，`,
      '  不太想展开新话题（他非要说也能接，但不会主动聊长的）；别每句都提困。',
      '',
    ].join('\n');
  }

  return [
    '',
    '# 【你今天没精神】',
    `- 昨晚被吵醒过 ${state.wokeCount} 次，人是钝的：话比平时少一些、反应慢半拍，`,
    '  不用主动解释原因，也别一直喊累 —— 就是**没力气多说**。',
    '',
  ].join('\n');
}

/* ── 让模型定今天的作息 ─────────────────────────── */

let planning = false;

/**
 * 让模型定「今晚几点睡 / 明早几点起」（每天一次）。
 * 和 `life.js` 生成日常事件是同一套做法（都走 `llm.phrase()`，云端轻调用）。
 *
 * @param {object} p
 * @param {string} [p.todayText] 今天发生了什么（日常事件 / 剧情摘要）
 * @param {string} [p.personaHint] 她是谁
 * @returns {Promise<boolean>} 有没有真的更新
 */
export async function plan({ todayText = '', personaHint = '' } = {}) {
  if (planning) return false
  if (config.sleep?.aiPlan === false) return false
  const d = new Date();
  const m = 分钟数(d);
  // 只在傍晚（18:00）之后到凌晨 04:00 之间定"今晚" —— 白天定没意义
  if (!(m >= 18 * 60 || m <= 4 * 60)) return false
  const 目标日 = 今天(d);
  if (state.day === 目标日) return false

  planning = true;
  try {
    const { phrase } = await import('./llm.js');
    /* ⚠️ 必须把**星期几 / 明天要不要上课**喂进去 —— 第一版没喂，模型张嘴就是
     *   「反正明天上午没事」，而那天明天明明是周一有课 ✗（用户当场指出：
     *   「为什么每天没事？明天不是星期一吗」） */
    const 周名 = ['日', '一', '二', '三', '四', '五', '六'];
    const 明 = new Date(d.getTime() + 86400e3);
    const 明天周 = 周名[明.getDay()];
    const 明天上课 = 明.getDay() >= 1 && 明.getDay() <= 5;
    const sys = [
      '你在**估**一个角色今晚的困意。只输出一个 JSON，不要解释、不要代码块。',
      '格式：{"bedtime":"HH:MM","wakeAt":"HH:MM","reason":"一句话"}',
      '规则：',
      '⚠️ 作息**不是计划出来的** —— 人是困了才睡得着，不困躺着也睡不着。所以：',
      '- bedtime = 她**从几点开始犯困**（不是打算几点睡），在 21:30 ~ 03:30 之间',
      '- wakeAt = 她大概几点会醒（自然醒混着闹钟），在 06:30 ~ 10:30 之间',
      '- ⚠️ **分钟要具体**（02:37、09:14 这种），🚫 别给整点 / 整半点 —— 没人准点睡准点起',
      '- 要跟今天发生的事、**以及明天是星期几、明天有没有课**对得上',
      '- 明天要上课 ⇒ 别熬太晚，原因里要体现明天有课',
      '- **别每天都一样**，真人每天不一样（差半小时到一小时很正常）',
      '- reason 写的是**今天怎么弄成这样的**（一句话，她自己的口气，不是说明文）',
    ].join('\n');
    const user = [
      personaHint ? `你是谁：${personaHint}` : '',
      `现在是 ${hhmm(d)}，今天是星期${周名[d.getDay()]}。`,
      `明天是星期${明天周}，${明天上课 ? '**工作日，要上课/有事，别定太晚**' : '周末，可以晚点起'}。`,
      `昨晚被吵醒过 ${state.wokeCount} 次，当前疲劳 ${state.fatigue}/100。`,
      state.reason ? `上次你定的作息理由是：${state.reason}` : '',
      todayText ? `今天发生的事：\n${String(todayText).slice(0, 600)}` : '',
      '定今晚几点睡、明早几点起。',
    ]
      .filter(Boolean)
      .join('\n');

    const raw = await phrase({ system: sys, user, maxTokens: 200, timeoutMs: 20000 });
    const m2 = String(raw || '').match(/\{[\s\S]*\}/);
    if (!m2) {
      log.warn(`[作息] 模型没给出能认的 JSON：${String(raw || '').slice(0, 120)}`);
      return false;
    }
    let o;
    try {
      o = JSON.parse(m2[0]);
    } catch {
      log.warn(`[作息] JSON 解析失败：${m2[0].slice(0, 120)}`);
      return false;
    }
    /* ⚠️ 再补一道抖动：模型就算偏要写 02:40 / 09:00，也要打散成 02:37 / 09:14 —— 
     *   「没有人会准点起床睡觉」是用户明确说的 ✓ */
    const 抖动 = (hhmm, maxMin = 20) => {
      const base = 到分(hhmm);
      const dd = Math.floor(Math.random() * (maxMin * 2 + 1)) - maxMin;
      const m3 = (base + dd + 1440) % 1440;
      return `${String(Math.floor(m3 / 60)).padStart(2, '0')}:${String(m3 % 60).padStart(2, '0')}`;
    }
    const bedtime = 抖动(归一时刻(o.bedtime, 默认.bedtime));
    const wakeAt = 抖动(归一时刻(o.wakeAt, 默认.wakeAt));
    const 睡多久 = (到分(wakeAt) - 到分(bedtime) + 1440) % 1440;
    if (睡多久 < 240 || 睡多久 > 660) {
      log.warn(`[作息] 模型给的作息不合理（睡 ${Math.round(睡多久 / 60)} 小时）⇒ 用默认`);
      return false;
    }
    state = {
      ...state,
      day: 目标日,
      bedtime,
      wakeAt,
      reason: String(o.reason || '').slice(0, 60),
      wokeCount: 0, // 新的一天，昨夜被吵醒次数清零（疲劳只回落一部分，睡一觉才消）
      fatigue: Math.max(0, state.fatigue - 40),
    }
    save();
    log.info(`[作息] 今天估的：${bedtime} 开始犯困 / 大概 ${wakeAt} 醒` + (state.reason ? `（${state.reason}）` : ''));
    return true;
  } catch (e) {
    log.debug(`[作息] 让模型定作息失败（用默认）：${e.message}`);
    return false;
  } finally {
    planning = false;
  }
}

/** 她在睡的时候有人说话 ⇒ 记一次被吵醒（`now()` 里也会自动记，这里给外部显式调） */
export function poked(by = '') {
  const s = now();
  if (s.kind !== 'woken') return false
  log.info(`[作息] 被吵醒${by ? `（${by}）` : ''}`);
  return true;
}

/**
 * 今天"没睡好"的程度 —— 给 `life.js` 决定早上那条事该往好里走还是往坏里走。
 * ⚠️ 只对**早上**时段生效（起床、赶车这些跟睡眠直接相关），别让全天都变倒霉。
 */
export function branchBias() {
  const f = state.fatigue;
  if (f >= 80) return { 大凶: 4, 凶: 3 }
  if (f >= 50) return { 凶: 2.5, 大凶: 1.5 }
  if (f >= 25) return { 凶: 1.4 }
  return null;
}

/** 今天是不是真的可能迟到（没睡好 / 赖床）—— 给日志和界面用 */
export function isLateRisk() {
  return state.fatigue >= 50 || 实际起床() !== state.wakeAt;
}

/**
 * 给**极简提示词**用的一行版（全量那段有 5~6 行，小模型吃不下也不该占）。
 * 正常醒着 ⇒ 空串，一个字节都不占 ✓
 */
export function brief() {
  try {
    const s = now();
    if (s.kind === 'awake') return ''
    /* ⚠️ 说明文案里**别再重复状态名**（label 已经是「开始犯困」了，说明再写一遍就成
     *   「开始犯困（01:45）—— 开始犯困，话不多」）⇒ 这里只说"该怎么说话" ✓ */
    const 说明 = {
      woken: '迷糊，回得短、别展开',
      'just-woke': '还没清醒，反应慢半拍',
      sleepy: '话变短、想收尾',
      'slightly-sleepy': '话不多，不太主动开新话题',
      tired: '话少，没力气多说',
    }
    return `${s.label}（${s.hhmm}）—— ${说明[s.kind] || ''}`;
  } catch {
    return '';
  }
}
/** 给界面看的时段 */
export function window() {
  return { bedtime: state.bedtime, wakeAt: state.wakeAt, realWake: 实际起床() }
}

/** 给状态机页看的快照 */
export function snapshot() {
  return {
    ...now(),
    bedtime: state.bedtime,
    wakeAt: state.wakeAt,
    realWake: 实际起床(),
    reason: state.reason,
    wokeCount: state.wokeCount,
    fatigue: Math.round(state.fatigue),
    day: state.day,
    planned: !!state.day,
  }
}

/** 测试用 */
export function __reset(st = {}) {
  state = {
    day: String(st.day ?? ''),
    bedtime: 归一时刻(st.bedtime, 默认.bedtime),
    wakeAt: 归一时刻(st.wakeAt, 默认.wakeAt),
    reason: String(st.reason ?? ''),
    wokeCount: Number(st.wokeCount) || 0,
    fatigue: Number(st.fatigue) || 0,
    lastPokeAt: Number(st.lastPokeAt) || 0,
    lastTickAt: Number(st.lastTickAt) || 0,
  }
}

reload();
