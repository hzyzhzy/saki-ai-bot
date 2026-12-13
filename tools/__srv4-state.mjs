// 只报 示例服务器Server 的状态 + 日志最后一行时间（判断到底起没起）
import { makePanel } from '../src/mslx-mcp.js';
import { config } from '../src/config.js';

const p = makePanel(config.mslx);
const st = await p.call('query_server_status', { server_id: 4 });
console.log('=== 状态 ===');
console.log(String(st.text).slice(0, 300));

const log = await p.call('read_server_log', { server_id: 4, log_type: 'latest', tail_lines: 6 });
const lines = String(log.text ?? '').split('\n').filter(Boolean);
console.log('\n=== 日志最后 3 行 ===');
console.log(lines.slice(-3).join('\n'));
