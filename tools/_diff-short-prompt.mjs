/** 对比「桌面那份 md 里的规则」和代码里的 SHORT_BUILD，看用户加了什么（2026-12-01） */
import { readFileSync } from 'node:fs';

const md = readFileSync('E:\\Desktop\\说话判断-简版规则（本地lite用）.md', 'utf8');
// 取最后一个 ```text … ``` 块
const m = /```text\r?\n([\s\S]*?)\r?\n```/.exec(md);
if (!m) {
  console.log('❌ md 里找不到 text 代码块');
  process.exit(1);
}
const fromMd = m[1];

const s = readFileSync('src/speak-judge.js', 'utf8');
const si = s.indexOf('const SHORT_BUILD');
const bi = s.indexOf('const buildPrompt');
const seg = s.slice(si, bi);
// 抠出代码里的模板原文
const head = /const SHORT_BUILD = \(\) => \s*`/.exec(seg);
let i = head.index + head[0].length;
let code = '';
while (i < seg.length) {
  if (seg[i] === '\\') { code += seg.slice(i, i + 2); i += 2; continue; }
  if (seg[i] === '`') break;
  code += seg[i];
  i += 1;
}

console.log('代码里的简版：', code.length, '字');
console.log('桌面 md 里的：', fromMd.length, '字');
console.log('');

// 逐行 diff（简单版）
const a = code.split(/\r?\n/);
const b = fromMd.split(/\r?\n/);
const setA = new Set(a.map((x) => x.trim()));
const setB = new Set(b.map((x) => x.trim()));

const added = b.filter((x) => x.trim() && !setA.has(x.trim()));
const removed = a.filter((x) => x.trim() && !setB.has(x.trim()));

console.log(`=== md 里【新增】的行（${added.length}）===`);
added.forEach((x) => console.log('  + ' + x));
console.log('');
console.log(`=== md 里【删掉/改了】的行（${removed.length}）===`);
removed.forEach((x) => console.log('  - ' + x));
