// Personal UI preferences and session metadata use namespaced keys in the
// existing kv table. Updating the application needs no schema migration.
import { fail, now, sha256 } from './util.js';

export const profileKey = (id) => `profile:${id}`;
export const numberStateKey = (user, id) => `number-state:${user}:${id}`;
export const sessionMetaKey = (token) => `session-meta:${token}`;
const parse = (value) => { try { return JSON.parse(value || '{}') || {}; } catch { return {}; } };
export const profileValue = (value) => {
  const p = parse(value);
  return { display_name: typeof p.display_name === 'string' ? p.display_name.slice(0, 80) : '', hide_leaderboard: p.hide_leaderboard === true };
};
export const saveKV = (env, key, value) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(key, JSON.stringify(value));

export async function readProfile(env, id) {
  const row = await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind(profileKey(id)).first();
  return profileValue(row && row.v);
}
export async function profileGet({ env, u }) { return readProfile(env, u.id); }
export async function profileSave({ env, u, body }) {
  if (typeof body.display_name !== 'string' || typeof body.hide_leaderboard !== 'boolean') fail('Enter a display name and a valid leaderboard preference.');
  const name = body.display_name.trim();
  if ([...name].length > 40 || /[\u0000-\u001f\u007f]/.test(name)) fail('Display name must be at most 40 characters without control characters.');
  const profile = { display_name: name, hide_leaderboard: body.hide_leaderboard };
  await saveKV(env, profileKey(u.id), profile).run();
  return { ok: true, msg: 'Profile saved.', ...profile };
}

export function deviceLabel(req) {
  const ua = req.headers.get('user-agent') || '';
  const browser = /Edg\//i.test(ua) ? 'Edge' : /OPR\//i.test(ua) ? 'Opera' : /Firefox\//i.test(ua) ? 'Firefox' : /Chrome\/|CriOS\//i.test(ua) ? 'Chrome' : /Safari\//i.test(ua) ? 'Safari' : '';
  const system = /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iPod/i.test(ua) ? 'iOS' : /Windows/i.test(ua) ? 'Windows' : /Macintosh|Mac OS/i.test(ua) ? 'macOS' : /Linux/i.test(ua) ? 'Linux' : '';
  return browser && system ? `${browser} on ${system}` : browser || system || 'Unknown device';
}
export async function currentSessionToken(req) {
  const match = /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.get('cookie') || '');
  return match ? sha256(match[1]) : '';
}
export function sessionMetadata(req, created = now()) {
  return { device: deviceLabel(req), created_at: created, last_active: now(), ip: (req.headers.get('cf-connecting-ip') || '').slice(0, 64) };
}
export async function sessionsGet({ env, u, req }) {
  const token = await currentSessionToken(req);
  const rows = (await env.DB.prepare("SELECT s.token, s.expires, k.v AS metadata FROM sessions s LEFT JOIN kv k ON k.k = 'session-meta:' || s.token WHERE s.user_id = ? AND s.expires > ? ORDER BY s.expires DESC").bind(u.id, now()).all()).results;
  const sessions = [];
  for (const row of rows) {
    let meta = parse(row.metadata);
    const current = row.token === token;
    if (current) {
      meta = sessionMetadata(req, meta.created_at || null);
      await saveKV(env, sessionMetaKey(row.token), meta).run();
    }
    sessions.push({ id: await sha256('session-display:' + row.token), device: meta.device || 'Unknown device', current, created_at: meta.created_at || null, last_active: meta.last_active || null, expires: row.expires, ip: meta.ip || '' });
  }
  return { sessions };
}
export async function sessionRevoke({ env, u, req, body }) {
  if (typeof body.id !== 'string' || !/^[a-f0-9]{64}$/.test(body.id)) fail('Choose a valid device.');
  const rows = (await env.DB.prepare('SELECT token FROM sessions WHERE user_id = ? AND expires > ?').bind(u.id, now()).all()).results;
  let target;
  for (const row of rows) if (await sha256('session-display:' + row.token) === body.id) { target = row.token; break; }
  if (!target) fail('Device session not found.', 404);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE token = ? AND user_id = ?').bind(target, u.id),
    env.DB.prepare('DELETE FROM kv WHERE k = ?').bind(sessionMetaKey(target)),
  ]);
  const current = target === await currentSessionToken(req);
  const data = { ok: true, msg: 'Device signed out.', current };
  return current ? { data, headers: { 'set-cookie': 'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' } } : data;
}

export async function numberStateSave({ env, u, body }) {
  if (!Array.isArray(body.ids) || !body.ids.length || body.ids.length > 500 || body.ids.some((id) => !Number.isSafeInteger(id) || id < 1)) fail('Choose between 1 and 500 valid numbers.');
  const ids = [...new Set(body.ids)];
  const patch = {};
  for (const key of ['used', 'locked']) {
    if (body[key] !== undefined && typeof body[key] !== 'boolean') fail(`Invalid ${key} preference.`);
    if (body[key] !== undefined) patch[key] = body[key];
  }
  if (!Object.keys(patch).length) fail('Choose a number preference to update.');
  const encoded=JSON.stringify(ids);
  const owned=(await env.DB.prepare('SELECT COUNT(*) AS n FROM numbers WHERE allocated_to=? AND id IN(SELECT value FROM json_each(?))').bind(u.id,encoded).first()).n;
  if (owned !== ids.length) fail('A selected number does not belong to your account.', 403);
  // The complete ownership check and all upserts share one atomic statement.
  // A concurrent transfer cannot leave a partly updated selection.
  const result=await env.DB.prepare("INSERT INTO kv(k,v) SELECT 'number-state:' || ? || ':' || n.id,? FROM numbers n WHERE n.allocated_to=? AND n.id IN(SELECT value FROM json_each(?)) AND (SELECT COUNT(*) FROM numbers owned WHERE owned.allocated_to=? AND owned.id IN(SELECT value FROM json_each(?)))=? ON CONFLICT(k) DO UPDATE SET v=json_patch(CASE WHEN json_valid(kv.v) THEN kv.v ELSE '{}' END,excluded.v)")
    .bind(String(u.id),JSON.stringify(patch),u.id,encoded,u.id,encoded,ids.length).run();
  const changed=result.meta.changes||0;
  if(changed!==ids.length)fail('Selected numbers changed ownership. Refresh and try again.',409);
  return { ok: true, changed };
}
