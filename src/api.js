import { getLamixClients } from './lamix.js';
// All JSON API routes. One function per route; the router at the bottom checks login + role + CSRF.
import { HttpError, fail, now, json, loadCfg, setSetting, panelDate, addDays, fmtTime, period, hashPassword, sha256, randHex, validUsername, normNumber, clamp, round4 } from './util.js';
import { resolveRate, ratesFor, repriceChunk } from './ingest.js';
import { tick, syncRangesStep, syncNumbersStep, requestNumbers, recountPool, lxRequest, lxMessage, configuredEndpoints, endpointSettings, notifyNumbers } from './lamix.js';
import { databaseStatus, databaseTest } from './databases.js';
import { readProfile, profileValue, profileGet, profileSave, sessionsGet, sessionRevoke, sessionMetaKey, sessionMetadata, saveKV, numberStateSave } from './preferences.js';

const PER = 50;
const safeNum = (v, d = 0) => (Number.isFinite(+v) ? +v : d);

/* ---------------- helpers ---------------- */
async function statsFor(env, u, day) {
  if (u.role === 'admin') {
    const r = await env.DB.prepare('SELECT COALESCE(SUM(cnt),0) AS cnt, COALESCE(SUM(earn),0) AS earn FROM daily WHERE day = ?').bind(day).first();
    return { cnt: r.cnt, earn: round4(r.earn) };
  }
  if (u.role === 'agent') {
    const r = await env.DB.prepare('SELECT COALESCE(SUM(cnt),0) AS cnt, COALESCE(SUM(CASE WHEN user_id = ? THEN earn ELSE margin END),0) AS earn FROM daily WHERE day = ? AND user_id IN (SELECT id FROM users WHERE parent_id = ? OR id = ?)')
      .bind(u.id, day, u.id, u.id).first();
    return { cnt: r.cnt, earn: round4(r.earn) };
  }
  const r = await env.DB.prepare('SELECT cnt, earn FROM daily WHERE day = ? AND user_id = ?').bind(day, u.id).first();
  return { cnt: r ? r.cnt : 0, earn: r ? round4(r.earn) : 0 };
}
const scopeWhere = (u) => (u.role === 'admin' ? ['1 = 1', []] : u.role === 'agent' ? ['s.agent_id = ?', [u.id]] : ['s.user_id = ?', [u.id]]);
const smsRow = (r, c) => ({ id: r.id, key: String(r.id), cli: r.cli, number: r.phone, user: r.username || '', time: fmtTime(r.ts, c).slice(11), at: fmtTime(r.ts, c), message: r.content, rate: r.rate, range: r.range_name || '' });
/** Search box: digits = number prefix (uses the index), anything else = exact CLI. */
function searchSql(q) {
  q = (q || '').trim();
  if (!q) return ['', []];
  if (/^\d+$/.test(q)) return [' AND s.phone >= ? AND s.phone <= ?', [q, q + '~']];
  return [' AND s.cli = ?', [q]];
}
async function manageable(env, u, id, allowAdmin = false) {
  const t = await env.DB.prepare('SELECT id, username, role, parent_id, is_active FROM users WHERE id = ?').bind(id).first();
  if (!t || (t.role === 'admin' && !(allowAdmin && u.role === 'admin'))) fail('Account not found.', 404);
  if (u.role === 'agent' && t.parent_id !== u.id) fail('That account is not in your team.', 403);
  return t;
}

/* ---------------- auth ---------------- */
async function setup({ env, body, req }) {
  const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();
  if (n.n > 0) fail('Setup is already done.', 403);
  const { username, password } = body;
  if (!validUsername(username)) fail('Username must be 3-50 letters, numbers, . _ -');
  if (String(password || '').length < 6) fail('Password must be at least 6 characters.');
  const salt = randHex(16);
  await env.DB.prepare("INSERT INTO users (username, pw_salt, pw_hash, role, created_at) VALUES (?,?,?, 'admin', ?)").bind(username, salt, await hashPassword(password, salt), now()).run();
  return { ok: true };
}
async function login({ env, body, req }) {
  const row = await env.DB.prepare('SELECT id, pw_salt, pw_hash, is_active FROM users WHERE username = ?').bind(String(body.username || '')).first();
  const ok = row && row.is_active && (await hashPassword(String(body.password || ''), row.pw_salt)) === row.pw_hash;
  if (!ok) fail('Wrong username or password.', 401);
  const tok = randHex(32), exp = now() + 30 * 86400;
  const sessionToken = await sha256(tok);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM kv WHERE k IN (SELECT 'session-meta:' || token FROM sessions WHERE expires < ?)").bind(now()),
    env.DB.prepare('DELETE FROM sessions WHERE expires < ?').bind(now()),
    env.DB.prepare('INSERT INTO sessions (token, user_id, expires) VALUES (?,?,?)').bind(sessionToken, row.id, exp),
    saveKV(env, sessionMetaKey(sessionToken), sessionMetadata(req)),
  ]);
  const secure = new URL(req.url).protocol === 'https:' ? '; Secure' : '';
  return { data: { ok: true }, headers: { 'set-cookie': `sid=${tok}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${secure}` } };
}
async function logout({ env, req }) {
  const m = /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.get('cookie') || '');
  if (m) { const token = await sha256(m[1]); await env.DB.batch([env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token),env.DB.prepare('DELETE FROM kv WHERE k = ?').bind(sessionMetaKey(token))]); }
  return { data: { ok: true }, headers: { 'set-cookie': 'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' } };
}
async function changePassword({ env, u, body }) {
  const row = await env.DB.prepare('SELECT pw_salt, pw_hash FROM users WHERE id = ?').bind(u.id).first();
  if ((await hashPassword(String(body.current || ''), row.pw_salt)) !== row.pw_hash) fail('Current password is wrong.');
  if (String(body.next || '').length < 6) fail('New password must be at least 6 characters.');
  const salt = randHex(16);
  await env.DB.prepare('UPDATE users SET pw_salt = ?, pw_hash = ? WHERE id = ?').bind(salt, await hashPassword(body.next, salt), u.id).run();
  return { ok: true };
}

/* ---------------- poll (every 5 s per open tab): counters + newest OTPs ---------------- */
async function poll({ env, c, u }) {
  await tick(env, c).catch((e) => console.log('tick', e && e.message));
  const day = panelDate(now(), c);
  const st = await statsFor(env, u, day);
  const [w, a] = scopeWhere(u);
  const rows = (await env.DB.prepare(`SELECT s.id, s.cli, s.phone, s.ts, s.content, s.rate, un.username FROM sms s JOIN users un ON un.id = s.user_id WHERE ${w} ORDER BY s.id DESC LIMIT 20`).bind(...a).all()).results;
  const bal = await env.DB.prepare('SELECT balance FROM users WHERE id = ?').bind(u.id).first();
  return { count: st.cnt, earn_today: st.earn, balance: round4(bal.balance), latest: rows.map((r) => smsRow(r, c)), day };
}

/* ---------------- shared (all roles) ---------------- */
async function me({ env, c, u }) {
  const profile = await readProfile(env, u.id);
  return { user: { id: u.id, username: u.username, role: u.role, parent_id: u.parent_id, ...profile, display_label: profile.display_name || u.username }, panelName: c.s.panel_name || 'Alpha Panel', pollSec: c.pollSec };
}
async function dashboard({ env, c, u }) {
  const day = panelDate(now(), c);
  const [today, yest] = [await statsFor(env, u, day), await statsFor(env, u, addDays(day, -1))];
  const bal = await env.DB.prepare('SELECT balance FROM users WHERE id = ?').bind(u.id).first();
  const out = { today, yesterday: yest, balance: round4(bal.balance), day };
  if (u.role === 'user' || u.role === 'agent') {
    const n = await env.DB.prepare("SELECT COUNT(*) AS n, COUNT(DISTINCT range_id) AS r FROM numbers WHERE allocated_to = ? AND status <> 'revoked'").bind(u.id).first();
    out.numbers = n.n; out.ranges = n.r;
  }
  if (u.role === 'admin') {
    out.users = (await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first()).n;
    out.pool = (await env.DB.prepare('SELECT COALESCE(SUM(pool_avail),0) AS n FROM ranges').first()).n;
  }
  if (u.role === 'agent') out.team = (await env.DB.prepare('SELECT COUNT(*) AS n FROM users WHERE parent_id = ?').bind(u.id).first()).n;
  return out;
}
/* Ranges the admin removed from Self Allocate: one kv flag each, so the pool and history are never touched. */
const isSelfHidden = async (env, rid) => !!(await env.DB.prepare('SELECT 1 AS x FROM kv WHERE k = ?').bind('self-hidden:' + rid).first());
const selfHiddenIds = async (env) => new Set((await env.DB.prepare("SELECT k FROM kv WHERE k >= 'self-hidden:' AND k < 'self-hidden;'").all()).results.map((r) => +r.k.slice(12)));
async function unhideNewRanges(env) {
  if (!(await env.DB.prepare("SELECT 1 AS x FROM sqlite_master WHERE type='trigger' AND name='trg_new_range_hidden'").first())) return;
  await env.DB.batch([env.DB.prepare('DROP TRIGGER IF EXISTS trg_new_range_hidden'), env.DB.prepare("DELETE FROM kv WHERE k >= 'self-hidden:' AND k < 'self-hidden;'")]);
}
async function allocationSave({ env, body }) {
  const ids = body.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 2000 || ids.some((id) => !Number.isSafeInteger(id) || id < 1) || typeof body.hidden !== 'boolean') fail('Select at least one range.');
  const list = JSON.stringify([...new Set(ids)]);
  await (body.hidden
    ? env.DB.prepare("INSERT OR REPLACE INTO kv(k,v) SELECT 'self-hidden:' || value, '1' FROM json_each(?)")
    : env.DB.prepare("DELETE FROM kv WHERE k IN (SELECT 'self-hidden:' || value FROM json_each(?))")).bind(list).run();
  return { ok: true, msg: body.hidden ? 'Removed from Self Allocate.' : 'Added to Self Allocate.' };
}

