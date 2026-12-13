/**
 * 验证：重新解析那份崩溃 zip，看 exceptions 是否干净、logBlock 顺序对不对。
 * 用法：node tools/_verify-mclog.mjs
 */
import { readFileSync } from 'node:fs';
import { extractTexts, parseLog, logBlock } from '../src/mc-log.js';

const ZIP = 'logs/_uploaded/1796129986971_错误报告-2026-12-1_20.59.14.zip';
const buf = readFileSync(ZIP);

const texts = extractTexts('错误报告-2026-12-1_20.59.14.zip', buf);
const files = Array.isArray(texts) ? texts : [texts];

let union = '';
for (const t of files) {
  const txt = typeof t === 'string' ? t : t?.text ?? '';
  union += '\n' + String(txt);
}

const parsed = parseLog(union);
console.log('=== 解析结果 ===');
console.log('行数:', parsed.lines);
console.log('stats:', JSON.stringify(parsed.stats));
console.log('exceptions 条数:', (parsed.exceptions || []).length);
for (const e of (parsed.exceptions || []).slice(0, 10)) {
  console.log('   ', e.type, '|', String(e.msg || '').slice(0, 70));
}
console.log('known:', JSON.stringify(parsed.known));

console.log('\n=== logBlock 前 40 行（看她实际会读到什么）===');
const block = logBlock(parsed);
console.log(String(block).split('\n').slice(0, 40).join('\n'));
