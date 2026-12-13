/* 一次性验证：**没吃上**（skipped）这条路 —— 提示词 + brief + 状态机卡的颜色。
 * 跑法：node test/__meal-skip.mjs
 * ⚠️ 全程离线：skipChance=1 时 planMeal 在掷骰那步就返回，不会调模型 ✓
 */
import fs from 'node:fs';
import { join } from 'node:path';

const F = 'state/__test-meal-skip.json';
const D = 'state/__test-sm';
const 今天 = (() => {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
})();
const 空 = { date: 今天, breakfast: null, lunch: null, dinner: null, status: 'none', at: 0, until: 0, what: '', source: '' };
fs.writeFileSync(F, JSON.stringify(空, null, 2), 'utf8');
process.env.QQBOT_MEAL_FILE = F;
process.env.QQBOT_MEAL_SKIP_REASON = '点的外卖放门口，出去时已经被人拿走了';

const meal = await import('../src/meal.js');
const { config } = await import('../src/config.js');
const sm = await import('../src/state-machines.js');

const 线 = (t) => console.log('\n' + '─'.repeat(66) + '\n' + t + '\n' + '─'.repeat(66));
let 失败 = 0;
const 判 = (名, 条件) => {
  console.log(`${条件 ? '✅' : '❌'} ${名}`);
  if (!条件) 失败++;
};

/* ① 刚跳过（40 分钟前）—— 应该是"黄"档，提示词说清原因 + 饿 */
线('① setMeal({skipped}) → hint / brief');
meal.setMeal({ skipped: true, reason: '食堂队排到拐弯，看了眼时间就没等', source: '测试' });
const h1 = meal.hint();
console.log(h1);
console.log('\n--- brief():', meal.brief());
判('hint 含「没吃成」', h1.includes('没吃成'));
判('hint 带出了原因', h1.includes('食堂队排到拐弯'));
判('hint 要求承认饿', h1.includes('饿是真的'));
判('brief 写进没吃上', meal.brief().includes('没吃上'));

/* ② 跳过 5 小时 —— 应该是"红"档 */
线('② 5 小时前跳过 → hint / status 分量');
const 五小时前 = Date.now() - 5 * 3600 * 1000;
meal.setMeal({ skipped: true, at: 五小时前, reason: '这个月想省一点，本来说忍一顿，结果真就饿着了', source: '测试' });
const h2 = meal.hint();
console.log(h2);
判('5 小时 → 说「饿到发慌」级别', h2.includes('发慌'));
判('status 是 skipped', meal.status().status === 'skipped');

/* ③ planMeal 掷骰（skipChance=1 必跳过，不调模型） */
线('③ planMeal 掷骰：skipChance=1 应该不调模型就记成 skipped');
fs.writeFileSync(F, JSON.stringify(空, null, 2), 'utf8');
console.log('（模块内存里的 state 已不是同一份，直接看 planMeal 的返回）');
config.meal = config.meal || {};
config.meal.skipChance = 1;
const t0 = Date.now();
/* ⚠️ 用 `dinner` 这个 slot：内存里的 `meals.lunch` 已经被 ② 的 setMeal 占掉了，
 *    再拿 lunch 会被 `if (meals[slot]) return false` 直接挡掉（那是设计如此，不是 bug） */
const ok = await meal.planMeal({ force: true, slot: 'dinner' });
const 耗时 = Date.now() - t0;
const 盘 = JSON.parse(fs.readFileSync(F, 'utf8'));
config.meal.skipChance = 0.16;
/* ⚠️ 盘上是 `{ ...state, meals }` **嵌套**结构（`save()` 这么写的），不是平铺 */
const 晚饭 = 盘?.meals?.dinner;
console.log(`planMeal 返回 ${ok}，耗时 ${耗时}ms，盘上 meals.dinner =`, JSON.stringify(晚饭), '| state =', 盘.status);
判('返回 true（这一顿处理完了）', ok === true);
判('没调模型（< 500ms）', 耗时 < 500);
判('盘上 meals.dinner.skipped = true', 晚饭?.skipped === true);
判('盘上带 reason', !!晚饭?.reason);
判('顶层 state = skipped', 盘.status === 'skipped');
判('再调一次不会重复生成', (await meal.planMeal({ force: true, slot: 'dinner' })) === false);

/* ⑤ 重启一次也别把 skipped 丢了（`reload()` 白名单 + 还原判据） */
线('⑤ reload 往返');
meal.reload();
const st5 = meal.status();
console.log('reload 后：', JSON.stringify({ status: st5.status, reason: st5.reason, dinner: meal.todayMeals()?.dinner }));
判('reload 后 status 仍是 skipped', st5.status === 'skipped');
判('reload 后 reason 还在', !!st5.reason);
判('reload 后 meals.dinner 还是没吃上', meal.todayMeals()?.dinner?.skipped === true);

/* ④ 状态机卡的颜色
 * ⚠️ `snapshot()` 有 5 秒级缓存（按 dir 命中）⇒ **每次换一个目录**，否则读到的是上一份 ✗ */
线('④ state-machines 吃饭卡 tone');
const 造 = (ms, 标签) => {
  const dir = join('state', `__test-sm-${标签}`);
  fs.mkdirSync(dir, { recursive: true });
  const at = Date.now() - ms;
  fs.writeFileSync(
    join(dir, 'meal.json'),
    JSON.stringify(
      {
        date: 今天,
        breakfast: null,
        lunch: { what: '', at, skipped: true, reason: '外卖被拿走了' },
        dinner: null,
        status: 'skipped',
        at,
        until: 0,
        what: '',
        reason: '外卖被拿走了',
        source: '测试',
      },
      null,
      2,
    ),
    'utf8',
  );
  const snap = sm.snapshot(dir);
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
  return (snap.groups ?? []).flatMap((g) => g.cards ?? []).find((c) => c.label === '吃饭');
};
const 卡40 = 造(40 * 60 * 1000, 'm40');
console.log('40 分钟前 →', JSON.stringify({ tone: 卡40?.tone, badge: 卡40?.badge }));
判('40 分钟 → warn（黄）', 卡40?.tone === 'warn');
const 卡5h = 造(5 * 3600 * 1000, 'h5');
console.log('5 小时前 →', JSON.stringify({ tone: 卡5h?.tone, badge: 卡5h?.badge }));
判('5 小时 → err（红）', 卡5h?.tone === 'err');
判('红档 badge 带"空了 N 小时"', /空了 \d+ 小时/.test(String(卡5h?.badge || '')));
console.log('详情行：', JSON.stringify(卡5h?.rows ?? []));

/* 收尾清理 */
try {
  fs.rmSync(D, { recursive: true, force: true });
  fs.rmSync(F, { force: true });
} catch {}

线(失败 === 0 ? '全部通过 ✅' : `${失败} 项失败 ❌`);
process.exit(失败 === 0 ? 0 : 1);
