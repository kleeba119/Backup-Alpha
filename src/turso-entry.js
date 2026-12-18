import { tursoDB } from './turso-db.js';
import { SCHEMA } from './schema-sql.js';

let ready;   // tables are checked once per Worker instance
export async function withTurso(env) {
  const DB = tursoDB(env);
  ready ||= (async () => {
    if (!(await DB.prepare("SELECT 1 AS x FROM sqlite_master WHERE type='table' AND name='users'").first())) {
      await DB.batch(SCHEMA.map((sql) => DB.prepare(sql)));
    }
    // upgrades for databases that already exist
    await DB.prepare("CREATE TABLE IF NOT EXISTS payout_history (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, agent_id INTEGER NOT NULL DEFAULT 0, day TEXT NOT NULL, range_id INTEGER, range_name TEXT NOT NULL DEFAULT '', country TEXT NOT NULL DEFAULT '', price REAL NOT NULL DEFAULT 0, qty INTEGER NOT NULL DEFAULT 0, earn REAL NOT NULL DEFAULT 0, margin REAL NOT NULL DEFAULT 0)").run();
    await DB.prepare('CREATE INDEX IF NOT EXISTS idx_ph_userday ON payout_history(user_id, day)').run();
    const cols = (await DB.prepare('PRAGMA table_info(numbers)').all()).results.map((r) => r.name);
    if (!cols.includes('seen_at')) await DB.prepare('ALTER TABLE numbers ADD COLUMN seen_at INTEGER').run();
  })().catch((e) => { ready = null; throw e; });
  await ready;
  return { ...env, DB };
}
