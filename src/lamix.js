// Lamix SMS provider client (https://panel.lamix.org/api/v1): messages, ranges, numbers, sign (request range).
import { now, normNumber, setSetting, round4, panelDate } from './util.js';
import { ingest } from './ingest.js';

const DEFAULT_EP = { ranges: ['GET', '/ranges'], numbers: ['GET', '/numbers'], messages: ['GET', '/messages'], sign: ['POST', '/numbers/sign'], assign: ['POST','/numbers/assign'], unassign: ['POST','/numbers/unassign'],clients: ['GET', '/clients']};
export function configuredEndpoints(c) {
  return Object.fromEntries(Object.entries(DEFAULT_EP).map(([key,[method,path]]) => [key,{method:c.s['lx_method_'+key]||method,path:c.s['lx_ep_'+key]||path}]));
}
export function endpointSettings(value) {
  if (!value || typeof value!=='object' || Array.isArray(value)) throw new Error('Invalid endpoint settings.');
  const result={};
  for (const [key,item] of Object.entries(value)) {
    if (!Object.hasOwn(DEFAULT_EP,key) || !item || typeof item!=='object') throw new Error('Unknown Lamix endpoint.');
    const method=String(item.method||'').toUpperCase(),path=String(item.path||'').trim();
    if (!['GET','POST'].includes(method)) throw new Error('Endpoint methods must be GET or POST.');
    if (path.length>200 || !/^\/(?!\/)[A-Za-z0-9_./-]+$/.test(path) || path.includes('..')) throw new Error('Endpoints must be relative paths such as /messages.');
    result[key]={method,path};
  }
  return result;
}
const ALT = {
  messages: ['/messages', '/sms', '/inbox', '/messages/inbox', '/sms/inbox', '/messages/received', '/sms/received', '/received', '/otp', '/otps', '/numbers/messages', '/numbers/sms'],
  numbers: ['/numbers', '/numbers/list', '/my-numbers', '/numbers/mine', '/allocated', '/numbers/allocated'],
  sign: ['/numbers/sign', '/numbers/request', '/numbers/buy', '/numbers/purchase', '/numbers/order', '/numbers', '/sign', '/request', '/buy', '/order'],
  ranges: ['/ranges'],
};
class LxError extends Error { constructor(msg, code = 0) { super(msg); this.code = code; } }

const baseUrl = (c) => (c.s.lx_base || 'https://panel.lamix.org/api/v1').replace(/\/+$/, '').replace(/\/(messages|sms|inbox|ranges|numbers)(\/[^/]*)?$/i, '').replace(/\/+$/, '');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RETRY_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524]);

/** One request to Lamix. A rate limit (429), a server hiccup (5xx) or a network failure is asked again
 *  after a short wait instead of being reported as an error, so ranges and numbers are not silently missed. */
