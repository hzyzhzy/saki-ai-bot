// 打印 MSLX 关键工具的精确参数名（写 handler 前对齐用）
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
  const events = [];
  for (const line of text.split('\n')) {
    const s = line.trim();
    if (!s.startsWith('data:')) continue;
    const payload = s.slice(5).trim();
    if (payload && payload !== '[DONE]') { try { events.push(JSON.parse(payload)); } catch {} }
  }
  if (events.length) return events.find((m) => m.id === id) ?? events[events.length - 1];
  return JSON.parse(text);
}

await rpc('initialize', {
  protocolVersion: '2024-11-05',
  capabilities: {},
  clientInfo: { name: 'dsh', version: '1.0.0' },
}, 1);
try { await rpc('notifications/initialized', {}); } catch {}

const r = await rpc('tools/list', {}, 2);
const WANT = [
  'query_server_status', 'control_server', 'send_server_command',
  'manage_whitelist', 'manage_ops', 'create_server_backup',
  'read_server_log', 'query_players', 'list_server_backups',
  'search_mc_resources', 'query_system_metrics', 'query_operation_status',
];
for (const t of r?.result?.tools ?? []) {
  if (!WANT.includes(t.name)) continue;
  const props = t.inputSchema?.properties ?? {};
  const req = new Set(t.inputSchema?.required ?? []);
  const lines = Object.entries(props).map(([k, v]) => {
    const t2 = v?.type ?? (v?.enum ? 'enum' : '?');
    const en = v?.enum ? ' [' + v.enum.join('|') + ']' : '';
    return `    ${k}${req.has(k) ? '*' : ''}: ${t2}${en} — ${String(v?.description ?? '').replace(/\s+/g, ' ').slice(0, 70)}`;
  });
  console.log(`\n## ${t.name}`);
  console.log(lines.join('\n') || '    （无参数）');
}
