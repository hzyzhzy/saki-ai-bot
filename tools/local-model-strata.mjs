/* ⚠️ 2026-12-09：**本地大模型（Strata 引擎）的统一启动器**
 *
 * ## 为什么单独一个文件，而不去改 `tools/local-model.mjs`
 *
 *   `local-model.mjs` 是 **llama-server 专属**的：参数是 `-ngl / -ctk / -cms` 那一套，
 *   `gpuLayers()` 还要去解析 `llama-server.log` 里的卸载层数。Strata 完全是另一种东西：
 *
 *   · 可执行文件 = `python.exe serve/server.py --engine strata --config <profile>.json`
 *   · 配置 = 两个 JSON（fast / long），参数全在 JSON 的 `args` 数组里
 *   · 状态 = 直接问 `GET /v1/models`，没有日志解析那一套
 *   · 上下文 / KV / 专家缓存全由 JSON 决定，运行期改不了（改完要重启）
 *
 *   ⇒ 硬塞进同一个文件只会把两边都搅浑，所以**并存**：想切回 4B 就把
 *     `config.llm.local.engine` 改回 `'llama'`，这套一个字都不用动 ✓
 *
 * ## 档位（2026-12-09 定稿：IQ4_XS + 真 MTP + 32K）
 *
 *   | profile | decode | prefill | 上下文 |
 *   | --- | --- | --- | --- |
 *   | `iq4`（在用） | **42~48 tok/s** | 4K 908 / 16K 992 tok/s | **32K** |
 *   | 同配置关掉 MTP | 36 左右 | 同 | 同 |
 *   | `iq3` | 档位 JSON 还在，但 IQ3_XXS 的 pack / trunk 已删 ⇒ 跑不起来 | — | — |
*   | `long` / `fast` | 旧档，trunk 已删 ⇒ 跑不起来，仅留参考 | — | — |
*
* ⚠️ 2026-12-09 把在用档从 IQ3_XXS 换成 IQ4_XS，依据是一次同硬件同参数的对拍（只换量化）：
*   decode 40.4 → 46.7 tok/s、prefill 16K 936 → 992、CPU 池 88µs/15.3GB/s → 50µs/34.1GB/s。
*   真因就是 llama.cpp#9644 说的：IQ3 的专家丢给 CPU 算比 IQ4 慢近一倍。
*
* ⚠️ 上下文用 32K 而不是 64K：同一条件下 32K = 48.2、64K = 46.7
*   （expert cache 496 vs 361 个 slot），64K 只多了上限，短对话并不更快。
*   再配 `--lookup-max-t 5`：砍掉 12 宽的那把 verify graph，省 VRAM 换 slot；
*   实测聊天文本下 `--lookup-chain` 几乎不触发（0/256 窗口），别开。
 *
 *   ### 三个必须项（少一个就掉一半，全是实测踩出来的）
 *   1. **`--pool-affinity p-cores`** —— 不设就用上 4 个 E 核；MoE 专家是同步算的、
 *      最慢的核定速度 ⇒ CPU 池从 88 µs 退化到 2210 µs，decode 36 → 16。
 *   2. **不要加 `--kv-resident`** —— 它把整个 KV 钉在 pinned RAM、吃光内存带宽
 *      （实测 CPU 池 91 µs/15.3 GB/s → 1931 µs/0.7 GB/s，19 倍）⇒ decode 42 → 21。
 *   3. **MTP 要通过 profile 顶层 `qwen4_mtp` 键配置**，不是 args 里的 `--mtp`
 *      （`serve/qwen4_kind.py` 会把 args 里的 `--mtp` 删掉换成 `--spec 2`）。
 *      且 `model_name` 必须写成 `Qwen4-35B-A3B-UD-IQ4_XS` 才解析得出 build，
 *      否则按 .strata 构建检查、要求 mtp 是单文件 ⇒ 静默关掉投机。
 *      runtime 目录要有 dense.bin（`tools/mtp_qwen4_rt.py --gguf mtp-...-Q8_0.gguf`，只吃 Q8_0）。
 *
 *   ### 试过但**没用**的（别再试）
 *   `--deterministic`（26）、`--pool-affinity measure/all`（9~19）、`--spec` 4/6（都差于 3）、
 *   `--pcie-frac` 手调（自动更优）、`--vram-reserve-mib` 768~1344（同 384）、
 *   `--adapt-every 0`（命中率掉到 21% 但速度不变 ⇒ 命中率不是瓶颈）。
 *
 *   ⚠️ **必须用 WMI 启动**（`Start-Process` 起 bat 会被 DSH job 收走）：
 *   `Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine='cmd.exe /c "C:\Strata\start-qwen4-iq3.bat"'; CurrentDirectory='C:\Strata'}`
 *   ⚠️ `STRATA_RESIDENT_HEADROOM_GIB=2` 更快但会把内存榨干、verify 崩（3 才稳）。
 */
