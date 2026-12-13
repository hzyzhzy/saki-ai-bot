/* 调试：crossGroupPeople 为什么没捞到 mmmawa
 * 跑法：node tools/__dbg-cross.mjs
 */
import fs from 'node:fs';
import { join } from 'node:path';

const dir = 'knowledge/groups';
const 表 = /^\|\s*\*\*([^*|\n]{1,30})\*\*\s*\|\s*([^|\n]{4,})\|/gm;
const 自动 = /^\s*[-*]\s*([^：:\n]{1,30})[：:]\s*([^\n]*?)\s*<!--u:(\d+)-->/gm;

for (const f of fs.readdirSync(dir)) {
  if (!f.endsWith('.md')) continue;
  const txt = fs.readFileSync(join(dir, f), 'utf8');
  const t = [...txt.matchAll(表)];
  const u = [...txt.matchAll(自动)];
  console.log(`${f}: 表格行 ${t.length} ｜ 自动行 ${u.length}`);
  for (const m of t.slice(0, 4)) console.log(`   表格: [${m[1]}] → ${String(m[2]).slice(0, 40)}`);
  const 有m = txt.includes('mmmawa');
  if (有m) {
    const i = txt.indexOf('mmmawa');
    console.log(`   ⭐ 含 mmmawa，附近原文：${JSON.stringify(txt.slice(Math.max(0, i - 40), i + 60))}`);
  }
}
