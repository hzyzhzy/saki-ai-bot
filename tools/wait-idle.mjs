/**
 * **重启前等模型空闲**（2026-11-27 加，用户：「重启的时候能不能不要打断模型的生成过程」）
 *
 * 为什么需要：重启是 `Stop-Process -Force`（硬杀）——
 * 正在生成的那条会断在半句、直接丢掉。要减少损失，杀之前先等它把话说完。
 *
 * 判据来自 `GET /api/busy`（`llm.js` 的 `ACTIVE_CALLS`）：
 *   · 计数包含**所有**模型调用（主聊天 / 说话判断 / 识图 / 润色 / 总结）
 *   · 三个号各查各的端口（3099 / 3100 / 3101），**全部为 0** 才算空闲
 *
 * 用法（重启前）：
 *   node tools/wait-idle.mjs            # 默认最多等 30 秒，每 2 秒查一次
 *   node tools/wait-idle.mjs 60         # 最多等 60 秒
 *
 * 退出码：
 *   0 = 已经空闲（可以杀了）
 *   1 = 等超时了（还有活没干完 —— 这时杀会丢，但通常也只能杀）
 *   2 = 一个号都没连上（进程可能本来就没跑，直接重启就行）
 */
const PORTS = [
  { port: 3099, qq: '10000002' },
  { port: 3100, qq: '10000013' },
  { port: 3101, qq: '10000014' },
];

const maxSec = Math.max(5, Number(process.argv[2]) || 30);
const everyMs = 2000;
const deadline = Date.now() + maxSec * 1000;

/** 查一个端口；连不上返回 null（那个号没跑） */
async function busyOf(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/busy`, {
      signal: AbortSignal.timeout(2500),
    });
    if (!r.ok) return null;
    const j = await r.json();
    return Number.isFinite(j?.busy) ? Number(j.busy) : null;
  } catch {
    return null;
  }
}

let lastLine = '';
let sawAny = false;

while (true) {
  const rows = await Promise.all(PORTS.map(async (p) => ({ ...p, busy: await busyOf(p.port) })));
  const alive = rows.filter((x) => x.busy !== null);
  if (alive.length) sawAny = true;
  const total = alive.reduce((a, x) => a + x.busy, 0);
  const line =
    `[等空闲] ` +
    rows.map((x) => `${x.qq}=${x.busy === null ? '没跑' : x.busy}`).join(' ') +
    ` ｜ 合计 ${total}`;
  // 只在变化时打一行，别刷屏
  if (line !== lastLine) {
    console.log(line);
    lastLine = line;
  }
  if (sawAny && total === 0) {
    console.log('[等空闲] ✅ 全都停了，可以重启');
    process.exit(0);
  }
  if (Date.now() > deadline) {
    console.log(`[等空闲] ⚠️ 等了 ${maxSec} 秒还有活没干完 —— 再等下去就得不偿失了，直接重启吧`);
    process.exit(1);
  }
  await new Promise((r) => setTimeout(r, everyMs));
}
