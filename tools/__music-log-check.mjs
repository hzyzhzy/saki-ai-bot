// 看控制台对 /music 的真实反应（认不认）
import { makePanel } from '../src/mslx-mcp.js';
import { config } from '../src/config.js';

const p = makePanel(config.mslx);

const log = await p.call('read_server_log', { server_id: 4, log_type: 'latest', tail_lines: 60 });
const txt = String(log.text ?? '');
const lines = txt.split('\n');
const hits = lines.filter((l) => /music|Unknown|unknown command|未知|命令/i.test(l));
console.log('=== 与 music / 未知命令 相关的行 ===');
console.log(hits.length ? hits.slice(-12).join('\n') : '（没找到相关行）');

console.log('\n=== 日志末尾 12 行（看命令有没有落地）===');
console.log(lines.slice(-12).join('\n'));

// 顺带看模组列表里有没有 music 相关
const mods = await p.call('list_server_mods_plugins', { server_id: 4, folder_type: 'mods' });
const mtxt = String(mods.text ?? '');
const mh = mtxt.split('\n').filter((l) => /music|disc|song|juke/i.test(l));
console.log('\n=== 模组里跟音乐有关的 ===');
console.log(mh.length ? mh.slice(0, 10).join('\n') : '（没找到）');
