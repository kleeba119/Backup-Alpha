// Rates, OTP ingest (store + pay), and re-pricing of already received OTPs.
import { now, panelDate, round4, normNumber } from './util.js';

export const dayStartTs = (date, c) => Date.parse(date + 'T00:00:00Z') / 1000 + c.hour * 3600 - c.off * 3600;

/** rates: { [userId]: { [rangeId]: price } } (range 0 = every range). Same rules as the PHP panel. */
export function resolveRate(owner, rangeId, base, rates) {
  const look = (uid) => { const r = rates[uid]; if (!r) return null; return r[rangeId] ?? r[0] ?? null; };
  const own = look(owner.id);
  if (owner.role === 'user' && owner.parent_id) {                       // team user: capped by the agent's own rate, agent keeps the difference
    const agentCost = look(owner.parent_id) ?? base;
    const rate = own === null ? agentCost : Math.min(own, agentCost);
    return [rate, round4(agentCost - rate), owner.parent_id];
  }
  return [own === null ? base : own, 0, owner.role === 'agent' ? owner.id : 0];
}
export async function ratesFor(env, ids) {
  const out = {}; ids = [...new Set(ids.filter(Boolean))];
  if (!ids.length) return out;
  const rows = (await env.DB.prepare(`SELECT user_id, range_id, price FROM user_rates WHERE user_id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all()).results;
  for (const r of rows) (out[r.user_id] ||= {})[r.range_id] = r.price;
  return out;
}

/** Store one OTP and pay it. Returns 'new' | 'dup' | 'unowned'. */
export async function ingest(env, c, m) {
  const num = await env.DB.prepare(
    "SELECT n.id, n.range_id, n.allocated_to, r.price FROM numbers n JOIN ranges r ON r.id = n.range_id WHERE n.phone = ? AND n.status = 'allocated' AND n.allocated_to IS NOT NULL"
  ).bind(m.number).first();
  if (!num) return 'unowned';
  const owner = await env.DB.prepare('SELECT id, role, parent_id, is_active FROM users WHERE id = ?').bind(num.allocated_to).first();
  if (!owner || !owner.is_active) return 'unowned';
  const rates = await ratesFor(env, [owner.id, owner.parent_id]);
  const [rate, margin, agentId] = resolveRate(owner, num.range_id, num.price, rates);
  const ts = m.ts > 0 ? m.ts : now();
  const day = panelDate(ts, c);
  const ins = await env.DB.prepare(
    'INSERT OR IGNORE INTO sms (ext, number_id, user_id, agent_id, range_id, phone, cli, content, ts, day, rate, margin) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)'
  ).bind(m.key, num.id, owner.id, agentId, num.range_id, m.number, (m.cli || '-').slice(0, 100), m.message.slice(0, 2000), ts, day, rate, margin).run();
  if (!ins.meta.changes) return 'dup';
  const st = [
    env.DB.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').bind(rate, owner.id),
    env.DB.prepare('UPDATE numbers SET sms_count = sms_count + 1, last_sms_at = ? WHERE id = ?').bind(ts, num.id),
    env.DB.prepare('INSERT INTO daily (day, user_id, cnt, earn, margin) VALUES (?,?,1,?,?) ON CONFLICT(day, user_id) DO UPDATE SET cnt = cnt + 1, earn = earn + excluded.earn, margin = margin + excluded.margin').bind(day, owner.id, rate, margin),
  ];
  if (agentId && margin) st.push(env.DB.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').bind(margin, agentId));
  await env.DB.batch(st);
  return 'new';
}

/**
 * Re-price ONE chunk (200 rows) of already received OTPs with the CURRENT prices; balances and the daily counters move by the
 * difference. The admin page calls this again with the returned last_id until done=true (keeps every request tiny).
 * target: { kind: 'account'|'range', id, role, since: 'all'|'today', lastId }
 */
export async function repriceChunk(env, c, t) {
  const today = panelDate(now(), c), monday = new Date(Date.parse(today + 'T00:00:00Z') - ((new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7) * 86400000).toISOString().slice(0, 10);
  const sinceTs = t.since === 'today' ? dayStartTs(today, c) : t.since === 'week' ? dayStartTs(monday, c) : 0;
  let where, args;
  if (t.kind === 'range') { where = 'range_id = ?'; args = [t.id]; }
  else if (t.role === 'agent') { where = '(agent_id = ? OR user_id = ?)'; args = [t.id, t.id]; }
  else { where = 'user_id = ?'; args = [t.id]; }
  if (t.rangeIds && t.rangeIds.length) { where += ' AND range_id IN (SELECT value FROM json_each(?))'; args.push(JSON.stringify(t.rangeIds)); }
  const rows = (await env.DB.prepare(`SELECT id, user_id, agent_id, range_id, rate, margin, day FROM sms WHERE id > ? AND ts >= ? AND ${where} ORDER BY id LIMIT 200`)
    .bind(t.lastId || 0, sinceTs, ...args).all()).results;
  if (!rows.length) return { done: true, last_id: t.lastId || 0, changed: 0, delta: 0 };

  const users = {}; for (const u of (await env.DB.prepare('SELECT id, role, parent_id FROM users').all()).results) users[u.id] = u;
  const base = {}; for (const r of (await env.DB.prepare('SELECT id, price FROM ranges').all()).results) base[r.id] = r.price;
  const rates = {}; for (const r of (await env.DB.prepare('SELECT user_id, range_id, price FROM user_rates').all()).results) (rates[r.user_id] ||= {})[r.range_id] = r.price;

  const stmts = [], bal = {}, daily = {}; let changed = 0, delta = 0;
  for (const r of rows) {
    const owner = users[r.user_id], b = base[r.range_id];
    if (!owner || b === undefined) continue;
    const [nr, nm, agentId] = resolveRate(owner, r.range_id, b, rates);
    const dr = round4(nr - r.rate), dm = round4(nm - r.margin);
    if (dr === 0 && dm === 0) continue;
    stmts.push(env.DB.prepare('UPDATE sms SET rate = ?, margin = ? WHERE id = ?').bind(round4(nr), nm, r.id));
    changed++; delta += dr;
    bal[r.user_id] = (bal[r.user_id] || 0) + dr;
    if (agentId && dm) bal[agentId] = (bal[agentId] || 0) + dm;
    const k = r.day + '|' + r.user_id; (daily[k] ||= [r.day, r.user_id, 0, 0]); daily[k][2] += dr; daily[k][3] += dm;
  }
  for (const [uid, d] of Object.entries(bal)) if (Math.abs(d) > 1e-9) stmts.push(env.DB.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').bind(round4(d), +uid));
  for (const [day, uid, de, dm] of Object.values(daily)) stmts.push(env.DB.prepare('UPDATE daily SET earn = earn + ?, margin = margin + ? WHERE day = ? AND user_id = ?').bind(round4(de), round4(dm), day, uid));
  for (let i = 0; i < stmts.length; i += 90) await env.DB.batch(stmts.slice(i, i + 90));
  return { done: rows.length < 200, last_id: rows[rows.length - 1].id, changed, delta: round4(delta) };
}
export { normNumber };
