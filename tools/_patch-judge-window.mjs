/**
 * 给说话判断加「条数滑动窗口」：满 N 条就丢最早的（2026-12-02）
 *
 * 用户：「加一个程窗口滑动机制，满多少条再丢掉多少条输入」
 * 现在判断那条路只受 `maxChars: 2500` 约束（`context.maxMessages: 400` 根本碰不到）
 * ⇒ 加 `speakJudge.contextMaxItems`（默认 20）：**条数先到就按条数丢**，字数仍作硬保护。
 *
 * 实现：`contextText` 原来只有 `want`（来自 context.maxMessages）当条数上限，
 *   这里加一个独立的 `opts.maxItems` 覆盖它 —— **不改分支**（仍走时间桶对齐，整桶丢）。
 */
import { readFileSync, writeFileSync } from 'node:fs';

// ── ① recent.js：加 maxItems 硬上限 ──
{
  const p = 'src/recent.js';
  let s = readFileSync(p, 'utf8');
  if (s.includes('itemCap')) {
    console.log('recent.js 已改过');
  } else {
    const anchor = `      Number(isDm ? (config.context?.dm?.maxMessages ?? 40) : (config.context?.maxMessages ?? 15)),
    );`;
    if (!s.includes(anchor)) {
      console.log('❌ recent.js 找不到 want 的锚点');
      process.exit(1);
    }
    s = s.replace(
      anchor,
      anchor +
        `

  /* ⚠️ 2026-12-02 加（用户：「加一个程窗口滑动机制，满多少条再丢掉多少条输入」）——
   *   调用方可以单独给一个**条数上限**（`opts.maxItems`），跟 `context.maxMessages` 那套分开：
   *   说话判断那条路要的是"只看最近 N 条"，不是全局的 400 条。
   *   ⚠️ 只改条数上限，**不改分支**（仍走下面的时间桶对齐 ⇒ 整桶丢、边界对齐）✓ */
  const itemCap = Number(opts.maxItems) > 0 ? Math.max(1, Number(opts.maxItems)) : want;`,
    );
    // 桶对齐里的两处 want → itemCap
    s = s.replace('if (picked.length && usedMsgs + b.msgs.length > want) break;', 'if (picked.length && usedMsgs + b.msgs.length > itemCap) break;');
    s = s.replace('if (usedChars >= charCap || usedMsgs >= want) break;', 'if (usedChars >= charCap || usedMsgs >= itemCap) break;');
    writeFileSync(p, s, 'utf8');
    console.log('✅ recent.js：加了 itemCap（没有时 = 原来的 want，行为不变）');
  }
}

// ── ② bot.js：recentContextFor 透传 maxItems ──
{
  const p = 'src/bot.js';
  let s = readFileSync(p, 'utf8');
  if (s.includes('maxItems: opts.maxItems')) {
    console.log('bot.js 透传已改过');
  } else {
    const anchor = '      maxChars:\n';
    if (!s.includes(anchor)) {
      console.log('❌ bot.js 找不到 maxChars 锚点');
      process.exit(1);
    }
    // 在 contextText 的 opts 里加一行 maxItems（紧跟 maxChars 之前更稳：插在 opts 开头）
    s = s.replace(
      '    let text = recent.contextText(recent.contextKey(event), currentText, ids, {',
      '    let text = recent.contextText(recent.contextKey(event), currentText, ids, {\n      /** 条数上限（说话判断那条路用它；不传 = 用 context.maxMessages） */\n      maxItems: Number(opts.maxItems) || 0,',
    );
    writeFileSync(p, s, 'utf8');
    console.log('✅ bot.js：recentContextFor 透传 maxItems');
  }
}
