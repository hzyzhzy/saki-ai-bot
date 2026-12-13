// 验证"搜歌 → 点歌"这条路走不走得通（search 只读，不放歌）
import { makePanel } from '../src/mslx-mcp.js';
import { config } from '../src/config.js';

const p = makePanel(config.mslx);
await p.call('send_server_command', { server_id: 4, command: 'music search 见证' });
await new Promise((r) => setTimeout(r, 3000));
const log = await p.call('read_server_log', { server_id: 4, log_type: 'latest', tail_lines: 60 });
const hits = String(log.text ?? '').split('\n').filter((l) => /AllMusic/i.test(l));
console.log('=== /music search 见证 的结果 ===');
console.log(hits.slice(-18).join('\n') || '（没有回应）');
