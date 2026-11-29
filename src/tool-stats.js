/**
 * 工具调用次数统计（2026-10-19 要求）。
 *
 * 用户原话：「在**功能卡片**加一个**工具调用入口**，里面以**长条卡片**形式展示
 *            **所有目前已启用的工具**，并且在后面显示**累计调用次数**和**今日调用次数**」。
 *
 * ## 记什么
 * 每调一次工具 ⇒ `hit(名字)` ⇒ 存两本账：
 *   · `total[名字]`：**累计**（跨天不清）
 *   · `days['2026-10-19'][名字]`：**当天**（留着 30 天，够看"最近几天"）
 * ⚠️ 按天聚合 ⇒ 文件不会无限长大；30 天前的自动清 ✓
 *
 * ## 落哪
 * `state/tool-stats.json`（`state/` 不进版本库，这是运行期数据）。
 * ⚠️ 写盘**不 await**（调用方都是热路径，别为记账拖慢回复）；失败只记 debug ✓
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, stateDir } from './config.js';
import { log } from './log.js';

const FILE = process.env.QQBOT_TOOL_STATS_FILE
  ? join(ROOT, process.env.QQBOT_TOOL_STATS_FILE)
  : join(stateDir(), 'tool-stats.json');

const KEEP_DAYS = 30;

/* ⚠️⚠️⚠️ 2026-11-27 改（用户：「把 webui 工具调用的页面更新一下，每次改了工具调用都要更新」）——
 *
 *   原来下面这张 `CATALOG` 是**手抄的第二份清单**，和 `tools-fc.js` 的 `TOOLS` 各管一段 ⇒
 *   实测已经漂移（这就是"页面和真实工具对不上"的根因）：
 *     · TOOLS 里有 7 个工具页面不显示：不接 / 翻记忆 / 记笔记 / 取消提醒 /
 *       看错误报告 / 深度思考 / 读群公告
 *     · 页面又列着 3 个 TOOLS 里已经没有的：好感度 / 记住 / 忘掉
 *   ⇒ 现在**通用工具全部从 `TOOLS` 自动派生**：改了 `tools-fc.js` 这一页跟着变，不用手抄 ✓
 *     只有「工作模式专用的那几个」还手写 —— 它们根本不在 `TOOLS` 里，
 *     走的是 `private-work.js` 自己的 `TOOL_NAMES` ✓
 */
import { TOOLS } from './tools-fc.js';

/** 工作模式专用（不在 `TOOLS` 里，`private-work.js` 那套状态机自己认） */
const WORK_ONLY = [
  { name: '交付', desc: '发产物（范围/文件/时间都由她说；无延迟那档是立刻发）' },
  { name: '够开工', desc: '材料齐了 ⇒ 进"问他要不要开始"那一档' },
  { name: '补收', desc: '再拉一遍没下好的文件' },
  { name: '补发', desc: '他说之前发的文件丢了 ⇒ 主对话点名 + 立刻发；那份已经不在了就如实说' },
  { name: '报价', desc: '把"他在问价"报给主人' },
  { name: '收款码', desc: '发收款码 + 润一句（20 条内不重复发）' },
  { name: '退款', desc: '骂人 / 退款 ⇒ 记状态 + 报主人' },
  { name: '加急', desc: '把交付时间往前赶' },
  { name: '截图', desc: '真截一张（网页 / 文档都行）' },
  { name: '打住', desc: '下一句不接（像人一样收住）' },
];

/**
 * **所有工具**的目录（界面按这个顺序展示）——
 * `scope`：`work` = 只有工作模式（工作号私聊）才有；`any` = 全场景。
 * ⚠️ 通用工具那部分**是派生的**，别再手写回去 ✗
 */
export const CATALOG = [
  ...TOOLS.map((t) => ({
    name: t.cn,
    scope: t.scope === 'work' ? 'work' : 'any',
    desc: t.desc,
  })),
  ...WORK_ONLY.map((w) => ({ name: w.name, scope: 'work', desc: w.desc })).filter(
    (w) => !TOOLS.some((t) => t.cn === w.name),
  ),
];

let data = null;

function load() {
  if (data) return data;
  try {
    const j = JSON.parse(readFileSync(FILE, 'utf8'));
    data = j && typeof j === 'object' ? j : {};
  } catch {
    data = {};
  }
  if (!data.total || typeof data.total !== 'object') data.total = {};
  if (!data.days || typeof data.days !== 'object') data.days = {};
  return data;
}

function save() {
  try {
    writeFileSync(FILE, JSON.stringify(data), 'utf8');
  } catch (e) {
    log.debug(`[工具统计] 写盘失败（不影响功能）：${e.message}`);
  }
}

function dayKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 记一次调用（同步、便宜；失败也不抛 ✓） */
export function hit(name) {
  try {
    const n = String(name ?? '').trim();
    if (!n) return;
    const d = load();
    d.total[n] = Number(d.total[n] || 0) + 1;
    const k = dayKey();
    const day = d.days[k] ?? (d.days[k] = {});
    day[n] = Number(day[n] || 0) + 1;
    // 清 30 天前的
    const now = Date.now();
    for (const key of Object.keys(d.days)) {
      const t = new Date(`${key}T00:00:00`).getTime();
      if (Number.isFinite(t) && now - t > KEEP_DAYS * 86400000) delete d.days[key];
    }
    save();
  } catch (e) {
    log.debug(`[工具统计] 记录失败（不影响功能）：${e.message}`);
  }
}

/**
 * 给界面用：**所有工具** + 累计 / 今日次数。
 * @param {{workEnabled?: boolean}} opts `workEnabled` = 这个号开没开工作模式
 *        （关着的号不显示那 12 个工作模式工具 ✓）
 */
export function snapshot({ workEnabled = false } = {}) {
  const d = load();
  const today = d.days[dayKey()] ?? {};
  const list = CATALOG.filter((x) => x.scope === 'any' || workEnabled).map((x) => ({
    name: x.name,
    scope: x.scope,
    desc: x.desc,
    total: Number(d.total[x.name] || 0),
    today: Number(today[x.name] || 0),
  }));
  const sum = (k) => list.reduce((s, x) => s + Number(x[k] || 0), 0);
  return {
    workEnabled: !!workEnabled,
    list,
    totalAll: sum('total'),
    todayAll: sum('today'),
    day: dayKey(),
  };
}

/** 测试用 */
export function __reset() {
  data = { total: {}, days: {} };
}