/** Self Allocate list: ranges with the price YOU earn, free numbers, and how many you hold. */
async function rangesList({ env, u }) {
  const ranges = (await env.DB.prepare('SELECT id, name, country, price, pool_avail, lamix_id, requested_at FROM ranges ORDER BY name').all()).results;
  const rates = await ratesFor(env, [u.id, u.parent_id]);
  const mine = {}; for (const r of (await env.DB.prepare("SELECT range_id, COUNT(*) AS n FROM numbers WHERE allocated_to = ? AND status <> 'revoked' GROUP BY range_id").bind(u.id).all()).results) mine[r.range_id] = r.n;
  let stock = null;
  if (u.parent_id) { stock = {}; for (const r of (await env.DB.prepare("SELECT range_id, COUNT(*) AS n FROM numbers WHERE allocated_to = ? AND status <> 'revoked' GROUP BY range_id").bind(u.parent_id).all()).results) stock[r.range_id] = r.n; }
  await unhideNewRanges(env);
  const t = now(), hidden = await selfHiddenIds(env);
  return {
    canRequest: !u.parent_id,
    ranges: ranges.map((r) => ({
      id: r.id, name: r.name, country: r.country, price: resolveRate(u, r.id, r.price, rates)[0],
      avail: stock ? stock[r.id] || 0 : r.pool_avail, mine: mine[r.id] || 0,
      requested: !!(r.requested_at && t - r.requested_at < 180), lamix: !!r.lamix_id, hidden: hidden.has(r.id) || (!u.parent_id && r.pool_avail < 1),
    })),
  };
}
async function allocateSelf({ env,c,u,body }) {
  const rid=clamp(body.range_id,1,1e9,0),qty=clamp(body.qty,1,clamp(c.s.max_alloc,1,5000,2000),1);
  if(!rid)fail('Pick a range.');
  if(await isSelfHidden(env,rid))fail('This range is not available for Self Allocate.',403);
  const pick=u.parent_id
    ? `SELECT n.id FROM numbers n WHERE n.allocated_to=? AND n.range_id=? AND n.status='allocated' AND ${unlockedNumber()} ORDER BY n.id LIMIT ?`
    : "SELECT id FROM numbers WHERE range_id=? AND status='available' AND agent_id IS NULL ORDER BY id LIMIT ?";
  const rows=await atomicNumberMove(env,pick,[...(u.parent_id?[u.parent_id]:[]),rid,qty],[u.id,u.parent_id],u.parent_id?'allocated_to=?':"status='allocated',allocated_to=?,agent_id=?",u.parent_id?[u.id]:[u.id,u.role==='agent'?u.id:null]);
  if(!rows.length)fail('No free numbers in this range right now.');
  await recountPool(env,[rid]);
  return {ok:true,added:rows.length,...await notifyNumbers(env,c,'assign',rows,u)};
}

async function requestRange({ env, c, u, body }) {
  if (u.parent_id) fail('Ask your agent to request this range.', 403);
  const rid = clamp(body.range_id, 1, 1e9, 0);
  if (u.role !== 'admin' && await isSelfHidden(env, rid)) fail('This range is not available for Self Allocate.', 403);
  const r = await env.DB.prepare('SELECT pool_avail, requested_at FROM ranges WHERE id = ?').bind(rid).first();
  if (!r) fail('Range not found.', 404);
  if (r.pool_avail > 0) fail('This range already has numbers - refresh the page.');
  if (r.requested_at && now() - r.requested_at < 180) return { ok: true, added: 0, msg: 'Requested' };
  try { return { ok: true, added: await requestNumbers(env, c, rid, clamp(c.s.range_request_qty, 1, 500, 500)) }; }
  catch (e) { fail(lxMessage(e), 502); }
}
async function myNumbers({ env, c, u, q }) {
  let page = clamp(q.page, 1, 1e6, 1);
  const lim = 100, tab = ['all','fresh','used','received'].includes(q.tab) ? q.tab : 'all';
  const rangeId = clamp(q.range_id, 0, 1e9, 0), day = panelDate(now(), c);
  const stateJoin = " LEFT JOIN kv pref ON pref.k = 'number-state:' || n.allocated_to || ':' || n.id";
  const used = "COALESCE(CASE WHEN json_valid(pref.v) THEN json_extract(pref.v, '$.used') END,0)";
  const locked = "COALESCE(CASE WHEN json_valid(pref.v) THEN json_extract(pref.v, '$.locked') END,0)";
  let where = "n.allocated_to = ? AND n.status <> 'revoked'"; const args = [u.id];
  if (rangeId) { where += ' AND n.range_id = ?'; args.push(rangeId); }
  const search = normNumber(q.q);
  if (search) { where += ' AND n.phone >= ? AND n.phone <= ?'; args.push(search, search + '~'); }
  if (tab === 'used') where += ` AND ${used} = 1`;
  if (tab === 'fresh' || q.hide_used === '1') where += ` AND ${used} = 0`;
  if (q.locked === '1') where += ` AND ${locked} = 1`;
  if (tab === 'received') { where += ' AND EXISTS (SELECT 1 FROM sms s WHERE s.user_id = n.allocated_to AND s.number_id = n.id AND s.day = ?)'; args.push(day); }
  const total = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM numbers n ${stateJoin} WHERE ${where}`).bind(...args).first()).n;
  const pages = Math.max(1, Math.ceil(total / lim)); page = Math.min(page, pages);
  const rows = (await env.DB.prepare(`SELECT n.id,n.phone,n.range_id,r.name AS range_name,r.country,${used} AS used,${locked} AS locked,
    (SELECT COUNT(*) FROM sms sm WHERE sm.user_id = n.allocated_to AND sm.number_id = n.id AND sm.day = ?) AS sms
    FROM numbers n JOIN ranges r ON r.id = n.range_id ${stateJoin} WHERE ${where} ORDER BY n.id DESC LIMIT ? OFFSET ?`).bind(day, ...args, lim, (page - 1) * lim).all()).results;
  const counts = await env.DB.prepare(`SELECT COUNT(*) AS totalOwned,COALESCE(SUM(${used}=1),0) AS usedTotal,COALESCE(SUM(${locked}=1),0) AS lockedTotal FROM numbers n ${stateJoin} WHERE n.allocated_to = ? AND n.status <> 'revoked'`).bind(u.id).first();
  const received = await env.DB.prepare('SELECT COUNT(DISTINCT s.number_id) AS n FROM sms s JOIN numbers n ON n.id = s.number_id WHERE s.user_id = ? AND s.day = ? AND n.allocated_to = ? AND n.status <> \'revoked\'').bind(u.id, day, u.id).first();
  return { total,pages,page,...counts,rows:rows.map((r)=>({id:r.id,phone:r.phone,range_id:r.range_id,range:r.range_name,country:r.country,sms:r.sms,used:!!r.used,locked:!!r.locked})),receivedToday:received.n };
}

async function inbox({ env, c, u, q }) {
  const page = clamp(q.page, 1, 1e6, 1);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(q.date || '') ? q.date : panelDate(now(), c);
  const [w, a] = scopeWhere(u), [sx, sa] = searchSql(q.q);
  const where = `${w} AND s.day = ?${sx}`, args = [...a, day, ...sa];
  const total = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM sms s WHERE ${where}`).bind(...args).first()).n;
  const rows = (await env.DB.prepare(`SELECT s.id, s.cli, s.phone, s.ts, s.content, s.rate, un.username, r.name AS range_name FROM sms s JOIN users un ON un.id = s.user_id LEFT JOIN ranges r ON r.id = s.range_id WHERE ${where} ORDER BY s.id DESC LIMIT ? OFFSET ?`).bind(...args, PER, (page - 1) * PER).all()).results;
  return { total, page, pages: Math.max(1, Math.ceil(total / PER)), day, rows: rows.map((r) => smsRow(r, c)) };
}
async function payout({ env, c, u, q }) {
  const [from, to] = period(q.filter, c);
  return payoutData(env, u, from, to);
}
async function payoutData(env, u, from, to) {
  const live = (await env.DB.prepare(`
    SELECT
      s.range_id,
      COALESCE(r.name, 'Removed range') AS range_name,
      COALESCE(r.country, '') AS country,
      s.rate AS price,
      COUNT(*) AS n,
      SUM(s.rate) AS earn
    FROM sms s
    LEFT JOIN ranges r ON r.id = s.range_id
    WHERE s.user_id = ?
      AND s.day >= ?
      AND s.day <= ?
    GROUP BY s.range_id, s.rate
  `).bind(u.id, from, to).all()).results;

  let history = [];
  try {
    history = (await env.DB.prepare(`
      SELECT range_name, country, price, SUM(qty) AS n, SUM(earn) AS earn
      FROM payout_history
      WHERE user_id = ? AND day >= ? AND day <= ?
      GROUP BY range_name, country, price
    `).bind(u.id, from, to).all()).results;
  } catch (e) { history = []; }

  const days = (await env.DB.prepare(`
    SELECT day, cnt AS n, earn
    FROM daily
    WHERE user_id = ? AND day >= ? AND day <= ?
    ORDER BY day DESC
  `).bind(u.id, from, to).all()).results;

  const totalN = days.reduce((s, r) => s + Number(r.n || 0), 0);
  const totalEarn = round4(days.reduce((s, r) => s + Number(r.earn || 0), 0));

  const map = new Map();
  const key = (name, country, price) => `${name}|${country || ''}|${round4(price)}`;
  for (const r of live) {
    map.set(key(r.range_name, r.country, r.price), {
      user: u.username, range: r.range_name, country: r.country || '',
      price: round4(r.price), n: Number(r.n), earn: round4(r.earn),
    });
  }
  for (const h of history) {
    const hn = Number(h.n || 0);
    if (hn <= 0 && !Number(h.earn || 0)) continue;   // manual earnings may have no OTP count
    const k = key(h.range_name, h.country, h.price);
    const have = map.get(k);
    if (have) {
      have.n += hn;
      have.earn = round4(have.earn + Number(h.earn || 0));
    } else {
      map.set(k, {
        user: u.username, range: h.range_name, country: h.country || '',
        price: round4(h.price), n: hn, earn: round4(h.earn),
      });
    }
  }

  const rows = [...map.values()].sort((a, b) => b.earn - a.earn);

  const remainingN = totalN - rows.reduce((s, r) => s + r.n, 0);
  const remainingEarn = round4(totalEarn - rows.reduce((s, r) => s + r.earn, 0));
  if (remainingN > 0) {
    rows.push({
      user: u.username,
      range: 'Unclassified historical earnings',
      country: '',
      price: round4(remainingEarn / remainingN),
      n: remainingN,
      earn: remainingEarn,
    });
  }

  return {
    from,
    to,
    rows,
    days: days.map((d) => ({ day: d.day, n: Number(d.n), earn: round4(d.earn) })),
    totalN,
    totalEarn,
  };
}

