import { tursoDB } from './turso-db.js';
import { SCHEMA } from './schema-sql.js';

let ready;   // tables are checked once per Worker instance
export async function withTurso(env) {
  const DB = tursoDB(env);
  ready ||= (async () => {
    if (await DB.prepare("SELECT 1 AS x FROM sqlite_master WHERE type='table' AND name='users'").first()) return;
    await DB.batch(SCHEMA.map((sql) => DB.prepare(sql)));
  })().catch((e) => { ready = null; throw e; });
  await ready;
  return { ...env, DB };
}
