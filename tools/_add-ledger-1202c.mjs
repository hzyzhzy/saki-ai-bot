import fs from 'node:fs';

const p = 'docs/项目进度.md';
let s = fs.readFileSync(p, 'utf8');
const anchor = '## 2026-12-02 20:22 **她为什么敢说「做好了、视频自动发群里了」**';
const i = s.indexOf(anchor);
if (i < 0) { console.log('锚点没找到'); process.exit(1); }

const block = `## 2026-12-02 20:33 **"多余的第二个进程"会把正在跑的活标成 killed**（\`5e809c0\`）

### ① 现场

\`\`\`
20:22:41  [任务] 开跑（<主人> 在群 200000009）：制作一段火箭发射的动画短片…
20:23:16  [观察] 接回上次没总结完的 1333 条消息        ← 有一个**多余的** src/index.js 启动了
20:23:16  人设包「saki」…  [上下文] 重启恢复：6 个群 / 843 条
20:23:16  [任务] 启动时发现上个进程留下的"正在跑"→ **排队等着自动接着做**
          ⇒ 那单被标成 killed，只跑了 35 秒
\`\`\`

而那个进程**连协议端都没到就退了**（3099 还被 33068 占着）⇒ \`resumePending(bot)\` 压根没被调用
⇒ 那条"排队等着接着做"**挂在 \`state/agent.json\` 里没人消费**，用户看到的就是"答应了但什么都没有" ✗

⚠️ 那个多余的启动**来源没查到**（不是 start-bot 重试 —— 它没有 watch/retry；也不是 dsh 插件 ——
插件里没有 import \`agent-bridge\`）。但不管来源，**这个副作用本身必须无害化**。

### ② 真因：模块加载 = 有副作用

\`src/agent-bridge.js\` 顶层（L625 起）在**加载时**就做两件事：

| 做的事 | 后果 |
| --- | --- |
| \`state.running\` 有值 ⇒ 塞进 \`state.resume\`（排队接着做）、清空 \`running\` | 任何进程加载它都会触发 |
| 历史里 \`status === 'running'\` 的一律改 \`killed\` | 多账号里**别的号**正在跑的活也会被标 killed |

⇒ 任何**多余的一次启动**（或任何 import 它的脚本）都等于"杀掉用户正在等的活" ✗
（实测证据：20:21:12 / 20:21:22 我两次 \`node -e import('./src/agent-bridge.js')\` 测提示词，
就打出过同样的启动日志 —— 那次要是正好有活在跑，一样会被杀）

### ③ 改法：启动清理只在"真接管这个号"时做

新增 \`anotherInstanceAlive()\`：读当前号的 \`stateDir()/bot.lock\`，pid **活着且不是自己** ⇒ 已有实例在跑。

\`\`\`js
const busyElsewhere =
  (state.running || hist.tasks.some((t) => t && t.status === 'running')) && anotherInstanceAlive();
if (busyElsewhere) {
  log.warn('[任务] 已经有一个实例在跑 ⇒ 这次启动**不碰**正在做的活：不标 killed、不清 running、不排队');
} else if (state.running) { …原来那段… }
if (!busyElsewhere) { …原来"标 killed"那段… }
\`\`\`

- ⚠️ **不 \`process.exit\`**：本文件会被一次性脚本 import，import 就退出会把那些脚本一起干掉 ⇒ 只跳过清理 ✓
- ⚠️ **正常重启不受影响**：旧进程已死 ⇒ \`process.kill(pid,0)\` 抛错 ⇒ 照旧清理 + 排队 + 连上后接着做 ✓

### ④ 怎么验的

**A. 活实例在跑时 import 它，不碰文件**（那时 33068 还在跑、lock 指着它）：

\`\`\`
hist 文件被改了吗: ✓ 没碰
mtime 变了吗:     ✓ 没变
\`\`\`

**B. 真重启时排队记录被正常消费**（\`state.resume\` 里那条挂了一整小时的活真的跑起来了）：

\`\`\`
[20:33:27] INF [任务] 自动接着上次被打断的活：制作一段火箭发射的动画短片…
[20:33:43] INF [任务] 开跑（<主人> 在群 200000009）：制作一段火箭发射的动画短片…
\`\`\`

⚠️ 注意任务名**没有**「搜…」前缀了 —— 上一件修复（视频不再走搜图）也在起作用 ✓

三个号 20:33:18 重启完，3099/3100/3101 = 32940 / 35496 / 9932，与 lock 一致。

### ⑤ 顺带记一条待办

\`resumePending()\` **只在启动那一刻被调用一次** ⇒ 运行期任何来源往 \`state.resume\` 写的东西，
都要等下一次重启才有人消费。这次修掉源头（多余进程不再写）之后该场景消失，
但**若以后还有别的来源写 \`resume\`，需要加一个消费者**。

---

`;

s = s.slice(0, i) + block + s.slice(i);
fs.writeFileSync(p, s, 'utf8');
const b = fs.readFileSync(p);
console.log('BOM?', b[0] === 0xEF, '| 字节', b.length);
