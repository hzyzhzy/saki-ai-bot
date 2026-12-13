// 直接测中转站：gemini-4-neon（用户刚选的）和 deepseek-v4.1-flash 各自通不通
import { config } from '../src/config.js';

const l = config.llm ?? {};
const provs = l.providers ?? {};
const relay = Object.values(provs).find((p) => String(p.baseURL ?? '').includes('example'));
if (!relay) { console.log('没找到中转站配置'); process.exit(0); }

console.log('中转站 baseURL:', relay.baseURL);
console.log('key:', relay.apiKey ? relay.apiKey.slice(0, 10) + '…' : '(无)');

async function tryModel(model) {
  const body = { model, messages: [{ role: 'user', content: '用中文说：收到' }], max_tokens: 20 };
  const res = await fetch(String(relay.baseURL).replace(/\/$/, '') + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${relay.apiKey}` },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let brief = text.slice(0, 200);
  try {
    const j = JSON.parse(text);
    brief = j?.choices?.[0]?.message?.content ?? JSON.stringify(j).slice(0, 200);
  } catch {}
  console.log(`${model} → HTTP ${res.status} | ${String(brief).replace(/\s+/g, ' ').slice(0, 120)}`);
}

for (const m of ['gemini-4-neon', 'deepseek-v4.1-flash', 'deepseek-flash']) {
  try { await tryModel(m); } catch (e) { console.log(`${m} → 失败 ${String(e.message).slice(0, 100)}`); }
}
