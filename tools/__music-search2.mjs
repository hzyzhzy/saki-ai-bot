// 看 search 之后控制台到底有没有歌名列表（决定"按歌名点歌"可不可行）
import { makePanel } from '../src/mslx-mcp.js';
import { config } from '../src/config.js';

const p = makePanel(config.mslx);
await p.call('send_server_command', { server_id: 4, command: 'music search 见证' });
await new Promise((r) => setTimeout(r, 5000));
const log = await p.call('read_server_log', { server_id: 4, log_type: 'latest', tail_lines: 45 });
const all = String(log.text ?? '').split('\n');
const idx = all.findIndex((l) => /正在排队搜歌/.test(l));
console.log('=== 从"正在排队搜歌"开始的全部行 ===');
console.log(idx >= 0 ? all.slice(idx).join('\n') : all.slice(-25).join('\n'));
