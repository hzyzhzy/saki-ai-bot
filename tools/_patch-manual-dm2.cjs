/**
 * 修「手动接管时发的**私聊**消息不进上下文」—— v2（正则版，v1 多行字面量没命中）。
 */
const fs = require('node:fs');

const P = 'src/bot.js';
let s = fs.readFileSync(P, 'utf8');

if (s.includes('ALREADY_PATCHED_MANUAL_DM')) {
  console.log('已经打过补丁，跳过');
  process.exit(0);
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
fs.copyFileSync(P, P + '.bak-手动私聊进上下文2-' + stamp);

/* 用正则：从「post_type === 'message_sent'」到「lastBotLines(gid」整段替换 */
const re =
  /([ \t]*)if \(\r?\n[ \t]*payload\?\.post_type === 'message_sent' &&\r?\n[ \t]*payload\?\.message_type === 'group' &&\r?\n[ \t]*gid &&\r?\n[ \t]*txt\r?\n[ \t]*\) \{\r?\n[ \t]*const mine = recent\.lastBotLines\(gid, \{ n: 20, uids: \[\] \}\) \?\? \[\];/;

if (!re.test(s)) {
  console.error('❌ 正则没匹配到');
  const i = s.indexOf("post_type === 'message_sent'");
  console.error('   上下文：' + JSON.stringify(s.slice(Math.max(0, i - 60), i + 260)));
  process.exit(1);
}

const IND = '        ';
const NEW = [
  IND + '/* ALREADY_PATCHED_MANUAL_DM —— 2026-12-02（用户：「这是我手动发送的，按道理手动发送不是能进历史吗」）——',
  IND + ' *   原来这里写死 `message_type === \'group\'` ⇒ **私聊里手动发的消息一个字都不记**，',
  IND + ' *   交回 bot 后对方一提起来她只能装不知道 ✗',
  IND + ' *   ⇒ 放宽到「群聊 or 私聊」，桶名分别取 `group_id` / `dm:<user_id>` ✓',
  IND + ' *   ⚠️ 图片/表情包仍然不记（指纹判据复杂，贸然记会重复）—— 这次只放开文字。 */',
  IND + 'const _mt = String(payload?.message_type ?? \'\');',
  IND + 'const _bucket =',
  IND + "  _mt === 'group'",
  IND + '    ? String(payload?.group_id ?? \'\')',
  IND + "    : _mt === 'private'",
  IND + '      ? `dm:${String(payload?.user_id ?? \'\')}`',
  IND + "      : '';",
  IND + 'if (',
  IND + "  payload?.post_type === 'message_sent' &&",
  IND + '  _bucket &&',
  IND + '  txt',
  IND + ') {',
  IND + '  const mine = recent.lastBotLines(_bucket, { n: 20, uids: [] }) ?? [];',
].join('\n');

s = s.replace(re, NEW);

/* 日志行带上群/私聊 */
const OLD2 = 'log.info(`[手动接管·记上下文] 群${gid}：${txt.slice(0, 24)}`);';
if (s.includes(OLD2)) {
  s = s.replace(
    OLD2,
    'log.info(`[手动接管·记上下文] ${_mt === \'group\' ? `群${_bucket}` : `私聊${String(payload?.user_id ?? \'\')}`}：${txt.slice(0, 24)}`);',
  );
}

fs.writeFileSync(P, s, 'utf8');
console.log('✅ 手动接管的私聊文字现在也进上下文了');
console.log('   备份: ' + P + '.bak-手动私聊进上下文2-' + stamp);
