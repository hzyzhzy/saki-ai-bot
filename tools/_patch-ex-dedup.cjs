/**
 * exceptions 去重（2026-12-01）。
 *
 * 现场：改完正则后 exceptions 变成「RuntimeException / InvocationTargetException /
 *   UnsupportedClassVersionError」—— **对了**，但**同一组重复 4 次**
 *   （`debug.log` / `latest.log` / `游戏崩溃前的输出.txt` 各有一份）。
 *   ⇒ 12 条里 3 条一组 × 4 遍，还是会把人带偏。
 */
const fs = require('node:fs');

const P = 'src/mc-log.js';
let s = fs.readFileSync(P, 'utf8');

if (s.includes('ALREADY_PATCHED_EX_DEDUP')) {
  console.log('已经打过补丁，跳过');
  process.exit(0);
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
fs.copyFileSync(P, P + '.bak-异常去重-' + stamp);

const OLD = "        exLines.push({ type: m1[1], msg: (m1[2] ?? '').trim() });";
if (!s.includes(OLD)) {
  console.error('❌ 没匹配到 push 那行');
  process.exit(1);
}
const NEW = [
  "        /* ALREADY_PATCHED_EX_DEDUP —— 同一份崩溃在 debug.log / latest.log /",
  "         *   输出.txt 里各有一份 ⇒ 同一组异常会重复 4 遍，还是会把结论带偏 ✗ */",
  "        const _msg = (m1[2] ?? '').trim();",
  "        const _dup = exLines.some(",
  "          (e) => e.type === m1[1] && String(e.msg || '').slice(0, 80) === _msg.slice(0, 80),",
  "        );",
  "        if (!_dup) exLines.push({ type: m1[1], msg: _msg });",
].join('\n');

s = s.replace(OLD, NEW);
fs.writeFileSync(P, s, 'utf8');
console.log('✅ exceptions 去重加好');
console.log('   备份: ' + P + '.bak-异常去重-' + stamp);
