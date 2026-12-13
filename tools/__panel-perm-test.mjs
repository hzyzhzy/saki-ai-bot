// 测「管MC面板」的权限闸（不触发子代理，不花钱）
import { Bot } from '../src/bot.js';
import { config } from '../src/config.js';

const bot = new Bot();
bot.selfId = String(config.botQQ ?? '10000002');

const mk = (uid, role, gid = 200000007, atMe = false) => ({
  post_type: 'message', message_type: gid ? 'group' : 'private',
  group_id: gid || undefined, user_id: uid, self_id: Number(bot.selfId), time: 0,
  message: atMe
    ? [{ type: 'at', data: { qq: String(bot.selfId) } }, { type: 'text', data: { text: '重启一下服' } }]
    : [{ type: 'text', data: { text: '重启一下服' } }],
  raw_message: '重启一下服',
  sender: { user_id: uid, nickname: 'x', role },
});

const show = (label, out) => console.log(`\n=== ${label} ===\n${String(out).slice(0, 220)}`);
const OWNER = String(config.ownerQQ ?? '');

// ① 普通群成员（没 @ 也没权限）
show('普通群成员 · 没 @', await bot.runReadTool('管MC面板', { 要做什么: '看看哪几台服在跑' }, mk('123456789', 'member')));

// ② 群管理员 · 没 @（应该卡在 @ 这一道）
show('群管理员 · 没 @', await bot.runReadTool('管MC面板', { 要做什么: '看看哪几台服在跑' }, mk('123456789', 'admin')));

// ③ 群主 · 没 @
show('群主 · 没 @', await bot.runReadTool('管MC面板', { 要做什么: '看看哪几台服在跑' }, mk('123456789', 'owner')));

// ④ 私聊的陌生人（没 role，也不是主人）
show('私聊陌生人', await bot.runReadTool('管MC面板', { 要做什么: '看看哪几台服在跑' }, mk('123456789', undefined, null)));

// ⑤ 空指令
show('主人私聊 · 空指令', await bot.runReadTool('管MC面板', { 要做什么: '' }, mk(OWNER, undefined, null)));
