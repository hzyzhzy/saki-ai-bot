// 自检：直连桥接能不能真的读到服务器
import { makeBridge } from '../src/mc-bridge.js';

const b = makeBridge({
  host: '203.0.113.10',
  port: 25580,
  token: '4db2fbc9595fbb24b386e323e50edfc6',
});

const p = await b.ping();
console.log('【ping】世界', p.world, '| 模组', p.modCount, '| 模式', p.mode);
for (const pl of p.players ?? []) {
  console.log(`  玩家 ${pl.name} (${pl.x.toFixed(1)}, ${pl.y.toFixed(1)}, ${pl.z.toFixed(1)})${pl.hand ? ' 手持 ' + pl.hand : ''}`);
}

const who = (p.players ?? []).find((x) => x.name === 'hzyzhzy') ?? (p.players ?? [])[0];
if (who) {
  const bx = Math.floor(who.x), bz = Math.floor(who.z);
  const st = await b.block(bx, Math.floor(who.y) - 1, bz, who.dim);
  console.log(`【读方块】${who.name} 脚下 (${bx}, ${Math.floor(who.y) - 1}, ${bz}) = ${st.block}`);
  const st2 = await b.block(bx, Math.floor(who.y), bz, who.dim);
  console.log(`【读方块】身体位置 = ${st2.block}`);
  const h = await b.height(bx - 8, bz - 8, bx + 8, bz + 8, 8, who.dim);
  const sample = (h.samples ?? h.columns ?? []).slice?.(0, 3) ?? h;
  console.log('【地形高度】', JSON.stringify(sample).slice(0, 300));
}
