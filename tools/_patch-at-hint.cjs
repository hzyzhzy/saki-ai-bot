/**
 * 「有没有 @ 你」要明确告诉她（2026-12-03 用户：「有没有 @ 应该要让 bot 知道」）。
 *
 * ## 现场（11:03，群 200000009）
 *   日志：`[收到] Luminiflux：[引用#-1734794718] 去这里给我买个肠粉  [at=1(10000002) **atMe=true**]`
 *   她的思考：`按提示规则这不是在跟我说话…可以用 skip_reply` →
 *             `系统提示说被引用的是别人说的话，**他没 @ 我**。`
 *   ⇒ 调「不接」→ 被工具拒（"这条 @ 了你"）→ **跑第 2 轮**才答。
 *
 * ## 真因
 *   `❗@了你` 这个标记只出现在**聊天记录**里（`recent.js:1065`）。
 *   而**当前这条消息被 `message_id` 从聊天记录里剔除了**（`bot.js:8727`，防重复）
 *   ⇒ 她**看不到"这条 @ 了你"**，只能从 `[引用#xxx] + 正文`自行推测 ⇒ 推成"没 @ 我" ✗
 *
 * ## 改法
 *   在 `_tailDyn`（末尾动态区，每轮会变的那段，不影响前缀缓存）里补一句。
 *   ⇒ 她一开口就知道"这条是冲我来的" ⇒ **不会去调「不接」** ⇒ 也就没有那次多余的重新生成。
 *
 * ⚠️ 「不接」被拒之后重新生成**是对的**（她得看材料才能好好答），
 *    真正该消掉的是**那次白调的「不接」** —— 补这一句正好治它。
 */
const fs = require('node:fs');

const P = 'src/bot.js';
let s = fs.readFileSync(P, 'utf8');

if (s.includes('ALREADY_PATCHED_AT_HINT')) {
  console.log('已经打过补丁，跳过');
  process.exit(0);
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
fs.copyFileSync(P, P + '.bak-@提示-' + stamp);

const OLD = '      if (whereHint) _tailDyn.push(whereHint);';
if (!s.includes(OLD)) {
  console.error('❌ 没匹配到 whereHint 那行');
  process.exit(1);
}

const NEW = [
  '      if (whereHint) _tailDyn.push(whereHint);',
  '      /* ALREADY_PATCHED_AT_HINT —— 2026-12-03（用户：「有没有 @ 应该要让 bot 知道」）——',
  '       *   `❗@了你` 只标在「聊天记录」里，**当前这条被 message_id 剔除了** ⇒ 她看不到，',
  '       *   只能自己猜（现场推成「他没 @ 我」→ 白调一次「不接」→ 被拒 → 多跑一轮重生成）✗',
  '       *   ⇒ 在末尾动态区直接告诉她（每轮会变，不影响前缀缓存）✓ */',
  '      try {',
  '        const _atMeNow =',
  '          event?.message_type === \\'group\\' && this.selfId',
  '            ? msg.isAt(msg.toSegments(event?.message), this.selfId)',
  '            : false;',
  '        if (_atMeNow) {',
  '          _tailDyn.push(',
  '            \\'⚠️⚠️ **这条消息 @ 了你**（at 段指向你）⇒ 这是明确在跟你说话，**必须回**；\\' +',
  '              \\'🚫 不许用「不接」这个工具（它会被拒），也别把它当成"别人在聊天"✗\\',',
  '          );',
  '        }',
  '      } catch {}',
].join('\n');

s = s.replace(OLD, NEW);
fs.writeFileSync(P, s, 'utf8');
console.log('✅ 补了「这条 @ 了你」的提示');
console.log('   备份: ' + P + '.bak-@提示-' + stamp);