import { existsSync, statSync, readFileSync, writeFileSync, openSync, closeSync, readSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

/** ⚠️ 路径全部可改；改完重启 webui 生效（卡片上会原样显示，方便核对） */
export const CONFIG = {
  engine: 'strata',
  python: 'C:\\Strata\\app\\control\\python\\python.exe',
  server: 'C:\\Strata\\app\\control\\serve\\server.py',
  /** 两个档位的 JSON（切换档位 = 换这一个文件，然后重启） */
  profiles: {
    iq4: 'C:\\Strata\\app\\control\\strata-qwen4-iq4-long.json',
    fast: 'C:\\Strata\\app\\control\\strata-qwen4-fast.json',
    long: 'C:\\Strata\\app\\control\\strata-qwen4-long.json',
  },
  /** 默认档位（界面没选过时用这个） */
  defaultProfile: 'iq4',
  port: 8080,
  host: '127.0.0.1',
  alias: 'qwen4-35b-a3b',
  log: 'C:\\Strata\\serve-iq4test.log',
  /** 档位选择的落盘位置（webui 进程重启后还记得选的是哪个） */
  prefs: join(ROOT, 'state', 'local-strata.json'),
};

/* ── 档位选择 ─────────────────────────────────────────────── */

export function readPrefs() {
  try {
    const j = JSON.parse(readFileSync(CONFIG.prefs, 'utf8')) || {};
    return { profile: CONFIG.profiles[j.profile] ? j.profile : CONFIG.defaultProfile };
  } catch {
    return { profile: CONFIG.defaultProfile };
  }
}

export function setProfile(name) {
  const p = String(name ?? '').trim();
  if (!CONFIG.profiles[p]) throw new Error(`没有这个档位：${p}（只有 ${Object.keys(CONFIG.profiles).join(' / ')}）`);
  const cur = readPrefs();
  writeFileSync(CONFIG.prefs, JSON.stringify({ ...cur, profile: p }, null, 2), 'utf8');
  return { ok: true, profile: p, needsRestart: true };
}

/** 当前档位的 JSON 路径 */
export function profileFile(name) {
  const p = name || readPrefs().profile;
  return CONFIG.profiles[p] ?? CONFIG.profiles[CONFIG.defaultProfile];
}

/** 从档位 JSON 里读出给人看的关键参数（不启动也能显示） */
export function profileInfo(name) {
  const p = name || readPrefs().profile;
  const file = profileFile(p);
  const out = { name: p, file, exists: false, ctx: 0, kv: '', reserve: '', mtp: false, prefill: '' };
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'));
    const a = Array.isArray(j.args) ? j.args : [];
    const at = (f) => {
      const i = a.indexOf(f);
      return i >= 0 ? String(a[i + 1] ?? '') : '';
    };
    out.exists = true;
    out.ctx = Number(at('--max-context')) || 0;
    out.kv = at('--kv');
    out.reserve = at('--vram-reserve-mib');
    out.mtp = a.includes('--mtp');
    out.prefill = at('--prefill');
  } catch {}
  return out;
}

