/**
 * 只跑两个群，验「合并调用」这条新路（2026-11-30）。
 *
 * 目的：确认
 *   ① 一次模型调用能写完全部群的量（`extraBody` 生效，不被截断）
 *   ② 回复里有 `## 群 <群号>` 分节，`splitByGroup` 能拆开
 *   ③ 落盘还是**分群**（每个群写自己那个 `knowledge/groups/<gid>.md`）
 *   ④ 同一个人不会在两个群里各写一大段
 *
 * 用法：node tools/_test-batch-observe.mjs
 * 花费：两个群一次调用，约 ¥0.03~0.05
 */
import { summarize } from '../src/observe.js';

const GIDS = ['200000006', '200000009'];
const t0 = Date.now();
const r = await summarize({ gid: GIDS, force: true });
console.log('结果:', JSON.stringify(r, null, 2));
console.log(`耗时 ${Math.round((Date.now() - t0) / 1000)} 秒`);
