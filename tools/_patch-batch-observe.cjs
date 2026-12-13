/**
 * 一次性改动：把「每群一次模型调用」改成「一批多个群一次调用」。
 *
 * 边界：`for (const [gid, list] of jobs) {` … 到那句「总结完成」后面的 `}`（含）。
 * 用**标记定位**而不是行号 —— 前面的改动（PROMPT / splitByGroup）已经让行号动过。
 */
const fs = require('node:fs');

const P = 'src/observe.js';
let src = fs.readFileSync(P, 'utf8');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
fs.copyFileSync(P, P + '.bak-合并多群总结-' + stamp);

const START = '    for (const [gid, list] of jobs) {';
const END_MARK = '总结完成：新增 ${parsed.people.length} 条群友观察';

const i = src.indexOf(START);
if (i < 0) {
  console.error('❌ 找不到循环起点');
  process.exit(1);
}
const jMark = src.indexOf(END_MARK, i);
if (jMark < 0) {
  console.error('❌ 找不到循环终点标记');
  process.exit(1);
}
// 终点 = 那句 log.info(...) 结束的 `);` 之后再一个 `    }`
const afterMark = src.indexOf('\n    }', jMark);
if (afterMark < 0) {
  console.error('❌ 找不到循环收尾的 }');
  process.exit(1);
}
const tail = afterMark + '\n    }'.length;