/* ── 探活 ─────────────────────────────────────────────────── */

async function portAlive(port = CONFIG.port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/v1/models`, { signal: AbortSignal.timeout(2500) });
    return r.ok;
  } catch {
    return false;
  }
}

/* ⚠️ 和 llama 版一样：卡片 2 秒刷新，**不能每次都真跑推理**。
 *   `tps` 就是这次探活测出来的，卡片上那个"实时速度" ✓ */
let probeCache = { at: 0, v: { ok: false, error: '还没测' } };

/* ⚠️ 2026-12-09 **真修**（用户又问「为什么 webui 还是显示 30tok/s」）：
 *   上一次只把结论写进了注释、`max_tokens` 仍是 24 ⇒ 卡片一直停在 24~30。
 *   实测对照（同一台机、同一档位）：24 token 探活 = 24~30（样本太小）、
 *   600 token 真实请求 = 42~48。现在提示词强制长输出 + max_tokens 320 ⇒ 探活能测到真实区间；
 *   一次探活约 8 秒，所以缓存从 120s 放宽到 300s ✓ */
export async function probe(timeoutMs = 60000) {
  const t0 = Date.now();
  try {
    const r = await fetch(`http://127.0.0.1:${CONFIG.port}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: CONFIG.alias,
        /* ⚠️ 提示词要**强制长输出** —— 「用一句话介绍你自己」19 个 token 就说完了，
         *   样本太小、tps 只有真实值的一半（实测 23 vs 46）⇒ 卡片上的数字看着像坏了 ✓ */
        messages: [{ role: 'user', content: '详细解释数据库 B 树索引的工作原理，至少 300 字，分点说明。' }],
        /* ⚠️ 2026-12-09 修（用户问「为什么 webui 还显示 24.6」）——
         *   原来的 `max_tokens: 24` 太小：固定开销摊不薄，实测 300 token 是 42~46，
         *   24 token 只剩 24 左右 ⇒ 卡片上的"实时速度"看着像坏了，其实是样本太小。
         *   ⚠️ 还必须显式带 `reasoning_effort: 'none'` —— 主聊天的 thinkingBudget
         *     现在是 3000（映射成 medium），24~64 个 token 会被思考链**全吃掉**，
         *     测出来的就不是正文速度了 ✓ */
        max_tokens: 320,
        reasoning_effort: 'none',
        stream: false,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) {
      const t = await r.text().catch(() => '');
      return { ok: false, ms: Date.now() - t0, error: `HTTP ${r.status} ${t.slice(0, 120)}` };
    }
    const j = await r.json();
    const t = j?.timings ?? {};
    return {
      ok: true,
      ms: Date.now() - t0,
      tps: Number(t.predicted_per_second ?? 0),
      prefillMs: Number(t.prompt_ms ?? 0),
      prefillTps: Number(t.prompt_per_second ?? 0),
      outTokens: Number(t.predicted_n ?? 0),
    };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: e.message };
  }
}

/* ── 进程（只按端口找，不按命令行匹配）───────────────────── */

/** ⚠️ 和 llama 版同一个理由：PowerShell / WMI 每次调用都会闪一个 conhost。
 *   这里用 `netstat -ano`（execFileSync，不弹窗）拿占用端口的 PID。 */
export function processes() {
  const out = [];
  try {
    const txt = execFileSync('netstat', ['-ano'], { encoding: 'utf8', windowsHide: true, timeout: 8000 });
    for (const line of txt.split(/\r?\n/)) {
      if (!line.includes('LISTENING')) continue;
      if (!line.includes(`:${CONFIG.port} `)) continue;
      const cols = line.trim().split(/\s+/);
      const pid = Number(cols[cols.length - 1]);
      if (pid > 0) out.push({ ProcessId: pid });
    }
  } catch {}
  return out;
}

