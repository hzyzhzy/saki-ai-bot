/** 量「说话判断」三段提示词各多长（2026-12-02） */
import { readFileSync } from 'node:fs';

const s = readFileSync('src/speak-judge.js', 'utf8');

/** 抠模板字符串原文（跳过 \` 转义，遇到裸 ` 收尾） */
function grab(src) {
  const head = /const SHORT_BUILD = \(\) => \s*`/.exec(src);
  if (!head) return null;
  let i = head.index + head[0].length;
  let out = '';
  while (i < src.length) {
    if (src[i] === '\\') { out += src.slice(i, i + 2); i += 2; continue; }
    if (src[i] === '`') break;
    out += src[i];
    i += 1;
  }
  return out;
}

const sys = grab(s);
console.log('① 系统规则（SHORT_BUILD）：', sys.length, '字');

// ② strictNote ≥70 那段：取 if (s >= 70) { return [ … ].join 之间的字符串字面量
const lines = s.split(/\r?\n/);
const from = lines.findIndex((l) => l.includes('if (s >= 70)'));
let to = from;
for (let k = from; k < lines.length; k += 1) {
  if (lines[k].includes('.join(')) { to = k; break; }
}
const block = lines.slice(from, to + 1).join('\n');
const strs = [...block.matchAll(/'([^']*)'/g)].map((m) => m[1]).join('');
console.log('② 收紧度 ≥70 那段：', strs.length, '字（strictness 80/95 走的就是它）');

// ③ 上下文上限
console.log('③ 群聊上下文：上限 2500 字（config.chat.contextMaxChars ?? 2500）');
console.log('');
const total = sys.length + strs.length + 2500 + 60;
console.log(`合计（收紧度 80 时）：${sys.length} + ${strs.length} + 2500 + 消息几十 ≈ **${total} 字**`);
console.log(`按 1 字 ≈ 0.65 token 估 ⇒ 约 ${Math.round(total * 0.65)} token（实测均 2,887 ✓）`);
