/* 临时：探四个 provider 的 /v1/models，看谁能自动给"上下文最大长度"
 *  ⚠️ 只读请求，不调 completions、不花钱。用完删。 */
const { config } = await import('../src/config.js');

const ps = config.llm?.providers ?? [];
for (const p of ps) {
  const base = String(p.baseURL || '').replace(/\/+$/, '');
  if (!base) continue;
  const url = base + '/models';
  const t0 = Date.now();
  try {
    const r = await fetch(url, {
      headers: p.apiKey ? { Authorization: 'Bearer ' + p.apiKey } : {},
      signal: AbortSignal.timeout(8000),
    });
    const txt = await r.text();
    let keys = [];
    let sample = txt.slice(0, 300);
    try {
      const j = JSON.parse(txt);
      const first = (j.data && j.data[0]) || (Array.isArray(j) ? j[0] : null);
      if (first) {
        keys = Object.keys(first);
        sample = JSON.stringify(first).slice(0, 400);
      }
    } catch {}
    console.log('—', p.id, '|', p.name, '|', r.status, (Date.now() - t0) + 'ms');
    console.log('  字段:', keys.join(', ') || '(解析失败/非 JSON)');
    console.log('  样本:', sample);
  } catch (e) {
    console.log('—', p.id, '| 请求失败:', e.message);
  }
}
