/* 精确 diff：主人 vs 群友 两份 system 的**所有差异区间**（不只是第一个分叉点）。
 * 跑法：node tools/__role-diff2.mjs
 */
const { Bot } = await import('../src/bot.js');
const { config } = await import('../src/config.js');

const bot = new Bot();
bot.selfId = config.botQQ || '10000002';
const MARK = '\n@@LITE-DYNAMIC@@\n';
const 切 = (s) => {
  const str = String(s);
  const i = str.indexOf(MARK);
  return i < 0 ? str : str.slice(0, i);
};
const 造 = (uid, role, name) => ({
  post_type: 'message',
  message_type: 'group',
  group_id: 200000009,
  user_id: uid,
  self_id: Number(bot.selfId),
  time: Math.floor(Date.now() / 1000),
  message: [{ type: 'text', data: { text: '在吗' } }],
  sender: { user_id: uid, nickname: name, card: name, role },
  raw_message: '在吗',
});
const A = 切(bot.buildSystemPrompt('', 造(10000001, 'owner', '<主人>'), null, '在吗', '', '', '', '', false, false));
const B = 切(bot.buildSystemPrompt('', 造(1807706886, 'member', '某群友'), null, '在吗', '', '', '', '', false, false));

console.log(`主人 ${A.length} 字 ｜ 群友 ${B.length} 字\n`);

/* 按行切，用"最长公共子序列"太重 —— 这里就逐个对齐：找到第一个分叉，然后尝试重新同步 */
let i = 0;
while (i < A.length && i < B.length && A[i] === B[i]) i++;
console.log(`第一个分叉 @ ${i} 字`);
console.log(`\nA(主人) 附近:\n${JSON.stringify(A.slice(i - 120, i + 300))}`);
console.log(`\nB(群友) 附近:\n${JSON.stringify(B.slice(i - 120, i + 300))}`);

/* 看看 A 在 i 处往后 2000 字里，哪一小段在 B 里也出现 ⇒ 找出"被删掉/插入"的那块 */
const 探 = A.slice(i, i + 2000);
let 最佳 = null;
for (let len = 800; len >= 40; len -= 40) {
  const 片 = A.slice(i, i + len);
  const 位 = B.indexOf(片, Math.max(0, i - 200));
  if (位 >= 0) {
    最佳 = { len, 位 };
    break;
  }
}
if (最佳) {
  console.log(`\n⇒ A 从 ${i} 开始的 ${最佳.len} 字，在 B 里出现在 ${最佳.位}（差 ${最佳.位 - i}）`);
  console.log(`⇒ **多出来的那块（主人版独有，约 ${最佳.位 - i} 字）：**`);
  console.log(JSON.stringify(A.slice(i, i + Math.max(0, 最佳.位 - i))).slice(0, 1200));
} else {
  console.log('\n⚠️ 没找到可重新同步的片段（差异很长）');
}
process.exit(0);