/* ── 从引擎日志里读「最近一次真实请求」的 prefill 速度 ──────────
 *
 * ⚠️ 2026-12-09：卡片上不能拿 `probe()` 的 prefill 速度 —— 探活只有 44 token 的提示词，
 *   测出来 51~76 tok/s，而真实 3 万 token 的提示词是 1,200~1,600 tok/s，差 20 倍 ✗
 *   ⇒ 直接读引擎日志最后一条 `prompt N tokens = … in X ms (Y tok/s)`，**真值且零开销** ✓
 *   找不到（模型刚起、还没请求过）就返回 null，卡片显示「—」。
 */
export function lastPrefill() {
  try {
    /* ⚠️ 要读**引擎自己的日志**（档位 JSON 的 `log` 字段），不是 server.py 的 serve-iq4.log ——
     *   `prompt N tokens = …` 那行只有引擎写，serve 日志里没有（第一版就踩了这个，返回 null）✗ */
    let logFile = CONFIG.log;
    try {
      const cfg = JSON.parse(readFileSync(profileFile(), 'utf8'));
      if (cfg.log) logFile = cfg.log;
    } catch {}
    const size = statSync(logFile).size;
    const want = Math.min(size, 200 * 1024); // 只读尾部 200 KB
    const buf = Buffer.alloc(want);
    const fd = openSync(logFile, 'r');
    try {
      readSync(fd, buf, 0, want, size - want);
    } finally {
      closeSync(fd);
    }
    const text = buf.toString('utf8');
    const re = /prompt (\d+) tokens = (?:(\d+) reused \+ )?(\d+) read in (\d+) ms \(([\d.]+) tok\/s\)/g;
    let m;
    let any = null; // 最近一条（可能是 27 token 的探活）
    let big = null; // 尾部里 **prompt 最大**的那条 —— 越大越能代表真实 prefill 能力
    while ((m = re.exec(text))) {
      const rec = {
        promptN: Number(m[1]),
        reused: Number(m[2] ?? 0),
        readN: Number(m[3]),
        ms: Number(m[4]),
        tps: Number(m[5]),
      };
      any = rec;
      if (!big || rec.promptN > big.promptN) big = rec;
    }
    /* ⚠️ 优先给 **prompt 最大**那条：探活请求只有 27~44 token，prefill 只有 50~76 tok/s，
     *   拿它当卡片上的 prefill 会被误判成"引擎很慢"✗
     *   2,630 token 是 267 tok/s、31,000 token 是 1,225 tok/s —— 越大越接近真实能力 ✓ */
    return big ?? any;
  } catch {
    return null;
  }
}

/* ── 状态（字段与 llama 版对齐，前端不用改）──────────────── */

