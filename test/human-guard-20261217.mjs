// 2026-12-17 t7：「对客户只说人话」禁词兜底 + 三处提示词注入的离线验证
// 不连 DSH、不发 QQ、不碰真实 state / 账号配置（临时配置写 logs/__test-human-guard.yml）
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
mkdirSync(join(ROOT, 'logs'), { recursive: true });
const CFG = 'logs/__test-human-guard.yml';
writeFileSync(
  join(ROOT, CFG),
  [
    'llm:',
    '  baseURL: http://127.0.0.1:1/v1',
    '  apiKey: "sk-test"',
    '  model: t',
    'botQQ: "10000001"',
    'persona:',
    '  id: <主人>',
    'privateWork:',
    '  maxIncomingMB: 1',
    '',
  ].join('\n'),
  'utf8',
);
process.env.QQBOT_CONFIG = CFG;
process.env.QQBOT_PRIVATE_WORK_ROOT = 'logs/__test-hg-root';
process.env.QQBOT_PRIVATE_WORK_FILE = 'logs/__test-hg.json';
process.env.QQBOT_DUAL_CHAT = 'off';

let fail = 0;
const check = (ok, label) => {
  console.log(`  ${ok ? '✅' : '❌'} ${label}`);
  if (!ok) fail++;
};

const pw = await import('../src/private-work.js');
const h = (s) => pw.humanizeOut(s);

// 兜底名单 = 审计|复审|复核|验收|智能体团队|智能体|DSH|提示词|Agent|模型（AI 语境）
// 任何一条改写后的外发文本都不许再含这些词
const FORBIDDEN = /人工智能|\bAI\b|智能体|团队|审计|复审|复核|验收|测试|工作流|自动化流程|代码仓库|DSH|提示词|\bagents?\b|模型/i;

// ── 1. 用户现场截图原句：不能再出现「验收」 ──
{
  const r = h('做好了，正在过最后一遍验收，没问题就发你。');
  check(r.hit && r.action === 'rewrite' && r.changed, '截图原句：命中并改写');
  check(r.hits.includes('验收') && /检查/.test(r.text) && !/验收/.test(r.text), `截图原句 → ${r.text}`);
  check(r.raw === '做好了，正在过最后一遍验收，没问题就发你。', 'raw 保留原文（可回退核对）');
}

// ── 2. 各类明显内部词：最小口语改写，绝不残留 ──
const CASES = [
  ['文件已经修好了，复审结果马上就出来', ['复审'], '检查'],
  ['我审计了一遍，又复核了一下', ['审计', '复核'], '核对'],
  ['智能体团队正在处理，稍等', ['智能体团队'], '我们'],
  ['智能体在改，快了', ['智能体'], '我'],
  ['DSH 说没问题了', ['DSH'], '我'],
  ['Agent 正在改，等下', ['Agent'], '我'],
  ['agents 正在改，等下', ['Agent'], '我'],
  ['agp 这种普通词不算', [], ''],
  ['提示词里让我这么说', ['提示词'], '要求'],
  ['我已经把文件验收过了', ['验收'], '检查'],
  ['测试通过了，发你了', ['测试'], '检查'],
  ['我用 AI 检查过了', ['AI'], '自己'],
  ['工作流跑完了', ['工作流'], '流程'],
  ['我们团队做的游戏，测试通过了', ['团队', '测试'], '我们'],
  ['代码仓库那边我看过了', ['代码仓库'], '项目'],
];
for (const [input, hitsWant, outWant] of CASES) {
  const r = h(input);
  const okHit = hitsWant.length === 0 ? !r.hit : hitsWant.every((x) => r.hits.includes(x));
  check(okHit && !FORBIDDEN.test(r.text) && (outWant ? r.text.includes(outWant) : true), `「${input}」→「${r.text}」`);
}

// ── 3. 「模型」AI 语境 ⇒ 自然短句兜底（不逐词乱改）──
for (const input of ['大模型说可以了', '模型回复有点怪，我再看看', '我换了个模型重新生成']) {
  const r = h(input);
  check(r.hit && r.action === 'fallback' && !FORBIDDEN.test(r.text) && r.text.length > 0, `「${input}」⇒ 短句「${r.text}」`);
}
// F-3：同一句里既有“大模型”又有正常的 3D 模型 ⇒ 仍必须命中并按内部语境处理
{
  const r = h('我用大模型把 3D 模型建好了，发你');
  check(r.hit && r.action === 'fallback' && !FORBIDDEN.test(r.text), `大模型 + 3D 模型同句仍命中 ⇒「${r.text}」`);
  check(pw.humanModelHit('大模型把 3D 模型建好了') === true, 'humanModelHit 逐处判断：大模型不被 3D 模型豁免');
}
// 短句按语境选类 + 轮换不重复
{
  const busy = new Set();
  for (let i = 0; i < 8; i++) busy.add(h('大模型说可以了').text);
  check(busy.size >= 2, `还在做类短句会轮换（${busy.size} 种）`);
  const done = h('大模型说做好了').text;
  check(/弄好了|快弄完了|好了/.test(done) && !FORBIDDEN.test(done), `做好了语境 ⇒「${done}」`);
  const sent = h('模型说发你了').text;
  check(/发你了/.test(sent) && !FORBIDDEN.test(sent), `已发语境 ⇒「${sent}」`);
}

