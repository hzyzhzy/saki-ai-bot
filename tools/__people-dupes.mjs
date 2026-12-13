/* 扫出「同一个人在多个群有不同画像」的组（只报告，不改文件）
 * 跑法：node tools/__people-dupes.mjs
 */
import fs from 'node:fs';
import { join } from 'node:path';

const dir = 'knowledge/groups';
const 自动 = /^\s*[-*]\s*([^：:\n]{1,30})[：:]\s*([^\n]*?)\s*<!--u:(\d+)-->/gm;
const 表格 = /^\|\s*\*\*([^*|\n]{1,30})\*\*\s*\|\s*([^|\n]{4,})\|/gm;

/* 归一化名字：去掉 Dr. / 前缀标点，全小写 —— `Dr.Luminiflux` 和 `Luminiflux` 要认成一个人 */
const 归一 = (n) =>
  String(n)
    .replace(/^[A-Za-z]{1,6}[.·、]\s*/, '')
    .replace(/[.\s·]/g, '')
    .toLowerCase();

const map = new Map(); // 归一名 → [{ gid, name, desc, qq }]
for (const f of fs.readdirSync(dir)) {
  if (!/^\d+\.md$/.test(f)) continue;
  const gid = f.replace(/\.md$/, '');
  const txt = fs.readFileSync(join(dir, f), 'utf8');
  const add = (name, desc, qq) => {
    const k = 归一(name);
    if (!k) return;
    if (!map.has(k)) map.set(k, []);
    map.get(k).push({ gid, name: name.trim(), desc: desc.replace(/<!--.*?-->/g, '').trim(), qq: qq || '' });
  };
  for (const m of txt.matchAll(自动)) add(m[1], m[2], m[3]);
  for (const m of txt.matchAll(表格)) if (m[1].trim() !== '群友') add(m[1], m[2], '');
}

let n = 0;
for (const [k, arr] of map) {
  const 群s = new Set(arr.map((x) => x.gid));
  if (群s.size < 2) continue;
  n++;
  console.log(`\n=== ${arr[0].name}（${群s.size} 个群，${arr.length} 条）===`);
  for (const x of arr) console.log(`  [${x.gid}] ${x.name}：${x.desc.slice(0, 150)}`);
}
console.log(`\n共 ${n} 个人在多群有画像（可能有重复描述）`);