export async function lxRequest(c, method, path, body = {}, timeoutMs = 9000, retries = 3) {
  const key = c.s.lx_key || '';
  if (!key) throw new LxError('Lamix API key is not set. Add it in Admin > Lamix API.');
  const redact = (value) => String(value).replaceAll(key,'[redacted]').replaceAll(encodeURIComponent(key),'[redacted]');
  let url = /^https?:\/\//i.test(path) ? path : baseUrl(c) + '/' + path.replace(/^\/+/, '');
  if (!/^https:\/\//i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)/i.test(url)) throw new LxError('Lamix Base URL must start with https://');
  url += (url.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(key);
  const init = { method, headers: { Accept: 'application/json', 'X-API-Key': key, Authorization: 'Bearer ' + key, 'User-Agent': 'AlphaPanel/1.0' } };
  if (method === 'GET') { if (Object.keys(body).length) url += '&' + new URLSearchParams(body).toString(); }
  else { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
  const waits = [900, 2200, 4500];
  for (let attempt = 0; ; attempt++) {
    const again = attempt < retries;
    let res, raw;
    try { res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) }); raw = await res.text(); }
    catch (e) { if (again) { await sleep(waits[attempt] || 4500); continue; } throw new LxError('Could not reach Lamix (' + redact(e.message || e) + ').'); }
    if (RETRY_STATUS.has(res.status) && again) {
      const ra = Number(res.headers.get('retry-after'));
      await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 6000) : waits[attempt] || 4500);
      continue;
    }
    let data = null; try { data = JSON.parse(raw); } catch (e) { /* not json */ }
    c.lastRaw = redact(raw).slice(0, 1500);
    if (res.status < 200 || res.status >= 300) {
      let why = data && typeof data === 'object' ? redact(data.message || data.error || '') : '';
      if ((res.status === 401 || res.status === 403) && !why) why = 'API key rejected';
      if (res.status === 429 && !why) why = 'rate limit - too many requests';
      throw new LxError('Lamix returned HTTP ' + res.status + (why ? ': ' + why.slice(0, 160) : '') + '.', res.status);
    }
    if (data === null && raw.trim() !== 'null') throw new LxError('Lamix did not return JSON. Check the Base URL in Lamix API settings.', 599);
    if (data && !Array.isArray(data) && typeof data==='object' && (data.success===false || data.ok===false || ['error','failed','failure'].includes(String(data.status||'').toLowerCase()) || !!data.error)) {
      const why = redact(data.message||data.error||'unsuccessful response');
      if (again && /rate.?limit|too many|throttl/i.test(why)) { await sleep(waits[attempt] || 4500); continue; }
      throw new LxError('Lamix rejected the request: '+why.slice(0,180),400);
    }
    return { status: res.status, data };
  }
}

/** Try the saved path first, then the usual alternatives on 404/405; remembers the one that works. */
export async function callWithFallback(env, c, key, body = {}, timeoutMs = 9000, retries = 3) {
  if (!Object.hasOwn(DEFAULT_EP,key)) throw new LxError('Unknown Lamix endpoint.');
  const [, def] = DEFAULT_EP[key], method = configuredEndpoints(c)[key].method;
  const saved = c.s['lx_ep_' + key];
  const tries = c.s['lx_custom_'+key]==='1' ? [saved||def] : [...new Set([saved || def, def, ...(ALT[key]||[])])];
  for (const p of tries) {
    try {
      const r = await lxRequest(c, method, p, body, timeoutMs, retries);
      if (p !== saved) { await setSetting(env, 'lx_ep_' + key, p).run(); c.s['lx_ep_' + key] = p; }
      return r;
    } catch (e) { if (![404, 405, 599].includes(e.code)) throw e; }
  }
  throw new LxError('Lamix endpoint "' + key + '" was not found (HTTP 404). Check the Base URL in Lamix API settings.', 404);
}

/** Optional provider notification after local ownership is committed. A remote
 * failure is returned as a warning: local changes are not falsely reported as
 * rolled back, and a provider timeout never causes a duplicate allocation. */
export async function notifyNumbers(env,c,key,rows,user) {
  if (c.s.lx_notify_allocations!=='1' || !rows.length) return {};
  try {
    for (let offset=0;offset<rows.length;offset+=100) {
      const part=rows.slice(offset,offset+100);
      await callWithFallback(env,c,key,{numbers:part.map((r)=>r.phone),number_ids:part.map((r)=>r.lamix_ref||r.phone),user_id:user.id,username:user.username,quantity:part.length},15000);
    }
    await setSetting(env,'lx_notify_error','').run().catch(()=>{});
    return {};
  } catch(error) {
    const detail=String(error.message||error).replaceAll(c.s.lx_key||'__NO_KEY__','[redacted]').slice(0,220);
    const warning='Local numbers were updated, but Lamix notification failed: '+detail;
    await setSetting(env,'lx_notify_error',warning).run().catch(()=>{});
    return {warning};
  }
}

