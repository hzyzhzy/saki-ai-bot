// 查 /music help，拿到真实用法（用户要"更自然语言化"，得先知道语法）
import { makePanel } from '../src/mslx-mcp.js';
import { config } from '../src/config.js';

const p = makePanel(config.mslx);
await p.call('send_server_command', { server_id: 4, command: 'music help' });
await new Promise((r) => setTimeout(r, 2500));

const log = await p.call('read_server_log', { server_id: 4, log_type: 'latest', tail_lines: 80 });
const lines = String(log.text ?? '').split('\n');
const hits = lines.filter((l) => /AllMusic|music/i.test(l));
console.log('=== AllMusic 的回应 ===');
console.log(hits.slice(-25).join('\n'));
