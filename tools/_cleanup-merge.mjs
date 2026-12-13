/** 清理合并后残留的两个小毛病（2026-12-01 06:00） */
import { readFileSync, writeFileSync } from 'node:fs';

const p = 'knowledge/groups/200000006.md';
let s = readFileSync(p, 'utf8');
let n = 0;

// ① 模型输出带了「【名字】」前缀 ⇒ 去掉（不然名字出现两遍）
const fix1 = s.replace(/(\n- 我有🐟🐟枕：)【我有🐟🐟枕】/g, '$1');
if (fix1 !== s) { s = fix1; n += 1; console.log('✅ 清掉【我有🐟🐟枕】前缀'); }

// ② 上一版用 QQ 昵称写进去的名字，改回群名片
for (const [from, to] of [
  ['梨梨丝', '宵岐奏我一拳'],
  ['浅墨', '我有🐟🐟枕'],
  ['diend', '23⁧~喵⁦'],
]) {
  const re = new RegExp('^- ' + from + '：', 'm');
  if (re.test(s)) {
    s = s.replace(re, `- ${to}：`);
    n += 1;
    console.log(`✅ 名字 ${from} → ${to}`);
  }
}

if (n) writeFileSync(p, s, 'utf8');
else console.log('（没有要改的）');

// ③ 最终核对：还有没有同一个 QQ 多条
for (const f of ['200000006.md', '200000009.md']) {
  const md = readFileSync('knowledge/groups/' + f, 'utf8');
  const seg = (md.split(/### 群友/)[1] || '').split(/### 大事/)[0] || '';
  const by = {};
  for (const line of seg.split('\n')) {
    const m = /<!--\s*u:(\d+)\s*-->/.exec(line);
    if (!m) continue;
    const nm = (line.replace(/^[-*·]\s*/, '').split(/[：:]/)[0] || '').trim();
    (by[m[1]] = by[m[1]] || []).push(nm);
  }
  const dup = Object.entries(by).filter(([, v]) => v.length > 1);
  console.log(`\n${f}：${dup.length ? '还有重复 → ' + dup.map(([u, v]) => `${u}(${v.join('/')})`).join('；') : '没有重复 ✓'}`);
  for (const uid of ['2802481658', '2674962445', '2899203826']) {
    if (by[uid]) console.log(`   ${uid} ⇒ ${by[uid].join(' / ')}`);
  }
}
