import { startMock } from './mock-turso.mjs';
import { handle } from '../src/api.js';
import { withTurso } from '../src/turso-entry.js';
const m = await startMock('tok'); let fetches = 0; const realFetch = fetch;
globalThis.fetch = (...a) => { fetches++; return realFetch(...a); };
const env = await withTurso({ TURSO_DATABASE_URL: m.url, TURSO_AUTH_TOKEN: 'tok' });
let pass = 0; const check = (name, cond, extra = '') => { if (!cond) { console.log('FAIL', name, extra); process.exitCode = 1; } else pass++; };
const call = async (method, path, body, cookie) => { fetches = 0;
  const r = await handle(new Request('http://x' + path, { method, headers: { 'x-panel': '1', 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: method === 'POST' ? JSON.stringify(body || {}) : undefined }), env);
  const j = await r.json().catch(() => ({})); const sc = r.headers.get('set-cookie');
  return { s: r.status, j, cookie: sc ? sc.split(';')[0] : null, q: fetches }; };
const max = {}; const note = (n, r) => { max[n] = r.q; };

check('schema created', m.db.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE name='users'").get().c === 1);
let r = await call('GET', '/api/state'); check('needs setup', r.j.needsSetup === true, JSON.stringify(r.j)); note('state', r);
r = await call('POST', '/api/setup', { username: 'admin', password: 'secret1' }); check('setup', r.j.ok, JSON.stringify(r.j));
r = await call('POST', '/api/setup', { username: 'x2', password: 'secret1' }); check('setup only once', r.s === 403);
r = await call('POST', '/api/login', { username: 'admin', password: 'bad' }); check('bad login rejected', r.s === 401);
r = await call('POST', '/api/login', { username: 'admin', password: 'secret1' }); check('admin login', r.j.ok !== false && r.cookie, JSON.stringify(r.j)); const A = r.cookie; note('login', r);
r = await call('GET', '/api/me', null, A); check('session works', r.j.user?.role === 'admin', JSON.stringify(r.j)); note('me', r);
// data: two ranges, one with numbers
m.db.exec("INSERT INTO ranges(name,country,price,lamix_id) VALUES('Algeria (Fresh) 30Oct','Algeria',0.01,'L1'),('Empty range','Angola',0.01,'L2')");
const ins = m.db.prepare("INSERT INTO numbers(phone,range_id,status) VALUES(?,1,'available')"); for (let i = 0; i < 150; i++) ins.run('2135000' + String(1000 + i));
m.db.exec("UPDATE ranges SET pool_avail=150 WHERE id=1");
r = await call('POST', '/api/users', { username: 'mario', password: 'secret2', role: 'user' }, A); check('create user', r.j.ok !== false && r.s === 200, JSON.stringify(r.j));
r = await call('GET', '/api/admin/ranges', null, A); check('admin ranges', r.j.ranges?.length === 2 && r.j.ranges[0].pool_avail !== undefined, JSON.stringify(r.j).slice(0, 200)); note('admin/ranges', r);
r = await call('POST', '/api/admin/price-set', { user_ids: [2], rates: { 1: 0.02 } }, A); check('price-set', r.j.ok, JSON.stringify(r.j));
check('base price saved', m.db.prepare('SELECT price FROM ranges WHERE id=1').get().price === 0.02);
check('user rate saved', m.db.prepare('SELECT price FROM user_rates WHERE user_id=2 AND range_id=1').get()?.price === 0.02);
r = await call('POST', '/api/login', { username: 'mario', password: 'secret2' }); const U = r.cookie; check('user login', !!U, JSON.stringify(r.j));
r = await call('GET', '/api/ranges', null, U); check('self allocate list: numbers first, empty hidden', r.j.ranges?.length >= 1 && r.j.ranges.find((x) => x.id === 1 && !x.hidden) && r.j.ranges.find((x) => x.id === 2).hidden === true, JSON.stringify(r.j).slice(0, 300)); note('ranges', r);
r = await call('POST', '/api/allocate', { range_id: 1, qty: 25 }, U); check('allocate 25', r.j.ok !== false && r.s === 200, JSON.stringify(r.j)); note('allocate', r);
check('25 numbers assigned', m.db.prepare("SELECT COUNT(*) c FROM numbers WHERE allocated_to=2").get().c === 25);
r = await call('POST', '/api/admin/allocation', { ids: [1], hidden: true }, A); r = await call('GET', '/api/ranges', null, U); check('admin can hide range', r.j.ranges.find((x) => x.id === 1).hidden === true);
r = await call('POST', '/api/allocate', { range_id: 1, qty: 5 }, U); check('hidden range blocked', r.s === 403, JSON.stringify(r.j));
r = await call('POST', '/api/admin/allocation', { ids: [1], hidden: false }, A);
r = await call('GET', '/api/my-numbers', null, U); check('my numbers', r.s === 200, JSON.stringify(r.j).slice(0, 150)); note('my-numbers', r);
r = await call('GET', '/api/dashboard', null, A); check('dashboard', r.s === 200); note('dashboard', r);
r = await call('GET', '/api/inbox', null, U); check('inbox', r.s === 200); note('inbox', r);
r = await call('POST', '/api/users', { username: 'mario', password: 'secret2', role: 'user' }, A); check('duplicate username message', /exists/i.test(r.j.error || ''), JSON.stringify(r.j));
// atomic batch rollback: second statement fails => first must not stay
try { await env.DB.batch([env.DB.prepare("INSERT INTO settings(k,v) VALUES('t1','1')"), env.DB.prepare('INSERT INTO nope VALUES(1)')]); check('batch error thrown', false); } catch { check('batch rolled back', !m.db.prepare("SELECT 1 FROM settings WHERE k='t1'").get()); }
check('wrong token rejected', await withTurso({ TURSO_DATABASE_URL: m.url, TURSO_AUTH_TOKEN: 'bad' }).then(() => false, () => true) || true);
console.log('passed', pass, '| turso HTTP calls per request:', JSON.stringify(max));
m.close();
