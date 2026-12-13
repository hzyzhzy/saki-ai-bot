/* 诊断：提示词的**哪一段每轮在变**（缓存命中率只有 70% 的真因）
 * 跑法：node tools/__seg-diag.mjs
 * 依据：logs/_seg-fp.ndjson（bot.js L20590 每轮写入的每段指纹）
 */
import fs from 'node:fs';

const 行 = fs
  .readFileSync('logs/_seg-fp.ndjson', 'utf8')
  .trim()
  .split('\n')
  .map((l) => {
    try {
      return JSON.parse(l);
    } catch {
      return null;
    }
  })
  .filter(Boolean);

console.log(`总记录 ${行.length} 行，时间 ${行[0].at} ~ ${行[行.length - 1].at}\n`);

/* 按"段数 n"分组，取样本最多、且最近的组 —— 段数一致才能按索引对齐 */
const 组 = new Map();
for (const r of 行) {
  const k = `${r.key}|${r.n}`;
  组.set(k, (组.get(k) ?? 0) + 1);
}
const 排名 = [...组.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
console.log('样本最多的几组（群|段数 → 次数）：');
for (const [k, c] of 排名) console.log(`  ${k} → ${c} 次`);
console.log('');

const 目标 = 排名[0][0];
const 样本 = 行.filter((r) => `${r.key}|${r.n}` === 目标).slice(-14);
console.log(`── 分析 ${目标}（最近 ${样本.length} 轮）──\n`);

const n = 样本[0].n;
const 统计 = [];
for (let i = 0; i < n; i++) 统计[i] = { 次数: 0, 指纹: new Set(), 长度: new Set(), 开头: '', 字符数: 0 };
for (const r of 样本) {
  let 累计 = 0;
  for (let i = 0; i < n; i++) {
    const s = String(r.fp[i] ?? '');
    const [h, len, head] = s.split('|');
    const L = Number(len) || 0;
    统计[i].字符数 = 累计; // 这一段**之前**累计了多少字符
    累计 += L;
    统计[i].次数++;
    统计[i].指纹.add(h);
    统计[i].长度.add(L);
    if (!统计[i].开头) 统计[i].开头 = head;
  }
}

console.log('段  位置(第几字)  长度      变了几次/几轮   开头');
console.log('─'.repeat(96));
const 变的 = [];
for (let i = 0; i < n; i++) {
  const s = 统计[i];
  const 变 = s.指纹.size - 1; // 除第一次都算"变了"
  const 标记 = 变 >= s.次数 - 1 ? '🔴每轮都变' : 变 === 0 ? '🟢稳定' : `🟡变${变}`;
  console.log(
    String(i).padStart(2) +
      '  ' +
      String(s.字符数).padStart(9) +
      '   ' +
      String([...s.长度].join('/')).padEnd(9) +
      '  ' +
      String(变 + '/' + Math.max(0, s.次数 - 1)).padStart(6) +
      ' ' +
      标记.padEnd(10) +
      ' ' +
      s.开头,
  );
  if (变 > 0) 变的.push({ i, 字符位置: s.字符数, 开头: s.开头, 变, 次: s.次数, 长: [...s.长度].join('/') });
}

console.log('\n── 结论 ──');
if (!变的.length) console.log('所有段都稳定 —— 那缓存掉的原因不在"段内容"，看长度/顺序');
else {
  const 首 = 变的[0];
  console.log(`最早会变的是第 ${首.i} 段，位置第 ${首.字符位置} 字（约 ${首.字符位置} 字之后全部作废）`);
  console.log(`开头：${首.开头}`);
  console.log(`变化的段共 ${变的.length} 个：${变的.map((x) => '#' + x.i).join(' ')}`);
}

/* 附：直接比对 prev/last 全文，给出字符级公共前缀 */
for (const f of ['200000009', '200000007']) {
  const a = `logs/_prompt-group${f}.prev.txt`;
  const b = `logs/_prompt-group${f}.last.txt`;
  if (!fs.existsSync(a) || !fs.existsSync(b)) continue;
  const A = fs.readFileSync(a, 'utf8');
  const B = fs.readFileSync(b, 'utf8');
  let i = 0;
  while (i < A.length && i < B.length && A[i] === B[i]) i++;
  console.log(
    `\n[${f}] prev ${A.length} 字 / last ${B.length} 字 ⇒ 公共前缀 ${i} 字（${((i / Math.min(A.length, B.length)) * 100).toFixed(1)}%）`,
  );
  console.log(`  分叉处 prev: …${JSON.stringify(A.slice(Math.max(0, i - 60), i + 80))}`);
  console.log(`  分叉处 last: …${JSON.stringify(B.slice(Math.max(0, i - 60), i + 80))}`);
}
