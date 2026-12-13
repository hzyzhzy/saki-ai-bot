/**
 * 把 `_tailDyn` 里的 early 段也挪到 kTail 之后（2026-12-01）
 *
 * 现场：699 群两轮提示词公共前缀 **81%**（13.7 万 / 17 万字），分叉点正好在
 *   `## ⚠️ 别清点对方做过什么` → `## 这次是「对话延续」`
 * 根因：`_tailDyn` 里只有 7 个 key 进 `_dynLate`（排到最后），**其余全进 `early`，
 *   而 `early` 被 push 在 kTail 之前** ⇒ 那些"每轮在变"的段落在提示词 81% 处，
 *   它们一变，后面 3.3 万字全废 ⇒ cached 卡在 86,016（74~75%）、每条 ¥0.06 ✗
 *
 * 修：`early` 也攒到 kTail 之后（跟 `_dynLate` 一起），让所有"每轮会变"的段集中在末尾。
 */
import { readFileSync, writeFileSync } from 'node:fs';

const p = 'src/bot.js';
let s = readFileSync(p, 'utf8');
const nl = s.includes('\r\n') ? '\r\n' : '\n';

if (s.includes('_tailEarly')) {
  console.log('已经改过了，跳过');
  process.exit(0);
}

const edits = [
  // ① 声明
  ['    const _tailDyn = [];', '    const _tailDyn = [];' + nl + '    /** early 段（不在 LATE_KEYS 里的动态段）—— 攒着，最后再 push（2026-12-01） */' + nl + '    const _tailEarly = [];'],
  // ② 不再用块内 const
  ['      const early = [];', '',],
  // ③ 收集到 _tailEarly
  ['        else early.push(p);', '        else _tailEarly.push(p);'],
  // ④ 不再 push 到中间
  ['      if (early.length) parts.push(...early);', '      /* ⚠️ 2026-12-01：这里原来 push 到 **kTail 之前** ⇒ 每轮变的段落在 81% 处，' + nl + '       *   它们一变后面 3.3 万字全废。改成攒到 `_tailEarly`，跟 `_dynLate` 一起放最后 ✓ */'],
  // ⑤ 放最后
  ['    if (kTail) parts.push(kTail);', '    if (kTail) parts.push(kTail);' + nl + '    if (_tailEarly.length) parts.push(..._tailEarly);'],
];

for (const [from, to] of edits) {
  if (!s.includes(from)) {
    console.log('❌ 找不到：' + JSON.stringify(from));
    process.exit(1);
  }
  s = s.replace(from, to);
}

writeFileSync(p, s, 'utf8');
console.log('✅ 五处都改好了');
