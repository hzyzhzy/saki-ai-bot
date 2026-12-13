const fs = require('node:fs');
const P = 'src/bot.js';
let s = fs.readFileSync(P, 'utf8');

if (s.includes('attachFileIds: Array.isArray')) {
  console.log('已打过，跳过');
  process.exit(0);
}

// 只在「startRun 那个对象字面量」里插：related: true, 后面紧跟 })、且前面是 model: selectedModel...
const re =
  /(model: selectedModel\?\.name \?\? '',\r?\n)(\s*)(related: true,)(\r?\n\s*\}\)\s*\r?\n\s*\.catch\(\(e\) => log\.warn\(`\[工具\] 群里派活失败)/;
if (!re.test(s)) {
  console.error('❌ 正则没匹配到 startRun 那个对象');
  const i = s.indexOf('related: true,');
  console.error('   最近的 related: true, 上下文：');
  console.error(JSON.stringify(s.slice(i - 120, i + 120)));
  process.exit(1);
}

s = s.replace(
  re,
  (_m, head, ind, rel, tail) =>
    head +
    ind +
    rel +
    '\n' +
    ind +
    '/* ALREADY_PATCHED_ATTACH_IDS：把这次带的图（协议端 file id）交给它，\n' +
    ind +
    ' *   由 startRun 自己下载落地 —— 这条路上不能 await（会卡住她的回复）✓ */\n' +
    ind +
    'attachFileIds: Array.isArray(event?.imageFiles) ? event.imageFiles : [],' +
    tail,
);

fs.writeFileSync(P, s, 'utf8');
console.log('✅ bot.js 加了 attachFileIds');
