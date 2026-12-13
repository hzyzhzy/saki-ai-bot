/**
 * 需求 ① 第二轮：改成「**只传图片 id，让 startRun 自己下载**」。
 *
 * v1 想在 `bot.js` 里先下载成 Buffer 再传 —— 不行：下载是异步的，
 *   `startRun` 是 fire-and-forget（不许 await，await 会把她这条回复卡住），
 *   所以 `bot.js` 那条路上**没法等下载完**。
 *
 * ⇒ 改成：`bot.js` 只把 `event.imageFiles`（协议端的 file id）传下去，
 *   `startRun` 内部（本来就是 async）自己 `get_image` + `loadImageBytes` + 写盘。
 *   ⚠️ 下载失败只记日志，绝不挡派活。
 */
const fs = require('node:fs');

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
let n = 0;

/* ══ agent-bridge.js ══ */
{
  const P = 'src/agent-bridge.js';
  let s = fs.readFileSync(P, 'utf8');
  if (s.includes('ALREADY_PATCHED_ATTACH_IDS')) {
    console.log('A 已打过，跳过');
  } else {
    fs.copyFileSync(P, P + '.bak-派活带图v2-' + stamp);

    // ① 参数：attachFileIds
    const A = "  attachImages = [],";
    if (!s.includes(A)) {
      console.error('❌ A① 没找到 attachImages 参数');
      process.exit(1);
    }
    s = s.replace(
      A,
      [
        "  attachImages = [],",
        "  /* ALREADY_PATCHED_ATTACH_IDS — 2026-12-02：协议端的 file id 列表。",
        "   *   由 startRun 自己下载（`bot.js` 那条路不能 await，会卡住她的回复）✓ */",
        "  attachFileIds = [],",
      ].join('\n'),
    );
    n++;

    // ② 在附件落地那段之前，先把 file id 下载成 buf 塞进 imgs
    const B = "    const imgs = Array.isArray(attachImages) ? attachImages.filter((x) => x && x.buf) : [];";
    if (!s.includes(B)) {
      console.error('❌ A② 没找到 imgs 那行');
      process.exit(1);
    }
    s = s.replace(
      B,
      [
        "    let imgs = Array.isArray(attachImages) ? attachImages.filter((x) => x && x.buf) : [];",
        "    /* ALREADY_PATCHED_ATTACH_IDS：把 file id 自己下下来（失败就跳过，绝不挡派活） */",
        "    const ids = Array.isArray(attachFileIds) ? attachFileIds.filter(Boolean).slice(0, 8) : [];",
        "    if (ids.length) {",
        "      try {",
        "        const vc = await import('./vision-cache.js');",
        "        for (const f of ids) {",
        "          try {",
        "            const r = await bot.call('get_image', { file: String(f) });",
        "            const u = r?.data?.file ?? r?.file ?? r?.data?.url ?? r?.url;",
        "            if (!u) continue;",
        "            const buf = await vc.loadImageBytes(String(u));",
        "            if (buf?.length) imgs.push({ name: 'img.png', buf });",
        "          } catch {}",
        "        }",
        "        if (imgs.length) log.info(`[任务] 收到 ${imgs.length} 张附件图`);",
        "      } catch (e) {",
        "        log.warn(`[任务] 附件下载失败（不影响派活）：${e.message}`);",
        "      }",
        "    }",
      ].join('\n'),
    );
    n++;

    fs.writeFileSync(P, s, 'utf8');
    console.log('✅ agent-bridge.js 改好');
  }
}

/* ══ bot.js ══ */
{
  const P = 'src/bot.js';
  let s = fs.readFileSync(P, 'utf8');
  if (s.includes('attachFileIds: event')) {
    console.log('B 已打过，跳过');
  } else {
    fs.copyFileSync(P, P + '.bak-派活带图v2-' + stamp);
    const OLD = "            related: true,\n          })";
    if (!s.includes(OLD)) {
      console.error('❌ B 没匹配到 related: true 那段');
      process.exit(1);
    }
    s = s.replace(
      OLD,
      [
        "            related: true,",
        "            /* ALREADY_PATCHED_ATTACH_IDS：把这次带的图（协议端 file id）交给它，",
        "             *   由 startRun 自己下载落地（这条路上不能 await）✓ */",
        "            attachFileIds: Array.isArray(event?.imageFiles) ? event.imageFiles : [],",
        "          })",
      ].join('\n'),
    );
    fs.writeFileSync(P, s, 'utf8');
    n++;
    console.log('✅ bot.js 改好');
  }
}

console.log('共改 ' + n + ' 处');
