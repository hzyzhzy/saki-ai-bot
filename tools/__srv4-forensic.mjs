// 找 JVM 崩溃日志 / 内存情况
import { makePanel } from '../src/mslx-mcp.js';
import { config } from '../src/config.js';

const p = makePanel(config.mslx);

const files = await p.call('list_server_files', { server_id: 4, dir_path: '.' });
const txt = String(files.text ?? '');
console.log('=== 目录里有没有 hs_err / crash 文件 ===');
const hits = txt.split('\n').filter((l) => /hs_err|crash|replay|\.pid/i.test(l));
console.log(hits.slice(0, 15).join('\n') || '（没有）');

const m = await p.call('query_system_metrics', { server_id: 4 });
console.log('\n=== 系统指标 ===');
console.log(String(m.text).slice(0, 700));
