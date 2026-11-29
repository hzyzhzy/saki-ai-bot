#!/usr/bin/env node
/**
 * 给**已有的**笔记补上「记下来的日期 + 时效性」（一次性迁移脚本，可重复跑）。
 *
 * ## 为什么要补
 *
 * `memory-compact.js` 每周压一次，判据只能来自笔记自己写的东西。没有日期和时效时它只能猜：
 * 「观影会是 10 月 11 日」——今年？还算不算数？⇒ 要么不敢删（越压越多），要么删错 ✗
 *
 * ## 日期从哪来（**不猜**）
 *
 * `logs/learned-changelog.md` —— 每次新增 / 覆盖都会留一行，带**本地时间**。
 * 同一个标题出现多次（被覆盖过）取**最新**那条。
 *
 * ⚠️ 但现标题常常**不等于**当时的标题（`NOTE_SYS` 会改写 topic，还有「合并进已有那条」），
 * 所以要做三级匹配，按顺序取第一个命中的：
 *   ① 一模一样
 *   ② 一个是另一个的子串（「Axiom」vs「Axiom 可以自己加，还能拿来越权」）
 *   ③ 现标题前 6 个字出现在某条 changelog 标题里
 * 都查不到就**不写日期**（宁缺勿编），只写时效 —— 报告里会列出来。
 *
 * ## 时效从哪来
 *
 * 让模型按内容判一次（云端 `phrase`，一次调用判全部），只能填四档之一：
 * 长期 / 短期 / 一次性 / 待定。
 *
 * ⚠️ 用**编号**当键（`{"1":"长期"}`），不用标题当键 —— 实测模型会把键写成
 * 「标题：摘要」整串（`{"技术讨论：启动包来源…":"长期"}`）⇒ 按标题取一个都取不到 ✗
 *
 * 用法：
 *   node tools/stamp-notes.mjs --dry     # 只看会给什么，不写盘
 *   node tools/stamp-notes.mjs           # 真写（`write()` 会先备份）
 *   node tools/stamp-notes.mjs --account=10000014
 */

const argv = process.argv.slice(2);
const acc = (argv.find((a) => a.startsWith('--account=')) ?? '').split('=')[1] ?? '';
const dry = argv.includes('--dry') || argv.includes('--dry-run');
if (/^\d{5,12}$/.test(acc)) process.env.QQBOT_ACCOUNT = acc;

const { readFileSync } = await import('node:fs');
const { join } = await import('node:path');
const { ROOT, accountId } = await import('../src/config.js');
const { listEntries, rewriteEntries } = await import('../src/learned.js');
const { phrase } = await import('../src/llm.js');

/** 变更记录 → [{ title, day }]（按文件顺序，最早的在最后） */
function changelogRows() {
  const p = join(ROOT, 'logs', 'learned-changelog.md');
  let text = '';
  try {
    text = readFileSync(p, 'utf8');
  } catch (e) {
    console.log(`⚠️ 读不到变更记录（${e.message}）⇒ 所有条目都不带日期`);
    return [];
  }
  const rows = [];
  const re = /-\s*(\d{4}-\d{2}-\d{2})\s+\S+\s+\*\*(新增|覆盖)\*\*「(.+?)」/g;
  let m;
  while ((m = re.exec(text)) !== null) rows.push({ day: m[1], title: String(m[3]).trim() });
  return rows;
}

/** 逐级放宽匹配，取命中的最晚日期；查不到返回空串 */
function findDay(title, rows) {
  const t = String(title ?? '').trim();
  if (!t) return '';
  const tc = t.replace(/\s+/g, '');
  const norm = (x) => String(x ?? '').replace(/\s+/g, '');

  // ① 一模一样 / 互相包含（**去掉空格再比** —— 「Axiom 可以…」和「Axiom模组」只差空格）
  let hit = [];
  for (const r of rows) {
    const rc = norm(r.title);
    if (!rc) continue;
    if (rc === tc || rc.includes(tc) || tc.includes(rc)) hit.push(r.day);
  }
  if (hit.length) return hit.sort().pop();

  // ② 前 4 个字出现在某条 changelog 标题里（标题被 `makeNote` 改写过的老条目）
  //    ⚠️ 只在前一级完全没命中时才用 ——「服务器…」这种前缀太泛，乱配会配错日期
  if (tc.length >= 4) {
    const head = tc.slice(0, 4);
    for (const r of rows) {
      if (norm(r.title).includes(head)) hit.push(r.day);
    }
    if (hit.length) return hit.sort().pop();
  }
  return '';
}

