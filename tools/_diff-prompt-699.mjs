/**
 * 找两轮提示词的**分叉点**（2026-12-01）
 * 用户问：699 群今天缓存只 75%、每条 6 分钱，为什么
 */
import { readFileSync } from 'node:fs';

const A = readFileSync('logs/_prompt-group200000006.prev.txt', 'utf8');
const B = readFileSync('logs/_prompt-group200000006.last.txt', 'utf8');

const n = Math.min(A.length, B.length);
let i = 0;
while (i < n && A[i] === B[i]) i += 1;

console.log(`前一轮 ${A.length} 字 ｜ 这一轮 ${B.length} 字`);
console.log(`公共前缀 ${i} 字 = ${(i / n * 100).toFixed(2)}%`);
console.log('');
console.log('=== 分叉点前 120 字 ===');
console.log(JSON.stringify(A.slice(Math.max(0, i - 120), i)));
console.log('=== 分叉点后各 80 字 ===');
console.log('A: ' + JSON.stringify(A.slice(i, i + 80)));
console.log('B: ' + JSON.stringify(B.slice(i, i + 80)));
console.log('');

// 按 `# ` 标题切段，逐段比 md5，找出「每轮都在变」的段
import { createHash } from 'node:crypto';
const segs = (t) => {
  const out = [];
  const re = /^#{1,6} /gm;
  const idx = [];
  let m;
  while ((m = re.exec(t))) idx.push(m.index);
  if (!idx.length || idx[0] > 0) idx.unshift(0);
  for (let k = 0; k < idx.length; k += 1) {
    out.push(t.slice(idx[k], k + 1 < idx.length ? idx[k + 1] : t.length));
  }
  return out;
};
const sa = segs(A);
const sb = segs(B);
console.log(`段数：${sa.length} / ${sb.length}`);
const h = (s) => createHash('md5').update(s).digest('hex').slice(0, 8);
const same = [];
const diff = [];
for (let k = 0; k < Math.min(sa.length, sb.length); k += 1) {
  const title = (sa[k].split('\n')[0] || '').slice(0, 40);
  if (h(sa[k]) === h(sb[k])) same.push(title);
  else diff.push({ title, len: sa[k].length });
}
console.log(`\n=== 每轮都在变的段（${diff.length} 段）===`);
diff.forEach((d) => console.log(`  · ${d.title}（${d.len} 字）`));
const diffChars = diff.reduce((s2, d) => s2 + d.len, 0);
console.log(`\n变动的段合计 ${diffChars} 字 = ${(diffChars / n * 100).toFixed(1)}%`);
