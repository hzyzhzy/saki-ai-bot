import fs from 'node:fs';

const p = 'src/bot.js';
let s = fs.readFileSync(p, 'utf8');
const lines = s.split('\n');

/* ── ① questAsk 换成"带卡片"版本 ── */
const headIdx = lines.findIndex((l) => /questAsk\s*\(\s*\)\s*\{/.test(l));
if (headIdx < 0) { console.log('✗ 找不到 questAsk'); process.exit(1); }
/* 结束行：从函数头往后找第一个只含两个空格的 `}`（类方法缩进） */
let endIdx = -1;
for (let k = headIdx + 1; k < headIdx + 60; k++) {
  if (/^  \}\s*$/.test(lines[k])) { endIdx = k; break; }
}
if (endIdx < 0) { console.log('✗ 找不到 questAsk 结尾'); process.exit(1); }
console.log('questAsk 从 L' + (headIdx + 1) + ' 到 L' + (endIdx + 1));

const cr = lines[headIdx].endsWith('\r') ? '\r' : '';
const body = [
  '  questAsk(gid = \'\') {',
  '    /* ⚠️⚠️ 2026-12-03 加（用户：「**现在剧情的输出不在思考链显示，把它改成显示**」）——',
  '     *   剧情走的是 `p.ask()` 这条独立通道，原来**一个 think 卡片都不建** ⇒',
  '     *   页面上只看到聊天那些卡片，她在写剧情时写了什么、卡没卡，全看不见 ✗',
  '     *   ⇒ 传了 gid 就建一张卡（`from: （剧情）`），把这一段生成的东西写进「回复」栏、',
  '     *     有 reasoning 就一并记进思考块 ✓',
  '     *   ⚠️ **judge（软拒绝检测）那几处故意不传 gid** —— 它只是判一下，',
  '     *     不该把判定结果覆盖到卡片的「回复」栏上 ✗ */',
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
  '         * 落到「回复」栏（`finish` 的 reply 是幂等覆盖，重写一次就显示最后一次）✓ */',
  '        try {',
  '          if (id) {',
  '            round += 1;',
  '            thinkLog.appendThink(id, `\\n【第 ${round} 次生成，${out.length} 字】\\n`, round);',
  '            thinkLog.finish(id, { reply: out });',
  '          }',
  '        } catch {}',
  '        return out;',
  '      };',
  ...lines.slice(headIdx + 7, endIdx).map((l) => l.replace(/\r$/, '')), // 保留原来那段重试注释和 try/catch
].map((l) => l + cr);

/* 原函数体里第 8 行开始才是"重试注释 + try/catch"（headIdx+7 = 23914 那行 thinking: disabled 之后）——
   这里要精确：原函数 23907 头、23908 return async、23909 run、...、23919 `};`、23920 起注释、23928 try */
/* 重新算：把原文件 23919（`      };` 结束 run）之后到 endIdx-1 的内容接上 */
const tailStart = headIdx + 12; /* 23907+12 = 23919 → `      };` 那行（含）之后一行开始 */
const tail = lines.slice(tailStart, endIdx).map((l) => l.replace(/\r$/, ''));
console.log('接上的尾巴第一行：', JSON.stringify(tail[0] || '').slice(0, 60));
console.log('接上的尾巴末行：', JSON.stringify(tail[tail.length - 1] || '').slice(0, 60));

/* 用正确的尾巴重建（body 里已经手写了 run，所以只接"重试注释 + try/catch"） */
const bodyFinal = [
  '  questAsk(gid = \'\') {',
  '    /* ⚠️⚠️ 2026-12-03 加（用户：「**现在剧情的输出不在思考链显示，把它改成显示**」）——',
  '     *   剧情走的是 `p.ask()` 这条独立通道，原来**一个 think 卡片都不建** ⇒',
  '     *   页面上只看到聊天那些卡片，她在写剧情时写了什么全看不见 ✗',
  '     *   ⇒ 传了 gid 就建一张卡（`from: （剧情）`），把这一段写出来的东西落到「回复」栏、',
  '     *     有 reasoning 就一并记进思考块 ✓',
  '     *   ⚠️ **judge（软拒绝检测）那几处故意不传 gid** —— 它只是判一下，',
  '     *     不该把判定结果覆盖到卡片的「回复」栏上 ✗ */',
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
  '         * 落到「回复」栏（`finish` 的 reply 是幂等覆盖，重写一次就显示最后一次）✓ */',
  '        try {',
  '          if (id) {',
  '            round += 1;',
  '            thinkLog.appendThink(id, `\\n【第 ${round} 次生成，${out.length} 字】\\n`, round);',
  '            thinkLog.finish(id, { reply: out });',
  '          }',
  '        } catch {}',
  '        return out;',
  '      };',
  '      /* ⚠️ 失败重试（原逻辑，一字未改）—— 见下面那段注释 */',
  '      try {',
  '        return await run();',
  '      } catch (e) {',
  '        log.warn(`[剧情] 生成失败（${e.message}）→ 1 秒后重试一次（降级已生效）`);',
  '        await new Promise((s) => setTimeout(s, 1000));',
  '        try {',
  '          return await run();',
  '        } catch (e2) {',
  '          try { if (tlId) thinkLog.finish(tlId, { failed: true, note: `剧情生成失败：${e2.message}`.slice(0, 200) }); } catch {}',
  '          throw e2;',
  '        }',
  '      }',
  '    };',
  '  }',
].map((l) => l + cr);

lines.splice(headIdx, endIdx - headIdx + 1, ...bodyFinal);
s = lines.join('\n');

/* ── ② 三处调用点：ask 传 gid（judge 保持不传） ── */
const before = (s.match(/this\.questAsk\(\)/g) || []).length;
s = s.split('this.questAsk()').join('this.questAsk(gid)');
console.log('questAsk() 调用点替换', before, '处');

/* ★ 但 judge 那三处要改回不传 gid（不然判定结果会盖住卡片回复栏） */
s = s.replace(
  'ask: this.questAsk(gid), judge: this.questAsk(gid)',
  'ask: this.questAsk(gid), judge: this.questAsk()',
);
s = s.replace(
  "          judge: this.questAsk(gid),\n          hint: forceEnd ? undefined : hint || undefined,",
  "          judge: this.questAsk(),\n          hint: forceEnd ? undefined : hint || undefined,",
);
s = s.replace(
  "          judge: this.questAsk(gid),\n          extraHint: hint,",
  "          judge: this.questAsk(),\n          extraHint: hint,",
);

fs.writeFileSync(p, s, 'utf8');
console.log('剩余 questAsk(gid)：', (s.match(/this\.questAsk\(gid\)/g) || []).length);
console.log('剩余 questAsk()：', (s.match(/this\.questAsk\(\)/g) || []).length);
const b = fs.readFileSync(p);
console.log('BOM?', b[0] === 0xef, '| 字节', b.length);
