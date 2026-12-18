/* Optional D1 connection status. The panel always continues to use its primary DB. */
(function () {
  'use strict';
  const bindings = ['DB_BACKUP_1', 'DB_BACKUP_2', 'DB_BACKUP_3'];

  window.AlphaDatabaseSettings = Object.freeze({
    async mount(container, helpers) {
      if (!container) return;
      const { get, post, esc, ico, act, ok, bad } = helpers;
      let state;
      container.className = 'card flat db-settings';
      container.innerHTML = '<h2>Database connections</h2><div class="db-loading" role="status">Checking Cloudflare D1 connections…</div>';

      function databaseRow(db) {
        const healthy = db.connected && db.status === 'connected';
        const stateText = healthy ? 'Connected' : db.status === 'error' ? 'Check failed' : 'Not connected';
        const tables = db.table_count === null ? '—' : `${db.table_count} / ${db.expected_table_count}`;
        const note = db.role === 'primary'
          ? (db.schema_ready ? 'Active panel database' : db.message)
          : (!db.configured ? 'Optional backup connection' : db.schema_ready ? 'Tables present · backup freshness not checked' : db.message);
        return `<tr data-db-row="${esc(db.binding)}">
          <td><strong>${db.role === 'primary' ? 'Primary' : esc(db.label)}</strong><small class="db-row-note">${esc(note)}</small></td>
          <td><span class="db-provider">${ico('database')} Cloudflare D1</span></td>
          <td><code>${esc(db.binding)}</code></td>
          <td>${esc(tables)}</td>
          <td><span class="db-status"><span class="status-dot ${healthy ? 'up' : db.status === 'error' ? 'down' : ''}"></span>${stateText}</span></td>
          <td><button type="button" class="btn small ghost" data-db-test="${esc(db.binding)}">Test connection</button></td>
        </tr>`;
      }

      function render() {
        if (!container.isConnected) return;
        const databases = [state.primary, ...state.backups];
        const connected = databases.filter((d) => d.connected && d.status === 'connected').length;
        container.innerHTML = `<div class="page-toolbar"><h2>Database connections <span class="badge" id="dbConnectedCount">${connected} / 4</span></h2><button type="button" class="btn small ghost" id="dbRefresh">${ico('refresh')} Refresh</button></div>
          <p class="db-intro">Your panel uses its primary Cloudflare D1 database. Three optional D1 connections are available for separate backups.</p>
          <div class="table-wrap"><table><thead><tr><th>Label</th><th>Provider</th><th>Connection</th><th>Panel tables</th><th>Status</th><th></th></tr></thead><tbody id="dbRows">${databases.map(databaseRow).join('')}</tbody></table></div>
          <p class="db-connection-result" id="dbCheckResult" aria-live="polite">Connection checks do not create or update a backup.</p>
          <div class="db-guides"><section><h3>Connect a backup database</h3>
            <p>Create a separate D1 database in Cloudflare, then add its connection to your project's <code>wrangler.toml</code> and push the update.</p>
            <label for="dbBackupSlot">Backup slot</label><select id="dbBackupSlot">${bindings.map((binding, i) => `<option value="${binding}">Backup database ${i + 1}</option>`).join('')}</select>
            <label for="dbBackupId">New backup database ID</label><input id="dbBackupId" placeholder="Paste the ID of the new backup database" autocomplete="off" spellcheck="false">
            <p class="muted">Keep your existing primary <code>DB</code> connection. Each backup needs its own database.</p>
            <div class="db-guide-actions"><button type="button" class="btn small" id="dbCopyBinding">${ico('copy')} Copy connection settings</button></div>
            <details><summary>View connection settings</summary><pre id="dbBindingPreview"></pre></details>
          </section><section><h3>Backups &amp; recovery</h3>
            <p>A connected backup is ready to receive a copy. This panel does not automatically copy data into these slots.</p>
            <p>Use Cloudflare's SQL export to save a backup, then import that file into an empty backup database. The project includes a full guide in <code>docs/D1_BACKUPS.md</code>.</p>
            <details><summary>Show backup command</summary><pre>npx wrangler d1 export sms-panel-db --remote --output=alpha-panel-backup.sql</pre><p>Run from the project folder after signing into Wrangler. Keep the exported file private; it contains panel data.</p></details>
            <p>Cloudflare also provides automatic recovery history through <a href="https://developers.cloudflare.com/d1/reference/time-travel/" target="_blank" rel="noopener noreferrer">D1 Time Travel</a>.</p>
            <a class="btn small ghost" href="https://dash.cloudflare.com/?to=/:account/d1" target="_blank" rel="noopener noreferrer">Open Cloudflare D1</a>
          </section></div>`;

        const slot = container.querySelector('#dbBackupSlot');
        const id = container.querySelector('#dbBackupId');
        const snippet = () => {
          const number = bindings.indexOf(slot.value) + 1;
          return `[[d1_databases]]\nbinding = "${bindings[number - 1]}"\ndatabase_name = "alpha-panel-backup-${number}"\ndatabase_id = "${id.value.trim() || 'REPLACE_WITH_BACKUP_DATABASE_ID'}"`;
        };
        const preview = () => { container.querySelector('#dbBindingPreview').textContent = snippet(); };
        slot.onchange = preview;
        id.oninput = preview;
        preview();
        container.querySelector('#dbCopyBinding').onclick = (event) => act(event.currentTarget, async () => {
          if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id.value.trim())) throw new Error('Paste the complete database ID from your new backup database first.');
          // IDs identify resources; they are not SQL usernames or passwords.
          await copyText(snippet());
          ok('Connection settings copied. Add them to wrangler.toml and push the update.');
        });
        container.querySelector('#dbRefresh').onclick = (event) => act(event.currentTarget, load);
        container.querySelectorAll('[data-db-test]').forEach((button) => {
          button.onclick = (event) => act(event.currentTarget, async () => {
            const result = await post('/api/admin/databases/test', { binding: button.dataset.dbTest });
            const db = result.database;
            if (!container.isConnected) return;
            if (db.role === 'primary') state.primary = db;
            else state.backups = state.backups.map((item) => item.binding === db.binding ? db : item);
            const row = container.querySelector(`[data-db-row="${db.binding}"]`);
            if (row) row.outerHTML = databaseRow(db);
            const all = [state.primary, ...state.backups];
            container.querySelector('#dbConnectedCount').textContent = `${all.filter((d) => d.connected && d.status === 'connected').length} / 4`;
            container.querySelector('#dbCheckResult').textContent = `${db.label}: ${db.message}`;
            // Replace only the status row, preserving the user's pending connection setup.
            const replacement = container.querySelector(`[data-db-test="${db.binding}"]`);
            replacement.onclick = button.onclick;
            if (db.connected && db.status === 'connected') ok(`${db.label}: connection checked.`);
            else bad(new Error(db.message));
          });
        });
      }

      async function load() {
        state = await get('/api/admin/databases');
        render();
      }
      try { await load(); }
      catch (error) {
        if (container.isConnected) container.innerHTML = `<h2>Database connections</h2><p class="db-error">${esc(error.message || 'Could not check the database connections.')}</p><button class="btn small ghost" type="button" id="dbRetry">Retry</button>`;
        const retry = container.querySelector('#dbRetry');
        if (retry) retry.onclick = (event) => act(event.currentTarget, load);
      }
    }
  });

  async function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    const field = document.createElement('textarea');
    field.value = text; field.style.position = 'fixed'; field.style.opacity = '0';
    document.body.appendChild(field); field.select();
    try { if (!document.execCommand('copy')) throw new Error('Copy is unavailable in this browser. Use the connection settings below.'); }
    finally { field.remove(); }
  }
})();
