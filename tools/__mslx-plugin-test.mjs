// 验证 dsh-mslx-mcp 插件能注册工具并真的打通 MSLX
import { apply } from 'file:///C:/Users/<主人>/AppData/Local/DeepSeekHarness/.dsh/plugins/dsh-mslx-mcp/index.js';

const registered = [];
const ctx = {
  tools: { register: (t) => { registered.push(t); return () => {}; } },
  effect: (fn) => { const d = fn(); return () => { if (typeof d === 'function') d(); }; },
};

apply(ctx, { token: 'mslx_mcp_be4935febc502d0800d63d358c910c9b' });
console.log('注册的工具:', registered.map((t) => t.name).join(', '));

const listTool = registered.find((t) => t.name === 'mslx_list');
const callTool = registered.find((t) => t.name === 'mslx_call');

const kw = await listTool.execute({ keyword: '服务器' });
console.log('\n【mslx_list keyword=服务器】ok=' + kw.ok);
console.log(kw.text.split('\n').slice(0, 8).join('\n'));

const status = await callTool.execute({ tool: 'query_server_status', args: {} });
console.log('\n【mslx_call query_server_status】ok=' + status.ok);
console.log(String(status.text).slice(0, 600));

const bad = await callTool.execute({ tool: '不是真工具', args: {} });
console.log('\n【错误路径】ok=' + bad.ok + ' | ' + String(bad.text).slice(0, 160));
