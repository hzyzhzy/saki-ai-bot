// 2026-12-18 工作号不写共享 owner.md 的近况/印象（防串到 Saki 日记）
import { writeFileSync, mkdirSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
mkdirSync(join(ROOT, 'logs'), { recursive: true });
const CFG = 'logs/__test-owner-iso.yml';
const OWNER = 'logs/__test-owner-iso.md';
const STATE = 'logs/__test-owner-iso.json';
writeFileSync(
  join(ROOT, CFG),
  ['llm:', '  baseURL: http://127.0.0.1:1/v1', '  apiKey: "sk-test"', '  model: t', 'mainAccount: "10000014"', 'botQQ: "10000014"', 'ownerQQ: "10000001"', 'persona:', '  id: <主人>', ''].join('\n'),
  'utf8',
);
const ownerBefore = ['# test owner', '<!-- OWNER-RECENT:BEGIN -->', '- 2026-12-17 10:00 ｜ 群里说修显卡', '<!-- OWNER-RECENT:END -->', ''].join('\n');
writeFileSync(join(ROOT, OWNER), ownerBefore, 'utf8');
rmSync(join(ROOT, STATE), { force: true });
process.env.QQBOT_CONFIG = CFG;
process.env.QQBOT_ACCOUNT = '10000014';
process.env.QQBOT_OWNER_FILE = OWNER;
process.env.QQBOT_OWNER_RECENT_FILE = STATE;
process.env.QQBOT_PRIVATE_WORK_ROOT = 'logs/__test-owner-iso-root';
delete process.env.QQBOT_DUAL_CHAT;

let fail = 0;
const check = (ok, label) => {
  console.log(`  ${ok ? '✅' : '❌'} ${label}`);
  if (!ok) fail++;
};
const or = await import('../src/owner-recent.js');
let askCalled = 0;
const ask = async () => {
  askCalled++;
  return '{"items":["不该写入"]}';
};
check(or.noteOwnerTalk('他私聊我说给我做鹈鹕动画', { source: '私聊' }) === false, '工作号 noteOwnerTalk 直接返回 false（不攒原始话）');
check((await or.maybeSummarize({ force: true, ask })) === 0 && askCalled === 0, '工作号 maybeSummarize 不调模型、不写 owner.md');
check((await or.refreshImpression({ force: true, ask })) === false, '工作号 refreshImpression 不改共享印象');
check((await or.judgeAndFix('刚才那条记错了', { ask })) === false, '工作号 judgeAndFix 也不改共享近况');
check(readFileSync(join(ROOT, OWNER), 'utf8') === ownerBefore, '共享 owner.md 一个字都没被工作号动');
check(!existsSync(join(ROOT, STATE)), '工作号未创建 owner-recent 状态缓冲');

const bot = readFileSync(join(ROOT, 'src', 'bot.js'), 'utf8');
const idx = readFileSync(join(ROOT, 'src', 'index.js'), 'utf8');
check(/privateWork\.noLearn\(\)\)\s*\{\s*\n\s*const saidNow\s*=\s*this\._textOf\(event\)/.test(bot) && /ownerRecent\.noteOwnerTalk\(/.test(bot), 'bot.js：ownerQQ 说话时先判 !privateWork.noLearn() 才记主人近况');
check(/config\.ownerRecent\?\.enable !== false && !privateWork\.noLearn\(\)/.test(idx), 'index.js：工作号不启动 ownerRecent 总结定时器');
const ow = readFileSync(join(ROOT, 'src', 'owner-recent.js'), 'utf8');
check((ow.match(/isWorkAccount\(\)/g) || []).length >= 5, 'owner-recent.js 导出入口均有工作号保护');

try { rmSync(join(ROOT, CFG), { force: true }); } catch {}
try { rmSync(join(ROOT, OWNER), { force: true }); } catch {}
try { rmSync(join(ROOT, STATE), { force: true }); } catch {}
try { rmSync(join(ROOT, 'logs/__test-owner-iso-root'), { recursive: true, force: true }); } catch {}
console.log(fail ? `\n结果: ${fail} 项失败 ❌` : '\n结果: 全部通过 ✅');
process.exit(fail ? 1 : 0);
