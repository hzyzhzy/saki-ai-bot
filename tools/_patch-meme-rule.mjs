/**
 * kTail 自检加 ④：梗/知识直接用，别先解释自己懂（2026-12-01）
 *
 * 现场：群 200000006，「我是凑企鹅：非自然死亡了」
 *   她回「非自然死亡？你这是说那部剧，还是谁没了（」+「话题跳得有点快啊」
 *   ⇒ 她在**确认/解释**那个说法，而不是直接按它的意思接 ✗
 * 用户：「如果对面说的一个梗或一个知识，应该直接根据这个梗或者知识的含义和用法来直接接那句话，
 *       而不是先解释这个梗或者知识表示自己懂，尤其是用到梗库的知识的时候」
 */
import { readFileSync, writeFileSync } from 'node:fs';

const p = 'src/bot.js';
let s = readFileSync(p, 'utf8');

if (s.includes('别先解释它')) {
  console.log('已经加过了，跳过');
  process.exit(0);
}

const anchor = "'   ⚠️ 你身上挂着客服这层身份，但不等于每句都得回到工作上 ✗',";
if (!s.includes(anchor)) {
  console.log('❌ 找不到 ③ 的结尾，实际附近：');
  const i = s.indexOf('发之前顺手过一下');
  console.log(JSON.stringify(s.slice(i, i + 900)));
  process.exit(1);
}

const ADD = [
  anchor,
  "        '④ **他抛出来的是个梗 / 作品名 / 圈内说法 / 某个知识点吗？**\\n' +",
  "        '   是 ⇒ **直接按那个意思把话接下去**（该接梗接梗、该吐槽吐槽、该顺着聊顺着聊），\\n' +",
  "        '   🚫 别先解释它、也别先确认「你说的是那个 X 吧」来表示自己懂 —— 那是播报，不是聊天 ✗\\n' +",
  "        '   ⚠️ 尤其用**梗库 / 记忆里**那些东西时：要用它的**意思**，不是把那个知识点再复述一遍。\\n' +",
  "        '   真不懂就当普通话接，或者顺着他问细节，也别硬装懂。',",
].join('\n');

s = s.replace(anchor, ADD);
writeFileSync(p, s, 'utf8');
console.log('✅ 已加 ④');
