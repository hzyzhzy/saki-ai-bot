#!/usr/bin/env node
// 零窗口启动 codex-gateway 看护（detached spawn + windowsHide）；已在监听就跳过。
import { spawn } from 'node:child_process';
import { openSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PORT = Number(process.env.CODEX_GATEWAY_PORT || 18825);

const alive = await new Promise((resolve) => {
  const s = net.connect({ host: '::1', port: PORT });
  const done = (v) => { try { s.destroy(); } catch {} resolve(v); };
  s.setTimeout(1500, () => done(false));
  s.once('connect', () => done(true));
  s.once('error', () => done(false));
});
if (alive) { console.log('codex-gateway 已在运行'); process.exit(0); }

const out = openSync(join(ROOT, 'logs', 'codex-gateway.watch.out.log'), 'a');
const child = spawn(process.execPath, [join(ROOT, 'tools', 'codex-gateway-watch.mjs')], {
  cwd: ROOT, detached: true, stdio: ['ignore', out, out], windowsHide: true,
});
child.unref();
console.log('codex-gateway 看护已启动 pid=' + child.pid);
