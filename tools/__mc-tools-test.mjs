// 测「看服务器」「管服务器」两个工具的执行（真实打服务器，只读为主）
import { Bot } from '../src/bot.js';
import { config } from '../src/config.js';

const bot = new Bot();
bot.selfId = String(config.botQQ ?? '10000002');

const OWNER = String(config.ownerQQ ?? '');
const evGroup = (uid) => ({
  post_type: 'message', message_type: 'group', group_id: 200000007,
  user_id: uid, self_id: Number(bot.selfId), time: Math.floor(Date.now() / 1000),
  message: [{ type: 'text', data: { text: '看下服务器' } }],
  raw_message: '看下服务器',
  sender: { user_id: uid, nickname: '<主人>', card: '<主人>', role: 'member' },
});

const show = (label, out) => {
  console.log('\n=== ' + label + ' ===');
  console.log(String(out ?? '').slice(0, 700));
};

show('玩家', await bot.runReadTool('看服务器', { 看什么: '玩家' }, evGroup(OWNER)));

// 先拿一个真实坐标
const p = await bot.runReadTool('看服务器', { 看什么: '玩家' }, evGroup(OWNER));
const m = /\uff08(-?[\d.]+), (-?[\d.]+), (-?[\d.]+)\uff09/.exec(p);
const c = m ? [Math.floor(+m[1]), Math.floor(+m[2]) - 1, Math.floor(+m[3])] : [0, 64, 0];
show('方块 ' + JSON.stringify(c), await bot.runReadTool('看服务器', { 看什么: '方块', 坐标: c }, evGroup(OWNER)));

show('地形', await bot.runReadTool('看服务器', {
  看什么: '地形', 坐标: [c[0] - 16, c[1], c[2] - 16], 到: [c[0] + 16, c[1], c[2] + 16],
}, evGroup(OWNER)));

show('区域', await bot.runReadTool('看服务器', {
  看什么: '区域', 坐标: [c[0] - 3, c[1] - 2, c[2] - 3], 到: [c[0] + 3, c[1] + 2, c[2] + 3],
}, evGroup(OWNER)));

show('找方块 create', await bot.runReadTool('看服务器', { 看什么: '找方块', 找什么: 'create', 半径: 24, 坐标: c }, evGroup(OWNER)));

show('聊天', await bot.runReadTool('看服务器', { 看什么: '聊天' }, evGroup(OWNER)));

show('管服务器·非主人（应被拒）', await bot.runReadTool('管服务器', { 命令: 'time set night' }, evGroup('123456789')));

show('管服务器·危险命令（应被拒）', await bot.runReadTool('管服务器', { 命令: 'stop' }, evGroup(OWNER)));
show('管服务器·关白名单（应被拒）', await bot.runReadTool('管服务器', { 命令: 'whitelist off' }, evGroup(OWNER)));
show('管服务器·踢所有人（应被拒）', await bot.runReadTool('管服务器', { 命令: 'kick @a' }, evGroup(OWNER)));
