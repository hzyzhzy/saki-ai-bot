/**
 * 修「派活带的图」的来源（2026-12-02 用户：「不会下到无关的图吧」）。
 *
 * ## 我上一版写错了
 *   写的是 `attachFileIds: event.imageFiles` —— 但 `event` 这里是**协议端原始 payload**
 *   （能往上挂 `_photoWant` / `_onlyActTools` 的那个），**没有 `imageFiles` 字段**
 *   ⇒ 那个属性恒为 `undefined` ⇒ 图根本不会下（静默），
 *      而"没下到无关图"只是因为它啥都没下 ✗
 *
 * ## 改成现扫「这条消息自己的图」
 *   `msg.toSegments(event.message)` → 只留 `type === 'image'`
 *   → **排除表情包**（`msg.isStickerSeg`，和 `imageFiles` 那边同一个口径）
 *   → 取 `data.file`
 *   ⇒ **只可能是当前这条消息里的图**，别人的图 / 历史图 / 表情包一张都进不来 ✓
 */
const fs = require('node:fs');

const P = 'src/bot.js';
let s = fs.readFileSync(P, 'utf8');

const OLD = "            attachFileIds: Array.isArray(event?.imageFiles) ? event.imageFiles : [],";
if (!s.includes(OLD)) {
  console.error('❌ 没匹配到 attachFileIds 那行');
  process.exit(1);
}

const NEW = [
  "            /* ALREADY_PATCHED_ATTACH_IDS_2 — 2026-12-02（用户：「不会下到无关的图吧」）：",
  "             *   原来写的是 `event.imageFiles` —— 可 `event` 是**协议端原始 payload**，",
  "             *   根本没有这个字段（那是 `recent.remember` 才有的）⇒ 永远 undefined，",
  "             *   等于一张都没下 ✗",
  "             *   ⇒ 现扫**当前这条消息自己的** image 段，并排除表情包：",
  "             *     别人的图 / 历史图 / 表情包，一张都不会进来 ✓ */",
  "            attachFileIds: (() => {",
  "              try {",
  "                return (msg.toSegments(event?.message) ?? [])",
  "                  .filter((sg) => sg?.type === 'image')",
  "                  .filter((sg) => !msg.isStickerSeg(sg))",
  "                  .map((sg) => String(sg?.data?.file ?? ''))",
  "                  .filter(Boolean)",
  "                  .slice(0, 8);",
  "              } catch {",
  "                return [];",
  "              }",
  "            })(),",
].join('\n');

s = s.replace(OLD, NEW);
fs.writeFileSync(P, s, 'utf8');
console.log('✅ attachFileIds 改成现扫当前消息');
