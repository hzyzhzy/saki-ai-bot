// 群任务的模型选择只作用于本次执行，不修改聊天模型或全局默认。
import { config } from './config.js';

/* ⚠️⚠️⚠️ 2026-11-29 加：**实时模型列表**（用户：「要能真实读到实时列表」）——
 *
 *   现场：他让她「用 GPT-6.2 Astra 做」，`config.yml` 里手写着这个映射、解析也通过了，
 *   但 DSH 那边报 `provider "chihaya2" resolves no models; the installed catalog
 *   does not describe this route` ⇒ 配置里"有"、对方"没有" ⇒ 白跑一趟 ✗
 *   而手写清单**天生会过时**（对方上新模型 / 下线旧模型，这里都不会知道）。
 *
 *   ⇒ 启动时 + 每 10 分钟，**直接问中转站的 `/v1/models`** 拿真实列表：
 *     · 解析（`resolveTaskModel`）认**实时列表里的任何 id** ⇒ 他说哪个型号都认得出；
 *     · 展示只列前 12 个（列表可能几十个，全塞进工具说明会爆 token ✗）；
 *     · 拉不到（网络 / 429 / 没配 key）⇒ 退回 `config.agent.models` 手写清单，功能不瘫 ✓
 */
let liveIds = [];
let liveAt = 0;

/** 中转站那一家（baseURL 里带 chihaya 的优先；没有再退第一个非本地 provider） */
function relayProvider() {
  const list = Array.isArray(config.llm?.providers) ? config.llm.providers : [];
  return (
    list.find((p) => /chihaya/i.test(String(p?.baseURL ?? ''))) ??
    list.find(
      (p) =>
        /^https?:/i.test(String(p?.baseURL ?? '')) &&
        !/127\.0\.0\.1|localhost/i.test(String(p.baseURL ?? '')),
    ) ??
    null
  );
}

async function refreshLive() {
  const p = relayProvider();
  const base = String(p?.baseURL ?? '').replace(/\/+$/, '');
  if (!base) return;
  try {
    const r = await fetch(base + '/models', {
      headers: p?.apiKey ? { Authorization: 'Bearer ' + p.apiKey } : {},
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return;
    const j = await r.json();
    const ids = (Array.isArray(j?.data) ? j.data : Array.isArray(j) ? j : [])
      .map((x) => String(x?.id ?? '').trim())
      .filter(Boolean);
    if (ids.length) {
      liveIds = ids;
      liveAt = Date.now();
    }
  } catch {
    /* 拉不到就继续用手写清单，不报错 */
  }
}

/* 模块加载就拉一次（fire-and-forget），之后每 10 分钟刷一次 */
void refreshLive();
try {
  setInterval(refreshLive, 10 * 60 * 1000).unref?.();
} catch {}

/** 排查用：现在拿到的实时列表（ids 为空 = 还没拉到） */
export function liveModelIds() {
  return { ids: liveIds.slice(), at: liveAt };
}

/** `config.agent.models` 里那份手写清单（老路径，拉不到实时列表时兜底） */
function configuredChoices() {
  return (Array.isArray(config.agent?.models) ? config.agent.models : [])
    .filter(
      (x) =>
        x && typeof x.name === 'string' && typeof x.provider === 'string' && typeof x.model === 'string',
    )
    .map((x) => ({
      name: x.name.trim(),
      provider: x.provider.trim(),
      model: x.model.trim(),
      aliases: Array.isArray(x.aliases) ? x.aliases.filter((a) => typeof a === 'string') : [],
    }))
    .filter((x) => x.name && x.provider && x.model);
}

export function taskModelChoices() {
  const cfg = configuredChoices();
  if (!liveIds.length) return cfg;
  /* ⚠️ 实时列表里、手写清单没登记的那些 ⇒ 补进来（名字直接用 id）——
   *   他说「用 gpt-6.1-terra」也能认，不用先去改 config.yml ✓ */
  const known = new Set(cfg.map((x) => x.model.toLowerCase()));
  const prov = cfg[0]?.provider ?? 'chihaya2';
  /* ⚠️ 全量补进来（不截断）—— 解析要靠它认得出任何真实型号；
   *   提示词里只展示前 12 个（见 `tools-fc.js` 那处 slice）✓ */
  const extra = liveIds
    .filter((id) => !known.has(id.toLowerCase()))
    .map((id) => ({ name: id, provider: prov, model: id, aliases: [] }));
  return [...cfg, ...extra];
}

export function resolveTaskModel(requested) {
  const raw = String(requested ?? '').trim();
  if (!raw) return null;
  const key = (x) => String(x).trim().toLowerCase().replace(/\s+/g, '');
  const all = taskModelChoices();
  let matches = all.filter((x) =>
    [x.name, x.model, `${x.provider}/${x.model}`, ...x.aliases].some((a) => key(a) === key(raw)),
  );
  /* ⚠️ 精确没命中 ⇒ 允许"包含式"兜底（他说「Astra」/「6.2astra」这种半截名字）；
   *   ⚠️ 只有**唯一**命中才算，命中多个仍然报"请明确型号" —— 别替她猜 ✗ */
  if (matches.length !== 1) {
    const k2 = key(raw);
    const loose = all.filter(
      (x) =>
        key(x.name).includes(k2) ||
        key(x.model).includes(k2) ||
        x.aliases.some((a) => key(a).includes(k2) || k2.includes(key(a))),
    );
    if (loose.length === 1) matches = loose;
  }
  if (matches.length !== 1) {
    throw new Error(
      `模型「${raw}」${matches.length ? '对应多个选项，请明确型号' : '不在可选列表中'}；未启动任务，也未替换成默认模型`,
    );
  }
  return matches[0];
}
