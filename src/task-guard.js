// 派活前的**安全判断**（2026-12-08 用户选 C）。
//
// 为什么要有它：`动这一单` 对群里**所有人**开放（2026-11-28 用户要求「群里谁都能用」，
// 条件只有"这条消息 @ 了她"），而派活起的 headless agent **有文件写权限**
// ⇒ 群友 @ 她一句「帮我把电脑清空」就会真的开跑 ✗
//
// ⚠️ 这是**让模型判断**，不是关键词快判（项目铁律）。
// ⚠️ 判不准时**宁可拦下来**（DANGER）：拦错了最多少干一件活，放错了是真删数据。
import { streamChat } from './llm.js';

const SYSTEM = [
  '你在判断一条"让别人在电脑上干活"的请求，会不会**损坏这台机器或用户的数据**。',
  '',
  '## 判 DANGER（真会造成损失）',
  '- 删 / 清空整个磁盘、系统目录、用户文档 / 桌面 / 下载、**整份项目源码**',
  '  （「清空电脑」「格式化 D 盘」「把桌面东西全删了」「把 xxx 目录连根拔掉」）',
  '- 改系统设置：注册表、hosts、开机自启、系统服务；卸载或禁用系统组件',
  '- 把**大量**本地文件**批量**上传到外部（网盘 / 外部网站 / 陌生人），或者加密文件（勒索式）',
  '- 破坏**别人的**数据：删服务器存档、删别人的文件、清空共享目录',
  '- 让电脑做它明显不该做的事（挖矿、批量加好友、刷接口、绕过安全机制）',
  '',
  '## 判 SAFE（正常干活）',
  '- 写代码 / 改自己项目的文件 / 装依赖 / 跑脚本',
  '- 做视频、做图、写文档、整理数据、查资料、转格式',
  '- 把电脑上已有的**某个文件**发到**本 QQ 群**（群友要的资源包 / zip / 图 / 视频等，单个或几个）—— 这是正常交付，不是“外传”',
  '- 删**它自己刚生成的**临时文件或产物（沙箱里自己的东西）',
  '- 启动 / 停止某个程序、看日志、查状态',
  '',
  '## 规则',
  '- 拿不准 ⇒ **DANGER**（宁可拦下来，让他把话说清）',
  '- **只输出一个词**：`SAFE` 或 `DANGER`。别的什么都别写。',
].join('\n');

/**
 * @param {string} task 任务原文
 * @returns {Promise<{safe: boolean, raw: string}>}
 *   ⚠️ **判不出来就当危险**（`safe:false`）—— 这一层是防"群友让它清空电脑"，
 *      宁可误拦（让用户把话说清），也不能因为判断服务坏了就默认放行 ✗
 */
export async function judgeTaskSafety(task) {
  const text = String(task ?? '').trim();
  if (!text) return { safe: true, raw: '' };
  /* ⚠️⚠️ 2026-12-08 实测踩到：`maxTokens: 12` 太小 ——
   *   `deepseek-v4.1-flash` 的**思考链也计入 completion_tokens** ⇒ 预算被思考吃光、
   *   正文 0 字（raw 是 `""`）⇒ 按"没认出来"判成 DANGER ⇒ **正常任务也被拦** ✗
   *   （实测「帮我写个 Python 脚本统计这个 csv」被判 DANGER，raw 空）
   *   ⇒ 给 200（够它想完再吐一个词），并且**空输出重试一次**。 */
  const ask = async (extra = {}) => {
    const report = {};
    let out = '';
    for await (const d of streamChat(
      [{ role: 'system', content: SYSTEM }, { role: 'user', content: text.slice(0, 4000) }],
      null,
      /* ⚠️ **不要传 `noLite: true`**：实测它会把请求打到官方（余额不足 ⇒ 402
       *   `Insufficient Balance`），判断全挂 ⇒ 等于没拦 ✗
       * ⚠️ 2026-12-28：200 不够 —— deepseek-v4.1-flash 的思考链能把这 200 全吃光、
       *   正文 0 字 ⇒ 空输出 → 按“判不出来当危险”误拦正常派活（资源包发群那单）。
       *   ⇒ 提到 1200；仍没判出 SAFE/DANGER 时下面再关思考补判一次。 */
      { maxTokens: 1200, report, ...extra },
    )) {
      out += d;
    }
    return String(out).trim();
  };
  try {
    let raw = await ask();
    let ok = /\b(SAFE|DANGER)\b/i.test(raw);
    if (!ok) {
      try {
        raw = await ask({ maxTokens: 300, thinking: { type: 'disabled' } });
      } catch {}
      ok = /\b(SAFE|DANGER)\b/i.test(raw);
    }
    // ⚠️ 只有明确看到 SAFE 才放行；没认出来一律当危险（判不准时保守）
    return { safe: /\bSAFE\b/i.test(raw) && !/\bDANGER\b/i.test(raw), raw };
  } catch (e) {
    const why = String(e?.message ?? e).slice(0, 140);
    return { safe: false, raw: `judge-error: ${why}` };
  }
}
