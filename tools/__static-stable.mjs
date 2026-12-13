/* 验证「槽区切出 system」是否真的让静态部分稳定：
 * 同一个小时、同样一条消息，连着拼两次 system，看**切开标记之后的前半**是不是一字不差。
 *
 * 跑法：node tools/__static-stable.mjs
 * ⚠️ 不调模型、不花钱、不发消息。
 */
import fs from 'node:fs';

const { Bot } = await import('../src/bot.js');
const { config } = await import('../src/config.js');

const bot = new Bot();
bot.selfId = config.botQQ || '10000002';

const event = {
  post_type: 'message',
  message_type: 'group',
  group_id: 200000009,
  user_id: 10000001,
  self_id: Number(bot.selfId),
  time: Math.floor(Date.now() / 1000),
  message: [{ type: 'text', data: { text: '在吗' } }],
  sender: { user_id: 10000001, nickname: '<主人>', card: '<主人>', role: 'member' },
  raw_message: '在吗',
};

const MARK = '\n@@LITE-DYNAMIC@@\n';
const 切 = (s) => {
  const i = String(s).indexOf(MARK);
  return i < 0 ? { sys: String(s), dyn: '' } : { sys: String(s).slice(0, i), dyn: String(s).slice(i + MARK.length) };
};

const 拼 = () => {
  try {
    return 切(bot.buildSystemPrompt('', event, null, '在吗', '', '', '', '', false, false));
  } catch (e) {
    console.log('❌ 拼失败：' + e.message);
    console.log(e.stack?.split('\n').slice(1, 4).join('\n'));
    return null;
  }
};

const A = 拼();
if (!A) process.exit(1);
await new Promise((r) => setTimeout(r, 1200));
const B = 拼();
if (!B) process.exit(1);

console.log(`静态部分（标记之前）：A ${A.sys.length} 字 ｜ B ${B.sys.length} 字`);
console.log(`动态部分（标记之后）：A ${A.dyn.length} 字 ｜ B ${B.dyn.length} 字`);
let i = 0;
while (i < A.sys.length && i < B.sys.length && A.sys[i] === B.sys[i]) i++;
console.log(`静态公共前缀 = ${i} 字（${((i / Math.max(1, A.sys.length)) * 100).toFixed(2)}%）`);
if (i < A.sys.length) {
  console.log(`  断点 A: ${JSON.stringify(A.sys.slice(Math.max(0, i - 90), i + 110))}`);
  console.log(`  断点 B: ${JSON.stringify(B.sys.slice(Math.max(0, i - 90), i + 110))}`);
  console.log('\n⚠️ 静态部分还在变 ⇒ 还有段没被切出去');
} else {
  console.log('\n✅ 静态部分一字不差 ⇒ 下次主请求应该整段命中（就等真实对话确认）');
}

/* 顺手把这份静态 system 落盘，方便直接拿去打 API 测 */
try {
  fs.writeFileSync('logs/_static-sys.txt', A.sys, 'utf8');
  console.log(`\n已落盘 logs/_static-sys.txt（${A.sys.length} 字），可以直接跑 tools/__sentsys-probe.mjs 类测试`);
} catch {}
process.exit(0);
