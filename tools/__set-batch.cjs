/* 给三个号加 observe.batchGroups: 4（默认 3 ⇒ 4 个群攒够时拆成 3+1，花两次钱）
 * ⚠️ 缩进各号可能不同（主号 observe 下面就是 2 空格）⇒ 从匹配到的 keepEvents 那行取缩进 */
const fs = require('node:fs');
const yaml = require('js-yaml');

for (const f of ['accounts/10000002.yml', 'accounts/10000013.yml', 'accounts/10000014.yml']) {
  let s = fs.readFileSync(f, 'utf8');
  if (/batchGroups/.test(s)) {
    console.log(f, '已有 batchGroups，跳过');
    continue;
  }
  if (!yaml.load(s).observe) {
    console.log(f, '没有 observe 节，跳过');
    continue;
  }
  const 新 = s.replace(/(\n(\s+)keepEvents: \d+\r?\n)/, (m0, m1, 缩) => {
    const 注释 = `${缩}batchGroups: 4               # 一批最多总结几个群（上限 4）—— 4 个群攒够时一次搞定，别拆成 3+1 花两次钱`;
    return m1 + 注释 + (m0.endsWith('\r\n') ? '\r\n' : '\n');
  });
  if (新 === s) {
    console.log(f, '❌ 没匹配到 keepEvents');
    continue;
  }
  fs.writeFileSync(f, 新, 'utf8');
  const 后 = yaml.load(fs.readFileSync(f, 'utf8')).observe;
  console.log(f, '→ batchGroups =', 后.batchGroups);
}
