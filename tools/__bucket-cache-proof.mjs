/* 验证「窗口没满就不丢」时 history 能不能全命中。
 *   A     = 40 条
 *   B不丢 = A + 2 条（只追加，不丢）   ← 这才对应"按窗丢"的绝大多数轮次
 *   B换窗 = A 去掉整窗（模拟窗口满了整体换）
 *
 * 跑法：node tools/__bucket-cache-proof.mjs
 */
import fs from 'node:fs';
import yaml from 'js-yaml';

const P = JSON.parse(fs.readFileSync('logs/_sentsys.json', 'utf8'));
const sys = String(P.sys);
console.log(`system ${sys.length} 字`);

const cfg = yaml.load(fs.readFileSync('config.yml', 'utf8'));
const base = String(cfg?.llm?.baseUrl ?? 'https://api.deepseek.com/v1').replace(/\/+$/, '');
const key = cfg?.llm?.apiKey ?? '';
const model = cfg?.llm?.model ?? 'deepseek-flash';
const { buildTools } = await import('../src/tools-fc.js');
const tools = buildTools({ workChat: false });

const 条 = (i) => ({ role: i % 2 ? 'assistant' : 'user', content: `第 ${i} 轮说的话`.padEnd(80, '啊') });
const A = [];
for (let i = 0; i < 40; i++) A.push(条(i));
const B不丢 = A.concat([条(40), 条(41)]);
const B换窗 = A.slice(20).concat([条(40), 条(41)]);

const 发 = async (标, hist) => {
  const msgs = [{ role: 'system', content: sys }, ...hist, { role: 'user', content: '<主人>刚发来的消息：「在吗」' }];
  const t0 = Date.now();
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, messages: msgs, max_tokens: 8, stream: false, tools, tool_choice: 'auto' }),
    signal: AbortSignal.timeout(180000),
  });
  const ms = Date.now() - t0;
  if (!res.ok) {
    console.log(`❌ ${标}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    return null;
  }
  const u = (await res.json()).usage ?? {};
  const hit = Number(u.prompt_cache_hit_tokens ?? 0);
  const pt = Number(u.prompt_tokens ?? 0);
  console.log(`${标}: pt=${pt} hit=${hit} miss=${pt - hit} ⇒ 命中 ${((hit / pt) * 100).toFixed(1)}%  ${ms}ms`);
  return { pt, hit, miss: pt - hit };
};

console.log('\n--- A → B（只追加，不丢窗口）---');
await 发('A（40 条）', A);
await new Promise((r) => setTimeout(r, 1500));
const b1 = await 发('B不丢（42 条）', B不丢);

console.log('\n--- A → B（窗口满了，整体换窗）---');
await 发('A（重打）', A);
await new Promise((r) => setTimeout(r, 1500));
const b2 = await 发('B换窗（丢 20 条）', B换窗);

console.log('\n=== 结论 ===');
if (b1) console.log(`只追加：miss ${b1.miss}（应该 ≈ 只有末尾那 2 条）`);
if (b2) console.log(`换窗后：miss ${b2.miss}`);
if (b1 && b2) console.log(b1.miss < b2.miss ? `✅ 不丢的时候缓存几乎全中（多命中 ${b2.miss - b1.miss} token）` : '⚠️ 没差别');
process.exit(0);
