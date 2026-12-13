// 把「正面示范」里当程度副词用的「挺」改掉（禁令段不动）
import fs from 'node:fs';

const REPS = [
  // 人设：正面示范
  ['personas/saki/persona.md', '「那挺惨」', '「那真惨」'],
  ['personas/saki/persona.md', '「那挺麻烦的」', '「那麻烦了啊」'],
  ['personas/saki/persona.md', '「……还真有点。你记得挺清楚」', '「……还真有点。你倒是记得清楚」'],
  ['personas/saki/persona.md', '「她那样挺好的，别逗她」', '「她那样好啊，别逗她」'],
  ['personas/saki/persona.md', '「你已经做得挺好了」', '「你已经够好了」'],
  // bot.js 里的提示词示范
  ['src/bot.js', '「这站台做得挺讲究啊。」', '「这站台做得讲究啊。」'],
  ['src/bot.js', '「倒是挺会安排**捏**」', '「倒是会安排**捏**」'],
  ['src/bot.js', '「……你倒是挺敢想」', '「……你倒是真敢想」'],
  ['src/bot.js', '「上次见她一个人在那儿站了半天，也挺好的」', '「上次见她一个人在那儿站了半天，也好啊」'],
];

const DRY = !process.argv.includes('--apply');
const changed = new Map();

for (const [file, from, to] of REPS) {
  let s = changed.get(file) ?? fs.readFileSync(file, 'utf8');
  const n = s.split(from).length - 1;
  if (n === 0) { console.log(`✗ 没找到（${file}）: ${from}`); continue; }
  console.log(`${n > 0 ? '✓' : '✗'} ${file} × ${n}  ${from}  →  ${to}`);
  s = s.split(from).join(to);
  changed.set(file, s);
}

if (DRY) {
  console.log('\n[dry] 没写盘，加 --apply 才改');
} else {
  for (const [file, s] of changed) {
    fs.writeFileSync(file, s, 'utf8');
    const b = fs.readFileSync(file);
    console.log(`写入 ${file}（BOM: ${b[0] === 0xEF}）`);
  }
}
