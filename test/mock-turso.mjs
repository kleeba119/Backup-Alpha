// Minimal Hrana-over-HTTP server backed by real SQLite, to test the adapter offline.
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
export function startMock(token = 'secret') {
  const db = new DatabaseSync(':memory:'); const stats = { requests: 0 };
  const arg = (a) => (a.type === 'null' ? null : a.type === 'integer' ? Number(a.value) : a.value);
  const val = (v) => (v === null ? { type: 'null' } : typeof v === 'number' ? (Number.isInteger(v) ? { type: 'integer', value: String(v) } : { type: 'float', value: v }) : { type: 'text', value: String(v) });
  const run = (s) => { const st = db.prepare(s.sql); const args = (s.args || []).map(arg);
    if (st.columns().length) { const rows = st.all(...args); return { cols: st.columns().map((c) => ({ name: c.name })), rows: rows.map((r) => Object.values(r).map(val)), affected_row_count: 0, last_insert_rowid: null }; }
    const r = st.run(...args); return { cols: [], rows: [], affected_row_count: Number(r.changes), last_insert_rowid: String(r.lastInsertRowid) }; };
  const server = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
    if (req.headers.authorization !== 'Bearer ' + token) { res.writeHead(401); return res.end('{"error":"bad token"}'); }
    stats.requests++; const out = [];
    for (const r of JSON.parse(b).requests) {
      if (r.type === 'execute') { try { out.push({ type: 'ok', response: { type: 'execute', result: run(r.stmt) } }); } catch (e) { out.push({ type: 'error', error: { message: e.message } }); } }
      else if (r.type === 'batch') { const sr = [], se = []; r.batch.steps.forEach((s, i) => { const c = s.condition; const okOf = (x) => x.type === 'ok' ? sr[x.step] != null : x.type === 'not' ? !okOf(x.cond) : true;
          if (c && !okOf(c)) { sr.push(null); se.push(null); return; } try { sr.push(run(s.stmt)); se.push(null); } catch (e) { sr.push(null); se.push({ message: e.message }); } });
        out.push({ type: 'ok', response: { type: 'batch', result: { step_results: sr, step_errors: se } } }); }
      else out.push({ type: 'ok', response: { type: 'close' } });
    }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ results: out })); }); });
  return new Promise((ok) => server.listen(0, () => ok({ url: 'http://127.0.0.1:' + server.address().port, stats, close: () => server.close(), db })));
}
