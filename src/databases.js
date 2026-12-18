import { fail } from './util.js';

/* Database status for Admin > Lamix API. The panel runs on Turso (libSQL); the connection comes from the
   TURSO_DATABASE_URL and TURSO_AUTH_TOKEN secrets in Cloudflare Pages. The token is never sent to the browser. */
const REQUIRED_TABLES = Object.freeze([
  'daily', 'kv', 'lamix_cli', 'numbers', 'payout_history', 'ranges',
  'sessions', 'settings', 'sms', 'user_rates', 'users',
]);

const TABLE_QUERY = `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${REQUIRED_TABLES.map(() => '?').join(',')})`;

function requireAdmin(u) {
  if (!u || u.role !== 'admin') fail('Not allowed.', 403);
}

const hostOf = (env) => {
  try { return new URL(String(env.TURSO_DATABASE_URL || '').trim().replace(/^libsql:/, 'https:')).host; } catch { return ''; }
};

async function inspectDatabase(env) {
  const result = {
    label: 'Turso Database',
    provider: 'Turso',
    host: hostOf(env),
    configured: !!(env.TURSO_DATABASE_URL && env.TURSO_AUTH_TOKEN),
    connected: false,
    status: 'not_connected',
    schema_ready: null,
    table_count: null,
    expected_table_count: REQUIRED_TABLES.length,
    missing_tables: [],
    latency_ms: null,
    checked_at: new Date().toISOString(),
    message: 'Not connected. Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in Cloudflare Pages and redeploy.',
  };
  if (!result.configured) return result;

  const started = Date.now();
  try {
    const ping = await env.DB.prepare('SELECT 1 AS ok').first();
    if (!ping || Number(ping.ok) !== 1) throw new Error('Unexpected result.');
    result.latency_ms = Date.now() - started;
    result.connected = true;

    const schema = await env.DB.prepare(TABLE_QUERY).bind(...REQUIRED_TABLES).all();
    const existing = new Set(schema.results.map((row) => row.name));
    result.missing_tables = REQUIRED_TABLES.filter((name) => !existing.has(name));
    result.table_count = REQUIRED_TABLES.length - result.missing_tables.length;
    result.schema_ready = result.missing_tables.length === 0;
    result.status = 'connected';
    result.message = result.schema_ready
      ? 'Connected to Turso. All panel tables are present.'
      : 'Connected to Turso, but some panel tables are missing: ' + result.missing_tables.join(', ') + '.';
  } catch (_) {
    result.status = 'error';
    result.message = result.connected
      ? 'Connected to Turso, but the table check failed.'
      : 'Connection to Turso failed. Check TURSO_DATABASE_URL and TURSO_AUTH_TOKEN.';
  }
  return result;
}

export async function databaseStatus({ env, u }) {
  requireAdmin(u);
  return { provider: 'Turso', primary: await inspectDatabase(env) };
}

export async function databaseTest({ env, u }) {
  requireAdmin(u);
  return { ok: true, database: await inspectDatabase(env) };
}