// ── 4. 不误伤正常词 ──
const NORMAL = [
  '我把 3D 模型建好了，发你了',
  '这个车模型我调了一下灯光，发你了',
  '我做了个建模作业，数据模型那部分也弄完了',
  '这个三维模型的文件有点大，压缩一下发你',
  '我这边再看看，马上发你',
  '没问题，等我一下',
  '这个方案我再检查一遍就发你',
];
for (const s of NORMAL) {
  const r = h(s);
  check(!r.hit && r.text === s && !r.changed, `不误伤：「${s}」`);
}

// ── 5. 可回退开关：QQBOT_HUMAN_GUARD=0 ⇒ 原样放行（只标 hit/action=off）──
{
  process.env.QQBOT_HUMAN_GUARD = '0';
  const raw = '做好了，正在过最后一遍验收，没问题就发你。';
  const r = h(raw);
  check(r.hit && r.action === 'off' && r.text === raw, 'QQBOT_HUMAN_GUARD=0 时原样放行（回退用）');
  delete process.env.QQBOT_HUMAN_GUARD;
  const r2 = h(raw);
  check(r2.hit && r2.action === 'rewrite' && r2.text !== raw, '开关恢复后照常改写');
}

// ── 6. 边界 ──
{
  check(h('').hit === false && h('').text === '', '空串原样返回');
  check(h('  没事，就这样').hit === false, '正常短句不命中');
  check(pw.humanModelHit('3D模型') === false && pw.humanModelHit('大模型') === true, '模型语境判定：3D 模型不命中、大模型命中');
}

// ── 7. 源码静态断言：三处注入（prefix / agentsMd / shadow-chat 每轮提醒）+ dualBox 写入前兜底 ──
const prefix = readFileSync('C:/Temp/guyu-work-prefix.txt', 'utf8');
const MUST = ['AI', '智能体团队', '智能体', '团队', '工作团队', 'Agent', 'DSH', '模型', '提示词', '工作流', '自动化流程', '代码仓库', '审计', '复审', '复核', '验收', '测试'];
check(prefix.includes('对客户只说人话：内部说辞一个都不许出口（2026-12-17 硬规则'), 'prefix：含「对客户只说人话」硬规则段');
check(MUST.every((w) => prefix.includes(w)), 'prefix：禁词清单完整');
check(/快弄完了/.test(prefix) && /我再看一眼，没问题就发你/.test(prefix) && /改好了，等下发你/.test(prefix), 'prefix：含同学口吻进度示例');
check(/文件已经修好了/.test(prefix) && /复审结果马上就出来/.test(prefix), 'prefix：明确禁止「文件修好了/复审结果」类内部过程话');

const agents = pw.agentsMd('验证');
check(agents.includes('对客户只说人话：内部词一律不许出口（2026-12-17 硬规则）'), 'agentsMd()：含硬规则段');
check(MUST.every((w) => agents.includes(w)), 'agentsMd()：禁词清单完整');
check(/快弄完了/.test(agents) && /我再看一眼，没问题就发你/.test(agents) && /改好了，等下发你/.test(agents), 'agentsMd()：含同学口吻进度示例');

const sc = readFileSync(join(ROOT, 'src', 'shadow-chat.js'), 'utf8');
check(sc.includes('【对客户只说人话 · 硬规则】'), 'shadow-chat.js：每轮 [系统提示] 含硬规则');
check(MUST.every((w) => sc.includes(w)), 'shadow-chat.js：禁词清单完整');
check(/不要提文件修复、复审结果、测试通过这类内部过程/.test(sc), 'shadow-chat.js：禁止内部过程话');

