import fs from 'node:fs';

/* ── bot.js ①：查梗 miss 文案（行级替换，三行） ── */
{
  const p = 'src/bot.js';
  let s = fs.readFileSync(p, 'utf8');
  const lines = s.split('\n');
  const i = lines.findIndex((l) => l.includes('就照实说你没听过这个词，别自己编一个解释'));
  if (i < 0) {
    console.log('✗ 查梗文案没找到');
  } else {
    const hasCr = lines[i].endsWith('\r');
    const cr = hasCr ? '\r' : '';
    /* i-1 = `return (`；i = 模板行；i+1 = 「（也别顺口说…）」行 */
    if (!lines[i - 1].includes('return (')) console.log('⚠️ 前一行不是 return (：', JSON.stringify(lines[i - 1]));
    const repl = [
      '          /* ⚠️⚠️ 2026-12-03 改（现场：他问「奥力给」是什么意思，查梗工具没命中',
      '           *   ⇒ 她回了「我这儿梗库里翻了一遍没有这条」，然后靠"印象"给了个解释 ✗）',
      '           *   原来这里教的是「就照实说你没听过」⇒ **等于教她拿"没查到"当终点** ✗',
      '           *   ⇒ 本地词库只是网络梗的静态快照：没收录 ≠ 没这个词，**必须换联网再查一次** ✓ */',
      '          return (',
      '            `词库里没有「${q}」—— ⚠️ 这只说明**本地词库**没收录，**不等于没这个词**。` +',
      '            \'⇒ 别停在这，换 `web_search` 搜一次（就搜这个词本身，必要时后面加「是什么意思」或「梗」）；\' +',
      '            \'搜到意思再照你自己的口气接 ✓ \' +',
      '            \'🚫 别用「我没听过 / 没这个词」收场（那是没查完就认输 —— 换一个工具还能查）\'',
    ].map((l) => l + cr);
    const out = [...lines.slice(0, i - 1), ...repl, ...lines.slice(i + 2)];
    fs.writeFileSync(p, out.join('\n'), 'utf8');
    console.log('✓ bot.js 查梗文案已改');
  }
}

/* ── bot.js ②：提示词加「查不到 ≠ 没有，换工具直到查到」 ── */
{
  const p = 'src/bot.js';
  let s = fs.readFileSync(p, 'utf8');
  const lines = s.split('\n');
  const anchorIdx = lines.findIndex((l) => l.includes('只搜那个你不懂的说法'));
  if (anchorIdx < 0) {
    console.log('✗ 提示词锚点没找到');
  } else {
    const cnt = lines.filter((l) => l.includes('只搜那个你不懂的说法')).length;
    if (cnt !== 1) {
      console.log('✗ 提示词锚点不唯一：', cnt);
    } else {
      const hasCr = lines[anchorIdx].endsWith('\r');
      const cr = hasCr ? '\r' : '';
      const add = [
        '        /* ⚠️⚠️ 2026-12-03 加（原话：「**如果查不到要换一个工具查直到查到**」）——',
        '         *   现场：查梗工具没命中，她就回「梗库里翻了一遍没有这条」，然后靠印象说 ✗',
        '         *   ⇒ "一个工具没结果"被当成"这东西不存在"；这条要管的是**所有工具**，不只查梗 ✓ */',
        "        '- ⚠️⚠️ **查不到 ≠ 没有**：一个工具没结果，就**换另一个工具继续查** ——',",
        "        '  本地梗库没有 ⇒ 换 `web_search` 搜；搜到的材料对不上 ⇒ 换个说法再搜（⚠️ 不是换个话题）；',",
        '        \'  🚫 只有都试过才说「没查到」，🚫 别拿「我没听过」当结论收场 ✓\',',
      ].map((l) => l + cr);
      const out = [...lines.slice(0, anchorIdx), ...add, ...lines.slice(anchorIdx)];
      fs.writeFileSync(p, out.join('\n'), 'utf8');
      console.log('✓ bot.js 提示词判据已加（第', anchorIdx + 1, '行前）');
    }
  }
}
