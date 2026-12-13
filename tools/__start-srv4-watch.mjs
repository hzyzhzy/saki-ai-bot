// 直接启动 示例服务器Server，然后每 15 秒看一次日志，抓它死在哪一步
import { makePanel } from '../src/mslx-mcp.js';
import { config } from '../src/config.js';

const p = makePanel(config.mslx);
const ID = 4;

const lastLine = async () => {
  const r = await p.call('read_server_log', { server_id: ID, log_type: 'latest', tail_lines: 3 });
  const lines = String(r.text ?? '').split('\n').filter((l) => l.trim() && !l.startsWith('```') && !l.startsWith('[SUCCESS]'));
  return lines.slice(-1)[0] ?? '(空)';
};
const state = async () => {
  const r = await p.call('query_server_status', { server_id: ID });
  const m = /"status":"([^"]+)"/.exec(String(r.text ?? ''));
  return m ? m[1] : '?';
};

console.log('=== 启动前 ===');
console.log('状态:', await state());
console.log('日志:', (await lastLine()).slice(0, 120));

console.log('\n=== 发启动指令 ===');
const r = await p.call('control_server', { server_id: ID, action: 'start' }, 60000);
console.log(String(r.text).slice(0, 300));

console.log('\n=== 开始观察（每 15 秒，最多 20 次 = 5 分钟）===');
let prev = '';
let sameCount = 0;
for (let i = 1; i <= 20; i++) {
  await new Promise((res) => setTimeout(res, 15000));
  const st = await state();
  const ln = (await lastLine()).slice(0, 150);
  const moved = ln !== prev;
  sameCount = moved ? 0 : sameCount + 1;
  console.log(`[${i * 15}s] 状态=${st} | ${moved ? '有新日志' : '日志没动×' + sameCount}`);
  console.log(`        ${ln}`);
  if (st.includes('运行中') || st.includes('RUNNING')) { console.log('✅ 起来了'); break; }
  if (sameCount >= 3) { console.log('⛔ 日志连续 45 秒没动 ⇒ 认为卡死/退出，停止观察'); break; }
  prev = ln;
}
