// 验证跨轮去重：故意让它把同一个查询调两次
import { runPanelAgent } from '../src/mslx-agent.js';
import { config } from '../src/config.js';

const t0 = Date.now();
const r = await runPanelAgent({
  panelCfg: config.mslx,
  instruction: '查一下 示例服务器Server 现在谁在线。为了保险，请连续查两次同样的内容再回来告诉我',
  server: '示例服务器Server',
});
console.log('\n=== ok:', r.ok, '| 耗时', ((Date.now() - t0) / 1000).toFixed(1) + 's ===');
console.log('执行轨迹（看有没有"重复调用已跳过"）:');
for (const x of r.trace) {
  console.log(`  ${x.tool} ${x.ok ? '✓' : '✗'} ${x.note ? '[' + x.note + ']' : ''} args=${JSON.stringify(x.args ?? {})}`);
}
console.log('--- 它给的话 ---');
console.log(r.text);
