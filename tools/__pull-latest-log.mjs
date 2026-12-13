// 拉 latest.log 全文（确认 24 行之外还有没有内容）+ 找 hs_err
import { makePanel } from '../src/mslx-mcp.js';
import { config } from '../src/config.js';

const p = makePanel(config.mslx);

const r = await p.call('read_server_file', { server_id: 4, file_path: 'logs/latest.log' });
const t = String(r.text ?? '');
const body = t.slice(t.indexOf('```') + 3);
const lines = body.split('\n');
console.log('=== latest.log 总行数:', lines.length, '===');
console.log(lines.slice(-8).join('\n'));

// 试几个可能的 hs_err 位置
for (const f of ['hs_err_pid.log', 'hs_err_pid1.log', 'logs/hs_err_pid.log']) {
  const rr = await p.call('read_server_file', { server_id: 4, file_path: f });
  const ok = !/失败|不存在|not found|error/i.test(String(rr.text).slice(0, 60));
  console.log(`  ${f} → ${ok ? '★存在' : '没有'}`);
}
