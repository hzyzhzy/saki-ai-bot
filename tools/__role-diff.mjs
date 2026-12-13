/* 验证「说话人不同 ⇒ system 会不会变」。
 * 拿同一个群、同一时刻、只换 user_id / role 拼两次，看静态部分差在哪。
 *
 * 跑法：node tools/__role-diff.mjs
 * ⚠️ 不调模型、不花钱、不发消息。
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

const 拼 = (ev) => 切(bot.buildSystemPrompt('', ev, null, '在吗', '', '', '', '', false, false));

/* 10000001 是配置里 allowPrivateUsers 里的主人号之一；随便找个群友号当对照 */
const A = 拼(造(10000001, 'owner', '<主人>'));
const B = 拼(造(1807706886, 'member', '某群友'));

console.log(`主人   : ${A.length} 字`);
console.log(`普通群友: ${B.length} 字  （差 ${B.length - A.length}）`);
let i = 0;
while (i < A.length && i < B.length && A[i] === B[i]) i++;
console.log(`公共前缀 = ${i} 字（${((i / Math.max(1, Math.min(A.length, B.length))) * 100).toFixed(1)}%）`);
if (i < Math.min(A.length, B.length)) {
  console.log(`\n--- 主人那里 ---\n${JSON.stringify(A.slice(Math.max(0, i - 200), i + 400))}`);
  console.log(`\n--- 群友那里 ---\n${JSON.stringify(B.slice(Math.max(0, i - 200), i + 400))}`);
} else {
  console.log('\n✅ 换说话人 system 一字不差 ⇒ 不是"按角色过滤"的问题');
}
process.exit(0);
