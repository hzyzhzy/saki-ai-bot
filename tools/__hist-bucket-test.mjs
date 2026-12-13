/* 验证「history 按桶削」之后，连续两次取到的历史前缀是否对齐。
 * 跑法：node tools/__hist-bucket-test.mjs
 */
import fs from 'node:fs';

const F = 'state/__test-hist.json';
fs.writeFileSync(F, '{}', 'utf8');
process.env.QQBOT_HISTORY_FILE = F;

const h = await import('../src/history.js');
const { config } = await import('../src/config.js');
config.trigger = config.trigger || {};
/* 用真实配置（80 轮 / 10000 字）—— 上一版这里把 rounds 压成 8，remember 每轮就丢，测出来的全是"丢头部"的坏结果 ✗ */


const 填 = (s, n) => s.padEnd(n, '啊');

for (let i = 0; i < 30; i++) h.remember('k', 填(`第${i}轮用户说的话`, 60), 填(`第${i}轮她的回复`, 60));

const a = h.getHistory('k', {});
const 字 = (arr) => arr.reduce((s, x) => s + String(x.content).length, 0);
console.log(`第一次：${a.length} 条 / ${字(a)} 字 | 第一条「${a[0]?.content.slice(0, 12)}」`);

h.remember('k', 填('新的一轮说的话', 60), 填('新的回复', 60));
const b = h.getHistory('k', {});
console.log(`加一轮：${b.length} 条 / ${字(b)} 字 | 第一条「${b[0]?.content.slice(0, 12)}」`);

let same = 0;
for (let i = 0; i < Math.min(a.length, b.length); i++) {
  if (a[i].content === b[i].content) same++;
  else break;
}
const 比 = Math.min(a.length, b.length);
console.log(`\n前缀相同 ${same} / ${比} 条`);
console.log(same >= 比 - 2 ? '✅ 前缀稳定（只末尾在长）⇒ 服务端能命中' : '❌ 前缀还在动');

/* 再连推 3 轮，看每次是不是只从末尾变 */
let 上 = b;
let 稳 = 0;
for (let r = 0; r < 3; r++) {
  h.remember('k', 填(`再推${r}`, 60), 填(`回复${r}`, 60));
  const 新 = h.getHistory('k', {});
  let s2 = 0;
  for (let i = 0; i < Math.min(上.length, 新.length); i++) {
    if (上[i].content === 新[i].content) s2++;
    else break;
  }
  console.log(`  第 ${r + 1} 次追加：${新.length} 条，前缀相同 ${s2}/${Math.min(上.length, 新.length)}`);
  if (s2 >= Math.min(上.length, 新.length) - 2) 稳++;
  上 = 新;
}
console.log(`\n连推 3 轮里 ${稳}/3 次前缀稳定`);
try {
  fs.unlinkSync(F);
} catch {}
process.exit(0);