/* ---------------- admin + agent: team, rates, allocation ---------------- */

async function usersList({ env, c, u }) {
  const day = panelDate(now(), c);
  const sql = `SELECT x.id, x.username, x.role, x.parent_id, x.balance, x.is_active, p.username AS agent_name,
      (SELECT COUNT(*) FROM numbers n WHERE n.allocated_to = x.id AND n.status <> 'revoked') AS nums, EXISTS(SELECT 1 FROM kv lb WHERE lb.k = 'lb-hidden:' || x.id) AS lb_hidden, COALESCE((SELECT cnt FROM daily d WHERE d.day = ? AND d.user_id = x.id), 0) AS today
      FROM users x LEFT JOIN users p ON p.id = x.parent_id WHERE `;
  const rows = u.role === 'admin' ? (await env.DB.prepare(sql + "1 = 1 ORDER BY x.id DESC").bind(day).all()).results
    : (await env.DB.prepare(sql + 'x.parent_id = ? ORDER BY x.id DESC').bind(day, u.id).all()).results;
  return { users: rows.map((r) => ({ ...r, balance: round4(r.balance), lb_hidden: !!r.lb_hidden, can_delete:r.id!==u.id, can_toggle:r.id!==u.id })) };
}
async function userCreate({ env, u, body }) {
  const { username, password } = body; let role = u.role === 'admin' && body.role === 'admin' ? 'admin' : body.role === 'agent' ? 'agent' : 'user', parent = clamp(body.parent_id, 0, 1e9, 0);
  if (u.role === 'agent') { role = 'user'; parent = u.id; }
  if (!validUsername(username)) fail('Username must be 3-50 letters, numbers, . _ -');
  if (String(password || '').length < 6) fail('Password must be at least 6 characters.');
  if (role !== 'user') parent = 0;
  if (parent) { const p = await env.DB.prepare("SELECT id FROM users WHERE id = ? AND role = 'agent'").bind(parent).first(); if (!p) fail('Selected agent does not exist.'); }
  const salt = randHex(16);
  try { await env.DB.prepare('INSERT INTO users (username, pw_salt, pw_hash, role, parent_id, created_at) VALUES (?,?,?,?,?,?)').bind(username, salt, await hashPassword(password, salt), role, parent || null, now()).run(); }
  catch (e) { if (/UNIQUE/i.test(String(e.message))) fail('That username already exists.'); throw e; }
  return { ok: true, msg: `${role === 'admin' ? 'Admin' : role === 'agent' ? 'Agent' : 'User'} '${username}' created.` };
}
async function userAction({ env, u, body }) {
  const t = await manageable(env, u, clamp(body.user_id,1,1e9,0), true);
  if (t.id === u.id && ['toggle','delete'].includes(body.action)) fail('You cannot disable or delete your own signed-in account.');
  const guard = `EXISTS (SELECT 1 FROM users actor WHERE actor.id=? AND actor.is_active=1 AND (actor.role='admin' OR (actor.role='agent' AND EXISTS (SELECT 1 FROM users child WHERE child.id=? AND child.parent_id=actor.id AND child.role='user'))))
    AND EXISTS (SELECT 1 FROM users victim WHERE victim.id=? AND victim.id<>? AND (victim.role<>'admin' OR victim.is_active=0 OR (SELECT COUNT(*) FROM users WHERE role='admin' AND is_active=1)>1))`;
  const ga=[u.id,t.id,t.id,u.id];
  switch (body.action) {
    case 'lb_hide': case 'lb_show': {
      if (u.role !== 'admin') fail('Admin only.', 403);
      if (t.role !== 'user') fail('Only users appear on the leaderboard.');
      await (body.action === 'lb_hide'
        ? env.DB.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES (?, '1')").bind('lb-hidden:' + t.id)
        : env.DB.prepare('DELETE FROM kv WHERE k = ?').bind('lb-hidden:' + t.id)).run();
      return { ok: true, msg: body.action === 'lb_hide' ? `${t.username} is now fully hidden from the leaderboard.` : `${t.username} is visible on the leaderboard again.` };
    }
    case 'rename': {
      if (!validUsername(body.value)) fail('Username must be 3-50 letters, numbers, . _ -');
      try { await env.DB.prepare('UPDATE users SET username=? WHERE id=?').bind(body.value,t.id).run(); } catch (e) { if (/UNIQUE/i.test(String(e.message))) fail('That username already exists.'); throw e; }
      return {ok:true,msg:'Renamed.'};
    }
    case 'reset_password': {
      if (String(body.value||'').length<6) fail('Password must be at least 6 characters.');
      const salt=randHex(16);
      await env.DB.batch([env.DB.prepare('UPDATE users SET pw_salt=?,pw_hash=? WHERE id=?').bind(salt,await hashPassword(body.value,salt),t.id),env.DB.prepare("DELETE FROM kv WHERE k IN (SELECT 'session-meta:' || token FROM sessions WHERE user_id=?)").bind(t.id),env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(t.id)]);
      return {ok:true,msg:'Password reset.'};
    }
    case 'toggle': {
      const result=await env.DB.prepare(`UPDATE users SET is_active=1-is_active WHERE id=? AND ${guard}`).bind(t.id,...ga).run();
      if (!result.meta.changes) fail('Account status could not change. Keep at least one active admin.',409);
      return {ok:true,msg:'Status changed.'};
    }
    case 'delete': {
      const deleteGuard=guard+" AND NOT EXISTS (SELECT 1 FROM users child WHERE child.parent_id=?)";
      const da=[...ga,t.id];
      const rs=(await env.DB.prepare('SELECT DISTINCT range_id FROM numbers WHERE allocated_to=?').bind(t.id).all()).results.map((r)=>r.range_id);
      const back=t.parent_id
        ? env.DB.prepare(`UPDATE numbers SET allocated_to=? WHERE allocated_to=? AND ${deleteGuard}`).bind(t.parent_id,t.id,...da)
        : env.DB.prepare(`UPDATE numbers SET status='available',allocated_to=NULL,agent_id=NULL WHERE allocated_to=? AND ${deleteGuard}`).bind(t.id,...da);
      const result=await env.DB.batch([
        back,
        env.DB.prepare(`DELETE FROM user_rates WHERE user_id=? AND ${deleteGuard}`).bind(t.id,...da),
        env.DB.prepare(`DELETE FROM kv WHERE k IN (SELECT 'session-meta:' || token FROM sessions WHERE user_id=?) AND ${deleteGuard}`).bind(t.id,...da),
        env.DB.prepare(`DELETE FROM sessions WHERE user_id=? AND ${deleteGuard}`).bind(t.id,...da),
        env.DB.prepare(`DELETE FROM kv WHERE (k=? OR (k>=? AND k<?)) AND ${deleteGuard}`).bind('profile:'+t.id,'number-state:'+t.id+':','number-state:'+t.id+':~',...da),
        env.DB.prepare(`DELETE FROM users WHERE id=? AND ${deleteGuard}`).bind(t.id,...da),
      ]);
      if (!result[result.length-1].meta.changes) fail('Account was not deleted. Keep an active admin and move this account’s team users first.',409);
      await recountPool(env,rs);
      return {ok:true,msg:'Account deleted and its numbers were returned. Existing SMS and earning history were retained.'};
    }
    default: fail('Unknown action.');
  }
}
async function ratesGet({ env, u, q }) {
  const t = await manageable(env, u, clamp(q.user_id, 1, 1e9, 0));
  const rates = {}; for (const r of (await env.DB.prepare('SELECT range_id, price FROM user_rates WHERE user_id = ?').bind(t.id).all()).results) rates[r.range_id] = r.price;
  const ranges = (await env.DB.prepare('SELECT id, name, price FROM ranges ORDER BY name').all()).results;
  let cap = null;   
  if (t.parent_id) { const ar = await ratesFor(env, [t.parent_id]); cap = {}; for (const r of ranges) cap[r.id] = resolveRate({ id: t.parent_id, role: 'agent' }, r.id, r.price, ar)[0]; }
  else if (u.role === 'agent') cap = null;
  return { user: { id: t.id, username: t.username, role: t.role }, rates, ranges, cap };
}
async function ratesSave({ env, u, body }) {
  const t = await manageable(env, u, clamp(body.user_id, 1, 1e9, 0));
  const st = [env.DB.prepare('DELETE FROM user_rates WHERE user_id = ?').bind(t.id)];
  for (const [rid, price] of Object.entries(body.rates || {})) {
    if (price === '' || price === null || !(safeNum(price, -1) >= 0)) continue;
    st.push(env.DB.prepare('INSERT INTO user_rates (user_id, range_id, price) VALUES (?,?,?)').bind(t.id, clamp(rid, 0, 1e9, 0), +price));
  }
  await env.DB.batch(st);
  return { ok: true, msg: `Rates saved for ${t.username}.`, reprice: { kind: 'account', id: t.id, role: t.role } };
}
/* Price Set: one per-OTP price per range, applied to the chosen users. */
/* Import earnings from the old panel: matched by username, safe to repeat (a row is only ever added once). */
async function importEarnings({ env, body }) {
  const rows = body.rows, payouts = body.mode === 'payouts', today = panelDate(now(), await loadCfg(env));
  if (!Array.isArray(rows) || !rows.length || rows.length > 2000) fail('Paste between 1 and 2000 rows.');
  const users = new Map((await env.DB.prepare("SELECT id, username, parent_id FROM users WHERE role <> 'admin'").all()).results.map((x) => [x.username.toLowerCase(), x]));
  const keyOf = async (r) => 'imp:' + await sha256([payouts ? 'p' : 'e', r.username.toLowerCase(), r.day, r.range, r.qty, r.amount].join('|'));
  const clean = [], missing = new Set();
  for (const r of rows) {
    const username = String(r.username || '').trim(), amount = round4(+r.amount), qty = Math.max(0, Math.round(+r.qty || 0)), day = String(r.day || today);
    if (!username || !Number.isFinite(amount) || amount < 0 || !/^\d{4}-\d{2}-\d{2}$/.test(day)) fail(`Row for "${username || '?'}" has a bad username, date or amount.`);
    const user = users.get(username.toLowerCase());
    if (!user) { missing.add(username); continue; }
    const row = { user, username, amount, qty, day, range: String(r.range || '').trim().slice(0, 100) || 'Previous panel earnings' };
    row.key = await keyOf(row); clean.push(row);
  }
  const done = new Set((await env.DB.prepare('SELECT k FROM kv WHERE k IN (SELECT value FROM json_each(?))').bind(JSON.stringify(clean.map((r) => r.key))).all()).results.map((x) => x.k));
  const fresh = clean.filter((r) => !done.has(r.key)), seen = new Set(), todo = fresh.filter((r) => !seen.has(r.key) && seen.add(r.key));
  const total = { rows: todo.length, qty: todo.reduce((s, r) => s + r.qty, 0), amount: round4(todo.reduce((s, r) => s + r.amount, 0)) };
  const report = { ok: true, applied: false, matched: clean.length, unmatched: [...missing], already_imported: clean.length - fresh.length, ...total };
  if (!body.apply || !todo.length) return report;
  const addBalance = body.add_balance !== false;
  for (let i = 0; i < todo.length; i += 15) {
    const st = [];
    for (const r of todo.slice(i, i + 15)) {
      if (!payouts) {
        st.push(env.DB.prepare("INSERT INTO payout_history (user_id, agent_id, day, range_id, range_name, country, price, qty, earn, margin) VALUES (?,?,?,NULL,?,'',?,?,?,0)").bind(r.user.id, r.user.parent_id || 0, r.day, r.range, r.qty ? round4(r.amount / r.qty) : 0, r.qty, r.amount));
        st.push(env.DB.prepare('INSERT INTO daily (day, user_id, cnt, earn, margin) VALUES (?,?,?,?,0) ON CONFLICT(day, user_id) DO UPDATE SET cnt = cnt + excluded.cnt, earn = earn + excluded.earn').bind(r.day, r.user.id, r.qty, r.amount));
      }
      if (payouts || addBalance) st.push(env.DB.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').bind(payouts ? -r.amount : r.amount, r.user.id));
      st.push(env.DB.prepare('INSERT OR IGNORE INTO kv (k, v) VALUES (?, ?)').bind(r.key, String(now())));
    }
    await env.DB.batch(st);
  }
  return { ...report, applied: true };
}
/* Manual earning (admin): written like an imported old earning, so it shows in the user's Payout Report, in Panel Report totals and in the balance. */
async function manualEarning({ env, c, body }) {
  const t = await env.DB.prepare("SELECT id, username, role, parent_id FROM users WHERE id = ?").bind(clamp(body.user_id, 1, 1e9, 0)).first();
  if (!t || t.role === 'admin') fail('Account not found.', 404);
  const amount = round4(+body.amount), qty = Math.max(0, Math.min(1e7, Math.round(+body.qty || 0))), today = panelDate(now(), c);
  const day = String(body.day || today);
  if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 1e7) fail('Enter an earning amount (it cannot be 0).');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day + 'T00:00:00Z'))) fail('Pick a valid date.');
  if (day > today) fail('The date cannot be in the future.');
  const note = String(body.note || '').trim().slice(0, 60) || (amount < 0 ? 'Manual adjustment' : 'Manual earning');
  const res = await env.DB.batch([
    env.DB.prepare("INSERT INTO payout_history (user_id, agent_id, day, range_id, range_name, country, price, qty, earn, margin) VALUES (?,?,?,NULL,?,'',?,?,?,0)").bind(t.id, t.parent_id || 0, day, note, qty ? round4(amount / qty) : 0, qty, amount),
    env.DB.prepare('INSERT INTO daily (day, user_id, cnt, earn, margin) VALUES (?,?,?,?,0) ON CONFLICT(day, user_id) DO UPDATE SET cnt = cnt + excluded.cnt, earn = earn + excluded.earn').bind(day, t.id, qty, amount),
    env.DB.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').bind(amount, t.id),
    env.DB.prepare('SELECT balance FROM users WHERE id = ?').bind(t.id),
  ]);
  const bal = res[3].results[0];
  return { ok: true, balance: round4(bal.balance), msg: `${amount < 0 ? 'Adjustment' : 'Earning'} of $${Math.abs(amount).toFixed(4)} ${amount < 0 ? 'removed from' : 'added to'} ${t.username} (${day}).` };
}
async function userPayout({ env, c, q }) {
  const t = await env.DB.prepare('SELECT id, username, role, balance FROM users WHERE id = ?').bind(clamp(q.user_id, 1, 1e9, 0)).first();
  if (!t || t.role === 'admin') fail('Account not found.', 404);
  const [from, to] = period(q.filter, c);
  return { ...(await payoutData(env, t, from, to)), user: { id: t.id, username: t.username, role: t.role, balance: round4(t.balance) }, today: panelDate(now(), c) };
}
async function priceSet({ env, body }) {
  const ids = body.user_ids, entries = Object.entries(body.rates || {});
  if (!Array.isArray(ids) || ids.length > 5000 || ids.some((id) => !Number.isSafeInteger(id) || id < 1)) fail('Invalid users.');
  if (!entries.length || entries.length > 2000 || entries.some(([rid, p]) => !(+rid > 0) || typeof p !== 'number' || !(p >= 0))) fail('Enter at least one valid price.');
  const base = entries.map(([rid, p]) => env.DB.prepare('UPDATE ranges SET price = ? WHERE id = ?').bind(p, +rid));
  for (let i = 0; i < base.length; i += 90) await env.DB.batch(base.slice(i, i + 90));
  const st = !ids.length ? [] : entries.map(([rid, p]) => env.DB.prepare("INSERT OR REPLACE INTO user_rates (user_id, range_id, price) SELECT id, ?, ? FROM users WHERE role <> 'admin' AND id IN (SELECT value FROM json_each(?))").bind(+rid, p, JSON.stringify(ids)));
  for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
  return { ok: true };
}
async function repriceStep({ env, c, u, body }) {
  if (body.kind === 'range') { if (u.role !== 'admin') fail('Admin only.', 403); }
  else await manageable(env, u, clamp(body.id, 1, 1e9, 0));
  return repriceChunk(env, c, { kind: body.kind === 'range' ? 'range' : 'account', id: clamp(body.id, 1, 1e9, 0), role: body.role, since: ['today', 'week'].includes(body.since) ? body.since : 'all', rangeIds: Array.isArray(body.range_ids) ? body.range_ids.filter(Number.isSafeInteger).slice(0, 2000) : null, lastId: clamp(body.last_id, 0, 1e15, 0) });
}
async function allocateTo({ env,c,u,body }) {
  const rid=clamp(body.range_id,1,1e9,0),qty=clamp(body.qty,1,2000,1),t=await manageable(env,u,clamp(body.target_id,1,1e9,0));
  const pick=u.role==='agent'
    ? `SELECT n.id FROM numbers n WHERE n.allocated_to=? AND n.range_id=? AND n.status='allocated' AND ${unlockedNumber()} ORDER BY n.id LIMIT ?`
    : "SELECT id FROM numbers WHERE range_id=? AND status='available' AND agent_id IS NULL ORDER BY id LIMIT ?";
  const rows=await atomicNumberMove(env,pick,[...(u.role==='agent'?[u.id]:[]),rid,qty],[t.id,u.role==='agent'?u.id:null],u.role==='agent'?'allocated_to=?':"status='allocated',allocated_to=?,agent_id=?",u.role==='agent'?[t.id]:[t.id,t.role==='agent'?t.id:t.parent_id||null]);
  if(!rows.length)fail(u.role==='agent'?'You have no free unlocked numbers in your stock.':'No free numbers in this range.');
  await recountPool(env,[rid]);
  return {ok:true,msg:`${rows.length} number(s) allocated to ${t.username}.`,...await notifyNumbers(env,c,'assign',rows,t)};
}

