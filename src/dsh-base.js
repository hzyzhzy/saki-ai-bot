/**
 * DSH 地址自动发现（2026-12-17）
 *   · QQBOT_DSH_BASE 显式指定时优先；
 *   · 否则读 ~/.dsh/logs/edge-entry-*.out.log 里最后一行 `dsh web: http://127.0.0.1:PORT/?token=...`；
 *   · DSH 重启换端口后不再连旧端口（曾写死 10726，DSH 重启到 10725 后全部 fetch failed）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let cache = { at: 0, base: '' };

export function resolveDshBase() {
  const env = String(process.env.QQBOT_DSH_BASE ?? '').trim();
  if (env) return env.replace(/\/+$/, '');
  const now = Date.now();
  if (cache.base && now - cache.at < 4000) return cache.base;
  let base = '';
  try {
    const home = String(process.env.DSH_HOME || '').trim() || path.join(os.homedir(), '.dsh');
    const dir = path.join(home, 'logs');
    const files = fs.readdirSync(dir)
      .filter((f) => /^edge-entry.*\.out\.log$/.test(f))
      .map((f) => ({ f, m: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.m - a.m);
    for (const { f } of files) {
      let txt = '';
      try { txt = fs.readFileSync(path.join(dir, f), 'utf8'); } catch { continue; }
      // 绑成 localhost / [::1] 也要认（原来只认 127.0.0.1 ⇒ 匹配不到就落到过期端口）
      const ms = [...txt.matchAll(/dsh web:\s*(https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+)/g)];
      if (ms.length) { base = ms[ms.length - 1][1]; break; }
    }
  } catch {}
  let found = !!base;
  if (!base) base = 'http://127.0.0.1:10725';
  base = base.replace(/\/+$/, '');
  // 兜底端口只缓存 1 秒：DSH 起起来/换端口后尽快重新发现
  cache = { at: found ? now : now - 3000, base };
  return base;
}
