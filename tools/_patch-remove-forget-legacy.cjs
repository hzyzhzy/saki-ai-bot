/**
 * 把「忘掉」的旧关键词通道删干净（2026-11-30 用户报的真 bug）。
 *
 * ## 现场（用户截图）
 *   <主人>：「忘掉虹桥站那个吧，我瞎说的」
 *   她：「没找到主题「虹桥站那个吧，我瞎说的」。想看学到了什么，可以问「你学到了什么」。」
 *
 * ## 真因（两条旧通道，都在替她决定）
 *   ① `bot.js` 的教学指令那段：`/^(?:忘记|删掉|删除|忘掉)\s*[:：]?\s*(.+)$/`
 *      —— **冒号是可选的** ⇒ 「忘掉虹桥站那个吧」整句被当成「忘记：主题」，
 *      主题 =「虹桥站那个吧，我瞎说的」⇒ `forget()` 找不到 ⇒ 回那句"没找到主题" ✗
 *   ② `tryForgetMemory()`（群消息主流程里，`await this.tryForgetMemory(...)`）
 *      —— 从正文里捞「忘 / 那个」，还先吞掉消息再回执 ✗
 *
 * ## 为什么删掉是对的
 *   记忆**唯一的入口**是模型自己调 `记笔记` 工具（增 / 改 / 删都靠它，
 *   删除是「内容只写『删掉』」）。那本文件 `10021` 行的注释早就写明了这条，
 *   只是这两条旧路没删完 ⇒ 每次都会被它们**抢在前面**，她压根走不到工具 ✗
 *
 * ## 改法
 *   ① 正则**必须带冒号**（`忘记：xxx` 这种明确指令保留 —— 那是用户认可的例外）
 *   ② 删掉 `tryForgetMemory` 那个调用点（整个 if 块），并从 import 里留着方法不动
 *      （方法体还在，只是没人调；⚠️ 下次清理时可以连方法一起删）
 */
const fs = require('node:fs');

const P = 'src/bot.js';
let s = fs.readFileSync(P, 'utf8');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
fs.copyFileSync(P, P + '.bak-删忘记旧通道-' + stamp);
let n = 0;

/* ── ① 教学指令的正则：冒号从可选改成必须 ── */
const OLD1 = 'const mForget = /^(?:忘记|删掉|删除|忘掉)\\s*[:：]?\\s*(.+)$/.exec(text);';
if (!s.includes(OLD1)) {
  console.error('❌ ① 没匹配到 mForget 正则');
  process.exit(1);
}
const NEW1 = [
  '/* ⚠️⚠️ 2026-11-30 改成**必须带冒号**（用户报的真 bug）——',
  ' *   原来是 `[:：]?`（冒号可选）⇒ 「忘掉虹桥站那个吧，我瞎说的」整句被当成',
  ' *   「忘记：主题」，主题变成「虹桥站那个吧，我瞎说的」⇒ 找不到 ⇒ 回「没找到主题」✗',
  ' *   ⇒ 现在只有「忘记：xxx」「忘掉：xxx」这种**明确指令**才走这条路；',
  ' *     自然语言说「忘掉那个吧」**一律交给「记笔记」工具**（她自己判断、自己调）✓ */',
  'const mForget = /^(?:忘记|删掉|删除|忘掉)\\s*[:：]\\s*(.+)$/.exec(text);',
].join('\n');
s = s.replace(OLD1, NEW1);
n++;

/* ── ② 删掉 tryForgetMemory 的调用点 ── */
const START2 = [
  '    // ⚠️⚠️ 2026-10-05 加（用户要求）：「@机器人 + **自然语言**说『忘记刚才那个』',
];
const i2 = s.indexOf(START2[0]);
if (i2 < 0) {
  console.error('❌ ② 没匹配到 tryForgetMemory 调用点的注释开头');
  process.exit(1);
}
const retIdx = s.indexOf('      return;', i2);
const after = retIdx < 0 ? -1 : s.indexOf(String.fromCharCode(10) + '    }', retIdx);
if (after < 0) {
  console.error('❌ ② 没找到调用块的收尾');
  process.exit(1);
}
const tail2 = after < 0 ? -1 : after + (String.fromCharCode(10) + '    }').length;
const removed = s.slice(i2, tail2);
if (!removed.includes('tryForgetMemory')) {
  console.error('❌ ② 截出来的那段里没有 tryForgetMemory，位置不对，放弃');
  process.exit(1);
}
s = s.slice(0, i2) +
  [
    '    /* ⚠️⚠️⚠️ 2026-11-30 **`tryForgetMemory` 这条旧通道删掉了**（用户：「忘掉没有成功',
    '     *   调用到记笔记工具去忘记，而且还有旧通道没删干净」）——',
    '     *   它从正文里捞「忘 / 那个」，命中就**吞掉整条消息**并回一句回执 ⇒',
    '     *   她压根走不到「记笔记」工具 ✗',
    '     *   ⇒ 记忆只有一个入口：模型自己调 `记笔记`（删除 = 内容只写「删掉」）✓',
    '     *   ⚠️ 方法体 `tryForgetMemory()` 还在（没人调了），下次清理时连它一起删。 */',
    '',
  ].join('\n') +
  s.slice(tail2);
n++;

fs.writeFileSync(P, s, 'utf8');
console.log('✅ 改了 ' + n + ' 处');
console.log('   备份: ' + P + '.bak-删忘记旧通道-' + stamp);
