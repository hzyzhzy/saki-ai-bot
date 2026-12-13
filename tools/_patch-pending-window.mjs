/**
 * pending 的时间窗口 24 小时 → 7 天（2026-12-02，用户选 A）
 *
 * 现场：752 群从 11-29 起就没再更新过。
 * 根因：载入 pending 时 `.filter(now - m.at < 24 * 3600 * 1000)` —— **只留 24 小时**，
 *   而冷群一天才攒 5~6 条 ⇒ 24 小时后旧的被扔掉 ⇒ 永远攒不到 threshold(20) ✗
 * 用户：「冷群不是会累计到20再总结吗，不可能一直不总结啊」⇒ 会累计，但窗口太短 ⇒ 改成 7 天。
 *
 * ⚠️ 另一个限制（`slice(-2000)` 全局 2000 条）**这轮没动**（用户只选了 A）——
 *   活跃群（1032 现在积压 1476 条）可能把额度占满、继续把冷群挤掉。观察一轮再说。
 */
import { readFileSync, writeFileSync } from 'node:fs';

const p = 'src/observe.js';
let s = readFileSync(p, 'utf8');

const OLD = '.filter((m) => m && Number(m.at) && now - Number(m.at) < 24 * 3600 * 1000)';
if (!s.includes(OLD)) {
  console.log('❌ 找不到那行');
  const i = s.indexOf('24 * 3600');
  console.log(JSON.stringify(s.slice(i - 200, i + 120)));
  process.exit(1);
}
if (s.includes('7 * 24 * 3600 * 1000')) {
  console.log('已经改过了');
  process.exit(0);
}

const NEW = '.filter((m) => m && Number(m.at) && now - Number(m.at) < 7 * 24 * 3600 * 1000)';
s = s.replace(OLD, NEW);
writeFileSync(p, s, 'utf8');
console.log('✅ 24 小时 → 7 天');
