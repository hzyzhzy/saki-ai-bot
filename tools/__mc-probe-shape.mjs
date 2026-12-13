// 探端点返回结构（只读）
import { makeBridge } from '../src/mc-bridge.js';

const b = makeBridge({ host: '203.0.113.10', port: 25580, token: '4db2fbc9595fbb24b386e323e50edfc6' });
const keys = (o) => (o && typeof o === 'object' ? Object.keys(o) : typeof o);

const p = await b.ping();
const who = (p.players ?? [])[0];
const x = Math.floor(who.x), y = Math.floor(who.y), z = Math.floor(who.z);
console.log('玩家样本', who.name, x, y, z, who.dim);

try {
  const h = await b.height(x - 16, z - 16, x + 16, z + 16, 16, who.dim);
  console.log('\n/height keys =', keys(h), '| ok =', h.ok);
  const arr = h.samples ?? h.columns ?? h.data ?? h;
  console.log('  样本数组? ', Array.isArray(arr), Array.isArray(arr) ? arr.length + ' 条，首条 ' + JSON.stringify(arr[0]) : JSON.stringify(arr).slice(0, 200));
} catch (e) { console.log('/height 失败', e.message); }

try {
  const a = await b.area({ x1: x - 4, y1: y - 6, z1: z - 4, x2: x + 4, y2: y + 2, z2: z + 4, limit: 20, dim: who.dim });
  console.log('\n/area keys =', keys(a), '| ok =', a.ok);
  console.log('  ', JSON.stringify(a).slice(0, 420));
} catch (e) { console.log('/area 失败', e.message); }

try {
  const f = await b.find({ x, y, z, radius: 24, vRadius: 12, onlyMod: true, limit: 10, dim: who.dim });
  console.log('\n/find keys =', keys(f), '| ok =', f.ok, '| count =', f.count);
  console.log('  counts 前3 =', JSON.stringify(Object.entries(f.counts ?? {}).slice(0, 3)));
  console.log('  blocks 首条 =', JSON.stringify((f.blocks ?? [])[0]));
} catch (e) { console.log('/find 失败', e.message); }

try {
  const c = await b.chat(10);
  console.log('\n/chat keys =', keys(c), '| ok =', c.ok);
  console.log('  ', JSON.stringify(c).slice(0, 400));
} catch (e) { console.log('/chat 失败', e.message); }
