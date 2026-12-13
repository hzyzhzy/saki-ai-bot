// 找每条关键行所属的方法
import fs from 'node:fs';
const lines = fs.readFileSync('src/bot.js', 'utf8').split('\n');
const isMethod = (s) => /^ {2}(async\s+)?[A-Za-z_$][\w$]*\s*\(/.test(s);
for (const target of [21783, 22027, 22134, 22122, 21805, 27132]) {
  for (let i = target - 1; i >= 0; i--) {
    if (isMethod(lines[i])) {
      console.log(`L${target} 属于 L${i} >> ${lines[i].trim().slice(0, 70)}`);
      break;
    }
  }
}
