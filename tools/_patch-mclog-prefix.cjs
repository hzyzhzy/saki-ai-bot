/**
 * 再收一下 exceptions 里的堆栈噪音（2026-12-01，接着上一版）。
 *
 * 现场：改完 v1 后 `exceptions` 变成这样 ——
 *   `java.lang.Throwable: printStackTrace:659]: 	at java.base/java.lang.ClassLoader...`
 * 原因：Forge 把 STDERR 包了一层 `[java.lang.Throwable:printStackTrace:659]: ` 前缀，
 *       我的正则从这串前缀里认出了 `java.lang.Throwable` ⇒ 每行栈都被当成一条异常 ✗
 *
 * 而真正要留的那条也在这个前缀里：
 *   `[java.lang.Throwable:printStackTrace:659]: Caused by: java.lang.UnsupportedClassVersionError: ...`
 * ⇒ **不能整行跳过，要把前缀剥掉再匹配** ✓
 */
const fs = require('node:fs');

const P = 'src/mc-log.js';
let s = fs.readFileSync(P, 'utf8');

if (s.includes('ALREADY_PATCHED_STDERR_PREFIX')) {
  console.log('已经打过补丁，跳过');
  process.exit(0);
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
fs.copyFileSync(P, P + '.bak-剥STDERR前缀-' + stamp);

const OLD =
  "    const isMixinNoise = /\\[mixin\\/\\]/.test(l) || /Error loading class/i.test(l);";
if (!s.includes(OLD)) {
  console.error('❌ 没匹配到 isMixinNoise 那行');
  process.exit(1);
}
const NEW = [
  "    const isMixinNoise = /\\[mixin\\/\\]/.test(l) || /Error loading class/i.test(l);",
  "    /* ALREADY_PATCHED_STDERR_PREFIX —— 2026-12-01：Forge 把 STDERR 包了一层",
  "     *   `[java.lang.Throwable:printStackTrace:659]: ` 前缀，正则从这串前缀里认出了",
  "     *   `java.lang.Throwable` ⇒ **每一行堆栈都被当成一条异常** ✗",
  "     *   而真根因（`Caused by: UnsupportedClassVersionError`）也在这个前缀里，",
  "     *   ⇒ 不能整行跳过，**剥掉前缀再匹配** ✓ */",
  "    const lClean = l.replace(/^\\s*\\[[^\\]]*printStackTrace:\\d+\\]:\\s*/, '');",
].join('\n');
s = s.replace(OLD, NEW);

// 把后面的匹配改成用 lClean，但 isMixinNoise 仍看原行
const OLD2 =
  "    const m1 = l.match(/(?:Caused by:\\s*)?((?:[a-z][\\w$]*\\.){2,}[\\w$]*(?:Exception|Error|Throwable))(?::\\s*(.*))?/);\n    if (m1 && !isMixinNoise) {";
if (!s.includes(OLD2)) {
  console.error('❌ 没匹配到 m1 那行');
  process.exit(1);
}
s = s.replace(
  OLD2,
  "    const m1 = lClean.match(/(?:Caused by:\\s*)?((?:[a-z][\\w$]*\\.){2,}[\\w$]*(?:Exception|Error|Throwable))(?::\\s*(.*))?/);\n    if (m1 && !isMixinNoise && !/^at\\s/.test(lClean)) {",
);

/* 另外：`Error` 这种太宽的也别收（java.lang.Error 单独出现多是噪音），
   但 UnsupportedClassVersionError / OutOfMemoryError 这两个必须留 */
const OLD3 = "      const hasCausedBy = /Caused by:/.test(l);";
if (s.includes(OLD3)) {
  s = s.replace(
    OLD3,
    "      const hasCausedBy = /Caused by:/.test(lClean);\n      const mustKeep = /UnsupportedClassVersionError|OutOfMemoryError|NoClassDefFoundError|LinkageError/.test(m1[1]);",
  );
  const OLD4 = "      if (isCNF && !hasCausedBy) {";
  if (s.includes(OLD4)) {
    s = s.replace(OLD4, "      if (!mustKeep && isCNF && !hasCausedBy) {");
  }
}

fs.writeFileSync(P, s, 'utf8');
console.log('✅ 已剥 STDERR 前缀 + 收紧匹配');
console.log('   备份: ' + P + '.bak-剥STDERR前缀-' + stamp);