export async function status() {
  const procs = processes();
  const alive = await portAlive();
  let models = [];
  if (alive) {
    try {
      const r = await fetch(`http://127.0.0.1:${CONFIG.port}/v1/models`, { signal: AbortSignal.timeout(2500) });
      const j = await r.json();
      models = (j?.data ?? []).map((x) => x.id);
    } catch {}
  }

  /* ⚠️ 预热期的速度会明显偏低（专家路由缓存还没学热），这**不是故障**。
   *   卡片上照实报，别拿第一次的数字下结论 ✓ */
  const now = Date.now();
  /* ⚠️ 2026-12-09 修（用户：「刷新了，还是卡着的」）——
   *   上面把缓存统一设成 300 秒时没区分成功和失败，于是**一次探活超时会在界面上冻 5 分钟**：
   *   引擎明明 0.9 秒就能应答，卡片却一直写「推理不响应」。
   *   现在：成功缓存 300 秒（探活本身要跑 320 token，别太勤）；
   *         失败只缓存 10 秒 —— 超时多半是撞上了长 prefill 在排队，
   *         十几秒后它就恢复正常了，界面要能自己回来 ✓ */
  const cacheMs = probeCache.v && probeCache.v.ok ? 300000 : 10000;
  if (alive && !(probeCache.at && now - probeCache.at < cacheMs)) {
    probeCache = { at: now, v: await probe() };
  }
  const pr = alive ? probeCache.v : { ok: false, ms: 0, error: '没在跑' };

  const prefs = readPrefs();
  const info = profileInfo(prefs.profile);
  return {
    engine: 'strata',
    ok: alive,
    infer: pr.ok,
    inferMs: pr.ms,
    inferError: pr.ok ? '' : pr.error,
    /** 生成速度（token/秒）—— 卡片上的「实时速度」 */
    tps: pr.ok ? pr.tps : 0,
    prefillMs: pr.ok ? pr.prefillMs : 0,
    prefillTps: pr.ok ? pr.prefillTps : 0,
    /* ⚠️ 真实 prefill：读引擎日志里 **prompt 最大**那条（零开销、是真值）。
     *   探活的 prefillTps 只有 50~76，不能当"引擎的 prefill 能力"显示 ✓ */
    realPrefill: lastPrefill(),
    gpuLayers: null, // Strata 没有"卸载层数"这个概念
    port: CONFIG.port,
    alias: CONFIG.alias,
    model: info.file,
    modelName: `Qwen4-35B-A3B · ${prefs.profile}`,
    modelGB: 0,
    models,
    pids: procs.map((p) => Number(p.ProcessId)),
    startedAt: '',
    cmd: alive
      ? [`"${CONFIG.python}"`, '-u', `"${CONFIG.server}"`, '--engine', 'strata', '--config', `"${info.file}"`, '--port', String(CONFIG.port), '--host', CONFIG.host].join(' ')
      : '',
    profile: prefs.profile,
    profiles: Object.keys(CONFIG.profiles),
    profileInfo: info,
    log: CONFIG.log,
    config: { ...CONFIG },
  };
}

/* ── 起 / 停 / 重启 ───────────────────────────────────────── */

/** 等端口真的能应答（启动要 40~90 秒：要读 19 GB 权重 + 16 GB 专家进 RAM） */
async function waitReady(timeoutMs = 240000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await portAlive()) return true;
    await new Promise((r) => setTimeout(r, 2000));
  }
  return false;
}

export async function start(profile) {
  if (await portAlive()) return { ok: true, already: true, ...(await status()) };
  if (!existsSync(CONFIG.python)) throw new Error(`python 不存在：${CONFIG.python}`);
  if (!existsSync(CONFIG.server)) throw new Error(`server.py 不存在：${CONFIG.server}`);
  const file = profileFile(profile);
  if (!existsSync(file)) throw new Error(`档位配置不存在：${file}`);

  /* ⚠️ detached + windowsHide：活过本进程（webui 重启不该带走模型），且**零窗口** */
  const fd = openSync(CONFIG.log, 'a');
  const child = spawn(
    CONFIG.python,
    ['-u', CONFIG.server, '--engine', 'strata', '--config', file, '--port', String(CONFIG.port), '--host', CONFIG.host],
    { cwd: dirname(CONFIG.server), detached: true, windowsHide: true, stdio: ['ignore', fd, fd] },
  );
  child.unref();
  closeSync(fd);
  const ready = await waitReady();
  return { ok: ready, pid: child.pid, ready, ...(await status()) };
}

export async function stop() {
  const procs = processes();
  if (!procs.length) return { ok: true, already: true };
  const killed = [];
  for (const p of procs) {
    try {
      execFileSync('taskkill', ['/PID', String(p.ProcessId), '/F'], { windowsHide: true, timeout: 8000 });
      killed.push(p.ProcessId);
    } catch {}
  }
  /* ⚠️ serve 是父进程，引擎（strata.exe）是子进程 —— 父被杀了子进程还在，要一起收。
   *   这里只按**端口**找 serve，引擎那边由 serve 自己退出（它监听父进程）。 */
  for (let i = 0; i < 20; i++) {
    if (!(await portAlive())) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  probeCache = { at: 0, v: { ok: false, error: '还没测' } };
  return { ok: !(await portAlive()), killed };
}

export async function restart(profile) {
  await stop();
  await new Promise((r) => setTimeout(r, 3000));
  return start(profile);
}
