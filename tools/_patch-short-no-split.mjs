import fs from 'node:fs';

const p = 'src/bot.js';
const lines = fs.readFileSync(p, 'utf8').split('\n');
const cr = lines[0].endsWith('\r') ? '\r' : '';

const anchor = '    const paras0 = body.split(/\\n+/).map((s) => s.trim()).filter(Boolean);';
const cnt = lines.filter((l) => l.replace(/\r$/, '') === anchor).length;
if (cnt !== 1) { console.log('✗ 锚点匹配', cnt, '处'); process.exit(1); }
const i = lines.findIndex((l) => l.replace(/\r$/, '') === anchor);

const add = [
  '    const paras0 = body.split(/\\n+/).map((s) => s.trim()).filter(Boolean);',
  '    /* ⚠️⚠️⚠️ 2026-12-07 加（用户：「**分句逻辑还是不对，又拆成太多段**」）——',
  '     *   现场：43 字被拆成 `23/20`、48 字拆成 `16/31`、57 字拆成 `14/42`，',
  '     *   群里连着看到六个气泡，一句话的气被切成两半 ⇒ 观感就是碎 ✗',
  '     *   ⇒ **60 字以内、而且她自己没换行** ⇒ 一条发完，不再按字数硬切 ✓',
  '     *     （她自己换了行 = 她想分几条发，那个意图照旧优先，所以只拦"单段"的情况）',
  '     *   ⚠️ 60 这个数不是拍脑袋：群里真人一句平均 10~24 字（`[说话特征]` 一直在打），',
  '     *     40~60 字本来就是"一口气说完的一句"，拆开反而像机器 ✗ */',
  '    if (paras0.length <= 1 && raw.length <= 60) return [raw];',
].map((l) => l + cr);

lines.splice(i, 1, ...add);
fs.writeFileSync(p, lines.join('\n'), 'utf8');
console.log('✓ 已加「60 字内不拆」（第', i + 1, '行）');
