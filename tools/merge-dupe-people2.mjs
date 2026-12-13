/**
 * 修上一版的索引 bug 并补完剩下的组（2026-12-01）
 *
 * 上一版的问题（`merge-dupe-people.mjs --go`）：
 * ① 一次解析出 `sp.lines/from/to`，却在**同一个文件里多次替换** ⇒ 第二组起索引全错位，
 *    结果 4 组只成功 2 组（2802481658 / 2674962445 还是原样）✗
 * ② 真跑那段又算了一遍名字，用的是 QQ 昵称（浅墨 / diend / 梨梨丝）⇒ 群里叫不出来 ✗
 *
 * 这一版：**从后往前**按行号替换（不影响前面的索引），名字一律用群名片（去后缀出现最多的）。
 *
 * 用法：node tools/merge-dupe-people2.mjs [--go]   （不带 --go 只预览）
 */
import { readFileSync, writeFileSync, copyFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import * as peopleOf from '../src/people.js';
import { phrase } from '../src/llm.js';

const GO = process.argv.includes('--go');
const DIR = 'knowledge/groups';

const SYS = [
  '你在帮一个 QQ 机器人**整理**她对群友的印象。',
  '下面几行是**同一个人**（同一个 QQ 号）的记录 —— 因为改过群名片、或者分几次写，被拆成了好几条。',
  '把它们**合并成一条完整评价**。',
  '',
  '规矩：',
  '· **保留所有还在成立的细节**（爱好、说话风格、在意的点、怎么跟他打交道）',
  '· 重复的、被更新说法覆盖的 ⇒ 去掉，别两套并存',
  '· 🚫 **不要编**材料里没有的东西',
  '· 🚫 不要写「同一个人」「几条记录」这类说明文字',
  '· 只输出**那一行评价本身**（不要名字、不要前缀、不要引号、不要 Markdown）',
  '· 40~120 字',
].join('\n');

const baseOf = (n) => String(n).replace(/[（(].*?[）)]/g, '').trim();

/** 群名片：去掉「（再补）」后缀后出现最多的那个 */
function pickName(arr) {
  const cnt = new Map();
  for (const x of arr) {
    const b = baseOf(x.name);
    if (b) cnt.set(b, (cnt.get(b) || 0) + 1);
  }
  let name = '';
  let best = -1;
  for (const [b, c] of cnt) if (c >= best) { best = c; name = b; }
  return name || arr[0].name;
}

function parseLine(t) {
  const m = /<!--\s*u:(\d+)\s*-->/.exec(t);
  const clean = t.replace(/<!--\s*u:\d+\s*-->/g, '').trim();
  const mm = /^[-*·]?\s*(.{1,24}?)[：:]\s*([\s\S]+)$/.exec(clean);
  if (!mm) return null;
  return { uid: m ? m[1] : '', name: mm[1].replace(/\*\*/g, '').trim(), text: mm[2].trim() };
}

for (const f of readdirSync(DIR).filter((x) => x.endsWith('.md'))) {
  const path = join(DIR, f);
  const md = readFileSync(path, 'utf8');
  const lines = md.split(/\r?\n/);

  const gi = lines.findIndex((l) => /^###\s*群友/.test(l.trim()));
  if (gi < 0) continue;
  let gj = gi + 1;
  while (gj < lines.length && !/^#{2,3}\s/.test(lines[gj].trim())) gj += 1;

  // 群友段里，每个条目占的**行区间**（含紧随其后的续行）
  const items = [];
  for (let k = gi + 1; k < gj; k++) {
    const p = parseLine(lines[k]);
    if (!p) continue;
    let end = k;
    while (end + 1 < gj) {
      const t = lines[end + 1].trim();
      if (!t || /^[-*·]/.test(t) || /<!--\s*u:\d+/.test(t)) break;
      end += 1;
    }
    items.push({ ...p, start: k, end });
  }

  const groups = new Map();
  for (const it of items) {
    if (!it.uid) continue;
    if (!groups.has(it.uid)) groups.set(it.uid, []);
    groups.get(it.uid).push(it);
  }
  const dupes = [...groups.entries()].filter(([, arr]) => arr.length > 1);
  if (!dupes.length) continue;

  console.log(`\n=== ${f}：${dupes.length} 组`);
  for (const [uid, arr] of dupes) {
    const name = pickName(arr);
    console.log(`  QQ ${uid} ⇒ ${arr.length} 条（${arr.map((x) => x.name).join(' / ')}）→ 「${name}」`);
    if (!GO) continue;

    const material = arr.map((x, i) => `${i + 1}. 【${x.name}】${x.text}`).join('\n');
    let out = '';
    try {
      out = await phrase({
        system: SYS,
        user: `同一个 QQ ${uid}，群里的几种写法：\n\n${material}\n\n合并成一条：`,
        maxTokens: 400,
        timeoutMs: 30000,
      });
    } catch (e) {
      console.log(`    ⚠️ 调模型失败：${e.message}（跳过）`);
      continue;
    }
    let merged = String(out ?? '')
      .replace(/^\s*[-*·]\s*/, '')
      .replace(/^\s*[\s\S]{1,24}?[：:]\s*/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (merged.length < 6) {
      console.log(`    ⚠️ 结果太短：${JSON.stringify(merged)}（跳过）`);
      continue;
    }

    // **从后往前**替换（不影响前面的行号）
    const sorted = arr.slice().sort((a, b) => b.start - a.start);
    for (const it of sorted) {
      lines.splice(it.start, it.end - it.start + 1);
    }
    const first = arr.slice().sort((a, b) => a.start - b.start)[0];
    // 插回第一组原来的位置（前面的组已经删过了，所以用"删掉 first.start 之上删了多少行"来校正）
    let shift = 0;
    for (const it of arr) if (it !== first && it.start < first.start) shift += it.end - it.start + 1;
    lines.splice(first.start - shift, 0, `- ${name}：${merged} <!--u:${uid}-->`);
    console.log(`    ✅ 合成 1 条（${merged.slice(0, 36)}…）`);
  }

  if (GO) {
    const bak = `${path}.bak-合并重复群友2-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`;
    copyFileSync(path, bak);
    writeFileSync(path, lines.join('\n'), 'utf8');
    console.log(`  备份：${bak}`);
  }
}

if (!GO) console.log('\n（预览模式，没调模型、没写盘。要真跑加 --go）');
