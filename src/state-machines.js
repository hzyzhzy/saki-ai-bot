/**
 * 「状态机」快照 —— 把散在 `state/*.json` 里的各种**有阶段 / 有队列 / 有计时**的东西
 * 汇总成一张能看懂的图，给 WebUI 的「状态机」页用。
 *
 * ⚠️ 这里**只读**，一个字节都不写（可以随便刷新）。
 * ⚠️ 读的是**当前账号**的 state 目录（`state/` 或 `state/accounts/<QQ>/`），
 *    由调用方传进来 —— 多号各自一份状态，不能混着看。
 *
 * 为什么要有这一页：这些东西平时只存在于代码和 json 里，
 * 出了问题（比如「她怎么不回」「这单怎么卡住了」）根本不知道该看哪儿。
 * 摆出来之后：**谁在跑、谁卡在哪一步、下一次什么时候动**，一眼能看到底。
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import * as sleepMode from './sleep.js'

const 缓存 = { at: 0, dir: '', data: null }
const 缓存有效 = 3000 // 3 秒内重复点/刷新不再重读（storyline/agent-tasks 都是 100KB+）

const 读 = (dir, name) => {
  const p = join(dir, name);
  try {
    if (!existsSync(p)) return null
    const st = statSync(p);
    return { json: JSON.parse(readFileSync(p, 'utf8')), mtime: st.mtimeMs, size: st.size }
  } catch {
    return null;
  }
}

/** 相对时间：3 分钟前 / 2 小时前 / 3 天前 */
function 多久(ms) {
  if (!ms || !Number.isFinite(Number(ms))) return '—'
  const d = Date.now() - Number(ms);
  if (d < 0) {
    const a = -d;
    if (a < 60e3) return `${Math.round(a / 1000)} 秒后`
    if (a < 3600e3) return `${Math.round(a / 60e3)} 分钟后`
    if (a < 86400e3) return `${(a / 3600e3).toFixed(1)} 小时后`
    return `${(a / 86400e3).toFixed(1)} 天后`;
  }
  if (d < 60e3) return `${Math.max(1, Math.round(d / 1000))} 秒前`
  if (d < 3600e3) return `${Math.round(d / 60e3)} 分钟前`
  if (d < 86400e3) return `${(d / 3600e3).toFixed(1)} 小时前`
  return `${(d / 86400e3).toFixed(1)} 天前`;
}

