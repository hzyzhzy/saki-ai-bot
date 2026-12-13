// 测 takeMarker 对这次实际泄漏的那句认不认
import { takeMarker } from '../src/scene.js';

const samples = [
  '（状态：湿0 到顶0 衣0 攻=祥子道具=信封/他手里/已拆）',
  '上面那句，你别念出来啊\n手指无意识地绞住裙摆的边，绞紧了又松开\n（状态：湿0 到顶0 衣0 攻=祥子道具=信封/他手里/已拆）',
  '（状态: 湿5 到顶2 衣2 攻=爱音道具=那根/前面/开）',
];
for (const s of samples) {
  const r = takeMarker(s);
  console.log('\n原文:', JSON.stringify(s));
  console.log('  patch:', JSON.stringify(r.patch));
  console.log('  剥后:', JSON.stringify(r.text));
}
