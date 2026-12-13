// 验证大豆给的 ID 能不能解析（test 只测试，不放歌）
import { makePanel } from '../src/mslx-mcp.js';
import { config } from '../src/config.js';

const p = makePanel(config.mslx);
await p.call('send_server_command', { server_id: 4, command: 'music test 2137434047' });
await new Promise((r) => setTimeout(r, 4000));
const log = await p.call('read_server_log', { server_id: 4, log_type: 'latest', tail_lines: 40 });
const hits = String(log.text ?? '').split('\n').filter((l) => /AllMusic/i.test(l));
console.log('=== /music test 2137434047 ===');
console.log(hits.slice(-10).join('\n') || '（没有回应）');
