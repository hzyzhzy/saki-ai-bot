import fs from 'node:fs';

const p = 'src/bot.js';
const lines = fs.readFileSync(p, 'utf8').split('\n');
const cr = lines[0].endsWith('\r') ? '\r' : '';

/* 锚点：连续接话上限那道的 if */
const anchorRe = /^ {8}if \(chain >= maxChain && !calledMeHere\) \{/;
const idx = lines.findIndex((l) => anchorRe.test(l.replace(/\r$/, '')));
if (idx < 0) { console.log('✗ 找不到 maxChain 那道 if'); process.exit(1); }
console.log('maxChain 闸在 L' + (idx + 1));

const ins = [
  '        /* ⚠️⚠️ 2026-12-03 加**第三个口子：他就是在回我刚才那句话**（真现场）——',
  '         *   21:17:18 她问 <主人>「你，昨晚几点睡还没答我呢」；21:17:36 他回「比你早」（18 秒后），',
  '         *   结果被这道闸挡掉：「已经连续接了 2 次话（且不是刚才聊的人），这次不接了」✗',
  '         *   ⇒ 可他**就是刚才聊的那个人**（`lastBotReplyTo` 就是他）—— 中间有旁人插了两句，',
  '         *     那道"一对一断了"的判断就把他当成陌生人了 ⇒ 一问一答被切掉 ✗',
  '         *   ⇒ 判据只用**协议事实**：我上次回复的对象就是他、而且不超过 15 分钟 ⇒ 不算"接陌生人"，',
  '         *     `maxChain` 不拦（照样还要过 speak-judge，不是无脑接）✓',
  '         *   ⚠️ 自己再取一次 conv，别依赖上面隔了几百行的 `snap`（这道闸历史上漏过好几次）✓ */',
  '        const samePersonBack = (() => {',
  '          try {',
  '            const c = this.activeConv?.get(key);',
  '            if (!c) return false;',
  '            const uidNow = String(event?.user_id ?? \'\');',
  '            if (!uidNow || String(c.lastBotReplyTo ?? \'\') !== uidNow) return false;',
  '            const at = Number(c.lastBotReplyAt ?? 0);',
  '            return at > 0 && Date.now() - at <= 15 * 60 * 1000;',
  '          } catch {',
  '            return false;',
  '          }',
  '        })();',
  '        if (chain >= maxChain && !calledMeHere && !samePersonBack) {',
].map((l) => l + cr);

lines.splice(idx, 1, ...ins);

/* 日志补一句：让人一眼看出是被哪条挡的 */
const logIdx = lines.findIndex((l) =>
  l.includes('已经连续接了 ${chain} 次话（且不是刚才聊的人），这次不接了'),
);
if (logIdx >= 0) {
  lines[logIdx] = lines[logIdx].replace(
    '已经连续接了 ${chain} 次话（且不是刚才聊的人），这次不接了',
    '已经连续接了 ${chain} 次话，而且这条不是在回我刚才那句（lastBotReplyTo 不是他 / 超过 15 分钟）⇒ 这次不接了',
  );
  console.log('✓ 日志说明也改准了（L' + (logIdx + 1) + '）');
}

fs.writeFileSync(p, lines.join('\n'), 'utf8');
console.log('✓ 已加 third gate');
