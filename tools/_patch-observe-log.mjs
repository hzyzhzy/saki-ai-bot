import fs from 'node:fs';

const p = 'src/observe.js';
const lines = fs.readFileSync(p, 'utf8').split('\n');
const cr = lines[0].endsWith('\r') ? '\r' : '';

const anchor = "          log.warn('[观察] 回复里没有「## 群 群号」标记 ⇒ **这一批退回逐群单跑**');";
const cnt = lines.filter((l) => l.replace(/\r$/, '') === anchor).length;
if (cnt !== 1) { console.log('✗ 锚点匹配', cnt, '处'); process.exit(1); }
const i = lines.findIndex((l) => l.replace(/\r$/, '') === anchor);

const add = [
  `          /* ⚠️ 2026-12-07 改（现场：用户问「几个群总结为什么全部拆节失败」）——`,
  `           *   同一秒的两行是「这一批调用失败：LLM 请求超时」+「回复里没有 ## 群 标记」，`,
  `           *   人一看会以为"模型拆不开"，实际是**模型一个字都没返回**（超时/限流）✗`,
  `           *   ⇒ 分开报：空回复说超时，有内容但没标记才说分节问题 ✓ */`,
  `          if (!String(rawAll ?? '').trim()) {`,
  `            log.warn('[观察] 这一批**模型一个字都没返回**（多半是超时 / 被限流）⇒ 退回逐群单跑');`,
  `          } else {`,
  `            log.warn('[观察] 模型返回了内容但没有「## 群 群号」分节标记 ⇒ 退回逐群单跑');`,
  `          }`,
].map((l) => l + cr);

lines.splice(i, 1, ...add);
fs.writeFileSync(p, lines.join('\n'), 'utf8');
console.log('✓ observe 拆节日志已分开报（L' + (i + 1) + '）');
