import { DatabaseSync } from 'node:sqlite';

for (const f of ['knowledge/memes.db', 'knowledge/memes.db.bak-20261129205845']) {
  try {
    const db = new DatabaseSync(f, { readOnly: true });
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
    const out = tables.map((t) => {
      try {
        const n = db.prepare(`SELECT COUNT(*) AS c FROM "${t.name}"`).get();
        return `${t.name}=${n.c}`;
      } catch {
        return `${t.name}=?`;
      }
    });
    console.log(f, '⇒', out.join(' | '));
    db.close();
  } catch (e) {
    console.log(f, '⇒ 打开失败:', e.message);
  }
}