/** 时刻：MM-DD HH:mm（本地） */
function 时刻(ms) {
  const n = Number(ms);
  if (!n || !Number.isFinite(n)) return '—'
  const d = new Date(n)
  const p = (x) => String(x).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const 截 = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

/**
 * 一张卡：`{ label, tone, badge, rows, note }`
 *   tone: ok（绿，正常在跑）/ live（蓝，进行中）/ warn（黄，要留意）/ idle（灰，没在跑）/ err（红）
 *   rows: [[键, 值, 可选的强调色]] —— 前端按顺序铺
 */
const 卡 = (label, tone, badge, rows, note, wide) => ({
  label,
  tone: tone || 'idle',
  badge: badge || '',
  rows: (rows || []).filter((r) => r && r[1] !== undefined && r[1] !== null && r[1] !== ''),
  note: note || '',
  // ⚠️ w=2 = 跨两列（「此刻」「今天说过的日常」那种一行放不下的）
  w: wide || 1,
});

/** 群号 → 群名（从 `group-names.json` 之类拿，拿不到就显示群号） */
function 群名表(dir) {
  const t = {}
  /* ⚠️ 两种结构都要吃：
   *   `group-names.json` → `{ groups: { "200000009": { name, count, seenAt } } }`（**多一层 groups**）
   *   `names.json`       → `{ "200000009": "群名" }` 或 `{ "200000009": { name } }`
   *   （漏掉 `groups` 那层时，页面上所有群都显示成「群1234567」—— 真踩过 ✗） */
  const 吃 = (obj) => {
    if (!obj || typeof obj !== 'object') return
    for (const [k, v] of Object.entries(obj)) {
      if (!/^\d{6,}$/.test(k)) continue
      if (typeof v === 'string') t[k] = t[k] || v
      else if (v && typeof v === 'object' && typeof v.name === 'string' && v.name) t[k] = t[k] || v.name
    }
  }
  for (const f of ['group-names.json', 'names.json']) {
    const r = 读(dir, f);
    const j = r?.json;
    if (!j || typeof j !== 'object') continue
    吃(j);
    if (j.groups && typeof j.groups === 'object') 吃(j.groups)
  }
  return t;
}

export function snapshot(dir) {
  const now = Date.now();
  if (缓存.data && 缓存.dir === dir && now - 缓存.at < 缓存有效) return 缓存.data

  const names = 群名表(dir);
  /* ⚠️ 群名可能是 `-`（真名就是一个横杠）或者空 ⇒ 那种一律退回「群号码」更清楚（截图里那个 `-` 就是这么来的） */
  const 群 = (gid) => {
    const n = names[gid];
    const t2 = n == null ? '' : String(n).trim();
    return t2 && t2 !== '-' ? t2 : `群${gid}`;
  }
  /** `群200000009` 这种 source → 群名；不是群号就原样返回 */
  const 源群 = (s) => {
    const m2 = String(s || '').match(/(\d{6,})/);
    return m2 ? 群(m2[1]) : s || '—';
  }
  const groups = [];

  /* ── 🌱 她此刻 / 生活（**放最前面**：这一页主要是看她"在过日子"）──────
   *   ⚠️ 这些不是"任务"，是**她这个人的状态**：在哪、在干什么、吃没吃、
   *      今天说过哪些日常、摸过谁的头、对谁好感多少、他今天几点还醒着…
   *   ⚠️ 全部只读；数据源都是 state/*.json（见每张卡后面的文件名） */
  {
    const cards = [];
    const w = 读(dir, 'where.json')?.json ?? {}
    const m = 读(dir, 'meal.json')?.json ?? {}
    const d = 读(dir, 'diary.json')?.json ?? {}
    const bt = 读(dir, 'battery-life.json')?.json ?? {}
    const lsent = 读(dir, 'life-sent.json');
    const lfGroup = 读(dir, 'life.json')?.json?.byGroup ?? {}
    const ticG = 读(dir, 'tic.json')?.json?.groups ?? {}
    const afGroup = 读(dir, 'affinity.json')?.json?.byGroup ?? {}
    const rhythm = 读(dir, 'owner-rhythm.json')?.json?.days ?? {}
    const bday = 读(dir, 'birthday-life.json')?.json ?? {}
    const smem = 读(dir, 'short-memory.json')?.json?.items ?? [];

    /* ① 此刻（她在哪、在干什么）—— 这一页的主角
     *   ⚠️ 这**不是实时定位**：`where.js` 只在这句话被判定"说了位置"时才更新，
     *      她没提就停在上一次。`until` 过了 = 该结束了但她还没说新的，必须如实标出来。 */
    {
      const 过期 = !!(w.until && w.until < Date.now());
      cards.push(
        卡(
          '此刻的她',
          !w.where ? 'idle' : 过期 ? 'warn' : 'live',
          !w.where ? '不知道在哪' : 过期 ? `${w.where} · 状态已过期` : `${w.where} · ${w.doing || '闲着'}`,
          [
            ['在哪', w.where || '—'],
            ['在干什么', w.doing || '—'],
            ['这个状态从', w.since ? 多久(w.since) : '—'],
            ['当时说到', w.until ? 时刻(w.until) + (过期 ? '（已经过了，她还没说新的）' : '') : '—'],
            ['在哪说的', w.source ? 源群(w.source) : '—'],
            ['说明', '这是她自己说过的位置，不是实时定位'],
          ],
          '',
          2,
        ),
      );
    }

    /* ② 睡眠 / 精神（作息状态机；作息是**模型每天定的**，不是写死的） */
    {
      const s = sleepMode.snapshot();
      const tone = s.kind === 'awake' ? 'ok' : s.kind === 'sleepy' ? 'warn' : s.kind === 'tired' ? 'warn' : s.kind === 'just-woke' ? 'live' : 'err';
      const 赖床 = s.realWake && s.realWake !== s.wakeAt ? `（疲劳高，赖到 ${s.realWake}）` : '';
      cards.push(
        卡(
          '睡眠 / 精神',
          tone,
          `${s.label} · ${s.hhmm}`,
          [
            ['现在', s.hhmm],
            ['状态', s.label],
            ['困意 / 醒', `${s.bedtime} 开始犯困 · 大概 ${s.wakeAt} 醒${赖床}`],
            ['原因', s.planned && s.reason ? s.reason : '还没估（用默认值）'],
            ['今晚被吵醒', `${s.wokeCount} 次（发消息就会吵醒她）`],
            ['疲劳', `${s.fatigue}/100${s.fatigue >= 50 ? '（第二天会赖床/没精神）' : ''}`],
          ],
        ),
      );
    }

    /* ② 吃饭
     *   ⚠️ `what` 字段存的是**她那句话的原文**（`meal.js` 的 note() 里 `what = t.slice(0,60)`），
     *      设计上就是"吃了什么"—— 因为食物名是开放的（牛肉面 / 楼下那家 / 关东煮），
     *      关键词抠不全，存原话最保险。所以这里**显示原话**，但要说清"这是她的原话"；
     *      原话里压根没提吃的 ⇒ 直接标出来，别让人以为页面漏了。 */
    {
      const st = String(m.status || 'none');
      const 饭中文 = { done: '吃过了', eating: '正在吃', skipped: '没吃上', none: '还没吃' }
      const 原话 = 截(m.what, 60);
      const 原因 = 截(m.reason, 80);
      /* ⚠️ 2026-12-03：「没吃上」要**一眼看出严重程度** ——
       *    黄 = 这一顿空了（有事没吃成，正常）；
       *    红 = 空得久（≥ 4 小时，人已经真的难受了）。
       *    `none` 只有**今天**记过"没吃"才黄 —— 两天前的陈状态不该把整页染黄 ✓ */
      const 饿毫秒 = m.at ? Math.max(0, Date.now() - m.at) : 0;
      const 同一天 = m.at ? new Date(m.at).toDateString() === new Date().toDateString() : false;
      const 饿狠了 = st === 'skipped' && 饿毫秒 >= 4 * 3600 * 1000;
      const tone =
        st === 'done'
          ? 'ok'
          : st === 'eating'
            ? 'live'
            : st === 'skipped'
              ? 饿狠了
                ? 'err'
                : 'warn'
              : st === 'none' && 同一天
                ? 'warn'
                : 'idle';
      const badge =
        st === 'skipped'
          ? `${饿狠了 ? `没吃上 · 空了 ${Math.round(饿毫秒 / 3600000)} 小时` : '没吃上'}${m.at ? ' · ' + 时刻(m.at) : ''}`
          : `${饭中文[st] || st}${m.at ? ' · ' + 时刻(m.at) : ''}`;
      // 食物词表：只用来判断"这句话里到底有没有提吃的"，不要求覆盖全
      const 食物 = /(面|饭|粉|粥|包|饺|饼|菜|肉|汤|锅|蛋|鱼|鸡|牛|羊|虾|蟹|果|瓜|奶|茶|咖啡|薯|堡|沙|寿司|烧烤|火锅|外卖|食堂|零食|泡面|米线|馄饨|馒头|面包|蛋糕|巧克力|可乐|雪碧|奶茶|关东煮|便利店)/
      const 提了 = 食物.test(原话);
      cards.push(
        卡(
          '吃饭',
          tone,
          badge,
          [
            ['状态', 饭中文[st] || st],
            ['什么时候', m.at ? `${时刻(m.at)}（${多久(m.at)}）` : '—'],
            ['吃的什么', st === 'skipped' ? '—（这一顿没吃上）' : 原话 || '—'],
            ...(st === 'skipped' ? [['为什么没吃上', 原因 || '（没记原因）']] : []),
            ...(饿狠了
              ? [['注意', `已经空了约 ${Math.round(饿毫秒 / 3600000)} 小时 —— 提示词里会让她承认饿、别装吃过`]]
              : []),
            ...(st !== 'skipped' && 原话 && !提了
              ? [['注意', '这句里她没说吃了啥（`meal.json` 只存原话，抠不出来）']]
              : []),
            ['在哪说的', m.source ? 源群(m.source) : '—'],
          ],
        ),
      );
    }

    /* ③ 日记 */
    {
      const 今天 = new Date().toISOString().slice(0, 10);
      const 写了 = d.lastDate === 今天 && d.wrote;
      cards.push(
        卡('日记', 写了 ? 'ok' : 'idle', 写了 ? `今天写了 ${d.chars || 0} 字` : '今天还没写', [
          ['最后一天', d.lastDate || '—'],
          ['写了没', d.wrote ? '写了' : '没写'],
          ['字数', d.chars ? `${d.chars} 字` : '—'],
          ['时间', d.at ? 多久(Date.parse(d.at)) : '—'],
        ]),
      );
    }

    /* ④ 「身体」电量
     *   ⚠️⚠️ 2026-11-30 查清了：**这个功能根本没数据** —— `state/battery-shared.json` 里
     *      所有号的 `percent` 全是 `null`、`level` 全是 `unknown`（采集在跑、`at` 是新的，
     *      但 SnowLuma 的 OneBot `get_status` 不返回电量）⇒ 页面永远是"读不到"。
     *      ⇒ 这张卡留着，但把原因写在卡里，别再让人以为是她没电了。 */
    {
      const 电中文 = { charging: '在充电', low: '电量低', ok: '正常', unknown: '协议端不给' }
      const 陈旧 = !!(bt.at && Date.now() - bt.at > 86400e3);
      /* ⚠️ 陈旧就别再显示"在充电"了 —— 那是 24 天前的旧值，看着像她此刻在充电，纯误导 */
      const 显示 = 陈旧 ? '读不到（旧数据）' : 电中文[bt.level] || bt.level || '—';
      cards.push(
        卡(
          '电量',
          bt.level === 'ok' ? 'ok' : bt.level === 'charging' && !陈旧 ? 'live' : bt.level === 'low' && !陈旧 ? 'warn' : 'idle',
          显示,
          [
            ['状态', 显示],
            ['上次恢复', bt.recoveredAt ? 多久(bt.recoveredAt) : '—'],
            ['更新', (bt.at ? 多久(bt.at) : '—') + (陈旧 ? '（旧值，别再当真的看）' : '')],
            ['为什么一直读不到', 'SnowLuma 的 get_status 不返回电量，采集在跑但拿不到值'],
          ],
        ),
      );
    }

    /* ⑤ 今天说过的日常（原文，最有生活感的一张） */
    {
      const sent = lsent?.json && typeof lsent.json === 'object' ? lsent.json : {}
      const 日期 = Object.keys(sent).sort();
      const 最新 = 日期[日期.length - 1];
      const 列表 = (最新 && Array.isArray(sent[最新]) ? sent[最新] : []).slice(-9).reverse()
      const rows = 列表.map((x) => ['·', 截(x, 58)]);
      cards.push(
        卡(
          `今天说过的日常（${最新 || '—'}）`,
          列表.length ? 'ok' : 'idle',
          `${列表.length} 条`,
          rows.length ? rows : [['状态', '今天还没发过日常']],
          '',
          2,
        ),
      );
    }

    /* ⑥ 日常事件排期（每群今天发了几条 / 下次什么时候） */
    {
      const rows = [];
      for (const [gid, v] of Object.entries(lfGroup)) {
        if (!v) continue
        rows.push([群(gid), `今天 ${v.fired ?? 0}/${v.target ?? 0} 条 · 下次 ${v.nextAt ? 时刻(v.nextAt) : '—'}`]);
      }
      cards.push(卡('日常事件排期', rows.length ? 'ok' : 'idle', `${rows.length} 个群`, rows.slice(0, 8), rows.length > 8 ? `还有 ${rows.length - 8} 个群` : ''));
    }

    /* ⑦ 小动作（她习惯性的身体动作，比如摸头） */
    {
      const rows = Object.entries(ticG)
        .map(([gid, arr]) => [群(gid), `${(arr || []).length} 次`])
        .sort((a, b) => parseInt(b[1]) - parseInt(a[1]));
      cards.push(卡('小动作', rows.length ? 'ok' : 'idle', `${rows.length} 个群`, rows.slice(0, 6)));
    }

    /* ⑧ 好感度（每群最亲近的几个人）
     *   ⚠️ 原来直接显示 QQ 号（`10000013=218`），看不出是谁 ⇒ 现在换成人名：
     *      `people.json.byUid[uid]` 里是 nick + 按群的群名片，`names.json.nick` 兜底。 */
    {
      const 人表 = (() => {
        const m = {}
        const pp = 读(dir, 'people.json')?.json?.byUid ?? {}
        for (const [uid, v] of Object.entries(pp)) {
          if (v && (v.nick || (v.cards && Object.keys(v.cards).length))) m[uid] = v
        }
        const nn = 读(dir, 'names.json')?.json?.nick ?? {}
        for (const [uid, v] of Object.entries(nn)) {
          if (typeof v === 'string' && v.trim()) m[uid] = m[uid] || { nick: v.trim() }
        }
        return m;
      })()
      const 人名 = (uid, gid) => {
        const p = 人表[String(uid)];
        if (p) {
          const card = p.cards?.[String(gid)];
          if (card) return card
          if (p.nick) return p.nick
        }
        return `QQ${uid}`;
      }
      const 结局 = (e) => (e === 'good' ? '💗' : e === 'bad' ? '💔' : '');
      const rows = [];
      for (const [gid, v] of Object.entries(afGroup)) {
        const users = (v && v.users) || {}
        const top = Object.entries(users)
          .sort((a, b) => (b[1]?.v ?? 0) - (a[1]?.v ?? 0))
          .slice(0, 3);
        if (!top.length) continue
        rows.push([
          群(gid),
          top.map(([uid, x]) => `${人名(uid, gid)} ${x?.v ?? 0}${结局(x?.ending)}`).join('　'),
        ]);
      }
      cards.push(
        卡(
          '好感度（每群前 3）',
          rows.length ? 'ok' : 'idle',
          `${rows.length} 个群`,
          rows.slice(0, 8),
          (rows.length > 8 ? `还有 ${rows.length - 8} 个群　` : '') + '💗 = 好结局　💔 = 坏结局　数字是累计好感分',
          2,
        ),
      );
    }

    /* ⑨ 他的作息（今天几点还醒着、说了多少句） */
    {
      const days = Object.keys(rhythm).sort();
      const 今天 = days[days.length - 1];
      const cur = 今天 ? rhythm[今天] : null;
      cards.push(
        卡(
          '他今天的作息',
          cur ? 'ok' : 'idle',
          cur ? `${cur.n ?? 0} 句` : '今天还没有',
          cur
            ? [
                ['日期', 今天],
                ['活跃时段', (cur.hours || []).map((h) => `${h}点`).join(' ') || '—'],
                ['第一句 / 最后一句', `${cur.first || '—'} / ${cur.last || '—'}`],
              ]
            : [['状态', '今天还没说过话']],
        ),
      );
    }

    /* ⑩ 生日 / 48h 新鲜事 */
    {
      const n = Object.keys(bday).length
      if (n) cards.push(卡('生日', 'ok', `${n} 次`, Object.entries(bday).map(([k, v]) => [k.replace('|', ' · '), `${v} 次`])))
    }
    if (smem.length) {
      const rows = smem.slice(-3).reverse().map((x) => [`${x.kind === 'qq' ? '💬' : '📌'} ${多久(Date.parse(x.at))}`, 截(x.text, 52)]);
      cards.push(卡('48 小时内的新鲜事', 'ok', `${smem.length} 条`, rows, '', 2));
    }

    groups.push({ id: 'life', title: '🌱 她此刻 / 生活', hint: '在哪 · 在干什么 · 吃没吃 · 今天说过哪些日常 · 对谁好感', cards });
  }

  /* ── 🎭 剧情 ───────────────────────────────────────── */
  {
    const q = 读(dir, 'quest.json');
    const sh = 读(dir, 'quest-shared.json');
    const cards = [];
    const byGroup = q?.json?.byGroup ?? {}
    const shared = sh?.json?.byGroup ?? {}
    for (const [gid, g] of Object.entries(byGroup)) {
      if (!g || (!g.current && !(g.recent || []).length)) continue
      const cur = g.current;
      if (cur) {
        const done = (cur.stages || []).length;
        const plan = cur.plannedStages || done || 0;
        cards.push(
          卡(
            群(gid),
            'live',
            `进行中 ${cur.stageIndex ?? done}/${plan}`,
            [
              ['话题', cur.topicLabel || cur.topic || '—'],
              ['开场', 截(cur.premise, 60)],
              ['开局', 时刻(cur.startedAt)],
              ['已写', `${done} 段`],
              ['谁推进', shared[gid]?.by ? `${shared[gid].by}（${多久(shared[gid].at)}）` : '—'],
            ],
            '',
          ),
        );
      } else {
        const last = (g.recent || [])[0];
        cards.push(
          卡(群(gid), 'idle', '无进行中', [
            ['上一场', `${last?.topicLabel || last?.topic || '—'}（${last?.stages?.length ?? 0} 段）`],
            ['结束于', 时刻(last?.stages?.length ? last.stages[last.stages.length - 1].at : last?.startedAt)],
          ]),
        );
      }
    }
    const y = 读(dir, 'quest-yield.json');
    const yRows = [];
    for (const [gid, v] of Object.entries(y?.json ?? {})) {
      if (v && typeof v === 'object' && v.until) yRows.push([群(gid), `让位到 ${时刻(v.until)}`])
    }
    if (yRows.length) cards.push(卡('剧情让位', 'warn', `${yRows.length} 个群`, yRows))
    if (!cards.length) cards.push(卡('剧情', 'idle', '没有正在进行的戏', [['状态', '全部空闲']]))
    groups.push({ id: 'quest', title: '🎭 剧情', hint: '每群一场，谁在推进、写到第几段', cards });
  }

  /* ── 💼 工作模式（对外接单）───────────────────────── */
  {
    const pw = 读(dir, 'private-work.json');
    const j = pw?.json ?? {}
    const cards = [];
    const friends = j.friends && typeof j.friends === 'object' ? Object.keys(j.friends).length : 0;
    cards.push(
      卡(
        j.running ? 卡名(j.running) : '私聊接单',
        j.running ? 'live' : 'idle',
        j.running ? '进行中' : '空闲',
        [
          ['今天', `${j.day || '—'} · ${j.count ?? 0} 单`],
          ['好友', `${friends} 个`],
          ['当前阶段', j.running ? String(j.running.stage || j.running.status || '进行中') : '—'],
          ['在等他说', j.ownerAsk?.uid ? 截(j.ownerAsk.uid, 40) : '—'],
          ['状态文件', pw ? `${多久(pw.mtime)}更新` : '没有'],
        ],
      ),
    );
    groups.push({ id: 'work', title: '💼 工作模式', hint: '对外接单那条线（客户 / 阶段 / 交付）', cards });
  }

  /* ── 🤖 派活（DSH）────────────────────────────────── */
  {
    const a = 读(dir, 'agent.json');
    const t = 读(dir, 'agent-tasks.json');
    const j = a?.json ?? {}
    const tasks = t?.json?.tasks ?? [];
    /* ⚠️ 真实状态只有三种：done / asking（等回话）/ failed —— 没有 running */
    const stat = { asking: 0, done: 0, failed: 0, other: 0 }
    for (const x of tasks) {
      const s = String(x?.status ?? '');
      if (s === 'asking') stat.asking += 1
      else if (s === 'done') stat.done += 1
      else if (s === 'failed' || s === 'error') stat.failed += 1
      else stat.other += 1
    }
    const cards = [
      卡(
        '派活总控',
        j.running ? 'live' : 'idle',
        j.running ? '有活在跑' : '空闲',
        [
          ['今天', `${j.day || '—'} · ${j.count ?? 0} 次`],
          ['当前任务', j.running ? 截(j.running.task || j.running.id || '（进行中）', 40) : '—'],
          ['排队', `${(j.pending || []).length} 条`],
          ['等回话', j.clarify ? 截(j.clarify.q || j.clarify.text || '（在等他答）', 40) : '—'],
          ['任务总数', `${tasks.length}（等回话 ${stat.asking} / 成 ${stat.done} / 败 ${stat.failed}）`],
        ],
      ),
    ];
    const recent = tasks
      .slice(-5)
      .reverse()
      .map((x) => [
        `${x?.status === 'done' ? '✅' : x?.status === 'failed' ? '❌' : '⏳'} ${群(x?.gid)}`,
        截(x?.task, 34),
        x?.endedAt || x?.startedAt ? 多久(x?.endedAt || x?.startedAt) : '',
      ]);
    if (recent.length) cards.push(卡('最近 5 单', 'ok', '', recent))
    groups.push({ id: 'agent', title: '🤖 派活', hint: '交给我那边电脑干的活（排队 / 在跑 / 结果）', cards });
  }

  /* ── ⏰ 提醒 + 定时任务 ───────────────────────────── */
  {
    const r = 读(dir, 'remind.json');
    const items = r?.json?.items ?? [];
    /* ⚠️ 判据：已发过的有 `sentAt` ⇒ 不算待发；watch 类看 `until`（过了就作废） */
    const nowMs = Date.now();
    const 待发 = items
      .filter((x) => x && !x.sentAt && !(x.until && x.until < nowMs))
      .sort((a, b) => (a.at || 0) - (b.at || 0))
    const rows = 待发.slice(0, 6).map((x) => [
      `${x.kind === 'watch' ? '👀' : x.at > Date.now() ? '⏰' : '❗'} ${多久(x.at)}`,
      截(x.what, 30),
      x.mention ? '@他' : '',
    ]);
    groups.push({
      id: 'remind',
      title: '⏰ 提醒 / 定时',
      hint: '她答应过要提的事（按时间排）',
      cards: [
        卡('待触发', 待发.length ? (待发.some((x) => x.at < Date.now()) ? 'warn' : 'ok') : 'idle', `${待发.length} 条`, rows),
      ],
    });
  }

  /* ── 📮 交付（产物）──────────────────────────────── */
  {
    const s = 读(dir, 'sent-arts.json');
    const p = 读(dir, 'pending-arts.json');
    const sn = (s?.json?.items ?? []).length;
    const pn = (p?.json?.items ?? []).length;
    groups.push({
      id: 'arts',
      title: '📮 交付',
      hint: '做出来的东西发没发出去',
      cards: [
        卡('产物', pn ? 'warn' : 'ok', pn ? `${pn} 个还欠着` : '没有欠的', [
          ['已发出', `${sn} 个`],
          ['待发', `${pn} 个`],
          ['最近一次发送', s ? 多久(s.mtime) : '—'],
        ]),
      ],
    });
  }

  /* ── 📺 B 站 ──────────────────────────────────────── */
  {
    const pr = 读(dir, 'bili-proactive.json');
    const pb = 读(dir, 'bili-publish.json');
    const sh = 读(dir, 'bili-share.json');
    const cards = [];
    {
      const j = pr?.json ?? {}
      const blocked = j.blockedUntil && j.blockedUntil > Date.now();
      cards.push(
        卡(
          '主动评论',
          blocked ? 'warn' : j.day === new Date().toISOString().slice(0, 10) ? 'ok' : 'idle',
          blocked ? `停到 ${时刻(j.blockedUntil)}` : `${j.count ?? 0} 条`,
          [
            ['今天', `${j.day || '—'} · ${j.count ?? 0} 条`],
            ['目标', j.target ? 截(j.target, 34) : '—'],
            ['最近一条', (j.sent || []).length ? 多久(j.sent[j.sent.length - 1]?.at) : '—'],
            ['原因', blocked ? 截(j.blockedReason, 40) : '—'],
          ],
        ),
      );
    }
    {
      const j = pb?.json ?? {}
      const doneDays = j.done && typeof j.done === 'object' ? Object.keys(j.done).length : 0;
      cards.push(
        卡(
          '自动投稿',
          j.publishedAt ? 'ok' : 'idle',
          j.lastDay ? `上次 ${j.lastDay}` : '还没投过',
          [
            ['连续', `${j.streakGroup ?? 0} 天`],
            ['发过', `${doneDays} 天`],
            ['上次发布', j.publishedAt ? 多久(j.publishedAt) : '—'],
            ['下次计划', j.publishAt ? 时刻(j.publishAt) : '—'],
          ],
        ),
      );
    }
    if (sh) {
      const j = sh.json ?? {}
      cards.push(
        卡('分享视频', 'idle', `${j.count ?? 0} 条`, [
          ['今天', `${j.day || '—'} · ${j.count ?? 0} 条`],
          ['最近', (j.recent || []).length ? 多久(j.recent[j.recent.length - 1]?.at) : '—'],
        ]),
      );
    }
    groups.push({ id: 'bili', title: '📺 B 站', hint: '主动评论 / 自动投稿 / 分享', cards });
  }

  /* ── 🌐 QQ 空间 ───────────────────────────────────── */
  {
    const c = 读(dir, 'qzone-count.json');
    const p = 读(dir, 'qzone-posts.json');
    const posts = p?.json?.posts ?? [];
    const j = c?.json ?? {}
    groups.push({
      id: 'qzone',
      title: '🌐 QQ 空间',
      hint: '发没发、发了什么',
      cards: [
        卡('空间', j.count ? 'ok' : 'idle', `今天 ${j.count ?? 0} 条`, [
          ['日期', j.date || '—'],
          ['上次发', j.lastPostAt ? 多久(j.lastPostAt) : '—'],
          ['存着', `${posts.length} 条`],
          ['最新一条', posts.length ? 截(posts[0]?.content, 46) : '—'],
        ]),
      ],
    });
  }

  /* ── 🧠 记忆 / 观察 ───────────────────────────────── */
  {
    const cards = [];
    {
      const s = 读(dir, 'storyline.json');
      const gs = s?.json?.groups ?? {}
      const rows = [];
      for (const [gid, v] of Object.entries(gs)) {
        const es = v?.entries ?? [];
        if (!es.length) continue
        const last = es[es.length - 1];
        rows.push([群(gid), `${es.length} 条 · 最新 ${多久(last?.at)}`]);
      }
      cards.push(卡('故事线', rows.length ? 'ok' : 'idle', `${rows.length} 个群`, rows.slice(0, 8), rows.length > 8 ? `还有 ${rows.length - 8} 个群` : ''));
    }
    {
      const o = 读(dir, 'observe.json');
      const op = 读(dir, 'observe-pending.json');
      const j = o?.json ?? {}
      const pend = op?.json && typeof op.json === 'object' ? Object.keys(op.json).length : 0;
      cards.push(
        卡('群观察', 'idle', pend ? `${pend} 个群待总结` : '没有待办', [
          ['上次分群总结', j.lastGroupAt ? 多久(j.lastGroupAt) : '—'],
          ['上次压缩', j.lastCompressAt ? 多久(j.lastCompressAt) : '—'],
          ['待总结', `${pend}`],
        ]),
      );
    }
    groups.push({ id: 'memory', title: '🧠 记忆 / 观察', hint: '日常事件 / 故事线 / 新鲜事 / 群观察', cards });
  }

  /* ── 🏃 运行态 ───────────────────────────────────── */
  {
    const lock = 读(dir, 'bot.lock');
    const h = 读(dir, 'handled.json');
    const mem = 读(dir, 'meme-sync.json');
    const s = 读(dir, 'spend.json');
    const b = 读(dir, 'balance.json');
    const j = lock?.json ?? {}
    const 活着 = j.pid ? (() => {
      try {
        process.kill(Number(j.pid), 0);
        return true;
      } catch {
        return false;
      }
    })() : false;
    const cards = [
      卡(
        '机器人进程',
        活着 ? 'ok' : 'err',
        活着 ? `pid ${j.pid}` : '没在跑',
        [
          ['启动', j.startedAt || '—'],
          ['已跑', j.startedAtMs ? 多久(j.startedAtMs).replace('前', '') : '—'],
          ['入口', 截(j.argv, 46)],
        ],
      ),
      卡('已处理消息', 'idle', `${Array.isArray(h?.json?.ids) ? h.json.ids.length : Object.keys(h?.json?.ids ?? {}).length} 条`, [
        ['更新于', h ? 多久(h.mtime) : '—'],
      ]),
      卡('梗库同步', mem?.json?.lastAt ? 'ok' : 'idle', mem?.json?.lastAt ? 多久(mem.json.lastAt) : '从没同步', [
        ['上次', mem?.json?.lastAt || '—'],
        ['进程', mem?.json?.pid ?? '—'],
      ]),
    ];
    groups.push({ id: 'runtime', title: '🏃 运行态', hint: '进程 / 已处理 / 后台任务', cards });

    /* ── 💰 账 ── */
    const days = s?.json?.days ?? {}
    const keys = Object.keys(days).sort().slice(-3).reverse()
    const rows = keys.map((d) => {
      const v = days[d] || {}
      const cost = Number(v.cost ?? v.spend ?? 0);
      return [d, `¥${cost.toFixed(3)}`];
    });
    groups.push({
      id: 'money',
      title: '💰 账',
      hint: '近三天花费 / 余额',
      cards: [
        卡('最近花费', 'idle', rows.length ? rows[0][1] : '—', rows),
        卡(
          '余额',
          b?.json?.last?.balance != null ? (Number(b.json.last.balance) < 5 ? 'warn' : 'ok') : 'idle',
          b?.json?.last?.balance != null ? `¥${Number(b.json.last.balance).toFixed(2)}` : '—',
          [
            ['渠道', b?.json?.last?.via || '—'],
            ['更新', b?.json?.last?.at ? 多久(b.json.last.at) : b ? 多久(b.mtime) : '—'],
          ],
        ),
      ],
    });
  }

  const data = { at: now, dir, groups: groups.filter((g) => (g.cards || []).length) }
  缓存.at = now;
  缓存.dir = dir;
  缓存.data = data;
  return data;
}

/** 私聊接单进程里 `running` 可能是对象，取一个可读的名字 */
function 卡名(x) {
  if (typeof x === 'string') return x.slice(0, 20)
  if (x && typeof x === 'object') return String(x.stage || x.name || '进行中').slice(0, 20)
  return '私聊接单';
}
