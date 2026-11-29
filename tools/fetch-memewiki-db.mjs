import fs from 'node:fs';

const dst = 'knowledge/memes.db';
const tryUrls = [
  'https://cdn.jsdelivr.net/gh/thawline/dsh-memewiki@main/data/memes.db',
  'https://fastly.jsdelivr.net/gh/thawline/dsh-memewiki@main/data/memes.db',
  'https://gcore.jsdelivr.net/gh/thawline/dsh-memewiki@main/data/memes.db',
];

if (fs.existsSync(dst) && fs.statSync(dst).size > 10 * 1024 * 1024) {
  console.log('已存在', (fs.statSync(dst).size / 1048576).toFixed(1), 'MB');
  process.exit(0);
}
fs.mkdirSync('knowledge', { recursive: true });

for (const u of tryUrls) {
  const host = new URL(u).host;
  const t0 = Date.now();
  try {
    console.log('试', host, '…');
    const r = await fetch(u, { signal: AbortSignal.timeout(180000) });
    console.log('  HTTP', r.status, 'len', r.headers.get('content-length'));
    if (!r.ok) continue;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 5 * 1024 * 1024) {
      console.log('  太小，不是词库:', buf.length);
      continue;
    }
    fs.writeFileSync(dst, buf);
    console.log('✅ 完成', (buf.length / 1048576).toFixed(1), 'MB', ((Date.now() - t0) / 1000).toFixed(1), 's');
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(dst, { readOnly: true });
    console.log('词条数:', db.prepare('SELECT COUNT(*) AS c FROM memes').get().c);
    db.close();
    process.exit(0);
  } catch (e) {
    console.log('  ✗', e.message);
  }
}
console.log('三个 CDN 都没成');
process.exit(1);
