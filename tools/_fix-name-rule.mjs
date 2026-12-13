/** 改 merge-dupe-people.mjs 的选名字规则：用群名片（去后缀出现最多的），不用 QQ 昵称 */
import { readFileSync, writeFileSync } from 'node:fs';

const p = 'tools/merge-dupe-people.mjs';
let s = readFileSync(p, 'utf8');

if (s.includes('baseOf')) {
  console.log('已经改过了');
  process.exit(0);
}

const lines = s.split(/\r?\n/);
const hit = lines.findIndex((l) => l.includes('const name = nick.trim()'));
if (hit < 0) {
  console.log('❌ 找不到选名字那行');
  process.exit(1);
}

const NEW = [
  '    /* ⚠️ 2026-12-01：名字用**群名片**（去掉「（再补）」这种后缀后出现最多的那个），',
  '     *   不用 QQ 昵称 —— 群友认的是群里的名字，用 QQ 昵称她在群里叫不出来 ✗ */',
  "    const baseOf = (n) => String(n).replace(/[（(].*?[）)]/g, '').trim();",
  '    const cnt = new Map();',
  '    for (const x of arr) {',
  '      const b = baseOf(x.name);',
  '      if (b) cnt.set(b, (cnt.get(b) || 0) + 1);',
  '    }',
  "    let name = '';",
  '    let best = -1;',
  '    for (const [b, c] of cnt) if (c >= best) { best = c; name = b; }',
  "    if (!name) name = nick.trim() || arr[0].name;",
];

lines.splice(hit, 1, ...NEW);
writeFileSync(p, lines.join('\n'), 'utf8');
console.log('✅ 名字规则已改成群名片');
