import fs from 'node:fs';

const p = 'src/bot.js';
let s = fs.readFileSync(p, 'utf8');
let lines = s.split('\n');
const cr = lines[0].endsWith('\r') ? '\r' : '';

/* ── ① 定位 questAsk（类方法） ── */
const headIdx = lines.findIndex((l) => /questAsk\s*\(\s*\)\s*\{/.test(l));
if (headIdx < 0) { console.log('✗ 找不到 questAsk'); process.exit(1); }
let endIdx = -1;
for (let k = headIdx + 1; k < headIdx + 60; k++) {
  if (/^  \}/.test(lines[k])) { endIdx = k; break; }
}
if (endIdx < 0) { console.log('✗ 找不到结尾'); process.exit(1); }

/* 原“为什么重试”那段注释（headIdx+13 .. headIdx+20）原样保留 */
const keepComment = lines.slice(headIdx + 13, headIdx + 21).map((l) => l.replace(/\r$/, ''));
if (!keepComment.some((l) => l.includes('2026-10-22'))) {
  console.log('⚠️ 注释定位可能不对，头几行：', JSON.stringify(keepComment.slice(0, 2)));
}

const body = [
  '  questAsk(gid = \'\') {',
  '    /* ⚠️⚠️ 2026-12-03 加（用户：「**现在剧情的输出不在思考链显示，把它改成显示**」）——',
  '     *   剧情走的是 `p.ask()` 这条独立通道，原来**一张 think 卡片都不建** ⇒',
  '     *   页面上只有聊天那些卡片，她在写剧情时写了什么、上一段什么样，全看不见 ✗',
  '     *   ⇒ 传了 gid 就建一张卡（`from: （剧情）`）：生成的这一段落到卡片「回复」栏，',
  '     *     有 reasoning 就一并记进思考块 ✓',
  '     *   ⚠️ **judge（软拒绝检测）那几处故意不传 gid** —— 它只是判一下，',
  '     *     不该把判定结果盖到卡片的「回复」栏上 ✗ */',
  '    let tlId = \'\';',
  '    let round = 0;',
  '    const card = () => {',
  '      if (tlId || !gid) return tlId;',
  '      try {',
  '        tlId = thinkLog.start({',
  '          gid: String(gid ?? \'\'),',
  '          who: String(this.selfId ?? \'\'),',
  '          from: \'（剧情）\',',
  '          msgText: \'写剧情\',',
  '          reason: \'剧情：这一段由她自己写\',',
  '        });',
  '      } catch {}',
  '      return tlId;',
  '    };',
  '    return async (messages) => {',
  '      const run = async () => {',
  '        let out = \'\';',
  '        const id = card();',
  '        for await (const d of streamChat(messages, undefined, {',
  '          maxTokens: 16000,',
  '          timeoutMs: 150000,',
  '          thinking: { type: \'disabled\' },',
  '          ...(id ? { report: { onReasoning: (c) => thinkLog.appendThink(id, c, round + 1) } } : {}),',
  '        })) {',
  '          out += d;',
  '        }',
  '        /* 思考关着的时候没有 reasoning 可落 ⇒ 至少把**她写出来的这一段**记进卡片，',
  '         * 落到「回复」栏（`finish` 的 reply 是覆盖写，重写一次就显示最后一次）✓ */',
  '        try {',
  '          if (id) {',
  '            round += 1;',
  '            thinkLog.appendThink(id, `【第 ${round} 次生成，${out.length} 字】\\n`, round);',
  '            thinkLog.finish(id, { reply: out });',
  '          }',
  '        } catch {}',
  '        return out;',
  '      };',
  ...keepComment,
  '      try {',
  '        return await run();',
  '      } catch (e) {',
  '        log.warn(`[剧情] 生成失败（${e.message}）→ 1 秒后重试一次（降级已生效）`);',
  '        await new Promise((s) => setTimeout(s, 1000));',
  '        try {',
  '          return await run();',
  '        } catch (e2) {',
  '          try {',
  '            if (tlId) thinkLog.finish(tlId, { failed: true, note: `剧情生成失败：${e2.message}`.slice(0, 200) });',
  '          } catch {}',
  '          throw e2;',
  '        }',
  '      }',
  '    };',
  '  }',
].map((l) => l + cr);

lines.splice(headIdx, endIdx - headIdx + 1, ...body);
s = lines.join('\n');
console.log('✓ questAsk 已换成带卡片版（L' + (headIdx + 1) + '）');

/* ── ② 只有三处「真生成」的 ask 传 gid；judge 一律不传 ── */
const subs = [
  [
    'ask: this.questAsk(), judge: this.questAsk()',
    'ask: this.questAsk(gid), judge: this.questAsk()',
    1,
  ],
  ['const ask = this.questAsk();', 'const ask = this.questAsk(gid);', 2],
];
for (const [a, b, want] of subs) {
  const n = s.split(a).length - 1;
  if (n !== want) { console.log('⚠️ 期望', want, '处，实际', n, '处：', a.slice(0, 40)); continue; }
  s = s.split(a).join(b);
  console.log('✓ 替换', n, '处：', a.slice(0, 40));
}
fs.writeFileSync(p, s, 'utf8');
console.log('最终：questAsk(gid) =', (s.match(/this\.questAsk\(gid\)/g) || []).length,
  '｜questAsk() =', (s.match(/this\.questAsk\(\)/g) || []).length);
const bb = fs.readFileSync(p);
console.log('BOM?', bb[0] === 0xef, '| 字节', bb.length);
