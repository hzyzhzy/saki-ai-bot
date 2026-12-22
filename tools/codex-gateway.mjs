#!/usr/bin/env node
/**
 * Local OpenAI-compatible gateway backed by the ChatGPT/Codex subscription.
 *
 * Reuses the OAuth credentials that DSH's "dsh-codex-subscription" plugin stores in
 * ~/.dsh/.credentials.yaml (record: codex-subscription/accounts) and calls the Codex
 * Responses backend through @earendil-works/pi-ai (installed in the DSH profile).
 *
 *qq-ai-bot then points at http://127.0.0.1:18825/v1 (apiKey irrelevant).
 */
import http from 'node:http';
import { readFileSync, writeFileSync, renameSync, existsSync, copyFileSync, readdirSync, appendFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import yaml from 'js-yaml';
import { fetch as undiciFetch, ProxyAgent, setGlobalDispatcher } from 'undici';

// 日志落文件（WMI 启动没有控制台）：请求 / 错误 / 崩溃都记下来
const GLOG = join(process.cwd(), 'logs', 'codex-gateway.log');
function glog(...a) {
  try {
    appendFileSync(GLOG, `[${new Date().toLocaleString('zh-CN', { hour12: false })}] ${a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}\n`);
  } catch {}
}
// 不能因为一次客户端断开 / 未处理的拒绝就整个进程死掉（bot 全靠它）
process.on('uncaughtException', (e) => glog('uncaughtException', String(e?.stack ?? e)));
process.on('unhandledRejection', (e) => glog('unhandledRejection', String(e?.stack ?? e)));

const PI_BASE = process.env.PI_AI_BASE || 'file:///C:/Users/<主人>/.dsh/profiles/node_modules/@earendil-works/pi-ai/dist/';
const { createModels } = await import(PI_BASE + 'index.js');
const { openaiCodexProvider } = await import(PI_BASE + 'providers/openai-codex.js');

const PORT = Number(process.env.CODEX_GATEWAY_PORT || 18825);
// 用 IPv6 回环 [::1]：llm.js 把 127.0.0.1/localhost 当"本地模型"探 /health 并在挂了时整条剔除
const HOST = process.env.CODEX_GATEWAY_HOST || '::1';
const DEFAULT_MODEL = process.env.CODEX_GATEWAY_MODEL || 'gpt-6.3-astra';
const PROXY = process.env.QQBOT_PROXY || process.env.HTTPS_PROXY || 'http://127.0.0.1:7890';

// chatgpt.com is only reachable through the local proxy on this machine.
const dispatcher = new ProxyAgent(PROXY);
setGlobalDispatcher(dispatcher);
const proxyFetch = (url, init) => undiciFetch(url, { ...(init ?? {}), dispatcher });
globalThis.fetch = proxyFetch;

const CRED_FILE = join(process.env.DSH_HOME || join(homedir(), '.dsh'), '.credentials.yaml');
const REC = 'codex-subscription/accounts';

function loadDoc() {
  return yaml.load(readFileSync(CRED_FILE, 'utf8'));
}

function activeAccount(doc) {
  const p = doc?.records?.[REC]?.payload;
  if (!p?.accounts?.length) return null;
  return p.accounts.find((x) => x.id === p.activeId) ?? p.accounts[0];
}

function readCred() {
  const a = activeAccount(loadDoc());
  if (!a?.credential) return null;
  const c = a.credential;
  return {
    type: 'oauth',
    access: String(c.access ?? ''),
    refresh: String(c.refresh ?? ''),
    expires: Number(c.expires) || 0,
    accountId: String(c.accountId ?? ''),
    email: String(c.email ?? ''),
  };
}

function writeCred(next) {
  const doc = loadDoc();
  const a = activeAccount(doc);
  if (!a?.credential) throw new Error('codex-subscription credential record is missing');
  const c = a.credential;
  if (next.access) c.access = next.access;
  if (next.refresh) c.refresh = next.refresh;
  if (Number(next.expires) > 0) c.expires = Number(next.expires);
  if (next.accountId) c.accountId = String(next.accountId);
  try {
    if (existsSync(CRED_FILE) && !existsSync(`${CRED_FILE}.gw-bak`)) copyFileSync(CRED_FILE, `${CRED_FILE}.gw-bak`);
  } catch {}
  const tmp = `${CRED_FILE}.gw-tmp`;
  writeFileSync(tmp, yaml.dump(doc, { lineWidth: -1, noRefs: true }), 'utf8');
  renameSync(tmp, CRED_FILE);
}

// pi-ai CredentialStore over the DSH credential record (shared with the DSH plugin).
let credLock = Promise.resolve();
const credentialStore = {
  async read(providerId) {
    if (providerId !== 'openai-codex') return undefined;
    const c = readCred();
    return c ?? undefined;
  },
  async list() {
    return readCred() ? [{ providerId: 'openai-codex', type: 'oauth' }] : [];
  },
  modify(providerId, fn) {
    const run = async () => {
      const cur = providerId === 'openai-codex' ? (readCred() ?? undefined) : undefined;
      const next = await fn(cur);
      if (providerId === 'openai-codex' && next) writeCred(next);
      return next ?? cur;
    };
    const p = credLock.then(run, run);
    credLock = p.catch(() => {});
    return p;
  },
  async delete() {},
};

const baseProvider = openaiCodexProvider();
const templateModels = baseProvider.getModels();

function readCatalogModels() {
  try {
    const dir = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'state', 'codex-subscription', 'model-catalog');
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      const o = JSON.parse(readFileSync(join(dir, f), 'utf8'));
      const raws = o?.rawCatalog?.models;
      if (Array.isArray(raws) && raws.length) return raws;
    }
  } catch {}
  return null;
}

