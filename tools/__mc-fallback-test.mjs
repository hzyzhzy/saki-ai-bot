// 测「看服务器·玩家」的两条通道：桥接正常 / 桥接挂掉回落对外查询 / 两条都挂
import { Bot } from '../src/bot.js';
import { config } from '../src/config.js';

const bot = new Bot();
bot.selfId = String(config.botQQ ?? '10000002');
const ev = {
  post_type: 'message', message_type: 'private', user_id: config.ownerQQ,
  self_id: Number(bot.selfId), time: 0,
  message: [{ type: 'text', data: { text: '谁在线' } }], raw_message: '谁在线',
  sender: { user_id: config.ownerQQ, nickname: '<主人>' },
};
const ask = async () => String(await bot.runReadTool('看服务器', { 看什么: '玩家' }, ev)).slice(0, 400);

console.log('=== ① 桥接正常（应有坐标）===');
console.log(await ask());

const good = { ...config.mcBridge };
console.log('\n=== ② 桥接挂掉（应回落对外查询，只有名字）===');
config.mcBridge.host = '10.255.255.1';   // 打不通的地址
console.log(await ask());

console.log('\n=== ③ 两条都挂（应说"没看到"，不许说关了）===');
const goodStatus = config.status?.host;
if (config.status) config.status.host = '10.255.255.1';
console.log(await ask());

// 还原
config.mcBridge.host = good.host;
if (config.status && goodStatus) config.status.host = goodStatus;
console.log('\n（配置已还原：mcBridge.host=' + config.mcBridge.host + ' / status.host=' + config.status?.host + '）');
