/**
 * 补一条「日期对不上时以日期为准」（2026-12-01 第三次）。
 *
 * 她的思考链里已经算出「今天是 12-01，那个 11月29号 对不上」，但结论是
 * 「别搞太复杂」，**照旧答了** ⇒ 所以光给日期不够，还得明令"对不上就按日期说"。
 */
const fs = require('node:fs');

const P = 'src/knowledge.js';
let s = fs.readFileSync(P, 'utf8');

if (s.includes('ALREADY_PATCHED_DATE_WINS')) {
  console.log('已经打过补丁，跳过');
  process.exit(0);
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
fs.copyFileSync(P, P + '.bak-日期为准-' + stamp);

const OLD =
  "            '      已经过去的事就别催、别提、也别再问「考完了吗」这种 ✗\\n\\n' +";
if (!s.includes(OLD)) {
  console.error('❌ 没匹配到锚点');
  process.exit(1);
}
const NEW = [
  "            '      已经过去的事就别催、别提、也别再问「考完了吗」这种 ✗\\n' +",
  "            /* ALREADY_PATCHED_DATE_WINS",
  "             *   现场：她在思考里算出「今天 12-01，那个 11月29号 对不上」，",
  "             *   然后写「别搞太复杂」，把旧结论又重复了一遍 ✗",
  "             *   ⇒ 光给日期不够，必须明令：对不上就按日期说。 */",
  "            '⚠️⚠️ **旧记录跟你算出来的对不上时，一律以日期为准** ——\\n' +",
  "            '   例：旧记录说「明天要考」，可按日期算早过了 ⇒ 🚫 **别把旧话再答一遍**；\\n' +",
  "            '   该说的是「那早过去了吧」「你不是已经考完了吗」，或者直接问他现在什么情况。\\n' +",
  "            '   🚫 **不许用「别搞太复杂」把矛盾糊过去** —— 你算出来不对，就按算出来的说 ✗\\n\\n' +",
].join('\n');
s = s.replace(OLD, NEW);
fs.writeFileSync(P, s, 'utf8');
console.log('✅ 加了「日期为准」那条');
console.log('   备份: ' + P + '.bak-日期为准-' + stamp);
