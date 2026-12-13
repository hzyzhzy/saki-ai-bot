// MSLX 面板的「子代理」—— Saki 那边只有**一个**工具入口，真正挑哪个面板工具由这里干。
//
// 为什么要这一层：
//   · 面板有 53 个工具。Saki 跑的是小模型，让它在这堆工具里挑，挑错的概率不低；
//     而错在面板上是真事故（启错服 / 踢错人 / 覆盖错存档）✗
//   · Saki 的工具清单每轮都进 `tools` 段（前缀缓存的一部分）⇒ 不该为她很少用的
//     50 个运维工具长期付 token。
//   ⇒ 她只有一个 `ask_panel`，把「人话」交给这里；这里用**云端模型**（能可靠 function
//     calling）挑工具、填参数、执行，再把结果给她复述。
//
// ⚠️ 只给**常用子集**（见 PANEL_TOOLS）。53 个全给每次要 ~15K token，
//    而日常 99% 就是"重启/看状态/看日志/白名单/发命令/备份"这几件。
//    真要冷门工具，往 PANEL_TOOLS 里加名字就行。
// ⚠️ 这里**不做权限判断** —— 谁能用由 `bot.js` 的 handler 判（群管理员/主人），
//    放这里就等于开个绕过口子 ✗
import { makePanel } from './mslx-mcp.js';
import { streamChat } from './llm.js';

/** 给子代理的面板工具白名单（名字必须和面板 `tools/list` 一致） */
const PANEL_TOOLS = [
  'query_server_status',
  'control_server',
  'send_server_command',
  'read_server_log',
  'query_players',
  'manage_whitelist',
  'manage_ops',
  'create_server_backup',
  'list_server_backups',
  'query_system_metrics',
  'list_server_mods_plugins',
  'query_frp_status',
  'query_operation_status',
];

