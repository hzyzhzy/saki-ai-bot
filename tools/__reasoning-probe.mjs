// 测当前主模型返不返回 reasoning_content（思考链空的原因）
import { config } from '../src/config.js';

const l = config.llm ?? {};
const provs = l.providers ?? {};
const hit = Object.values(provs).find((p) => String(p.baseURL ?? '').includes('example'));
const base = String(hit?.baseURL ?? '').replace(/\/$/, '');
const key = hit?.apiKey ?? '';
const model = String(l.model ?? '');

console.log('主模型:', model, '| 端点:', base, '| key:', key ? '有' : '无');

const body = {
  model,
  messages: [{ role: 'user', content: '如果 3 个苹果 5 块钱，7 个多少钱？先想再答。' }],
  max_tokens: 300,
};
const res = await fetch(base + '/chat/completions', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
  body: JSON.stringify(body),
});
const j = await res.json().catch(() => null);
const msg = j?.choices?.[0]?.message ?? {};
console.log('\nHTTP', res.status);
console.log('message 的字段:', Object.keys(msg).join(', '));
console.log('reasoning_content 长度:', String(msg.reasoning_content ?? '').length);
console.log('reasoning 长度:', String(msg.reasoning ?? '').length);
console.log('content 前 80:', JSON.stringify(String(msg.content ?? '').slice(0, 80)));
console.log('usage:', JSON.stringify(j?.usage ?? {}));
