/**
 * 清理群资料库里「同一个 QQ 被拆成好几条」的历史遗留（2026-12-01）
 *
 * 用户：「清，但是不是直接拼在后面，再调一次模型压缩成一条」
 * ⇒ 每条重复组**调一次模型**，把几条压成一条完整评价（不丢细节、不编新内容）。
 *
 * 用法：
 *   node tools/merge-dupe-people.mjs --dry     # 只列会合哪些（不调模型、不写盘）
 *   node tools/merge-dupe-people.mjs --go      # 真跑（调模型 + 写回，写前自动备份）
 */
import { readFileSync, writeFileSync, copyFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import * as peopleOf from '../src/people.js';
import { phrase } from '../src/llm.js';

const DRY = !process.argv.includes('--go');
const DIR = 'knowledge/groups';

/** 把一个群 md 的「群友」段拆成条目 */
function splitPeople(md) {
  const lines = md.split(/\r?\n/);
  const i = lines.findIndex((l) => /^###\s*群友/.test(l.trim()));
  if (i < 0) return null;
  let j = i + 1;
  while (j < lines.length && !/^#{2,3}\s/.test(lines[j].trim())) j += 1;
  const body = lines.slice(i + 1, j);
  return { lines, from: i + 1, to: j, body };
}

/** 从一行里取 uid / 昵称 / 评价 */
function parse(line) {
  const t = line.trim();
  const m = /<!--\s*u:(\d+)\s*-->/.exec(t);
  const clean = t.replace(/<!--\s*u:\d+\s*-->/g, '').trim();
  const mm = /^[-*·]?\s*(.{1,24}?)[：:]\s*([\s\S]+)$/.exec(clean);
  if (!mm) return null;
  return { uid: m ? m[1] : '', name: mm[1].replace(/\*\*/g, '').trim(), text: mm[2].trim(), raw: line };
}

const SYS = [
  '你在帮一个 QQ 机器人**整理**她对群友的印象。',
  '下面几行是**同一个人**（同一个 QQ 号）的记录 —— 因为改过群名片、或者分几次写，被拆成了好几条。',
  '把它们**合并成一条完整评价**。',
  '',
  '规矩：',
  '· **保留所有还在成立的细节**（爱好、说话风格、在意的点、怎么跟他打交道）',
  '· 重复的、已经被更新的说法覆盖的 ⇒ 去掉，别两套并存',
  '· 🚫 **不要编**材料里没有的东西',
  '· 🚫 不要写「同一个人」「几条记录」这类说明文字',
  '· 只输出**那一行评价本身**（不要名字、不要前缀、不要引号、不要 Markdown）',
  '· 40~120 字',
].join('\n');

let total = 0;
const report = [];

for (const f of readdirSync(DIR).filter((x) => x.endsWith('.md'))) {
  const path = join(DIR, f);
  const md = readFileSync(path, 'utf8');
  const sp = splitPeople(md);
  if (!sp) continue;

  // 按 uid 分组（只认带 uid 的）
  const groups = new Map();
  sp.body.forEach((line, idx) => {
    const p = parse(line);
    if (!p || !p.uid) return;
    if (!groups.has(p.uid)) groups.set(p.uid, []);
    groups.get(p.uid).push({ ...p, idx });
  });

  const dupes = [...groups.entries()].filter(([, arr]) => arr.length > 1);
  if (!dupes.length) continue;

  for (const [uid, arr] of dupes) {
    const nick = peopleOf.nickOf(uid) || '';
    // 名字：优先用 people.json 里那个号的当前昵称；没有再取最长那条的名字
    /* ⚠️ 2026-12-01：名字用**群名片**（去掉「（再补）」这种后缀后出现最多的那个），
     *   不用 QQ 昵称 —— 群友认的是群里的名字，用 QQ 昵称她在群里叫不出来 ✗ */
    const baseOf = (n) => String(n).replace(/[（(].*?[）)]/g, '').trim();
    const cnt = new Map();
    for (const x of arr) {
      const b = baseOf(x.name);
      if (b) cnt.set(b, (cnt.get(b) || 0) + 1);
    }
    let name = '';
    let best = -1;
    for (const [b, c] of cnt) if (c >= best) { best = c; name = b; }
    if (!name) name = nick.trim() || arr[0].name;
    report.push({ file: f, uid, name, count: arr.length, names: arr.map((x) => x.name) });
    total += 1;
  }
}

console.log(`找到 ${total} 组重复（同一个 QQ 多条）：`);
for (const r of report) console.log(` · ${r.file} ｜ QQ ${r.uid} ⇒ ${r.count} 条：${r.names.join(' / ')} → 合成「${r.name}」`);

if (DRY) {
  console.log('\n（--dry：没调模型、没写盘。要真跑加 --go）');
  process.exit(0);
}

// ── 真跑 ──
console.log('\n开始逐组合并（每条调一次模型）…');
let changed = 0;
for (const f of readdirSync(DIR).filter((x) => x.endsWith('.md'))) {
  const path = join(DIR, f);
  let md = readFileSync(path, 'utf8');
  const sp = splitPeople(md);
  if (!sp) continue;

  const groups = new Map();
  sp.body.forEach((line, idx) => {
    const p = parse(line);
    if (!p || !p.uid) return;
    if (!groups.has(p.uid)) groups.set(p.uid, []);
    groups.get(p.uid).push({ ...p, idx });
  });

  let touched = false;
  for (const [uid, arr] of groups) {
    if (arr.length < 2) continue;
    const nick = peopleOf.nickOf(uid) || '';
    const name = nick.trim() || arr.slice().sort((a, b) => b.name.length - a.name.length)[0].name;

    const material = arr.map((x, k) => `${k + 1}. 【${x.name}】${x.text}`).join('\n');
    let out = '';
    try {
      out = await phrase({
        system: SYS,
        user: `同一个 QQ ${uid}，群里的几种写法：\n\n${material}\n\n合并成一条：`,
        maxTokens: 400,
        timeoutMs: 30000,
      });
    } catch (e) {
      console.log(`  ⚠️ ${f} QQ ${uid} 调模型失败：${e.message}（这条跳过）`);
      continue;
    }
    const merged = String(out ?? '')
      .replace(/^\s*[-*·]\s*/, '')
      .replace(/^[\s\S]{1,24}?[：:]\s*/, '') // 万一它带了名字前缀
      .replace(/\s+/g, ' ')
      .trim();
    if (merged.length < 6) {
      console.log(`  ⚠️ ${f} QQ ${uid} 合并结果太短，跳过：${JSON.stringify(merged)}`);
      continue;
    }

    // 把这几条（含可能跨行的续行）替换成一条
    const idxs = arr.map((x) => x.idx).sort((a, b) => a - b);
    // 收集每个条目占的行范围（含紧随其后、不是新条目的续行）
    const kill = new Set();
    for (const i of idxs) {
      kill.add(i);
      for (let k = i + 1; k < sp.body.length; k++) {
        const t = sp.body[k].trim();
        if (!t) break;
        if (/^[-*·]/.test(t) || /<!--\s*u:\d+/.test(t)) break;
        kill.add(k);
      }
    }
    const first = idxs[0];
    const newLine = `- ${name}：${merged} <!--u:${uid}-->`;
    const kept = [];
    sp.body.forEach((line, k) => {
      if (k === first) kept.push(newLine);
      else if (!kill.has(k)) kept.push(line);
    });

    const outLines = [...sp.lines.slice(0, sp.from), ...kept, ...sp.lines.slice(sp.to)];
    md = outLines.join('\n');
    touched = true;
    changed += 1;
    console.log(`  ✅ ${f} QQ ${uid}：${arr.length} 条 → 1 条（${name}）「${merged.slice(0, 40)}…」`);
  }

  if (touched) {
    const bak = `${path}.bak-合并重复群友-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`;
    copyFileSync(path, bak);
    writeFileSync(path, md, 'utf8');
    console.log(`  备份：${bak}`);
  }
}
console.log(`\n完成：合并 ${changed} 组`);
