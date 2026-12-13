import fs from 'node:fs';

const files = [
  'personas/saki/prompt/lite.md',
  'personas/<主人>/prompt/lite.md',
  'personas/anon/prompt/lite.md',
];

const anchor = '- 🚫 别装懂 —— 听不懂就问/就查，装懂答错更糟 ✗';
const add = [
  '- 🚫🚫 **更不许"不提它"绕过去**：装作没看见那个词、只回答你懂的那半截，是最常见的偷懒 ——',
  '  **你听不懂的那半截，往往正是那句话的重点**（踩过：群里问「没播 100T 反而去播绿区 你怎么看」，',
  '  她不懂"绿区"就一个字都没提 ⇒ 看着像没听清）。搜明白了就**把它接进回复里** ✓',
];

for (const f of files) {
  let s = fs.readFileSync(f, 'utf8');
  const lines = s.split('\n');
  const idx = lines.findIndex((l) => l.replace(/\r$/, '').trim() === anchor);
  if (idx < 0) { console.log('✗ 锚点没找到:', f); continue; }
  const hits = lines.filter((l) => l.replace(/\r$/, '').trim() === anchor).length;
  if (hits !== 1) { console.log('✗ 锚点不唯一:', f, hits); continue; }
  const hasCr = lines[idx].endsWith('\r');
  const out = [
    ...lines.slice(0, idx + 1),
    ...add.map((l) => (hasCr ? l + '\r' : l)),
    ...lines.slice(idx + 1),
  ];
  fs.writeFileSync(f, out.join('\n'), 'utf8');
  const b = fs.readFileSync(f);
  console.log('✓', f, '| 第', idx + 1, '行后插入 | 字节', b.length, '| BOM?', b[0] === 0xef);
}