/* 新模型（GPT-6.3-Astra / 6.2 / 6.1 / 6 …）在 pi-ai 静态目录里没有 —— 按插件的远程目录建 Model 对象 */
function buildModels() {
  const raws = readCatalogModels();
  const tpl = templateModels.find((m) => m.id === 'gpt-6-astra') ?? templateModels[0];
  if (!raws || !tpl) return templateModels;
  const out = [];
  const seen = new Set();
  for (const m of raws) {
    const id = String(m?.slug ?? '').trim();
    if (!id || seen.has(id)) continue;
    if (m.visibility !== 'list' && id !== 'gpt-reserve') continue; // 和 DSH 模型选择器同口径
    seen.add(id);
    const levels = Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : [];
    const efforts = levels.map((x) => (typeof x === 'string' ? x : x?.effort)).filter(Boolean);
    const mods = Array.isArray(m.input_modalities) ? m.input_modalities : ['text', 'image'];
    const input = mods.filter((x) => x === 'text' || x === 'image');
    const def = m.default_reasoning_level && m.default_reasoning_level !== 'none' ? m.default_reasoning_level : undefined;
    out.push({
      ...tpl,
      id,
      name: String(m.display_name || id),
      input: input.length ? input : ['text'],
      reasoning: efforts.length > 0,
      ...(def ? { defaultReasoningEffort: def } : {}),
      ...(Number(m.context_window) > 0 ? { contextWindow: Number(m.context_window) } : {}),
      ...(Number(m.max_context_window) > 0 ? { maxContextWindow: Number(m.max_context_window) } : {}),
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    });
  }
  return out.length ? out : templateModels;
}

const allModels = buildModels();
const models = createModels({ credentials: credentialStore });
models.setProvider({ ...baseProvider, getModels: () => allModels });
const modelList = () => allModels;

const zeroUsage = () => ({
  input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
});

const textOf = (c) => {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    return c.map((p) => (typeof p === 'string' ? p : p?.type === 'text' ? String(p.text ?? '') : '')).join('');
  }
  return '';
};

