// 极简 MCP Streamable HTTP 客户端（只读：initialize / tools/list / tools/call）
// 用法：node tools/__mslx-mcp.mjs list
//       node tools/__mslx-mcp.mjs call <工具名> '<JSON参数>'
const URL_ = 'https://mslx.example.top/api/plugin/mslx-plugin-ai-agents/mcp';
const TOKEN = 'mslx_mcp_be4935febc502d0800d63d358c910c9b';

let sessionId = null;

async function rpc(method, params, id) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${TOKEN}`,
  };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  const body = id === undefined ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', id, method, params };
  const res = await fetch(URL_, { method: 'POST', headers, body: JSON.stringify(body) });
  const sid = res.headers.get('mcp-session-id');
  if (sid) sessionId = sid;
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
  // 可能是 SSE（event: message\ndata: {...}）或纯 JSON
  const out = [];
  for (const line of text.split('\n')) {
    const s = line.trim();
    if (s.startsWith('data:')) {
      const payload = s.slice(5).trim();
      if (payload && payload !== '[DONE]') { try { out.push(JSON.parse(payload)); } catch {} }
    }
  }
  if (!out.length) {
    try { return JSON.parse(text); } catch { throw new Error('响应既不是 JSON 也不是 SSE：' + text.slice(0, 300)); }
  }
  // SSE 里取 id 对得上的那条
  return out.find((m) => m.id === id) ?? out[out.length - 1];
}

const mode = process.argv[2] ?? 'list';

const init = await rpc('initialize', {
  protocolVersion: '2024-11-05',
  capabilities: {},
  clientInfo: { name: 'dsh', version: '1.0.0' },
}, 1);
console.log('【initialize】', init?.result?.serverInfo?.name ?? '?', '| 协议', init?.result?.protocolVersion ?? '?', '| session', sessionId ? '有' : '无');

// 规范要求：initialize 之后发一条通知
try { await rpc('notifications/initialized', {}); } catch {}

if (mode === 'list') {
  const r = await rpc('tools/list', {}, 2);
  const tools = r?.result?.tools ?? [];
  console.log(`\n【tools/list】共 ${tools.length} 个工具`);
  for (const t of tools) console.log(' - ' + t.name + '：' + String(t.description ?? '').replace(/\s+/g, ' ').slice(0, 90));
} else if (mode === 'call') {
  const name = process.argv[3];
  const args = process.argv[4] ? JSON.parse(process.argv[4]) : {};
  const r = await rpc('tools/call', { name, arguments: args }, 3);
  console.log('\n【tools/call】' + name);
  for (const c of r?.result?.content ?? []) {
    if (c.type === 'text') console.log(String(c.text).slice(0, 4000));
    else console.log(JSON.stringify(c).slice(0, 800));
  }
  if (r?.result?.isError) console.log('（工具报告失败）');
}