/* ---------- parsing helpers ---------- */
const isList = (v) => Array.isArray(v);
export function listFrom(data, keys = ['data', 'ranges', 'items', 'results', 'numbers', 'list', 'records', 'messages', 'sms', 'inbox']) {
  if (isList(data)) return data;
  if (!data || typeof data !== 'object') return [];
  for (const k of keys) {
    const v = data[k];
    if (isList(v)) return v;
    if (v && typeof v === 'object') for (const k2 of keys) if (isList(v[k2])) return v[k2];
  }
  return [];
}
export function pick(row, keys) {
  if (row === null || typeof row !== 'object') return row === undefined || row === null ? '' : String(row).trim();
  for (const k of keys) { const v = row[k]; if ((typeof v === 'string' || typeof v === 'number') && String(v).trim() !== '') return String(v).trim(); }
  for (const w of ['data', 'sms', 'attributes']) if (row[w] && typeof row[w] === 'object') for (const k of keys) { const v = row[w][k]; if ((typeof v === 'string' || typeof v === 'number') && String(v).trim() !== '') return String(v).trim(); }
  return '';
}
function nextLink(data, c) {
  if (!data || typeof data !== 'object') return '';
  const host = new URL(baseUrl(c)).host;
  for (const u of [data.next_page_url, data.next, data.links && data.links.next, data.meta && data.meta.next]) {
    if (typeof u !== 'string' || !/^https:\/\//i.test(u)) continue;
    try { if (new URL(u).host !== host) continue; } catch (e) { continue; }
    return u.replace(/([?&])token=[^&]*&?/, '$1').replace(/[?&]$/, '');
  }
  return '';
}
export function guessCountry(name) {          // "Algeria LX 23Sep" -> Algeria
  const parts = []; for (const w of String(name).split(/\s+/)) { if (/\d/.test(w) || /^\(/.test(w) || (w.length > 1 && w === w.toUpperCase() && parts.length)) break; parts.push(w); }
  return parts.join(' ');
}
const tsOf = (it, c) => {
  const v = pick(it, ['received_at', 'receivedAt', 'created_at', 'createdAt', 'date', 'time', 'timestamp', 'sent_at', 'datetime']);
  if (!v) return 0;
  if (/^\d+$/.test(v)) { const n = +v; return n > 2e10 ? Math.floor(n / 1000) : n; }
  const hasTz = /(Z|[+-]\d\d:?\d\d)$/i.test(v);
  const t = Date.parse(hasTz ? v.replace(' ', 'T') : v.replace(' ', 'T') + 'Z');
  return Number.isNaN(t) ? 0 : Math.floor(t / 1000) - (hasTz ? 0 : c.off * 3600);   // a time without zone is Pakistan time, like the PHP panel
};
async function sha(s) { const b = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(s)); return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join(''); }
async function normalizeMsg(it, c) {
  if (!it || typeof it !== 'object') return null;
  const number = normNumber(pick(it, ['number', 'to', 'recipient', 'phone', 'phone_number', 'msisdn', 'destination', 'receiver', 'did', 'num']));
  const message = pick(it, ['message', 'text', 'body', 'content', 'sms', 'sms_content', 'msg', 'otp']);
  const cli = pick(it, ['cli', 'from', 'sender', 'originator', 'sender_id', 'source', 'src']);
  if (!number || !message) return null;
  const id = pick(it, ['id', 'message_id', 'sms_id', 'uuid', 'msg_id']);
  const rawTime = pick(it, ['time', 'received_at', 'receivedAt', 'created_at', 'createdAt', 'date', 'timestamp', 'sent_at', 'datetime']);
  const key = 'lx_' + (id ? id.replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 60) : (await sha(number + '|' + cli + '|' + message + '|' + rawTime)));
  return { key, number, message, cli, ts: tsOf(it, c), range: pick(it, ['range', 'range_name', 'group', 'group_name']) };
}