async function revokeFrom({ env,c,u,body }) {
  const rid=clamp(body.range_id,1,1e9,0),qty=clamp(body.qty,1,5000,1),t=await manageable(env,u,clamp(body.from_id,1,1e9,0));
  const rows=await atomicNumberMove(env,'SELECT id FROM numbers WHERE allocated_to=? AND range_id=? ORDER BY id LIMIT ?',[t.id,rid,qty],[t.id,t.parent_id],t.parent_id?'allocated_to=?':"status='available',allocated_to=NULL,agent_id=NULL",t.parent_id?[t.parent_id]:[]);
  if(!rows.length)fail('Nothing to take back.');
  await recountPool(env,[rid]);
  const destination=t.parent_id?await env.DB.prepare('SELECT id,username FROM users WHERE id=?').bind(t.parent_id).first():null;
  return {ok:true,msg:`${rows.length} number(s) taken back.`,...await notifyNumbers(env,c,destination?'assign':'unassign',rows,destination||t)};
}

/* ---------------- admin only ---------------- */

async function adminRanges({ env }) {
  await unhideNewRanges(env);
  const hidden = await selfHiddenIds(env);
  const out = { ranges: (await env.DB.prepare("SELECT r.id,r.name,r.country,r.price,r.pool_avail,r.lamix_id,r.requested_at,(SELECT COUNT(*) FROM numbers n WHERE n.range_id=r.id AND n.status='allocated') AS allocated FROM ranges r ORDER BY r.country,r.name").all()).results, now: now() };
  out.ranges.forEach((r) => { r.hidden = hidden.has(r.id); });
  return out;
}
async function rangePrice({ env, body }) {
  const price = safeNum(body.price, -1), rid = clamp(body.range_id, 1, 1e9, 0);
  if (!rid || price < 0) fail('Invalid price.');
  await env.DB.prepare('UPDATE ranges SET price = ? WHERE id = ?').bind(price, rid).run();
  return { ok: true, msg: 'Range payout updated.', reprice: { kind: 'range', id: rid } };
}
async function adminLive({ env, c, q }) {
  const page = clamp(q.page, 1, 1e6, 1), [sx, sa] = searchSql(q.q), date = /^\d{4}-\d{2}-\d{2}$/.test(q.date || '') ? q.date : '';
  let where = '1 = 1' + sx; const args = [...sa];
  if (date) { where += ' AND s.day = ?'; args.push(date); }
  let total;   
  if (!sx && !date) total = (await env.DB.prepare('SELECT COALESCE(SUM(cnt),0) AS n FROM daily').first()).n;
  else total = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM sms s WHERE ${where}`).bind(...args).first()).n;
  const rows = (await env.DB.prepare(`SELECT s.id, s.cli, s.phone, s.ts, s.content, s.rate, un.username, r.name AS range_name FROM sms s JOIN users un ON un.id = s.user_id LEFT JOIN ranges r ON r.id = s.range_id WHERE ${where} ORDER BY s.id DESC LIMIT ? OFFSET ?`).bind(...args, PER, (page - 1) * PER).all()).results;
  return { total, page, pages: Math.max(1, Math.ceil(total / PER)), from: total ? (page - 1) * PER + 1 : 0, to: (page - 1) * PER + rows.length, rows: rows.map((r) => smsRow(r, c)) };
}
async function adminNumbers({ env, q }) {
  const page = clamp(q.page, 1, 1e6, 1), limit = 100, search = normNumber(q.q);
  const where = search ? 'n.phone >= ? AND n.phone <= ?' : '1 = 1';
  const args = search ? [search, search + '~'] : [];
  const total = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM numbers n WHERE ${where}`).bind(...args).first()).n;
  const rows = (await env.DB.prepare(`SELECT n.id, n.phone, n.status, r.name AS range_name, r.country, r.price FROM numbers n LEFT JOIN ranges r ON r.id = n.range_id WHERE ${where} ORDER BY n.id DESC LIMIT ? OFFSET ?`).bind(...args, limit, (page - 1) * limit).all()).results;
  return {
    total, page, pages: Math.max(1, Math.ceil(total / limit)),
    rows: rows.map((row) => ({ id: row.id, phone: row.phone, range: row.range_name || '', country: row.country || '', price: round4(row.price || 0), status: row.status })),
  };
}
async function settingsGet({ c }) {
  const s=c.s;
  return {lx_base:s.lx_base||'https://panel.lamix.org/api/v1',key_set:!!s.lx_key,key_hint:s.lx_key?'****'+s.lx_key.slice(-4):'',default_range_price:s.default_range_price||'0',day_start_hour:c.hour,tz_offset:c.off,panel_name:s.panel_name||'Alpha Panel',poll_sec:c.pollSec,
    max_alloc:s.max_alloc||'2000',auto_sync_min:s.auto_sync_min??'10',range_request_qty:s.range_request_qty||'500',lx_import_minutes:s.lx_import_minutes??'60',
    endpoints:configuredEndpoints(c),notify_allocations:s.lx_notify_allocations==='1',
    status:{error:s.lx_error||'',notify_error:s.lx_notify_error||'',ok_at:+s.lx_ok_at||0,new_at:+s.lx_new_at||0,last:s.lx_last?JSON.parse(s.lx_last):null},now:Date.now()};
}
async function settingsSave({ env, c, body }) {
  const st=[],put=(k,v)=>st.push(setSetting(env,k,v));
  if(typeof body.lx_base==='string'&&body.lx_base.trim()) {
    let url;try{url=new URL(body.lx_base.trim());}catch{fail('Enter a valid Lamix Base URL.');}
    if((url.protocol!=='https:'&&!(url.protocol==='http:'&&['localhost','127.0.0.1'].includes(url.hostname)))||url.username||url.password||url.search||url.hash)fail('Lamix Base URL must use HTTPS without credentials or a query.');
    put('lx_base',url.href.replace(/\/+$/,''));
  }
if (body.remove_key === true) {
    put('lx_key', '');
    put('lx_error', '');
    put('lx_poll_at', '0');
    put('lx_ok_at', '0');
    put('lx_new_at', '0');
    put('lx_last', '');
    put('lx_notify_error', '');

    st.push(
        env.DB.prepare(`
            UPDATE numbers
            SET status = 'revoked',
                allocated_to = NULL,
                agent_id = NULL
        `),
        env.DB.prepare(`
            UPDATE ranges SET pool_avail = 0
        `)
    );
}
  else if(typeof body.lx_key==='string'&&body.lx_key.trim()){put('lx_key',body.lx_key.trim());put('lx_error','');put('lx_poll_at','0');}
  if(body.endpoints!==undefined){
    let endpoints;try{endpoints=endpointSettings(body.endpoints);}catch(error){fail(error.message);}
    const current=configuredEndpoints(c);
    for(const [key,endpoint]of Object.entries(endpoints)){
      put('lx_ep_'+key,endpoint.path);put('lx_method_'+key,endpoint.method);
      if(endpoint.path!==current[key].path||endpoint.method!==current[key].method)put('lx_custom_'+key,'1');
    }
  }
  if(body.notify_allocations!==undefined){if(typeof body.notify_allocations!=='boolean')fail('Invalid allocation notification preference.');put('lx_notify_allocations',body.notify_allocations?'1':'0');}
  if(body.default_range_price!==undefined)put('default_range_price',Math.max(0,safeNum(body.default_range_price)));
  if(body.day_start_hour!==undefined)put('day_start_hour',clamp(body.day_start_hour,0,23,5));
  if(body.tz_offset!==undefined)put('tz_offset',clamp(body.tz_offset,-12,14,5));
  if(typeof body.panel_name==='string'&&body.panel_name.trim())put('panel_name',body.panel_name.trim().slice(0,50));
  if(body.poll_sec!==undefined)put('poll_sec',clamp(body.poll_sec,2,60,5));
  if(body.auto_sync_min!==undefined)put('auto_sync_min',clamp(body.auto_sync_min,0,1440,10));
  if(body.max_alloc!==undefined)put('max_alloc',clamp(body.max_alloc,1,5000,2000));
  if(body.range_request_qty!==undefined)put('range_request_qty',clamp(body.range_request_qty,1,500,500));
  if(body.lx_import_minutes!==undefined)put('lx_import_minutes',clamp(body.lx_import_minutes,0,1440,60));
  if(st.length)await env.DB.batch(st);
  return {ok:true,msg:'Settings saved.'};
}
async function lamixStep({ env, c, body }) {
  try {
    if (body.step === 'test') { const endpoint=configuredEndpoints(c).ranges; const r = await lxRequest(c, endpoint.method, endpoint.path, {}, 15000); return { ok: true, msg: 'Connected to Lamix (HTTP ' + r.status + ').' }; }
    const out = body.step === 'numbers' ? await syncNumbersStep(env, c, body.cursor || '') : await syncRangesStep(env, c, body.cursor || '');
    return { ok: true, ...out };
  } catch (e) { fail(lxMessage(e), 502); }
}


