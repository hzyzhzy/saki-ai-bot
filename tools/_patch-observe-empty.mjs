/**
 * observe.js 的 PROMPT：明确「留空就真的什么都不写」（2026-11-30 13:15）
 *
 * 现场：200000006.md 的「### 大事」下面第一行是「- （其余无值得新增的大事。）」——
 * 模型把"没有"写成了说明文字，被当成一条大事存进群资料库，她以后聊天会读到 ✗
 *
 * ⚠️ CRLF 文件 + 另一个会话在改 observe.js ⇒ 用脚本做精确替换，不用 edit。
 */
import { readFileSync, writeFileSync } from 'node:fs';

const p = 'src/observe.js';
let s = readFileSync(p, 'utf8');

const anchor = '- **没观察到变化就留空**（那一节下面什么都不写），**绝对不要为了凑数编**。';
if (!s.includes(anchor)) {
  console.log('❌ 找不到锚点');
  process.exit(1);
}
if (s.includes('留空就是真的什么都不写')) {
  console.log('已经加过了，跳过');
  process.exit(0);
}

const add = [
  '',
  '  🚫 **留空就是真的什么都不写** —— 别写「（其余无值得新增的大事。）」「无」「暂无可补充的」',
  '  这类说明文字（2026-11-30 真踩过：这句话被当成一条"大事"存进了群资料库，她以后聊天会读到它 ✗）。',
  '  那几节的标题照写，下面直接空着就行。',
].join('\n');

s = s.replace(anchor, anchor + add);
writeFileSync(p, s, 'utf8');
console.log('✅ 已加');
