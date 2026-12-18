import { fail } from './util.js';

const DATABASES = Object.freeze([
  { binding: 'DB', label: 'Primary Database', role: 'primary' },
  { binding: 'DB_BACKUP_1', label: 'Backup Database 1', role: 'backup' },
  { binding: 'DB_BACKUP_2', label: 'Backup Database 2', role: 'backup' },
  { binding: 'DB_BACKUP_3', label: 'Backup Database 3', role: 'backup' },
]);

const REQUIRED_TABLES = Object.freeze([
  'daily', 'kv', 'lamix_cli', 'numbers', 'ranges',
  'sessions', 'settings', 'sms', 'user_rates', 'users',
]);

const TABLE_QUERY = `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${REQUIRED_TABLES.map(() => '?').join(',')})`;

function requireAdmin(u) {
  if (!u || u.role !== 'admin') {
    fail('Not allowed.', 403);
  }
}

async function inspectDatabase(env, definition) {
  const db = env[definition.binding];

  const result = {
    ...definition,
    provider: 'Cloudflare D1',
    configured: !!db,
    connected: false,
    status: 'not_connected',
    schema_ready: null,
    table_count: null,
    expected_table_count: REQUIRED_TABLES.length,
    missing_tables: [],
    checked_at: new Date().toISOString(),
    message: `Not connected. Add the ${definition.binding} D1 binding in Cloudflare and redeploy.`,
  };

  if (!db) return result;

  if (typeof db.prepare !== 'function') {
    return {
      ...result,
      status: 'error',
      message: 'This binding is not a D1 database. Check its Cloudflare configuration.',
    };
  }

  try {
    const ping = await db.prepare('SELECT 1 AS ok').first();

    if (!ping || Number(ping.ok) !== 1) {
      throw new Error('Connection check did not return the expected result.');
    }

    result.connected = true;

    const schema = await db
      .prepare(TABLE_QUERY)
      .bind(...REQUIRED_TABLES)
      .all();

    if (
      !schema ||
      schema.success === false ||
      !Array.isArray(schema.results)
    ) {
      throw new Error('Schema check failed.');
    }

    const existing = new Set(
      schema.results.map((row) => row.name)
    );

    result.missing_tables = REQUIRED_TABLES.filter(
      (name) => !existing.has(name)
    );

    result.table_count =
      REQUIRED_TABLES.length - result.missing_tables.length;

    result.schema_ready =
      result.missing_tables.length === 0;

    result.status = 'connected';

    result.message = result.schema_ready
      ? (
          definition.role === 'primary'
            ? 'Connected. All panel tables are present.'
            : 'Connected. Panel tables are present; this check does not verify backup data or freshness.'
        )
      : 'Connected. Some panel tables are missing; no backup data has been verified.';

  } catch (_) {
    result.status = 'error';

    result.message = result.connected
      ? 'Connection succeeded, but the table check failed. Check this database in Cloudflare D1.'
      : 'Connection check failed. Check this D1 binding and its availability in Cloudflare.';
  }

  return result;
}

export async function databaseStatus({ env, u }) {
  requireAdmin(u);

  const [primary, ...backups] = await Promise.all(
    DATABASES.map((database) =>
      inspectDatabase(env, database)
    )
  );

  return {
    provider: 'Cloudflare D1',
    primary,
    backups,
    automatic_replication: false,
  };
}

export async function databaseTest({ env, u, body }) {
  requireAdmin(u);

  const definition = DATABASES.find(
    (database) => database.binding === (body && body.binding)
  );

  if (!definition) {
    fail('Select a valid database connection.');
  }

  return {
    ok: true,
    database: await inspectDatabase(env, definition),
  };
}
