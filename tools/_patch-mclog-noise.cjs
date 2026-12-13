/**
 * 修「崩溃日志解析把她带偏」（2026-12-01 用户报的）。
 *
 * ## 现场（真实数据，`logs/_uploaded/...zip.json`）
 *   解析出来是这样：
 *     stats        = { errors: 0, warns: 106 }
 *     exceptions   = **12 条，全是 ClassNotFoundException**  ← 全是 mixin 噪音
 *     known        = [{ id:'javaversion', what:'Java 版本不对', fix:'要 Java 21（用 17 会崩）' }]  ← **对的**
 *
 *   而 `logBlock()` 的输出顺序是：概况 → **检测到的异常** → 模组 → **已知问题（最后）**
 *   ⇒ 模型读完前面 12 条 ClassNotFound，就答成
 *     「一整串 ClassNotFound / toughasnails、EMF 那几个类都没找到 / 整合包太旧」
 *   ⇒ 唯一正确的结论（Java 版本）排在最后、被淹掉了 ✗
 *
 * ## 改三处
 *   ① `parseLog`：**跳过 mixin 的噪音** —— 含 `[mixin/]` + `Error loading class` 的行，
 *      以及那些 `xxx）` 结尾的 ClassNotFoundException 片段，一律不收进 exceptions
 *   ② `parseLog`：`ClassNotFoundException` 单独降级 —— 只有**带 `Caused by:`** 的才算真异常
 *   ③ `logBlock`：**「已知问题」提到最前面**并标明"这就是根因"，exceptions 挪到后面并加提示
 */
const fs = require('node:fs');

const P = 'src/mc-log.js';
let s = fs.readFileSync(P, 'utf8');

if (s.includes('ALREADY_PATCHED_MCLOG_NOISE')) {
  console.log('已经打过补丁，跳过');
  process.exit(0);
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
fs.copyFileSync(P, P + '.bak-日志噪声过滤-' + stamp);
let n = 0;

/* ── ① parseLog：跳过 mixin 噪音 + ClassNotFound 要 Caused by 才算 ── */
const OLD1 = [
  "  for (const l of lines) {",
  "    // net.minecraftforge / java.lang.* / mixin 报错",
  "    const m1 = l.match(/(?:Caused by:\\s*)?((?:[a-z][\\w$]*\\.){2,}[\\w$]*(?:Exception|Error|Throwable))(?::\\s*(.*))?/);",
  "    if (m1) {",
  "      exLines.push({ type: m1[1], msg: (m1[2] ?? '').trim() });",
  "    }",
].join('\n');
if (!s.includes(OLD1)) {
  console.error('❌ ① 没匹配到 parseLog 的主循环');
  process.exit(1);
}
const NEW1 = [
  "  for (const l of lines) {",
  "    /* ALREADY_PATCHED_MCLOG_NOISE —— 2026-12-01 加（用户：「这个的解析为什么有点不清楚」）",
  "     *   真实现场：一份崩溃报告解析出 12 条 ClassNotFoundException，全是 mixin 的噪音",
  "     *   （`[mixin/] Error loading class: xxx` 是 **WARN**，没装那个模组就报，每次启动都有），",
  "     *   而唯一真正的根因 `UnsupportedClassVersionError` 被它们淹掉了 ⇒ 她答成「模组对不上」✗",
  "     *   ⇒ ① mixin 那批不进 exceptions  ② ClassNotFoundException 只有带 `Caused by:` 才算 */",
  "    const isMixinNoise = /\\[mixin\\/\\]/.test(l) || /Error loading class/i.test(l);",
  "    // net.minecraftforge / java.lang.* / mixin 报错",
  "    const m1 = l.match(/(?:Caused by:\\s*)?((?:[a-z][\\w$]*\\.){2,}[\\w$]*(?:Exception|Error|Throwable))(?::\\s*(.*))?/);",
  "    if (m1 && !isMixinNoise) {",
  "      const isCNF = /ClassNotFoundException$/.test(m1[1]);",
  "      const hasCausedBy = /Caused by:/.test(l);",
  "      if (isCNF && !hasCausedBy) {",
  "        /* 光秃秃的 ClassNotFoundException（没带 Caused by）⇒ 99% 是探路噪音，不收 ✓ */",
  "      } else {",
  "        exLines.push({ type: m1[1], msg: (m1[2] ?? '').trim() });",
  "      }",
  "    }",
].join('\n');
s = s.replace(OLD1, NEW1);
n++;

/* ── ② logBlock：已知问题提到最前面 ── */
const OLD2 = [
  "  if (parsed.exceptions.length) {",
  "    parts.push('', '## 检测到的异常');",
].join('\n');
if (!s.includes(OLD2)) {
  console.error('❌ ② 没匹配到 logBlock 的异常段');
  process.exit(1);
}
const NEW2 = [
  "  /* ALREADY_PATCHED_MCLOG_NOISE：**已知问题必须在异常前面** ——",
  "   *   实测把「Java 版本不对」放在 12 条 ClassNotFound 后面，模型就只答噪音 ✗ */",
  "  if (parsed.known.length) {",
  "    parts.push('', '## 【先看这里】系统匹配到的已知问题 —— 这就是根因，优先照它答');",
  "    for (const k of parsed.known) parts.push(`- **${k.what}**　⇒ 解决办法：${k.fix}`);",
  "  }",
  "  if (parsed.exceptions.length) {",
  "    parts.push('', '## 日志里出现的异常行（⚠️ 多数是噪音，别拿它当结论）');",
].join('\n');
s = s.replace(OLD2, NEW2);
n++;

/* ── ③ 原来那个"已知问题"块去掉（已经提到前面了）── */
const OLD3 = [
  "  if (parsed.known.length) {",
  "    parts.push('', '## 系统匹配到的**已知问题**（这些是可靠的，优先照它答）');",
].join('\n');
if (s.includes(OLD3)) {
  const i3 = s.indexOf(OLD3);
  // 找到这一段的收尾（下一个 `  if (` 或 `  return` 之前）
  const rest = s.slice(i3 + OLD3.length);
  const m3 = rest.match(/\n  \}\n/);
  if (m3) {
    const end3 = i3 + OLD3.length + m3.index + m3[0].length;
    s = s.slice(0, i3) + s.slice(end3);
    n++;
  } else {
    console.log('⚠️ ③ 没用整块删掉，只删了标题行');
    s = s.replace(OLD3, "  if (false) {");
    n++;
  }
}

fs.writeFileSync(P, s, 'utf8');
console.log('✅ 改了 ' + n + ' 处');
console.log('   备份: ' + P + '.bak-日志噪声过滤-' + stamp);
