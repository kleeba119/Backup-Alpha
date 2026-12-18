/* D1-compatible wrapper around Turso (libSQL over HTTPS). The rest of the panel keeps using env.DB unchanged.
   Secrets come only from the Cloudflare environment: TURSO_DATABASE_URL and TURSO_AUTH_TOKEN. */
const toArg = (v) => {
  if (v === null || v === undefined) return { type: 'null' };
  if (typeof v === 'boolean') return { type: 'integer', value: v ? '1' : '0' };
  if (typeof v === 'number') return Number.isInteger(v) ? { type: 'integer', value: String(v) } : { type: 'float', value: v };
  return { type: 'text', value: String(v) };
};
const fromValue = (v) => (v.type === 'null' ? null : v.type === 'integer' ? Number(v.value) : v.type === 'float' ? Number(v.value) : v.value);
const toResult = (r) => {
  const cols = r.cols.map((c) => c.name);
  return {
    results: r.rows.map((row) => Object.fromEntries(cols.map((c, i) => [c, fromValue(row[i])]))),
    success: true,
    meta: { changes: r.affected_row_count || 0, last_row_id: r.last_insert_rowid == null ? null : Number(r.last_insert_rowid), rows_read: r.rows_read || 0, rows_written: r.rows_written || 0 },
  };
};

export function tursoDB(env) {
  const base = String(env.TURSO_DATABASE_URL || '').trim().replace(/^libsql:/, 'https:').replace(/\/+$/, '');
  const token = String(env.TURSO_AUTH_TOKEN || '').trim();
  const local = base.startsWith('http://127.0.0.1:') || base.startsWith('http://localhost:');   // local testing only
  if (!(base.startsWith('https://') || local) || !token) throw new Error('Turso is not configured: set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN.');

  async function pipeline(requests, retry) {
    let res;
    try {
      res = await fetch(base + '/v2/pipeline', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ requests: [...requests, { type: 'close' }] }) });
    } catch (e) {
      if (retry) return pipeline(requests, false);
      throw new Error('Database connection failed.');
    }
    if (!res.ok) {
      if (retry && res.status >= 500) return pipeline(requests, false);
      let msg = ''; try { msg = (await res.json()).error || ''; } catch { /* no body */ }
      throw new Error(`Database error ${res.status}${msg ? ': ' + msg : ''}`);
    }
    return (await res.json()).results.slice(0, requests.length);
  }
  const stmt = (sql, args) => ({ sql, args: args.map(toArg) });
  const failWith = (r) => { throw new Error(r.error?.message || 'Database error'); };

  async function execute(sql, args, readOnly) {
    const [r] = await pipeline([{ type: 'execute', stmt: stmt(sql, args) }], readOnly);
    if (r.type !== 'ok') failWith(r);
    return toResult(r.response.result);
  }
  /* All statements succeed together or none are applied, like D1 batch(). */
  async function batch(list) {
    if (!list.length) return [];
    const n = list.length, steps = [{ stmt: { sql: 'BEGIN' } }];
    list.forEach((s, i) => steps.push({ stmt: stmt(s.sql, s.args), condition: { type: 'ok', step: i } }));
    steps.push({ stmt: { sql: 'COMMIT' }, condition: { type: 'ok', step: n } });
    steps.push({ stmt: { sql: 'ROLLBACK' }, condition: { type: 'not', cond: { type: 'ok', step: n + 1 } } });
    const [r] = await pipeline([{ type: 'batch', batch: { steps } }], false);
    if (r.type !== 'ok') failWith(r);
    const { step_results: ok, step_errors: err } = r.response.result;
    for (let i = 1; i <= n + 1; i++) if (err[i]) throw new Error(err[i].message);
    return list.map((_, i) => toResult(ok[i + 1]));
  }
  const prepare = (sql) => {
    const make = (args) => ({
      sql, args,
      bind: (...a) => make(a),
      run: () => execute(sql, args, false),
      all: () => execute(sql, args, true),
      first: async (col) => { const { results } = await execute(sql, args, true); const row = results[0] ?? null; return col && row ? row[col] : row; },
      raw: async () => (await execute(sql, args, true)).results.map(Object.values),
    });
    return make([]);
  };
  return { prepare, batch };
}
