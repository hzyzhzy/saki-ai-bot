// 清 Anon 号（10000013）里 2026-12-04 12:40 身份混淆事件留下的记录
// 用法：node tools/__clean-pollute-anon.mjs --dry | --apply
import fs from 'node:fs';
import path from 'node:path';

const Q = '10000013';
const GID = '200000007';
const MODE = process.argv.includes('--apply') ? 'apply' : 'dry';
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);

const RP = `state/accounts/${Q}/recent.json`;
const OP = `state/accounts/${Q}/owner-recent.json`;

function load(p) {
  const buf = fs.readFileSync(p);
  if (buf[0] === 0xef) throw new Error(p + ' 带 BOM');
  return JSON.parse(buf.toString('utf8'));
}
function save(p, obj, bak) {
  fs.copyFileSync(p, path.join(path.dirname(p), bak));
  fs.writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8');
  if (fs.readFileSync(p)[0] === 0xef) throw new Error('写出 BOM：' + p);
}

const r = load(RP);
const g = r.groups?.[GID];
if (!Array.isArray(g)) throw new Error('recent 没有群 ' + GID);

const R_FROM = 123, R_N = 27;
const f0 = String(g[R_FROM]?.text ?? '');
const f1 = String(g[R_FROM + R_N - 1]?.text ?? '');
if (!f0.includes('我是一个什么样的人')) throw new Error('recent 首条没对上：' + f0.slice(0, 50));
if (!f1.includes('就不会又把你的数据')) throw new Error('recent 末条没对上：' + f1.slice(0, 50));

console.log('=== recent.json（Anon）===');
console.log(`群 ${GID} 现有 ${g.length} 条，删 #${R_FROM}~#${R_FROM + R_N - 1}（${R_N} 条）⇒ ${g.length - R_N}`);
g.slice(R_FROM, R_FROM + R_N).forEach((m, i) => {
  console.log(`  -#${R_FROM + i} [${m.name || '?'}] ${String(m.text ?? '').replace(/\n/g, ' ').slice(0, 62)}`);
});

const o = load(OP);
const buf = o.buf;
if (!Array.isArray(buf)) throw new Error('owner-recent 没有 buf');

const O_FROM = 10, O_N = 6;
if (!String(buf[O_FROM]?.text ?? '').includes('我是一个什么样的人')) throw new Error('owner 首条没对上');
if (!String(buf[O_FROM + O_N - 1]?.text ?? '').includes('再回想一下')) throw new Error('owner 末条没对上');

console.log('=== owner-recent.json（Anon）===');
console.log(`buf 现有 ${buf.length} 条，删 #${O_FROM}~#${O_FROM + O_N - 1}（${O_N} 条）⇒ ${buf.length - O_N}`);
buf.slice(O_FROM, O_FROM + O_N).forEach((m, i) => {
  console.log(`  -#${O_FROM + i} ${String(m.text ?? '').slice(0, 62)}`);
});

if (MODE !== 'apply') {
  console.log('\n[dry] 没动文件');
  process.exit(0);
}

g.splice(R_FROM, R_N);
buf.splice(O_FROM, O_N);
save(RP, r, 'recent.json.bak-清身份混淆-' + stamp);
save(OP, o, 'owner-recent.json.bak-清身份混淆-' + stamp);
console.log('\n✅ 已删并备份（后缀 .bak-清身份混淆-' + stamp + '）');
console.log(`  recent 群 ${GID} ⇒ ${g.length} 条`);
console.log(`  owner buf ⇒ ${buf.length} 条`);
