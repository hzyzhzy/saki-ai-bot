const fs = require('node:fs');
const P = 'src/bot.js';
let s = fs.readFileSync(P, 'utf8');

// 上一版把清空写在了读取之前 —— WINDOW_MS 读到的是 0 ✗
const OLD = [
  '    if (!onDemand && this.catchUpDone) return 0;',
  '    /* ALREADY_PATCHED_WAKE_WINDOW：睡醒那次补完就把放宽的窗口清掉 */',
  '    if (this.__wakeGapMs) {',
  '      try {',
  '        this.__wakeGapMs = 0;',
  '      } catch {}',
  '    }',
].join('\n');

if (!s.includes(OLD)) {
  console.error('❌ 没匹配到清空那段');
  process.exit(1);
}
// 直接删掉清空逻辑：`catchUpDone` 已经保证每进程只补一次，`__wakeGapMs` 留着不会重复放宽
s = s.replace(OLD, '    if (!onDemand && this.catchUpDone) return 0;');
fs.writeFileSync(P, s, 'utf8');
console.log('✅ 删掉了过早的清空（WINDOW_MS 现在能读到睡时时长了）');
