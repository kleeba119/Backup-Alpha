# Alpha Panel on Turso (fresh panel)

1. Turso: create a token with **Full access** (read and write) for your database.
2. GitHub: push this project to a NEW repository.
3. Cloudflare: Workers & Pages -> Create application -> **Import a repository** (Git) -> pick the new repository.
   Build command: leave empty. Deploy command: `npx wrangler deploy` (default).
4. After the first deploy: the Worker -> Settings -> Variables and Secrets, add as **Secret**:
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
Cloudflare Worker -> Deployments -> choose the previous version -> Rollback. Database changes are not undone by this; restore from the Turso backup if needed.

## Limits (Turso free plan)
500M rows read, 10M rows written, 5 GB storage per month. Over the limit, queries fail until the next month or an upgrade.
