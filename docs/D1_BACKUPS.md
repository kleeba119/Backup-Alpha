# Alpha Panel — D1 connections and backups

## What Database Settings shows

The panel continues to use its existing Cloudflare D1 binding, `DB`, for every normal panel operation. The existing primary database ID and all of its data are preserved.

The admin Database Settings page provides three optional connection slots:

| Connection | Binding |
| --- | --- |
| Primary Database | `DB` |
| Backup Database 1 | `DB_BACKUP_1` |
| Backup Database 2 | `DB_BACKUP_2` |
| Backup Database 3 | `DB_BACKUP_3` |

Each check runs `SELECT 1` and checks whether the ten expected panel table names are present. It does not read message contents, credentials, user records, or full-table row counts. The table count is the number of expected panel tables found, not all internal Cloudflare/SQLite tables.

**Connected means the database can be queried. It does not mean a backup was created or that its contents are current.** A missing binding displays **Not connected**. Backup slots are optional, and normal panel operation does not require them.

There is no automatic replication, automatic failover, or restore button in this update. Opening settings or testing a connection makes no database changes. The application does not ask for Cloudflare API tokens or SQL passwords.

## Connect an optional backup database

1. Create a separate D1 database in your Cloudflare account, for example `alpha-panel-backup-1`.
2. Copy that new database's ID.
3. Add the matching binding to the existing `wrangler.toml`, keeping the existing `DB` block unchanged. This project uses Wrangler configuration as its source of truth.
4. Commit/push the configuration and wait for the Pages deployment to complete.
5. Open **Database Settings** and choose **Test Connection**.

Use one distinct database per backup slot. Do not point a backup slot at the primary database. Add only slots you have actually created; never deploy placeholder IDs.

The examples below are commented out deliberately. To use a slot, paste its block into `wrangler.toml`, remove the leading `#` characters from that block, and replace its placeholder with that backup database's real ID.

```toml
# [[d1_databases]]
# binding = "DB_BACKUP_1"
# database_name = "alpha-panel-backup-1"
# database_id = "REPLACE_WITH_BACKUP_1_DATABASE_ID"

# [[d1_databases]]
# binding = "DB_BACKUP_2"
# database_name = "alpha-panel-backup-2"
# database_id = "REPLACE_WITH_BACKUP_2_DATABASE_ID"

# [[d1_databases]]
# binding = "DB_BACKUP_3"
# database_name = "alpha-panel-backup-3"
# database_id = "REPLACE_WITH_BACKUP_3_DATABASE_ID"
```

Cloudflare resource bindings are created in deployment configuration. Typing an ID into the panel cannot create or connect a Cloudflare resource. Binding names are shown because the D1 binding API does not expose a database's display name or UUID to the panel.

## Create a SQL backup

Run these commands in the project directory on your own computer. Node.js/npm must be installed. If you have not installed the project's tools or signed in yet:

```bash
npm install
npx wrangler login
```

Export the primary database to a local SQL file:

```bash
npx wrangler d1 export sms-panel-db --remote --output=alpha-panel-backup.sql
```

Use a new filename with a date for later exports so earlier copies remain available. If your primary database was renamed, use its configured name instead of `sms-panel-db`.

Cloudflare's native SQL export captures the database through its supported export mechanism. Export can temporarily block database queries, especially for a large database, so run it during a quiet period. The export command reports completion or failure; wait for successful completion before importing the file anywhere.

The SQL file contains panel data, including password hashes and saved settings. Keep it private and outside GitHub and the public web directory.

## Put a backup into one of the optional databases

Use an **empty, separate backup database**. Export/import is not a merge or synchronization mechanism, and importing a complete dump into an existing populated database may fail or conflict. Do not use the primary database as an import target.

After the SQL export above succeeds, choose the intended backup target:

```bash
npx wrangler d1 execute alpha-panel-backup-1 --remote --file=alpha-panel-backup.sql
```

For the second or third backup database, use its own name:

```bash
npx wrangler d1 execute alpha-panel-backup-2 --remote --file=alpha-panel-backup.sql
npx wrangler d1 execute alpha-panel-backup-3 --remote --file=alpha-panel-backup.sql
```

These imports write the SQL contents only to the named target. Read the displayed database name before confirming the command. After a successful import, the panel's connection test can confirm connectivity and the presence of expected tables; it does not certify all imported data. Verify important balances/record totals separately before relying on a backup.

For another dated copy, export a fresh SQL file and use a new empty target database, or keep the dated SQL file privately. This update does not erase/recycle existing backup databases for you.

## Built-in Cloudflare recovery

Cloudflare D1 Time Travel is enabled automatically for production D1 databases. Its documented recovery window is 7 days on the Workers Free plan or 30 days on the Paid plan. Restoring changes the database in place and overwrites its current state. Manage this recovery from Cloudflare; the panel does not trigger a restore.

The old `D1Database.dump()` binding method is only supported by databases from D1's alpha period. This panel therefore does not present it as a production backup download.

## API contract

- `GET /api/admin/databases` — authenticated admins only; returns `provider`, `primary`, three `backups`, and `automatic_replication: false`.
- `POST /api/admin/databases/test` — authenticated admins only, with the existing `x-panel: 1` request header and JSON `{ "binding": "DB_BACKUP_1" }`; returns `{ "ok": true, "database": { ... } }` when the check request was processed. Inspect `database.connected` and `database.status` for the check outcome: `ok` is not a claim that the connection worked.
- Accepted binding values are exactly `DB`, `DB_BACKUP_1`, `DB_BACKUP_2`, and `DB_BACKUP_3`. Other values return HTTP 400.
- Connection states are `connected`, `not_connected`, and `error`. `schema_ready` is `null` when it was not possible to inspect the schema, otherwise a boolean. A connected empty database has `schema_ready: false`.
- Each result includes a check timestamp. It is not a backup timestamp.

## Official references

- [Pages D1 bindings](https://developers.cloudflare.com/pages/functions/bindings/#d1-databases)
- [Pages Wrangler configuration](https://developers.cloudflare.com/pages/functions/wrangler-configuration/)
- [Wrangler D1 export/import commands](https://developers.cloudflare.com/workers/wrangler/commands/d1/)
- [Native D1 SQL export API](https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/export/)
- [D1 Time Travel and backups](https://developers.cloudflare.com/d1/reference/time-travel/)
- [D1 database binding API and legacy dump restriction](https://developers.cloudflare.com/d1/worker-api/d1-database/)
