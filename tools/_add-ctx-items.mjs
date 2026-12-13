/** 三个号都显式写上 speakJudge.contextMaxItems: 20（2026-12-02） */
import { readFileSync, writeFileSync } from 'node:fs';

const SUS = ['10000002', '10000013', '10000014'];
const LINE = '  contextMaxItems: 20   # 说话判断只看最近 20 条（满了丢最早的）；代码默认也是 20';

for (const q of SUS) {
  const p = `accounts/${q}.yml`;
  let s = readFileSync(p, 'utf8');
  if (s.includes('contextMaxItems')) {
    console.log(`${q}：已经有了`);
    continue;
  }
  const i = s.indexOf('speakJudge:');
  if (i < 0) {
    // 整段都没有：加在文件末尾
    const nl = s.includes('\r\n') ? '\r\n' : '\n';
    if (!s.endsWith(nl)) s += nl;
    s += `speakJudge:${nl}  enable: true${nl}${LINE}${nl}`;
    writeFileSync(p, s, 'utf8');
    console.log(`${q}：补了整段 speakJudge（含 contextMaxItems: 20）`);
    continue;
  }
  // 已有 speakJudge 段：插在 enable 那行之后
  const lines = s.split(/\r?\n/);
  const at = lines.findIndex((l, k) => k > 0 && /^speakJudge:/.test(l));
  let insertAt = at + 1;
  for (let k = at + 1; k < lines.length; k += 1) {
    if (/^\S/.test(lines[k])) break;
    insertAt = k + 1;
  }
  lines.splice(insertAt, 0, LINE);
  writeFileSync(p, lines.join('\n'), 'utf8');
  console.log(`${q}：speakJudge 段加了 contextMaxItems: 20`);
}
