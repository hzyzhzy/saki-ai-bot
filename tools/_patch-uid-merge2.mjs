/**
 * 群友按 **QQ 号** 认人（2026-12-01 04:50）—— 上一版正则没匹配 CRLF，这里全用 \r?\n
 */
import { readFileSync, writeFileSync } from 'node:fs';

const p = 'src/observe.js';
let s = readFileSync(p, 'utf8');

if (s.includes('oldUidToName')) {
  console.log('已经改过了，跳过');
  process.exit(0);
}

// ① 记 uid→旧昵称
const aRe = /    if \(mode === 'p'\) peopleLines\.push\(t\.replace\(\/<!--\\s\*u:\\d\+\\s\*-->/g, ''\)\.trim\(\)\);/;
if (!aRe.test(s)) {
  console.log('❌ ① 没找到');
  const i = s.indexOf('peopleLines.push');
  console.log(JSON.stringify(s.slice(i - 120, i + 80)));
  process.exit(1);
}
const A = [
  "    if (mode === 'p') {",
  '      /* ⚠️ 2026-12-01：顺手记下「这行是哪个 QQ」—— 后面认人要用（见下面合并处） */',
  "      const uidM = /<!--\\s*u:(\\d+)\\s*-->/.exec(t);",
  "      const cleanLine = t.replace(/<!--\\s*u:\\d+\\s*-->/g, '').trim();",
  '      peopleLines.push(cleanLine);',
  '      const nm0 = nameOf(cleanLine);',
  '      if (uidM && nm0) oldUidToName.set(uidM[1], nm0);',
  '    }',
].join('\r\n');
s = s.replace(aRe, A);

// ② 声明 Map
const bRe = /  const peopleLines = \[\];/;
if (!bRe.test(s)) {
  console.log('❌ ② 没找到');
  process.exit(1);
}
s = s.replace(bRe, '  const peopleLines = [];\r\n  /** QQ 号 → 旧昵称（只用来认人，不写进文件） */\r\n  const oldUidToName = new Map();');

// ③ 合并时先按号认人
const cRe = /  const people = parsePeople\(peopleLines\);\r?\n  for \(const \[name, facts\] of parsePeople\(parsed\.people\)\) \{\r?\n    if \(facts\.length\) people\.set\(name, facts\);\r?\n  \}/;
if (!cRe.test(s)) {
  console.log('❌ ③ 没找到');
  const i = s.indexOf('const people = parsePeople(peopleLines)');
  console.log(JSON.stringify(s.slice(i, i + 260)));
  process.exit(1);
}
const C = [
  '  const people = parsePeople(peopleLines);',
  '  for (const [name, facts] of parsePeople(parsed.people)) {',
  '    if (!facts.length) continue;',
  '    /* ⚠️⚠️ 2026-12-01 加（用户：「总结群友都是以群昵称开头，同一个 QQ 号的信息会不会合不到一起去」）——',
  '     *   会。上面是 Map<昵称, facts> ⇒ 改个群名片就多一条；而旧行的 `<!--u:QQ-->` 现在才用得上。',
  '     *   ⇒ 先用 QQ 号认人：新昵称能反查到旧条目里同一个号、且名字变了 ⇒ 旧名那条并过来、旧名删掉 ✓',
  '     *   ⚠️ 反查不到（新群友 / people.json 没记）⇒ 还是按昵称走，不会误合 ✗ */',
  '    const uidNew =',
  "      peopleOf.uidOfName(name) || peopleOf.uidOfName(String(name).replace(/[（(].*?[）)]/g, '').trim());",
  '    if (uidNew && oldUidToName.has(uidNew)) {',
  '      const oldName = oldUidToName.get(uidNew);',
  '      if (oldName && oldName !== name) {',
  '        const oldFacts = people.get(oldName) ?? [];',
  '        for (const f of oldFacts) {',
  '          if (f && !facts.some((x) => x.includes(f) || f.includes(x))) facts.push(f);',
  '        }',
  '        people.delete(oldName);',
  '        log.debug(`[观察] 群友认号：${oldName} → ${name}（同一个 QQ ${uidNew}，合并成一条）`);',
  '      }',
  '    }',
  '    people.set(name, facts);',
  '  }',
].join('\r\n');
s = s.replace(cRe, C);

writeFileSync(p, s, 'utf8');
console.log('✅ 三段都改好了');
