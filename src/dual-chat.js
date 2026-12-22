/**
 * 双通道对话（2026-12-17 改）——
 *   用户：「直接取消润色，纯靠 dsh 这边的生成和提示词来回复」+
 *        「工作模式直接完全关闭 bot 侧的回话通道，只留 dsh 侧的」
 *
 *   ① agent 出内容：`shadow-chat.js` 那条 DSH 0.3 会话（影子=队长）；
 *   ② 直接采用 agent 原话发出去，不再过第二道模型润色；口吻靠 DSH 自己的提示词；
 *   ③ DSH 没说话 / 超时 / 连不上 ⇒ 返回 `{ ok:false }`，这条不回、也不再让 bot 自己生成
 *      （bot.js 看到工作模式 + 没有 dual 文本会直接 return）。
 */
import { shadowSay } from './shadow-chat.js';

/**
 * 双通道说一句（不润色、无 bot 兜底）。
 *
 * @returns {Promise<{
 *   ok:boolean, mode:'direct'|'none', reply:string,
 *   agentReply?:string, why?:string, ms?:number, agentMs?:number, costTag?:string
 * }>}
 */
export async function dualSay({ key, cwd, text, timeoutMs = 120000 } = {}) {
  const t0 = Date.now();
  const customer = String(text ?? '').trim();

  const a = await shadowSay({ key, cwd, text: customer, timeoutMs });
  const agentReply = String(a?.reply ?? '').trim();

  // 2026-12-17：生成期间又来了新消息 ⇒ 上一条被打断并合并，这条不单独回
  if (a?.preempted) {
    return {
      ok: false,
      mode: 'none',
      preempted: true,
      reply: '',
      why: String(a?.why || '新消息到达，已打断上一条回复并合并'),
      ms: Date.now() - t0,
      agentMs: a?.ms,
    };
  }

  if (a?.ok && agentReply) {
    return {
      ok: true,
      mode: 'direct',
      reply: agentReply,
      agentReply,
      model: a.model || '',
      thinking: a.thinking || '',
      usage: a.usage || null,
      ms: Date.now() - t0,
      agentMs: a.ms,
      costTag: a.costTag,
    };
  }

  // 会话在等审批/输入（input-required）：不是上游故障，不能丢给看守每 10 分钟再排队一遍
  if (a?.blocked === 'input-required') {
    return {
      ok: false,
      mode: 'none',
      reply: '',
      blocked: 'input-required',
      why: `DSH 会话在等审批/输入，未回复（${a?.why || ''}）`,
      ms: Date.now() - t0,
      agentMs: a?.ms,
      costTag: a?.costTag,
    };
  }

  // 2026-12-17：没拿到回复 ⇒ 记进失败回合看守（每 10 分钟自动重试并补发）
  try {
    if (customer) {
      const ft = await import('./failed-turns.js');
      ft.add({ key, uid: key.replace(/^私聊/, ''), cwd, text: customer, why: a?.why || '空回复' });
    }
  } catch {}

  // DSH 没说话 ⇒ 不回（bot 侧回话通道已关闭，不再让 bot 自己生成兜底）
  return {
    ok: false,
    mode: 'none',
    reply: '',
    why: `DSH 没说话（${a?.why || '空'}）—— bot 侧回话已关闭，这条不回`,
    ms: Date.now() - t0,
    agentMs: a?.ms,
    costTag: a?.costTag,
  };
}
