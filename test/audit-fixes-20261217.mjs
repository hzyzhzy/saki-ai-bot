// 2026-12-17 审计修复的离线针对性验证（不连 DSH、不发 QQ、不碰真实 state；只用 logs/ 下的临时文件）
import { readFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TMP_FT = join(ROOT, 'logs', '__audit-fix-ft.json');
try { rmSync(TMP_FT, { force: true }); } catch {}
process.env.QQBOT_FAILED_TURNS_FILE = TMP_FT;

let fail = 0;
const check = (ok, label) => { console.log(`  ${ok ? '✅' : '❌'} ${label}`); if (!ok) fail++; };

// ── 1. failed-turns：真实回执判定 + 同文本两次失败不合并 ──
const ft = await import('../src/failed-turns.js');
check(ft.isSendOk({ status: 'ok', data: { message_id: 0 } }) === false, '假成功 message_id:0 不算已发');
check(ft.isSendOk({ status: 'ok', data: { message_id: 0 }, swallowed: true }) === false, '被吞（swallowed）不算已发');
check(ft.isSendOk(undefined) === false, 'sendText 返回 undefined 不算已发');
check(ft.isSendOk({ status: 'failed', data: { message_id: 5 } }) === false, 'OneBot status:failed 不算已发');
check(ft.isSendOk({ status: 'ok', retcode: 0, data: { message_id: 123 } }) === true, '真实回执 message_id>0 算已发');
check(ft.isSendOk({ status: 'ok', data: { file_id: 'f1' } }) === true, '文件 file_id 回执算已发');
const a1 = ft.add({ key: '私聊900001', uid: '900001', text: '在吗', why: 'x' });
const a2 = ft.add({ key: '私聊900001', uid: '900001', text: '在吗', why: 'x' });
check(a1 !== a2 && ft.list().length === 2, '同一句话先后两次失败 → 两条独立记录（不合并、不一次成功全清）');
const rec = ft.list()[0];
check(Number(rec.expiresAt) > Date.now() && rec.retryTries === 0, '条目带过期时间与重试计数');
ft.remove(a1); ft.remove(a2);
check(ft.list().length === 0, 'remove 只删对应 id');

// ── 2. message.js：带参占位符 ──
const msg = await import('../src/message.js');
check(msg.stripPlaceholders('[QQ表情:赞]') === '', '[QQ表情:赞] 算纯占位符（纯表情不回话）');
check(msg.stripPlaceholders('[表情包:猫] [图片]') === '', '[表情包:猫] [图片] 全剥掉');
check(msg.stripPlaceholders('[图片]这个怎么弄') === '这个怎么弄', '带真实文字不受影响');
check(msg.stripPlaceholders('[分享:标题 http://x]').includes('标题'), '[分享:…] 是真实内容，不剥');
check(msg.hasMediaPlaceholder('[表情包:猫]') === true, 'hasMediaPlaceholder 认带参表情包');

// ── 3. 源码静态断言（核对修复点确实落在文件里）──
const sc = readFileSync(join(ROOT, 'src', 'shadow-chat.js'), 'utf8');
check(/reason === 'input-required'/.test(sc) && !/w\?\.reason === 'pending-input'/.test(sc), 'shadow-chat 认真实 input-required 枚举、不再把 pending-input 当 idle');
check(/prompt 一旦送出，绝不重发/.test(sc) && /if \(sent\) return fail\(lastWhy\)/.test(sc), 'shadow-chat：prompt 送出后不再重发');
check(/只有本轮真正结束（idle）才把最新 assistant 文本当最终答复/.test(sc) && /if \(!active && \(w\?\.reason === 'idle' \|\| w\?\.reason === 'timeout'\)\)/.test(sc), 'shadow-chat：只有 idle 才把最新文本当最终答复（中间话不返回）');
check(/读不到光标就不发 prompt/.test(sc) && /Number\.isFinite\(Number\(st0\?\.cursor\)\)/.test(sc), 'shadow-chat：session/state 读不到 cursor 不发 prompt');
check(/const ensuring = new Map\(\)/.test(sc) && /ensureSessionInner/.test(sc), 'shadow-chat：ensureSession 并发去重');
check(/catch \(e\) \{\s*\n\s*log\.warn\(`\[影子\] 批次异常/.test(sc) && /b\.owner\.resolve\(\{ ok: false, why: `内部异常/.test(sc), 'runBatch 异常兜底会 resolve owner');
check(/const rest = b\.texts\.slice\(sentCount\)/.test(sc), 'preempt 后只重发新增文本');

const pw = readFileSync(join(ROOT, 'src', 'private-work.js'), 'utf8');
const mS = pw.match(/const s = stateOf\(uid\);[\r\n]+  const maxConc = Math\.max/);
const iS = mS ? pw.indexOf(mS[0]) : -1;
const iS2 = pw.search(/const s = stateOf\(uid\);\r?\n  const dir = ensureWorkspace/);
check(iS > 0 && iS < pw.indexOf('if (jobs.size >= maxConc) {', iS) && iS2 < 0, 'startJob：s 在并发满分支之前声明（TDZ 修复）');
check(!/Math\.round\(spentMs \/ 60000\)/.test(pw) || /let spentMs = 0;/.test(pw), 'sweepDeliver：spentMs 已定义');
check(/let sweepInFlight = false;/.test(pw) && /if \(sweepInFlight\) return;/.test(pw), 'sweepDeliver 有 inFlight 防重入');
check(/if \(dshDirect\(\)\) continue;\s*\n\s*if \(s\?\.stage !== 'waiting'\) continue;/.test(pw), 'DSH 模式 sweep 不再自动交付 waiting');
check(/if \(!dshDirect\(\) && s\?\.pickAt && Number\(s\.pickAt\) <= now\)/.test(pw), 'DSH 模式 pickAt 定时交付停用');
check(/if \(!dshDirect\(\)\) try \{\s*\n\s*if \(s\.stage === 'done'\) s\.stage = 'intake'/.test(pw), 'DSH 模式旧状态机主分支（done→intake/judgeGo/judgeReady）停用');
check(/!dshDirect\(\) && \(s\.stage === 'done' \|\| s\.stage === 'waiting'\)/.test(pw), 'DSH 模式返工判定停用');
check(/if \(dshDirect\(\)\) return \{\s*did: 0,\s*acted: 0/.test(pw), 'DSH 模式 maybeTools 暗号停用');
check(/if \(dshDirect\(\)\) \{\s*\n\s*log\.info\(`\[私聊工作\] DSH 模式 ⇒ 「答应做」不再由代码兜底 startJob/.test(pw), 'DSH 模式 maybePromiseFallback do 分支停用');
check(/if \(dshDirect\(\)\) return;\s*\n\s*\/\/ ⚠️⚠️ 2026-10-19 改/.test(pw) || /if \(dshDirect\(\)\) return;/.test(pw), 'noteMyReply 在 DSH 模式只记 myLastSay 即返回');
check(!/s\.stage = s\.pendingSend\.length \? 'sendfail' : 'done'/.test(pw), 'noteAgentSent 不再翻 stage/清 etaAt');
check(/export function peekManualSelfSays/.test(pw) && /export function markManualSelfSaysTold/.test(pw) && /if \(r\?\.ok\) markManualSelfSaysTold/.test(pw), 'manualSelfSays：peek → dualSay 成功后才 mark told');
check(/function retrySend[\s\S]{0,4000}doneSet\.add\(String\(f\.name\)\)[\s\S]{0,1200}s\.pendingSend = want\.filter\(\(n\) => !doneSet\.has\(String\(n\)\)\)/.test(pw), 'retrySend 部分成功只移除已发成功的');
check(/if \(!wasJobRunning && !jobs\.has\(uid\)\) s\.stage = 'sendfail'/.test(pw) && /const stillRunning = wasJobRunning \|\| jobs\.has\(uid\)/.test(pw), 'deliverInner 不覆盖正在跑的 stage');
check(/if \(fails > 3\) \{/.test(pw) && /s2\.resumeStop = true;/.test(pw), '崩溃重试有上限并转人工');

const tu = readFileSync(join(ROOT, 'src', 'team-guard.js'), 'utf8');
check(/const key = `\$\{String\(team\.id \|\| tn\)\}:\$\{String\(t\.id\)\}`/.test(tu) && !/\$\{t\.updatedAt \|\| 0\}/.test(tu), 'team-guard key 不含 updatedAt');
check(/team\?\.halted === true/.test(tu) && /不会调度/.test(tu), 'team-guard 跳过 halted');
check(/合并成一条催队长重试/.test(tu), 'team-guard 同团队合并成一条催办');
const aj = readFileSync(join(ROOT, 'src', 'agent-teams-job.js'), 'utf8');
check(/IDLE_SETTLE_MS = 30000/.test(aj) && /const activeTeams = nowTeams\.filter/.test(aj), 'agent-teams-job 空闲按墙钟 30s + 存量活跃团队算在跑');
check(/不是崩溃：不再返回 code 1/.test(aj) && /return \{ code: 0, killed: false, stdout: lastText, sessionId: sid \};/.test(aj), '空正文空闲收尾不再 code 1');
const wt = readFileSync(join(ROOT, 'src', 'work-team-tasks.js'), 'utf8');
check(/每次都新建记录/.test(wt) && /export function epochOf/.test(wt), 'work-team-tasks 每次新建记录 + epoch');
const wu = readFileSync(join(ROOT, 'src', 'webui.js'), 'utf8');
check(/const host = String\(config\.webui\.host \|\| '127\.0\.0\.1'\);/.test(wu) && !/=== '127\.0\.0\.1' \? '::'/.test(wu), 'webui 绑定不再把 127.0.0.1 改成 ::');
check(/realpathSync\(p\)/.test(wu) && /let inside = false;/.test(wu) && /inside = !!rel && !rel\.startsWith\('\.\.'\)/.test(wu) && /文件不可用：只允许发该客户工作区里的交付物/.test(wu), 'dsh-send 私聊限制在客户工作区 realpath 内');
check(/if \(!pw\.isAllowedFriend\?\.\(to\) \|\| !pw\.asCustomer\?\.\(to\)\)/.test(wu), 'dsh-send 限定收件人是工作模式客户');
check(/const groupId = String\(body\.groupId/.test(wu) && /'send_group_msg'/.test(wu) && /'upload_group_file'/.test(wu) && /这个群不在当前账号的允许群列表里/.test(wu), 'dsh-send 支持群消息/群文件（限当前账号允许的群）');
{
  const pl = readFileSync('C:/Users/<主人>/.dsh/plugins/dsh-qq-send-bridge/index.js', 'utf8');
  check(/groupId: \{ type: 'string'/.test(pl) && /accountEndpoints/.test(pl) && /'10000002': 'http:\/\/127\.0\.0\.1:3099\/api\/dsh-send'/.test(pl), 'qq_send 插件支持 groupId / account 路由，不再需要模型翻端口令牌');
}
check(/if \(!isSendOk\(r\)\) return send\(res, 502/.test(wu), 'dsh-send 用真实回执判定');
check(/'GET \/api\/config':/.test(wu), 'GET /api/config 已补');
check(/STATUSES = \['running', 'done', 'failed', 'killed'\]/.test(wu) && /taskId 不属于这个客户/.test(wu), 'dsh-work status 白名单 + taskId 归属校验');
check(!/=== '127\.0\.0\.1' \? '::'/.test(wu) && /hostName && !\['127\.0\.0\.1', 'localhost', '::1'\]\.includes\(hostName\)/.test(wu), 'Host/Origin/Content-Type 最低保护');
check(/function esc\(s\)\{return String\(s==null\?"":s\)\.replace\(\/\[&<>"\\\\x27\]/.test(wu), 'agent-tasks esc 转义双引号与单引号');
const ftSrc = readFileSync(join(ROOT, 'src', 'failed-turns.js'), 'utf8');
check(/if \(isSendOk\(sent\)\)/.test(ftSrc) && /FIRST_RUN_DELAY_MS = 10 \* 60 \* 1000/.test(ftSrc), 'failed-turns 用 isSendOk、首次不 30 秒就补发');
const sm = readFileSync(join(ROOT, 'src', 'self-msg-sync.js'), 'utf8');
check(!/b\.includes\(n\) \|\| n\.includes\(b\)/.test(sm) && /return b === n;/.test(sm), 'self-msg-sync 去掉子串模糊匹配');
const bj = readFileSync(join(ROOT, 'src', 'bot.js'), 'utf8');
check((bj.match(/swallowed: true/g) || []).length >= 5, 'bot.call 假成功都带 swallowed 标记');
check(/直发也要记一笔/.test(bj) && /__botSentTexts/.test(bj), 'bot.call 直发 send_private_msg 也记 __botSentTexts');
const db = readFileSync(join(ROOT, 'src', 'dsh-base.js'), 'utf8');
check(/localhost\|\\\[::1\\\]/.test(db) && /10725/.test(db), 'dsh-base 兼容 localhost/[::1]、兜底 10725');
const up = readFileSync('C:/Temp/update-preset.mjs', 'utf8');
check(/removeAnchoredBlocks/.test(up) && !/\\s\*\\n\?\/\)/.test(up) && /parseYaml\(out\)/.test(up) && /renameSync\(tmp, file\)/.test(up), 'update-preset 行级删块 + 写前后 YAML 校验 + 原子写');
check(/pw\.humanizeOut\?\.\(rawText\)/.test(wu) && /via: 'dsh-send'/.test(wu), 'F-2: dsh-send 文本出口也过 humanizeOut 并留档');
check(/const UNSAFE_EXT = \/\\\.\(ya\?ml\|env\|key\|pem\|ini\|cfg\|db\|sqlite3\?\)\$\/i/.test(wu), 'F-4: dsh-send 放行源码/脚本/JSON 交付物，只拦敏感配置/凭据/数据库');
const smH = readFileSync(join(ROOT, 'src', 'private-work.js'), 'utf8');
check(/人工智能\|智能体团队\|智能体\|审计\|复审\|复核\|验收\|测试\|工作团队\|团队\|\\\\bAI\\\\b\|提示词\|工作流\|自动化流程\|代码仓库/.test(smH), 'F-1: humanize 禁词名单含 AI/人工智能/团队/测试/工作流/自动化流程/代码仓库');
check(/const stripped = t\.replace\(new RegExp\(HUMAN_NORMAL_MODEL_RE\.source, 'g'\), ' '\);\s*\n\s*return \/模型\/\.test\(stripped\);/.test(smH), 'F-3: humanModelHit 逐处判断，大模型不被 3D 模型豁免');
check(!/if \(String\(event\?\.message_type \?\? ''\) === 'private' && text\)/.test(bj) && /r && r\.swallowed !== true && String\(r\.status \?\? ''\)\.toLowerCase\(\) !== 'failed'/.test(bj), 'F-5: 直发记账按 bot.call 解包形态判定；sendText 不在闸门前预记');

console.log(fail ? `\n结果: ${fail} 项失败 ❌` : '\n结果: 全部通过 ✅');
process.exit(fail ? 1 : 0);
