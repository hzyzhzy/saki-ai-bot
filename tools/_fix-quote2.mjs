import fs from 'node:fs';

for (const f of ['personas/saki/prompt/lite.md', 'personas/<主人>/prompt/lite.md', 'personas/anon/prompt/lite.md']) {
  const s = fs.readFileSync(f, 'utf8');
  const t = s.replace('别拿"我没听过"收场', '别拿「我没听过」收场');
  if (t !== s) {
    fs.writeFileSync(f, t, 'utf8');
    console.log('✓', f);
  } else {
    console.log('—', f);
  }
}
