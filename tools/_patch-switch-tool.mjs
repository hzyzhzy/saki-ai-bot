import fs from 'node:fs';

const done = [];

/* ── ① bot.js：查梗 miss 的文案（本地没有 ≠ 没这个词，必须换联网） ── */
{
  const p = 'src/bot.js';
  let s = fs.readFileSync(p, 'utf8');
  const oldStr = [
    '          return (',
    '            `词库里没有「${q}」—— 就照实说你没听过这个词，别自己编一个解释 ✗` +',
    '            \'（也别顺口说"这是某某梗"）\'',
    '          );',
  ].join('\n');
  const newStr = [
    '          /* ⚠️⚠️ 2026-12-03 改（现场：他问「奥力给」是什么意思，查梗工具没命中',
    '           *   ⇒ 她回了「我这儿梗库里翻了一遍没有这条」，然后靠"印象"给了个解释 ✗）',
    '           *   原来这里教的是「就照实说你没听过」⇒ **等于教她拿"没查到"当终点** ✗',
    '           *   ⇒ 本地词库只是网络梗的静态快照：没收录 ≠ 没这个词，**必须换联网再查一次** ✓ */',
    '          return (',
    '            `词库里没有「${q}」—— ⚠️ 这只说明**本地词库**没收录，**不等于没这个词**。` +',
    '            \'⇒ 别停在这，换 `web_search` 搜一次（就搜这个词本身，必要时后面加「是什么意思」或「梗」）；\' +',
    '            \'搜到意思再照你自己的口气接 ✓ \' +',
    '            \'🚫 别用「我没听过 / 没这个词」收场（那是没查完就认输 —— 换一个工具还能查）\'',
    '          );',
  ].join('\n');
  const n = s.split(oldStr).length - 1;
  if (n !== 1) { console.log('✗ bot.js 查梗文案：匹配', n, '处'); }
  else {
    s = s.replace(oldStr, newStr);
    /* ── ② bot.js：提示词里加通用判据「查不到 ≠ 没有，换工具直到查到」 ── */
    const anchor = "        '- ⚠️ 搜的时候**只搜那个你不懂的说法**（必要时后面加「是什么意思」或「梗」），',";
    const cnt = s.split(anchor).length - 1;
    if (cnt !== 1) { console.log('✗ bot.js 提示词锚点：匹配', cnt, '处'); fs.writeFileSync(p, s, 'utf8'); }
    else {
      const add = [
        '        /* ⚠️⚠️ 2026-12-03 加（原话：「**如果查不到要换一个工具查直到查到**」）——',
        '         *   现场：查梗工具没命中，她就回「梗库里翻了一遍没有这条」然后靠印象说 ✗',
        '         *   ⇒ "一个工具没结果"被当成"这东西不存在"，全局都可能是这个病 ✓ */',
        "        '- ⚠️⚠️ **查不到 ≠ 没有**：一个工具没结果，就**换另一个工具继续查**——',",
        "        '  本地梗库没有 ⇒ 换 `web_search` 搜；搜到的材料对不上 ⇒ 换个说法/关键词再搜（不是换个话题）；',",
        "        '  🚫 只有**都试过**才说「没查到」，🚫 别拿「我没听过」当结论收场 ✓',",
      ].join('\n');
      s = s.replace(anchor, add + '\n' + anchor);
      fs.writeFileSync(p, s, 'utf8');
      done.push('bot.js（查梗文案 + 换工具判据）');
    }
  }
  if (done.length === 0) fs.writeFileSync(p, s, 'utf8');
  else if (!done.includes('bot.js（查梗文案 + 换工具判据）')) fs.writeFileSync(p, s, 'utf8');
}

/* ── ③ tools-fc.js：工具描述不再教"没查到就说没听过" ── */
{
  const p = 'src/tools-fc.js';
  let s = fs.readFileSync(p, 'utf8');
  const oldStr = "      '⚠️ 词库里没有就照实说你没听过，别编一个解释。',";
  const newStr = [
    "      '⚠️ 本地词库只是网络梗的静态快照：**没查到不代表没这个词** —— 换 web_search 再搜一次，',",
    "      '只有都查遍了才能说没查到。',",
  ].join('\n');
  const n = s.split(oldStr).length - 1;
  if (n !== 1) console.log('✗ tools-fc.js：匹配', n, '处');
  else {
    s = s.replace(oldStr, newStr);
    fs.writeFileSync(p, s, 'utf8');
    done.push('tools-fc.js（查梗工具描述）');
  }
}

/* ── ④ 三份 lite：同一节补一行 ── */
for (const f of ['personas/saki/prompt/lite.md', 'personas/<主人>/prompt/lite.md', 'personas/anon/prompt/lite.md']) {
  let s = fs.readFileSync(f, 'utf8');
  const lines = s.split('\n');
  const anchorRe = /搜明白了就\*\*把它接进回复里\*\* ✓/;
  const idx = lines.findIndex((l) => anchorRe.test(l));
  if (idx < 0) { console.log('✗ lite 锚点没找到:', f); continue; }
  const hasCr = lines[idx].endsWith('\r');
  const add = [
    '- 🚫 **查不到 ≠ 没有**：一个工具没结果就**换另一个再查**（本地梗库没有 ⇒ 换 `web_search`；',
    '  搜到的对不上 ⇒ 换关键词再搜）。🚫 只有都试过才说没查到，别拿"我没听过"收场 ✓',
  ].map((l) => (hasCr ? l + '\r' : l));
  const out = [...lines.slice(0, idx + 1), ...add, ...lines.slice(idx + 1)];
  fs.writeFileSync(f, out.join('\n'), 'utf8');
  done.push(f);
}

console.log('改完：', done.join(' / '));
