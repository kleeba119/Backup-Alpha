# Alpha Panel on Turso (fresh panel)

1. Turso: create a token with **Full access** (read and write) for your database.
2. GitHub: push this project to a NEW repository.
3. Cloudflare: Workers & Pages -> Create application -> at the bottom click **"Looking to deploy Pages? Get started"** -> **Import an existing Git repository** -> pick the new repository.
   Framework preset: None. Build command: leave empty. Build output directory: `public`.
4. Pages project -> Settings -> Variables and Secrets (Production), add as **Secret**:
   - `TURSO_DATABASE_URL` = your `libsql://...turso.io` URL
   - `TURSO_AUTH_TOKEN` = the full-access token
5. Redeploy. The tables are created automatically on the first request.
6. Open the site: it asks you to create the first admin. Then Settings -> add the Lamix key.

Do not put the token in any file or in chat.

## Check before going live
`npm test` runs the whole panel against a local SQLite copy that behaves like Turso (no internet needed).

## Backup
Turso dashboard -> Database -> Backups / point-in-time restore. Also export the database before big changes.

## Rollback
Cloudflare Pages -> Deployments -> choose the previous deployment -> Rollback. Database changes are not undone by this; restore from the Turso backup if needed.

## Limits (Turso free plan)
500M rows read, 10M rows written, 5 GB storage per month. Over the limit, queries fail until the next month or an upgrade.
