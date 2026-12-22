/** 工作模式「团队任务」记录（给「本机任务」页 / 面板用；按号状态目录存一份） */
import fs from 'node:fs';
import path from 'node:path';
import { stateDir } from './config.js';
import { log } from './log.js';

const FILE = String(process.env.QQBOT_WORK_TASKS_FILE ?? '').trim()
  || path.join(stateDir(), 'work-team-tasks.json');

let list = [];
const listeners = new Set();
let dirtyOnLoad = false;
export function onChange(fn) {
  try { listeners.add(fn); } catch {}
  return () => { try { listeners.delete(fn); } catch {} };
}
function notify() {
  for (const fn of [...listeners]) { try { fn(); } catch {} }
}
try {
  const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  if (Array.isArray(j?.tasks)) list = j.tasks;
  // 2026-12-17：上次进程留下的 running 记录（重启/被新轮替代没来得及收尾）不能永远挂着
  for (const t of list) {
    if (t && t.status === 'running') {
      t.status = 'killed';
      t.endedAt = Number(t.endedAt) || Date.now();
      dirtyOnLoad = true;
    }
  }
} catch {}

function save() {
  try {
    // 内存与落盘同步有界（原来只裁落盘、内存 list 只增不减）
    if (list.length > 300) list = list.slice(-200);
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = `${FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ tasks: list.slice(-200) }, null, 2), 'utf8');
    fs.renameSync(tmp, FILE);
    notify();
  } catch (e) {
    log.debug(`[团队任务] 写盘失败：${e.message}`);
  }
}
if (dirtyOnLoad) {
  try { save(); } catch {}
}

export function start({ task, by = '', byName = '', sessionId = '' } = {}) {
  const now = Date.now();
  const tName = String(task || '【开工】帮忙做一件事').slice(0, 200);
  // 同一客户其它还在 running 的旧记录 ⇒ 被这一轮替代（不会再出现多条 running）
  for (const old of list) {
    if (old && String(old.by) === String(by) && old.status === 'running') {
      old.status = 'killed';
      old.endedAt = now;
      old.text = `${old.text ? `${old.text} ` : ''}（被新一轮替代）`.slice(-2000);
    }
  }
  // 每次都新建记录（不再「同标题 24h 内复用同 id」：旧 job 晚到的 finish 会把新 job 的记录覆写成 killed/failed）
  const rec = {
    id: `team-${now}-${Math.random().toString(36).slice(2, 6)}`,
    epoch: `${now}-${Math.random().toString(36).slice(2, 8)}`,
    gid: '',
    by: String(by ?? ''),
    byName: String(byName || '私聊'),
    task: tName,
    dir: '',
    startedAt: now,
    endedAt: 0,
    status: 'running',
    kind: 'team',
    source: 'work-team',
    sessionId: String(sessionId || ''),
    text: '',
    arts: [],
  };
  list.push(rec);
  save();
  return rec.id;
}

export function update(id, patch = {}) {
  const t = list.find((x) => x && x.id === String(id));
  if (!t) return false;
  if (patch?.status !== undefined && !['running', 'done', 'failed', 'killed'].includes(String(patch.status))) return false;
  if (patch?.epoch !== undefined && String(patch.epoch) !== String(t.epoch || '')) return false;
  Object.assign(t, patch || {});
  if (patch?.status && patch.status !== 'running' && !t.endedAt) t.endedAt = Date.now();
  if (patch?.status === 'running') t.endedAt = 0;
  save();
  return true;
}

export function finish(id, { status = 'done', text = '', arts = [], sessionId = '', epoch = '' } = {}) {
  return update(id, {
    status,
    ...(epoch ? { epoch: String(epoch) } : {}),
    ...(text ? { text: String(text).slice(-2000) } : {}),
    ...(Array.isArray(arts) && arts.length ? { arts } : {}),
    ...(sessionId ? { sessionId: String(sessionId) } : {}),
  });
}

export function listTasks(limit = 50) {
  const n = Math.max(1, Math.min(200, Number(limit) || 50));
  return list.slice(-n).reverse().map((x) => ({ ...x }));
}

export function findTask(id) {
  const t = list.find((x) => x && x.id === String(id));
  return t ? { ...t } : null;
}

/** 记录的代次（runTeamsJob 收尾时用：只允许开始那条 job 自己 finish 自己） */
export function epochOf(id) {
  const t = list.find((x) => x && x.id === String(id));
  return t ? String(t.epoch || '') : '';
}
