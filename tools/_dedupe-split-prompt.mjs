import fs from 'node:fs';

const p = 'personas/saki/prompt/lite.md';
let s = fs.readFileSync(p, 'utf8');
const nl = s.includes('\r\n') ? '\r\n' : '\n';

// ① 删掉与新规则重复的那条（碎嘴已在上面说过）
const dup = '- 单条十几二十个字、连着三四条地往外蹦 = 碎嘴，除非你在跟他玩"一句一条"玩梗' + nl;
if (s.includes(dup)) {
  s = s.replace(dup, '');
  console.log('✓ 删掉重复的那条（十几二十字连蹦 = 碎嘴）');
} else {
  console.log('⚠️ 没找到重复行（可能格式不同）');
}

// ② 老的「别把一句话拆成三段」跟"长文可以 2~3 段"打架 ⇒ 只留"别一大段不换气"
const oldLine = '⚠️ 别把一句话拆成三段（碎嘴）；也别 200 字一整段不换气（代码只能自己找句号切，切点不如你挑的）✗';
const newLine = '⚠️ 也别 200 字一整段不换气 —— 那时代码只能自己找句号切，切点不如你挑的 ✗';
if (s.includes(oldLine)) {
  s = s.replace(oldLine, newLine);
  console.log('✓ 老句已收敛（只留"别一大段不换气"）');
} else {
  console.log('⚠️ 老句没找到');
}

fs.writeFileSync(p, s, 'utf8');
const b = fs.readFileSync(p, 'utf8');
const lines = b.split(/\r?\n/);
const i = lines.findIndex((l) => l.includes('短话（一两句）'));
console.log('--- 结果 ---');
for (let k = i - 1; k <= i + 5; k++) if (lines[k] !== undefined) console.log((k + 1) + ': ' + lines[k]);
