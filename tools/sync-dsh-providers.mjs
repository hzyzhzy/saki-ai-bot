/**
 * **把 `web` profile 的 provider 配置同步到干活用的 profile**（headless / agenttask）。
 *
 * ## 为什么必须有这个（2026-11-29）
 *
 * 用户在 GUI 里看得到「GPT-6.2 Astra」，可派活时 DSH 报：
 *   `provider "chihaya2" resolves no models; the installed catalog does not describe this route`
 * ⇒ 白跑一趟（7 秒退出码 1）。
 *
 * 真因：**模型配置只写在 `web` profile 的 patch 里**（那是 stravia 插件写进去的，
 * 注释原话：「chihaya2 原先只定义在 settings.yaml 里；设置层会覆盖配置层…这里给一份等价定义，
 * 并把该 provider 的 models 从 settings.yaml 移走，让本文件成为唯一来源」）。
 * 而 `agent-bridge.js` 派活用的是 `--profile headless`（`config.agent.profile` 默认值）⇒
 * 那份 patch 里只有一个 `system-prompt` 条目，**没有任何 provider** ✗
 *
 * ## 做法
 *
 * · 读 `web/cordis.patch.yml`，找出 `id: llm-pi-ai` 那个 loader 条目（递归搜，位置可能变）；
 * · headless / agenttask 里：有同 id 条目就**替换 config**，没有就**追加**；
 * · `web` 只读、绝不写（它由 stravia 插件维护）；
 * · 目标文件**先备份**（`.bak-provider-sync`），注释头原样保留（用 js-yaml 只处理 YAML 部分）；
 * · 全程幂等：内容没变就一个字节都不写 ✓
 *
 * ⚠️ 每次派活之前都会调一次（`agent-bridge.startRun` 里）—— 用户要求
 *   「每次动之前都自动复制一遍保证同步」。
 */
import { readFileSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import yaml from 'js-yaml';

const DSH_HOME =
  process.env.DSH_HOME ||
  join(process.env.LOCALAPPDATA || join(process.env.USERPROFILE || '.', 'AppData', 'Local'), 'DeepSeekHarness', '.dsh');

const ENTRY_ID = 'llm-pi-ai';

/** 递归找出数组/对象里 id === ENTRY_ID 的那个 loader 条目 */
function findEntry(node) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const it of node) {
      const hit = findEntry(it);
      if (hit) return hit;
    }
    return null;
  }
  if (node.id === ENTRY_ID && node.config) return node;
  for (const v of Object.values(node)) {
    const hit = findEntry(v);
    if (hit) return hit;
  }
  return null;
}

/** 读一个 patch 文件，拆成「注释头」+「YAML 正文」 */
function readPatch(p) {
  const text = readFileSync(p, 'utf8');
  const lines = text.split('\n');
  let cut = 0;
  while (cut < lines.length && (lines[cut].trim() === '' || lines[cut].trimStart().startsWith('#'))) cut += 1;
  const head = lines.slice(0, cut).join('\n');
  const body = lines.slice(cut).join('\n');
  let data = [];
  try {
    data = yaml.load(body) ?? [];
  } catch {
    data = [];
  }
  if (!Array.isArray(data)) data = [];
  return { head, data, raw: text };
}

function writePatch(p, head, data) {
  const next = `${head.replace(/\s+$/, '')}\n${yaml.dump(data, { lineWidth: 120, noRefs: true })}`;
  const old = readFileSync(p, 'utf8');
  if (old === next) return { changed: false };
  try {
    copyFileSync(p, `${p}.bak-provider-sync`);
  } catch {}
  writeFileSync(p, next, 'utf8');
  return { changed: true };
}

/**
 * 同步一次。
 * @param {{profiles?: string[]}} opt 目标 profile（默认 headless + agenttask）
 * @returns {{ok:boolean, changed:string[], error?:string}}
 */
export function syncProviders(opt = {}) {
  const targets = Array.isArray(opt.profiles) && opt.profiles.length ? opt.profiles : ['headless', 'agenttask'];
  try {
    const webP = join(DSH_HOME, 'profiles', 'web', 'cordis.patch.yml');
    if (!existsSync(webP)) return { ok: false, changed: [], error: `找不到 ${webP}` };
    const src = findEntry(readPatch(webP).data);
    if (!src) return { ok: false, changed: [], error: 'web profile 里没有 llm-pi-ai 条目' };
    const changed = [];
    for (const name of targets) {
      const p = join(DSH_HOME, 'profiles', name, 'cordis.patch.yml');
      if (!existsSync(p)) continue;
      const { head, data } = readPatch(p);
      const i = data.findIndex((x) => x && typeof x === 'object' && x.id === ENTRY_ID);
      /* ⚠️ 深拷贝：yaml.dump 的引用共用会把两个 profile 的条目搅在一起 */
      const entry = JSON.parse(JSON.stringify(src));
      if (i >= 0) data[i] = { ...data[i], ...entry, config: entry.config };
      else data.push(entry);
      const r = writePatch(p, head, data);
      if (r.changed) changed.push(name);
    }
    return { ok: true, changed };
  } catch (e) {
    return { ok: false, changed: [], error: String(e?.message ?? e) };
  }
}

/* 命令行直接跑：node tools/sync-dsh-providers.mjs */
import { fileURLToPath } from 'node:url';
const _self = (() => {
  try {
    return fileURLToPath(import.meta.url);
  } catch {
    return '';
  }
})();
if (_self && process.argv[1] && _self === process.argv[1]) {
  const r = syncProviders();
  console.log(JSON.stringify(r, null, 2));
  if (!r.ok) process.exitCode = 1;
}
