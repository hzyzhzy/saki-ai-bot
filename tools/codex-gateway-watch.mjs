// codex-gateway 看护：网关进程退出后 2 秒自动重启。
import { spawn } from 'node:child_process';
import { appendFileSync, openSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const LOGF = join(ROOT, 'logs', 'codex-gateway.watch.log');
const log = (s) => { try { appendFileSync(LOGF, `[${new Date().toLocaleString('zh-CN', { hour12: false })}] ${s}\n`); } catch {} };

let child = null;
let stopped = false;
let restarting = false;

function start() {
  restarting = false;
  if (stopped) return;
  const out = openSync(LOGF, 'a');
  child = spawn(process.execPath, [join(ROOT, 'tools', 'codex-gateway.mjs')], {
    cwd: ROOT, stdio: ['ignore', out, out], windowsHide: true,
  });
  log(`gateway spawned pid=${child.pid}`);
  child.on('exit', (code, signal) => {
    log(`gateway exited code=${code} signal=${signal}`);
    child = null;
    if (!stopped && !restarting) { restarting = true; setTimeout(start, 2000); }
  });
  child.on('error', (e) => log('gateway spawn error ' + String(e?.message ?? e)));
}

process.on('SIGTERM', () => { stopped = true; try { child?.kill(); } catch {} process.exit(0); });
process.on('uncaughtException', (e) => log('watch uncaught ' + String(e?.stack ?? e)));
start();
