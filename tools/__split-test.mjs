// 验「顿号结尾并回下一段」的对齐情况（避免 PowerShell 转义）
import { Bot } from '../src/bot.js';

const b = new Bot();

const samples = [
  ['她截图那样换行', '什么 GregTech Leisure、All The Mods 9、\n香草纪元、FTB Skies 2 那些，名字都挂在那儿，就是没开'],
  ['正常两行', '面板上就 示例服务器Server 一台在跑，\n剩下那十台全是没启动的'],
  ['玩梗', '啊\n这\n样\n啊'],
  ['三行都顿号', 'A、\nB、\nC、\n就这么几个'],
];

for (const [label, s] of samples) {
  const paras0 = s.split(/\n+/).map((x) => x.trim()).filter(Boolean);
  const codes = [...paras0[0]].slice(-2).map((c) => c.codePointAt(0).toString(16));
  const r = b.splitForSend(s);
  console.log(`\n【${label}】${paras0.length} 段 → ${r.length} 条｜首段末两字码点 ${codes.join(',')}`);
  r.forEach((p, i) => console.log(`  #${i + 1} (${p.length}) ${p.replace(/\n/g, ' ⏎ ')}`));
}
