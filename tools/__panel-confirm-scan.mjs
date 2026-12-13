// 扫面板 53 个工具，看哪些操作明确写了"需要确认/挂起"
import { makePanel } from '../src/mslx-mcp.js';
import { config } from '../src/config.js';

const p = makePanel(config.mslx);
const tools = await p.tools();

const NEED = [];
const NO = [];
for (const t of tools) {
  const d = String(t.description ?? '');
  if (/确认|挂起|授权|二次|待处理|audit|confirm/i.test(d)) {
    const m = d.match(/.{0,30}(确认|挂起|授权|二次).{0,40}/);
    NEED.push({ name: t.name, why: m ? m[0].replace(/\s+/g, ' ') : d.slice(0, 80) });
  } else {
    NO.push(t.name);
  }
}

console.log('=== 说明里提到"确认/挂起"的工具（' + NEED.length + ' 个）===');
for (const x of NEED) console.log(`· ${x.name}\n    ${x.why}`);
console.log('\n=== 其余（' + NO.length + ' 个）没有这类说明 ===');
console.log(NO.join(', '));
