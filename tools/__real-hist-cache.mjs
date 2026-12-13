/* 用**真实 history** 验证：只末尾追加（不丢头部）时，下一轮能不能命中。
 *
 * 拿 state/history.json 里真实那批对话当 A，再追加两条当 B（模拟下一轮）。
 * 跑法：node tools/__real-hist-cache.mjs
 * ⚠️ 花官方余额约 ¥0.1
 */
import fs from 'node:fs';
import yaml from 'js-yaml';

const P = JSON.parse(fs.readFileSync('logs/_sentsys.json', 'utf8'));
const sys = String(P.sys);
const 全 = JSON.parse(fs.readFileSync('state/history.json', 'utf8'));
const 键 = 'group:200000009';
const 源 = 全[键] ?? [];
console.log(`system ${sys.length} 字 ｜ ${键} 共 ${源.length} 条`);

/* 取最后 160 条（和 getHistory 的 limit 一致），模拟"当前这一轮" */
const 取 = (n) => 源.slice(-n).map((x) => ({ role: x.role, content: String(x.content ?? '') }));
const A = 取(116);                                  // 上一轮
const B = 取(118);                                  // 这一轮（末尾多了 2 条）
console.log(`A ${A.length} 条 / ${A.reduce((s, x) => s + x.content.length, 0)} 字`);
console.log(`B ${B.length} 条 / ${B.reduce((s, x) => s + x.content.length, 0)} 字`);

const cfg = yaml.load(fs.readFileSync('config.yml', 'utf8'));
const base = String(cfg?.llm?.baseUrl ?? 'https://api.deepseek.com/v1').replace(/\/+$/, '');
const key = cfg?.llm?.apiKey ?? '';
const model = cfg?.llm?.model ?? 'deepseek-flash';
const { buildTools } = await import('../src/tools-fc.js');
const tools = buildTools({ workChat: false });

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

const a = await 发('A（上一轮）', A);
await new Promise((r) => setTimeout(r, 1500));
const b = await 发('B（这一轮，只追加 2 条）', B);

console.log('\n=== 判读 ===');
if (a && b) {
  console.log(`B 的 miss = ${b.miss} token`);
  console.log(
    b.miss < 1200
      ? `✅ 只追加能命中（miss 只该是末尾那 2 条）⇒ 问题不在这里`
      : `❌ 只追加也命中不了 ⇒ 断点在 history 开头，得再往前找`,
  );
}
process.exit(0);
