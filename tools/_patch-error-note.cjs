/**
 * 需求 ②：**上次失败的原因要留下来，催进度能查到**（2026-12-02 用户：「1，2」）。
 *
 * ## 现场
 *   <主人> 问「具体是什么报错」→ 她调 `催进度` → 返回「（这会儿手上没有在做的活）」
 *   → 她只能答「没有具体报错，就是那句话给我挡回来了，说请求太多」
 *
 * ## 真因
 *   `finishHist({ status:'failed', ... })`（agent-bridge.js:4020）**没存报错** ——
 *   失败那一刻 `tail`（stderr 里那条 Error + 前几行）是有的、也当场转述过一次，
 *   但**转头就丢**了 ⇒ 事后问就什么都没有 ✗
 *
 * ## 改法（不动发送逻辑，只加"存"和"查"）
 *   ① `finishHist` 那行加上 `errorNote: tail`
 *   ② `recentDoneNote()` 失败那条把 errorNote 带出来
 *   ③ 新增 `lastFailedNote(gid)`：最近 6 小时内**失败**的那条 + 它的 errorNote
 *   ④ `bot.js` 的 `催进度`：没在跑的活时，改成查 `lastFailedNote()`
 */
const fs = require('node:fs');

let n = 0;
const stamp = new Date().toISOString().replace(/[:.]/g, '-');

/* ══ A. agent-bridge.js ══ */
{
  const P = 'src/agent-bridge.js';
  let s = fs.readFileSync(P, 'utf8');
  if (s.includes('ALREADY_PATCHED_ERROR_NOTE')) {
    console.log('A 已打过，跳过');
  } else {
    fs.copyFileSync(P, P + '.bak-存报错-' + stamp);

    // ① 失败时把 tail 存进历史
    const OLD1 =
      "    finishHist({ status: 'failed', cost, sessionId: String(res.sessionId ?? '') });";
    if (!s.includes(OLD1)) {
      console.error('❌ A① 没匹配到失败收尾那行');
      process.exit(1);
    }
    s = s.replace(
      OLD1,
      [
        "    /* ALREADY_PATCHED_ERROR_NOTE — 2026-12-02：失败原因要**留下来**，",
        '     *   不然事后问「具体什么报错」只能干瞪眼（现场：她只能答「就是被挡回来了」）✗ */',
        "    finishHist({",
        "      status: 'failed',",
        "      cost,",
        "      sessionId: String(res.sessionId ?? ''),",
        "      errorNote: String(tail ?? '').slice(0, 600),",
        "    });",
      ].join('\n'),
    );
    n++;
  }

  // ② recentDoneNote 带出 errorNote
  const OLD2 =
    "    const st = label[String(t.status ?? '')] ?? String(t.status ?? '');\n" +
    "    return `· ${when}「${String(t.task ?? '').slice(0, 40)}」→ ${st}${arts ? `，东西是 ${arts}` : ''}`;";
  if (s.includes(OLD2)) {
    s = s.replace(
      OLD2,
      [
        "    const st = label[String(t.status ?? '')] ?? String(t.status ?? '');",
        "    /* ALREADY_PATCHED_ERROR_NOTE：失败的那条把原因带一句（不超过 80 字） */",
        "    const why = String(t.status ?? '') === 'failed' && t.errorNote ? `，原因是：${String(t.errorNote).replace(/\\s+/g, ' ').slice(0, 80)}` : '';",
        "    return `· ${when}「${String(t.task ?? '').slice(0, 40)}」→ ${st}${why}${arts ? `，东西是 ${arts}` : ''}`;",
      ].join('\n'),
    );
    n++;
  } else {
    console.log('⚠️ A② 没匹配到 recentDoneNote 的 return（跳过，不影响主功能）');
  }

  // ③ 新增 lastFailedNote()
  if (!s.includes('export function lastFailedNote')) {
    const anchor = 'export function recentDoneTask({';
    const i = s.indexOf(anchor);
    if (i < 0) {
      console.error('❌ A③ 没找到 recentDoneTask 锚点');
      process.exit(1);
    }
    const ADD = [
      '/**',
      ' * 最近一条**失败**的活 + 它的报错摘要（`催进度` 在"手上没有活"时用它）。',
      ' *',
      ' * ⚠️ 2026-12-02 加（用户：「如果上一次报错了，催进度可以获取到报错的详细情况」）——',
      ' *   原来 `催进度` 只查"正在跑的"（`runningNote`），没在跑就直接返回「手上没有在做的活」，',
      ' *   于是"上一单为什么没成"永远查不到 ✗',
      ' *',
      ' * @param {string} [gid] 只找这个群的（空 = 不限）',
      ' * @returns {string} 有就返回一段材料，没有返回空串',
      ' */',
      'export function lastFailedNote(gid = \'\', { withinMs = 6 * 3600 * 1000 } = {}) {',
      '  const now = Date.now();',
      '  const want = String(gid ?? \'\').trim();',
      '  const list = hist.tasks.filter(',
      '    (t) =>',
      '      t &&',
      '      String(t.status ?? \'\') === \'failed\' &&',
      '      t.endedAt &&',
      '      now - Number(t.endedAt) <= withinMs &&',
      '      (!want || String(t.gid ?? \'\') === want),',
      '  );',
      '  const t = list[list.length - 1];',
      '  if (!t) return \'\';',
      '  let when = \'\';',
      '  try {',
      '    when = new Date(Number(t.endedAt)).toLocaleString(\'zh-CN\', { hour12: false }).slice(0, 16);',
      '  } catch {}',
      '  const why = String(t.errorNote ?? \'\').replace(/\\s+/g, \' \').trim();',
      '  return [',
      '    \'【上次那个活没做成，原因在这】\',',
      '    `· ${when}：「${String(t.task ?? \'\').slice(0, 50)}」`,',
      '    why ? `· 卡在：${why.slice(0, 300)}` : \'· 那次跑完没有任何输出（连报错都没打印），不知道卡在哪\',',
      '    \'⚠️ 用你自己的话把这件事说清：说清没成、说清卡在哪一步；\',',
      '    \'把技术词、报错原文、文件路径、退出码全换成人话。🚫 别贴原文，也别假装做成了。\',',
      '  ].join(\'\\n\');',
      '}',
      '',
      '',
    ].join('\n');
    s = s.slice(0, i) + ADD + s.slice(i);
    n++;
  }

  fs.writeFileSync(P, s, 'utf8');
  console.log('✅ agent-bridge.js 改好');
}

