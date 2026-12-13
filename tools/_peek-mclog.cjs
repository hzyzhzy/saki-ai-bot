const fs = require('node:fs');
const p = process.argv[2];
const o = JSON.parse(fs.readFileSync(p, 'utf8'));
console.log('顶层键:', Object.keys(o).join(', '));
const q = o.parsed ?? o;
console.log('lines:', q.lines);
console.log('stats:', JSON.stringify(q.stats));
console.log('exceptions 条数:', (q.exceptions || []).length);
for (const e of (q.exceptions || []).slice(0, 15)) {
  console.log('   ', e.type, '|', String(e.msg || '').slice(0, 70));
}
console.log('known:', JSON.stringify(q.known));
console.log('mods:', (q.mods || []).slice(0, 18).join(', '));