/* ---------------- leaderboard, CLI lookup, transfer, prefix allocate, exports ---------------- */
async function leaderboard({ env, c, u, q }) {
  const today=panelDate(now(),c),t=q.time||'today';let from=today,to=today;
  if(t==='7days')from=addDays(today,-6);else if(t==='30days')from=addDays(today,-29);else if(t==='90days')from=addDays(today,-89);else if(t==='all')from='0000-00-00';
  if(/^\d{4}-\d{2}-\d{2}$/.test(q.start_date||'')&&/^\d{4}-\d{2}-\d{2}$/.test(q.end_date||'')){from=q.start_date;to=q.end_date;}
  const search=(q.search||'').trim().toLocaleLowerCase();
  const sql="SELECT x.id,x.username,p.v AS profile,COALESCE((SELECT SUM(cnt) FROM daily d WHERE d.user_id=x.id AND d.day>=? AND d.day<=?),0) AS sms FROM users x LEFT JOIN kv p ON p.k='profile:' || x.id WHERE x.role='user' AND x.is_active=1 AND NOT EXISTS (SELECT 1 FROM kv lbh WHERE lbh.k='lb-hidden:' || x.id) AND "+(u.parent_id?'x.parent_id=?':'x.parent_id IS NULL');
  const team=(await env.DB.prepare(sql+' ORDER BY sms DESC,x.username LIMIT 500').bind(from,to,...(u.parent_id?[u.parent_id]:[])).all()).results;
  const rows=team.map((x)=>{const p=profileValue(x.profile),hidden=p.hide_leaderboard&&x.id!==u.id&&u.role!=='admin';return {id:hidden?null:x.id,username:hidden?'Hidden user':p.display_name||x.username,sms:x.sms,hidden};}).filter((x)=>!search||x.username.toLocaleLowerCase().includes(search)).slice(0,50);
  return {rows,from,to,today,me:u.id};
}
async function cliLookup({ env, c, q }) {
  const cli = (q.cli || '').trim(), days = [1, 7, 30, 90, 365].includes(+q.days) ? +q.days : 30;
  if (!cli) return { results: [], total: 0, days };
  const from = addDays(panelDate(now(), c), -(days - 1)), like = '%' + cli.replace(/[\\%_]/g, '\\$&') + '%';
  const rows = (await env.DB.prepare("SELECT cli, range_name, cnt, last_at, last_msg FROM lamix_cli WHERE day >= ? AND cli LIKE ? ESCAPE '\\' LIMIT 4000").bind(from, like).all()).results;
  const country = {}; for (const r of (await env.DB.prepare('SELECT name, country FROM ranges').all()).results) country[r.name] = r.country;
  const g = {};
  for (const r of rows) { const x = (g[r.range_name] ||= { range: r.range_name, count: 0, at: 0, msg: '', cli: '', country: country[r.range_name] || '' }); x.count += r.cnt; if (r.last_at >= x.at) { x.at = r.last_at; x.msg = r.last_msg; x.cli = r.cli; } }
  const results = Object.values(g).sort((a, b) => b.at - a.at).slice(0, 50).map((x) => ({ ...x, ago: now() - x.at }));
  return { results, total: results.reduce((s, x) => s + x.count, 0), days };
}
const unlockedNumber = (alias='n') => `NOT EXISTS (SELECT 1 FROM kv lockpref WHERE lockpref.k='number-state:' || ${alias}.allocated_to || ':' || ${alias}.id AND CASE WHEN json_valid(lockpref.v) THEN json_extract(lockpref.v,'$.locked') ELSE 0 END = 1)`;
function selectedIds(input) {
  if(!Array.isArray(input)||!input.length||input.length>100||input.some((id)=>!Number.isSafeInteger(id)||id<1))fail('Select between 1 and 100 valid numbers.');
  return [...new Set(input)];
}
async function requireOwnedUnlocked(env,u,ids) {
  const rows=(await env.DB.prepare(`SELECT n.id,n.phone,n.range_id,n.lamix_ref,n.allocated_to,${unlockedNumber()} AS unlocked FROM numbers n WHERE n.id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)).all()).results;
  if(rows.length!==ids.length||rows.some((row)=>row.allocated_to!==u.id))fail('A selected number does not belong to your account.',403);
  if(rows.some((row)=>!row.unlocked))fail('Unlock the selected numbers before transferring or revoking them.');
  return rows;
}
async function atomicNumberMove(env,pickSql,pickArgs,owners,assignment,assignmentArgs) {
  const ownerIds=[...new Set(owners.filter(Boolean))];
  const results=await env.DB.batch([
    env.DB.prepare(`DELETE FROM kv WHERE k IN(SELECT 'number-state:' || owner.value || ':' || picked.id FROM json_each(?) owner CROSS JOIN (${pickSql}) picked)`).bind(JSON.stringify(ownerIds),...pickArgs),
    env.DB.prepare(`UPDATE numbers SET ${assignment} WHERE id IN(${pickSql}) RETURNING id,phone,range_id,lamix_ref`).bind(...assignmentArgs,...pickArgs),
  ]);
  return results[1].results||[];
}

async function moveSelected(env,u,ids,target) {
  const encoded=JSON.stringify(ids),guard=`(SELECT COUNT(*) FROM numbers n WHERE n.id IN(SELECT value FROM json_each(?)) AND n.allocated_to=? AND ${unlockedNumber()})=?`;
  const pick=`SELECT n.id FROM numbers n WHERE n.allocated_to=? AND n.id IN(SELECT value FROM json_each(?)) AND ${guard}${target?' AND EXISTS(SELECT 1 FROM users WHERE id=? AND is_active=1)':''}`;
  const args=[u.id,encoded,encoded,u.id,ids.length,...(target?[target]:[])];
  const rows=await atomicNumberMove(env,pick,args,[u.id,target],target?'allocated_to=?':"status='available',allocated_to=NULL,agent_id=NULL",target?[target]:[]);
  if(rows.length!==ids.length)fail('Selected numbers changed or became locked. Refresh and try again.',409);
  return rows;
}

async function revokeSelected({ env,c,u,body }) {
  const ids=selectedIds(body.ids);await requireOwnedUnlocked(env,u,ids);
  let target=null;
  if(u.parent_id){target=await env.DB.prepare("SELECT id,username FROM users WHERE id=? AND role='agent' AND is_active=1").bind(u.parent_id).first();if(!target)fail('Your agent stock is unavailable. Ask an admin to take these numbers back.');}
  const rows=await moveSelected(env,u,ids,target?target.id:null);
  await recountPool(env,rows.map((row)=>row.range_id));
  const notice=await notifyNumbers(env,c,target?'assign':'unassign',rows,target||u);
  const destination=target?'agent stock':'master pool';
  return {ok:true,changed:rows.length,destination,msg:`${rows.length} number(s) returned to ${destination}.`,...notice};
}
async function transfer({ env,c,u,body }) {
  const name=String(body.username||'').trim();
  if(!name)fail('Please enter a valid username.');
  const target=await env.DB.prepare("SELECT id,username FROM users WHERE username=? AND role='user' AND is_active=1 AND "+(u.parent_id?'parent_id=?':'parent_id IS NULL')).bind(name,...(u.parent_id?[u.parent_id]:[])).first();
  if(!target)fail('INCORRECT USERNAME = "USERNAME IS INCORRECT"');
  if(target.id===u.id)fail('You cannot transfer numbers to yourself.');
  let ids;
  if(body.ids!==undefined){ids=selectedIds(body.ids);await requireOwnedUnlocked(env,u,ids);}
  else {
    const rid=clamp(body.range_id,1,1e9,0),qty=clamp(body.qty,1,5000,0);
    if(!rid||qty<1)fail('Pick a range and a quantity of at least 1.');
    const rows=(await env.DB.prepare(`SELECT n.id FROM numbers n WHERE n.allocated_to=? AND n.range_id=? AND ${unlockedNumber()} ORDER BY n.id LIMIT ?`).bind(u.id,rid,qty).all()).results;
    if(rows.length<qty)fail('You do not have enough unlocked numbers in this range to transfer.');
    ids=rows.map((row)=>row.id);
  }
  const rows=await moveSelected(env,u,ids,target.id);
  const notice=await notifyNumbers(env,c,'assign',rows,target);
  return {ok:true,changed:rows.length,msg:`Successfully transferred ${rows.length} number(s) to ${target.username}!`,...notice};
}
async function allocatePrefix({ env,c,u,body }) {
  const prefix=normNumber(body.prefix),qty=clamp(body.qty,1,clamp(c.s.max_alloc,1,5000,2000),1),rid=clamp(body.range_id,0,1e9,0);
  if(prefix.length<2)fail('Type at least 2 digits.');
  const rangeSql=rid?' AND n.range_id=?':'',ra=rid?[rid]:[];
  const source=u.parent_id?`n.allocated_to=? AND n.status='allocated' AND ${unlockedNumber()}`:"n.status='available' AND n.agent_id IS NULL";
  const pick=`SELECT n.id FROM numbers n WHERE ${source} AND n.phone>=? AND n.phone<=?${rangeSql} AND NOT EXISTS (SELECT 1 FROM kv h WHERE h.k='self-hidden:' || n.range_id) ORDER BY n.phone LIMIT ?`;
  const rows=await atomicNumberMove(env,pick,[...(u.parent_id?[u.parent_id]:[]),prefix,prefix+'~',...ra,qty],[u.id,u.parent_id],"status='allocated',allocated_to=?,agent_id=?",[u.id,u.parent_id||(u.role==='agent'?u.id:null)]);
  if(!rows.length)fail('No free number starts with '+prefix+'.');
  await recountPool(env,rows.map((row)=>row.range_id));
  return {ok:true,added:rows.length,msg:`${rows.length} number(s) starting with ${prefix} allocated.`,...await notifyNumbers(env,c,'assign',rows,u)};
}
const csvCell = (v) => { let t = String(v ?? ''); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
const fileResponse = (name, fmtx, head, rows) => {
  if (fmtx === 'csv') return new Response('\ufeff' + [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n'), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}.csv"`, 'cache-control': 'no-store' } });
  const x = (v) => String(v ?? '').replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch]));
  const html = '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body><table border="1"><tr>' + head.map((h) => `<th style="background:#e2e8f0">${x(h)}</th>`).join('') + '</tr>' + rows.map((r) => '<tr>' + r.map((v) => `<td>${x(v)}</td>`).join('') + '</tr>').join('') + '</table></body></html>';
  return new Response(html, { headers: { 'content-type': 'application/vnd.ms-excel; charset=utf-8', 'content-disposition': `attachment; filename="${name}.xls"`, 'cache-control': 'no-store' } });
};
async function exportFile({ env, c, u, q }) {
  const fmtx = q.format === 'csv' ? 'csv' : 'xls', [w, a] = scopeWhere(u), LIM = 10000, stamp = panelDate(now(), c);
  const names = {}; for (const r of (await env.DB.prepare('SELECT id, name FROM ranges').all()).results) names[r.id] = r.name;

  let from, to;
  if (/^\d{4}-\d{2}-\d{2}$/.test(q.from || '') && /^\d{4}-\d{2}-\d{2}$/.test(q.to || '')) {
    from = q.from; to = q.to;
  } else {
    [from, to] = period(q.filter || 'today', c);
  }

  const rows = (await env.DB.prepare(`SELECT s.range_id, s.phone, s.cli, s.content, s.ts, s.rate, s.margin, s.user_id, s.day, un.username FROM sms s JOIN users un ON un.id = s.user_id WHERE ${w} AND s.day >= ? AND s.day <= ? ORDER BY s.id DESC LIMIT ?`).bind(...a, from, to, LIM).all()).results;

  let sum = 0;
  let totalSms = 0;
  const out = rows.map((r) => {
    const e = u.role === 'agent' && r.user_id !== u.id ? r.margin : r.rate;
    sum += e;
    totalSms += 1;
    return [r.username, fmtTime(r.ts, c), "'" + r.phone, names[r.range_id] || 'Removed range', r.cli, r.content, '$' + Number(e).toFixed(4)];
  });

  try {
    const hist = (await env.DB.prepare(`SELECT qty, earn FROM payout_history WHERE user_id = ? AND day >= ? AND day <= ?`).bind(u.id, from, to).all()).results;
    for (const h of hist) { totalSms += Number(h.qty || 0); sum += Number(h.earn || 0); }
  } catch (e) {}

  try {
    const d = await env.DB.prepare(`SELECT COALESCE(SUM(cnt),0) AS n, COALESCE(SUM(earn),0) AS e FROM daily WHERE user_id = ? AND day >= ? AND day <= ?`).bind(u.id, from, to).first();
    const dailyN = Number(d.n || 0);
    const dailyE = Number(d.e || 0);
    if (dailyN > totalSms) {
      const missN = dailyN - totalSms;
      const missE = dailyE - sum;
      out.push([u.username, `${from} to ${to} (summary)`, '-', 'Other / Historical', '-', `${missN} SMS - detail not in sms table`, '$' + missE.toFixed(4)]);
      totalSms = dailyN;
      sum = dailyE;
    }
  } catch (e) {}

  out.push(['TOTAL', `${totalSms} OTP`, '', '', '', `${from} to ${to}`, '$' + sum.toFixed(4)]);
  return fileResponse(`payout-${u.username}-${from}-to-${to}-${stamp}`, fmtx,
    ['User', 'Time', 'Number', 'Range', 'CLI', 'OTP / Message', 'Earning ($)'], out);
}
/* ---------------- Panel Report (admin only) ---------------- */

