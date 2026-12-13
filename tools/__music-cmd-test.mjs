// 验证：「/music 是插件带的指令，控制台认不认」——用无害的方式试
import { makePanel } from '../src/mslx-mcp.js';
import { config } from '../src/config.js';

const p = makePanel(config.mslx);

// ① 先看装了哪些插件（确认 music 类插件在不在）
const plugins = await p.call('list_server_mods_plugins', { server_id: 4, folder_type: 'plugins' });
console.log('=== 插件列表 ===');
console.log(String(plugins.text).slice(0, 1200));

// ② 试一条**不带参数**的 /music（不放歌，只看控制台认不认）
const r = await p.call('send_server_command', { server_id: 4, command: 'music' });
console.log('\n=== /music（不带参数）===');
console.log('ok:', r.ok);
console.log(String(r.text).slice(0, 900));
