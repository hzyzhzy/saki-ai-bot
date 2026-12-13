// 补测：管服务器的白名单与真实执行（私聊场景 = 没有群号 ⇒ 跳过 @ 检查，主人校验照旧）
import { Bot } from '../src/bot.js';
import { config } from '../src/config.js';

const bot = new Bot();
bot.selfId = String(config.botQQ ?? '10000002');
const OWNER = String(config.ownerQQ ?? '');

const evPrivate = (uid, text) => ({
  post_type: 'message', message_type: 'private',
  user_id: uid, self_id: Number(bot.selfId), time: Math.floor(Date.now() / 1000),
  message: [{ type: 'text', data: { text } }],
  raw_message: text,
  sender: { user_id: uid, nickname: '<主人>' },
});

const show = (label, out) => console.log('\n=== ' + label + ' ===\n' + String(out ?? '').slice(0, 420));

// 主人私聊：白名单该拒的
for (const cmd of ['stop', 'op hzyzhzy', 'ban xiaoming', 'reload', 'whitelist off', 'kick @a', 'kill @e', 'gamerule randomTickSpeed 900']) {
  show('拒? /' + cmd, await bot.runReadTool('管服务器', { 命令: cmd }, evPrivate(OWNER, cmd)));
}

// 主人私聊：该放行的（只读命令，安全）
show('放行? /time query daytime', await bot.runReadTool('管服务器', { 命令: 'time query daytime' }, evPrivate(OWNER, 'time query daytime')));
show('放行? /list', await bot.runReadTool('管服务器', { 命令: 'list' }, evPrivate(OWNER, 'list')));

// 带斜杠也该认
show('带斜杠 /seed', await bot.runReadTool('管服务器', { 命令: '/seed' }, evPrivate(OWNER, '/seed')));

// 分隔符该拒
show('拒? 多条', await bot.runReadTool('管服务器', { 命令: 'time set day; stop' }, evPrivate(OWNER, 'x')));

// 找方块用 stone（周围一定有）
const c = [1718, 57, -266];
show('找方块 stone', await bot.runReadTool('看服务器', { 看什么: '找方块', 找什么: 'stone', 半径: 16, 坐标: c }, evPrivate(OWNER, 'x')));
