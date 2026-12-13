/* 补一次：把合并好的 Luminiflux 画像写进 200000007.md（那条没有 QQ 标记，上一轮写回漏了）
 * 跑法：node tools/__fix-lumi.mjs
 */
import fs from 'node:fs';

const 源 = 'knowledge/groups/200000009.md';
const 目标 = 'knowledge/groups/200000007.md';

const 源文 = fs.readFileSync(源, 'utf8');
const m = 源文.match(/^\s*[-*]\s*(?:Dr\.)?Luminiflux[：:]\s*([^\n]*)/m);
if (!m) {
  console.log('❌ 源文件里没找到 Luminiflux');
  process.exit(1);
}
const 合 = m[1].replace(/<!--.*?-->/g, '').trim();
console.log('合并后的文本：', 合.slice(0, 120), '…');

const 旧 = fs.readFileSync(目标, 'utf8');
const re = /^(\s*[-*]\s*)((?:Dr\.)?Luminiflux)([：:]\s*)[^\n]*$/m;
if (!re.test(旧)) {
  console.log('❌ 目标文件里没匹配到 Luminiflux 行');
  process.exit(1);
}
const 新 = 旧.replace(re, (m0, a, 名, b) => `${a}${名}${b}${合}`);
if (新 === 旧) {
  console.log('⚠️ 没变化');
  process.exit(0);
}
fs.writeFileSync(目标, 新, 'utf8');
console.log('✅ 已写进', 目标);