/* ---------- live inbox: called from the 5-second poll, only does work when it is due ---------- */
export async function tick(env, c) {
  if (!c.s.lx_key) return;
  const everyMs = (c.s.lx_error ? 20 : c.pollSec) * 1000 - 500;
  const last = +c.s.lx_poll_at || 0, t = Date.now();
  if (t - last < everyMs) return;
  // take the "lock": only the request that moves poll_at from the value it read wins
  const won = await env.DB.prepare("INSERT INTO settings (k, v) VALUES ('lx_poll_at', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v WHERE settings.v = ?")
    .bind(String(t), String(c.s.lx_poll_at ?? '')).run();
  if (!won.meta.changes) return;
  let res = { new: 0, skipped: 0, total: 0 }, error = '';
  try {
    const r = await callWithFallback(env, c, 'messages', { limit: 200 }, 7000, 1);
    let items = listFrom(r.data); if (!items.length && r.data && typeof r.data === 'object' && !isList(r.data) && (r.data.message || r.data.text)) items = [r.data];
    res.total = items.length;
    const kv = await env.DB.prepare("SELECT v FROM kv WHERE k = 'seen'").first();
    const st = kv ? JSON.parse(kv.v) : { seeded: 0, keys: {} };
    const importMin = Math.max(0, +c.s.lx_import_minutes || 60);
    const msgs = (await Promise.all(items.map((it) => normalizeMsg(it, c)))).filter(Boolean).sort((a, b) => a.ts - b.ts);
    let dirty = false; const cliLog = {};
    for (const m of msgs) {
      if (st.keys[m.key]) continue;
      dirty = true;
      if (m.cli) {                                   // every Lamix message feeds CLI Lookup (ours or not)
        const at = m.ts > 0 ? m.ts : now(), k = m.cli.slice(0, 100) + '\u0001' + (m.range || '-').slice(0, 120) + '\u0001' + panelDate(at, c);
        const e = (cliLog[k] ||= { cnt: 0, at: 0, msg: '' }); e.cnt++; if (at >= e.at) { e.at = at; e.msg = m.message.slice(0, 200); }
      }
      if (!st.seeded && m.ts > 0 && m.ts < now() - importMin * 60) { st.keys[m.key] = now(); res.skipped++; continue; }   // old history on the very first fetch
      const out = await ingest(env, c, m);
      st.keys[m.key] = now();
      if (out === 'new') res.new++; else res.skipped++;
    }
    const ups = Object.entries(cliLog).map(([k, e]) => { const [cli, rng, day] = k.split('\u0001'); return env.DB.prepare(
      'INSERT INTO lamix_cli (cli, range_name, day, cnt, last_at, last_msg) VALUES (?,?,?,?,?,?) ON CONFLICT(cli, range_name, day) DO UPDATE SET cnt = cnt + excluded.cnt, last_msg = CASE WHEN excluded.last_at >= lamix_cli.last_at THEN excluded.last_msg ELSE lamix_cli.last_msg END, last_at = MAX(lamix_cli.last_at, excluded.last_at)'
    ).bind(cli, rng, day, e.cnt, e.at, e.msg); });
    for (let i = 0; i < ups.length; i += 90) await env.DB.batch(ups.slice(i, i + 90));
    if (!st.seeded) { st.seeded = 1; dirty = true; }
    if (dirty) {
      const ks = Object.keys(st.keys); if (ks.length > 600) for (const k of ks.slice(0, ks.length - 400)) delete st.keys[k];
      await env.DB.prepare("INSERT INTO kv (k, v) VALUES ('seen', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(JSON.stringify(st)).run();
    }
  } catch (e) { error = String(e.message || e).slice(0, 250); }
  if (!error && res.new === 0) await autoSyncStep(env, c).catch((e) => console.log('autosync', e && e.message));
  if (error !== (c.s.lx_error || '') || res.new > 0 || t - (+c.s.lx_ok_at || 0) > 60000) {
    await env.DB.batch([
      setSetting(env, 'lx_error', error), setSetting(env, 'lx_last', JSON.stringify(res)),
      ...(error ? [] : [setSetting(env, 'lx_ok_at', t)]), ...(res.new > 0 ? [setSetting(env, 'lx_new_at', t)] : []),
    ]);
  }
}

/** Automatic sync: every N minutes (Lamix Settings, 0 = off) one Lamix page is synced per quiet tick, so no single request gets heavy. */
async function autoSyncStep(env, c) {
  const every = (+c.s.auto_sync_min >= 0 && c.s.auto_sync_min !== undefined ? +c.s.auto_sync_min : 10) * 60;
  if (!every) return;
  const row = await env.DB.prepare("SELECT v FROM kv WHERE k = 'sync'").first();
  let st = row ? JSON.parse(row.v) : { phase: 'idle', at: 0, cursor: '' };
  if (st.phase === 'idle') { if (now() - st.at < every) return; st = { phase: 'ranges', at: now(), cursor: '', fails: 0 }; }
  if (st.phase === 'request') {
    const r = await env.DB.prepare("SELECT id FROM ranges WHERE id > ? AND pool_avail = 0 AND lamix_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM kv WHERE k = 'self-hidden:' || ranges.id) ORDER BY id LIMIT 1").bind(+st.cursor || 0).first();
    if (r) {
      try { await requestNumbers(env, c, r.id, +c.s.range_request_qty || 500); st.cursor = String(r.id); st.rfails = 0; }
      catch (e) {
        console.error('Auto request failed:', e.message);
        st.rfails = (st.rfails || 0) + 1;
        if (st.rfails >= 3) { st.cursor = String(r.id); st.rfails = 0; }   // asked 3 times: move on to the next range
      }
    } else st = { phase: 'idle', at: now(), cursor: '', fails: 0 };
  } else try {
    const out = st.phase === 'ranges' ? await syncRangesStep(env, c, st.cursor) : await syncNumbersStep(env, c, st.cursor);
    st.cursor = out.next || ''; st.fails = 0;
    if (!st.cursor) { if (st.phase === 'ranges') st.phase = 'numbers'; else st.phase = 'request'; }
  } catch (e) {
    // rate limit / network error: keep the same phase + cursor and ask the same page again on the next quiet tick
    console.error('Auto Sync failed:', e.message);
    st.fails = (st.fails || 0) + 1;
    if (st.fails >= 8) st = { phase: 'idle', at: now(), cursor: '', fails: 0 };
  }
  await env.DB.prepare("INSERT INTO kv (k, v) VALUES ('sync', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(JSON.stringify(st)).run();
}

/* ---------- ranges + numbers: chunked, one Lamix page per call (the admin page loops) ---------- */
async function page(env, c, key, cursor, extra = {}) {
  const [method, def] = DEFAULT_EP[key];
  let r;
  if (cursor) r = await lxRequest(c, 'GET', cursor, {}, 20000);
  else { try { r = await callWithFallback(env, c, key, extra, 20000); } catch (e) { if (![400, 422].includes(e.code) || !Object.keys(extra).length) throw e; r = await callWithFallback(env, c, key, {}, 20000); } }
  return { items: listFrom(r.data), next: nextLink(r.data, c) };
}
export async function syncRangesStep(env, c, cursor) {
  const { items, next } = await page(env, c, 'ranges', cursor, { include_empty: 1, with_empty: 1, all: 1 });
  const defPrice = +c.s.default_range_price || 0, st = [];
  for (const it of items) {
    const name = pick(it, ['name', 'range_name', 'range', 'title', 'prefix', 'code']);
    let lid = pick(it, ['id', 'range_id', 'uuid', 'code']) || name;
    if (!lid || !name) continue;
    let operator = pick(it, ['operator', 'operator_name', 'carrier', 'network']), country = pick(it, ['country', 'country_name', 'iso_country', 'iso']);
    if (/^unknown$/i.test(operator)) operator = ''; if (/^unknown$/i.test(country)) country = '';
    if (!country) country = guessCountry(name);
    const price = pick(it, ['price', 'rate', 'payout', 'cost']);
    st.push(env.DB.prepare(
      "INSERT INTO ranges (name, operator, country, price, lamix_id) VALUES (?,?,?,?,?) ON CONFLICT(lamix_id) DO UPDATE SET name = excluded.name, operator = CASE WHEN excluded.operator <> '' THEN excluded.operator ELSE ranges.operator END, country = CASE WHEN excluded.country <> '' THEN excluded.country ELSE ranges.country END"
    ).bind(name.slice(0, 100), operator.slice(0, 100), country.slice(0, 100), price !== '' && !isNaN(+price) ? +price : defPrice, String(lid).slice(0, 64)));
  }
  for (let i = 0; i < st.length; i += 90) await env.DB.batch(st.slice(i, i + 90));
  await setSetting(env, 'lx_range_sync_audit', JSON.stringify({     checked_at: new Date().toISOString(),     status: next ? 'partial' : 'page_completed',     ranges_checked: items.length })).run();  return {     count: items.length,     next: next || null };
}
const numberOf = (it) => normNumber(pick(it, ['number', 'phone_number', 'phone', 'msisdn', 'num']) || (typeof it === 'string' || typeof it === 'number' ? String(it) : ''));
export async function syncNumbersStep(env, c, cursor) {
  const paged = /^p:(\d+):(.*)$/.exec(cursor || ''), no = paged ? +paged[1] : 1, size = { per_page: 1000, limit: 1000 };
  const stamp = (await env.DB.prepare("SELECT v FROM kv WHERE k='sync-start'").first())?.v;
  const startedAt = !cursor ? now() : +stamp || now();
  if (!cursor) await env.DB.prepare("INSERT INTO kv(k,v) VALUES('sync-start',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").bind(String(startedAt)).run();
  const got = await page(env, c, 'numbers', paged ? '' : cursor, paged ? { ...size, page: no, offset: (no - 1) * 1000 } : size);
  const items = got.items, first = JSON.stringify(items[0] ?? '').slice(0, 300);
  const repeated = !!paged && first === paged[2];   // API ignored ?page= and sent the same page again
  const next = got.next || (!repeated && (!cursor || paged) && items.length >= 100 ? `p:${no + 1}:${first}` : '');
  const flat = [];
  for (const it of repeated ? [] : items) {
    if (it && typeof it === 'object' && isList(it.numbers)) {                       // a range that carries its own numbers
      for (const n of it.numbers) { const row = typeof n === 'object' ? { ...n } : { number: n }; for (const k of ['range', 'range_id', 'range_name', 'country']) if (row[k] === undefined && it[k] !== undefined) row[k] = it[k]; if (row.range_id === undefined && it.id !== undefined) row.range_id = it.id; if (row.range_name === undefined && it.name !== undefined) row.range_name = it.name; flat.push(row); }
    } else flat.push(it);
  }
  const byLid = {}, byName = {};
  for (const r of (await env.DB.prepare('SELECT id, lamix_id, name FROM ranges').all()).results) { if (r.lamix_id) byLid[r.lamix_id] = r.id; byName[r.name.toLowerCase()] = r.id; }
  const defPrice = +c.s.default_range_price || 0, touched = new Set();
  let added = 0, total = 0;
  const ins = [];
  for (const it of flat) {
    const num = numberOf(it); if (num.length < 6 || num.length > 15) continue; total++;
    const lid = typeof it === 'object' ? pick(it, ['range_id', 'rangeId', 'range_uuid', 'group_id']) : '';
    const rname = typeof it === 'object' ? pick(it, ['range_name', 'range', 'group', 'group_name', 'prefix', 'name_range']) : '';
    let rid = (lid && byLid[lid]) || (rname && byName[rname.toLowerCase()]) || (rname && byLid[rname]) || 0;
    if (!rid) {
      const label = rname || lid || 'Lamix numbers', key = lid || label;
      const country = (typeof it === 'object' && pick(it, ['country', 'country_name'])) || guessCountry(label);
      await env.DB.prepare('INSERT OR IGNORE INTO ranges (name, country, price, lamix_id) VALUES (?,?,?,?)').bind(label.slice(0, 100), country.slice(0, 100), defPrice, String(key).slice(0, 64)).run();
      rid = (await env.DB.prepare('SELECT id FROM ranges WHERE lamix_id = ?').bind(String(key).slice(0, 64)).first()).id;
      byLid[key] = rid; byName[label.toLowerCase()] = rid;
    }
    const ref = typeof it === 'object' ? pick(it, ['id', 'number_id', 'uuid']) : '';
    touched.add(rid);
    ins.push(env.DB.prepare("INSERT INTO numbers (range_id, phone, status, lamix_ref) VALUES (?,?, 'available', ?) ON CONFLICT(phone) DO UPDATE SET range_id = excluded.range_id WHERE numbers.range_id <> excluded.range_id AND numbers.allocated_to IS NULL AND numbers.agent_id IS NULL").bind(rid, num, ref || null));
  }
  for (let i = 0; i < ins.length; i += 90) for (const r of await env.DB.batch(ins.slice(i, i + 90))) added += r.meta.changes || 0;
  const listed = flat.map(numberOf).filter((p) => p.length >= 6 && p.length <= 15);
  await revive(env, listed);
  for (let i = 0; i < listed.length; i += 1000) await env.DB.prepare('UPDATE numbers SET seen_at = ? WHERE phone IN (SELECT value FROM json_each(?))').bind(now(), JSON.stringify(listed.slice(i, i + 1000))).run();
  await recountPool(env, [...touched]);
  // Last page of a COMPLETE sync: numbers (free or already given to users) that Lamix no longer lists are switched off,
  // so a range/number Lamix removed disappears from users' My Numbers too. A half-finished or failed sync never reaches this point.
  const capped = repeated && items.length >= 1000;
  let removed = 0, removedUsers = 0;
  if (!next && !capped && total > 0) {
    const lamixRange = 'range_id IN (SELECT id FROM ranges WHERE lamix_id IS NOT NULL)';
    const unseen = '(seen_at IS NULL OR seen_at < ?)';
    removed = (await env.DB.prepare(`UPDATE numbers SET status='revoked' WHERE status='available' AND allocated_to IS NULL AND agent_id IS NULL AND ${unseen} AND ${lamixRange}`).bind(startedAt).run()).meta.changes || 0;
    // Safety: if Lamix lists none of the numbers we handed out, its API simply does not list assigned numbers - then leave users alone.
    const held = await env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(seen_at >= ?),0) AS seen FROM numbers WHERE status='allocated'").bind(startedAt).first();
    if (!held.n || held.seen > 0) removedUsers = (await env.DB.prepare(`UPDATE numbers SET status='revoked' WHERE status='allocated' AND ${unseen} AND ${lamixRange}`).bind(startedAt).run()).meta.changes || 0;
    await env.DB.prepare("UPDATE ranges SET pool_avail = (SELECT COUNT(*) FROM numbers n WHERE n.range_id = ranges.id AND n.status = 'available' AND n.agent_id IS NULL)").run();
  }
  if (!next && capped) await env.DB.prepare("UPDATE ranges SET pool_avail = (SELECT COUNT(*) FROM numbers n WHERE n.range_id = ranges.id AND n.status = 'available' AND n.agent_id IS NULL)").run();
  removed += removedUsers;
  return { count: total, added, removed, removed_users: removedUsers, capped: !next && capped, next: next || null };
}
const revive = (env, phones) => env.DB.prepare("UPDATE numbers SET status = CASE WHEN allocated_to IS NOT NULL THEN 'allocated' ELSE 'available' END WHERE status='revoked' AND phone IN (SELECT value FROM json_each(?))").bind(JSON.stringify(phones)).run();
export async function recountPool(env, rangeIds) {
  const ids = [...new Set(rangeIds.filter(Boolean))];
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    await env.DB.prepare(`UPDATE ranges SET pool_avail = (SELECT COUNT(*) FROM numbers n WHERE n.range_id = ranges.id AND n.status = 'available' AND n.agent_id IS NULL) WHERE id IN (${part.map(() => '?').join(',')})`).bind(...part).run();
  }
}

