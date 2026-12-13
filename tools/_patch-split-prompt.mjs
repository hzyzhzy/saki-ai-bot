import fs from 'node:fs';

const edits = [
  {
    f: 'personas/saki/prompt/lite.md',
    list: [
      [
        '- 单条通常 5~25 字；快 40 字了，就该找个气口断一下',
        '- 单条通常 5~30 字；**短话就一条发完** —— 🚫 别按字数找地方断（一句话被切成两半最难看）',
      ],
      [
        '- 一条回复 **1~4 条**都正常；短话就一条，别硬拆',
        '- 一条回复 **1~2 条**最常见：只有**真的两件事**（或者跟他玩梗）才多分；短话就一条，别硬拆',
      ],
    ],
  },
  {
    f: 'personas/<主人>/prompt/lite.md',
    list: [
      [
        '  一条回复 1~4 条，短话就一条；第一条就把话说到，别加接不上的尾巴 ✗',
        '  一条回复 **1~2 条**最常见（只有真的两件事才分）；短话就一条发完，🚫 别按字数找地方断；\n  第一条就把话说到，别加接不上的尾巴 ✗',
      ],
    ],
  },
  {
    f: 'personas/anon/prompt/lite.md',
    list: [
      [
        '  一条回复 1~4 条，短话就一条；第一条就把话说到，别加接不上的尾巴 ✗',
        '  一条回复 **1~2 条**最常见（只有真的两件事才分）；短话就一条发完，🚫 别按字数找地方断；\n  第一条就把话说到，别加接不上的尾巴 ✗',
      ],
    ],
  },
];

for (const e of edits) {
  let s = fs.readFileSync(e.f, 'utf8');
  const nl = s.includes('\r\n') ? '\r\n' : '\n';
  let ok = 0;
  for (const [a, b] of e.list) {
    const cnt = s.split(a).length - 1;
    if (cnt !== 1) { console.log('✗', e.f, '匹配', cnt, '处：', a.slice(0, 30)); continue; }
    s = s.replace(a, b.replace(/\n/g, nl));
    ok += 1;
  }
  if (ok) {
    fs.writeFileSync(e.f, s, 'utf8');
    console.log('✓', e.f, '改了', ok, '处');
  }
}
