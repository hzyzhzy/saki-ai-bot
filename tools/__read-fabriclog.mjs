// 读 fabricloader.log（Connector 的日志，卡住那一步就在这里面）
import { makePanel } from '../src/mslx-mcp.js';
import { config } from '../src/config.js';

const p = makePanel(config.mslx);
const r = await p.call('read_server_file', { server_id: 4, file_path: 'fabricloader.log' });
console.log('=== fabricloader.log ===');
console.log(String(r.text).slice(0, 1500));
