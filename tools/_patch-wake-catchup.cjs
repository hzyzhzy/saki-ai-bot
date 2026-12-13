/**
 * 修「电脑休眠醒来后，漏掉的消息不补」（2026-12-02 用户报的）。
 *
 * ## 现场
 *   21:28 电脑休眠 → 23:12 醒来（1 小时 44 分）。
 *   Anon 22:02 那句「这牛魔什么垃圾」**从头到尾没有被处理**：
 *   进程没崩、醒来后 WS 也通、后续消息正常收 —— 但**那一条就这么没了**。
 *
 * ## 两个原因（都在 `catchUpMissed()` 里）
 *   ① `if (!onDemand && this.catchUpDone) return 0;` —— **每个进程只补一次**。
 *      醒来时还是同一个进程 ⇒ `catchUpDone` 早就是 true ⇒ **永远不再补** ✗
 *   ② `const WINDOW_MS = 10 * 60 * 1000;` —— **只补 10 分钟内**的。
 *      睡 1h44m，那条早超窗 ⇒ 就算解锁也补不回来 ✗
 *
 * ## 改法（心跳里挂一个"睡醒了"检测）
 *   心跳本来就每 `HB_MS` 跑一次。比较**两次心跳的间隔**：
 *     · 正常 ⇒ 间隔 ≈ HB_MS
 *     · **超过 5 分钟** ⇒ 这段时间定时器根本没机会跑 ⇒ **电脑睡过** ⇒
 *       清掉 `catchUpDone`、记下睡了多久 ⇒ 让补看**按实际睡的时长**放宽窗口再补一次 ✓
 *   ⚠️ 只在"睡醒那一刻"补一次，不破坏原来"每进程只补一次"的设计 ✓
 */
const fs = require('node:fs');

const P = 'src/index.js';
let s = fs.readFileSync(P, 'utf8');

if (s.includes('ALREADY_PATCHED_WAKE_CATCHUP')) {
  console.log('已经打过补丁，跳过');
  process.exit(0);
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
fs.copyFileSync(P, P + '.bak-睡醒补看-' + stamp);
let n = 0;

/* ① 心跳里加"睡醒了"检测 */
const OLD1 = [
  '    hbTimer = setInterval(async () => {',
  "      if (hbBusy || ws.readyState !== WebSocket.OPEN) return;",
].join('\n');
if (!s.includes(OLD1)) {
  console.error('❌ ① 没匹配到心跳开头');
  process.exit(1);
}
const NEW1 = [
  '    hbTimer = setInterval(async () => {',
  '      /* ALREADY_PATCHED_WAKE_CATCHUP —— 2026-12-02：**电脑睡过就重新补一次**',
  '       *   现场：21:28 休眠 → 23:12 醒，中间 1h44m，期间漏的消息一条都没补回来',
  '       *   （`catchUpDone` 每进程只补一次 + 窗口只有 10 分钟）✗',
  '       *   ⇒ 心跳本该每 HB_MS 跑一次；间隔超过 5 分钟 = 定时器被冻住过 = 电脑睡了。',
  '       *     这时清掉 `catchUpDone`、把睡时时长记在 `bot.__wakeGapMs`，让补看放宽窗口 ✓ */',
  '      {',
  '        const __now = Date.now();',
  '        const __gap = __now - (globalThis.__lastHbAt ?? __now);',
  '        globalThis.__lastHbAt = __now;',
  '        if (__gap > 5 * 60 * 1000) {',
  '          log.warn(',
  '            `[休眠] 心跳断了 ${Math.round(__gap / 60000)} 分钟（电脑睡过）⇒ 重新补看漏掉的消息`,',
  '          );',
  '          try {',
  '            bot.catchUpDone = false;',
  '            bot.__wakeGapMs = __gap;',
  '            bot.catchUpMissed({ onDemand: true }).catch(() => {});',
  '          } catch {}',
  '        }',
  '      }',
  "      if (hbBusy || ws.readyState !== WebSocket.OPEN) return;",
].join('\n');
s = s.replace(OLD1, NEW1);
n++;

fs.writeFileSync(P, s, 'utf8');
console.log('✅ index.js 心跳加了睡醒检测');

/* ② catchUpMissed 的窗口按睡时长放宽 */
{
  const B = 'src/bot.js';
  let b = fs.readFileSync(B, 'utf8');
  if (b.includes('ALREADY_PATCHED_WAKE_WINDOW')) {
    console.log('② 已打过，跳过');
  } else {
    fs.copyFileSync(B, B + '.bak-睡醒补看-' + stamp);
    const OLD2 = "    const WINDOW_MS = 10 * 60 * 1000; // 用户指定：只看 10 分钟内的";
    if (!b.includes(OLD2)) {
      console.error('❌ ② 没匹配到 WINDOW_MS');
      process.exit(1);
    }
    const NEW2 = [
      "    /* ALREADY_PATCHED_WAKE_WINDOW —— 2026-12-02：",
      "     *   平时还是 10 分钟（用户指定的）；但**电脑睡醒那一次**要按实际睡了多久放宽，",
      "     *   否则 1h44m 休眠漏掉的消息永远补不回来 ✗（上限 6 小时，别把昨天的一起捞） */",
      "    const __wakeGap = Number(this.__wakeGapMs ?? 0);",
      "    const WINDOW_MS = __wakeGap > 0",
      "      ? Math.min(6 * 3600 * 1000, __wakeGap + 60 * 1000)",
      "      : 10 * 60 * 1000;",
    ].join('\n');
    b = b.replace(OLD2, NEW2);
    /* 用的时候就清掉，别一直放宽 */
    const OLD3 = "    if (!onDemand && this.catchUpDone) return 0;";
    if (b.includes(OLD3)) {
      b = b.replace(
        OLD3,
        [
          "    if (!onDemand && this.catchUpDone) return 0;",
          "    /* ALREADY_PATCHED_WAKE_WINDOW：睡醒那次补完就把放宽的窗口清掉 */",
          "    if (this.__wakeGapMs) {",
          "      try {",
          "        this.__wakeGapMs = 0;",
          "      } catch {}",
          "    }",
        ].join('\n'),
      );
    }
    fs.writeFileSync(B, b, 'utf8');
    n++;
    console.log('✅ bot.js 补看窗口按睡时长放宽');
  }
}

console.log('共改 ' + n + ' 处');
