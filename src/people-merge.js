/**
 * 群友画像的**跨群合并**（2026-12-04 用户要求：「一个人不准留两套，必须用模型合并」）。
 *
 * ## 为什么需要
 * `knowledge/groups/<群号>.md` 是**按群**写的（`observe.summarize()` 每批 3~4 个群各写一份）。
 * 同一个人在 A 群话少、在 B 群活跃 ⇒ 两个群各自总结出**完全相反**的画像：
 *   `200000007.md` → 「Dr.Luminiflux：存在感不高、随大流搭腔型」
 *   `200000009.md`  → 「Luminiflux：链接分享机兼整活担当、嘴上不客气」
 * 用户看到后说「一个人不准留两套」。
 *
 * ## 做法
 * ① 扫所有群文件，按**归一化的名字**（去掉 `Dr.` 这类前缀、去空格标点、转小写）分组；
 * ② 同一个人出现在 ≥2 个群、且**描述文本确实不同** ⇒ 才调一次模型合并（相同就完全不动，不白花钱）；
 * ③ 合并结果**写回他在的每一个群**（内容一致）⇒ 从此只有一套 ✓
 *
 * ## 调用点
 * `observe.summarize()` 跑完一次之后自动调一次（`apply: true`）。
 * ⚠️ 也可以手动 `node tools/merge-people.mjs --write`。
 *
 * ⚠️ **只合并"群友段"**（`- 名字：描述` / `| **名字** | 描述 |`），别人的「大事」一个字不动 ——
 *    大事跨群会串（`observe` 的注释里记着那条教训）✗
 */
import fs from 'node:fs';
import { join } from 'node:path';
import { KNOWLEDGE_DIR, knowledgePrivateDir } from './config.js';
import { log } from './log.js';

