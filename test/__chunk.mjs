/* 一次性验证：分条别刷屏（2026-12-03 用户：「这种非必要的情况下不要分那么多条，容易刷屏，
 * 除非那种需要或者故意玩梗想分条的」）
 * 跑法：node test/__chunk.mjs
 */
const { Bot } = await import('../src/bot.js');
const b = Object.create(Bot.prototype);

const 例 = [
  [
    '截图那种（她换 6 行）',
    '哦……原来是 CS 那个梗啊\n我刚才还问你是哪个设备，其实说的是 device 这个人\nAstralis 的阿汤哥在 Inferno A1 换位，\n切出多普勒红宝石刀边走边检视，然后就被打死了\nB 站那视频都传成经典名场面了\n你早说他是个人啊',
  ],
  ['玩梗（一个字一条）', '哈\n哈\n哈\n哈'],
  ['玩梗（短句连发）', '等下\n等下等下\n你再说一遍\n我笑了'],
  ['一般两行', '行吧，那就这么定了\n明天早上九点我在楼下等你'],
  ['一行说完', '行吧，那就这么定了，明天早上九点我在楼下等你'],
  ['一行很长', '嗯这个我得想想，你说的那个思路我之前没试过，不过看起来是可行的，等我明天有空了试一下再告诉你结果'],
];

let 失败 = 0;
const 判 = (名, ok, 详情) => {
  console.log(`${ok ? '✅' : '❌'} ${名}${详情 ? '  ' + 详情 : ''}`);
  if (!ok) 失败++;
};

for (const [名, text] of 例) {
  const out = b.splitForSend(text);
  console.log(`\n【${名}】${text.length} 字 ⇒ ${out.length} 条（各 ${out.map((c) => c.length).join('/')} 字）`);
  out.forEach((c, i) => console.log(`  ${i + 1}. ${c}`));
}

const 截图 = b.splitForSend(例[0][1]);
判('6 行不再发 6 条（≤3 条）', 截图.length <= 3, `实际 ${截图.length} 条`);
判('没有 <24 字的孤立气泡', 截图.every((c) => c.length >= 24), 截图.map((c) => c.length).join('/'));

const 玩梗 = b.splitForSend(例[1][1]);
判('一个字一条的玩梗照办（4 条）', 玩梗.length === 4, `实际 ${玩梗.length} 条`);

const 玩梗2 = b.splitForSend(例[2][1]);
判('短句玩梗也照办（4 条）', 玩梗2.length === 4, `实际 ${玩梗2.length} 条`);

const 两行 = b.splitForSend(例[3][1]);
判('正常两行还是两条', 两行.length === 2, `实际 ${两行.length} 条`);

const 一行 = b.splitForSend(例[4][1]);
判('一句话就一条', 一行.length === 1, `实际 ${一行.length} 条`);

const 长 = b.splitForSend(例[5][1]);
判('长段落不超过 3 条', 长.length <= 3, `实际 ${长.length} 条`);

console.log('\n' + (失败 === 0 ? '全部通过 ✅' : `${失败} 项失败 ❌`));
process.exit(失败 === 0 ? 0 : 1);