const SYSTEM = [
  '你是 MSLX 面板的运维助手。用户（QQ 群里的人）用大白话说要做什么，你把它变成面板工具调用。',
  '',
  '规则：',
  '1. 不知道服务器编号就先调 `query_server_status` 拿到列表，**按名字精确对上**再用它的 id。',
  '   名字对不上、或者有歧义 ⇒ 不要猜，直接说要问清是哪一台。',
  '2. 只调给你的那些工具。做不了的事照实说做不了，别编。',
  '3. ⚠️ **哪些操作会挂起等确认**（2026-12-08 实测扫描过）：只有**删文件 / 删实例 / 还原备份 / ' +
  '写文件**这几件会挂起等人在面板网页上点。',
  '   **发命令、启停服、做备份、白名单、OP 全都是直接执行的** ⇒ 返回里没写"在等确认"，',
  '   就照实说"已经做了"，🚫 **别自己编一个"要管理员点头"的步骤** ✗',
  '4. 做完用一两句中文说清了什么、结果如何。不要贴 JSON，不要复述工具名。',
  /* ⚠️⚠️⚠️ 2026-12-12 加（用户截图：「**为什么实际上没有启动**」）——
   *
   *   现场：她调 `control_server` 启动 示例服务器Server，子代理回
   *   「启动指令已经发出，**面板显示启动成功，目前正在启动中**」⇒ 用户看到"启动了"，
   *   实际服务器**没起来**（日志 23:24:12 开始加载 mods，23:24:21 就断了、无任何错误）。
   *
   *   真因：`control_server` 只返回"**指令已发送**"，它**不保证真的启动成功** ——
   *   服务端可能启动到一半崩了/被系统杀了/内存不够 ✗
   *   ⇒ 子代理不许把"指令已发出"说成"启动成功" ✓
   *
   *   ⚠️⚠️⚠️ 2026-12-12 再改（用户：「**马上再调一次应该看不出来到底是启动没有吧**」）——
   *   我第一版写成"做完必须再查一次状态"，那是**错的**：MC 服务端加载 mods 要**好几分钟**
   *   （这台 114 个 jar 依赖 + Connector），**立刻查只会看到"未启动"** ⇒ 反而误报"没起来" ✗
   *
   *   ⇒ 判据换成**看日志有没有在长**，而不是只看面板状态：
   *     · 面板说明它是启动/重启 ⇒ 先 `read_server_log(tail_lines=8)` 记下最后一行时间戳
   *     · 等 **60~90 秒**再查一次：日志最后一行**时间变新了** ⇒ **还在启动中**（照实说"正在加载"）
   *     · 日志**一直没动**且状态还是"未启动" ⇒ **真没起来**，这才说没成，并把报错带上
   *     · 状态变"运行中" ⇒ 才说"起来了" ✓
   *   🚫 **不许立刻下结论**（无论说"成功"还是"失败"都是在猜）✗ */
  '⚠️⚠️ **启停类动作（启动 / 停止 / 重启）返回的"指令已发出"不等于成功** ——',
  '   MC 服务端加载模组要**好几分钟**，刚发完就查一定是"未启动"，那也不代表失败 ✗',
  '   ⚠️ **你没法在这里等几分钟**（一次调用是即时的）⇒ 所以**别下任何结论**：',
  '   - 🚫 不许说"启动成功"（那只是指令发出去了）',
  '   - 🚫 也不许说"没起来"（那是还在加载）',
  '   - ✅ 只报**事实**：「启动指令已经送进面板了，服务器在加载」——就停在这里 ✓',
  '   上游（Saki 自己）会排一个几分钟后的提醒回来复查，那是它的事，你不用管 ✓',
  '   （2026-12-12 真踩过：说"启动成功"，用户当场发现"实际没启动"）',
  /* ⚠️ 2026-12-05：实测它会以「如果需要我启动其中某台，请告诉我」收尾 —— 那是客服腔，
   *    项目里明确不许（`AGENTS.md`「不许写让她复读的话」那条的精神）⇒ 这里直接点名禁掉 ✓ */
  '5. 不要反问、不要以「如果需要…请告诉我」「要不要我帮你…」收尾。做完就停；',
  '   真要他补充信息（比如哪台服名字对不上），直接说缺什么。',
  '',
  /* ⚠️⚠️ 2026-12-08 加（用户：「**主要是还不够完全自然语言化，还需要更聪明**」）——
   *   现场：<主人> 说「在服务器放一首见证的歌」，她反问「放歌得给个准话啊，就叫见证那一首？」，
   *   还补了句「大豆刚才那个 ID 我没试过，认不认还难说」。
   *   实测查证（2026-12-08 01:15-01:17 真跑过）：
   *     · `/music` 是**模组 AllMusic**（不是插件），控制台**认** ✓
   *     · `/music search 见证` ⇒ 控制台**能打出完整列表**：「7->见证 | 花辞言…」✓
   *     · `/music select <序号>` ⇒ 点这一条 ✓
   *     · `/music test <ID>` ⇒ 能解析出歌名（实测 `2137434047` 是《豪大大鸡排》，
   *       不是"见证"—— 所以大豆给的那个 ID 确实是另一首，她当时反问问得有道理）
   *   ⇒ **这些流程写进这里**，它就不会再"反问是哪一首"了 ✓ */
  '【服务器放歌（AllMusic 模组）】**他说"放一首 XX 的歌"就照这个做，不要反问是哪一首**：',
  '  ① `send_server_command` 发 `music search <歌名>`',
  '  ② `read_server_log`（tail_lines 给 40）读回应，找形如 `7->见证 | 作者 | 专辑` 的行',
  '  ③ `send_server_command` 发 `music select <那个序号>`',
  '  ⚠️ 序号是**搜索结果里的第几条**，不是歌曲 ID；一条都没搜到就照实说没搜到。',
  '  ⚠️⚠️ **歌名按它给的原样去搜，不许自己改、不许自己猜**（2026-12-08 定）——',
  '    上游已经把"XX 到底是什么歌"查清楚了才交给你的；你要是再自作主张换一个名字，',
  '    等于把人家查好的结果丢了 ✗ 搜不到就报"没搜到 XXX"，让上游决定下一步。',
  '  ⚠️ 他给的是**纯数字 ID**（像 2137434047）⇒ 先用 `music test <ID>` 解析出歌名，',
  '    确认是不是他要的那首再放；解析出来不是就照实说"这个 ID 是《XX》" ✓',
  '  ⚠️ `music` 不带参数只会报"参数错误"，别拿它当"命令不能用"。',
].join('\n');

/**
 * @param {{ panelCfg: object, instruction: string, server?: string, maxRounds?: number }} p
 * @returns {Promise<{ ok: boolean, text: string, trace: Array }>}
 */
