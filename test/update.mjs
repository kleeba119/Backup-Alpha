// Tests for: manual earning, leaderboard hide, Lamix retry on rate limit, removal of numbers Lamix no longer has.
import http from 'node:http';
import { startMock } from './mock-turso.mjs';
import { handle } from '../src/api.js';
import { withTurso } from '../src/turso-entry.js';

const m = await startMock('tok');

const env0 = await withTurso({ TURSO_DATABASE_URL: m.url, TURSO_AUTH_TOKEN: 'tok' });
let pass = 0; const check = (n, c, x = '') => { if (!c) { console.log('FAIL', n, x); process.exitCode = 1; } else pass++; };
const call = async (method, path, body, cookie) => {
  const r = await handle(new Request('http://x' + path, { method, headers: { 'x-panel': '1', 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: method === 'POST' ? JSON.stringify(body || {}) : undefined }), env0);
  const j = await r.json().catch(() => ({})); const sc = r.headers.get('set-cookie');
  return { s: r.status, j, cookie: sc ? sc.split(';')[0] : null };
};

// mock Lamix: /numbers answers 429 once, then lists what `listed` holds
let hits = 0, listed = [];
const lx = http.createServer((req, res) => {
  if (req.url.startsWith('/numbers')) {
    hits++;
    if (hits === 1) { res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '0' }); return res.end('{"message":"Too many requests"}'); }
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ data: listed.map((n) => ({ number: n, range_id: 'L1' })) }));
  }
  res.writeHead(404); res.end('{}');
});
await new Promise((ok) => lx.listen(0, ok));

let r = await call('POST', '/api/setup', { username: 'admin', password: 'secret1' });
r = await call('POST', '/api/login', { username: 'admin', password: 'secret1' }); const A = r.cookie;
check('seen_at column exists', m.db.prepare('PRAGMA table_info(numbers)').all().some((c) => c.name === 'seen_at'));
await call('POST', '/api/users', { username: 'mario', password: 'secret2', role: 'user' }, A);
await call('POST', '/api/users', { username: 'luigi', password: 'secret3', role: 'user' }, A);
r = await call('POST', '/api/login', { username: 'mario', password: 'secret2' }); const U = r.cookie;

// ---------- manual earning ----------
r = await call('POST', '/api/admin/manual-earning', { user_id: 2, amount: 5.25, day: '2026-12-18', qty: 0 }, A);
check('manual earning ok', r.j.ok && r.j.balance === 5.25, JSON.stringify(r.j));
r = await call('POST', '/api/admin/manual-earning', { user_id: 2, amount: 0 }, A); check('zero rejected', r.s === 400);
r = await call('POST', '/api/admin/manual-earning', { user_id: 1, amount: 1 }, A); check('admin account rejected', r.s === 404);
r = await call('POST', '/api/admin/manual-earning', { user_id: 2, amount: 1 }, U); check('user cannot add earning', r.s === 403);
r = await call('GET', '/api/payout?filter=7days', null, U);
check('user payout shows manual earning row', r.j.rows?.some((x) => x.range === 'Manual earning' && x.earn === 5.25) && r.j.totalEarn === 5.25, JSON.stringify(r.j));
r = await call('GET', '/api/admin/user-payout?user_id=2&filter=7days', null, A);
check('admin popup data', r.j.totalEarn === 5.25 && r.j.user.username === 'mario' && r.j.today, JSON.stringify(r.j).slice(0, 200));
r = await call('GET', '/api/admin/panel-report?filter=all', null, A);
check('panel report totals include it', r.j.totals?.earnings === 5.25 && r.j.users?.[0]?.rows?.[0]?.range === 'Manual earning', JSON.stringify(r.j).slice(0, 300));
r = await call('GET', '/api/me', null, U);

