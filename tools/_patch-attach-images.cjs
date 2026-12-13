/**
 * 需求 ①：**`动这一单` 把对方发的图也带过去**（2026-12-02 用户：「1，2」）。
 *
 * ## 现场
 *   他在群里发了一张图（袋子里三种口味的糖那道数学题）派活，
 *   agent 收到的只有**识图出来的文字**，原图没给 ⇒ 需要看图才能做的活它做不了。
 *
 * ## 改法（4 处）
 *   ① `startRun` 接受 `attachImages: [{ name, buf }]`
 *   ② `startRun` 里 `dir` 定了之后把它们写进任务文件夹（`附件1.png` …）
 *   ③ `dirHint` 固定加一句「文件夹里已有的文件是对方发来的素材，可以看/可以改」
 *      —— 这样不用改函数签名，也不会让提示词每轮变（缓存不受影响）
 *   ④ `bot.js` 的 `动这一单`：从 `event.imageFiles` 取 file id → `get_image` 拿 url →
 *      `loadImageBytes` → 交给 `startRun`
 *
 * ⚠️ 下载失败**绝不能阻塞派活**（每张都 try/catch，拿不到就跳过）。
 */
const fs = require('node:fs');

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
let n = 0;

/* ══ ① + ② + ③：agent-bridge.js ══ */
{
  const P = 'src/agent-bridge.js';
  let s = fs.readFileSync(P, 'utf8');
  if (s.includes('ALREADY_PATCHED_ATTACH_IMAGES')) {
    console.log('agent-bridge 已打过，跳过');
  } else {
    fs.copyFileSync(P, P + '.bak-派活带图-' + stamp);

    /* ① 签名加 attachImages */
    const OLD1 = "  reuseHistId = '',";
    if (!s.includes(OLD1)) {
      console.error('❌ ① 没匹配到 reuseHistId 参数');
      process.exit(1);
    }
    s = s.replace(
      OLD1,
      [
        "  reuseHistId = '',",
        "  /* ALREADY_PATCHED_ATTACH_IMAGES — 2026-12-02：对方发来的图/素材，",
        "   *   落地到本次任务文件夹里，agent 就能直接看（原来是只有识图文字）✓ */",
        "  attachImages = [],",
      ].join('\n'),
    );
    n++;

    /* ② dir 定了之后写进去 */
    const OLD2 = "  if (dir) state.running.dir = dir;";
    if (!s.includes(OLD2)) {
      console.error('❌ ② 没匹配到 state.running.dir');
      process.exit(1);
    }
    s = s.replace(
      OLD2,
      [
        "  /* ALREADY_PATCHED_ATTACH_IMAGES：把附件写进任务文件夹（失败只记日志，不挡派活） */",
        "  try {",
        "    const imgs = Array.isArray(attachImages) ? attachImages.filter((x) => x && x.buf) : [];",
        "    if (dir && imgs.length) {",
        "      mkdirSync(dir, { recursive: true });",
        "      let k = 0;",
        "      for (const it of imgs) {",
        "        k += 1;",
        "        const ext = String(it.name ?? '').match(/\\.(png|jpe?g|gif|webp)$/i)?.[1] ?? 'png';",
        "        const fp = join(dir, `附件${k}.${ext}`);",
        "        writeFileSync(fp, it.buf);",
        "        log.info(`[任务] 附件已放进任务文件夹：${basename(fp)}（${Math.round(it.buf.length / 1024)}KB）`);",
        "      }",
        "    }",
        "  } catch (e) {",
        "    log.warn(`[任务] 附件落地失败（不影响派活）：${e.message}`);",
        "  }",
        "  if (dir) state.running.dir = dir;",
      ].join('\n'),
    );
    n++;

    /* ③ dirHint 固定加一句（两处） */
    const OLD3 =
      "? `\\n\\n本次任务文件夹（上面规则 5 说的那个路径，产物全部放它根下）：${taskDir}\\n`";
    const cnt3 = s.split(OLD3).length - 1;
    if (cnt3 >= 1) {
      s = s.split(OLD3).join(
        "? `\\n\\n本次任务文件夹（上面规则 5 说的那个路径，产物全部放它根下）：${taskDir}\\n` +\n" +
          "      '⚠️ 这个文件夹里**已经有的文件**（比如 `附件1.png`）是对方发来的素材 —— 可以直接看、可以改，别当它们不存在 ✓\\n'",
      );
      n += cnt3;
    } else {
      console.log('⚠️ ③ 没匹配到 dirHint（跳过，附件仍会落地）');
    }

    fs.writeFileSync(P, s, 'utf8');
    console.log('✅ agent-bridge.js 改好');
  }
}

/* ══ ④：bot.js 的动这一单 ══ */
{
  const P = 'src/bot.js';
  let s = fs.readFileSync(P, 'utf8');
  if (s.includes('ALREADY_PATCHED_TASK_IMAGES')) {
    console.log('bot.js 已打过，跳过');
  } else {
    fs.copyFileSync(P, P + '.bak-派活带图-' + stamp);
    const OLD =
      "        // 🚫 **不许 await** —— 这活要跑好几分钟，await 会把她这条回复卡住 ✗\n" +
      "        agentBridge\n" +
      "          .startRun({";
    if (!s.includes(OLD)) {
      console.error('❌ ④ 没匹配到 startRun 调用点');
      process.exit(1);
    }
    const NEW = [
      "        /* ALREADY_PATCHED_TASK_IMAGES — 2026-12-02：把**这次带的图**也交给 agent，",
      "         *   原来只把识图文字写进任务描述，原图它看不到 ✗",
      "         *   ⚠️ 每张都 try/catch，拿不到就跳过，**绝不挡派活** ✓ */",
      "        let attachImages = [];",
      "        try {",
      "          const fids = Array.isArray(event?.imageFiles) ? event.imageFiles.filter(Boolean).slice(0, 8) : [];",
      "          for (const f of fids) {",
      "            try {",
      "              const r = await this.call('get_image', { file: String(f) });",
      "              const u = r?.data?.file ?? r?.file ?? r?.data?.url ?? r?.url;",
      "              if (!u) continue;",
      "              const buf = await visionCache.loadImageBytes(String(u));",
      "              if (buf?.length) attachImages.push({ name: 'img.png', buf });",
      "            } catch {}",
      "          }",
      "          if (attachImages.length) log.info(`[工具] 派活带了 ${attachImages.length} 张图`);",
      "        } catch {}",
      "        // 🚫 **不许 await** —— 这活要跑好几分钟，await 会把她这条回复卡住 ✗",
      "        agentBridge",
      "          .startRun({",
    ].join('\n');
    s = s.replace(OLD, NEW + '\n' /* 后面接原有参数 */);
    // 在 startRun 的 related: true, 后面插 attachImages
    const OLD2 = "            model: selectedModel?.name ?? '',\n            related: true,\n          })";
    if (s.includes(OLD2)) {
      s = s.replace(
        OLD2,
        "            model: selectedModel?.name ?? '',\n            related: true,\n            attachImages,\n          })",
      );
      n++;
    } else {
      console.log('⚠️ ④ 没匹配到 related: true 那段（attachImages 可能没传进去）');
    }
    fs.writeFileSync(P, s, 'utf8');
    console.log('✅ bot.js 改好');
  }
}

console.log('共改 ' + n + ' 处');
