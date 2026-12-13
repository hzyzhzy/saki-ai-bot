// 收尾：lite.md 的正面示范 + 那条被证伪的「例外」老规则；bot.js 的量级示范
import fs from 'node:fs';

const LITE = 'personas/saki/prompt/lite.md';
const BOT = 'src/bot.js';

const REPS = [
  // ① 那条被证伪的例外（persona.md 早就改了，lite 还是老版）
  [LITE,
    '不准说挺XX这种类型的评论短句，例如「那条袋子铺的挺顺」「这个车站的味挺正式」，除非是「挺好」「挺像」这种日常短语。',
    '不准说挺XX这种类型的评论短句，例如「那条袋子铺的挺顺」「这个车站的味挺正式」。'
    + '⚠️ **「挺好」「挺像」也不算例外** —— 那个例外被证伪过（她拿「挺带感」当"日常短语"绕过去了）；'
    + '「挺」当程度副词用，一个都别用。'],
  // ② 正面示范
  [LITE, '「那挺惨」', '「那真惨」'],
  [LITE, '「那挺麻烦的」', '「那麻烦了啊」'],
  [LITE, '"这标题挺狠的"', '"这标题够狠"'],
  // ③ 量级示范（两处同一句话）
  [LITE, '「还挺行」「可以啊」', '「还行」「可以啊」'],
  [BOT, '「还挺行」「可以啊」', '「还行」「可以啊」'],
];

const DRY = !process.argv.includes('--apply');
const changed = new Map();
for (const [file, from, to] of REPS) {
  let s = changed.get(file) ?? fs.readFileSync(file, 'utf8');
  const n = s.split(from).length - 1;
  if (n === 0) { console.log(`✗ 没找到 ${file}: ${from.slice(0, 40)}`); continue; }
  console.log(`✓ ${file} × ${n}  ${from.slice(0, 34)}…  →  ${to.slice(0, 34)}…`);
  changed.set(file, s.split(from).join(to));
}
if (DRY) { console.log('\n[dry] 没写盘'); }
else for (const [f, s] of changed) { fs.writeFileSync(f, s, 'utf8'); console.log('写入', f); }
