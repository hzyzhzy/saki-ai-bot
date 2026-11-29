#!/usr/bin/env node
/**
 * 进度账本自检：**哪些 commit 还没写进 `docs/项目进度.md`**。
 *
 * ⚠️ 为什么要有这个（2026-11-27 用户指出）：
 *   「前面的大量改动没有去修改项目文档及时更新进度」—— 那次一口气攒了 13 个 commit 才补。
 *   规矩写在 AGENTS 里没用，**靠记性一定会漏** ⇒ 做成一条能随时跑的检查 ✓
 *
 * 判据（简单但够用）：
 *   · 取最近 N 个 commit 的短号；
 *   · 文档里出现这个短号 ⇒ 已入账；
 *   · commit 标题里带「进度账本」的那个本身就是在写账本 ⇒ 跳过；
 *   · 剩下没出现的 ⇒ 报出来。
 *
 * 用法：
 *   node tools/doc-check.mjs            # 看最近 20 个
 *   node tools/doc-check.mjs 40         # 看最近 40 个
 *   node tools/doc-check.mjs --quiet    # 只在"有漏"时才输出（给 git 钩子用）
 */
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const quiet = args.includes('--quiet');
const nArg = args.find((a) => /^\d+$/.test(a));
const N = Math.min(200, Math.max(3, Number(nArg) || 20));

const DOC = 'docs/项目进度.md';
if (!existsSync(DOC)) {
  console.error(`✗ 找不到 ${DOC}`);
  process.exit(1);
}
const doc = readFileSync(DOC, 'utf8');

let log = '';
try {
  log = execFileSync('git', ['log', `-${N}`, '--format=%h||%s'], { encoding: 'utf8' });
} catch (e) {
  console.error('✗ 读 git log 失败：' + e.message);
  process.exit(1);
}

const rows = log
  .split('\n')
  .map((s) => s.trim())
  .filter(Boolean)
  .map((line) => {
    const [hash, subject] = line.split('||');
    return { hash: String(hash ?? '').trim(), subject: String(subject ?? '').trim() };
  })
  .filter((r) => r.hash)
  /* ⚠️ 跳过**最新那一个**：它刚提交，账本还没写（自我指涉：本 commit 的短号
   *   不可能出现在本 commit 的内容里）⇒ 从它的父提交开始查 ✓
   *   代价：刚提交的那次要到下一次 commit 才会被检查（钩子下次就抓）。 */
  .slice(1);

/* ⚠️ 判据（2026-11-27 第三版，前两版都太吵）：
 *   找**最近一次**"以进度账本开头"的提交，只看它**之前**的 commit 有没有入账；
 *   而且**允许攒 1 个**（下一次写账本时一起补），攒到 **2 个**才报。
 *   为什么：最新那个 commit 永远不可能出现在它自己那次提交的账本里（自我指涉），
 *   逐个报会把每次提交都变成一次误报 ✗ */
let lastDocIdx = -1;
for (let k = 0; k < rows.length; k++) {
  if (/^进度账本/.test(rows[k].subject)) {
    lastDocIdx = k;
    break;
  }
}
const candidates = lastDocIdx < 0 ? rows : rows.slice(0, lastDocIdx);
const missing = candidates.filter((r) => !doc.includes(r.hash));
const LIMIT = 1; // 允许攒 1 个没写

if (missing.length <= LIMIT) {
  if (!quiet) {
  console.log(
    missing.length
      ? `✅ 进度账本是最新的（有 ${missing.length} 个刚提交的还没写，下一次记账本时一起补）`
      : `✅ 最近 ${rows.length} 个 commit 都在进度账本里`,
  );
}
  process.exit(0);
}

console.log(`⚠️ 有 ${missing.length} 个 commit 还没写进 ${DOC}：`);
for (const m of missing.slice(0, 15)) console.log(`   · ${m.hash}  ${m.subject}`);
if (missing.length > 15) console.log(`   …还有 ${missing.length - 15} 个`);
console.log('');
console.log('⇒ 现在就在 `docs/项目进度.md` **顶部**加一段（改了什么 / commit / 怎么验的），');
console.log('  然后 `git commit -m "进度账本：补 …"`。');
process.exit(2);
