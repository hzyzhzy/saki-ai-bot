/* 一次性：把 `_tailDyn` 里裸 push 的变长段挪进 `_tailLoose`，
 * 让 21 个固定槽**永远排最前**（不再被前面的段顶走）。
 * ⚠️ 这个文件是 CRLF（Windows），所有锚都要兼容 `\r?\n`。
 * 跑法：node tools/__fix-tail-loose.cjs
 */
const fs = require('node:fs');
const P = 'src/bot.js';
let s = fs.readFileSync(P, 'utf8');
const NL = s.includes('\r\n') ? '\r\n' : '\n';

/* ① 保护装配那行 */
const 保护原文 = "_tailDyn.push(_tailSlots.get(_k) || '\\u200b');";
if (!s.includes(保护原文)) {
  console.log('❌ 找不到装配那行');
  process.exit(1);
}
s = s.replace(保护原文, '__TAILSLOT_ASSEMBLE__');

let n = 0;
s = s.replace(/_tailDyn\.push\(/g, () => {
  n++;
  return '_tailLoose.push(';
});
s = s.replace('__TAILSLOT_ASSEMBLE__', 保护原文);
console.log(`替换 ${n} 处 _tailDyn.push → _tailLoose.push`);

/* ② 声明 */
const 声明锚 = '    const _tailSlots = new Map();';
if (!s.includes('const _tailLoose = [];')) {
  const 块 = [
    '    /* ⚠️⚠️ 2026-12-03：**裸 push 的那些段单独放**（`_tailLoose`）——',
    '     *   它们都是"有条件才 push"的变长段（连发几条 / 提到人名 / 玩梗 / 被 @…），',
    '     *   夹在 21 个固定槽**前面**的话，一有变化就把槽全部顶走 ⇒ 前缀只吃到 87% ✗',
    '     *   ⇒ 顺序改成：**21 个槽（位置绝对固定）→ 这些裸段 → ctx** ✓ */',
    '    const _tailLoose = [];',
    声明锚,
  ].join(NL);
  if (!s.includes(声明锚)) {
    console.log('❌ 找不到 _tailSlots 声明');
    process.exit(1);
  }
  s = s.replace(声明锚, 块);
  console.log('已加 _tailLoose 声明');
}

/* ③ 装配：固定槽之后接裸段（用正则兼容 CRLF） */
const 装配re =
  /(for \(const _k of TAIL_SLOT_ORDER\) \{\r?\n\s+_tailDyn\.push\(_tailSlots\.get\(_k\) \|\| '\\u200b'\);\r?\n(\s+)\})/;
const m = 装配re.exec(s);
if (!m) {
  console.log('❌ 找不到装配循环（文件未写回）');
  process.exit(1);
}
if (!s.includes('_tailDyn.push(..._tailLoose)')) {
  const 缩 = m[2];
  s = s.slice(0, m.index + m[0].length) +
       NL +
       缩 + '/* 固定槽之后才放"有条件才出现"的裸段 —— 它们再怎么变也顶不到槽 ✓ */' +
       NL +
       缩 + 'if (_tailLoose.length) _tailDyn.push(..._tailLoose);' +
       s.slice(m.index + m[0].length);
  console.log('已把 _tailLoose 接到 21 个槽之后');
}

fs.writeFileSync(P, s, 'utf8');
console.log('写回完成');