const 自动 = /^\s*[-*]\s*([^：:\n]{1,30})[：:]\s*([^\n]*?)\s*<!--u:(\d+)-->/gm;
const 表格 = /^\|\s*\*\*([^*|\n]{1,30})\*\*\s*\|\s*([^|\n]{4,})\|/gm;
/** 没有 QQ 标记的 `- 名字：描述`（实测 `Dr.Luminiflux` 那条就是这种） */
const 无标记 = /^\s*[-*]\s*([^：:\n]{2,30})[：:]\s*(\S[^\n]{6,})$/gm;
/** 日期 / "最近" 这类不是人名（不然会把「大事」区块的列表抓进来） */
const 假名 =
  /^(最近|今天|昨天|前天|这轮|上轮|目前|现在|之前|后来|\d{1,4}\s*月\s*(\d{1,2}\s*[日号]?|[上中下初]旬?)|\d{1,4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[:：]\d{2}|第?\s*\d+\s*[条轮次日]|\d{1,4}\s*年)/;

/** `Dr.Luminiflux` / `Luminiflux` / `LUMINIFLUX` 算同一个人 */
function 归一(n) {
  return String(n ?? '')
    .replace(/^[A-Za-z]{1,6}[.·、]\s*/, '')
    .replace(/[.\s·()（）]/g, '')
    .toLowerCase();
}

/** 只在「群友」区块里认无标记条目 */
function 抽无标记(txt) {
  const out = [];
  const re = /^(#{2,3})\s*[^\n]*群友[^\n]*$/gm;
  const 标 = [...txt.matchAll(re)];
  for (let i = 0; i < 标.length; i++) {
    const 起 = 标[i].index + 标[i][0].length;
    const 止 = i + 1 < 标.length ? 标[i + 1].index : txt.length;
    for (const m of txt.slice(起, 止).matchAll(无标记)) {
      const d = m[2].trim();
      if (d.length < 8 || /<!--u:/.test(d) || 假名.test(m[1].trim())) continue;
      out.push({ name: m[1].trim(), desc: d });
    }
  }
  return out;
}

/** 群资料目录（主号时 knowledgePrivateDir 和 KNOWLEDGE_DIR 是同一个，去重） */
function 群目录() {
  const a = join(knowledgePrivateDir(), 'groups');
  const b = join(KNOWLEDGE_DIR, 'groups');
  return a === b ? [a] : [a, b];
}

/**
 * @param {{apply?:boolean, maxPeople?:number}} opts
 *   `apply=false` 时只算出要合并哪些人（不调模型、不写盘）✓
 * @returns {Promise<{people:number, merged:number, wrote:number}>}
 */
export async function mergePeopleProfiles({ apply = true, maxPeople = 12 } = {}) {
  const 目录 = 群目录();
  const 原文 = new Map(); // 绝对路径 → 文本
  const map = new Map(); // 归一名 → [{ path, gid, name, desc, kind, qq }]

  for (const d of 目录) {
    let 文件 = [];
    try {
      文件 = fs.readdirSync(d).filter((f) => /^\d+\.md$/.test(f));
    } catch {
      continue;
    }
    for (const f of 文件) {
      const p = join(d, f);
      if (原文.has(p)) continue;
      let txt = '';
      try {
        txt = fs.readFileSync(p, 'utf8');
      } catch {
        continue;
      }
      原文.set(p, txt);
      const gid = f.replace(/\.md$/, '');
      const add = (name, desc, kind, qq = '') => {
        const k = 归一(name);
        if (!k) return;
        if (!map.has(k)) map.set(k, []);
        map.get(k).push({ path: p, gid, name: String(name).trim(), desc: String(desc).replace(/<!--.*?-->/g, '').trim(), kind, qq });
      };
      for (const m of txt.matchAll(自动)) add(m[1], m[2], 'auto', m[3]);
      for (const m of txt.matchAll(表格)) if (m[1].trim() !== '群友') add(m[1], m[2], 'table');
      for (const x of 抽无标记(txt)) add(x.name, x.desc, 'plain');
    }
  }

  /* 找出"多群 + 描述确实不同"的人 */
  const 目标 = [];
  for (const [, arr] of map) {
    const 群s = new Set(arr.map((x) => x.gid));
    if (群s.size < 2) continue;
    const 干 = new Set(arr.map((x) => x.desc.replace(/[\s，。；、．,.;:：()（）「」]/g, '').slice(0, 80)));
    if (干.size <= 1) continue;
    目标.push(arr);
    if (目标.length >= maxPeople) break;
  }
  if (!目标.length) return { people: 0, merged: 0, wrote: 0 };
  if (!apply) return { people: 目标.length, merged: 0, wrote: 0 };

  const { phrase } = await import('./llm.js');
  let 合了 = 0;
  let 写了 = 0;

  for (const arr of 目标) {
    const 名 = arr[0].name;
    const 名单 = arr.map((x, i) => `${i + 1}. （群${x.gid}）${x.desc}`).join('\n');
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
    let 合 = '';
    try {
      合 = String(await phrase({ system: sys, user: `下面是各群里对他的描述：\n${名单}\n\n合并成一份。`, maxTokens: 400, timeoutMs: 30000 }))
        .replace(/^["「『]|["」』]$/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 400);
    } catch (e) {
      log.debug(`[群友合并] ${名} 失败：${e.message}`);
      continue;
    }
    if (!合) continue;
    合了++;
    for (const x of arr) {
      const 旧 = 原文.get(x.path);
      if (旧 === undefined) continue;
      const 转义 = x.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      let 新 = 旧;
      if (x.kind === 'auto') {
        新 = 旧.replace(new RegExp(`^(\\s*[-*]\\s*)${转义}([：:]\\s*)[^\\n]*?<!--u:${x.qq}-->`, 'm'), (m0, a, b) => `${a}${x.name}${b}${合} <!--u:${x.qq}-->`);
      } else if (x.kind === 'table') {
        新 = 旧.replace(new RegExp(`^(\\|\\s*\\*\\*)${转义}(\\*\\*\\s*\\|\\s*)[^|\\n]*(\\|)`, 'm'), (m0, a, b, c) => `${a}${x.name}${b}${合} ${c}`);
      } else {
        新 = 旧.replace(new RegExp(`^(\\s*[-*]\\s*)${转义}([：:]\\s*)[^\\n]*$`, 'm'), (m0, a, b) => `${a}${x.name}${b}${合}`);
      }
      if (新 !== 旧) {
        原文.set(x.path, 新);
        写了++;
      }
    }
  }
  /* 落盘（同一文件只写一次） */
  for (const [p, txt] of 原文) {
    try {
      if (fs.readFileSync(p, 'utf8') !== txt) fs.writeFileSync(p, txt, 'utf8');
    } catch {}
  }
  log.info(`[群友合并] 检测到 ${目标.length} 人有重复描述，合并了 ${合了} 个、改了 ${写了} 处`);
  return { people: 目标.length, merged: 合了, wrote: 写了 };
}
