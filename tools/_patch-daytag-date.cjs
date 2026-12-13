/**
 * 聊天记录里的"跨天"改成**具体日期**（2026-12-01 用户第二次数落同一件事）。
 *
 * ## 现场（她的思考链）
 *   「……前面查到的国考时间：公共科目11月29号（**后天**）。但他说明天去考……
 *     等等，今天是2026年12月1日周二。**这不对啊**。
 *     哦，这是聊天记录里的时间混乱。……不过就照我上一条说的答，**别搞太复杂**。」
 *   ⇒ 她自己已经算出来"不对"，但**没法把"后天"换算成日期**，只好照旧答 ✗
 *
 * ## 真因
 *   原来 `humanWhen()` 跨天只给相对词：
 *     `昨天 12:56` / `前天 20:15` / `3 天前 20:15`
 *   ⇒ 「3 天前」这种**模型没法跟"11月29号"对上**，更算不出"那天的明天是哪天"。
 *   ⇒ 改成给**具体日期**（`11/29 20:15`），昨天/前天保留（短且无歧义）。
 *
 * ⚠️ 字数：`3 天前 ` 6 字 → `11/29 ` 6 字，**开销不变** ✓
 */
const fs = require('node:fs');

const P = 'src/recent.js';
let s = fs.readFileSync(P, 'utf8');

if (s.includes('ALREADY_PATCHED_DAY_TAG')) {
  console.log('已经打过补丁，跳过');
  process.exit(0);
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
fs.copyFileSync(P, P + '.bak-聊天记录给日期-' + stamp);

/* ── ① dayTag 改成具体日期 ── */
const OLD1 =
  "  const dayTag = days <= 0 ? '' : days === 1 ? '昨天 ' : days === 2 ? '前天 ' : `${days} 天前 `;";
if (!s.includes(OLD1)) {
  console.error('❌ ① 没匹配到 dayTag 那行');
  process.exit(1);
}
const NEW1 = [
  "  /* ALREADY_PATCHED_DAY_TAG — 2026-12-01 改：跨天给**具体日期**，不再给「N 天前」",
  "   *   现场：她在思考链里算出了「今天是 12-01，那个『11月29号』对不上」，",
  "   *   但因为记录里只有「3 天前」，她没法把「后天」换算成日期，最后照旧答了 ✗",
  "   *   ⇒ 昨天/前天保留（短、无歧义），更早的给 `11/29` 这种具体日期。",
  "   *   ⚠️ 字数不变：`3 天前 ` 是 6 字，`11/29 ` 也是 6 字 ✓ */",
  "  const dayTag =",
  "    days <= 0",
  "      ? ''",
  "      : days === 1",
  "        ? '昨天 '",
  "        : days === 2",
  "          ? '前天 '",
  "          : `${d.getMonth() + 1}/${d.getDate()} `;",
].join('\n');
s = s.replace(OLD1, NEW1);

fs.writeFileSync(P, s, 'utf8');
console.log('✅ dayTag 改成具体日期');
console.log('   备份: ' + P + '.bak-聊天记录给日期-' + stamp);
