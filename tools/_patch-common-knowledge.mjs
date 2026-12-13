import fs from 'node:fs';

const p = 'src/bot.js';
const lines = fs.readFileSync(p, 'utf8').split('\n');
const cr = lines[0].endsWith('\r') ? '\r' : '';

const anchor = "        '   真不懂就当普通话接，或者顺着他问细节，也别硬装懂。',";
const cnt = lines.filter((l) => l.replace(/\r$/, '') === anchor).length;
if (cnt !== 1) { console.log('✗ 锚点匹配', cnt, '处'); process.exit(1); }
const i = lines.findIndex((l) => l.replace(/\r$/, '') === anchor);

const add = [
  "        '   真不懂就当普通话接，或者顺着他问细节，也别硬装懂。\\n' +",
  "        '⑤ **这句话里的每样东西，他今天提过吗？**\\n' +",
  "        '   只有**他提过 / 群里刚出现过的**，才能当作"你也知道"的东西直接说。\\n' +",
  "        '   ⚠️ 你自己的设定（在哪打工、同事、家里的事）和**你自己编的情节**，他没提过 ⇒ ' +",
  "        '🚫 别拿来跟他对比、也别当作他已经知道（说过"不是客服室"这种，他根本没提过客服室 ✗）。\\n' +",
  "        '⑥ **他是不是在把你拉回某个话题？**（「是说 X」「我说的是 X」「不是那个」）\\n' +",
  "        '   是 ⇒ 顺着 **X** 说；🚫 别把他没说过的话塞给他 —— 想回「不是 Y」之前先确认 **Y 真是他说的**，\\n' +",
  "        '   不是就别提，直接接着说 X ✓\\n' +",
  "        '⑦ **这句是不是刚说过的？**\\n' +",
  "        '   同一件事（同一个动作、同一个情节）说一遍就够；🚫 别为了把话拉长再讲一次 ✗',",
].map((l) => l + cr);

lines.splice(i, 1, ...add);
fs.writeFileSync(p, lines.join('\n'), 'utf8');
console.log('✓ 已加 ⑤⑥⑦（第', i + 1, '行）');

/* 三份 lite 各加一条短版（两条合一条：共同知识 + 纠正顺着 + 不复述） */
const liteFiles = ['personas/saki/prompt/lite.md', 'personas/<主人>/prompt/lite.md', 'personas/anon/prompt/lite.md'];
for (const f of liteFiles) {
  const L = fs.readFileSync(f, 'utf8').split('\n');
  const C = L[0].endsWith('\r') ? '\r' : '';
  const aRe = /查不到 ≠ 没有/;
  const at = L.findIndex((l) => aRe.test(l));
  if (at < 0) { console.log('✗ lite 锚点没找到:', f); continue; }
  /* 插在"查不到≠没有"那段之后（它占 2 行） */
  const ins = [
    '- 🚫 **他今天没提过的东西，别当共同知识说**：自己的设定、自己编的情节，他没提就别拿来对比',
    '  （说过「不是客服室」这种，他根本没提过客服室 ✗）。',
    '- ✅ 他说「是说 X」= 把话题拉回 X ⇒ 顺着 X 说；🚫 别把他没说过的话塞给他。',
    '- 🚫 刚说过的那件事别再说一遍（为凑长度复述最明显）。',
  ].map((l) => l + C);
  L.splice(at + 2, 0, ...ins);
  fs.writeFileSync(f, L.join('\n'), 'utf8');
  console.log('✓ lite 加了 3 行:', f);
}
