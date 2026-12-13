import fs from 'node:fs';

const p = 'src/tools-fc.js';
const lines = fs.readFileSync(p, 'utf8').split('\n');
const cr = lines[0].endsWith('\r') ? '\r' : '';

const anchor = "      '⚠️ 一眼就懂的、闲聊、情绪话、算得出来的 ⇒ 别搜。',";
const cnt = lines.filter((l) => l.replace(/\r$/, '') === anchor).length;
if (cnt !== 1) { console.log('✗ 锚点匹配', cnt, '处'); process.exit(1); }
const i = lines.findIndex((l) => l.replace(/\r$/, '') === anchor);

const add = [
  `      /* ⚠️ 2026-12-07 加（现场 200000007：「你 N370 比 V1008 晚发三十多分钟」——`,
  `       *   她思考里明明写了两组检索词（N370 的停站 / V1008 的停站），`,
  `       *   实际只调了**一次**「N370次列车 停靠站 时刻表」；第二轮她自己还写着`,
  `       *   「可 V1008 的停站我这儿没查到啊」，然后**把这个当结论直接回出去了** ✗`,
  `       *   ⇒ 系统本来就允许一轮里连查好几次（while toolRounds < 3），她只是没再调 ✓ */`,
  `      '⭐ **要查的东西不止一个（两个车次 / 两个型号 / 两个人 / 前后两件事），就接着查**：' +`,
  `      '第一批结果回来之后，哪一样还没查到 ⇒ **再调一次这个工具**，别只查第一个就回话。' +`,
  `      '🚫 别把「我这儿没查到」直接当结论递出去 —— 那和没查是一样的 ✗ ' +`,
  `      '（一轮里能连着查好几次，不用怕麻烦）',`,
].map((l) => l + cr);

lines.splice(i, 1, ...add);
fs.writeFileSync(p, lines.join('\n'), 'utf8');
console.log('✓ 已加「不止一个就接着查」（第', i + 1, '行）');
