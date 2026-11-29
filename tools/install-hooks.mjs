#!/usr/bin/env node
/**
 * 装 git 钩子：`.git/hooks/post-commit` —— **commit 完自动检查进度账本**。
 *
 * ⚠️ 为什么要有它（2026-11-27）：
 *   规矩写在 AGENTS / skill 里也照样会漏（那次一口气攒了 13 个 commit 才补）。
 *   ⇒ 把检查塞进"每次 commit 必经"的那一步：漏了当场打印清单，
 *     通过了也打一行 ✅（这样能看出"钩子真的在跑"，不是静默失败）✓
 *
 * 用法：`node tools/install-hooks.mjs`（可重复跑，覆盖成最新版）
 * ⚠️ `.git/hooks/` **不进版本库** ⇒ 换机器/重克隆之后要再跑一次这个脚本。
 */
import { writeFileSync, chmodSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const HOOK = join('.git', 'hooks', 'post-commit');
const BODY = `#!/bin/sh
# ⚠️ 由 tools/install-hooks.mjs 生成 —— 改了那里再跑一遍，别手改这里
# commit 完检查：哪些 commit 还没写进 docs/项目进度.md
# （漏了会打印清单 + 提示怎么写；通过了打一行 ✅ —— 能看出钩子真跑了）
if [ -f tools/doc-check.mjs ]; then
  node tools/doc-check.mjs "20" || true
fi
`;

if (!existsSync('.git')) {
  console.log('✗ 当前目录不是 git 仓库');
  process.exit(1);
}
mkdirSync(join('.git', 'hooks'), { recursive: true });
writeFileSync(HOOK, BODY, 'utf8');
try {
  chmodSync(HOOK, 0o755);
} catch {
  /* Windows 上通常无所谓 */
}
console.log(`✓ 已装 ${HOOK}`);
console.log('  效果：以后每次 commit 完自动检查进度账本 —— 漏了当场列清单，没漏打一行 ✅');
