/**
 * 一次性：把往事里的人称改对 —— 「对方」如果指的是**她自己**就改成「我」。
 *
 * 背景：`maybeSummarize` 原来按第三人称写（"他和一个朋友"），于是出现了
 * 「他说明天一定会来找对方聊天，让对方记下这件事」⇒ 半年后她翻到不知道"对方"是谁。
 * 提示词已经改成「主人 = 他，她自己 = 我」，这个脚本负责把**已经写坏的**那几条修回来。
 *
 * ⚠️ 不能盲目正则替换：「大汉上线后提醒对方开光影」里的"对方"是**大豆**，不是她 ✗
 *    ⇒ 交给模型按语义判，并明确两条规则的差别。
 *
 * 用法：node tools/fix-perspective.mjs --dry   /   去掉 --dry 真写
 */
const dry = process.argv.slice(2).includes('--dry');

const { readFileSync, writeFileSync, copyFileSync, mkdirSync } = await import('node:fs');
const { join } = await import('node:path');
const { phrase } = await import('../src/llm.js');

const F = join('knowledge', 'owner.md');
const md = readFileSync(F, 'utf8');

const BEGIN = '<!-- OWNER-RECENT:BEGIN';
const END = '<!-- OWNER-RECENT:END -->';
const lines = md.split('\n');
const i0 = lines.findIndex((l) => l.includes(BEGIN));
const i1 = lines.findIndex((l) => l.includes(END));
if (i0 < 0 || i1 < 0 || i1 < i0) {
  console.log('✗ 找不到 OWNER-RECENT 区块');
  process.exit(1);
}
const rowRe = /^- (\d{4}-\d{2}-\d{2} \d{2}:\d{2}) ｜ ([\s\S]*?)( ｜ 提过 [\s\S]*)?$/;
const rows = [];
for (let i = i0 + 1; i < i1; i++) {
  const m = rowRe.exec(lines[i].trim());
  if (m) rows.push({ idx: i, at: m[1], text: m[2], tail: m[3] ?? '' });
}
console.log('往事条目:', rows.length);

const ask = rows
  .map((r, n) => `${n + 1}. ${r.text}`)
  .join('\n');

const SYS = [
  '你在修一批「QQ 机器人自己的备忘」里的人称错误。这批备忘是她写的，讲**她和主人之间**的事。',
  '',
  '规则（只改人称，别的意思一个字都别动）：',
  '· 主人 → 「他」；',
  '· **她自己** → 「我」。原文里凡是指**她**的「对方」「那个人」「这个机器人」「她」，都改成「我」；',
  '· ⚠️ 但如果那个「对方」指的是**第三个人**（比如「大豆」「爱音」「群友」），',
  '  要改成**那个人的名字**（材料里通常提过），或者写「他」——🚫 不能改成「我」✗；',
  '· 保持原句长度和信息量，不要增删事实。',
  '',
  '只输出 JSON 数组，按序号给新文本：["…","…"]。不要解释、不要代码块。',
].join('\n');

let raw = '';
try {
  raw = await phrase({
    system: SYS,
    user: `共 ${rows.length} 条：\n${ask}`,
    maxTokens: 900,
    timeoutMs: 25000,
    temperature: 0,
  });
} catch (e) {
  console.log('✗ 模型调用失败：' + e.message);
  process.exit(1);
}

let arr = null;
const a = raw.indexOf('[');
const b = raw.lastIndexOf(']');
if (a >= 0 && b > a) {
  try {
    arr = JSON.parse(raw.slice(a, b + 1));
  } catch {
    arr = null;
  }
}
if (!Array.isArray(arr)) {
  console.log('✗ 没解析出数组，原文：' + String(raw).slice(0, 200));
  process.exit(1);
}

let changed = 0;
arr.forEach((t, n) => {
  const r = rows[n];
  if (!r) return;
  const s = String(t ?? '').trim();
  if (!s || s === r.text) return;
  const next = `- ${r.at} ｜ ${s}${r.tail}`;
  lines[r.idx] = next;
  changed++;
  console.log(`· ${r.text}\n  → ${s}`);
});

if (!changed) {
  console.log('✅ 没有需要改的（一条都没变）');
  process.exit(0);
}
if (dry) {
  console.log(`\n（dryRun：${changed} 条会改，没写盘）`);
  process.exit(0);
}

mkdirSync(join('logs', 'knowledge.bak'), { recursive: true });
copyFileSync(F, join('logs', 'knowledge.bak', `owner.md.bak-人称-${Date.now()}.md`));
writeFileSync(F, lines.join('\n'), 'utf8');
console.log(`\n✅ 改了 ${changed} 条（备份在 logs/knowledge.bak/）`);
