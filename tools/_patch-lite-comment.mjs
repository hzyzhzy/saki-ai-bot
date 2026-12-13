/**
 * 三份 lite.md 各加一条「第一次评价一样东西 ⇒ 一句话」的判据（2026-11-30）
 *
 * 用户：「这种评论腔实在是太像 ai 了，一般真人第一次评论一个东西都会很简短…
 *       除非要求展开说或者详细说说这种才应该这么评论」+「这次修改两边库和所有号都改」
 * ⇒ 全量（bot.js 的 kTail 自检）已经改了，这里补 lite 的三份。
 *
 * 锚点：`只发结论，用人话一句带过` 这一行（三份都有，各 1 处）。
 */
import { readFileSync, writeFileSync } from 'node:fs';

const SUS = ['saki', '<主人>', 'anon'];
const ANCHOR = '· ✅ **只发结论，用人话一句带过**';

const ADD = [
  '',
  '  **评价一样东西的时候（一个店 / 一张图 / 一个东西 / 别人做的事）—— 第一次只给一句话：**',
  '  · ✅ 群里随口一嘴那个量级：几个字到十几个字，一个态度，说完就完',
  '    （「还挺行」「可以啊」「这也太顶了」「有点拉」「666」这种量级 —— ⚠️ 是例子，别照抄、别每回都一样）',
  '  · 🚫 别写成文章：**先夸一句、再抛个反问收尾**（「……真不错，不过这会不会是……？」），',
  '    也别用修辞把东西升华一下（「往门口一杵」「档次直接上去了」那种）',
  '  · ✅ 他**明确要你展开**（「详细说说」「展开讲讲」「说说为什么」）⇒ 那时候才多说，照他问的那几点说',
  '  · ✅ 他**在问事实**（在哪 / 多少钱 / 怎么弄）⇒ 正常答，别缩成一句"还行"',
].join('\n');

let changed = 0;
for (const id of SUS) {
  const p = `personas/${id}/prompt/lite.md`;
  let s = readFileSync(p, 'utf8');
  if (s.includes('评价一样东西的时候（一个店')) {
    console.log(`${id}：已经加过了，跳过`);
    continue;
  }
  const i = s.indexOf(ANCHOR);
  if (i < 0) {
    console.log(`${id}：❌ 找不到锚点`);
    continue;
  }
  // 锚点那一行结束（到下一个换行）
  const nl = s.indexOf('\n', i);
  const at = nl < 0 ? s.length : nl;
  s = s.slice(0, at) + '\n' + ADD + s.slice(at);
  writeFileSync(p, s, 'utf8');
  changed += 1;
  console.log(`${id}：✅ 已插入（现在 ${s.length} 字）`);
}
console.log(`共改 ${changed} 份`);
