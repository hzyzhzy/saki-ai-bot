// 测子代理：只读指令，看它会不会自己调对面板工具
import { runPanelAgent } from '../src/mslx-agent.js';
import { config } from '../src/config.js';

const t0 = Date.now();
const r = await runPanelAgent({
  panelCfg: config.mslx,
  instruction: '看看现在哪几台服在跑，都是什么',
});
console.log('\n=== ok:', r.ok, '| 耗时', ((Date.now() - t0) / 1000).toFixed(1) + 's ===');
console.log('面板调用记录:', JSON.stringify(r.trace.map((x) => ({ tool: x.tool, ok: x.ok }))));
console.log('--- 它给的话 ---');
console.log(r.text);
