/**
 * B 方案：把 `_tailDyn` 里**20 处"按需才 push"**改成**固定槽位**（2026-12-03 用户：「要上去，20% 的未缓存也很贵」）。
 *
 * ## 问题
 *   实测同群两轮公共前缀已经到 **90.4%**（A 修好了知识库顺序），但命中率还是 60~80%。
 *   分歧点是这一行：
 *     a[183]: `## 👤 他这句话里提到的人，**群成员名单里有**`
 *     b[183]: `## ⚠️ 别清点对方做过什么（你没有这个数据）`
 *   ⇒ 上一轮那句提了群成员、这轮没提 ⇒ 这一段**时有时无** ⇒ 后面所有段**整体前移**。
 *
 *   `_tailDyn` 里这类"有才 push"共 **20 处**（另外 31 处是无条件的，本来就每轮都在）；
 *   只要有一处数量变化，后面几十段全错位 ⇒ 那 9.6% 的前缀永远吃不到。
 *
 * ## 改法
 *   ① 加 `_tailSlot(k, v)` + 固定顺序 `TAIL_SLOT_ORDER`
 *   ② 20 处 `if (x) _tailDyn.push(x)` → `_tailSlot('名字', x)`
 *   ③ 拼装时**按固定顺序把 20 个槽位都追加一遍**，没内容的给零宽空格 `\u200b`
 *      ⇒ 位置永远一致，前缀能一路吃下去
 *
 * ⚠️ 代价：20 个零宽空格 ≈ 20 token（可忽略），换来 1.5 万 token 的命中。
 */
const fs = require('node:fs');

const P = 'src/bot.js';
let s = fs.readFileSync(P, 'utf8');

if (s.includes('ALREADY_PATCHED_TAIL_SLOTS')) {
  console.log('已经打过补丁，跳过');
  process.exit(0);
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
fs.copyFileSync(P, P + '.bak-固定槽位-' + stamp);

/* ── ① 找 `_tailDyn = []` 声明处，在它后面加槽位基础设施 ── */
const declRe = /(const\s+_tailDyn\s*=\s*\[\s*\]\s*;?)/;
if (!declRe.test(s)) {
  console.error('❌ ① 没找到 _tailDyn 的声明');
  process.exit(1);
}
const SLOT_DECL = `

    /* ALREADY_PATCHED_TAIL_SLOTS —— 2026-12-03：**按需才 push 的段改成固定槽位**
     *   那 20 处一有内容才 push，没有就不 push ⇒ 后面几十段整体前移 ⇒ 前缀永远只吃到 90% ✗
     *   ⇒ 用固定 key 装起来，拼装时**按固定顺序全部输出一遍**（没内容的给零宽空格）✓ */
    const _tailSlots = new Map();
    const TAIL_SLOT_ORDER = [
      'solve',
      'where',
      'scene',
      'prop',
      'remind',
      'meal',
      'who',
      'meme',
      'web',
      'rh',
      'forward',
      's',
      'bdPower',
      'bdNote',
      'line',
      'onHand',
      'doneNote',
      'ledgerNote',
      'pwNote',
      'carry',
    ];
    const _tailSlot = (k, v) => {
      try {
        if (v) _tailSlots.set(k, v);
      } catch {}
    };`;

s = s.replace(declRe, (m) => m + SLOT_DECL);

/* ── ② 20 处条件 push → _tailSlot ── */
const MAP = [
  ["if (solveMode) _tailDyn.push('\\n' + SOLVE_GUIDE);", "_tailSlot('solve', '\\n' + SOLVE_GUIDE);"],
  ['if (whereHint) _tailDyn.push(whereHint);', "_tailSlot('where', whereHint);"],
  ['if (sceneHint) _tailDyn.push(sceneHint);', "_tailSlot('scene', sceneHint);"],
  ['if (propHint) _tailDyn.push(propHint);', "_tailSlot('prop', propHint);"],
  ['if (remindHint) _tailDyn.push(remindHint);', "_tailSlot('remind', remindHint);"],
  ['if (mealHint) _tailDyn.push(mealHint);', "_tailSlot('meal', mealHint);"],
  ['if (whoParts.length) _tailDyn.push(whoParts.join(\'\\n\\n\'));', "_tailSlot('who', whoParts.join('\\n\\n'));"],
  ['if (meme) _tailDyn.push(meme);', "_tailSlot('meme', meme);"],
  ['if (webSearch) _tailDyn.push(webSearch);', "_tailSlot('web', webSearch);"],
  ['if (rh) _tailDyn.push(rh);', "_tailSlot('rh', rh);"],
  ['if (forwardText) _tailDyn.push(forwardText);', "_tailSlot('forward', forwardText);"],
  ['if (s) _tailDyn.push(s);', "_tailSlot('s', s);"],
  ['if (bdPower) _tailDyn.push(bdPower);', "_tailSlot('bdPower', bdPower);"],
  ['if (bdNote) _tailDyn.push(bdNote);', "_tailSlot('bdNote', bdNote);"],
  ['if (line) _tailDyn.push(line);', "_tailSlot('line', line);"],
  ['if (onHand) _tailDyn.push(`\\n${onHand}`);', "_tailSlot('onHand', `\\n${onHand}`);"],
  ['if (doneNote) _tailDyn.push(`\\n${doneNote}`);', "_tailSlot('doneNote', `\\n${doneNote}`);"],
  ['if (ledgerNote) _tailDyn.push(`\\n${ledgerNote}`);', "_tailSlot('ledgerNote', `\\n${ledgerNote}`);"],
  ['if (pwNote) _tailDyn.push(pwNote);', "_tailSlot('pwNote', pwNote);"],
  ['if (carry) _tailDyn.push(carry);', "_tailSlot('carry', carry);"],
];

let hit = 0;
const missing = [];
for (const [from, to] of MAP) {
  if (s.includes(from)) {
    s = s.replace(from, to);
    hit += 1;
  } else {
    missing.push(from);
  }
}
console.log(`② 换了 ${hit}/${MAP.length} 处`);
if (missing.length) console.log('   没匹配到的：' + missing.join(' | '));

/* ── ③ 拼装时按固定顺序把 20 个槽位全输出（空位给零宽空格） ── */
const OLD3 = '      for (const p of _tailDyn) {';
if (!s.includes(OLD3)) {
  console.error('❌ ③ 没找到 _tailDyn 的拼装循环');
  process.exit(1);
}
const NEW3 = [
  '      /* ALREADY_PATCHED_TAIL_SLOTS：**20 个按需段按固定顺序全输出**，',
  '       *   没内容的给零宽空格 ⇒ 位置永远一致（代价 ~20 token，换 1.5 万 token 命中）✓ */',
  '      for (const _k of TAIL_SLOT_ORDER) {',
  "        _tailDyn.push(_tailSlots.get(_k) || '\\u200b');",
  '      }',
  '      for (const p of _tailDyn) {',
].join('\n');
s = s.replace(OLD3, NEW3);

fs.writeFileSync(P, s, 'utf8');
console.log('✅ 固定槽位改好');
console.log('   备份: ' + P + '.bak-固定槽位-' + stamp);
