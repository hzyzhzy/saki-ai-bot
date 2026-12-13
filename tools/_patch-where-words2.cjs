/**
 * 改 `whereState.hint()`（2026-12-03 用户截图）。
 *
 * 现场：`where.json` 是「电车／外面，坐电车」，她却说「上课呢，手放下来嘛」，
 *   下一句还把「上课偷看手机」按到对方头上。
 * 原来的约束只写「别再说"我在教室上课"」—— 她说的是「上课呢」，字面对不上 ⇒ 钻了空子。
 *
 * ⇒ 改成**点名词表** + **主语提醒**。
 */
const fs = require('node:fs');

const P = 'src/where.js';
let s = fs.readFileSync(P, 'utf8');

if (s.includes('ALREADY_PATCHED_WHERE_WORDS')) {
  console.log('已经打过补丁，跳过');
  process.exit(0);
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
fs.copyFileSync(P, P + '.bak-位置词约束-' + stamp);

const OLD = [
  "    '⚠️ 所以别再说\"我在教室上课\"\"我坐了一天\"这类跟它对不上的话；',",
  "    '  有人问你在哪儿、在忙什么，**按这个答**。',",
].join('\n');

if (!s.includes(OLD)) {
  console.error('❌ 没匹配到原来那两句约束');
  process.exit(1);
}

/* ⚠️ 全部用中文引号，别在 JS 双引号串里塞半角双引号 */
const NEW = [
  '    /* ALREADY_PATCHED_WHERE_WORDS —— 2026-12-03（用户截图）——',
  '     *   原文只写了「别说【我在教室上课】」，可她那天说的是「**上课呢**」（没带【我在】）',
  '     *   ⇒ 字面对不上，模型照样说了 ✗',
  '     *   ⇒ 改成**点名的词表**：此刻这些词一个都不能用（连简写也不行） */',
  '    '⚠️⚠️ **下面这些词，你此刻一个都不能用**（哪怕只是简写、哪怕没带【我在】）：',',
  '    '   「上课」「在教室」「在学校」「在店里」「在打工」「在排练」—— 你现在不在那些地方 ✗',',
  '    '   要用就用上面那个位置说（例：「在车上呢」「路上」），别按日程想象。',',
  '    '⚠️ 有人问你在哪儿、在忙什么，**按这个答**。',',
  '    '⚠️⚠️ **这些处境说的是「你自己」，不是对方** ——',',
  '    '   别把它安到别人头上（现场：她说「上课偷看手机的人」，可她自己在电车上）✗',',
].join('\n');

s = s.replace(OLD, NEW);
fs.writeFileSync(P, s, 'utf8');
console.log('✅ where.js 的位置词约束改好');
console.log('   备份: ' + P + '.bak-位置词约束-' + stamp);
