/* 一次性：把两个号的 `chunking.maxSentenceChunks` 从 3 收到 2
 * （2026-12-03 用户：「这种非必要的情况下不要分那么多条，容易刷屏，
 *   除非那种需要或者故意玩梗想分条的」）
 * 跑法：node tools/__set-chunks.cjs
 */
const fs = require('node:fs');
const yaml = require('js-yaml');

const 目标 = ['accounts/10000002.yml', 'accounts/10000013.yml'];
for (const f of 目标) {
  let s = fs.readFileSync(f, 'utf8');
  const 前 = yaml.load(s).chunking?.maxSentenceChunks;
  if (前 === 2) {
    console.log(`${f}: 已经是 2，跳过`);
    continue;
  }
  /* ⚠️ 用**函数式替换**，别写 `'$12$2'` —— `$12` 会被当成"第 12 个捕获组"，
   *    组不存在时整段替换就废了（同一个坑刚在 PowerShell 的 `$1` 上踩过） */
  const 新 = s.replace(/(\n\s+maxSentenceChunks:\s*)3(\s*(?:#.*)?\n)/, (_m, a, b) => `${a}2${b}`);
  if (新 === s) {
    console.log(`❌ ${f}: 没匹配到 maxSentenceChunks: 3`);
    continue;
  }
  fs.writeFileSync(f, 新, 'utf8');
  const 后 = yaml.load(fs.readFileSync(f, 'utf8')).chunking?.maxSentenceChunks;
  console.log(`${f}: ${前} → ${后} ${后 === 2 ? '✅' : '❌'}`);
}
