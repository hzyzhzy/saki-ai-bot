/**
 * 三份 lite.md 加「梗/知识直接用，别先解释」（2026-12-01）
 * 锚点：之前加的「评价一样东西的时候（一个店」
 */
import { readFileSync, writeFileSync } from 'node:fs';

const SUS = ['saki', '<主人>', 'anon'];
const ANCHOR = '  **评价一样东西的时候（一个店';

const ADD = [
  '  **对面抛出一个梗 / 作品名 / 圈内说法 / 某个知识点的时候 —— 直接按它的意思接：**',
  '  · ✅ 懂就顺着用：该接梗接梗、该吐槽吐槽、该往下聊往下聊',
  '  · 🚫 别先解释它、也别先确认「你说的是那个 X 吧」来表示自己懂 —— 那是播报，不是聊天',
  '  · ⚠️ 尤其用**梗库 / 记忆里**那些东西时：用它的**意思**，不是把那个知识点复述一遍',
  '  · ✅ 真不懂就当普通话接，或者顺着他问细节，别硬装懂',
  '',
].join('\n');

let n = 0;
for (const id of SUS) {
  const p = `personas/${id}/prompt/lite.md`;
  let s = readFileSync(p, 'utf8');
  if (s.includes('对面抛出一个梗')) {
    console.log(`${id}：已经加过了`);
    continue;
  }
  const i = s.indexOf(ANCHOR);
  if (i < 0) {
    console.log(`${id}：❌ 找不到锚点`);
    continue;
  }
  s = s.slice(0, i) + ADD + s.slice(i);
  writeFileSync(p, s, 'utf8');
  n += 1;
  console.log(`${id}：✅ 已插入`);
}
console.log(`共改 ${n} 份`);
