/**
 * 给「引用目标判定」补一条判据 —— v2（单行锚点，v1 的两行匹配没命中）。
 *
 * 现场：Anon 问「怎么切换呢」，<主人> 插「点下面」，她回「图上不写着嘛，点下面那排…」
 *   ⇒ 模型按老判据引了 <主人> 的「点下面」（自洽），但群里看着像她在跟 <主人> 自说自话。
 *
 * 决策权**还是在模型**（它照样自己挑编号），这里只补一条情况说明。
 */
const fs = require('node:fs');

const P = 'src/bot.js';
let s = fs.readFileSync(P, 'utf8');

if (s.includes('ALREADY_PATCHED_QUOTE_QA')) {
  console.log('已经打过补丁，跳过');
  process.exit(0);
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
fs.copyFileSync(P, P + '.bak-引用判据2-' + stamp);

/* 单行锚点：只认「看不出她在回哪条」这一行，在它前面插新判据 */
const OLD = "'· 看不出她在回哪条、或者只是随口接一句 → 输出 0。";
if (!s.includes(OLD)) {
  console.error('❌ 没匹配到单行锚点');
  process.exit(1);
}

const NEW = [
  "/* ALREADY_PATCHED_QUOTE_QA — 2026-12-02 加（用户：「引用哪条消息要交给 bot 自己选择」→「加」）：",
  " *   现场：Anon 问「怎么切换呢」，<主人> 插一句「点下面」，她回「图上不写着嘛，点下面那排…」；",
  " *   按老判据她接了「点下面」就引了它 —— 自洽，但群里看着像在跟 <主人> 自说自话 ✗",
  " *   ⇒ 只补一条情况说明，**决策权还在模型**（它照样自己挑编号）✓ */",
  "'· **有人在问、另一个人先答了一句，她是在补充那个回答** → 优先引**那个问题**（群友本来就问的是那个问题；引别人的回答，群里看不出她在回谁）✗\\n' +",
  "        '· 看不出她在回哪条、或者只是随口接一句 → 输出 0。",
].join('\n');

/* 注意：OLD 前面有 `'...→ 输出 0。` 的开头引号，替换时保留结构 */
s = s.replace(OLD, NEW);
fs.writeFileSync(P, s, 'utf8');
console.log('✅ 引用判据补好（v2）');
console.log('   备份: ' + P + '.bak-引用判据2-' + stamp);
