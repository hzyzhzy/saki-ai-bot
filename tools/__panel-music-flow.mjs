// 验证子代理会不会自己走「搜歌」这条编排（只搜、不放）
import { runPanelAgent } from '../src/mslx-agent.js';
import { config } from '../src/config.js';

const t0 = Date.now();
const r = await runPanelAgent({
  panelCfg: config.mslx,
  instruction: '服务器上搜一下有没有「见证」这首歌，把搜到的告诉我',
  server: '示例服务器Server',
});
console.log('\n=== ok:', r.ok, '| 耗时', ((Date.now() - t0) / 1000).toFixed(1) + 's ===');
console.log('轨迹:');
for (const x of r.trace) console.log(`  ${x.tool} ${x.ok ? '✓' : '✗'} ${JSON.stringify(x.args ?? {})}`);
console.log('--- 它给的话 ---');
console.log(r.text);
