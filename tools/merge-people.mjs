/* 把「同一个人在多群有多套画像」合并成**一份统一画像**（用模型合并），写回每个群。
 *
 * 跑法：
 *   node tools/merge-people.mjs              只预览（不改文件、不调模型）
 *   node tools/merge-people.mjs --dry-run    预览 + 调模型看合并效果（不写文件）
 *   node tools/merge-people.mjs --write      真合并并写回（先自动备份 .bak-merge）
 *
 * ⚠️ 用户要求（2026-12-04）：「一个人不准留两套，必须用模型合并」
 * ⚠️ 写回时**保留原格式**：自动区 `- 名字：描述 <!--u:QQ-->`、手写表格 `| **名字** | 描述 |`
 */
import fs from 'node:fs';
import { join } from 'node:path';

const 参数 = new Set(process.argv.slice(2));
const 写 = 参数.has('--write');
const 调模型 = 写 || 参数.has('--dry-run');

const dir = 'knowledge/groups';
const 自动 = /^\s*[-*]\s*([^：:\n]{1,30})[：:]\s*([^\n]*?)\s*<!--u:(\d+)-->/gm;
const 表格 = /^\|\s*\*\*([^*|\n]{1,30})\*\*\s*\|\s*([^|\n]{4,})\|/gm;
/* ⚠️ 2026-12-04 13:24：**还有第三种格式** —— `- Dr.Luminiflux：存在感不高…`（**没有 QQ 标记**）。
 *   实测漏了它 ⇒ 「Dr.Luminiflux」和「Luminiflux」被当成两个人 ✗
 *   ⚠️ 只在「群友」那个区块里认（`### 群友` / `## 二、群友`），否则会把"大事"里的列表也抓进来 ✗ */
const 无标记 = /^\s*[-*]\s*([^：:\n]{2,30})[：:]\s*(\S[^\n]{6,})$/gm;
/* ⚠️ 2026-12-04 13:30：排除"大事"区块里那种假名字（`11月28日下午：…`、`最近：…`、`这轮：…`）。
 *   实测误抓了 `11月28日下午` / `11月28日晚上` / `最近` / `11月下旬` 四个 ✗ */
