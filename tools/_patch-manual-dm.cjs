/**
 * 修「手动接管时发的**私聊**消息不进上下文」（2026-12-02 用户报的）。
 *
 * ## 现场
 *   用户用手机/别的客户端登她的号，手动发了：
 *     · 一张 DSH 截图
 *     · 「用Astra做模组」
 *     · 「启动」
 *   然后交回 bot。之后对方回「还可以」，她**完全不知道在说什么** ——
 *   因为那几句**根本没进她的上下文**。
 *
 * ## 真因（`bot.js:2309-2314`）
 *   那段"手动接管记上下文"判的是：
 *     `payload.post_type === 'message_sent' && payload.message_type === 'group'`
 *   ⇒ **只做群聊**。注释里也写着「⚠️ 只做**群聊文字**：私聊、文件/图片、表情包先不动」。
 *   ⇒ 私聊里手动发的消息被 `isOwnEcho` 拦下后**直接丢弃**，一个字都不进 `dm:` 桶 ✗
 *
 * ## 改法
 *   把判据放宽到「群聊 **或** 私聊」，桶名对应：
 *     · 群   ⇒ `String(payload.group_id)`
 *     · 私聊 ⇒ `dm:<user_id>`
 *   `recent.rememberBot()` 本来就支持 `private`（`recent.js:561` 明确放行），
 *   只是当年这里没调它 ✓
 *
 * ⚠️ 去重逻辑原样保留：先看上下文里有没有这句，有就不记（发送那条路已经记过）。
 * ⚠️ 图片/表情包仍然不做（那几种指纹判据复杂，贸然记会重复）—— 这次只放开**私聊文字**。
 */
const fs = require('node:fs');

const P = 'src/bot.js';
let s = fs.readFileSync(P, 'utf8');

if (s.includes('ALREADY_PATCHED_MANUAL_DM')) {
  console.log('已经打过补丁，跳过');
  process.exit(0);
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
fs.copyFileSync(P, P + '.bak-手动私聊进上下文-' + stamp);

const OLD = [
  '        if (',
  "          payload?.post_type === 'message_sent' &&",
  "          payload?.message_type === 'group' &&",
  '          gid &&',
  '          txt',
  '        ) {',
  '          const mine = recent.lastBotLines(gid, { n: 20, uids: [] }) ?? [];',
].join('\n');

if (!s.includes(OLD)) {
  console.error('❌ 没匹配到手动接管那段判据');
  process.exit(1);
}

const NEW = [
  '        /* ALREADY_PATCHED_MANUAL_DM —— 2026-12-02（用户：「这是我手动发送的，',
  '         *   按道理手动发送不是能进历史吗」）——',
  '         *   原来这里写死 `message_type === \'group\'` ⇒ **私聊里手动发的消息一个字都不记**，',
  '         *   交回 bot 后对方一提起来她只能装不知道 ✗',
  '         *   ⇒ 放宽到「群聊 or 私聊」，桶名分别取 `group_id` / `dm:<user_id>` ✓',
  '         *   ⚠️ 图片/表情包仍然不记（指纹判据复杂，贸然记会重复）—— 这次只放开文字。 */',
  '        const _mt = String(payload?.message_type ?? \'\');',
  '        const _bucket =',
  "          _mt === 'group'",
  '            ? String(payload?.group_id ?? \'\')',
  "            : _mt === 'private'",
  '              ? `dm:${String(payload?.user_id ?? \'\')}`',
  "              : '';",
  '        if (',
  "          payload?.post_type === 'message_sent' &&",
  '          _bucket &&',
  '          txt',
  '        ) {',
  '          const mine = recent.lastBotLines(_bucket, { n: 20, uids: [] }) ?? [];',
].join('\n');

s = s.replace(OLD, NEW);

// 日志那行也带上"私聊/群"
const OLD2 = '            log.info(`[手动接管·记上下文] 群${gid}：${txt.slice(0, 24)}`);';
if (s.includes(OLD2)) {
  s = s.replace(
    OLD2,
    '            log.info(`[手动接管·记上下文] ${_mt === \'group\' ? `群${_bucket}` : `私聊${String(payload?.user_id ?? \'\')}`}：${txt.slice(0, 24)}`);',
  );
}

fs.writeFileSync(P, s, 'utf8');
console.log('✅ 手动接管的私聊文字现在也进上下文了');
console.log('   备份: ' + P + '.bak-手动私聊进上下文-' + stamp);
