// Small helpers shared by every API file.
export class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
export const fail = (msg, status = 400) => { throw new HttpError(status, msg); };
export const now = () => Math.floor(Date.now() / 1000);
export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });

/* ---------- settings (one small table, read once per request) ---------- */
export async function loadCfg(env) {
  const s = {};
  for (const r of (await env.DB.prepare('SELECT k, v FROM settings').all()).results) s[r.k] = r.v;
  return {
    s,
    off: Number.isFinite(+s.tz_offset) ? +s.tz_offset : 5,                       // Pakistan = UTC+5
    hour: Math.max(0, Math.min(23, Number.isFinite(+s.day_start_hour) ? +s.day_start_hour : 5)),   // panel day starts at 05:00
    pollSec: Math.max(2, +s.poll_sec || 5),
  };
}
export const setSetting = (env, k, v) => env.DB.prepare('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, String(v));

/* ---------- panel day: 05:00 -> 05:00 (stored times are never changed) ---------- */
export const panelDate = (ts, c) => new Date((ts + (c.off - c.hour) * 3600) * 1000).toISOString().slice(0, 10);
export const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
export const fmtTime = (ts, c) => new Date((ts + c.off * 3600) * 1000).toISOString().slice(0, 19).replace('T', ' ');
/** [fromDay, toDay] (inclusive panel dates) for the common report filters. */
export function period(filter, c) {
  const t = panelDate(now(), c), dow = (new Date(t + 'T00:00:00Z').getUTCDay() + 6) % 7;   // 0 = Monday
  switch (filter) {
    case 'yesterday': return [addDays(t, -1), addDays(t, -1)];
    case 'week': return [addDays(t, -dow), t];
    case 'last_week': return [addDays(t, -dow - 7), addDays(t, -dow - 1)];
    case '7days': return [addDays(t, -6), t];
    case 'month': return [t.slice(0, 8) + '01', t];
    default: return [t, t];
  }
}

/* ---------- passwords + sessions (WebCrypto only) ---------- */
const PBKDF2_ITER = 30000;   // kept modest: the Workers FREE plan allows ~10 ms CPU per request
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export const randHex = (n = 32) => hex(crypto.getRandomValues(new Uint8Array(n)));
export async function hashPassword(pw, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: PBKDF2_ITER }, key, 256));
}
export async function sha256(s) { return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))); }
export const validUsername = (u) => /^[A-Za-z0-9._-]{3,50}$/.test(u || '');
export const normNumber = (n) => String(n ?? '').replace(/\D+/g, '');
export const clamp = (v, lo, hi, d) => { v = parseInt(v, 10); return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d; };
export const round4 = (n) => Math.round(n * 10000) / 10000;
