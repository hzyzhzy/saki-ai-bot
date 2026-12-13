// 比较几个可用模型：返不返回 reasoning_content（思考链空的根因）
import { config } from '../src/config.js';

const hit = Object.values(config.llm?.providers ?? {}).find((p) => String(p.baseURL ?? '').includes('example'));
const base = String(hit.baseURL).replace(/\/$/, '');
const key = hit.apiKey;

async function probe(model) {
  const body = {
    model,
    messages: [{ role: 'user', content: '3 个苹果 5 块，7 个多少钱？先想再答。' }],
    max_tokens: 400,
  };
  try {
    const res = await fetch(base + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    });
    const j = await res.json().catch(() => null);
    const msg = j?.choices?.[0]?.message ?? {};
    const rc = String(msg.reasoning_content ?? msg.reasoning ?? '');
    console.log(
      `${model.padEnd(28)} HTTP ${res.status} | 思考 ${String(rc.length).padStart(4)} 字 | 正文 ${String(String(msg.content ?? '').length).padStart(4)} 字 | 字段 ${Object.keys(msg).join(',') || '-'}`,
    );
  } catch (e) {
    console.log(`${model.padEnd(28)} 失败 ${String(e.message).slice(0, 60)}`);
  }
}

for (const m of ['deepseek-v4.1-flash', 'qwen4-max', 'qwen3.8-max', 'deepseek-v4-pro']) {
  await probe(m);
}
