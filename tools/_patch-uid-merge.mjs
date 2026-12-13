/**
 * 群友按 **QQ 号** 认人：改了群名片也不再多出一条（2026-12-01 04:45）
 *
 * 用户问：「总结群友都是以群昵称开头，这样会不会导致同一个 QQ 号的信息合不到一起去」
 * ⇒ **会**。`parsePeople()` 返回的是 Map<昵称, facts>，`merge()` 也是按昵称 set/覆盖：
 *   · 同一个人改了群名片 ⇒ 新昵称 ⇒ 多一条，旧的还留着 ✗
 *   · 而且旧行的 `<!--u:QQ-->` 在解析前就被剥掉了 ⇒ 手里明明有号也用不上 ✗
 *
 * 修：解析旧行时**另记一份 `QQ → 昵称`**；模型给的新条目能反查到同一个号且名字不同 ⇒
 *   把旧名那条并进新名，**不新增**。
 */
import { readFileSync, writeFileSync } from 'node:fs';

const p = 'src/observe.js';
let s = readFileSync(p, 'utf8');

if (s.includes('oldUidToName')) {
  console.log('已经改过了，跳过');
  process.exit(0);
}

// ① 记 uid→旧昵称
const oldA = "    if (mode === 'p') peopleLines.push(t.replace(/<!--\\s*u:\\d+\\s*-->/g, '').trim());";
if (!s.includes(oldA)) {
  console.log('❌ 找不到 peopleLines.push 那行');
  process.exit(1);
}
const newA = [
  "    if (mode === 'p') {",
  '      /* ⚠️ 2026-12-01：顺手记下「这行是哪个 QQ」—— 后面认人要用（见下面合并处） */',
  "      const uidM = /<!--\\s*u:(\\d+)\\s*-->/.exec(t);",
  "      const cleanLine = t.replace(/<!--\\s*u:\\d+\\s*-->/g, '').trim();",
  '      peopleLines.push(cleanLine);',
  '      const nm0 = nameOf(cleanLine);',
  '      if (uidM && nm0) oldUidToName.set(uidM[1], nm0);',
  '    }',
].join('\n');
s = s.replace(oldA, newA);

// ② 声明那个 Map
const oldB = '  const peopleLines = [];';
if (!s.includes(oldB)) {
  console.log('❌ 找不到 peopleLines 声明');
  process.exit(1);
}
s = s.replace(oldB, oldB + '\n  /** QQ 号 → 旧昵称（只用来认人，不写进文件） */\n  const oldUidToName = new Map();');

// ③ 合并时先按号认人
const oldC = [
  '  const people = parsePeople(peopleLines);',
  '  for (const [name, facts] of parsePeople(parsed.people)) {',
  '    if (facts.length) people.set(name, facts);',
  '  }',
].join('\n');
if (!s.includes(oldC)) {
  console.log('❌ 找不到合并循环');
  process.exit(1);
}
const newC = [
  '  const people = parsePeople(peopleLines);',
  '  for (const [name, facts] of parsePeople(parsed.people)) {',
  '    if (!facts.length) continue;',
  '    /* ⚠️⚠️ 2026-12-01 加（用户：「总结群友都是以群昵称开头，同一个 QQ 号的信息会不会合不到一起去」）——',
  '     *   会。上面是 Map<昵称, facts> ⇒ **改个群名片就多一条**；而旧行的 `<!--u:QQ-->` 现在才用得上。',
  '     *   ⇒ 先用 QQ 号认人：新昵称能反查到旧条目里同一个号、且名字变了 ⇒ 把旧名那条并过来、旧名删掉 ✓',
  '     *   ⚠️ 反查不到（新群友 / people.json 没记）⇒ 还是按昵称走，不会误合 ✗ */',
  '    const uidNew =',
  '      peopleOf.uidOfName(name) || peopleOf.uidOfName(String(name).replace(/[（(].*?[）)]/g, \'\').trim());',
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
].join('\n');
s = s.replace(oldC, newC);

writeFileSync(p, s, 'utf8');
console.log('✅ 已改成按 QQ 号认人');
