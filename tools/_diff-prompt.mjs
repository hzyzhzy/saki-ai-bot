/* 临时：比对两次提示词快照，找出**哪些段在变、在提示词的第几 %** ——
 *   缓存是**前缀**匹配，所以"靠前且在变"比"靠后在变"致命得多。
 *   用户要求：「需要先看前面有没有变化更频繁的库」。
 *   ⚠️ 只读分析，不改任何东西。用完删。 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const root = path.resolve(import.meta.dirname, '..');
const dir = path.join(root, 'logs');
const files = fs.readdirSync(dir).filter((f) => /^_prompt-.+\.last\.txt$/.test(f));

const md5 = (s) => createHash('md5').update(s).digest('hex').slice(0, 8);

/** 按 markdown 标题切段（没有标题的放第一段） */
function splitSections(t) {
  const parts = t.split(/\n(?=#{1,6} )/);
  return parts.map((body) => {
    const first = body.split('\n', 1)[0].replace(/^#+\s*/, '').trim().slice(0, 40) || '(无标题)';
    return { title: first, body };
  });
}

for (const f of files) {
  const gid = f.replace(/^_prompt-/, '').replace(/\.last\.txt$/, '');
  const prevP = path.join(dir, `_prompt-${gid}.prev.txt`);
  const lastP = path.join(dir, f);
  if (!fs.existsSync(prevP)) continue;
  const prev = fs.readFileSync(prevP, 'utf8');
  const last = fs.readFileSync(lastP, 'utf8');
  if (!prev || !last) continue;

  // 逐字符公共前缀（=缓存最多能命中多少）
  let i = 0;
  const n = Math.min(prev.length, last.length);
  while (i < n && prev[i] === last[i]) i++;
  const prefixPct = ((i / last.length) * 100).toFixed(1);

  const A = splitSections(prev);
  const B = splitSections(last);
  const mapA = new Map();
  for (const s of A) mapA.set(s.title, s.body);

  const changed = [];
  const added = [];
  let pos = 0;
  for (const s of B) {
    const startPct = ((pos / last.length) * 100).toFixed(1);
    pos += s.body.length + 1;
    const old = mapA.get(s.title);
    if (old === undefined) {
      added.push({ title: s.title, at: startPct, len: s.body.length });
      continue;
    }
    if (md5(old) !== md5(s.body)) {
      changed.push({
        title: s.title,
        at: Number(startPct),
        dLen: s.body.length - old.length,
        len: s.body.length,
      });
    }
    mapA.delete(s.title);
  }

  console.log(`\n=== ${gid} ｜ 公共前缀 ${prefixPct}% ｜ 段数 ${B.length}`);
  changed.sort((x, y) => x.at - y.at);
  if (changed.length) {
    console.log('  变化的段（按位置排序，"at"= 在提示词里的起始 %）：');
    for (const c of changed.slice(0, 12)) {
      console.log(
        `   · ${String(c.at).padStart(5)}%  ${c.title}  （${c.len} 字，变化 ${c.dLen >= 0 ? '+' : ''}${c.dLen}）`,
      );
    }
    if (changed.length > 12) console.log(`   …还有 ${changed.length - 12} 段`);
  } else {
    console.log('  （没有段变化）');
  }
  if (added.length) console.log('  新增段：' + added.map((a) => a.title).slice(0, 6).join(' / '));
  if (mapA.size) console.log('  消失段：' + [...mapA.keys()].slice(0, 6).join(' / '));
}
