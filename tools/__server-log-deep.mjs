// 拉更多日志，找启动失败的原因
import { makePanel } from '../src/mslx-mcp.js';
import { config } from '../src/config.js';

const p = makePanel(config.mslx);
const log = await p.call('read_server_log', { server_id: 4, log_type: 'latest', tail_lines: 200 });
const text = String(log.text ?? '');
const lines = text.split('\n');

console.log('=== total 行数:', lines.length, '===');
const bad = lines.filter((l) => /ERROR|Exception|Caused by|Failed|OutOfMemory|crash|Shutting down|Stopping server/i.test(l));
console.log('\n=== 错误/异常行（最多 20 条）===');
console.log(bad.slice(-20).join('\n') || '（没有错误行）');

console.log('\n=== 最后 15 行 ===');
console.log(lines.slice(-15).join('\n'));
