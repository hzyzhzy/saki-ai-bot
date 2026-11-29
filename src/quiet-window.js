/**
 * **「安静窗口」** —— 后台那些"要打模型"的记忆维护活，统一只在这几个时段里跑。
 *
 * ## 为什么要有这个（2026-11-27 定，2026-11-28 扩到 owner 那几条链）
 *
 * 本地只有一个 KV 槽。这些活每跑一次就打一次模型，而且材料动辄几千字 ⇒
 * **随手跑一次就把聊天缓存顶掉**，用户看到的就是"怎么又慢了"。
 *
 * 所以口径统一成：**攒着，到窗口里一次性处理完**。
 *
 * | 谁 | 跑什么 | 窗口 |
 * | --- | --- | --- |
 * | `observe.summarize()` | 群友画像 / 群里大事 | ✅ 早就在用 |
 * | `observe.compress()` | 压缩群记忆 | ✅ 早就在用 |
 * | `owner-update.maybeUpdate()` | 核对 `owner.md` | ✅ 2026-11-28 加 |
 * | `owner-recent.maybeSummarize()` | 「他们之间的大事」 | ✅ 2026-11-28 加（**大事 6 小时攒一次，故意的**）|
 * | `owner-recent.refreshImpression()` | 她对他的印象 | ✅ 2026-11-28 加 |
 *
 * ⚠️⚠️ **别把「跨群/私聊互通」指望在这个窗口里** —— 大事 6 小时同步一次是按设计来的
 *   （用户：「这个大事还是6小时攒，毕竟大事才能攒」）；
 *   即时性由另一条路负责：`recent.crossSceneText()`（固定字数、每轮实时拼、**带来源标注**）✓
 *
 * ⚠️ **`force` 一律不受限**：界面上手动点"现在就跑"、或者命令行排障，必须能立刻跑 ✓
 * ⚠️ 窗口写在**按号配置** `accounts/<QQ>.yml` 的 `observe.window`
 *   （`04:00-04:20,10:00-10:20,16:00-16:20,22:00-22:20`）；留空 = 不限（老行为）✓
 */

import { config } from './config.js';

/** 当前的窗口配置串（按号的 `observe.window`），可能为空 = 不限 */
export function windowSpec() {
  try {
    return String(config.observe?.window ?? '').trim();
  } catch {
    return '';
  }
}

/**
 * 现在在不在窗口内。
 * @param {string} [spec] 省 ⇒ 用当前配置
 * @param {Date} [now]
 * @returns {boolean} 配置为空 / 写坏了 ⇒ **true**（宁可跑，也别把记忆饿死）
 */
export function inQuietWindow(spec, now = new Date()) {
  const raw = String(spec ?? windowSpec()).trim();
  if (!raw) return true;
  const cur = now.getHours() * 60 + now.getMinutes();
  const segs = raw.split(/[,，\s]+/).filter(Boolean);
  return segs.some((s) => {
    const m = String(s).match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
    if (!m) return true; // 写坏了 ⇒ 不限制
    const toMin = (h, mi) => Number(h) * 60 + Number(mi);
    const from = toMin(m[1], m[2]);
    const to = toMin(m[3], m[4]);
    if (from === to) return true;
    if (from < to) return cur >= from && cur < to;
    return cur >= from || cur < to; // 跨夜
  });
}

/**
 * 调用方在入口处问一句「现在能跑吗」。
 * @param {{force?:boolean}} [opts]
 * @returns {string} 空串 = 可以跑；否则是**跳过原因**（直接拿去当 `reason`）
 */
export function quietBlockReason(opts = {}) {
  if (opts.force) return '';
  const spec = windowSpec();
  if (!spec) return '';
  if (inQuietWindow(spec, new Date())) return '';
  return `不在观察时段（${spec}）内，先攒着`;
}
