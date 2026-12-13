import fs from 'node:fs';
import path from 'node:path';

const p = path.join(process.env.LOCALAPPDATA, 'DeepSeekHarness', '.dsh', 'AGENTS.md');
let s = fs.readFileSync(p, 'utf8');
const nl = s.includes('\r\n') ? '\r\n' : '\n';

const target = '**用户原话**：' + nl + '> 「这个比例在很显眼的位置';
if (s.includes(target)) {
  s = s.replace(target, '## 🚫 不许拿「上下文快满了」当借口推掉活（2026-09-20 用户定）' + nl + nl + target);
  fs.writeFileSync(p, s, 'utf8');
  console.log('✓ 标题已补回');
} else {
  console.log('✗ 找不到插入点（可能已经补过）');
}

const b = fs.readFileSync(p, 'utf8');
const lines = b.split(/\r?\n/);
console.log('--- 结构检查（只看 # 标题行）---');
lines.forEach((l, i) => { if (/^##\s/.test(l)) console.log((i + 1) + ': ' + l.slice(0, 60)); });
console.log('字节', b.length, '| BOM?', Buffer.from(b).toString('hex').startsWith('efbbbf'));
