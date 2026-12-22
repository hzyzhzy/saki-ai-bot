/**
 * OneBot v11 消息段工具。
 * 消息既可能是 CQ 码字符串，也可能是消息段数组，两种都要能处理。
 */

/**
 * 这个图片段是「动画表情 / 表情包」，还是普通图片（截图、照片、报错图）。
 *
 * ⚠️⚠️ **字段名按协议端不同 —— 别再猜，两边源码都读过了**（2026-09-20）：
 *
 * | 协议端 | 字段 | 形态 | 源码 |
 * | --- | --- | --- | --- |
 * | NapCat | `sub_type` | **数字** `1` | 内部 `picSubType` 直接映射 |
 * | LLBot（ob11） | `subType` | **驼峰**、数字 `1` | 收图 L16181 `subType: picElement.picSubType` |
 *
 * 另：LLBot 的**私有** API / Milky 那套用字符串 `sub_type: 'sticker'`
 * （`llbot.js` L37923 的 `_enum(["normal","sticker"])`、L38512），
 * **那条路机器人不走**，但留作保险 —— 各家实现都在往这个口径上靠。
 *
 * 判定**只在这一个函数里**：以后换协议端、或者哪家又改名，只改这里。
 */
export function isStickerSeg(seg) {
  const d = seg?.data;
  if (!d) return false;
  if (Number(d.sub_type) === 1) return true; // NapCat
  if (Number(d.subType) === 1) return true; // LLBot（ob11）
  const s = String(d.sub_type ?? d.subType ?? '').toLowerCase();
  return s === 'sticker'; // LLBot 私有 API / Milky
}

/** 把任意形态的消息统一成消息段数组 */
export function toSegments(message) {
  if (Array.isArray(message)) return message;
  if (typeof message !== 'string') return [];
  return parseCQ(message);
}

/** 解析 CQ 码字符串 */
export function parseCQ(text) {
  const segs = [];
  const re = /\[CQ:([a-zA-Z0-9_.-]+)((?:,[^\]]*)?)\]/g;
  let last = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) segs.push({ type: 'text', data: { text: text.slice(last, m.index) } });
    const data = {};
    const args = m[2].replace(/^,/, '');
    if (args) {
      for (const pair of args.split(',')) {
        const i = pair.indexOf('=');
        if (i === -1) continue;
        data[pair.slice(0, i)] = unescapeCQ(pair.slice(i + 1));
      }
    }
    segs.push({ type: m[1], data });
    last = m.index + m[0].length;
  }
  if (last < text.length) segs.push({ type: 'text', data: { text: text.slice(last) } });
  return segs;
}

