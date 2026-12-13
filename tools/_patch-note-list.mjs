import fs from 'node:fs';

const p = 'src/bot.js';
let lines = fs.readFileSync(p, 'utf8').split('\n');
const cr = lines[0].endsWith('\r') ? '\r' : '';

/* ── ① 提炼提示词加「清单要抄全」 ── */
{
  const anchor = "                          '- 搜的是梗 / 黑话 ⇒ 直接给它的意思和用法',";
  const cnt = lines.filter((l) => l.replace(/\r$/, '') === anchor).length;
  if (cnt !== 1) { console.log('✗ 锚点①匹配', cnt, '处'); process.exit(1); }
  const i = lines.findIndex((l) => l.replace(/\r$/, '') === anchor);
  const add = [
    "                          /* ⚠️⚠️ 2026-12-07 加（现场 200000007）：N370 的笔记被压成",
    "                           *   「经衡阳、长沙、武昌、郑州…等站」—— 韶关东/源潭全丢了，",
    "                           *   下次她翻笔记就少了那几站，还得再搜一遍 ✗",
    "                           *   ⇒ 「40 字以内」那条**不适用于清单类数据** ✓ */",
    "                          '- ⚠️⚠️ **碰到清单类的东西必须抄全**（经停站 / 站点 / 时刻表 / 参数表 / 步骤 / 价格档位）：',",
    "                          '  这一类**不受 40 字限制**，按原文顺序完整抄（站名一个不落、时刻照原文）；',",
    "                          '  🚫 别用「等站」「等等」「…」省略 —— 省掉的那几个往往正是下次要用的 ✗',",
    "                          '- 同一件事搜到好几版 ⇒ 留**最详细**的那一版 ✓',",
  ].map((l) => l + cr);
  lines.splice(i + 1, 0, ...add);
  console.log('✓ ① 提炼提示词已加清单规则');
}

/* ── ② 输出额度：220 → 400 tokens（装得下一份时刻表） ── */
{
  const idx = lines.findIndex((l) => l.includes('maxTokens: 220,') && l.includes('timeoutMs: 15000') === false);
  const hit = lines.findIndex((l) => /maxTokens:\s*220,/.test(l));
  if (hit < 0) console.log('⚠️ ② 找不到 maxTokens: 220');
  else {
    lines[hit] = lines[hit].replace(/maxTokens:\s*220,/, 'maxTokens: 400,');
    console.log('✓ ② maxTokens 220 → 400（L' + (hit + 1) + '）');
  }
  void idx;
}

/* ── ③ 正文上限 300 → 420（清单抄全后别被截） ── */
{
  const hit = lines.findIndex((l) => l.includes("正文 = String(r1 || '').trim()"));
  if (hit < 0) console.log('⚠️ ③ 找不到正文赋值');
  else {
    const before = lines[hit];
    lines[hit] = lines[hit].replace(/\.slice\(0,\s*300\)/, '.slice(0, 420)');
    console.log(lines[hit] === before ? '⚠️ ③ 没替换成功' : '✓ ③ 正文上限 300 → 420');
  }
}

fs.writeFileSync(p, lines.join('\n'), 'utf8');
const b = fs.readFileSync(p);
console.log('BOM?', b[0] === 0xef, '| 字节', b.length);