function reportRange(filter, c) {
  // Aaj ki panel date (5 AM wale rule ke sath)
  const today = panelDate(now(), c); 
  const iso = (dt) => dt.toISOString().slice(0, 10);

  // Date ko minus karne ka safe tareeqa
  const subD = (dateStr, days) => {
    const d = new Date(dateStr + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() - days);
    return iso(d);
  };

  switch (filter) {
    case 'today':     
      return [today, today];
      
    case 'yesterday': 
      return [subD(today, 1), subD(today, 1)];
      
    case '7days':     
      return [subD(today, 6), today];
      
    case 'week': {
      // This Week: Monday se lekar aaj tak
      const d = new Date(today + 'T12:00:00Z');
      const day = d.getUTCDay(); // 0 = Sunday, 1 = Monday
      const diff = d.getUTCDate() - day + (day === 0 ? -6 : 1); 
      const monday = new Date(d.setUTCDate(diff)).toISOString().slice(0, 10);
      return [monday, today];
    }
    
    case 'last_week': {
      // Last Week: Pichle hafte ka Monday se Sunday tak
      const d = new Date(today + 'T12:00:00Z');
      const day = d.getUTCDay();
      const diff = d.getUTCDate() - day + (day === 0 ? -6 : 1) - 7;
      const lastMonday = new Date(d.setUTCDate(diff)).toISOString().slice(0, 10);
      return [lastMonday, subD(lastMonday, -6)];
    }
      
    case 'month': {
      const d = new Date(today + 'T12:00:00Z');
      const y = d.getUTCFullYear(), m = String(d.getUTCMonth() + 1).padStart(2, '0');
      return [`${y}-${m}-01`, today];
    }
    
    case 'last_month': {
      const d = new Date(today + 'T12:00:00Z');
      const y = d.getUTCFullYear(), m = d.getUTCMonth();
      const first = new Date(Date.UTC(y, m - 1, 1));
      const last = new Date(Date.UTC(y, m, 0));
      return [iso(first), iso(last)];
    }
    
    case 'all': 
      return ['0000-01-01', '9999-12-31'];
      
    default:    
      return [today, today];
  }
}

