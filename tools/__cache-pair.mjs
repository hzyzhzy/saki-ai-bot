/* 判定性实验：拿**真实相邻两轮**的提示词分别发一次，看服务端认定的公共前缀
 * 跟本地逐字符算出来的对不对得上。
 *
 * ⚠️ 2026-12-03 改：原来拿 dump 全文当 system 发 ⇒ **口径错了** ——
 *   真实请求里 `ctx`（聊天记录）已经被 `LITE_DYNAMIC_MARK` 切出 system 了
 *   （见 `buildSystemPrompt` 里 `ALREADY_PATCHED_CTX_TO_END`），
 *   再把它塞回 system 就等于测了另一个东西 ✗
 *   ⇒ 现在按标记切开：**前半当 system、后半当一条 user**，和真实请求一模一样 ✓
 *
 * 跑法：node tools/__cache-pair.mjs
 */
import fs from 'node:fs';
import yaml from 'js-yaml';

const cfg = yaml.load(fs.readFileSync('config.yml', 'utf8'));
const base = String(cfg?.llm?.baseUrl ?? 'https://api.deepseek.com/v1').replace(/\/+$/, '');
const key = cfg?.llm?.apiKey ?? '';
const model = cfg?.llm?.model ?? 'deepseek-flash';

const MARK = '\n@@LITE-DYNAMIC@@\n';
const 切 = (s) => {
  const i = s.indexOf(MARK);
  return i < 0 ? { sys: s, dyn: '' } : { sys: s.slice(0, i), dyn: s.slice(i + MARK.length) };
};

const A = 切(fs.readFileSync('logs/_prompt-group200000009.prev.txt', 'utf8'));
const B = 切(fs.readFileSync('logs/_prompt-group200000009.last.txt', 'utf8'));
let 前缀 = 0;
while (前缀 < A.sys.length && 前缀 < B.sys.length && A.sys[前缀] === B.sys[前缀]) 前缀++;
console.log(`system 部分：A ${A.sys.length} 字 ｜ B ${B.sys.length} 字`);
console.log(`动态部分（切出 system 的 ctx）：A ${A.dyn.length} 字 ｜ B ${B.dyn.length} 字`);
console.log(
  `本地 system 逐字符公共前缀 = ${前缀} 字（${((前缀 / Math.max(1, Math.min(A.sys.length, B.sys.length))) * 100).toFixed(1)}%）`,
);
if (前缀 < A.sys.length) {
  console.log(`  断点 A: ${JSON.stringify(A.sys.slice(Math.max(0, 前缀 - 70), 前缀 + 90))}`);
  console.log(`  断点 B: ${JSON.stringify(B.sys.slice(Math.max(0, 前缀 - 70), 前缀 + 90))}`);
}

const { buildTools } = await import('../src/tools-fc.js');
const tools = buildTools({ workChat: false });

const 发 = async (标, s) => {
  const msgs = [{ role: 'system', content: s.sys }];
  if (s.dyn) msgs.push({ role: 'user', content: '【你这边的状态和群里的情况 · 以下不是你新收到的消息，只是背景，不用回它】\n' + s.dyn });
  msgs.push({ role: 'user', content: '在吗' });
  const t0 = Date.now();
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, messages: msgs, max_tokens: 8, stream: false, tools, tool_choice: 'auto' }),
    signal: AbortSignal.timeout(180000),
  });
  const ms = Date.now() - t0;
  if (!res.ok) {
    console.log(`❌ ${标}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
    return null;
  }
  const u = (await res.json()).usage ?? {};
  const hit = Number(u.prompt_cache_hit_tokens ?? 0);
  const miss = Number(u.prompt_cache_miss_tokens ?? 0);
  const pt = Number(u.prompt_tokens ?? 0);
  console.log(`${标}: pt=${pt} hit=${hit} miss=${miss}  ⇒ 命中 ${((hit / pt) * 100).toFixed(1)}%  ${ms}ms`);
  return { pt, hit, miss };
};

const a = await 发('A', A);
if (!a) process.exit(0);
await new Promise((r) => setTimeout(r, 1500));
const b = await 发('B', B);
if (!b) process.exit(0);

const 比 = a.pt / (A.sys.length + 10);
const 预期 = Math.round(前缀 * 比);
console.log(`\n比例 ${比.toFixed(4)} token/字 ｜ 本地公共前缀 ${前缀} 字 ⇒ 折算约 ${预期} token`);
console.log(`服务端给 B 的 hit = ${b.hit}`);
console.log(
  b.hit >= 预期 - 2000
    ? `✅ 对得上 ⇒ 服务端正常；两轮 system 之间真变了 ${A.sys.length - 前缀} 字`
    : `⚠️ 服务端少认 ${预期 - b.hit} token ⇒ 还有别的东西在变`,
);
