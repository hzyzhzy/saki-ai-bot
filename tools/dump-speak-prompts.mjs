/**
 * 把「说话判断」的两份规则原文导到桌面（2026-12-01）
 *
 * 用户：「本地用的就是简化版啊。把简化版规则和全量规则放到桌面给我看一下」
 * ⇒ 用状态机抠出 `FULL_BUILD` / `SHORT_BUILD` 的模板字符串原文（含 `${…}` 占位符，原样保留），
 *   不动 speak-judge.js 一个字节（另一个会话正在改仓库，不给自己找麻烦）。
 */
import { readFileSync, writeFileSync } from 'node:fs';

const SRC = 'src/speak-judge.js';
const OUT = 'E:\\Desktop';
const s = readFileSync(SRC, 'utf8');

/** 从 `const NAME = () => \`` 开始，扫到配对的收尾反引号（跳过 \` 转义） */
function grabTemplate(name) {
  const head = new RegExp(`const ${name} = \\(\\) => \\s*\``);
  const m = head.exec(s);
  if (!m) return null;
  let i = m.index + m[0].length;
  let out = '';
  while (i < s.length) {
    const ch = s[i];
    if (ch === '\\') {
      out += s.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === '`') break;
    out += ch;
    i += 1;
  }
  return out;
}

const full = grabTemplate('FULL_BUILD');
const short = grabTemplate('SHORT_BUILD');
if (!full || !short) {
  console.log('❌ 抠不出来', { full: !!full, short: !!short });
  process.exit(1);
}

const stamp = new Date().toLocaleString('zh-CN');
const head = (title, note, body) =>
  [
    `# ${title}`,
    '',
    `> 导出时间：${stamp} ｜ 来源：\`src/speak-judge.js\``,
    `> 规则原文 **${body.length} 字**（含 \`\${…}\` 占位符 —— 那些是运行时按群/配置填进去的值，这里保留原样）`,
    '',
    note,
    '',
    '---',
    '',
    '```text',
    body,
    '```',
    '',
  ].join('\n');

writeFileSync(
  `${OUT}\\说话判断-全量规则（云端用）.md`,
  head(
    '说话判断 · 全量规则（FULL_BUILD）',
    '**什么时候用它**：当前主模型不是极简（不用 lite.md）时 —— 也就是现在**云端 deepseek-flash** 这条路。\n' +
      '一次判断约 **6,000 token**，今天判了 591 次 ≈ ¥2.08。',
    full,
  ),
  'utf8',
);

writeFileSync(
  `${OUT}\\说话判断-简版规则（本地lite用）.md`,
  head(
    '说话判断 · 简版规则（SHORT_BUILD）',
    '**什么时候用它**：`isLiteActive() === true` —— 也就是走**本地 4B + lite.md** 那条路时。\n' +
      '比全量短很多，判断质量也降一档；但本地跑一次几乎不花钱。',
    short,
  ),
  'utf8',
);

console.log(`✅ 已导出：`);
console.log(`   ${OUT}\\说话判断-全量规则（云端用）.md  （${full.length} 字）`);
console.log(`   ${OUT}\\说话判断-简版规则（本地lite用）.md（${short.length} 字）`);
