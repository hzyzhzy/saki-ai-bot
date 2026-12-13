// 清理 2026-12-04 12:40 身份混淆事件留下的对话记录
// 用法：node tools/__clean-pollute.mjs --dry    只看
//       node tools/__clean-pollute.mjs --apply  真删（先自动备份）
import fs from 'node:fs';
import path from 'node:path';

const GID = '200000007';
const MODE = process.argv.includes('--apply') ? 'apply' : 'dry';
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15);

const HP = 'state/history.json';
const RP = 'state/recent.json';

function load(p) {
  const buf = fs.readFileSync(p);
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) throw new Error(p + ' 带 BOM，先处理');
  return JSON.parse(buf.toString('utf8'));
}
function save(p, obj, bakName) {
  fs.copyFileSync(p, path.join(path.dirname(p), bakName));
  fs.writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8');
  const b = fs.readFileSync(p);
  if (b[0] === 0xef) throw new Error('写出来带 BOM 了：' + p);
}

// ---------- history ----------
const h = load(HP);
const gh = h['group:' + GID];
if (!Array.isArray(gh)) throw new Error('history 里没有 group:' + GID);

const H_FROM = 386, H_N = 14;
const hFirst = String(gh[H_FROM]?.content ?? '');
const hLast = String(gh[H_FROM + H_N - 1]?.content ?? '');
if (!hFirst.includes('我是一个什么样的人')) throw new Error('history 边界没对上（首条）：' + hFirst.slice(0, 60));
if (!hLast.includes('我跟他几乎没怎么说过话')) throw new Error('history 边界没对上（末条）：' + hLast.slice(0, 60));

console.log('=== history.json ===');
console.log('群 ' + GID + ' 现有 ' + gh.length + ' 条，将删 #' + H_FROM + '~#' + (H_FROM + H_N - 1) + '（' + H_N + ' 条）⇒ ' + (gh.length - H_N));
gh.slice(H_FROM, H_FROM + H_N).forEach((m, i) => {
  console.log('  -#' + (H_FROM + i) + ' ' + m.role + '｜' + String(m.content).replace(/\n/g, ' ⏎ ').slice(0, 70));
});

// ---------- recent ----------
const r = load(RP);
const gr = r.groups?.[GID];
if (!Array.isArray(gr)) throw new Error('recent 里没有群 ' + GID);

const R_FROM = 84, R_N = 17;
const rFirst = String(gr[R_FROM]?.text ?? '');
const rLast = String(gr[R_FROM + R_N - 1]?.text ?? '');
if (!rFirst.includes('我是一个什么样的人')) throw new Error('recent 边界没对上（首条）：' + rFirst.slice(0, 60));
if (!rLast.includes('我跟他几乎没怎么说过话')) throw new Error('recent 边界没对上（末条）：' + rLast.slice(0, 60));

console.log('=== recent.json ===');
console.log('群 ' + GID + ' 现有 ' + gr.length + ' 条，将删 #' + R_FROM + '~#' + (R_FROM + R_N - 1) + '（' + R_N + ' 条）⇒ ' + (gr.length - R_N));
gr.slice(R_FROM, R_FROM + R_N).forEach((m, i) => {
  console.log('  -#' + (R_FROM + i) + ' [' + (m.name || '?') + '] ' + String(m.text ?? '').replace(/\n/g, ' ⏎ ').slice(0, 70));
});

if (MODE !== 'apply') {
  console.log('\n[dry] 没动文件。要真删加 --apply');
  process.exit(0);
}

gh.splice(H_FROM, H_N);
gr.splice(R_FROM, R_N);
save(HP, h, 'history.json.bak-清身份混淆-' + stamp);
save(RP, r, 'recent.json.bak-清身份混淆-' + stamp);

console.log('\n✅ 已删并备份：');
console.log('  ' + HP + ' → 群 ' + GID + ' ' + gh.length + ' 条');
console.log('  ' + RP + ' → 群 ' + GID + ' ' + gr.length + ' 条');
console.log('  备份后缀：.bak-清身份混淆-' + stamp);
