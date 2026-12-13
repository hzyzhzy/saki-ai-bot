import fs from 'node:fs';

const p = 'src/bot.js';
const lines = fs.readFileSync(p, 'utf8').split('\n');

/* 四处「查不到就说没有」：公告没公告 / 公告没读到 / 群文件没有 / 群文件没读到 */
const plan = [
  {
    match: "parts.push('【群公告】这个群没有公告。');",
    repl: [
      '          /* ⚠️ 2026-12-03：「**查不到 ≠ 没有**」对群公告同样成立 ——',
      '           *   "没公告"只说明公告栏空着，不等于群里没这条信息（群规/开服时间/整合包常在群文件里） */',
      '          parts.push(',
      "            '【群公告】这个群没有公告。' +",
      '              \'（⚠️ 这不等于"群里没这条信息"：换别的来源 —— 群文件 / 翻记忆 / web_search / 直接问他 ✓ ' +',
      '              \'别拿"没公告"当"不知道"）\',',
      '          );',
    ],
  },
  {
    match: "parts.push('【群公告】没读到（协议端没给）。');",
    repl: [
      '        parts.push(',
      "          '【群公告】没读到（协议端没给）。' +",
      '            \'（⚠️ 这**不等于**没有公告：换别的来源 —— 群文件 / 翻记忆 / web_search / 直接问他，\' +',
      '            \'🚫 别在这停下、也别拿"没读到"当"没有"）\',',
      '        );',
    ],
  },
  {
    match: "parts.push('【群文件】这个群根目录没看到文件。');",
    repl: [
      '          parts.push(',
      "            '【群文件】这个群根目录没看到文件。' +",
      '              \'（⚠️ 不等于没有：还能翻公告那份 / 翻记忆 / web_search / 直接问他 ✓）\',',
      '          );',
    ],
  },
  {
    match: "parts.push('【群文件】没读到（这个协议端可能不支持）。');",
    repl: [
      '        parts.push(\'【群文件】没读到（这个协议端可能不支持）。\');',
    ],
  },
];

let ok = 0;
for (const it of plan) {
  const cnt = lines.filter((l) => l.includes(it.match)).length;
  if (cnt !== 1) {
    console.log('✗ 匹配', cnt, '处：', it.match);
    continue;
  }
  const i = lines.findIndex((l) => l.includes(it.match));
  const hasCr = lines[i].endsWith('\r');
  const cr = hasCr ? '\r' : '';
  const repl = it.repl.map((l) => l + cr);
  lines.splice(i, 1, ...repl);
  ok += 1;
  console.log('✓ 改了第', i + 1, '行：', it.match.slice(0, 40));
}
if (ok) {
  fs.writeFileSync(p, lines.join('\n'), 'utf8');
  console.log('写入完成，共改', ok, '处');
} else {
  console.log('一处都没改');
}
