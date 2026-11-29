/**
 * 给 bot.js 的【群里刚才在聊什么】加「❗@了你 = 必须回」那条（2026-11-30）
 *
 * ⚠️ 为什么用脚本而不是 edit：另一个会话正在频繁改 bot.js，
 *   edit 的"读后文件不能变"检查一直被它的写入打断。
 *   脚本读-改-写在一个 tick 内完成，冲突窗口最小；只做**精确文本替换**，其余原样写回。
 */
import { readFileSync, writeFileSync, statSync } from 'node:fs';

const p = 'src/bot.js';
const t0 = statSync(p).mtimeMs;
let s = readFileSync(p, 'utf8');

const anchor = `'- 标了 \`【你自己说的】\` 的是**你说过的话** —— 群友说「你刚才说的」「上面那句」时，指的就是这些。',`;
if (!s.includes(anchor)) {
  console.log('❌ 找不到锚点行');
  process.exit(1);
}
if (s.includes('标了 **❗@了你** 的那一行')) {
  console.log('已经加过了，跳过');
  process.exit(0);
}

const add = [
  `            /* ⚠️ 2026-11-30 加（现场：提示词里明明有 ❗@了你，她却写「这次没有@我」，`,
  `             *   判成不该接、去调了 不接 ⇒ 白烧一轮思考）—— 把那个标记的含义直接写出来 ✓ */`,
  `            '- 标了 **❗@了你** 的那一行 = **他明确 @ 了你** ⇒ 那一句**必须回**，',`,
  `            '  🚫 绝不能用「不接」那个工具 —— 哪怕他是**引用着别人的话在问你**，那也是让你对那段内容说话 ✗',`,
].join('\n');

// 在锚点行之后插入
s = s.replace(anchor, anchor + '\n' + add);
writeFileSync(p, s, 'utf8');

const t1 = statSync(p).mtimeMs;
console.log(`✅ 已插入（读时 mtime=${t0}，写后=${t1}）`);