const pwSrc = readFileSync(join(ROOT, 'src', 'private-work.js'), 'utf8');
const iFn = pwSrc.indexOf('export function humanizeOut(');
const iCall = pwSrc.indexOf('const hg = humanizeOut(outText);');
const iSet = pwSrc.indexOf('dualBox.set(String(uid), {', iCall);
check(iFn > 0 && iCall > 0 && iSet > iCall, 'private-work.js：humanizeOut 调用点位于 dualBox.set 之前（定义靠函数声明提升）');
check(pwSrc.includes('[私聊工作] 真人化兜底：DSH 回复命中内部词') && /log\.warn\(\s*\n?\s*`\[私聊工作\] 真人化兜底/.test(pwSrc), 'private-work.js：命中时 log.warn 告警');
check(pwSrc.includes("'humanize-guard.ndjson'") && /orig: flat\(outText\)/.test(pwSrc), 'private-work.js：原文/改写另落 logs/humanize-guard.ndjson（可回退核对）');
check(/QQBOT_HUMAN_GUARD/.test(pwSrc) && /shadow\?\.humanGuard === false/.test(pwSrc), 'private-work.js：兜底带环境变量/配置回退开关');
check(/outText = hg\.text/.test(pwSrc), 'private-work.js：命中后 outText 替换为安全文本（不原样进 dualBox）');

// ── 7.5 像人总则：客服/AI 陈词滥调 + 分号/句号润色（2026-12-18）──
{
  const r1 = h('很高兴为您服务，已经为您改好了，请问还有什么可以帮您');
  check(r1.hit && r1.hits.includes('客服腔') && !/为您|很高兴|请问还有什么/.test(r1.text), `客服腔清除 ⇒「${r1.text}」`);
  const r2 = h('作为AI助手，我理解您的感受；这就为您处理。');
  check(r2.hit && !/作为AI|AI助手|助手|为您|理解您的感受|；/.test(r2.text), `AI 身份/客服套话清除 ⇒「${r2.text}」`);
  check(pw.humanClicheHit('感谢您的耐心等待，如有问题随时联系我') === true, 'humanClicheHit 识别更多客服套话');
  const sp = pw.humanStylePolish('别担心，这很正常；直接关掉就行，不用保存。');
  check(!/；/.test(sp) && !/。$/.test(sp) && sp.includes('，'), `humanStylePolish 去分号/句尾句号 ⇒「${sp}」`);
  const sp2 = pw.humanStylePolish('好；行。\n第二行。');
  check(!/；/.test(sp2) && !/。$/.test(sp2), 'humanStylePolish 多行也去掉句尾句号');
  const sp3 = pw.humanStylePolish('## **改好了**\n你看这样行不行。');
  check(!/\*\*|^#+\s/.test(sp3) && !/。$/.test(sp3), `humanStylePolish 去 markdown 加粗/标题 ⇒「${sp3}」`);
}

// ── 8. 重建后的 profile cordis.patch.yml：合法 YAML + preset 带新规则 + maxRetries 全为 10 ──
{
  const require = createRequire(join(ROOT, 'package.json'));
  const yaml = require('js-yaml');
  const jsTag = new yaml.Type('tag:yaml.org,2002:js', { kind: 'scalar', construct: (d) => d });
  const SCHEMA = yaml.DEFAULT_SCHEMA.extend([jsTag]);
  const patchFile = 'C:/Users/<主人>/.dsh/profiles/0.3.0-rc.2/cordis.patch.yml';
  const raw = readFileSync(patchFile, 'utf8');
  let doc = null;
  let yamlOk = true;
  try {
    doc = yaml.load(raw, { schema: SCHEMA, filename: 'cordis.patch.yml' });
  } catch (e) {
    yamlOk = false;
    console.log('    YAML 解析失败：', e.message);
  }
  check(yamlOk && Array.isArray(doc), `profile cordis.patch.yml 合法 YAML（数组 ${Array.isArray(doc) ? doc.length : '?'} 项）`);
  check(raw.includes('对客户只说人话：内部说辞一个都不许出口（2026-12-17 硬规则'), 'profile preset：prefix 已嵌入新硬规则段');
  check(MUST.every((w) => raw.includes(w)), 'profile preset：禁词清单完整');
  const retries = [...raw.matchAll(/^\s+maxRetries:\s*(\d+)\s*$/gm)].map((m) => m[1]);
  check(retries.length > 0 && retries.every((x) => x === '10'), `profile patch：maxRetries 全部为 10（${retries.length} 处）`);
  check(raw.includes('- id: preset-guyu-work') || raw.includes('id: guyu-work'), 'profile patch：guyu-work preset 仍在');
}

console.log(fail ? `\n结果: ${fail} 项失败 ❌` : '\n结果: 全部通过 ✅');
process.exit(fail ? 1 : 0);
