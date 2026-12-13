/* 缓存断点实测：用**同一份真实提示词**连发两次，看服务端认多少前缀。
 *
 * 跑法：
 *   node tools/__cache-probe.mjs               不给 tools
 *   node tools/__cache-probe.mjs --tools       带上真实 tools（26 个）
 *   node tools/__cache-probe.mjs 20000         只发前 2 万字（二分定位用）
 *
 * 输出：prompt_cache_hit_tokens / prompt_cache_miss_tokens、命中率、折算的断点字符位置。
 * ⚠️ 花官方余额：全量约 10 万 token，第一次 ~¥0.05、第二次 ~¥0.01。
 */
import fs from 'node:fs';
import yaml from 'js-yaml';

const cfg = yaml.load(fs.readFileSync('config.yml', 'utf8'));
const base = String(cfg?.llm?.baseUrl ?? 'https://api.deepseek.com/v1').replace(/\/+$/, '');
const key = cfg?.llm?.apiKey ?? '';
const model = cfg?.llm?.model ?? 'deepseek-flash';
if (!key) {
  console.log('❌ config.yml 里没有 llm.apiKey');
  process.exit(1);
}

const 带工具 = process.argv.includes('--tools');
const 限 = Number(process.argv.find((a) => /^\d+$/.test(a)) ?? 0);

const F = 'logs/_prompt-group200000009.last.txt';
if (!fs.existsSync(F)) {
  console.log(`❌ 没有 ${F}`);
  process.exit(1);
}
let sys = fs.readFileSync(F, 'utf8');
if (限 > 0) sys = sys.slice(0, 限);

let tools = null;
if (带工具) {
  const { buildTools } = await import('../src/tools-fc.js');
  tools = buildTools({ workChat: false });
}

console.log(`模型 ${model} ｜ base ${base}`);
console.log(`提示词 ${sys.length} 字 ｜ tools ${tools ? `${tools.length} 个 / ${JSON.stringify(tools).length} 字符` : '不带'}\n`);

const 发 = async (标) => {
  const t0 = Date.now();
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: sys },
        { role: 'user', content: '在吗' },
      ],
      max_tokens: 8,
      stream: false,
      ...(tools ? { tools, tool_choice: 'auto' } : {}),
    }),
    signal: AbortSignal.timeout(180000),
  });
  const ms = Date.now() - t0;
  if (!res.ok) {
    console.log(`❌ ${标}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
    return null;
  }
  const j = await res.json();
  const u = j.usage ?? {};
  const hit = Number(u.prompt_cache_hit_tokens ?? 0);
  const miss = Number(u.prompt_cache_miss_tokens ?? 0);
  const pt = Number(u.prompt_tokens ?? 0);
  const 率 = pt ? (hit / pt) * 100 : 0;
  const 断点字 = pt ? Math.round((hit / pt) * sys.length) : 0;
  console.log(
    `${标}: pt=${pt} hit=${hit} miss=${miss} 命中=${率.toFixed(1)}%  ⇒ 断点约第 ${断点字} 字（共 ${sys.length}）  ${ms}ms`,
  );
  return { pt, hit, miss };
};

const A = await 发('第 1 次');
if (!A) process.exit(1);
await new Promise((r) => setTimeout(r, 1500));
const B = await 发('第 2 次（内容完全一样）');
if (!B) process.exit(1);

console.log('');
if (B.hit >= A.pt - 40) {
  console.log(`✅ 第 2 次 hit=${B.hit} ≈ 第 1 次 pt=${A.pt} ⇒ **整段都被缓存**，tools ${带工具 ? '也能缓存' : '（本次没带）'}`);
} else {
  console.log(
    `⚠️ 第 2 次 hit=${B.hit}，比第 1 次 pt=${A.pt} 少 ${A.pt - B.hit} token ⇒ 有 ${A.pt - B.hit} token 每轮都重算`,
  );
}
