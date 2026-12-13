import fs from 'node:fs';

const p = 'src/bot.js';
const lines = fs.readFileSync(p, 'utf8').split('\n');
const cr = lines[0].endsWith('\r') ? '\r' : '';

const anchor = '        st.startedAt = Date.now();';
const cnt = lines.filter((l) => l.replace(/\r$/, '') === anchor).length;
if (cnt !== 1) { console.log('✗ 锚点匹配', cnt, '处'); process.exit(1); }
const i = lines.findIndex((l) => l.replace(/\r$/, '') === anchor);

const add = [
  '        st.startedAt = Date.now();',
  '        /* ⚠️⚠️⚠️ 2026-12-07 加：**硬超时兜底**（第二次真事故，同一个病）——',
  '         *   现场（群 200000007）：17:49:22「拼提示词 248 ms（179657 字）」之后**再也没有任何日志**，',
  '         *   之后 17:49:39 / 17:49:44 / 17:51:31 的消息全成了「只有 [收到]」⇒ 卡死，用户在群里 @ 她没反应 ✗',
  '         *   12-05 那次自救只在 `dropIfSlowGenerating()` 里 ⇒ **只有"新消息进来"才会检查一次**，',
  '         *   而且必须等到那一刻已经超过 3 分钟；卡死后没人再说话就**永远不检查** ⇒ 永久静音 ✗✗',
  '         *   ⇒ 这里在**每轮开始生成时就挂一个定时器**：到时候还卡着就强制释放 ✓',
  '         *   ⚠️ 定时器 `unref()` —— 不能因为它让进程退不出去 ✓',
  '         *   ⚠️ 释放后原 Promise 可能还挂着，但 `st.running=false` 已经足够让后面的消息正常走 ✓ */',
  '        try {',
  '          clearTimeout(st._stuckTimer);',
  '          st._stuckTimer = setTimeout(() => {',
  '            try {',
  '              if (!st.running) return;',
  '              const ms = Date.now() - Number(st.startedAt ?? 0);',
  '              if (ms < 3 * 60 * 1000) return;',
  '              log.warn(',
  '                `[${bkey}] 这一轮已经卡了 ${Math.round(ms / 60000)} 分钟（不是慢，是死了）` +',
  '                  `⇒ **强制释放**，让后面的消息正常走（不再等它）`,',
  '              );',
  '              st.running = false;',
  '              st.startedAt = 0;',
  '              st.slowMode = false;',
  '              st.probing = false;',
  '              st._dropLogged = false;',
  '              st._generating = false;',
  '              if (Array.isArray(st.items)) st.items.length = 0;',
  '            } catch {}',
  '          }, 3 * 60 * 1000 + 5000);',
  '          st._stuckTimer.unref?.();',
  '        } catch {}',
].map((l) => l + cr);

lines.splice(i, 1, ...add);
fs.writeFileSync(p, lines.join('\n'), 'utf8');
console.log('✓ 已加硬超时定时器（第', i + 1, '行）');
