/* 测「切分后的静态 system」理论命中上限：连发两次完全相同的请求。
 *
 * 跑法：
 *   node tools/__sentsys-probe.mjs           用 logs/_sentsys.json（实发的那份）
 *   node tools/__sentsys-probe.mjs --static  用 logs/_static-sys.txt（buildSystemPrompt 的前半）
 *
 * ⚠️ 花官方余额：约 ¥0.07（第一次未命中 ~¥0.06、第二次命中 ~¥0.01）
 */
import fs from 'node:fs';
import yaml from 'js-yaml';

const 用静态 = process.argv.includes('--static');
let sys = '';
let tools = null;
let 来源 = '';

if (用静态) {
  if (!fs.existsSync('logs/_static-sys.txt')) {
    console.log('❌ 没有 logs/_static-sys.txt（先跑 node tools/__static-stable.mjs）');
    process.exit(0);
  }
  sys = fs.readFileSync('logs/_static-sys.txt', 'utf8');
  来源 = 'logs/_static-sys.txt（切分后的静态部分）';
} else {
  if (!fs.existsSync('logs/_sentsys.json')) {
    console.log('❌ 没有 logs/_sentsys.json（要先有一次主请求）');
    process.exit(0);
  }
  const P = JSON.parse(fs.readFileSync('logs/_sentsys.json', 'utf8'));
  sys = String(P.sys ?? '');
  tools = P.tools ?? null;
  来源 = `logs/_sentsys.json（实发，记录于 ${P.at}，msgs=${P.n}）`;
}

if (!tools) {
  const { buildTools } = await import('../src/tools-fc.js');
  tools = buildTools({ workChat: false });
}

const 指纹 = (s) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
};
console.log(`来源：${来源}`);
console.log(`system ${sys.length} 字 ｜ 指纹 ${指纹(sys)} ｜ tools ${Array.isArray(tools) ? tools.length + ' 个' : '无'}\n`);

const cfg = yaml.load(fs.readFileSync('config.yml', 'utf8'));
const base = String(cfg?.llm?.baseUrl ?? 'https://api.deepseek.com/v1').replace(/\/+$/, '');
const key = cfg?.llm?.apiKey ?? '';
const model = cfg?.llm?.model ?? 'deepseek-flash';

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
  const u = (await res.json()).usage ?? {};
  const hit = Number(u.prompt_cache_hit_tokens ?? 0);
  const miss = Number(u.prompt_cache_miss_tokens ?? 0);
  const pt = Number(u.prompt_tokens ?? 0);
  console.log(`${标}: pt=${pt} hit=${hit} miss=${miss} ⇒ 命中 ${((hit / pt) * 100).toFixed(1)}%  ${ms}ms`);
  return { pt, hit, miss };
};

const A = await 发('第 1 次');
if (!A) process.exit(0);
await new Promise((r) => setTimeout(r, 1500));
const B = await 发('第 2 次（完全一样）');
if (!B) process.exit(0);
console.log(
  B.hit >= A.pt - 50
    ? `\n✅ 第 2 次 hit=${B.hit} ≈ 第 1 次 pt=${A.pt} ⇒ **这份 system 能被整段缓存**`
    : `\n⚠️ 第 2 次 hit=${B.hit}，比 pt=${A.pt} 少 ${A.pt - B.hit} token ⇒ 还有 ${A.pt - B.hit} 每轮重算`,
);
