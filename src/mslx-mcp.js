// MSLX 面板的 MCP 客户端（Streamable HTTP：POST JSON-RPC，响应可能是 SSE）。
//
// ⚠️ 只做「怎么跟面板说话」。**谁能用、能用哪些操作，一律在 bot.js 的 handler 里判**
//    （群管理员 / 主人 / @ 她），别把权限逻辑藏在这里 —— 那样换个入口就绕过去了。
//
// ⚠️ 面板里有 53 个工具，其中 `delete_server_instance` / `restore_server_backup` /
//    `force_kill_server` / `delete_server_file` 是不可逆的，handler 侧单独只给主人。
const DEFAULTS = { timeoutMs: 45000 };

export function makePanel(cfg = {}) {
  const url = String(cfg.url || '');
  const token = String(cfg.token || '');
  if (!url) throw new Error('没配 MSLX 面板地址（accounts/<QQ>.yml 的 mslx.url）');

  let sessionId = null;
  let initialized = false;

  // ⚠️ `ms` 必须有默认值：漏传时 `setTimeout(fn, undefined)` 等于 **0 毫秒** ⇒ 立刻超时 ✗
  //    （2026-12-05 踩到：`tools()` 那里没传第三个之后的参数，报「面板 tools/list 超时（>undefinedms）」）
  async function rpc(method, params, id, ms = DEFAULTS.timeoutMs) {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (sessionId) headers['Mcp-Session-Id'] = sessionId;
    const body = id === undefined
      ? { jsonrpc: '2.0', method, params }
      : { jsonrpc: '2.0', id, method, params };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    try {
      const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal });
      const sid = res.headers.get('mcp-session-id');
      if (sid) sessionId = sid;
      const text = await res.text();
      if (res.status === 401 || res.status === 403) throw new Error('面板拒绝了 token（401/403）—— key 可能换了');
      if (!res.ok) throw new Error(`面板 HTTP ${res.status}：${text.slice(0, 200)}`);
      const events = [];
      for (const line of text.split('\n')) {
        const s = line.trim();
        if (!s.startsWith('data:')) continue;
        const payload = s.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try { events.push(JSON.parse(payload)); } catch {}
      }
      if (events.length) return events.find((m) => m.id === id) ?? events[events.length - 1];
      if (!text.trim()) return {};
      return JSON.parse(text);
    } catch (err) {
      if (err?.name === 'AbortError') throw new Error(`面板 ${method} 超时（>${ms}ms）`);
      const code = String(err?.cause?.code ?? err?.message ?? err);
      if (/ECONNREFUSED|ENOTFOUND|ETIMEDOUT|fetch failed|certificate/i.test(code)) {
        throw new Error(`连不上面板（${url}）：地址不对 / 服务没开 / 证书有问题`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async function ensure() {
    if (initialized && sessionId) return;
    const r = await rpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'saki-bot', version: '1.0.0' },
    }, 1, DEFAULTS.timeoutMs);
    if (r?.error) throw new Error(`面板 initialize 失败：${JSON.stringify(r.error).slice(0, 200)}`);
    initialized = true;
    try { await rpc('notifications/initialized', {}); } catch {}
  }

  return {
    /** 面板有哪些工具（很少直接用，主要排查用） */
    async tools(force = false) {
      await ensure();
      const r = await rpc('tools/list', {}, 2);
      return r?.result?.tools ?? [];
    },
    /** 调一个面板工具，返回 { ok, text } —— text 是面板给的人类可读结果 */
    async call(toolName, args = {}, ms = DEFAULTS.timeoutMs) {
      await ensure();
      const r = await rpc('tools/call', { name: toolName, arguments: args }, 3, ms);
      if (r?.error) throw new Error(`面板报错：${JSON.stringify(r.error).slice(0, 240)}`);
      const res = r?.result ?? {};
      const texts = [];
      for (const c of res.content ?? []) {
        if (c?.type === 'text') texts.push(String(c.text ?? ''));
        else if (c && typeof c === 'object') texts.push(JSON.stringify(c).slice(0, 800));
      }
      /* ⚠️ 2026-12-16：原来截 8000 字 —— 日志被 C2ME 刷屏时连 `data get` 的回显都截不到 ✗
       *   调到 30000（各个调用方自己再截：看日志那支截 4000、子代理消息截 4000）✓ */
      return { ok: res.isError !== true, text: texts.join('\n').slice(0, 30000) };
    },
  };
}