function toContext(body, modelId) {
  const msgs = Array.isArray(body.messages) ? body.messages : [];
  let systemPrompt = '';
  const out = [];
  const toolNames = new Map();
  for (const m of msgs) {
    if (!m) continue;
    if (m.role === 'system' || m.role === 'developer') {
      const t = textOf(m.content);
      if (t) systemPrompt += (systemPrompt ? '\n\n' : '') + t;
      continue;
    }
    if (m.role === 'user') {
      /* OpenAI content 数组里的 image_url(data:…;base64,…) → pi-ai 的 { type:'image', data, mimeType }；
       * 不转的话识图请求过来只剩文字，模型根本没看到图 */
      const parts = [];
      if (Array.isArray(m.content)) {
        for (const p of m.content) {
          if (p?.type === 'text') parts.push({ type: 'text', text: String(p.text ?? '') });
          else if (p?.type === 'image_url') {
            const u = String(p?.image_url?.url ?? p?.image_url ?? '');
            const mm = /^data:([^;,]+);base64,(.+)$/s.exec(u);
            if (mm) parts.push({ type: 'image', mimeType: mm[1], data: mm[2] });
          }
        }
      } else {
        parts.push({ type: 'text', text: textOf(m.content) });
      }
      if (!parts.length) parts.push({ type: 'text', text: '' });
      out.push({ role: 'user', content: parts, timestamp: Date.now() });
      continue;
    }
    if (m.role === 'assistant') {
      const content = [];
      const t = textOf(m.content);
      if (t) content.push({ type: 'text', text: t });
      for (const tc of Array.isArray(m.tool_calls) ? m.tool_calls : []) {
        const fn = tc?.function ?? {};
        let args = {};
        try {
          args = fn.arguments ? JSON.parse(fn.arguments) : {};
        } catch {
          args = {};
        }
        content.push({ type: 'toolCall', id: String(tc?.id ?? ''), name: String(fn.name ?? ''), arguments: args });
        if (tc?.id) toolNames.set(String(tc.id), String(fn.name ?? ''));
      }
      if (!content.length) content.push({ type: 'text', text: '' });
      out.push({
        role: 'assistant', content, api: 'openai-codex-responses', provider: 'openai-codex',
        model: modelId, usage: zeroUsage(), stopReason: 'stop', timestamp: Date.now(),
      });
      continue;
    }
    if (m.role === 'tool') {
      out.push({
        role: 'toolResult', toolCallId: String(m.tool_call_id ?? ''),
        toolName: toolNames.get(String(m.tool_call_id ?? '')) ?? '',
        content: [{ type: 'text', text: textOf(m.content) }], isError: false, timestamp: Date.now(),
      });
    }
  }
  const tools = (Array.isArray(body.tools) ? body.tools : [])
    .filter((t) => t?.type === 'function' && t.function?.name)
    .map((t) => ({
      name: String(t.function.name),
      description: String(t.function.description ?? ''),
      parameters: t.function.parameters ?? { type: 'object', properties: {} },
    }));
  return { systemPrompt, messages: out, tools };
}

const pickReasoning = (body) => {
  const eff = String(body.reasoning_effort ?? '').toLowerCase();
  if (['low', 'medium', 'high', 'minimal', 'xhigh', 'max'].includes(eff)) return eff;
  if (body.thinking?.type === 'disabled') return 'low';
  return 'medium';
};

const pickModel = (name) => {
  const list = modelList();
  const want = String(name || '').trim();
  return list.find((m) => m.id === want) ?? list.find((m) => m.id === DEFAULT_MODEL) ?? list[0];
};

