// 直连 Minecraft 服务端的桥接客户端（dsh_mc_bridge mod，HTTP + X-DSH-Token）。
//
// 跟 mc-build.js 那条「客户端桥」不是一回事：
//   旧路 = 游戏里挂一个 Saki 的玩家客户端，读写 D:\...\inbox.json / outbox.json 交换请求，
//          受地块限制、单次最多 256 块、只能 8 种材料；
//   新路 = 直接打服务端 HTTP，任意坐标、任意模组方块、能强制加载远处区块、能读地形和区域。
//
// 这里只做「怎么跟桥接说话」，判断做什么一律交给模型（她自己调工具），别在代码里猜。

const DEFAULTS = { timeoutMs: 20000, placeTimeoutMs: 220000, readTimeoutMs: 110000 };

export function makeBridge(cfg = {}) {
  const host = String(cfg.host || '127.0.0.1');
  const port = Number(cfg.port) || 25580;
  const token = String(cfg.token || '');
  const baseUrl = `http://${host}:${port}`;

  async function req(path, { method = 'GET', body = null, timeoutMs = DEFAULTS.timeoutMs } = {}) {
    const headers = {};
    if (token) headers['X-DSH-Token'] = token;
    if (body !== null) headers['Content-Type'] = 'application/json';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const resp = await fetch(baseUrl + path, {
        method,
        headers,
        body: body === null ? undefined : JSON.stringify(body),
        signal: ctrl.signal,
      });
      const text = await resp.text();
      let json;
      try { json = JSON.parse(text); } catch {
        throw new Error(`桥接返回的不是 JSON（HTTP ${resp.status}）：${text.slice(0, 160)}`);
      }
      if (resp.status === 401) throw new Error('桥接拒绝了请求：token 不对或没配');
      return json;
    } catch (err) {
      if (err?.name === 'AbortError') throw new Error(`桥接 ${path} 超时（>${timeoutMs}ms）`);
      const code = String(err?.cause?.code ?? err?.message ?? err);
      if (/ECONNREFUSED|fetch failed|ENOTFOUND|ETIMEDOUT/i.test(code)) {
        throw new Error(`连不上 MC 桥接（${baseUrl}）：服务器没开 / 没装 dsh_mc_bridge / 地址不对`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    baseUrl,
    // 服务器整体状态：世界名、模组数、在线玩家（含坐标维度手持物）
    ping: () => req('/ping', { timeoutMs: 8000 }),
    // 单个方块：blockstate + BlockEntity NBT（会强制加载远处区块）
    block: (x, y, z, dim) => {
      const q = new URLSearchParams({ x: String(x), y: String(y), z: String(z) });
      if (dim) q.set('dim', String(dim));
      return req(`/state?${q}`);
    },
    // 找方块：按模组 / 关键词，可指定中心与半径
    find: (o = {}) => {
      const q = new URLSearchParams();
      for (const k of ['x', 'y', 'z', 'radius', 'vRadius', 'mod', 'q', 'dim']) {
        if (o[k] !== undefined && o[k] !== null) q.set(k, String(o[k]));
      }
      // ⚠️ 必须显式给：不传时服务端默认"只找模组方块"
      //    ⇒ 找 stone / oak_log 这种原版方块会永远返回 0 ✗（2026-12-04 实测）
      q.set('onlyMod', o.onlyMod ? '1' : '0');
      q.set('limit', String(o.limit ?? 120));
      return req(`/find?${q}`, { timeoutMs: DEFAULTS.readTimeoutMs });
    },
    // 地形表面高度采样（MOTION_BLOCKING + 顶层方块 ID）
    height: (x1, z1, x2, z2, step = 4, dim) => {
      const q = new URLSearchParams({ x1, z1, x2, z2, step: String(step) });
      if (dim) q.set('dim', String(dim));
      return req(`/height?${q}`, { timeoutMs: DEFAULTS.readTimeoutMs });
    },
    // 扫一块立方体里都有什么方块
    area: (o = {}) => {
      const q = new URLSearchParams();
      for (const k of ['x1', 'y1', 'z1', 'x2', 'y2', 'z2', 'q', 'mod', 'dim', 'limit']) {
        if (o[k] !== undefined && o[k] !== null) q.set(k, String(o[k]));
      }
      if (o.onlyMod !== undefined) q.set('onlyMod', o.onlyMod ? '1' : '0');
      if (o.includeBlocks !== undefined) q.set('includeBlocks', o.includeBlocks ? '1' : '0');
      return req(`/area?${q}`, { timeoutMs: DEFAULTS.readTimeoutMs });
    },
    // 放方块：ops = [{pos:[x,y,z], block:'mod:id[prop=val]', nbt?} | {from:[..], to:[..], block, ...}]
    place: (ops, { dim = null, fast = false } = {}) =>
      req('/blocks', { method: 'POST', body: { ops, dim, fast }, timeoutMs: DEFAULTS.placeTimeoutMs }),
    // 服务端控制台执行命令
    exec: (cmds, { console = true } = {}) =>
      req('/exec', { method: 'POST', body: { cmds, console }, timeoutMs: 30000 }),
    // 最近 n 条游戏内聊天
    chat: (n = 15) => req(`/chat?n=${Number(n) || 15}`, { timeoutMs: 12000 }),
    // 把某个玩家传到坐标
    teleport: (player, x, y, z, dim) => {
      const body = { player, x, y, z };
      if (dim) body.dim = dim;
      return req('/tp', { method: 'POST', body, timeoutMs: 20000 });
    },
    save: () => req('/save', { method: 'POST', body: {}, timeoutMs: 60000 }),
  };
}