const NEW = `    /* ⚠️⚠️⚠️ 2026-11-30 改：**一次调用总结多个群**（原来是每个群一次）——
     *   用户：「同一个人减少重复总结次数应该能减少输出吧」——对。
     *   三个群各调一次，同一个人在三个群里各被写一遍 ⇒ 那段描述就是三份输出（按 ¥8.2/M 计费）。
     *   ⇒ 改成一批一次调用：模型一次看到全部群 ⇒ 同一个人只详细写一次；
     *     回复按 \`## 群 <群号>\` 拆回各群，**落盘还是分群**（\`knowledge/groups/<gid>.md\`）✓
     *   ⚠️ 拆不出来（模型没照格式）⇒ 那一批**退回逐群单跑**，绝不丢这批消息 ✓
     *   群数上限 \`config.observe.batchGroups\`（默认 3）—— 太多会让一次输出打满。 */
    const BATCH_GROUPS = Math.max(1, Math.min(4, Number(config.observe?.batchGroups ?? 3)));
    const jobArr = [...jobs];
    for (let gi = 0; gi < jobArr.length; gi += BATCH_GROUPS) {
      const chunk = jobArr.slice(gi, gi + BATCH_GROUPS);

      /* ① 每群先把材料准备好 */
      const preps = chunk.map(([gid, list]) => {
        const batch = list.slice(0, BATCH_MAX);
        const file = targetFileFor(gid, list.some((m) => m.fromPrivate));
        const lines = batch
          .map((m) => \`[\${stampOf(m.at)}] \${m.name}：\${m.text}\`)
          .join('\\n')
          .slice(0, 12000);
        return { gid, list, batch, file, lines, existing: currentObserved(file) };
      });

      /* ② 拼一条 user；多群时每段加 \`## 群 <gid>\` 外层（PROMPT 里要求照这个分节） */
      const multi = preps.length > 1;
      const 口癖 = (() => {
        try {
          const l = phrasesOf.listPhrases().map((x) => x.word);
          return l.length ? \`# 已有口癖（这些已经记着了，别再写）\\n\${l.slice(0, 80).join('、')}\\n\` : '';
        } catch {
          return '';
        }
      })();
      const secOf = (p) =>
        [
          multi ? \`## 群 \${p.gid || '(无群号)'}\` : '',
          p.existing
            ? \`# 已经记下的（这些人你早就认识，不是新面孔）\\n\${p.existing.slice(0, 8000)}\\n\`
            : '# 已经记下的\\n（还没有，这是第一次）\\n',
          knownFaces(p.gid, p.batch),
          siblingPeople(p.gid, p.batch),
          \`# 这批群聊记录（\${p.batch.length} 条\${p.gid ? \`，群 \${p.gid}\` : ''}）\\n\` +
            \`（每行前面的 [11月28日晚上] 是**那条消息的发送时间** —— 写「大事」时照它标时间）\\n\${p.lines}\`,
        ]
          .filter(Boolean)
          .join('\\n');
      const user = [口癖, ...preps.map(secOf)].filter(Boolean).join('\\n\\n');

      log.info(
        multi
          ? \`[观察] 一次总结 \${preps.length} 个群：\${preps.map((p) => p.gid || '(无群号)').join(' / ')}\`
          : \`[观察] 群 \${preps[0].gid || '(无群号)'} 开始总结：这批 \${preps[0].batch.length}/\${preps[0].list.length} 条\`,
      );

      /* ③ 一次调用 */
      let rawAll = '';
      try {
        const res = await collect([{ role: 'system', content: PROMPT }, { role: 'user', content: user }], {
          gid: multi ? preps.map((p) => p.gid).join(',') : preps[0].gid,
          label: '观察总结',
          msgText: multi
            ? \`一次总结 \${preps.length} 个群（\${preps.map((p) => p.gid).join(' / ')}）\`
            : \`总结这群最近 \${preps[0].batch.length} 条群聊记录\` + (preps[0].gid ? \`（群 \${preps[0].gid}）\` : ''),
          reason: '定时任务：群观察总结（攒够条数触发）',
          extraBody: 2500 * (preps.length - 1),
        });
        rawAll = String(res ?? '').trim();
      } catch (e) {
        log.warn(\`[观察] 这一批调用失败：\${e.message}\`);
        rawAll = '';
      }

      /* ④ 拆回各群；拆不出来就退回逐群单跑 */
      let raws;
      if (!multi) {
        raws = [rawAll];
      } else {
        raws = splitByGroup(rawAll, preps.map((p) => p.gid));
        if (!raws) {
          log.warn('[观察] 回复里没有「## 群 群号」标记 ⇒ **这一批退回逐群单跑**');
          raws = [];
          for (const p of preps) {
            try {
              const r = await collect(
                [{ role: 'system', content: PROMPT }, { role: 'user', content: [口癖, secOf(p)].filter(Boolean).join('\\n\\n') }],
                {
                  gid: p.gid,
                  label: '观察总结',
                  msgText: \`总结这群最近 \${p.batch.length} 条群聊记录\` + (p.gid ? \`（群 \${p.gid}）\` : ''),
                  reason: '定时任务：群观察总结（拆节失败后的单跑兜底）',
                },
              );
              raws.push(String(r ?? '').trim());
            } catch {
              raws.push('');
            }
          }
        }
      }

      /* ⑤ 每群照原来的流程落盘 */
      for (let pi = 0; pi < preps.length; pi++) {
        const { gid, batch, file, existing } = preps[pi];
        const raw = raws[pi] ?? '';
        for (const m of batch) done.add(m);
        if (!raw) {
          /* ⚠️⚠️ 2026-11-30 加**连续失败上限** —— 真事故：本地 10:01~10:12 每分钟重试一次、
           *   连烧 13 次（每次 ¥0.03），因为"没返回内容"只是 \`continue\`，下一轮窗口又从头来。
           *   ⇒ 同一个群连续失败 3 次就**跳过它**（本进程内），别再无脑重试；
           *     过一阵（重启或下一个大窗口）会自动重来 ✓ */
          const 次 = (连续失败.get(gid) ?? 0) + 1;
          连续失败.set(gid, 次);
          if (次 >= 3) {
            log.warn(
              \`[观察] 群 \${gid || '(无群号)'} 已经连续 \${次} 次「模型没返回内容」⇒ **这一轮跳过它**\` +
                \`（别再无脑重试，每分钟一次等于白烧钱）\`,
            );
          } else {
            log.info(\`[观察] 群 \${gid || '(无群号)'} 模型没返回内容（第 \${次}/3 次），这批留着下次再试\`);
          }
          for (const m of batch) done.delete(m);
          continue;
        }
        连续失败.delete(gid);

        const parsed = parseSections(raw);
        if (parsed.notes.length) harvest.push({ gid, items: parsed.notes });
        if (parsed.phrases.length) harvestPhrases.push(...parsed.phrases);
        const added = parsed.people.length + (parsed.events.length ? 1 : 0);
        if (!added) {
          log.info(\`[观察] 群 \${gid || '(无群号)'} 这次没观察到新东西\`);
          stats.runs++;
          stats.lastRunAt = Date.now();
          touchGroup(gid);
          continue;
        }

        const merged = merge(existing, parsed);
        const ok = patchFile(merged, file);
        /* ⚠️⚠️ 2026-10-05 加（用户要求：「在机器人记群里内容的时候，加一个能撤回记住的机制，
         *    只要 @机器人 然后以自然语言说出『忘记刚才那个』之类的话，就撤回记住的那条」）：
         *    **写成功之后**把"改之前是什么样"存一份快照 —— 撤回就是把它写回去。
         *    ⚠️ 必须在 \`patchFile\` **之后**（写失败就不该能撤）。 */
        if (ok) pushUndo({ file, gid, before: existing, after: merged });
        if (!ok) {
          log.warn(\`[观察] 群 \${gid || '(无群号)'} 写文件失败，这批留着下次再试\`);
          for (const m of batch) done.delete(m);
          continue;
        }
        totalAdded += added;
        stats.runs++;
        stats.added += added;
        stats.lastRunAt = Date.now();
        touchGroup(gid);
        log.info(
          \`[观察] 群 \${gid || '(无群号)'} 总结完成：新增 \${parsed.people.length} 条群友观察、\${parsed.events.length} 条大事 → \${file.replace(ROOT, '.')}\`,
        );
      }
    }`;

src = src.slice(0, i) + NEW + src.slice(tail);
fs.writeFileSync(P, src, 'utf8');
console.log('✅ 循环已替换成批量版');
console.log('   备份:', P + '.bak-合并多群总结-' + stamp);