// ---------- leaderboard hide ----------
r = await call('GET', '/api/leaderboard?time=all', null, U); check('both users on leaderboard', r.j.rows.length === 2, JSON.stringify(r.j.rows));
r = await call('POST', '/api/user-action', { action: 'lb_hide', user_id: 3 }, A); check('lb_hide ok', r.j.ok, JSON.stringify(r.j));
r = await call('GET', '/api/leaderboard?time=all', null, U); check('luigi fully gone', r.j.rows.length === 1 && !r.j.rows.some((x) => x.username === 'luigi' || x.username === 'Hidden user'), JSON.stringify(r.j.rows));
r = await call('GET', '/api/leaderboard?time=all&search=luigi', null, U); check('not found by search either', r.j.rows.length === 0);
r = await call('GET', '/api/users', null, A); check('users list flags lb_hidden', r.j.users.find((x) => x.id === 3).lb_hidden === true);
r = await call('POST', '/api/user-action', { action: 'lb_hide', user_id: 3 }, U); check('user cannot hide', r.s === 403);
r = await call('POST', '/api/user-action', { action: 'lb_show', user_id: 3 }, A);
r = await call('GET', '/api/leaderboard?time=all', null, U); check('visible again', r.j.rows.length === 2);

// ---------- Lamix retry + removed numbers ----------
m.db.exec("INSERT INTO ranges(name,country,price,lamix_id) VALUES('Comoros (Fresh) 01oct','Comoros',0.01,'L1')");
const ins = m.db.prepare("INSERT INTO numbers(phone,range_id,status) VALUES(?,1,'available')");
['94056421', '94056422', '94056423', '94056424'].forEach((p) => ins.run(p));
m.db.exec("UPDATE numbers SET status='allocated', allocated_to=2 WHERE phone IN ('94056421','94056422')");
m.db.exec("UPDATE ranges SET pool_avail=2 WHERE id=1");
for (const [k, v] of [['lx_key', 'key'], ['lx_base', 'http://127.0.0.1:' + lx.address().port]]) m.db.prepare('INSERT OR REPLACE INTO settings(k,v) VALUES(?,?)').run(k, v);
r = await call('GET', '/api/my-numbers', null, U); check('user holds 2 numbers', r.j.total === 2, JSON.stringify(r.j).slice(0, 120));

listed = ['94056421', '94056423'];   // Lamix dropped 422 (user's) and 424 (free)
r = await call('POST', '/api/admin/lamix', { step: 'numbers', cursor: '' }, A);
check('rate limit was retried (no error)', r.s === 200 && r.j.ok, JSON.stringify(r.j));
check('Lamix was asked twice', hits === 2, 'hits=' + hits);
r = await call('GET', '/api/my-numbers', null, U);
check('removed number gone from My Numbers', r.j.total === 1 && r.j.rows[0].phone === '94056421', JSON.stringify(r.j.rows));
r = await call('GET', '/api/ranges', null, U); check('range count follows', r.j.ranges.find((x) => x.id === 1).mine === 1);
r = await call('GET', '/api/dashboard', null, U); check('dashboard count follows', r.j.numbers === 1);
check('free removed number not offered', m.db.prepare("SELECT status FROM numbers WHERE phone='94056424'").get().status === 'revoked');
check('free listed number still available', m.db.prepare("SELECT status FROM numbers WHERE phone='94056423'").get().status === 'available');

// number comes back in Lamix -> returns to its owner
listed = ['94056421', '94056422', '94056423', '94056424'];
r = await call('POST', '/api/admin/lamix', { step: 'numbers', cursor: '' }, A);
r = await call('GET', '/api/my-numbers', null, U); check('restored number returns to owner', r.j.total === 2, JSON.stringify(r.j.rows));

// safety: Lamix lists none of the handed-out numbers => users are left alone
listed = ['94056423', '94056424'];
r = await call('POST', '/api/admin/lamix', { step: 'numbers', cursor: '' }, A);
r = await call('GET', '/api/my-numbers', null, U); check('API without assigned numbers does not wipe users', r.j.total === 2, JSON.stringify(r.j.rows));

// failed sync (Lamix down) removes nothing
lx.close(); lx.closeAllConnections?.();
m.db.prepare('INSERT OR REPLACE INTO settings(k,v) VALUES(?,?)').run('lx_base', 'http://127.0.0.1:1');
r = await call('POST', '/api/admin/lamix', { step: 'numbers', cursor: '' }, A);
check('failed sync reports error', r.s === 502, JSON.stringify(r.j));
r = await call('GET', '/api/my-numbers', null, U); check('failed sync removed nothing', r.j.total === 2);

// settings status route is Turso now
r = await call('GET', '/api/admin/databases', null, A);
check('database status is Turso', r.j.provider === 'Turso' && r.j.primary.connected && r.j.primary.schema_ready === true, JSON.stringify(r.j));
check('no token leaked', !JSON.stringify(r.j).includes('tok"'));
console.log('update tests passed', pass);
m.close();