/* ══ B. bot.js 的催进度 ══ */
{
  const P = 'src/bot.js';
  let s = fs.readFileSync(P, 'utf8');
  if (s.includes('ALREADY_PATCHED_QUOTE_QA_PROGRESS')) {
    console.log('B 已打过，跳过');
  } else {
    fs.copyFileSync(P, P + '.bak-催进度查报错-' + stamp);
    const OLD =
      "          if (!note) return '（这会儿手上没有在做的活）';";
    if (!s.includes(OLD)) {
      console.error('❌ B 没匹配到催进度的空分支');
      process.exit(1);
    }
    s = s.replace(
      OLD,
      [
        "          if (!note) {",
        "            /* ALREADY_PATCHED_QUOTE_QA_PROGRESS — 2026-12-02：没在跑的活时，",
        "             *   查**最近失败那一单的报错**（现场：他问「具体是什么报错」，",
        "             *   她只能答「就是被挡回来了」—— 因为失败原因当场就丢了）✗ */",
        "            let last = '';",
        "            try {",
        "              last = String(agentBridge.lastFailedNote(gid5) ?? '');",
        "            } catch {}",
        "            if (last) return last;",
        "            return '（这会儿手上没有在做的活，最近也没有失败的活）';",
        "          }",
      ].join('\n'),
    );
    fs.writeFileSync(P, s, 'utf8');
    n++;
    console.log('✅ bot.js 催进度改好');
  }
}

console.log('共改 ' + n + ' 处');
