import fs from 'node:fs';

const p = 'src/bot.js';
const lines = fs.readFileSync(p, 'utf8').split('\n');
const cr = lines[0].endsWith('\r') ? '\r' : '';

const anchor = '      if (!this.slowDropOn()) return false;';
const cnt = lines.filter((l) => l.replace(/\r$/, '') === anchor).length;
if (cnt !== 1) { console.log('✗ 锚点匹配', cnt, '处'); process.exit(1); }
const i = lines.findIndex((l) => l.replace(/\r$/, '') === anchor);

const add = [
  '      if (!this.slowDropOn()) return false;',
  '      /* ⚠️⚠️⚠️ 2026-12-05 加：**卡死自救**（真事故：群 200000009 静音 45 分钟）——',
  '       *   现场：15:41:11 进入慢模式之后，那个群**一条都不回了**，直到人工发现。',
  '       *   15:41:11 那条日志写着「这一轮已经生成了 0 秒」⇒ 那一轮刚开跑就**卡死**了',
  '       *   （请求 hang / `finally` 没跑到）⇒ `st.running` 永远为 true ⇒',
  '       *   之后每条消息都进"攒着"分支 → 攒到 3 条又被整批丢掉 → **永远等不到试探轮** ⇒ 死锁 ✗✗',
  '       *   ⇒ 这一轮已经卡了超过 `stuckMs`（3 分钟）就**当作它死了**：清 running / 解除慢模式 /',
  '       *     不再丢这条，让它正常触发新的一轮生成 ✓',
  '       *   ⚠️ 只在这一轮**远超正常耗时**时才动手，慢但活着的轮不受影响（正常一轮几秒到几十秒）✓ */',
  '      const stuckMs = 3 * 60 * 1000;',
  '      if (st?.startedAt && Date.now() - Number(st.startedAt) > stuckMs) {',
  '        const mins = Math.round((Date.now() - Number(st.startedAt)) / 60000);',
  '        log.warn(',
  '          `[${bkey}] 上一轮已经卡了 ${mins} 分钟（不是慢，是死了）⇒ 清掉它、解除慢模式，让新消息正常走`',
  '        );',
  '        st.running = false;',
  '        st.startedAt = 0;',
  '        st.slowMode = false;',
  '        st._dropLogged = false;',
  '        st._generating = false;',
  '        if (Array.isArray(st.items)) st.items.length = 0;',
  '        return false;',
  '      }',
].map((l) => l + cr);

lines.splice(i, 1, ...add);
fs.writeFileSync(p, lines.join('\n'), 'utf8');
console.log('✓ 已加卡死自救（第', i + 1, '行）');
