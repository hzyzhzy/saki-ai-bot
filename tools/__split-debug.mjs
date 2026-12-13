// 手动跑一遍合并逻辑，确认逻辑本身对不对（对照 splitForSend 的实测结果）
import { Bot } from '../src/bot.js';

const body = '什么 GregTech Leisure、All The Mods 9、\n香草纪元、FTB Skies 2 那些，名字都挂在那儿，就是没开';

const paras0 = body.split(/\n+/).map((s) => s.trim()).filter(Boolean);
const paras = [];
for (const p of paras0) {
  const prev = paras[paras.length - 1];
  const hit = !!(prev && /、$/.test(prev));
  console.log(`  段「${p.slice(0, 24)}」… prev=${prev ? JSON.stringify(prev.slice(-3)) : 'null'} 顿号=${hit}`);
  if (hit) paras[paras.length - 1] = prev + p;
  else paras.push(p);
}
console.log('\n手动逻辑结果:', paras.length, '段 →', paras.map((p) => p.length));

const b = new Bot();
const r = b.splitForSend(body);
console.log('splitForSend 结果:', r.length, '条 →', r.map((p) => p.length));
