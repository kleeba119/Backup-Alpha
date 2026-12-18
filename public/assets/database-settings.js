/* Turso database connection status (Admin > Lamix API). */
(function () {
  'use strict';
  window.AlphaDatabaseSettings = Object.freeze({
    async mount(container, helpers) {
      if (!container) return;
      const { get, post, esc, ico, act, ok, bad } = helpers;
      let db;
      container.className = 'card flat db-settings';
      container.innerHTML = '<h2>Database</h2><div class="db-loading" role="status">Checking Turso connection…</div>';

      function render() {
        if (!container.isConnected) return;
        const healthy = db.connected && db.status === 'connected';
        const stateText = healthy ? 'Connected' : db.status === 'error' ? 'Check failed' : 'Not connected';
        const tables = db.table_count === null ? '—' : `${db.table_count} / ${db.expected_table_count}`;
        container.innerHTML = `<div class="page-toolbar"><h2>Database <span class="badge">Turso</span></h2><button type="button" class="btn small ghost" id="dbRefresh">${ico('refresh')} Test connection</button></div>
          <div class="table-wrap"><table><thead><tr><th>Provider</th><th>Server</th><th>Panel tables</th><th>Speed</th><th>Status</th></tr></thead><tbody><tr>
            <td><span class="db-provider">${ico('database')} Turso</span></td>
            <td><code>${esc(db.host || '—')}</code></td>
            <td>${esc(tables)}</td>
            <td>${db.latency_ms === null ? '—' : esc(db.latency_ms + ' ms')}</td>
            <td><span class="db-status"><span class="status-dot ${healthy ? 'up' : db.status === 'error' ? 'down' : ''}"></span>${stateText}</span></td>
          </tr></tbody></table></div>
          <p class="db-connection-result" aria-live="polite">${esc(db.message)}</p>
          <p class="muted">The connection is set with the <code>TURSO_DATABASE_URL</code> and <code>TURSO_AUTH_TOKEN</code> secrets in Cloudflare Pages (Settings → Variables and Secrets).</p>`;
        container.querySelector('#dbRefresh').onclick = (event) => act(event.currentTarget, async () => {
          const result = await post('/api/admin/databases/test', {});
          db = result.database;
          render();
          if (db.connected && db.status === 'connected') ok('Turso connection is working.'); else bad(new Error(db.message));
        });
      }

      try { db = (await get('/api/admin/databases')).primary; render(); }
      catch (error) {
        if (!container.isConnected) return;
        container.innerHTML = `<h2>Database</h2><p class="db-error">${esc(error.message || 'Could not check the database connection.')}</p>`;
      }
    },
  });
})();
