import fs from 'node:fs';

for (const f of ['personas/saki/prompt/lite.md', 'personas/<主人>/prompt/lite.md', 'personas/anon/prompt/lite.md']) {
  const s = fs.readFileSync(f, 'utf8');
  const fixed = s.replace('她不懂"绿区"就一个字都没提', '你自己不懂"绿区"就一个字没提');
  if (fixed !== s) {
    fs.writeFileSync(f, fixed, 'utf8');
    console.log('✓ 改了', f);
  } else {
    console.log('— 没变化', f);
  }
}
