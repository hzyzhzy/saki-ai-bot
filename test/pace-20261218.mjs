// 2026-12-18 像人的工作节奏闸离线验证（不连 DSH、不发 QQ、不碰真实 state）
import { writeFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
mkdirSync(join(ROOT, 'logs'), { recursive: true });
const CFG = 'logs/__test-pace.yml';
writeFileSync(
  join(ROOT, CFG),
  ['llm:', '  baseURL: http://127.0.0.1:1/v1', '  apiKey: "sk-test"', '  model: t', 'botQQ: "10000001"', 'persona:', '  id: <主人>', 'privateWork:', '  shadow:', '    enable: true', ''].join('\n'),
  'utf8',
);
const STATE = 'logs/__test-pace.json';
process.env.QQBOT_CONFIG = CFG;
process.env.QQBOT_PRIVATE_WORK_ROOT = 'logs/__test-pace-root';
process.env.QQBOT_PRIVATE_WORK_FILE = STATE;
// 注意：不能设 QQBOT_DUAL_CHAT=off，dshDirect() 依赖它开着
delete process.env.QQBOT_DUAL_CHAT;
delete process.env.QQBOT_PACE_NEW_MIN;
delete process.env.QQBOT_PACE_REV_MIN;
delete process.env.QQBOT_PACE_PREVIEW_SEC;

const now = Date.now();
writeFileSync(
  join(ROOT, STATE),
  JSON.stringify({
    uid: {
      '10001': { stage: 'running', workRound: 'new', jobStartedAt: now - 120000, lastInAt: now - 120000 },
      '10002': { stage: 'done', lastInAt: now - 30000 },
      '10003': { stage: 'running', workRound: 'revision', jobStartedAt: now - 60000, lastInAt: now - 90000 },
      '10004': { stage: 'done' },
    },
  }),
  'utf8',
);

let fail = 0;
const check = (ok, label) => {
  console.log(`  ${ok ? '✅' : '❌'} ${label}`);
  if (!ok) fail++;
};
const near = (a, b, tol = 3000) => Math.abs(a - b) <= tol;

const pw = await import('../src/private-work.js');

// 1) 新单：8 分钟底线（已做 2 分钟 → 剩约 6 分钟）
{
  const p = pw.workPaceInfo('10001', 'file', now);
  check(p.mode === 'new' && p.minMs === 8 * 60 * 1000, `新单 mode=new，底线 8 分钟（minMs=${p.minMs}）`);
  check(near(p.remainMs, 6 * 60 * 1000), `新单已做 2 分钟 → 剩约 6 分钟（实际 ${Math.round(p.remainMs / 1000)}s）`);
  // 环境变量可覆盖（仅测试/运维用）
  process.env.QQBOT_PACE_NEW_MIN = '1';
  const p2 = pw.workPaceInfo('10001', 'file', now);
  check(p2.remainMs === 0, '环境变量 QQBOT_PACE_NEW_MIN=1 可覆盖新单底线');
  delete process.env.QQBOT_PACE_NEW_MIN;
}
// 2) 交付后修改：发文件至少 3 分钟、预览截图至少 90 秒
{
  const pf = pw.workPaceInfo('10002', 'file', now);
  check(pf.mode === 'revision' && pf.minMs === 3 * 60 * 1000 && near(pf.remainMs, 150 * 1000), `修改发文件 3 分钟底线（剩 ${Math.round(pf.remainMs / 1000)}s）`);
  const pi = pw.workPaceInfo('10002', 'image', now);
  check(pi.mode === 'revision' && pi.minMs === 90 * 1000 && near(pi.remainMs, 60 * 1000), `修改预览截图 90 秒底线（剩 ${Math.round(pi.remainMs / 1000)}s）`);
  const pOld = pw.workPaceInfo('10002', 'file', now + 200000);
  check(pOld.remainMs === 0, '时间够了 → remainMs=0（放行）');
}
// 3) 返工轮（DSH 在修改时调用了 qq_work running → workRound=revision）：用修改节奏而不是新单 8 分钟
{
  const pf = pw.workPaceInfo('10003', 'file', now);
  check(pf.mode === 'revision' && near(pf.remainMs, 120 * 1000), `返工轮发文件按修改节奏（剩 ${Math.round(pf.remainMs / 1000)}s）`);
  const pi = pw.workPaceInfo('10003', 'image', now);
  check(pi.mode === 'revision' && near(pi.remainMs, 30 * 1000), `返工轮预览按 90 秒（剩 ${Math.round(pi.remainMs / 1000)}s）`);
}
// 4) 老状态没有时间起点 → 不拦截
{
  const p = pw.workPaceInfo('10004', 'file', now);
  check(p.remainMs === 0, '无时间起点的旧状态 → 不拦截（remainMs=0）');
  const p2 = pw.workPaceInfo('99999', 'file', now);
  check(p2.remainMs === 0, '无状态的新 uid → 不拦截');
}
// 5) 静态：webui 交付闸 + 三处提示词节奏规则存在
{
  const wu = readFileSync(join(ROOT, 'src', 'webui.js'), 'utf8');
  check(/pw\.workPaceInfo\?\.\(to, kind, Date\.now\(\)\)/.test(wu) && /code: 'too_early'/.test(wu), 'webui /api/dsh-send 图片/文件接入 workPaceInfo 并返回 too_early');
  const pref = readFileSync('C:/Temp/guyu-work-prefix.txt', 'utf8');
  check(pref.includes('像人的工作节奏（不许秒交') && pref.includes('至少走 2 轮') && pref.includes('too_early'), 'prefix 已写入像人工作节奏/复盘检查/too_early 处理');
  const sc = readFileSync(join(ROOT, 'src', 'shadow-chat.js'), 'utf8');
  check(sc.includes('像人的工作节奏：不许秒交') && sc.includes('新单至少 8 分钟') && sc.includes('too_early'), 'shadow 每轮提醒已写入工作节奏');
  const pwSrc = readFileSync(join(ROOT, 'src', 'private-work.js'), 'utf8');
  check(pwSrc.includes('像人的工作节奏（不许秒交') && pwSrc.includes("s.lastInAt = Date.now()"), 'agentsMd/状态记录已写入节奏规则与 lastInAt');
  const patch = readFileSync('C:/Users/<主人>/.dsh/profiles/0.3.0-rc.2/cordis.patch.yml', 'utf8');
  check(patch.includes('像人的工作节奏（不许秒交'), '线上 cordis.patch.yml 的 guyu-work preset 已含节奏规则');
}

try { rmSync(join(ROOT, STATE), { force: true }); } catch {}
try { rmSync(join(ROOT, CFG), { force: true }); } catch {}
try { rmSync(join(ROOT, 'logs/__test-pace-root'), { recursive: true, force: true }); } catch {}
console.log(fail ? `\n结果: ${fail} 项失败 ❌` : '\n结果: 全部通过 ✅');
process.exit(fail ? 1 : 0);
