// 验证：最后一轮强制出结论 + 兜底用真实结果
import { runPanelAgent } from '../src/mslx-agent.js';
import { config } from '../src/config.js';

const t0 = Date.now();
const r = await runPanelAgent({
  panelCfg: config.mslx,
  instruction: '看一下 示例服务器Server 现在的管理员（OP）名单都有谁',
  server: '示例服务器Server',
});
console.log('\n=== ok:', r.ok, '| 耗时', ((Date.now() - t0) / 1000).toFixed(1) + 's ===');
console.log('执行轨迹:');
for (const x of r.trace) console.log(`  ${x.tool} ${x.ok ? '✓' : '✗'} args=${JSON.stringify(x.args ?? {})}`);
console.log('--- 它给的话 ---');
console.log(r.text);