async function panelReport({ env, c, q }) {
  let from, to;
  if (/^\d{4}-\d{2}-\d{2}$/.test(q.from || '') && /^\d{4}-\d{2}-\d{2}$/.test(q.to || '')) {
    from = q.from; to = q.to;
  } else {
    [from, to] = reportRange(q.filter || 'today', c);
  }

  // 1. LIVE DATA (sms table se)
  const live = (await env.DB.prepare(`
    SELECT
      s.user_id, u.username, p.username AS agent_name,
      s.range_id, COALESCE(r.name, 'Removed range') AS range_name, COALESCE(r.country, '') AS country,
      s.rate AS price, COUNT(*) AS n, SUM(s.rate) AS earn
    FROM sms s
    JOIN users u ON u.id = s.user_id
    LEFT JOIN users p ON p.id = u.parent_id
    LEFT JOIN ranges r ON r.id = s.range_id
    WHERE s.day >= ? AND s.day <= ?
    GROUP BY s.user_id, s.range_id, s.rate
  `).bind(from, to).all()).results;

  // 2. HISTORY DATA (payout_history table se)
  let history = [];
  try {
    history = (await env.DB.prepare(`
      SELECT h.user_id, u.username, p.username AS agent_name, h.range_name, h.country, h.price, 
             SUM(h.qty) AS n, SUM(h.earn) AS earn
      FROM payout_history h
      JOIN users u ON u.id = h.user_id
      LEFT JOIN users p ON p.id = u.parent_id
      WHERE h.day >= ? AND h.day <= ?
      GROUP BY h.user_id, h.range_name, h.country, h.price
    `).bind(from, to).all()).results;
  } catch (e) { history = []; }

  // 3. Dafa dono ko mila kar users ka data tayar karna
  const map = new Map();
  const key = (uid, name, country, price) => `${uid}|${name}|${country}|${round4(price)}`;

  for (const r of live) {
    map.set(key(r.user_id, r.range_name, r.country, r.price), {
      user_id: r.user_id, username: r.username, agent_name: r.agent_name || '',
      range: r.range_name, country: r.country || '', price: round4(r.price), n: Number(r.n), earn: round4(r.earn)
    });
  }
  for (const h of history) {
    if (Number(h.n) <= 0 && !Number(h.earn)) continue;   // manual earnings may have no OTP count
    const k = key(h.user_id, h.range_name, h.country, h.price);
    if (map.has(k)) {
      const existing = map.get(k);
      existing.n += Number(h.n);
      existing.earn = round4(existing.earn + Number(h.earn));
    } else {
      map.set(k, {
        user_id: h.user_id, username: h.username, agent_name: h.agent_name || '',
        range: h.range_name, country: h.country || '', price: round4(h.price), n: Number(h.n), earn: round4(h.earn)
      });
    }
  }

  // 4. Group by User
  const perUser = new Map();
  for (const row of map.values()) {
    let u = perUser.get(row.user_id);
    if (!u) {
      u = { user_id: row.user_id, username: row.username, agent_name: row.agent_name, rows: [], subtotalN: 0, subtotalEarn: 0 };
      perUser.set(row.user_id, u);
    }
    u.rows.push({ range: row.range, country: row.country, price: row.price, n: row.n, earn: row.earn });
    u.subtotalN += row.n;
    u.subtotalEarn = round4(u.subtotalEarn + row.earn);
  }

  const users = [...perUser.values()].sort((a, b) => a.username.localeCompare(b.username));
  const grandN = users.reduce((s, u) => s + u.subtotalN, 0);
  const grandEarn = round4(users.reduce((s, u) => s + u.subtotalEarn, 0));

  return {
    from, to,
    totals: { users: users.length, records: map.size, sms: grandN, earnings: grandEarn },
    users,
  };
}

