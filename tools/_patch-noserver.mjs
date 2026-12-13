/**
 * 「发之前顺手过一下」加 ③：别把话硬拐到服务器上（2026-11-30 13:30）
 *
 * 用户贴的现场（昨天 19:59）：
 *   <主人>：@Saki 谁说站在光里的才算英雄        （陈奕迅《孤勇者》歌词）
 *   Saki：这话我熟啊，陈奕迅《孤勇者》那句     ← 这句很好 ✓
 *   Saki：怎么，你要往服务器身上套？          ← 硬拐到服务器 ✗
 *
 * 规则其实早就有（persona.md 第 9 行、三份 lite.md 第 22/256/315 行都写了），
 * 但**全量那条埋在 persona.md 开头**，在 16 万字提示词里权重最弱 ⇒ 补到末尾的自检里。
 */
import { readFileSync, writeFileSync } from 'node:fs';

const p = 'src/bot.js';
let s = readFileSync(p, 'utf8');

if (s.includes('非要扯到服务器')) {
  console.log('已经加过了，跳过');
  process.exit(0);
}

const anchor = "'   ⚠️ 他**在问事实**（在哪 / 多少钱 / 怎么弄）⇒ 就正常答，别缩成一句「还行」。',";
if (!s.includes(anchor)) {
  console.log('❌ 找不到锚点（③ 要加在 ② 后面）');
  process.exit(1);
}

const add = [
  anchor,
  "        '③ **这一句是不是非要扯到服务器 / 模组 / 进服上？**\\n' +",
  "        '   他聊的要是别的东西（歌词、番、吃的、别人的事、别的游戏）⇒ 就按**那个话题**接，' +",
  "        '别顺口拐到服务器上，也不用一副在值班的样子。他真问到服务器才答。\\n' +",
  "        '   ⚠️ 你身上挂着客服这层身份，但不等于每句都得回到工作上 ✗',",
].join('\n');

s = s.replace(anchor, add);
writeFileSync(p, s, 'utf8');
console.log('✅ 已加 ③');
