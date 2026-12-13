// 查系统内存 + 示例服务器Server 的内存分配（启动到一半就死，典型是内存）
import { makePanel } from '../src/mslx-mcp.js';
import { config } from '../src/config.js';

const p = makePanel(config.mslx);
const m = await p.call('query_system_metrics', {});
console.log('=== 系统 ===');
console.log(String(m.text).slice(0, 900));

const f = await p.call('read_server_file', { server_id: 4, file_path: 'user_jvm_args.txt' });
console.log('\n=== user_jvm_args.txt ===');
console.log(String(f.text).slice(0, 400));
