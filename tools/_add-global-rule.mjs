import fs from 'node:fs';
import path from 'node:path';

const p = path.join(process.env.LOCALAPPDATA, 'DeepSeekHarness', '.dsh', 'AGENTS.md');
let s = fs.readFileSync(p, 'utf8');
const cr = s.includes('\r\n') ? '\r' : '';

const block = [
  '## 📢 铁律：**不许闷头干、不许一句不吭**（2026-12-07 用户定）',
  '',
  '**用户原话**：',
  '> 「**不准完全埋头完全不输出任何进度**」',
  '> 「**每次关键发现和下一步方向必须输出，方便我来即时打断纠正，但是不一定要主动停下来等我**」',
  '',
  '**规矩**：',
  '',
  '1. ✅ **每有一个关键发现，当场说出来** —— 查到真因、定位到某一行 / 某个配置、',
  '   发现方向错了，都用一句话讲清，**别攒到收尾**。',
  '2. ✅ **下一步要干什么，先说再动手** —— 改哪个文件、动哪条判据、换成什么样，',
  '   一句话交代；**不必停下来等批准**（不可逆操作另有铁律，那个仍要先问）。',
  '3. 🚫 **不许连续闷头跑一大批工具、全程一个字不输出** —— 用户看不见你在干什么，',
  '   就没法在他觉得方向错的那一刻喊停。',
  '4. 🚫 **不许"改完了才说"** —— 尤其改代码 / 改提示词：先说发现和方案，再动手；',
  '   动完再报「改了什么 / 怎么验的 / 出事退哪一步」。',
  '5. ⚠️ **例外（不用汇报）**：看一眼文件、跑个 `git status` 这种一句话就能跟上的小步。',
  '   判断标准：**这一步会不会改变最终交付的样子？**会 ⇒ 先说 ✓',
  '',
  '---',
  '',
].join(cr);

const anchor = '## 🚫 不许拿「上下文快满了」当借口推掉活';
const i = s.indexOf(anchor);
if (i < 0) { console.log('✗ 找不到锚点'); process.exit(1); }

s = s.slice(0, i) + block + cr + s.slice(i);
fs.writeFileSync(p, s, 'utf8');
const b = fs.readFileSync(p);
console.log('✓ 已写入全局 AGENTS.md');
console.log('BOM?', b[0] === 0xef, '| 字节', b.length);