function unescapeCQ(s) {
  return s
    .replace(/&#44;/g, ',')
    .replace(/&#91;/g, '[')
    .replace(/&#93;/g, ']')
    .replace(/&amp;/g, '&');
}

/**
 * 把只有占位符的内容看成「没有文字」。
 * 例：`[图片]`、`[表情包]`、`[图片] [表情包]` → 空串；`[图片]这个怎么弄` → `这个怎么弄`。
 * 用途：判断对方到底有没有打字（纯发表情包和「发图+提问」要区别对待）。
 */
export function stripPlaceholders(text) {
  return String(text ?? '')
    // 带参占位符（[QQ表情:赞] / [表情包:xx] / [位置:…] / [名片:…] / [合并转发]）也算占位符；
    // [分享:…] 带标题/链接是真实内容，不在这里剥
    .replace(/\[(?:图片|表情包|QQ表情|语音|视频|文件|位置|名片|戳一戳|合并转发)(?:[:：][^\]]*)?\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 这段内容里有没有图片/表情（用于判断要不要走图片话术） */
export function hasMediaPlaceholder(text) {
  return /\[(?:图片|表情包|QQ表情)(?:[:：][^\]]*)?\]/.test(String(text ?? ''));
}

/**
 * 2026-12-17：分享卡（QQ 小程序 / B站视频 / 新闻 / 音乐 / structmsg…）解析成人话。
 * 之前 json/xml 只用一个正则抠 title/desc（B站卡只剩「[分享:哔哩哔哩｜标题]」、**丢链接**），
 * DSH 看不到是什么卡片也打不开。现在把 meta.detail_1 / meta.news / meta.music 等里的
 * 标题、简介、来源、qqdocurl/jumpUrl/url 都取出来。
 */
function _xmlDecode(s) {
  return String(s ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}
function _cardOneLine(s, max = 200) {
  return String(s ?? '')
    .replace(/\[(?:QQ小程序|分享|哔哩哔哩|链接)\]\s*/g, '')
    .replace(/[\[\]\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}
function _cardFromXml(raw) {
  const pick = (tag) => {
    const m = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(raw);
    return m ? _xmlDecode(m[1]) : '';
  };
  const source = pick('sourcename') || pick('sourcename') || pick('provider') || pick('appname') || '';
  const title = pick('title') || pick('brief') || '';
  const desc = pick('summary') || pick('desc') || '';
  const url = pick('url') || pick('jumpurl') || pick('qqdocurl') || '';
  return { source:_cardOneLine(source, 30), title:_cardOneLine(title, 120), desc:_cardOneLine(desc, 200), url:_cardOneLine(url, 300) };
}
/** 解析 json/xml/share/music 等卡片 → { source, title, desc, url } */
export function cardInfo(seg) {
  const type = String(seg?.type ?? '').toLowerCase();
  const d = seg?.data ?? {};
  if (type === 'xml') {
    const raw = typeof d.data === 'string' ? d.data : typeof d.raw === 'string' ? d.raw : '';
    if (raw.trim()) return _cardFromXml(raw);
  }
  if (type === 'share' || type === 'music') {
    return {
      source: _cardOneLine(d.tag || d.source || d.from || (type === 'music' ? (d.type === 'custom' ? '音乐' : '音乐') : ''), 30),
      title: _cardOneLine(d.title || d.name || '', 120),
      desc: _cardOneLine(d.desc || d.content || d.summary || d.singer || '', 200),
      url: _cardOneLine(d.url || d.jumpUrl || d.jump_url || d.audio || d.musicUrl || '', 300),
    };
  }
  if (type === 'location') {
    return { source:'', title:_cardOneLine(d.title || d.name || '位置', 80), desc:_cardOneLine(d.address || d.content || '', 120), url:'' };
  }
  let raw = d.data ?? d.raw ?? d;
  let root = raw;
  for (let i = 0; i < 2 && typeof root === 'string'; i++) {
    const s = String(root).trim();
    if (!s) return { source:'', title:'', desc:'', url:'' };
    if (s.startsWith('{') || s.startsWith('[')) {
      try { root = JSON.parse(s); } catch { return _cardFromXml(s); }
    } else return _cardFromXml(s);
  }
  if (!root || typeof root !== 'object' || Array.isArray(root)) return { source:'', title:'', desc:'', url:'' };
  const meta = root.meta && typeof root.meta === 'object' && !Array.isArray(root.meta) ? root.meta : null;
  let node = root;
  if (meta) {
    for (const k of ['detail_1', 'detail', 'news', 'music', 'video', 'mannounce']) {
      if (meta[k] && typeof meta[k] === 'object' && !Array.isArray(meta[k])) { node = meta[k]; break; }
    }
    if (node === root) {
      const ks = Object.keys(meta);
      if (ks.length && meta[ks[0]] && typeof meta[ks[0]] === 'object') node = meta[ks[0]];
    }
  }
  const str = (o, keys) => {
    for (const k of keys) {
      const v = o?.[k];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return '';
  };
  const app = String(root.app ?? '');
  const isMini = /miniapp/i.test(app) || !!node?.appid || !!node?.appType || !!node?.qqdocurl;
  const source = str(root, ['desc', 'source', 'tag', 'appName']) || str(node, ['tag', 'sourceName', 'source', 'appName']) || (isMini ? '小程序' : '');
  let title = str(node, ['title', 'name']) || str(root, ['title', 'prompt']);
  if (title === root.desc && source === root.desc) title = '';
  let desc = str(node, ['desc', 'summary', 'brief', 'subtitle', 'content']) || str(root, ['summary', 'subtitle', 'content']);
  if (!desc && root.desc && root.desc !== source) desc = String(root.desc);
  if (desc === title) desc = '';
  // B站/小程序卡常见：detail_1.title 写的是平台名「哔哩哔哩」，真正标题在 desc 里
  if (title && source && title === source) {
    if (desc) { title = desc; desc = ''; }
  }
  if (!title && desc) { title = desc; desc = ''; }
  let url = str(node, ['qqdocurl', 'jumpUrl', 'jump_url', 'url', 'musicUrl', 'audioUrl', 'videoUrl'])
    || str(root, ['qqdocurl', 'jumpUrl', 'jump_url', 'url']);
  if (!url || source === '哔哩哔哩' || /bilibili|b23\.tv/i.test(app)) {
    const hit = JSON.stringify(node).match(/https?:\/\/[^"'\\\s]+/g) || JSON.stringify(root).match(/https?:\/\/[^"'\\\s]+/g) || [];
    const bili = hit.find((u) => /b23\.tv|bilibili\.com|bili2233\.cn/i.test(u));
    if (bili) url = bili;
  }
  return {
    source: _cardOneLine(source, 30),
    title: _cardOneLine(title, 120),
    desc: _cardOneLine(desc, 200),
    url: _cardOneLine(url, 300),
  };
}
/** 卡片 → `[分享:来源｜标题｜简介｜链接]`（保持 `[分享:` 前缀，兼容知识库剥离正则） */
export function cardText(seg) {
  try {
    const c = cardInfo(seg);
    const parts = [c.source, c.title, c.desc, c.url].filter(Boolean);
    return parts.length ? `[分享:${parts.join('｜')}]` : '[分享]';
  } catch {
    return '[分享]';
  }
}

/** 取出纯文本内容（@ 和图片等会被替换成占位或忽略） */
export function extractText(segments, { atPlaceholder = '', atNameOf = null } = {}) {
  const parts = [];
  for (const seg of segments) {
    switch (seg.type) {
      case 'text':
        parts.push(seg.data?.text ?? '');
        break;
      case 'at': {
        // ⚠️⚠️ 2026-09-26 加：**@ 段要留下"@的是谁"**。
        //
        //    用户截图：有人引用她的话、然后 `@她 @一个小阿萨 他说的` ——
        //    她答「哪个他，就这么一句他说的，名字呢（」✗。
        //    查 `state/recent.json` 里存的那条上下文，是这么写的：
        //      `龘霉菌： [引用#11795864] 他说的`
        //    —— **两个 @ 段被整个丢掉了**，她确实无从知道"他"是谁。
        //
        //    ⚠️ 根因在协议端那侧：SnowLuma 的 `at.toSegment()`（→OneBot 事件方向）
        //       **只给 `qq`、不给 `name`**（只有反方向的 `fromSegment` 才认 name）
        //       ⇒ 名字只能由我们**自己拿 QQ 号反查**（`names.js`）。
        //
        //    ⚠️ 默认**不启用**，而且**当前没有任何调用方** —— 留着是给将来备用。
        //       我第一版就是拿它去改"记群上下文"那两处，被回归打回来了：
        //       `extractText` 的输出是**主干文本**（身兼"`contextText` 按文本相等
        //       剔除当前这条"的职责），把 `@某人` 拼进去会打乱下游的关键词 /
        //       表情标记匹配 ✗（实测 `face` / `follow-up` 两个套件立刻红）。
        //       ⇒ 现在走的是 `recent.js` 的 `atNames` 字段（只在拼上下文时才可见）。
        //       ⚠️ 以后要用它之前先想清楚：**这个输出会不会被拿去做匹配**。
        const qq = String(seg.data?.qq ?? '').trim();
        if (qq === 'all') {
          parts.push(atPlaceholder || '@全体成员 ');
          break;
        }
        const nm = atNameOf && qq ? String(atNameOf(qq) ?? '').trim() : '';
        // 有真名就用真名；查不到退回 QQ 号（也比丢掉强 —— 至少看得出"@了个人"）
        parts.push(nm ? `@${nm} ` : atPlaceholder || (atNameOf && qq ? `@${qq} ` : ''));
        break;
      }
      case 'image':
        // 区分表情包和截图（字段名各协议端不同 → 统一走 isStickerSeg）。
        // 这个区别对回答方式影响很大 —— 表情包是「在玩笑」，截图是「有问题要问」。
        parts.push(isStickerSeg(seg) ? '[表情包]' : '[图片]');
        break;
      case 'face': {
        // ⚠️⚠️ 2026-10-19 修（用户截图：客户发了个 👌，她回「就发个表情啊，我还以为你要改口呢」）——
        //    原来这里**只写 `[QQ表情]`**，她根本不知道是哪个 ⇒ 只能当"看不懂的新东西" ✗
        //    ⇒ 协议端给了名字/描述就带上：`[QQ表情:赞]`、`[QQ表情:OK]` ✓
        const d = seg.data ?? {};
        const nm = String(d.name ?? d.faceName ?? d.summary ?? d.face_text ?? "").trim();
        parts.push(nm ? `[QQ表情:${nm.slice(0, 12)}]` : '[QQ表情]');
        break;
      }
      case 'record':
        parts.push('[语音]');
        break;
      case 'video':
        parts.push('[视频]');
        break;
      case 'file':
        parts.push(`[文件:${seg.data?.name ?? seg.data?.file ?? ''}]`);
        break;
      case 'forward':
        // 合并转发的聊天记录。⚠️ 光有这个段是**看不到内容**的，
        //    要拿 data.id 去调 get_forward_msg 才能取到里面的消息（见 bot.js 的 expandForwards）。
        //    这里先放个占位，让上层知道「这条消息里有转发」。
        parts.push('[合并转发]');
        break;
      case 'node':
        parts.push('[转发节点]');
        break;
      case 'json':
      case 'xml':
      case 'share':
      case 'music':
        // 2026-12-17：分享卡/小程序卡（B站视频卡、新闻、音乐等）——来源｜标题｜简介｜链接
        parts.push(cardText(seg));
        break;
      case 'mface':
      case 'bface':
      case 'marketface': {
        const nm = String(seg.data?.summary ?? seg.data?.name ?? seg.data?.text ?? '').trim();
        parts.push(nm ? `[表情包:${nm.slice(0, 12)}]` : '[表情包]');
        break;
      }
      case 'location': {
        const nm = _cardOneLine(seg.data?.title || seg.data?.name || '位置', 40);
        const addr = String(seg.data?.address ?? '').trim();
        parts.push(`[位置:${nm}${addr ? `（${_cardOneLine(addr, 60)}）` : ''}]`);
        break;
      }
      case 'contact': {
        parts.push(`[名片:${_cardOneLine(seg.data?.nickname || seg.data?.name || seg.data?.qq || '', 30)}]`);
        break;
      }
      case 'dice':
        parts.push('[骰子]');
        break;
      case 'rps':
        parts.push('[猜拳]');
        break;
      case 'markdown': {
        const t = String(seg.data?.content ?? seg.data?.text ?? '').trim();
        if (t) parts.push(t.slice(0, 500));
        break;
      }
      case 'poke':
        parts.push('[戳一戳]');
        break;
      case 'reply':
        // ⚠️ 2026-09-13：引用内容**现在会保留**（用户要求「引用段能不能保留，
        //    很多时候都需要机器人读取引用内容来回答问题」）。
        //
        //    ⚠️ 但 NapCat 给的 reply 段**只有 `id`**，没有发送者也没有原文：
        //        { type: "reply", data: { id: "100310452", seq: 123 } }
        //        所以要拿引用内容，必须**用这个 id 去调 get_msg**（异步）。
        //        这里只把 id 提取出来（同步），真正的查询在 bot.js 里做。
        //
        //    ⚠️⚠️ 别写错变量名！这个循环里是 `seg`，**不是 `s`**。
        //        我第一版写成了 `s.data?.id` —— `s` 不在作用域里，
        //        于是**任何带引用段的消息都会让 extractText 抛
        //        `ReferenceError: s is not defined`**。
        //        后果（用户报的「QQ空间填充不了内容」）：
        //          · 空间那条路要调 extractText 回填素材 → 直接抛 → 面板报
        //            「出错：s is not defined」
        //          · 更要命的是**群里只要有人用「引用回复」，机器人处理那条消息时
        //            也会抛**（extractText 是消息处理的主干路径）。
        //        查了很久（错误抛在 try/catch 外面，webui 只拿到 message 没栈）。
        if (seg.data?.id) parts.push(`[引用#${seg.data.id}]`);
        break;
      default:
        break;
    }
  }
  return parts.join('');
}

/** 取出消息里所有合并转发的 id（可能不止一个） */
export function forwardIds(segments) {
  return (segments ?? [])
    .filter((s) => s.type === 'forward' && s.data?.id)
    .map((s) => String(s.data.id));
}

/** 消息里有没有合并转发 */
export function hasForward(segments) {
  return forwardIds(segments).length > 0;
}

/**
 * 判断一个 reply/node 段里是不是真正的合并转发。
 * 有时候转发会包在 json 卡片里（`"app":"com.tencent.multimsg"`）。
 */
export function forwardIdFromJson(segments) {
  for (const s of segments ?? []) {
    if (s.type !== 'json' && s.type !== 'xml') continue;
    const raw = String(s.data?.data ?? '');
    // com.tencent.multimsg 卡片里带 resId / fileName
    const m = raw.match(/"resid"\s*:\s*"([^"]+)"/i) ?? raw.match(/"resId"\s*:\s*"([^"]+)"/);
    if (m) return m[1];
    if (/multimsg|合并转发|聊天记录/i.test(raw)) {
      return '__json_card__'; // 标明这是个合并转发卡片，但拿不到 id
    }
  }
  return null;
}

/**
 * 把 get_forward_msg 返回的节点整理成可读文本。
 *
 * ⚠️ 关键：**必须递归提取** —— 转发里可能还嵌着转发、图片、表情包。
 *    只取 text 段会丢掉大半内容（这是「看不了转发」的另一个原因）。
 *
 * @param {object} data get_forward_msg 的返回
 * @returns {string} 形如 "昵称：内容\n昵称：内容"
 */
export function forwardNodeText(data) {
  const nodes = data?.messages ?? data?.message ?? data ?? [];
  if (!Array.isArray(nodes)) return '';

  const lines = [];
  for (const node of nodes) {
    if (!node) continue;
    // 节点可能是 { nickname, message: [...] }，也可能是 OB11 的 message 事件
    // （带 sender.nickname / sender.card）。几种都要认，不然会解析成空昵称。
    const nick =
      node.nickname ||
      node.sender?.card ||
      node.sender?.nickname ||
      node.user_id ||
      '某人';
    const segs = Array.isArray(node.message) ? node.message : [];
    if (!segs.length) continue;

    // 递归提取：内层 forward 用占位符表示，避免无限递归
    const text = segs
      .map((s) => {
        if (s.type === 'text') return s.data?.text ?? '';
        if (s.type === 'at') return `@${s.data?.qq ?? ''}`;
        if (s.type === 'image') return isStickerSeg(s) ? '[表情包]' : '[图片]';
        if (s.type === 'face') return '[QQ表情]';
        if (s.type === 'forward') return '[里面还有一个转发]';
        if (s.type === 'record') return '[语音]';
        if (s.type === 'video') return '[视频]';
        if (s.type === 'file') return `[文件:${s.data?.name ?? ''}]`;
        if (s.type === 'json' || s.type === 'xml') return '[分享]';
        return '';
      })
      .join('')
      .replace(/\s+/g, ' ')
      .trim();

    if (text) lines.push(`${nick}：${text}`);
  }
  return lines.join('\n');
}

/** 消息里是否 @ 了指定 QQ */
export function isAt(segments, qq) {
  const target = String(qq);
  return segments.some((s) => s.type === 'at' && String(s.data?.qq) === target);
}

/** 消息里是否 @ 了全体成员 */
export function isAtAll(segments) {
  return segments.some((s) => s.type === 'at' && s.data?.qq === 'all');
}

/** 去掉 @机器人 留下的多余空白 */
export function tidy(text) {
  return text.replace(/[ \t\u00a0]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * 剥掉**开头的文本形式 @**（2026-09-17截图报的）。
 *
 * 场景：用户发的是「`@saki酱saki酱saki酱saki酱saki酱` 这是什么猫」——
 * 那串名字是**纯文本**（不是 `at` 段），`extractText` 会原样保留它，
 * 提示词里就带着一整串名字。她于是答「**连发五遍名字**，就为了一只猫（」，
 * 把那串名字当成了**消息内容**，而它其实只是**在叫她**。
 *
 * ⚠️⚠️ **为什么不能直接改 `tidy`**（我第一版就是那么干的，被套件拦下了）：
 *    `tidy` 是个到处都在用的共享函数，连"判断 @ 的是不是别人、我该不该插嘴"
 *    那条逻辑也用它。把文本 `@<主人>` 一剥，那条判断就**失去依据**，
 *    于是她开始接别人的话（`test/at-other.js` 4 项失败）。
 *    → 所以剥 @ **只用在"存进上下文 / 当作当前这句话"这两个地方**。
 *
 * ⚠️ 要剥的原因和判断是两回事：判断"@ 的是谁"要用**原文本**，
 *    而"这句话的内容是什么"要用**剥过的**。
 *
 * ⚠️ 规则：剥掉**开头连续的 `@词`**，且那个 `@词` 后面**必须跟空白**
 *    （QQ 里 @ 完会自动补空格）。这样「@了他半天没反应」这种正常句子不会被误伤
 *    —— 那是我写测试用例时发现的。
 * ⚠️ 只剥**开头**的：正文中间的 @ 是内容（「你 @<主人> 一下」）。
 */
export function stripLeadingAt(text) {
  return String(text ?? '').replace(/^\s*(?:@[^\s@]{1,40}[ \t\u00a0]+)+/, '');
}