/** "Request range": asks Lamix for numbers; whatever it returns right away goes into the pool (the rest appears after Sync). */
export async function requestNumbers(env, c, rangeId, qty) {
  qty = Math.max(1, Math.min(500, qty));
  const range = await env.DB.prepare('SELECT id, lamix_id, name FROM ranges WHERE id = ?').bind(rangeId).first();
  if (!range || !range.lamix_id) throw new LxError('Pick a range that was synced from Lamix.');
  const lid = String(range.lamix_id);
  const r = await callWithFallback(env, c, 'sign', { range_id: lid, range: lid, rangeId: lid, range_name: range.name, quantity: qty, count: qty, qty, amount: qty, limit: qty, number_count: qty }, 25000);
  let items = listFrom(r.data);
  if (!items.length && r.data && typeof r.data === 'object') for (const k of ['number', 'phone', 'phone_number', 'msisdn']) if (r.data[k]) { items = [r.data]; break; }
  const byLid = {}, byName = {};
  for (const x of (await env.DB.prepare('SELECT id, lamix_id, name FROM ranges').all()).results) { if (x.lamix_id) byLid[x.lamix_id] = x.id; byName[x.name.toLowerCase()] = x.id; }
  const ins = [], touched = new Set([range.id]);
  for (const it of items) {
    const num = normNumber(pick(it, ['number', 'phone_number', 'phone', 'msisdn']) || (typeof it === 'string' ? it : ''));
    if (num.length < 6 || num.length > 15) continue;
    const obj = it && typeof it === 'object';
    const rl = obj ? pick(it, ['range_id', 'rangeId', 'range_uuid', 'group_id']) : '', rn = obj ? pick(it, ['range_name', 'range', 'group', 'group_name', 'prefix', 'name_range']) : '';
    // A number that names its own range goes there. Only numbers without range info belong to the requested range.
    const rid = rl || rn ? (rl && byLid[rl]) || (rn && byName[rn.toLowerCase()]) || (rn && byLid[rn]) || 0 : range.id;
    if (!rid) continue;
    touched.add(rid);
    ins.push(env.DB.prepare("INSERT INTO numbers (range_id, phone, status, lamix_ref, seen_at) VALUES (?,?, 'available', ?, ?) ON CONFLICT(phone) DO UPDATE SET range_id = excluded.range_id, seen_at = excluded.seen_at WHERE numbers.range_id <> excluded.range_id AND numbers.allocated_to IS NULL AND numbers.agent_id IS NULL").bind(rid, num, (obj && pick(it, ['id', 'number_id', 'uuid'])) || num, now()));
  }
  let added = 0; for (let i = 0; i < ins.length; i += 90) for (const x of await env.DB.batch(ins.slice(i, i + 90))) added += x.meta.changes || 0;
  await revive(env, items.map((it) => normNumber(pick(it, ['number', 'phone_number', 'phone', 'msisdn']) || (typeof it === 'string' ? it : ''))));
  await env.DB.prepare('UPDATE ranges SET requested_at = ? WHERE id = ?').bind(now(), rangeId).run();
  await env.DB.prepare("UPDATE ranges SET pool_avail = (SELECT COUNT(*) FROM numbers n WHERE n.range_id = ranges.id AND n.status = 'available' AND n.agent_id IS NULL)").run();
  return added;
}
export const lxMessage = (e) => (e instanceof LxError || e instanceof Error ? e.message : String(e));
export { LxError, round4 };

export async function getLamixClients(env, c) {
    const r = await callWithFallback(
        env, c, 'clients', {}, 15000
    );

    return listFrom(r.data, [
        'clients', 'data', 'items', 'results'
    ]).map(client => ({
        id: client.id,
        username: client.username,
        name: client.name
    }));
}