function sseSend(res, obj) {
  /* 客户端（bot）超时/中止后 res 已断 ⇒ 直接 write 会抛错 / 发 error 事件把进程搞死 */
  try {
    if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(obj)}\n\n`);
  } catch (e) { glog('sseSend error', String(e?.message ?? e)); }
}

function chatChunk(delta, finish = null) {
  return { object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] };
}

function sseEnd(res) {
  try { if (!res.writableEnded && !res.destroyed) res.end('data: [DONE]\n\n'); } catch {}
}

async function handleChat(req, res, body) {
  const model = pickModel(body.model);
  if (!model) throw new Error('no openai-codex model available');
  const context = toContext(body, model.id);
  if (!body.stream) {
    const r = await models.completeSimple(model, context, {
      reasoning: pickReasoning(body),
      maxTokens: Number(body.max_tokens) > 0 ? Number(body.max_tokens) : undefined,
      tools: context.tools, toolChoice: body.tool_choice ?? undefined,
      fetch: proxyFetch,
    });
    const content = [];
    const toolCalls = [];
    for (const b of r.content ?? []) {
      if (b.type === 'text') content.push(b.text);
      else if (b.type === 'thinking') content.push(`<think>${b.thinking ?? ''}</think>`);
      else if (b.type === 'toolCall') {
        toolCalls.push({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.arguments ?? {}) } });
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      id: `chatcmpl-${Date.now()}`, object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: model.id,
      choices: [{ index: 0, message: { role: 'assistant', content: content.join('') || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) }, finish_reason: toolCalls.length ? 'tool_calls' : 'stop' }],
      usage: r.usage ? { prompt_tokens: r.usage.input ?? 0, completion_tokens: r.usage.output ?? 0, total_tokens: r.usage.totalTokens ?? 0 } : undefined,
    }));
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive',
  });
  sseSend(res, { id: `chatcmpl-${Date.now()}`, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: model.id, choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] });

  let toolIdx = 0;
  let finish = 'stop';
  let usage = null;
  try {
    const s = models.streamSimple(model, context, {
      reasoning: pickReasoning(body),
      maxTokens: Number(body.max_tokens) > 0 ? Number(body.max_tokens) : undefined,
      tools: context.tools, toolChoice: body.tool_choice ?? undefined,
      fetch: proxyFetch,
    });
    for await (const ev of s) {
      switch (ev.type) {
        case 'text_delta':
          if (ev.delta) sseSend(res, chatChunk({ content: ev.delta }));
          break;
        case 'thinking_delta':
          if (ev.delta) sseSend(res, chatChunk({ reasoning_content: ev.delta }));
          break;
        case 'toolcall_end': {
          const tc = ev.toolCall ?? {};
          sseSend(res, chatChunk({
            tool_calls: [{ index: toolIdx++, id: String(tc.id ?? `call_${toolIdx}`), type: 'function', function: { name: String(tc.name ?? ''), arguments: JSON.stringify(tc.arguments ?? {}) } }],
          }));
          finish = 'tool_calls';
          break;
        }
        case 'done':
          if (ev.reason) finish = ev.reason;
          break;
        case 'error':
          sseSend(res, { error: { message: String(ev.error?.errorMessage ?? 'codex stream error') } });
          break;
        default:
          break;
      }
    }
    const final = await s.result().catch(() => null);
    if (final?.usage) {
      usage = { prompt_tokens: final.usage.input ?? 0, completion_tokens: final.usage.output ?? 0, total_tokens: final.usage.totalTokens ?? 0 };
    }
    const fr = finish === 'toolUse' ? 'tool_calls' : finish === 'length' ? 'length' : finish === 'error' ? 'stop' : 'stop';
    const last = { object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: fr }] };
    if (usage) last.usage = usage;
    sseSend(res, last);
    sseEnd(res);
  } catch (e) {
    glog('chat err', model.id, String(e?.message ?? e));
    sseSend(res, { error: { message: String(e?.message ?? e) } });
    sseEnd(res);
  }
}

const server = http.createServer(async (req, res) => {
  res.on('error', (e) => glog('res error', String(e?.message ?? e)));
  req.on('error', (e) => glog('req error', String(e?.message ?? e)));
  const url = String(req.url || '').split('?')[0];
  try {
    if (req.method === 'GET' && url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: modelList().map((m) => ({ id: m.id, object: 'model', owned_by: 'openai-codex' })) }));
      return;
    }
    if (req.method === 'POST' && url === '/v1/chat/completions') {
      let raw = '';
      for await (const ch of req) raw += ch;
      const body = JSON.parse(raw || '{}');
      await handleChat(req, res, body);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'not found' } }));
  } catch (e) {
    try { if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message: String(e?.message ?? e) } })); } catch {}
  }
});

server.on('clientError', (err, socket) => { try { socket.destroy(); } catch {} });

server.listen(PORT, HOST, () => {
  const msg = `[codex-gateway] listening on http://${HOST}:${PORT}/v1 | models: ${modelList().map((m) => m.id).join(', ')}`;
  console.log(msg);
  glog(msg);
});
