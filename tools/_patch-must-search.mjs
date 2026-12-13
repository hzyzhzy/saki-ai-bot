import fs from 'node:fs';

const p = 'src/bot.js';
let s = fs.readFileSync(p, 'utf8');
const lines = s.split('\n');

const anchor = "把**那个说法本身**当搜索词搜一次，看懂了再用自己的话把那句接住 ✓";
const idx = lines.findIndex((l) => l.includes(anchor));
if (idx < 0) { console.log('锚点没找到'); process.exit(1); }
const hits = lines.filter((l) => l.includes(anchor)).length;
console.log('锚点在第', idx + 1, '行，全文件出现', hits, '次');
if (hits !== 1) { console.log('不唯一，退出'); process.exit(1); }

const ins = [
  '        /* ⚠️⚠️ 2026-12-03 补（现场：群里问「玩机器今天没播 100T 反而去播绿区 你怎么看」，',
  '         *   她思考里写「"绿区"我不确定，如果我要提，得小心。**可以不说它**」⇒ 回复里',
  '         *   果然一个字都没提"绿区"，只顺着"100T"和"播啥"接了 ⇒ 等于没听懂那句话 ✗）',
  '         *   ⇒ 第三条逃避路径也得堵：**不许用"不提它"绕过去** ✓ */',
  "        '    🚫🚫 **更不许用「别提它」绕过去** —— 装作没看见那个词、只回答句子里你懂的那半截，',",
  "        '    是这里最常见的偷懒：**你听不懂的那半截，往往正是那句话的重点**。',",
  "        '    把它们搜明白，然后**把它接进回复里**（哪怕只是顺着说一句）✓',",
];
const hasCr = lines[idx].endsWith('\r');
const out = [
  ...lines.slice(0, idx + 1),
  ...ins.map((l) => (hasCr ? l + '\r' : l)),
  ...lines.slice(idx + 1),
];
fs.writeFileSync(p, out.join('\n'), 'utf8');
const b = fs.readFileSync(p);
console.log('BOM?', b[0] === 0xef, '| 字节', b.length);
