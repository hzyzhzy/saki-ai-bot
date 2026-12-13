/**
 * 修 `lClean` 的正则锚点（2026-12-01）。
 *
 * 原行是：
 *   `[20:58:59] [main/INFO] [STDERR/]: [java.lang.Throwable:printStackTrace:659]: 	at java.base/...`
 * 而上一版的正则是 `^\s*\[[^\]]*printStackTrace:\d+\]:\s*` —— **锚定行首**，
 * 可行首是时间戳 `[20:58:59]`，所以**一行都没剥掉**，堆栈还是被当成异常 ✗
 *
 * ⇒ 改成 `^.*?\[[^\]]*printStackTrace:\d+\]:\s*`：一路剥到那个括号为止。
 */
const fs = require('node:fs');

const P = 'src/mc-log.js';
let s = fs.readFileSync(P, 'utf8');

if (s.includes('ALREADY_PATCHED_LCLEAN_ANCHOR')) {
  console.log('已经打过补丁，跳过');
  process.exit(0);
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
fs.copyFileSync(P, P + '.bak-剥前缀正则-' + stamp);

const OLD =
  "    const lClean = l.replace(/^\\s*\\[[^\\]]*printStackTrace:\\d+\\]:\\s*/, '');";
if (!s.includes(OLD)) {
  console.error('❌ 没匹配到 lClean 那行');
  console.error('   实际片段：' + JSON.stringify(s.slice(s.indexOf('const lClean'), s.indexOf('const lClean') + 90)));
  process.exit(1);
}

const NEW = [
  "    /* ALREADY_PATCHED_LCLEAN_ANCHOR —— 2026-12-01：",
  "     *   原行 `[20:58:59] [main/INFO] [STDERR/]: [java.lang.Throwable:printStackTrace:659]: \tat ...`",
  "     *   锚定行首的写法**匹配不到**（行首是时间戳）⇒ 堆栈每行都被当成一条异常 ✗",
  "     *   ⇒ 用 `^.*?` 一路剥到那个括号为止 ✓ */",
  "    const lClean = l.replace(/^.*?\\[[^\\]]*printStackTrace:\\d+\\]:\\s*/, '');",
].join('\n');

s = s.replace(OLD, NEW);
fs.writeFileSync(P, s, 'utf8');
console.log('✅ lClean 正则改好');
console.log('   备份: ' + P + '.bak-剥前缀正则-' + stamp);