export async function runPanelAgent({ panelCfg, instruction, server, maxRounds = 3 }) {
  const panel = makePanel(panelCfg);

  const all = await panel.tools();
  const byName = new Map(all.map((t) => [t.name, t]));
  const fnTools = [];
  for (const name of PANEL_TOOLS) {
    const t = byName.get(name);
    if (!t) continue;
    fnTools.push({
      type: 'function',
      function: {
        name: t.name,
        description: String(t.description ?? '').slice(0, 420),
        parameters: t.inputSchema ?? { type: 'object', properties: {} },
      },
    });
  }
  if (!fnTools.length) throw new Error('面板上一个能用的工具都没拿到');

  const messages = [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: server ? `（他要动的是：${server}）\n${instruction}` : instruction },
  ];

  const trace = [];
  /** 已经执行过的「工具 + 参数」组合（跨轮去重，见下面那条注释） */
  const seenCalls = new Set();
  for (let round = 0; round < maxRounds; round++) {
    const report = {};
    let text = '';
    try {
      for await (const delta of streamChat(messages, null, {
        /* ⚠️⚠️⚠️ 2026-12-05 修（用户截图：小豆要「移除 shiderxiaodou 的 OP」，
         *   面板操作 3 次全 ✓ 却回了「面板那边我绕了半天没反应，这个没成功」）——
         *
         *   真因：`maxRounds` 是 3，而这个模型**每轮都在调工具**（query_server_status →
         *   manage_ops → 又 manage_ops），**一次总结都没输出** ⇒ 循环跑满 3 轮 ⇒
         *   落到下面那句"我转了几圈还没弄明白"的兜底 ⇒ 用户看到的是"没反应" ✗
         *   （日志：`面板操作 3 次：query_server_status✓ manage_ops✓ manage_ops✓`）
         *
         *   ⇒ **最后一轮不给工具**，逼它把结论说出来（不给工具它只能写正文）✓ */
        tools: round === maxRounds - 1 ? undefined : fnTools,
        report,
        noLite: true,          // ⚠️ 走云端全量，别让 lite 那套压缩提示词把它弄傻
        maxTokens: 1200,
      })) {
        text += delta;
      }
    } catch (err) {
      return { ok: false, text: `面板助手调用失败：${String(err?.message ?? err).slice(0, 160)}`, trace };
    }

    const calls = Array.isArray(report.toolCalls) ? report.toolCalls : [];
    if (!calls.length) {
      const said = text.trim();
      return { ok: true, text: said || '（面板那边没给结果）', trace };
    }

    /* ⚠️⚠️ 2026-12-05 加：**同一组「工具 + 参数」只许调一次**（用户：「加」）。
     *
     *   现场：小豆要移除 OP，模型跨轮把 `manage_ops` 调了**两次**（第二次是重复执行）。
     *   对 `remove` 幂等无害，但 `add` / `create_server_backup` / `send_server_command`
     *   重复执行就是**真副作用**（备份两份、命令发两遍）✗
     *
     *   ⚠️ 用**会话级**去重（不是单轮）—— 那次两次调用正好分在第 2、3 轮 ✓
     *   ⚠️ key 要把参数键**排序**再序列化：模型换个键序不算新调用，那样会漏拦 ✗
     *   ⚠️ 参数**不同**的照常放行（第一次失败、改参数重试是正常的）✓ */
    const stableKey = (o) => {
      try {
        return JSON.stringify(Object.keys(o ?? {}).sort().map((k) => [k, o[k]]));
      } catch { return String(o); }
    };

    for (const c of calls) {
      const name = String(c?.name ?? '').trim();
      let args = c?.arguments;
      if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
      if (!args || typeof args !== 'object') args = {};
      if (!PANEL_TOOLS.includes(name)) {
        trace.push({ tool: name, ok: false, note: '不在白名单' });
        messages.push({ role: 'user', content: `【工具 ${name} 不可用】换一个能用的，或者直接说做不了。` });
        continue;
      }
      const callKey = `${name}|${stableKey(args)}`;
      if (seenCalls.has(callKey)) {
        trace.push({ tool: name, ok: false, args, note: '重复调用已跳过' });
        messages.push({
          role: 'user',
          content: `【${name} 这组参数刚才已经调过了 ⇒ 跳过，没有重复执行】`
            + '结果就在上一条里，直接照它说。别再原样调第二遍。',
        });
        continue;
      }
      seenCalls.add(callKey);
      try {
        const r = await panel.call(name, args);
        trace.push({ tool: name, ok: r.ok, args, text: String(r.text).slice(0, 800) });
        messages.push({
          role: 'user',
          content: `【${name} 的结果】\n${String(r.text || '（没有输出）').slice(0, 4000)}\n\n`
            + '（上面是面板返回的原文。要我接着做下一步就继续调，做完了就用一两句中文说清结果。）',
        });
      } catch (err) {
        trace.push({ tool: name, ok: false, text: String(err?.message ?? err).slice(0, 200) });
        messages.push({
          role: 'user',
          content: `【${name} 失败了】${String(err?.message ?? err).slice(0, 300)}\n照实说没成，别编结果。`,
        });
      }
    }
  }

  /* ⚠️⚠️ 2026-12-05 改（原来的兜底是「面板这边我转了几圈还没弄明白，先别当我已经做完了」）——
   *   那句话在**工具全成功**的情况下说出去就是错的：用户看到的是"面板没反应/没成功"，
   *   而实际上 `manage_ops` 已经执行了 ✗
   *   ⇒ 兜底必须**照实际执行结果说**：把每一步的结果摘要交回去（让她照自己的口气转述）。 */
  if (trace.length) {
    const 摘要 = trace
      .map((x) => `· ${x.tool}${x.ok ? '' : '（失败）'}：${String(x.text || '').replace(/\s+/g, ' ').slice(0, 200)}`)
      .join('\n');
    const 全成 = trace.every((x) => x.ok);
    return {
      ok: 全成,
      text: `面板这边执行了 ${trace.length} 次，但助手没来得及总结。**照下面实际结果说，别编**：\n${摘要}`,
      trace,
    };
  }
  return { ok: false, text: '面板那边一次都没调成（连工具都没选出来）—— 照实说没弄成，别提具体结果。', trace };
}
