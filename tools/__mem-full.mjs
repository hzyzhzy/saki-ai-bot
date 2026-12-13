// 完整看宿主机内存（判断 16G 的分配是不是超了）
import { makePanel } from '../src/mslx-mcp.js';
import { config } from '../src/config.js';

const p = makePanel(config.mslx);
const m = await p.call('query_system_metrics', { server_id: 4 });
console.log('=== query_system_metrics 完整输出 ===');
console.log(String(m.text));
