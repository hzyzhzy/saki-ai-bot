/* 诊断：提示词里"每一块"的边界在哪、哪一块变过
 * 跑法：node tools/__prompt-map.mjs [群号]
 */
import fs from 'node:fs';

const 群 = process.argv[2] || '200000009';
const f = `logs/_prompt-group${群}.last.txt`;
const t = fs.readFileSync(f, 'utf8');
console.log(`${f}：${t.length} 字\n`);

const 探 = [
  '已经在你手上的资料',
  '学到的',
  'learned',
  '搜索笔记',
  'device CS Astralis',
  '他的事（',
  '群友',
  '服务器（示例服务器）',
  '你对这个人的好感度',
  '【你最近做完的活】',
];
console.log('── 关键词第一次出现的位置 ──');
for (const k of 探) console.log(String(t.indexOf(k)).padStart(8), k);

console.log('\n── 所有 markdown 标题的位置（只看 5 万字之后）──');
const re = /^#{1,6} /gm;
let m;
let n = 0;
while ((m = re.exec(t)) !== null) {
  if (m.index < 50000) continue;
  const 行 = t.slice(m.index, m.index + 60).split('\n')[0];
  console.log(String(m.index).padStart(8), 行);
  if (++n >= 70) break;
}