const SHELF_SYS = [
  '你在给一批「长期记忆」标**时效**：每一条还能用多久。',
  '',
  '只能填这四个词之一：',
  '· 长期 = 一直有效（服务器规则、人的名字和身份、他的偏好和习惯、模组说明）',
  '· 短期 = 这阵子有效（本周的安排、最近的状态、临时的计划）',
  '· 一次性 = 只对某一个时间点有意义（某天要去考试、某晚几点上线、某次活动）',
  '· 待定 = 从内容看不出来',
  '',
  '只输出 JSON 对象：键是**序号**（就是每条前面的数字，原样照抄），值是这四个词之一。',
  '形如 {"1":"长期","2":"一次性"}。不要别的话、不要代码块。',
  '⚠️ 拿不准就填「待定」—— 标成「长期」会让它永远删不掉，比标错更糟。',
].join('\n');

function parseShelfMap(raw) {
  const s = String(raw ?? '');
  const i = s.indexOf('{');
  const j = s.lastIndexOf('}');
  if (i < 0 || j <= i) return {};
  let o;
  try {
    o = JSON.parse(s.slice(i, j + 1));
  } catch {
    return {};
  }
  const out = {};
  for (const [k, v] of Object.entries(o ?? {})) {
    const n = Number(String(k).replace(/\D/g, ''));
    const val = String(v).trim();
    if (Number.isFinite(n) && n >= 1 && ['长期', '短期', '一次性', '待定'].includes(val)) out[n] = val;
  }
  return out;
}

const entries = listEntries() ?? [];
if (!entries.length) {
  console.log('没有笔记，什么都不用做');
  process.exit(0);
}
const rows = changelogRows();
console.log(`账号：${accountId() || '（主号）'} ｜ 条目 ${entries.length} 条 ｜ 变更记录 ${rows.length} 行${dry ? ' ｜ dryRun（不写盘）' : ''}`);

// 已经带了元信息的就跳过（脚本可以重复跑）
const todo = entries.filter((e) => !/^\s*>.*记于/m.test(e.body) && !/^\s*>.*时效：/m.test(e.body));
if (!todo.length) {
  console.log('✅ 每条都已经有「记于 … ｜ 时效：…」了，不用再补');
  process.exit(0);
}

const ask = todo
  .map((e, i) => `${i + 1}. ${e.title}：${e.body.replace(/\s+/g, ' ').slice(0, 70)}`)
  .join('\n');

let raw = '';
try {
  raw = await phrase({
    system: SHELF_SYS,
    user: `共 ${todo.length} 条：\n${ask}`,
    maxTokens: 600,
    timeoutMs: 20000,
    temperature: 0,
  });
} catch (e) {
  console.log(`⚠️ 判时效失败（${e.message}）⇒ 只补日期、时效写「待定」`);
}
const shelves = parseShelfMap(raw);
if (raw && !Object.keys(shelves).length) {
  console.log(`⚠️ 时效判定的返回没解析出任何一条，原文：${String(raw).slice(0, 160)}`);
}

const stamped = entries.map((e) => {
  if (/^\s*>.*(记于|时效：)/m.test(e.body)) return e;
  const day = findDay(e.title, rows);
  const idx = todo.findIndex((x) => x.title === e.title);
  const shelf = shelves[idx + 1] ?? '待定';
  const metaLine = [day ? `记于 ${day}` : '', `时效：${shelf}`].filter(Boolean).join(' ｜ ');
  return { title: e.title, body: `${e.body}\n\n> ${metaLine}` };
});

console.log('\n将要写入的样子：');
for (const e of stamped) {
  const last = String(e.body).split('\n').filter(Boolean).pop();
  console.log(`  · ${e.title}\n      ${last}`);
}

if (dry) {
  console.log('\n（dryRun：没写盘）');
  process.exit(0);
}

const r = rewriteEntries(stamped);
if (!r.ok) {
  console.log(`\n⚠️ 没写成：${r.error}`);
  process.exitCode = 1;
} else {
  console.log(`\n✅ 已写入：${r.entries} 条，正文 ${r.before} 字 → ${r.after} 字`);
  const missing = stamped.filter((e) => !/记于 \d{4}-\d{2}-\d{2}/.test(e.body));
  if (missing.length) {
    console.log(`⚠️ 其中 ${missing.length} 条在变更记录里查不到日期（只写了时效）：`);
    for (const e of missing) console.log(`   · ${e.title}`);
  }
}