const 假名 =
  /^(最近|今天|昨天|前天|这轮|上轮|目前|现在|之前|后来|\d{1,4}\s*月\s*(\d{1,2}\s*[日号]?|[上中下初]旬?)|\d{1,4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[:：]\d{2}|第?\s*\d+\s*[条轮次日]|\d{1,4}\s*年)/;
function 抽无标记(txt) {
  const out = [];
  /* 切出所有"群友"区块（到下一个同级或更高级标题为止） */
  const re = /^(#{2,3})\s*[^\n]*群友[^\n]*$/gm;
  const 标 = [...txt.matchAll(re)];
  for (let i = 0; i < 标.length; i++) {
    const 起 = 标[i].index + 标[i][0].length;
    const 止 = i + 1 < 标.length ? 标[i + 1].index : txt.length;
    const 块 = txt.slice(起, 止);
    for (const m of 块.matchAll(无标记)) {
      const d = m[2].trim();
      if (d.length < 8) continue;
      if (/<!--u:/.test(d)) continue; // 带标记的已由上面那条收走
      if (假名.test(m[1].trim())) continue; // 日期 / "最近" 这类不是人名
      out.push({ name: m[1].trim(), desc: d });
    }
  }
  return out;
}

/* 归一化：`Dr.Luminiflux` / `Luminiflux` / `LUMINIFLUX` 算同一个人 */
const 归一 = (n) =>
  String(n)
    .replace(/^[A-Za-z]{1,6}[.·、]\s*/, '')
    .replace(/[.\s·()（）]/g, '')
    .toLowerCase();

const 文件 = fs.readdirSync(dir).filter((f) => /^\d+\.md$/.test(f));
const 原文 = new Map();
for (const f of 文件) 原文.set(f, fs.readFileSync(join(dir, f), 'utf8'));

/* 收集：归一名 → [{ gid, name, desc, qq, kind }] */
const map = new Map();
for (const f of 文件) {
  const gid = f.replace(/\.md$/, '');
  const txt = 原文.get(f);
  for (const m of txt.matchAll(自动)) {
    const k = 归一(m[1]);
    if (!k) continue;
    (map.get(k) ?? map.set(k, []).get(k)).push({ gid, name: m[1].trim(), desc: m[2].replace(/<!--.*?-->/g, '').trim(), qq: m[3], kind: 'auto' });
  }
  for (const m of txt.matchAll(表格)) {
    if (m[1].trim() === '群友') continue;
    const k = 归一(m[1]);
    if (!k) continue;
    (map.get(k) ?? map.set(k, []).get(k)).push({ gid, name: m[1].trim(), desc: m[2].trim(), qq: '', kind: 'table' });
  }
  for (const x of 抽无标记(txt)) {
    const k = 归一(x.name);
    if (!k) continue;
    (map.get(k) ?? map.set(k, []).get(k)).push({ gid, name: x.name, desc: x.desc, qq: '', kind: 'plain' });
  }
}

/* 挑出"多群多套"的 */
const 目标 = [];
for (const [k, arr] of map) {
  const 群s = new Set(arr.map((x) => x.gid));
  if (群s.size < 2) continue;
  /* 内容基本相同的不必合并（去掉标点空格后比） */
  const 干 = new Set(arr.map((x) => x.desc.replace(/[\s，。；、．,.;:：()（）「」]/g, '').slice(0, 80)));
  if (干.size <= 1) continue;
  目标.push({ key: k, arr });
}

console.log(`发现 ${目标.length} 个人有多套画像\n`);
if (!目标.length) process.exit(0);

if (!调模型) {
  for (const t of 目标) {
    console.log(`=== ${t.arr[0].name}（${new Set(t.arr.map((x) => x.gid)).size} 群 / ${t.arr.length} 条）===`);
    for (const x of t.arr) console.log(`  [${x.gid}] ${x.desc.slice(0, 110)}`);
  }
  console.log('\n（只预览。加 --dry-run 看模型怎么合，加 --write 真写回）');
  process.exit(0);
}

const { phrase } = await import('../src/llm.js');

const 合并结果 = [];
for (const t of 目标) {
  const 名 = t.arr[0].name;
  const 名单 = t.arr.map((x, i) => `${i + 1}. （群${x.gid}）${x.desc}`).join('\n');
  const sys = [
    '你在合并「同一个人在不同 QQ 群里」的描述，输出**一份统一的人物画像**。',
    '要求：',
    '- 保留**所有不冲突的具体信息**（他做什么、说话风格、在意什么、跟谁熟、怎么打交道最省事）',
    '- 几份是**同一个人的不同侧面**（在 A 群话少、在 B 群活跃）⇒ 合并成「在不同场合适度不同」，别当成矛盾删掉',
    '- 🚫 不写群号、不写"这轮""上一轮"这种时间词、不写具体某天的某件事（那是流水账，不是画像）',
    '- 🚫 别评价、别用第二人称、别加"以上"这类总结语',
    '- **一段话，120~200 字**，用第三人称写这个人',
    '',
    `这个人叫：${名}`,
  ].join('\n');
  const user = `下面是各群里对他的描述：\n${名单}\n\n合并成一份。`;
  let 合 = '';
  try {
    合 = String(await phrase({ system: sys, user, maxTokens: 400, timeoutMs: 30000 }))
      .replace(/^["「『]|["」』]$/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 400);
  } catch (e) {
    console.log(`❌ ${名} 合并失败：${e.message}`);
    continue;
  }
  if (!合) continue;
  console.log(`\n=== ${名} ===`);
  console.log('合并后：' + 合);
  合并结果.push({ 名, 合, arr: t.arr });
}

if (!写) {
  console.log(`\n（dry-run：合了 ${合并结果.length} 个，没写文件）`);
  process.exit(0);
}

/* ── 写回：每个群里的那一行，换成一模一样的一份 ── */
let 改了 = 0;
const 备份后缀 = '.bak-merge';
for (const { 合, arr } of 合并结果) {
  for (const gid of new Set(arr.map((x) => x.gid))) {
    const f = `${gid}.md`;
    let txt = 原文.get(f);
    if (txt === undefined) continue;
    const 本群 = arr.filter((x) => x.gid === gid);
    for (const x of 本群) {
      const 名转义 = x.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (x.kind === 'auto') {
        const re = new RegExp(`^(\\s*[-*]\\s*)${名转义}([：:]\\s*)[^\\n]*?<!--u:${x.qq}-->`, 'm');
        txt = txt.replace(re, (m0, a, b) => `${a}${x.name}${b}${合} <!--u:${x.qq}-->`);
      } else if (x.kind === 'table') {
        const re = new RegExp(`^(\\|\\s*\\*\\*)${名转义}(\\*\\*\\s*\\|\\s*)[^|\\n]*(\\|)`, 'm');
        txt = txt.replace(re, (m0, a, b, c) => `${a}${x.name}${b}${合} ${c}`);
      } else {
        /* ⚠️ 2026-12-04 13:57：**`plain` 那种（没有 QQ 标记的 `- 名字：描述`）之前漏了**
         *   ⇒ 实测 `Dr.Luminiflux` 在 200000007.md 那条没被替换 ✗ 补上 ✓ */
        const re = new RegExp(`^(\\s*[-*]\\s*)${名转义}([：:]\\s*)[^\\n]*$`, 'm');
        txt = txt.replace(re, (m0, a, b) => `${a}${x.name}${b}${合}`);
      }
    }
    if (txt !== 原文.get(f)) {
      const 备份 = join(dir, f + 备份后缀);
      if (!fs.existsSync(备份)) fs.writeFileSync(备份, 原文.get(f), 'utf8');
      原文.set(f, txt);
      改了++;
    }
  }
}
for (const f of 文件) {
  const 新 = 原文.get(f);
  const 旧 = fs.readFileSync(join(dir, f), 'utf8');
  if (新 !== 旧) fs.writeFileSync(join(dir, f), 新, 'utf8');
}
console.log(`\n✅ 写回 ${改了} 处（原来的备份成 ${备份后缀}）`);
process.exit(0);
