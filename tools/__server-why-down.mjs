// 查 示例服务器Server 为什么没起来（看日志尾部 + 崩溃报告）
import { makePanel } from '../src/mslx-mcp.js';
import { config } from '../src/config.js';

const p = makePanel(config.mslx);

const log = await p.call('read_server_log', { server_id: 4, log_type: 'latest', tail_lines: 50 });
const lines = String(log.text ?? '').split('\n');
console.log('=== 运行日志末尾 30 行 ===');
console.log(lines.slice(-30).join('\n'));

const crash = await p.call('read_server_log', { server_id: 4, log_type: 'crash_report', tail_lines: 30 });
const ct = String(crash.text ?? '');
console.log('\n=== 崩溃报告 ===');
console.log(ct.slice(0, 1200) || '（没有崩溃报告）');
