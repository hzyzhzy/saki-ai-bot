#!/usr/bin/env node
/**
 * 手动压一次记忆（`src/memory-compact.js` 的 CLI 入口）。
 *
 * 机器人自己会每周压一次（凌晨 3~5 点、且有 7 天了才动）。这个脚本是给**人**用的：
 * 想立刻看一眼"压完会长什么样"、或者她笔记快撞 8,000 字上限了想当场腾点地方。
 *
 * 用法：
 *   node tools/compact-memory.mjs                 # 主号，真压
 *   node tools/compact-memory.mjs --dry           # 只调模型看结果，不写盘
 *   node tools/compact-memory.mjs --account=10000014 --dry
 *
 * ⚠️ 它会**花一次模型调用**（走当前 provider）—— 云端要钱，本地要几十秒。
 * ⚠️ 真压之前 `learned.js` 的 `write()` 会先备份到 `logs/` ⇒ 压狠了能找回来 ✓
 */

const argv = process.argv.slice(2);
const acc = (argv.find((a) => a.startsWith('--account=')) ?? '').split('=')[1] ?? '';
const dry = argv.includes('--dry') || argv.includes('--dry-run');

// ⚠️ 必须在 import 之前设 —— `config.js` 是**顶层求值**的，import 完再设就晚了
if (/^\d{5,12}$/.test(acc)) process.env.QQBOT_ACCOUNT = acc;

const { accountId } = await import('../src/config.js');
const m = await import('../src/memory-compact.js');
const l = await import('../src/learned.js');

const selfId = accountId();
const entries = l.listEntries() ?? [];
const chars = entries.reduce((n, e) => n + String(e.title).length + String(e.body).length, 0);
console.log(`账号：${selfId || '（主号）'} ｜ 现有 ${entries.length} 条 / 约 ${chars} 字${dry ? ' ｜ dryRun（不写盘）' : ''}`);

const t0 = Date.now();
/* ⚠️ 2026-11-30：**先清过期的搜索笔记**（默认 7 天，`SAKI_SEARCH_KEEP_DAYS` 可调）——
 *   搜索工具记进 learn.md 的那些是**临时**的，不删就永远占着那 8000 字预算；
 *   只动「搜索·」开头的，真笔记一条都不碰 ✓ */
if (!dry) {
  try {
    const 清了 = l.pruneSearch({ days: Number(process.env.SAKI_SEARCH_KEEP_DAYS) || 7 });
    if (清了) console.log(`清掉 ${清了} 条过期搜索笔记`);
  } catch (e) {
    console.log(`清过期搜索笔记失败（不影响压缩）：${e.message}`);
  }
}

const r = await m.compactMemory({ selfId, dryRun: dry });
console.log(`耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
if (r.dryRun) {
  console.log(`\n压完预计：${r.from} 条 ${r.before} 字 → ${r.to} 条 ${r.after} 字`);
  for (const e of r.entries) console.log(`  · ${e.title} —— ${e.body.slice(0, 60)}`);
} else if (r.ok) {
  console.log(`✅ ${r.from} 条 ${r.before} 字 → ${r.to} 条 ${r.after} 字（省 ${r.before - r.after} 字）`);
} else {
  console.log(`⚠️ 没压成：${r.error ?? r.why ?? '未知'}`);
  process.exitCode = 1;
}