async function panelReportExcelData({ env, c, q }) {
  let from, to;
  if (/^\d{4}-\d{2}-\d{2}$/.test(q.from || '') && /^\d{4}-\d{2}-\d{2}$/.test(q.to || '')) {
    from = q.from; to = q.to;
  } else {
    [from, to] = reportRange(q.filter || 'today', c);
  }

  // Excel ke liye (sirf sms table, kyunki history mein single rows nahi hotin)
  const rows = (await env.DB.prepare(`
    SELECT 
      u.username, p.username AS agent_name, s.day, s.ts,
      COALESCE(r.name, 'Removed range') AS range_name, COALESCE(r.country, '') AS country,
      s.phone, s.cli, s.content, s.rate, s.user_id
    FROM sms s
    JOIN users u ON u.id = s.user_id
    LEFT JOIN users p ON p.id = u.parent_id
    LEFT JOIN ranges r ON r.id = s.range_id
    WHERE s.day >= ? AND s.day <= ?
    ORDER BY u.username, s.ts DESC
  `).bind(from, to).all()).results;

  return { from, to, rows };
}
/* ---------------- router ---------------- */
const R = (roles, fn) => ({ roles, fn });
const ROUTES = {
  'GET /api/admin/lamix/range-audit': R(['admin'], async ({ env }) => {
    const row = await env.DB.prepare(
        "SELECT v FROM settings WHERE k = 'lx_range_sync_audit'"
    ).first();

    return {
        ok: true,
        audit: row ? JSON.parse(row.v) : null
    };
}),
  'GET /api/admin/lamix/clients': R(['admin'], async ({ env }) => {
    const c = await loadCfg(env);
    const clients = await getLamixClients(env, c);
    return { ok: true, clients };
}),
  'POST /api/setup': R(null, setup), 'POST /api/login': R(null, login), 'POST /api/logout': R(null, logout),
  'GET /api/me': R('*', me), 'GET /api/poll': R('*', poll), 'GET /api/dashboard': R('*', dashboard),
  'POST /api/password': R('*', changePassword),
  'GET /api/profile': R('*',profileGet), 'POST /api/profile': R('*',profileSave),
  'GET /api/sessions': R('*',sessionsGet), 'POST /api/sessions/revoke': R('*',sessionRevoke),
  'POST /api/my-numbers/state': R(['user','agent'],numberStateSave),
  'POST /api/my-numbers/revoke': R(['user','agent'],revokeSelected),
  'GET /api/ranges': R(['user', 'agent'], rangesList), 'POST /api/allocate': R(['user', 'agent'], allocateSelf), 'POST /api/request-range': R(['user', 'agent', 'admin'], requestRange),
  'GET /api/my-numbers': R(['user', 'agent'], myNumbers), 'GET /api/inbox': R('*', inbox), 'GET /api/payout': R(['user', 'agent'], payout),
  'GET /api/users': R(['admin', 'agent'], usersList), 'POST /api/users': R(['admin', 'agent'], userCreate), 'POST /api/user-action': R(['admin', 'agent'], userAction),
  'GET /api/rates': R(['admin', 'agent'], ratesGet), 'POST /api/rates': R(['admin', 'agent'], ratesSave), 'POST /api/reprice': R(['admin', 'agent'], repriceStep),
  'POST /api/allocate-to': R(['admin', 'agent'], allocateTo), 'POST /api/revoke': R(['admin', 'agent'], revokeFrom),
  'GET /api/admin/ranges': R(['admin'], adminRanges), 'POST /api/admin/range-price': R(['admin'], rangePrice), 'GET /api/admin/live': R(['admin'], adminLive),
  'POST /api/admin/allocation': R(['admin'], allocationSave),
  'POST /api/admin/import-earnings': R(['admin'], importEarnings),
  'POST /api/admin/manual-earning': R(['admin'], manualEarning),
  'GET /api/admin/user-payout': R(['admin'], userPayout),
  'POST /api/admin/price-set': R(['admin'], priceSet),
  'GET /api/admin/numbers': R(['admin'], adminNumbers),
  'GET /api/admin/settings': R(['admin'], settingsGet), 'POST /api/admin/settings': R(['admin'], settingsSave), 'POST /api/admin/lamix': R(['admin'], lamixStep),
  'GET /api/admin/databases': R(['admin'], databaseStatus), 'POST /api/admin/databases/test': R(['admin'], databaseTest),
  'GET /api/leaderboard': R(['user'], leaderboard), 'GET /api/cli': R('*', cliLookup), 'POST /api/transfer': R(['user'], transfer),
  'POST /api/allocate-prefix': R(['user', 'agent'], allocatePrefix), 'GET /api/export': R('*', exportFile),
  'GET /api/admin/panel-report': R(['admin'], panelReport),
  'GET /api/admin/panel-report-excel': R(['admin'], panelReportExcelData),
  'GET /api/stock': R(['agent'], async ({ env, u }) => ({ stock: (await env.DB.prepare("SELECT n.range_id, r.name, COUNT(*) AS n FROM numbers n JOIN ranges r ON r.id = n.range_id WHERE n.allocated_to = ? AND n.status <> 'revoked' GROUP BY n.range_id").bind(u.id).all()).results })),
};

async function currentUser(env, req) {
  const m = /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.get('cookie') || '');
  if (!m) return null;
  const token=await sha256(m[1]);
  const user=await env.DB.prepare("SELECT u.id,u.username,u.role,u.parent_id,u.balance,meta.v AS session_meta FROM sessions s JOIN users u ON u.id=s.user_id LEFT JOIN kv meta ON meta.k='session-meta:' || s.token WHERE s.token=? AND s.expires>? AND u.is_active=1").bind(token,now()).first();
  if(!user)return null;
  let meta={};try{meta=JSON.parse(user.session_meta||'{}')||{};}catch{/* old missing metadata */}
  delete user.session_meta;
  const cutoff=now()-300;
  if(!meta.last_active||meta.last_active<=cutoff){
    await env.DB.prepare("INSERT INTO kv(k,v)VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v WHERE COALESCE(CASE WHEN json_valid(kv.v) THEN CAST(json_extract(kv.v,'$.last_active') AS INTEGER) END,0)<=?")
      .bind(sessionMetaKey(token),JSON.stringify(sessionMetadata(req,meta.created_at||null)),cutoff).run().catch(()=>{});
  }
  return user;
}

export async function handle(request, env) {
  const url = new URL(request.url), key = request.method + ' ' + url.pathname.replace(/\/+$/, '');
  try {
    if (key === 'GET /api/state') {
      const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();
      return json({ needsSetup: n.n === 0, signedIn: !!(await currentUser(env, request)) });
    }
    const route = ROUTES[key];
    if (!route) return json({ error: 'Not found' }, 404);
    if (request.method !== 'GET' && request.headers.get('x-panel') !== '1') return json({ error: 'Bad request' }, 400);
    const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};
    let u = null;
    if (route.roles) {
      u = await currentUser(env, request);
      if (!u) return json({ error: 'Please sign in.', auth: true }, 401);
      if (route.roles !== '*' && !route.roles.includes(u.role)) return json({ error: 'Not allowed.' }, 403);
    }
    const c = await loadCfg(env);
    const out = await route.fn({ env, c, u, req: request, body, q: Object.fromEntries(url.searchParams), url });
    if (out instanceof Response) return out;
    if (out && out.headers && out.data) return json(out.data, 200, out.headers);
    return json(out);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.log('API error', key, e && e.stack || e);
    return json({ error: 'Server error. Refresh the page to check the latest status before retrying.' }, 500);
  }
}
