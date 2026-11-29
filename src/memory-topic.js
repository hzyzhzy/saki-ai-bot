/**
 * 「这个说法，指的是已有条目里的哪一条」—— 靠模型判**同义**，不靠字面。
 *
 * ## 为什么需要
 *
 * 记忆的增 / 改 / 删都按**主题名**对齐（`learned.js` 的 `## 主题`）。字面一样好办，
 * 但同一个意思换个说法就完全对不上：
 *
 * | 记的时候 | 后来又说 | 只按字面的后果 |
 * |---|---|---|
 * | `搜索·长沙天气` | `搜索·长沙的天气怎么样` | 变**两条**，标题几乎一样还占两份注入 |
 * | `提醒爱音删LTE模组` | 「LTE 那个模组的事」 | 又**新增**一条 ⇒ 同一个人两套说法，互相矛盾 |
 * | `额度问题` | 「额度」 | 同上；这类条目本来就已经重复了好几条 |
 *
 * ⇒ 所以对齐这一步必须**理解人话**，不能字面比（项目铁律：凡是要理解人话的，交给模型）。
 *
 * ## 为什么要把**正文**一起给模型
 *
 * 只给标题时，「明天的考试」对「国考」判不出来（标题里没有"明天"两个字）。
 * 带上正文前 40 字，模型才看得到"这条讲的是明天的什么事" —— 实测这才判得准。
 *
 * ## 省调用的三条
 *
 * ① **字面完全一样就不调模型**（最常见的情况，零成本）✓
 * ② 走 `phrase()` —— 非流式 + 关思考 + **云端**，不抢本地那个唯一的 KV 槽
 *    （抢了主请求要全量重算，首字 1.2s → 12s）✓
 * ③ 判不出来 / 调用失败 ⇒ **退回字面结果**，绝不因为"判定失败"就不记、不删 ✓
 *
 * ## 只接受"明确"的答案
 *
 * 模型必须**整条就是一个数字**才认（和 `shouldPauseByBracket` / `judgeMemoryCommand` 同一条收严）——
 * 假模型返回一整段固定文本时，不能因为它开头有个"1"就当成匹配（那会删错条目）。
 */

import { phrase } from './llm.js';
import { log } from './log.js';

/** 候选太多时只给前面这些（给长了模型反而挑不准，也白烧 token）*/
const MAX_CANDIDATES = 40;
/** 每条候选带多少字正文（够看出"讲的是哪件事"就行）*/
const BODY_HINT = 40;

const SYS = [
  '【同义判定】你在看一份「已有记忆」清单，判断**新的这个说法**指的是其中哪一条。',
  '',
  '## 算同一条（只要说的是同一个对象 / 同一件事）',
  '',
  '· 换了个说法：近义词、口语 / 书面、少几个字、多了语气词、语序不同；',
  '· 简称与全称：「国考」和「国家公务员考试」、「LTE」和「LTE 模组」；',
  '· 加了修饰但指的还是同一个：「长沙天气」和「长沙的天气怎么样」；',
  '· **指代**：像「明天的考试」「那个会」「她说的那个东西」这种代词式说法，',
  '  如果清单里**只有一条**讲的就是那件事（看括号里的正文判断），就算同一条。',
  '',
  '## 不算同一条',
  '',
  '· 只是**同类**而不是同一个：「长沙天气」和「长沙地铁」（都是长沙，但两件事）；',
  '· 只是沾边、相关：同一个话题下的两个不同结论；',
  '· 清单里没有能对应的 ⇒ 那就是新的。',
  '',
  '## 输出',
  '',
  '只输出**一个数字**：对应的那一条的序号。没有对应的就输出 0。',
  '不要解释、不要标点、不要带"第"或"条"字，就一个数字。',
].join('\n');

/**
 * 把 `topic` 对齐到已有条目里的某一条（同义也算同一条）。
 *
 * @param {string} topic 新的说法
 * @param {Array<string|{title:string, body?:string}>} items 已有条目（给字符串就只比标题）
 * @returns {Promise<{title:string, matched:boolean, via:'exact'|'model'|'none', raw?:string}>}
 *   `title` 为空串 = 清单里没有对应的（当新的处理）
 */
export async function alignTopic(topic, items) {
  const t = String(topic ?? '').trim();
  const list = (Array.isArray(items) ? items : [])
    .map((x) =>
      typeof x === 'string'
        ? { title: String(x ?? '').trim(), body: '' }
        : { title: String(x?.title ?? '').trim(), body: String(x?.body ?? '').trim() },
    )
    .filter((e) => e.title);
  if (!t || !list.length) return { title: '', matched: false, via: 'none' };

  // ① 字面一样：零成本直接返回（最常走这条）
  const same = list.find((e) => e.title === t);
  if (same) return { title: same.title, matched: true, via: 'exact' };

  const use = list.slice(0, MAX_CANDIDATES);
  const numbered = use
    .map((e, i) => {
      const hint = e.body ? e.body.replace(/\s+/g, ' ').slice(0, BODY_HINT) : '';
      return hint ? `${i + 1}. ${e.title}\n   （${hint}）` : `${i + 1}. ${e.title}`;
    })
    .join('\n');

  let raw = '';
  try {
    raw = await phrase({
      system: SYS,
      user: `已有记忆：\n${numbered}\n\n新的说法：「${t.slice(0, 60)}」`,
      // 只要一个数字：60 足够（关思考的前提下）
      maxTokens: 60,
      timeoutMs: 8000,
      // 判同义要稳定，不要一次一个样
      temperature: 0,
    });
  } catch (e) {
    log.debug(`[同义] 判定失败，按"新的"处理：${e.message}`);
    return { title: '', matched: false, via: 'none' };
  }

  const s = String(raw ?? '').trim();
  // ② 整条必须就是一个数字（收严，见文件头）
  const m = /^(\d{1,3})$/.exec(s);
  if (!m) {
    log.debug(`[同义] 模型没给纯数字（${s.slice(0, 30)}）⇒ 按"新的"处理`);
    return { title: '', matched: false, via: 'none', raw: s.slice(0, 30) };
  }
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n < 1 || n > use.length) {
    // 0 = 明确说"没有对应的"，和"解析失败"是两件事，但对外都是"新的"
    return { title: '', matched: false, via: n === 0 ? 'model' : 'none', raw: s };
  }
  const hit = use[n - 1].title;
  log.info(`[同义] 「${t}」⇒ 就是已有的「${hit}」`);
  return { title: hit, matched: true, via: 'model', raw: s };
}
