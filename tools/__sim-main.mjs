/* 精确模拟一次**真实主请求**，测新结构下的命中率。
 *
 * 做法：拿 `logs/_prompt-group200000009.last.txt`（`buildSystemPrompt` 的完整输出），
 *   按 `LITE_DYNAMIC_MARK` 切开 —— 前半当 system、后半当那条 user（和 `chat()` 一模一样），
 *   连发两次，第二次的 hit 就是"下一轮真实请求能命中多少"。
 *
 * 跑法：node tools/__sim-main.mjs
 * ⚠️ 花官方余额约 ¥0.07
 */
import fs from 'node:fs';
import yaml from 'js-yaml';

const MARK = '\n@@LITE-DYNAMIC@@\n';
const F = 'logs/_prompt-group200000009.last.txt';
if (!fs.existsSync(F)) {
  console.log(`❌ 没有 ${F}`);
  process.exit(0);
}
const 全文 = fs.readFileSync(F, 'utf8');
const i = 全文.indexOf(MARK);
const sys = i < 0 ? 全文 : 全文.slice(0, i);
const dyn = i < 0 ? '' : 全文.slice(i + MARK.length);
console.log(`dump 全长 ${全文.length} 字 ⇒ 静态 system ${sys.length} 字 ｜ 动态 ${dyn.length} 字`);
if (i < 0) {
  console.log('⚠️ dump 里没有标记 —— 说明这份是旧结构（槽还没切出去），结果不作数');
  process.exit(0);
}

const { buildTools } = await import('../src/tools-fc.js');
const tools = buildTools({ workChat: false });

const cfg = yaml.load(fs.readFileSync('config.yml', 'utf8'));
const base = String(cfg?.llm?.baseUrl ?? 'https://api.deepseek.com/v1').replace(/\/+$/, '');
const key = cfg?.llm?.apiKey ?? '';
const model = cfg?.llm?.model ?? 'deepseek-flash';

const msgs = [{ role: 'system', content: sys }];
if (dyn) msgs.push({ role: 'user', content: '【你这边的状态和群里的情况 · 以下不是你新收到的消息，只是背景，不用回它】\n' + dyn });
msgs.push({ role: 'user', content: '<主人>刚发来的消息：「在吗」' });

const 发 = async (标) => {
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
  console.log(`${标}: pt=${pt} hit=${hit} miss=${miss} ⇒ 命中 ${((hit / pt) * 100).toFixed(1)}%  ${ms}ms`);
  return { pt, hit, miss };
};

const A = await 发('第 1 次（冷）');
if (!A) process.exit(0);
await new Promise((r) => setTimeout(r, 1500));
const B = await 发('第 2 次（= 下一轮真实请求的命中）');
if (!B) process.exit(0);
console.log(`\n下一轮真实请求大约是：pt≈${B.pt} cached≈${B.hit} ⇒ **命中 ${((B.hit / B.pt) * 100).toFixed(1)}%**`);
console.log(`⚠️ 这里没算 history（约 2,000 token）⇒ 真实 pt 会再大 2,000，命中率约低 1.7 个点`);
