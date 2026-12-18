/* Alpha Panel (Cloudflare version) - single page app. No page reloads: every button talks to /api and only the changed part is redrawn. */
(function () {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ico = (n) => `<svg class="ico ico-${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${(window.ICONS || {})[n] || ''}</svg>`;
  const money = (v) => '$' + Number(v || 0).toFixed(4);
  const displayName = () => me && (me.display_label || me.display_name || me.username) || '';
  const noticeWarning = (r) => { if (r && r.warning) toast('Saved locally', r.warning, 'err'); };
  const fmt = (v, d = 0) => Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d });
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  class ApiErr extends Error { constructor(m, s) { super(m); this.status = s; } }

  async function api(method, path, body) {
    const r = await fetch(path, { method, credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json', 'x-panel': '1' }, body: body ? JSON.stringify(body) : undefined });
    let d = {}; try { d = await r.json(); } catch (e) { /* empty */ }
    if (r.status === 401 && d.auth && me) { me = null; boot(); throw new ApiErr('Session ended', 401); }
    if (!r.ok) throw new ApiErr(d.error || 'Request failed (' + r.status + ')', r.status);
    return d;
  }
  const get = (p, q) => api('GET', p + (q ? '?' + new URLSearchParams(q) : ''));
  const post = (p, b) => api('POST', p, b || {});

  /* ---------------------------------------------------------------- toasts */
  function toast(title, sub, kind) {
    const box = $('#toasts'); if (!box) return;
    const t = document.createElement('div'); t.className = 'toast';
    t.innerHTML = `<b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}`;
    if (kind === 'err') t.style.borderColor = 'var(--danger)';
    box.appendChild(t);
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 450); }, title.startsWith('New SMS') ? 4000 : 1000);
  }
  const ok = (m) => toast(m, '', 'ok'), bad = (e) => toast(e && e.message ? e.message : String(e), '', 'err');
  /** run an async action behind a button: disabled while it works, errors become toasts, the page is never redrawn */
  async function act(btn, fn) {
    if (btn) btn.disabled = true;
    try { return await fn(); } catch (e) { if (!(e instanceof ApiErr && e.status === 401)) bad(e); } finally { if (btn) btn.disabled = false; }
  }

  /* ---------------------------------------------------------------- state */
  let me = null, cfg = { panelName: 'Alpha Panel', pollSec: 5 }, current = null, cleanups = [];

  /* ---------------------------------------------------------------- boot / auth */
  async function boot() {
    stopEngine();
    const st = await fetch('/api/state', { cache: 'no-store' }).then((r) => r.json()).catch(() => null);
    if (!st) { $('#app').innerHTML = '<div class="auth-wrap"><div class="card login-box"><h1>Alpha Panel</h1><p>Cannot reach the server. Check your internet and refresh.</p></div></div>'; return; }
    document.body.className = 'is-auth';
    if (st.needsSetup) return authView(true);
    if (!st.signedIn) return authView(false);
    try { const m = await get('/api/me'); me = m.user; cfg = { panelName: m.panelName, pollSec: m.pollSec }; shell(); } catch (e) { authView(false); }
  }
  function authView(setup) {
    $('#app').innerHTML = `<div class="auth-wrap"><div class="card login-box flat">
      <h1>${setup ? 'Create admin account' : 'Alpha Panel'}</h1><p>${setup ? 'First run: choose the admin username and password.' : 'Sign in to your account'}</p>
      <div id="authErr"></div>
      <label>Username</label><input id="lu" autocomplete="username" autofocus>
      <label>Password</label><input id="lp" type="password" autocomplete="${setup ? 'new-password' : 'current-password'}">
      <button class="btn" id="lgo" type="button">${setup ? 'Create admin' : 'Sign in'}</button></div></div>`;
    const go = () => act($('#lgo'), async () => {
      try {
        if (setup) await post('/api/setup', { username: $('#lu').value.trim(), password: $('#lp').value });
        await post('/api/login', { username: $('#lu').value.trim(), password: $('#lp').value });
        boot();
      } catch (e) { $('#authErr').innerHTML = `<div class="alert err">${esc(e.message)}</div>`; }
    });
    $('#lgo').onclick = go; $('#lp').onkeydown = (e) => { if (e.key === 'Enter') go(); };
  }

  /* ---------------------------------------------------------------- shell */
  const NAV = {
    user: [['dashboard', 'Dashboard', 'dashboard'], ['payout', 'Payout Report', 'chart'], ['allocate', 'Self Allocate', 'sparkles'], ['inbox', 'SMS Inbox', 'mail'], ['numbers', 'My Numbers', 'signal'], ['cli', 'CLI Lookup', 'search'], ['transfer', 'Transfer Numbers', 'swap'], ['leaderboard', 'Leaderboard', 'trophy'], ['settings', 'My Settings', 'user']],
    agent: [['dashboard', 'Dashboard', 'dashboard'], ['team', 'My Team', 'users'], ['payout', 'Payout Report', 'chart'], ['allocate', 'Self Allocate', 'sparkles'], ['inbox', 'SMS Inbox', 'mail'], ['numbers', 'My Numbers', 'signal'], ['cli', 'CLI Lookup', 'search'], ['settings', 'My Settings', 'user']],
    admin: [['dashboard', 'Admin Dashboard', 'dashboard'], ['agents', 'Agents', 'users'], ['accounts', 'Agents and Users', 'users'], ['ranges', 'Lamix Numbers', 'plug'], ['allocation', 'Allocation', 'sparkles'], ['syncRanges', 'Sync Ranges', 'refresh'], ['priceSet', 'Price Set', 'chart'], ['panelReport', 'Panel Report', 'chart'], ['live', 'Live OTP', 'message'], ['lamix', 'Lamix API', 'settings'], ['settings', 'My Settings', 'user']],
  };
  function shell() {
    document.body.className = 'has-shell role-' + me.role;
    const nav = NAV[me.role] || NAV.user;
    $('#app').innerHTML = `<div class="overlay" id="overlay"></div>
    <aside class="sidebar" id="sidebar"><div class="sidebar-logo"><span class="logo-mark">${ico('crown')}</span><span class="logo-name">${esc(cfg.panelName)}</span></div>
      <nav class="nav" id="mainNav">${nav.map((n, i) => `<a href="#/${n[0]}" data-page="${n[0]}" style="--i:${i}">${ico(n[2])}<span>${esc(n[1])}</span></a>`).join('')}</nav>
      <div class="sidebar-bottom"><a href="#" class="signout" id="logout">${ico('logout')}<span>Sign Out</span></a></div></aside>
    <div class="main-wrapper"><header class="topbar"><div class="topbar-left"><button class="icon-btn menu-btn" id="menuBtn" aria-label="Menu">${ico('menu')}</button><h2 id="pageTitle"></h2></div>
      <div class="topbar-right">
        <div class="sms-counter" title="SMS received today"><span class="pulse-dot"></span><span class="sc-label">SMS TODAY</span><span class="sc-num" id="topSmsCount">0</span></div>
        <div class="dd-wrap"><button class="icon-btn" id="themeBtn" aria-label="Themes">${ico('palette')}</button><div class="dropdown theme-panel" id="themePanel"><div class="dd-title">Theme <span id="themeName"></span></div>
          <div class="swatches">${THEMES.map((t) => `<button type="button" class="swatch" data-theme="${t[0]}" data-pick="${t[0]}" title="${esc(t[1])}" aria-label="${esc(t[1])}"></button>`).join('')}</div></div></div>
        <div class="dd-wrap"><button class="icon-btn bell" id="bellBtn" aria-label="Notifications">${ico('bell')}<span class="bell-badge" id="bellBadge">0</span><span class="ripple"></span></button>
          <div class="dropdown notif-panel" id="notifPanel"><div class="dd-title">Notifications <button type="button" class="link-btn" id="notifClear">Clear</button></div><ul class="notif-list" id="notifList"><li class="empty">No new SMS yet</li></ul></div></div>
        <div class="user-profile"><div class="avatar">${esc(displayName().slice(0,1).toUpperCase())}</div><span class="user-name">${esc(displayName())}</span></div></div></header>
      <main class="content-area" id="mainContent"></main></div><a class="floating-crown" href="#/${me.role === 'user' ? 'leaderboard' : 'dashboard'}" aria-label="${me.role === 'user' ? 'Open leaderboard' : 'Back to dashboard'}">${ico('crown')}</a>`;
    $('#logout').onclick = async (e) => { e.preventDefault(); await post('/api/logout').catch(() => {}); me = null; boot(); };
    bindChrome();
    $('#mainNav').onclick = (e) => { if (e.target.closest('a[data-page]')) closeSb(); };
    window.removeEventListener('hashchange', route);
    window.addEventListener('hashchange', route);
    if (!location.hash || location.hash === '#') location.hash = '#/dashboard'; else route();
    startEngine();
  }
  function bindChrome() {
    const panels = [$('#themePanel'), $('#notifPanel')];
    const closeAll = (ex) => panels.forEach((p) => p !== ex && p.classList.remove('open'));
    const tog = (btn, panel, onOpen) => { btn.onclick = (e) => { e.stopPropagation(); closeAll(panel); panel.classList.toggle('open'); if (panel.classList.contains('open') && onOpen) onOpen(); }; panel.onclick = (e) => e.stopPropagation(); };
    document.onclick = () => closeAll();
    tog($('#themeBtn'), $('#themePanel')); tog($('#bellBtn'), $('#notifPanel'), () => { unread = 0; setBadge(); renderBell(); });
    $('#notifClear').onclick = () => { items = []; unread = 0; setBadge(); renderBell(); };
    $('#menuBtn').onclick = () => { if (window.innerWidth > 900) document.body.classList.toggle('sidebar-collapsed'); else { $('#sidebar').classList.toggle('open'); $('#overlay').classList.toggle('show'); } };
    $('#overlay').onclick = closeSb;
    const mark = (t) => { $$('.swatch').forEach((s) => s.classList.toggle('active', s.dataset.pick === t)); const n = THEMES.find((x) => x[0] === t); $('#themeName').textContent = n ? n[1] : t; };
    $$('.swatch').forEach((s) => s.onclick = (ev) => {
      const t = s.dataset.pick; document.documentElement.setAttribute('data-theme', t); try { localStorage.setItem('rooh_theme', t); } catch (e) { /* ignore */ } mark(t);
      window.dispatchEvent(new Event('rooh:theme'));
      const b = $('#themeBurst'); if (b) { b.style.setProperty('--bx', ev.clientX + 'px'); b.style.setProperty('--by', ev.clientY + 'px'); b.classList.remove('go'); void b.offsetWidth; b.classList.add('go'); }
    });
    mark(document.documentElement.getAttribute('data-theme') || 'dark-space');
  }
  const closeSb = () => { const s = $('#sidebar'), o = $('#overlay'); if (s) s.classList.remove('open'); if (o) o.classList.remove('show'); };

  /* ---------------------------------------------------------------- router: #/page - the URL never reloads */
  async function route() {
    if (!me) return;
    const name = (location.hash.replace(/^#\/?/, '').split('?')[0]) || 'dashboard';
    const nav = NAV[me.role] || NAV.user;
    const entry = nav.find((n) => n[0] === name) || (me.role === 'admin' && name === 'cli' ? ['cli', 'CLI Lookup', 'search'] : nav[0]);
    cleanups.splice(0).forEach((f) => { try { f(); } catch (e) { /* ignore */ } });
    $$('#mainNav a').forEach((a) => a.classList.toggle('active', a.dataset.page === entry[0]));
    $('#pageTitle').textContent = entry[0] === 'dashboard' ? (me.role === 'admin' ? 'Admin Panel' : 'My Dashboard') : entry[1]; baseTitle = $('#pageTitle').textContent + ' - ' + cfg.panelName; applyTitle();
    closeSb();
    const el = $('#mainContent'); el.dataset.page = entry[0]; const token = (current = {}); current = token;
    const ctx = { el, every: (fn, ms) => { const id = setInterval(fn, ms); cleanups.push(() => clearInterval(id)); }, onOtp: (fn) => { window.addEventListener('otp:new', fn); cleanups.push(() => window.removeEventListener('otp:new', fn)); }, alive: () => current === token };
    try { await PAGES[entry[0]](el, ctx); if(ctx.alive())window.scrollTo(0, 0); } catch (e) { if (ctx.alive() && !(e instanceof ApiErr && e.status === 401)) el.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; }
  }
  /** event delegation: one listener per page, survives redraws of its children */
  const on = (el, type, sel, fn) => { const handler = (e) => { const t = e.target.closest(sel); if (t && el.contains(t)) fn(e, t); }; el.addEventListener(type, handler); cleanups.push(() => el.removeEventListener(type, handler)); };
  const backLink = () => '<a class="page-back" href="#/dashboard">← Back to Dashboard</a>';
  /** small "Copied" bubble right above the tapped element; floats (position:fixed) so it takes no space */
  function copyPop(anchor) {
    if (!anchor || !anchor.getBoundingClientRect) return false;
    const r = anchor.getBoundingClientRect(), p = document.createElement('div');
    p.className = 'copy-pop'; p.textContent = 'Copied'; document.body.appendChild(p);
    const w = p.offsetWidth, h = p.offsetHeight;
    p.style.left = Math.max(6, Math.min(window.innerWidth - w - 6, r.left + r.width / 2 - w / 2)) + 'px';
    p.style.top = Math.max(6, r.top - h - 6) + 'px';
    setTimeout(() => p.remove(), 800);
    return true;
  }
  async function copyText(value, anchor) {
    if (!value) return;
    if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(value);
    else {
      const field = document.createElement('textarea'); field.value = value; field.style.cssText = 'position:fixed;left:-9999px';
      document.body.appendChild(field); field.select();
      const copied = document.execCommand('copy'); field.remove();
      if (!copied) throw new Error('Copy is unavailable in this browser. Select and copy the number manually.');
    }
    if (!copyPop(anchor)) toast('Copied', '', 'ok');
  }
  const countryInfo = (country, name = '') => {
    if (window.AlphaCountries && typeof window.AlphaCountries.country === 'function') return window.AlphaCountries.country(country,name);
    return {iso:'',dial:'',flag:''};
  };
  const countryFlag = (country, name = '') => countryInfo(country,name).flag || '';
  const rangeIdentity = (country, name = '') => {
    const c = countryInfo(country,name), dial=String(c.dial || '');
    return `<span class="range-identity">${c.flag ? `<span class="range-flag">${c.flag}</span>` : ''}${dial ? `<span class="country-code">${esc(dial.startsWith('+') ? dial : '+'+dial)}</span>` : ''}<span class="range-name">${esc(name)}</span></span>`;
  };
  const statCard = (icon, label, value, live, dec) => `<div class="card stat-card"><div class="stat-icon">${ico(icon)}</div><div><div class="stat-label">${label}</div><div class="stat-value" ${live ? `data-live="${live}"` : ''} data-dec="${dec || 0}">${value}</div></div></div>`;
  const pager = (page, pages) => pages <= 1 ? '' : `<div class="pager" style="display:flex;gap:6px;flex-wrap:wrap;justify-content:center;margin-top:16px">${page > 1 ? `<button class="btn small ghost" data-p="${page - 1}">‹ Prev</button>` : ''}${
    Array.from({ length: Math.min(7, pages) }, (_, i) => { const s = Math.max(1, Math.min(page - 3, pages - 6)); const n = s + i; return `<button class="btn small ${n === page ? 'active' : 'ghost'}" data-p="${n}">${n}</button>`; }).join('')}${page < pages ? `<button class="btn small ghost" data-p="${page + 1}">Next ›</button>` : ''}</div>`;
  const smsTable = (rows, showUser) => `<div class="table-wrap"><table><thead><tr><th>Time</th>${showUser ? '<th>User</th>' : ''}<th>Number</th><th>CLI</th><th>Range</th><th>Rate</th><th>Message</th></tr></thead><tbody>${rows.map((r) => `<tr><td style="white-space:nowrap">${esc(r.at)}</td>${showUser ? `<td>${esc(r.user)}</td>` : ''}<td>${esc(r.number)}</td><td>${esc(r.cli)}</td><td>${esc(r.range)}</td><td>${money(r.rate)}</td><td class="msg">${esc(r.message)}</td></tr>`).join('')}</tbody></table>${rows.length ? '' : '<div class="empty">No OTP found.</div>'}</div>`;
  const applySelect = (id) => `<select id="${id}" title="Also change OTPs that were already received?" style="padding:6px;font-size:12px;width:auto"><option value="all">Update all received OTPs</option><option value="today">Update today's OTPs only</option><option value="none">New OTPs only</option></select>`;
  /** loops /api/reprice chunk by chunk (each request is tiny) and returns a text for the toast */
  async function repriceAll(target, since) {
    if (since === 'none') return ' New OTPs use the new price.';
    let last = 0, changed = 0, delta = 0;
    for (;;) { const r = await post('/api/reprice', { ...target, since, last_id: last }); changed += r.changed; delta += r.delta; last = r.last_id; if (r.done) break; }
    return changed ? ` ${changed} received OTP(s) re-priced (user earnings ${delta >= 0 ? '+' : '-'}$${Math.abs(delta).toFixed(4)}).` : ' No received OTP needed a change.';
  }

  /* ================================================================ PAGES */
  const PAGES = {};

  PAGES.dashboard = async (el, ctx) => {
    const d = await get('/api/dashboard');
    if (!ctx.alive()) return;
    if (me.role === 'admin') {
      el.innerHTML = `<div class="grid cols-4 dashboard-stats admin-stats">${statCard('message', 'SMS today', fmt(d.today.cnt), 'sms_today')}${statCard('users', 'All accounts', fmt(d.users))}${statCard('signal', 'Pool numbers', fmt(d.pool))}${statCard('sparkles', 'Allocated', '0', 'allocated')}</div><div id="usersBox"></div><div id="dashboardRanges"></div><div id="masterPool"></div>`;
    const clientBox = document.createElement('div');
clientBox.className = 'card';
clientBox.innerHTML = `
    <h3>Lamix Clients</h3>
    <button class="btn" id="syncLamixClients">
        Sync Clients
    </button>
    <div id="lamixClientList" style="margin-top:12px">
        Click Sync Clients to fetch accounts.
    </div>
`;

$('#usersBox', el).before(clientBox);

$('#syncLamixClients', clientBox).onclick = async () => {
    const btn = $('#syncLamixClients', clientBox);
    const list = $('#lamixClientList', clientBox);

    btn.disabled = true;
    btn.textContent = 'Syncing...';

    try {
        const result = await get('/api/admin/lamix/clients');

        list.innerHTML = `
            <p>Total Clients: ${result.clients.length}</p>
            ${result.clients.map(c => `
                <div style="padding:8px">
                    ${esc(c.username)}
                </div>
            `).join('')}
        `;
    } catch (e) {
        list.textContent = e.message || 'Sync failed';
    } finally {
        btn.disabled = false;
        btn.textContent = 'Sync Clients';
    }
};
      const data = await usersView($('#usersBox', el), me, { part: 'forms' });
      if (!ctx.alive()) return;
      setLive('allocated', data.users.reduce((n, u) => n + Number(u.nums || 0), 0), 0);
      await adminRangesView($('#dashboardRanges', el), ctx);
      return;
    }
    el.innerHTML = `<div class="card welcome-card"><div class="welcome-copy"><h1>Welcome back, ${esc(displayName())}</h1><p>Here is how today is going.</p></div><span class="welcome-live"><i class="pulse-dot"></i>Live – updates automatically</span></div>
      <div class="grid cols-3 dashboard-stats">${statCard('wallet', "Today's Earnings", money(d.today.earn), 'earn_today', 4)}${statCard('message', "Today's OTPs", fmt(d.today.cnt), 'sms_today')}${statCard('signal', 'Allocated Ranges', fmt(d.ranges))}</div>
      <div class="card quote-card"><div class="q-mark">&ldquo;</div><div class="q-text"></div><div class="q-by"></div><div class="q-bar"><i></i></div></div>`;
    quotes($('.quote-card', el), ctx);
  };

  PAGES.allocate = async (el, ctx) => {
    let data = await get('/api/ranges'), q = '';
    if (!ctx.alive()) return;
    const draw = () => {
      const list = data.ranges.filter((r) => !r.hidden).filter((r) => !q || (r.name + ' ' + r.country + ' ' + (countryInfo(r.country,r.name).dial || '')).toLowerCase().includes(q));
      $('#rList',el).innerHTML = list.map((r) => { const max = Math.min(100, r.avail); return `<div class="alloc-row" data-id="${r.id}"><span class="alloc-flag">${countryInfo(r.country,r.name).flag || '--'}</span><div class="alloc-main"><div class="alloc-name">${esc(r.name)}</div><div class="alloc-meta">Available <b>${fmt(r.avail)}</b> · Yours <b>${fmt(r.mine)}</b></div><div class="alloc-controls">${r.avail > 0 ? `<input type="number" min="1" max="${max}" placeholder="1-${max}" class="qty" aria-label="Quantity for ${esc(r.name)}"><button class="btn small ghost" data-max="${max}">Max</button><button class="btn small" data-go="1">+ Allocate</button>` : data.canRequest && r.lamix ? '<button class="btn small" data-req="1">Request range</button>' : '<span class="muted">No free numbers</span>'}</div></div></div>`; }).join('') || '<div class="empty">No ranges.</div>';
      $('#rangeTotal',el).textContent = `${data.ranges.filter((r) => !r.hidden).length} ranges`;
    };
    el.innerHTML = `${backLink()}<div class="card allocation-search"><h2>Self Allocate <span class="badge" id="rangeTotal">${data.ranges.filter((r) => !r.hidden).length} ranges</span></h2><div class="search-field">${ico('search')}<input id="rq" placeholder="Search range..." aria-label="Search range"></div></div><div class="card alloc-list" id="rList"></div>
      <details class="card allocation-prefix"><summary>Allocate by prefix</summary><div class="inline-form"><div><label for="pfx">Number prefix</label><input id="pfx" placeholder="Prefix, e.g. 6010" inputmode="numeric"></div><div><label for="pfR">Range</label><select id="pfR"><option value="0">All ranges</option>${data.ranges.filter((r) => !r.hidden).map((r) => `<option value="${r.id}">${esc(r.name)}</option>`).join('')}</select></div><div><label for="pfQ">Quantity</label><input id="pfQ" type="number" min="1" value="50"></div><button class="btn small" id="pfGo" type="button">Allocate</button></div><p class="muted">Enter at least 2 leading digits.</p></details>`;
    draw();
    const reload = async () => { data=await get('/api/ranges'); if(ctx.alive())draw(); };
    $('#pfGo',el).onclick=(e)=>act(e.currentTarget,async()=>{const r=await post('/api/allocate-prefix',{prefix:$('#pfx',el).value,range_id:+$('#pfR',el).value,qty:+$('#pfQ',el).value});ok(r.msg);noticeWarning(r);await reload();});
    $('#rq',el).oninput=(e)=>{q=e.target.value.trim().toLowerCase();draw();};
    on(el,'click','[data-max]',(e,b)=>{$('.qty',b.closest('[data-id]')).value=b.dataset.max;});
    on(el,'click','[data-go]',(e,b)=>act(b,async()=>{const row=b.closest('[data-id]'),id=+row.dataset.id,qty=+$('.qty',row).value;if(!Number.isInteger(qty)||qty<1)throw new Error('Enter a whole quantity of at least 1.');const r=await post('/api/allocate',{range_id:id,qty});ok(`Allocated ${r.added} number(s).`);noticeWarning(r);await reload();}));
    on(el,'click','[data-req]',(e,b)=>act(b,async()=>{const r=await post('/api/request-range',{range_id:+b.closest('[data-id]').dataset.id});ok(r.added?`${r.added} new numbers in the pool`:'Requested — numbers appear after the next sync');await reload();}));
  };

  PAGES.numbers = async (el, ctx) => {
    let page=1,tab='all',q='',range=0,locked=false,hideUsed=false,rows=[],total=0,trim=0,plus=false,loadVersion=0;
    const formatKey=`alpha_number_format_${me.id}`;
    try { const p=JSON.parse(localStorage.getItem(formatKey)||'{}');trim=[1,2,3].includes(p.trim)?p.trim:0;plus=p.plus===true; } catch (_) { /* use full numbers */ }
    const clearKey=`alpha_cleared_${me.id}`;let cleared=new Set();
    try { cleared=new Set(JSON.parse(localStorage.getItem(clearKey)||'[]')); } catch (_) { /* none cleared */ }
    const saveCleared=()=>{try{localStorage.setItem(clearKey,JSON.stringify([...cleared]));}catch(_){}};
    const selected=new Set(),available=await get('/api/ranges');if(!ctx.alive())return;
    const owned=available.ranges.filter((r)=>r.mine>0),ownedCount=owned.reduce((n,r)=>n+r.mine,0);
    el.innerHTML=`${backLink()}<div class="card number-ranges accent-card"><div class="page-toolbar"><div class="toolbar-title">${ico('hotspot')}<h2>Ranges <span class="badge" id="nRangeSummary">${owned.length} ranges · ${fmt(ownedCount)} numbers</span></h2></div></div><div class="number-range-grid"><button class="range-chip active" data-range="0">${ico('star')}<span>All ranges</span><small>${fmt(ownedCount)}</small></button><button class="range-chip locked" data-range="locked">${ico('lock')}<span>Locked</span><small id="nLockedTotal">0</small></button>${owned.map((r)=>`<button class="range-chip" data-range="${r.id}" title="${esc(r.name)}">${rangeIdentity(r.country,r.name)}<small>${fmt(r.mine)}</small></button>`).join('')}</div></div>
      <div class="card number-toolbar"><div class="toolbar-title">${ico('hotspot')}<h2>Numbers<span id="nName"></span> <span class="badge" id="nTot">0</span></h2></div><div class="toolbar-actions"><input id="nq" placeholder="Search number..." inputmode="numeric" aria-label="Search number"><label class="check-inline hide-used"><input id="nHide" type="checkbox"> Hide used</label>${[1,2,3].map((n)=>`<button class="btn small ghost format-toggle" data-trim="${n}" aria-pressed="false" title="Remove ${n} leading digit${n>1?'s':''}">-${n}</button>`).join('')}<button class="btn small ghost format-toggle" id="nPlus" aria-pressed="false" title="Add + before numbers">+</button><button class="btn small ghost" id="nTools">${ico('copy')} Copy tools</button><button class="btn small" id="nCopyAll">${ico('copy')} Copy all</button></div><div class="number-copy-tools" id="nCopyTools" hidden><button class="btn small ghost" id="nResetUsed">Mark shown as fresh</button><p class="muted">The -1 / -2 / -3 and + buttons change displayed and copied numbers. Your full allocated numbers stay saved.</p></div></div>
      <div class="card number-results accent-card"><div class="page-toolbar"><label class="check-inline"><input id="nAll" type="checkbox"> <span id="nSelected">Select all shown</span></label><div class="number-tabs">${[['all','All'],['fresh','Fresh'],['used','Used'],['received','Received']].map(([v,l])=>`<button class="btn small ${v==='all'?'active':'ghost'}" data-tab="${v}">${l}</button>`).join('')}</div></div><div id="nSelectionBar" class="number-selection-bar" hidden><span id="nSelectionCount"></span>${me.role==='user'?'<input id="nTransferTo" placeholder="Username to transfer to..." aria-label="Transfer selected numbers to username" autocomplete="off"><button class="btn small selection-action transfer" id="nTransferSelected" disabled>Transfer</button>':''}<button class="btn small selection-action copy" id="nCopySelected">${ico('copy')} Copy selected</button><button class="btn small selection-action lock" id="nLockSelected">${ico('lock')} Lock selected</button><button class="btn small selection-action unlock" id="nUnlockSelected">${ico('unlock')} Unlock</button><button class="btn small selection-action clear-hl" id="nClearHighlight">Clear Highlight</button><button class="btn small selection-action revoke" id="nRevokeSelected">${ico('trash')} Revoke to ${me.parent_id?'agent stock':'master pool'}</button><button class="selection-clear" id="nClearSelected" aria-label="Clear selection">×</button></div><div id="nBody"></div><div id="nPager"></div></div>`;
    const displayed=(phone)=>(plus?'+':'')+String(phone).replace(/\D/g,'').slice(trim);
    const formatButtons=()=>{ $$('[data-trim]',el).forEach((b)=>{const active=+b.dataset.trim===trim;b.classList.toggle('active',active);b.classList.toggle('ghost',!active);b.setAttribute('aria-pressed',String(active));});const b=$('#nPlus',el);b.classList.toggle('active',plus);b.classList.toggle('ghost',!plus);b.setAttribute('aria-pressed',String(plus));try{localStorage.setItem(formatKey,JSON.stringify({trim,plus}));}catch(_){} };
    const updateSelection=()=>{const chosen=rows.filter((r)=>selected.has(r.id)),count=chosen.length,hasLocked=chosen.some((r)=>r.locked);const revoke=$('#nRevokeSelected',el);revoke.disabled=hasLocked||!count;revoke.title=hasLocked?'Unlock selected numbers before revoking them':'';const transfer=$('#nTransferSelected',el);if(transfer){transfer.disabled=hasLocked||!count||!$('#nTransferTo',el).value.trim();transfer.title=hasLocked?'Unlock selected numbers before transfer':'';}$('#nSelected',el).textContent=count?`${count} selected`:'Select all shown';$('#nSelectionCount',el).textContent=`${count} selected`;$('#nSelectionBar',el).hidden=count===0;$('#nAll',el).checked=rows.length>0&&count===rows.length;$('#nAll',el).indeterminate=count>0&&count<rows.length;$$('.number-tile',el).forEach((tile)=>{const checked=selected.has(+tile.dataset.id);tile.classList.toggle('selected',checked);$('.number-select',tile).checked=checked;});};
    const draw=()=>{ $('#nBody',el).innerHTML=`<div class="number-grid">${rows.map((r)=>`<div class="number-tile ${r.used?(cleared.has(r.id)?'used-cleared':'used'):''} ${r.locked?'is-locked':''}" data-id="${r.id}"><div class="number-top"><input class="number-select" type="checkbox" aria-label="Select ${esc(r.phone)}" data-select="${r.id}"><button class="number-copy" data-copy="${esc(r.phone)}" data-copy-id="${r.id}" title="Copy ${esc(displayed(r.phone))}">${esc(displayed(r.phone))}</button><span class="number-sms ${r.sms?'received':''}">${fmt(r.sms)} SMS</span></div><div class="number-meta" title="${esc(r.range)}"><span class="number-owner">→ ${esc(displayName())}</span><button class="number-lock ${r.locked?'active':''}" data-lock="${r.id}" aria-label="${r.locked?'Unlock':'Lock'} ${esc(r.phone)}" title="${r.locked?'Unlock':'Lock'} number">${ico(r.locked?'lock':'unlock')}</button></div></div>`).join('')}</div>${rows.length?'':'<div class="empty">No numbers match these filters.</div>'}`;updateSelection();};
    const filters=()=>({tab,q,range_id:range,hide_used:hideUsed?1:0,locked:locked?1:0});
    const load=async()=>{const version=++loadVersion,d=await get('/api/my-numbers',{page,...filters()});if(!ctx.alive()||version!==loadVersion)return;page=d.page;rows=d.rows;total=d.total;selected.clear();$('#nTot',el).textContent=fmt(total);$('#nLockedTotal',el).textContent=fmt(d.lockedTotal||0);$('#nPager',el).innerHTML=pager(d.page,d.pages);draw();};
    const saveState=async(ids,state)=>{for(let i=0;i<ids.length;i+=500)await post('/api/my-numbers/state',{ids:ids.slice(i,i+500),...state});};
    const copyRows=async(items,anchor)=>{if(!items.length)throw new Error('There are no numbers to copy.');await copyText(items.map((r)=>displayed(r.phone)).join('\n'),anchor);try{await saveState(items.map((r)=>r.id),{used:true});}catch(e){throw new Error('Numbers copied, but the Used status could not be saved: '+e.message);}const ids=new Set(items.map((r)=>r.id));ids.forEach((id)=>cleared.delete(id));saveCleared();rows.forEach((r)=>{if(ids.has(r.id))r.used=true;});if(ctx.alive()){draw();if(hideUsed||tab==='fresh')await load();}};
    formatButtons();await load();
    let timer;$('#nq',el).oninput=(e)=>{clearTimeout(timer);const value=e.target.value.trim();timer=setTimeout(()=>{q=value;page=1;load().catch(bad);},300);};cleanups.push(()=>clearTimeout(timer));
    on(el,'click','[data-trim]',(e,b)=>{const n=+b.dataset.trim;trim=trim===n?0:n;formatButtons();draw();});
    $('#nPlus',el).onclick=()=>{plus=!plus;formatButtons();draw();};
    $('#nHide',el).onchange=(e)=>{hideUsed=e.target.checked;page=1;load().catch(bad);};
    on(el,'click','[data-tab]',(e,b)=>{tab=b.dataset.tab;page=1;$$('[data-tab]',el).forEach((x)=>x.className='btn small '+(x===b?'active':'ghost'));load().catch(bad);});
    on(el,'click','[data-range]',(e,b)=>{locked=b.dataset.range==='locked';range=locked?0:+b.dataset.range;page=1;$$('[data-range]',el).forEach((x)=>x.classList.toggle('active',x===b));$('#nName',el).textContent=locked?' · Locked':range?' · '+b.title:'';load().catch(bad);});
    on(el,'click','[data-p]',(e,b)=>{page=+b.dataset.p;load().catch(bad);});
    on(el,'click','[data-copy-id]',(e,b)=>act(b,()=>copyRows(rows.filter((r)=>r.id===+b.dataset.copyId),b)));
    on(el,'change','[data-select]',(e,b)=>{b.checked?selected.add(+b.dataset.select):selected.delete(+b.dataset.select);updateSelection();});
    $('#nAll',el).onchange=(e)=>{rows.forEach((r)=>e.target.checked?selected.add(r.id):selected.delete(r.id));updateSelection();};
    $('#nClearHighlight',el).onclick=()=>{const used=rows.filter((r)=>selected.has(r.id)&&r.used);if(!used.length)return ok('No used numbers selected.');used.forEach((r)=>cleared.add(r.id));saveCleared();selected.clear();draw();ok('Highlight cleared. Used status is unchanged.');};
    $('#nClearSelected',el).onclick=()=>{selected.clear();updateSelection();};
    $('#nCopySelected',el).onclick=(e)=>{const b=e.currentTarget;return act(b,()=>copyRows(rows.filter((r)=>selected.has(r.id)),b));};
    const refreshRanges=async()=>{const d=await get('/api/ranges');if(!ctx.alive())return;const mine=d.ranges.filter((r)=>r.mine>0),count=mine.reduce((n,r)=>n+r.mine,0);if(range&&!mine.some((r)=>r.id===range)){range=0;$('#nName',el).textContent='';}$('#nRangeSummary',el).textContent=`${mine.length} ranges · ${fmt(count)} numbers`;$('.number-range-grid',el).innerHTML=`<button class="range-chip ${!range&&!locked?'active':''}" data-range="0">${ico('star')}<span>All ranges</span><small>${fmt(count)}</small></button><button class="range-chip locked ${locked?'active':''}" data-range="locked">${ico('lock')}<span>Locked</span><small id="nLockedTotal">0</small></button>${mine.map((r)=>`<button class="range-chip ${range===r.id?'active':''}" data-range="${r.id}" title="${esc(r.name)}">${rangeIdentity(r.country,r.name)}<small>${fmt(r.mine)}</small></button>`).join('')}`;await load();};
    if(me.role==='user'){$('#nTransferTo',el).oninput=updateSelection;$('#nTransferSelected',el).onclick=(e)=>act(e.currentTarget,async()=>{const chosen=rows.filter((r)=>selected.has(r.id)),username=$('#nTransferTo',el).value.trim();if(!chosen.length||!username)throw new Error('Select numbers and enter a username.');if(chosen.some((r)=>r.locked))throw new Error('Unlock selected numbers before transfer.');if(!confirm(`Transfer ${chosen.length} selected number(s) to ${username}?`))return;const r=await post('/api/transfer',{username,ids:chosen.map((r)=>r.id)});ok(r.msg);noticeWarning(r);$('#nTransferTo',el).value='';selected.clear();await refreshRanges();});}
    $('#nRevokeSelected',el).onclick=(e)=>act(e.currentTarget,async()=>{const chosen=rows.filter((r)=>selected.has(r.id));if(!chosen.length)throw new Error('Select numbers first.');if(chosen.some((r)=>r.locked))throw new Error('Unlock selected numbers before revoking them.');const destination=me.parent_id?'your agent’s stock':'the master pool';if(!confirm(`Revoke ${chosen.length} selected number(s) to ${destination}? You will no longer own these numbers.`))return;const r=await post('/api/my-numbers/revoke',{ids:chosen.map((r)=>r.id)});ok(r.msg);noticeWarning(r);selected.clear();await refreshRanges();});
    $('#nTools',el).onclick=()=>{$('#nCopyTools',el).hidden=!$('#nCopyTools',el).hidden;};
    $('#nResetUsed',el).onclick=(e)=>act(e.currentTarget,async()=>{const ids=rows.filter((r)=>r.used).map((r)=>r.id);if(!ids.length)return ok('Shown numbers are already fresh.');await saveState(ids,{used:false});await load();ok('Shown numbers marked fresh.');});
    const lockSelected=async(value)=>{const ids=rows.filter((r)=>selected.has(r.id)).map((r)=>r.id);if(!ids.length)throw new Error('Select numbers first.');await saveState(ids,{locked:value});await load();ok(value?'Selected numbers locked.':'Selected numbers unlocked.');};
    $('#nLockSelected',el).onclick=(e)=>act(e.currentTarget,()=>lockSelected(true));$('#nUnlockSelected',el).onclick=(e)=>act(e.currentTarget,()=>lockSelected(false));
    on(el,'click','[data-lock]',(e,b)=>act(b,async()=>{const r=rows.find((x)=>x.id===+b.dataset.lock);if(!r)return;await saveState([r.id],{locked:!r.locked});await load();}));
    $('#nCopyAll',el).onclick=(e)=>{const btn=e.currentTarget;return act(btn,async()=>{if(!total)throw new Error('There are no numbers to copy.');if(total>10000)throw new Error('Choose a range or prefix with at most 10,000 numbers.');const filter=filters(),out=[];for(let p=1;p<=Math.ceil(total/100);p++){const d=await get('/api/my-numbers',{...filter,page:p});out.push(...d.rows);}await copyRows(out,btn);});};
    ctx.onOtp(()=>{if(!selected.size)load().catch(()=>{});});
  };

  PAGES.inbox = async (el, ctx) => {
    let page = 1, q = '', date = '', rows = [], visible = [];
    el.innerHTML = `${backLink()}<div class="card inbox-header"><div class="page-toolbar"><div class="toolbar-title"><span class="small-icon">${ico('message')}</span><div><h2>SMS Inbox</h2><p class="muted">Auto-refreshes every ${cfg.pollSec} seconds</p></div></div><div class="toolbar-actions"><input id="idt" type="date" aria-label="Panel day"><input id="iq" placeholder="Search CLI, number..." aria-label="Search messages"><button class="btn small ghost" id="iclr" title="Clear filters">Clear</button><button class="icon-btn" id="iRefresh" aria-label="Refresh inbox">${ico('refresh')}</button></div></div><div class="summary-grid"><div class="summary-tile"><span class="small-icon">${ico('message')}</span><div><strong id="iTot">0</strong><small>Messages in selected day</small></div></div><div class="summary-tile"><span class="small-icon">${ico('calendar')}</span><div><strong id="iDay">—</strong><small>Selected date</small></div></div></div></div>
      <div class="card inbox-table accent-card"><div class="inline-form table-filters"><select id="iCli" aria-label="Filter sender on this page"><option value="">All senders (CLI)</option></select><select id="iRange" aria-label="Filter range on this page"><option value="">All ranges</option></select><span class="muted filter-hint">Filters apply to this page</span></div><div id="iBody"></div><div id="iPager"></div></div>`;
    const draw = () => {
      const sender = $('#iCli', el).value, range = $('#iRange', el).value;
      const shown = rows.filter((r) => (!sender || r.cli === sender) && (!range || r.range === range));
      $('#iBody', el).innerHTML = shown.map((r, i) => `<button type="button" class="sms-row" data-msg="${i}"><span class="sms-line"><b>${esc(r.number)}</b><small>${esc(r.at)}</small></span><span class="sms-line"><small>${me.role !== 'user' ? esc(r.user) + ' · ' : ''}${esc(r.cli)} · ${esc(r.range)}</small><small>${money(r.rate)}</small></span><span class="sms-text">${esc(r.message)}</span></button>`).join('') || '<div class="empty">No OTP found.</div>';
      visible = shown;
    };
    const load = async () => {
      const d = await get('/api/inbox', { page, q, date }); if (!ctx.alive()) return; page = d.page; rows = d.rows;
      $('#iTot', el).textContent = fmt(d.total); $('#iDay', el).textContent = d.day; $('#idt', el).value = date || d.day;
      for (const [id, key, title] of [['iCli','cli','All senders (CLI)'],['iRange','range','All ranges']]) {
        const select = $('#' + id, el), previous = select.value;
        select.innerHTML = `<option value="">${title}</option>` + [...new Set(rows.map((r) => r[key]))].sort().map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
        if ([...select.options].some((o) => o.value === previous)) select.value = previous;
      }
      draw(); $('#iPager', el).innerHTML = pager(d.page, d.pages);
    };
    await load();
    let t; $('#iq', el).oninput = (e) => { clearTimeout(t); t = setTimeout(() => { q = e.target.value.trim(); page = 1; load().catch(bad); }, 350); };
    $('#idt', el).onchange = (e) => { date = e.target.value; page = 1; load().catch(bad); };
    $('#iclr', el).onclick = () => { $('#iq', el).value = ''; q = date = ''; page = 1; $('#iCli', el).value = $('#iRange', el).value = ''; load().catch(bad); };
    on(el, 'click', '[data-msg]', (e, b) => {
      const message = visible[+b.dataset.msg].message, box = document.createElement('div');
      box.className = 'sms-popup';
      box.innerHTML = `<div class="card" role="dialog" aria-modal="true" aria-label="Message"><p>${esc(message)}</p><div class="sms-actions"><button class="btn" data-a="copy">Copy</button><button class="btn ghost" data-a="close">Close</button></div></div>`;
      const close = () => { box.remove(); window.removeEventListener('hashchange', close); };
      box.onclick = async (ev) => {
        const action = ev.target.closest('[data-a]');
        if (ev.target === box || (action && action.dataset.a === 'close')) return close();
        if (action) try { await copyText(message, action); close(); } catch (err) { bad(err); }
      };
      window.addEventListener('hashchange', close);
      document.body.appendChild(box);
    });
    $('#iRefresh', el).onclick = (e) => act(e.currentTarget, load);
    $('#iCli', el).onchange = $('#iRange', el).onchange = draw;
    on(el, 'click', '[data-p]', (e, b) => { page = +b.dataset.p; load().catch(bad); });
    ctx.onOtp(() => { if (page === 1 && !date && !q) load().catch(() => {}); });
  };

  PAGES.payout = async (el, ctx) => {
    let f='today',version=0;
    el.innerHTML=`${backLink()}<div class="card payout-header"><div class="page-toolbar"><div><h2>Payout Report</h2><p class="muted" id="pPeriod"></p></div><div class="toolbar-actions"><button class="btn small ghost" id="pRefresh">${ico('refresh')} Refresh</button><a class="btn small" id="exX" href="#">${ico('download')} Export Excel</a></div></div><div class="inline-form period-tabs">${[['today','Today'],['yesterday','Yesterday'],['week','This Week'],['last_week','Last Week'],['7days','Last 7 Days'],['month','This Month']].map((x)=>`<button class="btn small ${x[0]===f?'active':'ghost'}" data-f="${x[0]}">${x[1]}</button>`).join('')}</div></div><div id="pBody"></div><details class="card payout-extra"><summary>Daily breakdown and CSV export</summary><a class="btn small ghost" id="exC" href="#">${ico('download')} Export CSV</a><div id="pDays"></div></details>`;
    const links=()=>{$('#exX',el).href=`/api/export?type=payout&filter=${f}&format=xls`;$('#exC',el).href=`/api/export?type=payout&filter=${f}&format=csv`;};links();
    const load=async()=>{const v=++version,d=await get('/api/payout',{filter:f});if(!ctx.alive()||v!==version)return;$('#pPeriod',el).textContent=`${d.from} to ${d.to}`;
      $('#pBody',el).innerHTML=`<div class="grid cols-2 payout-stats"><div class="card summary-stat"><span class="stat-label">Total OTPs</span><div class="stat-value">${fmt(d.totalN)}</div></div><div class="card summary-stat"><span class="stat-label">Earnings</span><div class="stat-value">$${Number(d.totalEarn||0).toFixed(2)}</div></div></div><div class="card report-card accent-card"><h2>${esc(displayName())}'s Report</h2><div class="table-wrap"><table class="payout-report"><thead><tr><th>User</th><th>Range</th><th>Price</th><th>Qty</th><th class="num">Total (USD)</th></tr></thead><tbody>${d.rows.map((r)=>`<tr><td>${esc(r.user||me.username)}</td><td>${rangeIdentity(r.country,r.range)}</td><td class="numeric">${r.price===undefined?'—':money(r.price)}</td><td class="numeric">${fmt(r.n)}</td><td class="num">${money(r.earn)}</td></tr>`).join('')}</tbody><tfoot><tr class="report-total"><td colspan="3">Total</td><td class="numeric">${fmt(d.totalN)}</td><td class="num">${money(d.totalEarn)}</td></tr></tfoot></table>${d.rows.length?'':'<div class="empty">No OTPs in this period.</div>'}</div></div>`;
      $('#pDays',el).innerHTML=`<div class="table-wrap"><table><thead><tr><th>Panel day</th><th class="num">OTPs</th><th class="num">Earnings</th></tr></thead><tbody>${(d.days||[]).map((r)=>`<tr><td>${esc(r.day)}</td><td class="num">${fmt(r.n)}</td><td class="num">${money(r.earn)}</td></tr>`).join('')}</tbody></table></div>`;
    };await load();$('#pRefresh',el).onclick=(e)=>act(e.currentTarget,load);on(el,'click','[data-f]',(e,b)=>{f=b.dataset.f;$$('[data-f]',el).forEach((x)=>x.className='btn small '+(x===b?'active':'ghost'));links();load().catch(bad);});
  };

  PAGES.settings = async (el, ctx) => {
    const profile=await get('/api/profile');if(!ctx.alive())return;
    el.innerHTML=`${backLink()}<div class="settings-stack"><div class="card profile-card"><h2>My Settings</h2><p class="muted">This name only shows on this panel (leaderboard, headers). It does not change your login username.</p><label for="profileUsername">Username</label><input id="profileUsername" value="${esc(me.username)}" readonly><label for="profileName">Display name</label><input id="profileName" value="${esc(profile.display_name||'')}" maxlength="40" placeholder="${esc(me.username)}"><p class="muted profile-name-hint"><span id="profileLength">${(profile.display_name||'').length}</span>/40 — leave empty to just show your username.</p><label class="profile-hide"><input id="profileHide" type="checkbox" ${profile.hide_leaderboard?'checked':''}><span>Hide my name on the leaderboard<small>Others will see “Hidden user”. Admins can still see who it is.</small></span></label><button class="btn" id="profileSave" type="button">${ico('save')} Save</button></div>
      <div class="card notification-card"><h2>Notifications</h2><label class="notification-option"><input id="sOn" type="checkbox"><span>New SMS sound<small>Play a short sound when new SMS arrives.</small></span></label><label for="sSel">Select notification sound</label><div class="sound-picker"><select id="sSel">${SOUNDS.map((n,i)=>`<option value="${i}">${esc(n[0])}</option>`).join('')}</select><button class="btn" id="sTest" type="button">${ico('play')} Play</button></div><p class="muted">Select a sound and click Play to preview. All 15 sounds are notification tones.</p></div>
      <div class="card password-card"><h2>Change Password</h2><p class="muted">Update the password for this app account.</p><div class="password-fields"><input id="pc" type="password" placeholder="Current password" aria-label="Current password" autocomplete="current-password"><input id="pn" type="password" placeholder="New password (6+ characters)" aria-label="New password" autocomplete="new-password"></div><button class="btn" id="pgo" type="button">${ico('key')} Change password</button></div>
      <div class="card devices-card"><h2>Logged-In Devices</h2><p class="muted">Current active sessions for this account.</p><div class="device-list" id="deviceList"><p class="muted">Loading devices…</p></div></div></div>`;
    $('#profileName',el).oninput=(e)=>{$('#profileLength',el).textContent=e.target.value.length;};
    $('#profileSave',el).onclick=(e)=>act(e.currentTarget,async()=>{const r=await post('/api/profile',{display_name:$('#profileName',el).value.trim(),hide_leaderboard:$('#profileHide',el).checked});me.display_name=r.display_name||'';me.display_label=me.display_name||me.username;$('.user-profile .user-name').textContent=displayName();$('.user-profile .avatar').textContent=displayName().slice(0,1).toUpperCase();ok(r.msg||'Profile saved.');});
    $('#sOn',el).checked=soundOn();$('#sSel',el).value=String(soundIndex());
    $('#sOn',el).onchange=(e)=>{try{localStorage.setItem('sms_sound_enabled',e.target.checked?'true':'false');}catch(_){bad('Sound preferences could not be saved in this browser.');}};
    $('#sSel',el).onchange=(e)=>{try{localStorage.setItem('sms_sound_choice','sound'+(+e.target.value+1));}catch(_){}queueSound(1);};$('#sTest',el).onclick=()=>queueSound(1);
    $('#pgo',el).onclick=(e)=>act(e.currentTarget,async()=>{await post('/api/password',{current:$('#pc',el).value,next:$('#pn',el).value});$('#pc',el).value=$('#pn',el).value='';ok('Password changed.');});
    const loadDevices=async()=>{try{const d=await get('/api/sessions');if(!ctx.alive())return;$('#deviceList',el).innerHTML=d.sessions.map((s)=>`<div class="device-card ${s.current?'current':''}"><div><div class="device-title">${ico('monitor')}<strong>${esc(s.device)}</strong>${s.current?'<span class="pill">THIS DEVICE</span>':''}</div><div class="device-detail">${s.ip?esc(s.ip)+' · ':''}${s.last_active?'Last active: '+esc(new Date(s.last_active*1000).toLocaleString()):'Activity details unavailable'}</div></div>${s.current?'':`<button class="btn small danger" data-revoke-session="${esc(s.id)}">Sign out</button>`}</div>`).join('')||'<p class="muted">No active sessions.</p>';}catch(e){if(ctx.alive())$('#deviceList',el).innerHTML=`<p class="alert err">${esc(e.message)}</p><button class="btn small ghost" id="retrySessions">Retry</button>`;const retry=$('#retrySessions',el);if(retry)retry.onclick=loadDevices;}};
    on(el,'click','[data-revoke-session]',(e,b)=>act(b,async()=>{if(!confirm('Sign out this device?'))return;const r=await post('/api/sessions/revoke',{id:b.dataset.revokeSession});ok(r.msg||'Device signed out.');if(r.current){me=null;await boot();}else await loadDevices();}));await loadDevices();
  };

  /* ---- team / users (admin dashboard + agent "My Team") ---- */
  PAGES.team = async (el) => {
    el.innerHTML = `<div class="card flat"><h2>Export</h2><div class="inline-form"><div><select id="xW"><option value="earnings">Earnings per user / range</option><option value="sms">SMS list</option><option value="numbers">Numbers</option></select></div><div><select id="xF">${[['today', 'Today'], ['yesterday', 'Yesterday'], ['week', 'This week'], ['last_week', 'Last week'], ['7days', 'Last 7 days'], ['month', 'This month']].map((x) => `<option value="${x[0]}">${x[1]}</option>`).join('')}</select></div><a class="btn small ghost" id="xX" href="#">${ico('download')} Excel</a><a class="btn small ghost" id="xC" href="#">CSV</a></div></div><div id="usersBox"></div>`;
    const links = () => { const q = `type=team&what=${$('#xW', el).value}&filter=${$('#xF', el).value}`; $('#xX', el).href = `/api/export?${q}&format=xls`; $('#xC', el).href = `/api/export?${q}&format=csv`; };
    $('#xW', el).onchange = $('#xF', el).onchange = links; links();
    await usersView($('#usersBox', el), me);
  };

  /* ---- leaderboard (same team only), CLI lookup, transfer numbers ---- */
  PAGES.leaderboard = async (el, ctx) => {
    let time = 'today', search = '';
    el.innerHTML = `${backLink()}<div class="lb-header"><div class="lb-title"><div class="lb-icon">${ico('trophy')}</div><div><h2 style="margin:0;font-size:18px">Leaderboard</h2><span style="font-size:12px;color:var(--muted)" id="lbText">Ranked by SMS received</span></div></div>
      <div class="lb-filters"><input id="lbS" placeholder="Search username..." style="max-width:190px">${[['today', 'Today'], ['7days', '7 days'], ['30days', '30 days'], ['90days', '90 days'], ['all', 'All time']].map((x) => `<button class="lb-filter-btn ${x[0] === time ? 'active' : ''}" data-t="${x[0]}">${x[1]}</button>`).join('')}<button class="icon-btn" id="lbRefresh" aria-label="Refresh leaderboard">${ico('refresh')}</button></div></div>
      <div class="lb-podium" id="lbPod"></div><div class="lb-grid" id="lbGrid"></div>`;
    const medals = [['Champion', '#fbbf24'], ['Runner-up', '#cbd5e1'], ['Third place', '#d97706']];
    const load = async () => {
      const d = await get('/api/leaderboard', { time, search }); if (!ctx.alive()) return;
      const max = Math.max(1, ...d.rows.map((r) => r.sms));
      $('#lbText', el).textContent = `Ranked by SMS received · ${d.rows.length} users`;
      $('#lbPod', el).innerHTML = d.rows.slice(0, 3).filter((r) => r.sms > 0).map((r, i) => { const q = pickQuote(`${r.username}|${d.today}|${i + 1}`); return `<div class="pod pod-${i + 1}" style="--pc:${medals[i][1]}"><div class="pod-top">${ico(i ? 'sparkles' : 'crown')}<span>${medals[i][0]}</span></div><div class="pod-name">${esc(r.username)}</div><div class="pod-sms">${fmt(r.sms)} SMS</div><div class="pod-quote">&ldquo;${esc(q[0])}&rdquo;</div><div class="pod-by">${esc(r.username)}, keep going. ${['Everyone is chasing you.', 'First place is one push away.', 'You are right behind the leaders.'][i]}</div></div>`; }).join('');
      $('#lbGrid', el).innerHTML = d.rows.map((r, i) => `<div class="lb-card"><div class="lb-rank">${i === 0 ? ico('crown') : i + 1}</div><div class="lb-avatar">${esc(r.username.slice(0, 2).toUpperCase())}</div><div class="lb-user-info"><div class="lb-username">${esc(r.username)}${r.id === d.me ? ' <span class="pill ok">you</span>' : ''}</div><div class="lb-handle">@${esc(r.username.toLowerCase())}</div><div class="lb-progress-wrap"><div class="lb-progress" style="width:${(r.sms / max) * 100}%;background:${i === 0 ? '#fbbf24' : 'var(--a2)'}"></div></div></div><div class="lb-sms">${fmt(r.sms)} <span>SMS</span></div></div>`).join('') || '<div class="empty">No users.</div>';
    };
    await load();
    $('#lbRefresh', el).onclick = (e) => act(e.currentTarget, load);
    on(el, 'click', '[data-t]', (e, b) => { time = b.dataset.t; $$('[data-t]', el).forEach((x) => x.classList.toggle('active', x === b)); load().catch(bad); });
    let t; $('#lbS', el).oninput = (e) => { clearTimeout(t); t = setTimeout(() => { search = e.target.value.trim(); load().catch(bad); }, 350); };
    ctx.onOtp(() => load().catch(() => {})); ctx.every(() => load().catch(() => {}), 30000);
  };

  PAGES.cli = async (el) => {
    let days = 30;
    const empty = `<div class="cli-empty"><span>${ico('search')}</span><p>Enter a CLI above to see the ranges that most recently received messages from it.</p></div>`;
    el.innerHTML = `${backLink()}<div class="card cli-card"><div class="toolbar-title"><span class="small-icon">${ico('search')}</span><h2>CLI Lookup</h2><span class="eyebrow">Live from Lamix</span></div><div class="inline-form cli-search"><div><input id="cq" placeholder="Enter CLI (e.g. WhatsApp, CLICK...)" aria-label="Sender CLI"></div><select id="cd" aria-label="Look back period">${[[1, 'Today'], [7, 'Last 7 days'], [30, 'Last 30 days'], [90, 'Last 90 days'], [365, 'Last year']].map((x) => `<option value="${x[0]}" ${x[0] === days ? 'selected' : ''}>${x[1]}</option>`).join('')}</select><button class="btn" id="cgo" type="button">${ico('search')} Search</button></div><div id="cOut">${empty}</div></div>`;
    const ago = (s) => s < 60 ? s + ' seconds ago' : s < 3600 ? Math.floor(s / 60) + ' mins ago' : s < 86400 ? Math.floor(s / 3600) + ' hours ago' : Math.floor(s / 86400) + ' days ago';
    const go = (btn) => act(btn, async () => {
      const q = $('#cq', el).value.trim(); if (!q) { $('#cOut', el).innerHTML = empty; return; }
      const d = await get('/api/cli', { cli: q, days: $('#cd', el).value });
      $('#cOut', el).innerHTML = d.results.length ? `<p class="muted">${d.results.length} range(s) · ${fmt(d.total)} SMS</p><div class="cli-results">${d.results.map((r) => `<div class="cli-row"><div><div class="cli-name">${rangeIdentity(r.country,r.range)} <span class="pill">${esc(r.country || '')}</span></div><div class="cli-sub">${fmt(r.count)} SMS · CLI ${esc(r.cli)}</div><div class="cli-msg">${esc(r.msg)}</div></div><span class="cli-ago">${ago(r.ago)}</span></div>`).join('')}</div>` : '<div class="cli-empty"><p>No range received SMS from this CLI in this period.</p></div>';
    });
    $('#cgo', el).onclick = (e) => go(e.currentTarget); $('#cq', el).onkeydown = (e) => { if (e.key === 'Enter') go($('#cgo', el)); };
  };

  PAGES.transfer = async (el, ctx) => {
    const data = await get('/api/ranges'), mine = data.ranges.filter((r) => r.mine > 0);
    if(!ctx.alive())return;
    el.innerHTML = `${backLink()}<div class="compact-page"><div class="card transfer-card accent-card"><div class="toolbar-title"><span class="small-icon">${ico('swap')}</span><h2>Transfer Numbers</h2></div><div class="form-grid"><div><label for="tU">Recipient username</label><input id="tU" autocomplete="off" placeholder="Enter another user's username"></div><div><label for="tR">Range</label><select id="tR"><option value="">Select range...</option>${mine.map((r) => `<option value="${r.id}">${esc(r.name)} (you have ${r.mine})</option>`).join('')}</select></div><div><label for="tQ">Quantity</label><input id="tQ" type="number" min="1" value="1"></div></div><div class="transfer-actions"><button class="btn" id="tGo" type="button" ${mine.length ? '' : 'disabled'}>${ico('swap')} Transfer</button><span class="muted">Same team usernames · Numbers only</span></div>${mine.length ? '' : '<p class="muted">Allocate numbers first to make a transfer.</p>'}</div></div>`;
    $('#tGo', el).onclick = (e) => act(e.currentTarget, async () => {
      const username=$('#tU',el).value.trim(), range_id=+$('#tR',el).value, qty=+$('#tQ',el).value;
      if(!username || !range_id || !Number.isInteger(qty) || qty<1)throw new Error('Enter a username, choose a range and enter a whole quantity.');
      const r = await post('/api/transfer', {username,range_id,qty}); ok(r.msg);
      const o = $('#tR', el).selectedOptions[0], m = /you have (\d+)/.exec(o.textContent);
      if (m) o.textContent = o.textContent.replace(/you have \d+/, 'you have ' + Math.max(0,+m[1]-qty));
    });
  };

  async function usersView(box, _me, opts) {
    const part = (opts && opts.part) || 'all', showForms = part !== 'table', showTable = part !== 'forms';
    const isAdmin = me.role === 'admin';
    let users = (await get('/api/users')).users;
    const ranges = isAdmin ? (await get('/api/admin/ranges')).ranges : (await get('/api/stock')).stock.map((s) => ({ id: s.range_id, name: s.name, pool_avail: s.n }));
    const agents = users.filter((u) => u.role === 'agent');
    const draw = () => {
      if (showTable) $('#uRows', box).innerHTML = users.map((u) => `<tr data-id="${u.id}"><td>${u.id}</td><td>${esc(u.username)}${u.lb_hidden?' <span class="pill bad lb-tag" title="Fully hidden from the leaderboard">LB hidden</span>':''}</td><td><span class="pill">${u.role}</span></td><td>${esc(u.agent_name || '-')}</td><td>${money(u.balance)}</td><td>${u.nums}</td><td>${u.today}</td>
        <td><button class="btn small ghost" data-a="toggle" ${u.id===me.id||u.can_toggle===false?'disabled title="Your current account stays active"':''}>${u.is_active ? 'Active' : 'Disabled'}</button></td>
        <td class="row-actions">${isAdmin&&u.role!=='admin'?'<button class="btn small earn-btn" data-a="earn">+ Add earning</button> ':''}${u.role!=='admin'?'<button class="btn small ghost" data-a="rates">Rates</button> ':''}${isAdmin&&u.role==='user'?`<button class="btn small ghost" data-a="lb">${u.lb_hidden?'Show LB':'Hide LB'}</button> `:''}<button class="btn small ghost" data-a="rename">Rename</button> <button class="btn small ghost" data-a="reset_password">Password</button> <button class="btn small danger" data-a="delete" ${u.id===me.id||u.can_delete===false?'disabled title="You cannot delete your current account"':''}>Delete</button></td></tr>`).join('');
      if (showTable) $('#uCount', box).textContent = users.length;
      if (!showForms) return;
      const opt = users.filter((u)=>u.role!=='admin').map((u) => `<option value="${u.id}">${esc(u.username)} (${u.role})</option>`).join('');
      $('#alTo', box).innerHTML = '<option value="">Select account</option>' + opt; $('#rvFrom', box).innerHTML = '<option value="">account</option>' + opt;
      if(isAdmin){const a=$('#cuA',box),v=a.value;a.innerHTML='<option value="0">- none (direct user) -</option>'+users.filter((u)=>u.role==='agent').map((u)=>`<option value="${u.id}">${esc(u.username)}</option>`).join('');if([...a.options].some((o)=>o.value===v))a.value=v;}
    };
    box.innerHTML = `${showForms ? `<div class="grid cols-2 admin-forms">
      <div class="card"><h2>Create ${isAdmin ? 'account' : 'team user'}</h2><label>Username</label><input id="cuN" autocomplete="off"><label>Password</label><input id="cuP" type="password" autocomplete="new-password">
        ${isAdmin ? `<label>Role</label><select id="cuR"><option value="user">User</option><option value="agent">Agent (sub-admin)</option><option value="admin">Admin</option></select><label>Put user under agent (optional)</label><select id="cuA"><option value="0">- none (direct user) -</option>${agents.map((a) => `<option value="${a.id}">${esc(a.username)}</option>`).join('')}</select>` : ''}
        <button class="btn" id="cuGo" type="button">Create</button></div>
      <div class="card"><h2>Allocate numbers</h2><label>Range${isAdmin ? '' : ' (your stock)'}</label><select id="alR"><option value="">Select range</option>${ranges.filter((r) => !isAdmin || r.pool_avail >= 0).map((r) => `<option value="${r.id}">${esc(r.name)} (${r.pool_avail} free)</option>`).join('')}</select>
        <label>To (user or agent)</label><select id="alTo"></select><label>Quantity</label><input id="alQ" type="number" value="10" min="1" max="2000"><button class="btn" id="alGo" type="button">Allocate</button>
        <hr style="opacity:.15;margin:16px 0"><h3>Take numbers back</h3><div class="inline-form"><div><select id="rvFrom"></select></div><div><select id="rvR"><option value="">range</option>${ranges.map((r) => `<option value="${r.id}">${esc(r.name)}</option>`).join('')}</select></div><div><input id="rvQ" type="number" value="10" min="1"></div><button class="btn small danger" id="rvGo" type="button">Take back</button></div></div></div>
      ${isAdmin ? `<div class="card panel-name-card accent-card"><label for="panelNameInput">Panel name</label><div class="inline-form"><div><input id="panelNameInput" value="${esc(cfg.panelName)}" maxlength="50"></div><button class="btn small" id="panelNameSave">Save</button></div></div>` : ''}` : ''}
      ${showTable ? `<div class="card users-card"><h2>${isAdmin ? 'All accounts — Admins, Agents &amp; Users' : 'My team'} <span class="badge" id="uCount">0</span></h2><div class="table-wrap"><table><thead><tr><th>ID</th><th>Username</th><th>Role</th><th>Under</th><th>Balance</th><th>Numbers</th><th>OTP today</th><th>Status</th><th>Actions</th></tr></thead><tbody id="uRows"></tbody></table></div></div><div id="ratesBox"></div>` : ''}`;
    draw();
    const refresh = async () => { users = (await get('/api/users')).users; draw(); if(isAdmin) setLive('allocated',users.reduce((n,u) => n + Number(u.nums || 0),0),0); };
    if(isAdmin&&showForms) $('#panelNameSave',box).onclick=(e)=>act(e.currentTarget,async()=>{const name=$('#panelNameInput',box).value.trim();if(!name)throw new Error('Enter a panel name.');const r=await post('/api/admin/settings',{panel_name:name});cfg.panelName=name;$('.logo-name').textContent=name;baseTitle=$('#pageTitle').textContent+' - '+name;applyTitle();ok(r.msg);});
    if(isAdmin&&showForms)$('#cuR',box).onchange=()=>{const agent=$('#cuA',box);agent.disabled=$('#cuR',box).value!=='user';if(agent.disabled)agent.value='0';};
    if (showForms) $('#cuGo', box).onclick = (e) => act(e.target, async () => { const r = await post('/api/users', { username: $('#cuN', box).value.trim(), password: $('#cuP', box).value, role: isAdmin ? $('#cuR', box).value : 'user', parent_id: isAdmin ? +$('#cuA', box).value : 0 }); $('#cuN', box).value = $('#cuP', box).value = ''; ok(r.msg); await refresh(); });
    if (showForms) $('#alGo', box).onclick = (e) => act(e.target, async () => { const r = await post('/api/allocate-to', { range_id: +$('#alR', box).value, target_id: +$('#alTo', box).value, qty: +$('#alQ', box).value }); ok(r.msg); noticeWarning(r); await refresh(); });
    if (showForms) $('#rvGo', box).onclick = (e) => act(e.target, async () => { if (!confirm('Take these numbers back?')) return; const r = await post('/api/revoke', { range_id: +$('#rvR', box).value, from_id: +$('#rvFrom', box).value, qty: +$('#rvQ', box).value }); ok(r.msg); noticeWarning(r); await refresh(); });
    on(box, 'click', '[data-a]', (e, b) => {
      const id = +b.closest('tr').dataset.id, u = users.find((x) => x.id === id), a = b.dataset.a;
      if (a === 'rates') return ratesPanel(box, u).catch(bad);
      if (a === 'earn') return earningModal(u, refresh);
      if (a === 'lb') return act(b, async () => { const r = await post('/api/user-action', { action: u.lb_hidden ? 'lb_show' : 'lb_hide', user_id: id }); ok(r.msg); await refresh(); });
      let value = '';
      if (a === 'rename') { value = prompt('New username', u.username); if (!value) return; }
      if (a === 'reset_password') { value = prompt('New password (min 6 characters) for ' + u.username); if (!value) return; }
      if ((a==='delete'||a==='toggle') && (u.id===me.id || (a==='delete'?u.can_delete===false:u.can_toggle===false))) return bad('Your current admin account cannot be deleted or disabled.');
      if (a === 'delete' && !confirm(`Delete ${u.role} ${u.username}? Their sessions end and allocated numbers are returned.`)) return;
      act(b, async () => { const r = await post('/api/user-action', { action: a, user_id: id, value }); ok(r.msg); await refresh(); });
    });
    return {users,ranges,refresh};
  }
  async function ratesPanel(box, u) {
    const d = await get('/api/rates', { user_id: u.id }), host = $('#ratesBox', box);
    host.innerHTML = `<div class="card" style="margin-top:22px" id="ratesCard"><h2>Rates for ${esc(u.role)}: ${esc(u.username)}</h2><p class="muted">Empty = the normal range payout${d.cap ? ' (a team user can never earn more than the agent\'s own rate)' : ''}. "All ranges" applies to every range that has no own price.</p>
      <div class="table-wrap"><table><thead><tr><th>Range</th><th>Normal payout</th><th>Price for this account</th></tr></thead><tbody>
      <tr><td><b>All ranges</b></td><td>-</td><td><input class="rt" data-r="0" type="number" step="0.0001" min="0" value="${d.rates[0] ?? ''}" style="width:120px"></td></tr>
      ${d.ranges.map((r) => `<tr><td>${esc(r.name)}</td><td>${money(d.cap ? d.cap[r.id] : r.price)}</td><td><input class="rt" data-r="${r.id}" type="number" step="0.0001" min="0" value="${d.rates[r.id] ?? ''}" style="width:120px"></td></tr>`).join('')}</tbody></table></div>
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:12px">${applySelect('rtApply')}<button class="btn" id="rtSave" type="button">Save rates</button></div>
      <p class="muted" style="margin-top:8px">Old OTPs can be re-priced too: the balance and earnings move by the difference automatically.</p></div>`;
    host.scrollIntoView({ block: 'nearest' });
    $('#rtSave', host).onclick = (e) => act(e.target, async () => {
      const rates = {}; $$('.rt', host).forEach((i) => { rates[i.dataset.r] = i.value; });
      const r = await post('/api/rates', { user_id: u.id, rates });
      ok(r.msg + await repriceAll(r.reprice, $('#rtApply', host).value));
    });
  }

  /* ---- Admin: "Agents and Users" = the All accounts table (moved here from the Admin Dashboard) ---- */
  PAGES.accounts = async (el, ctx) => {
    el.innerHTML = `${backLink()}<div id="usersBox"></div>`;
    await usersView($('#usersBox', el), me, { part: 'table' });
  };

  /* ---- Admin: add an earning by hand (popup looks like the payout report: Today / Yesterday / 7 Days / This Week / This Month) ---- */
  async function earningModal(u, onDone) {
    let f = 'today', d = null, ver = 0;
    const tabs = [['today', 'Today'], ['yesterday', 'Yesterday'], ['7days', '7 Days'], ['week', 'This Week'], ['month', 'This Month']];
    const box = document.createElement('div'); box.className = 'sms-popup earn-popup';
    box.innerHTML = `<div class="card earn-card" role="dialog" aria-modal="true" aria-label="Add earning">
      <div class="earn-head"><h2>Add earning · ${esc(u.username)}</h2><button class="btn small ghost" data-x="1">Close</button></div>
      <p class="muted earn-sub">${esc(u.role)} · Balance <b id="eBal">${money(u.balance)}</b> <span id="ePeriod"></span></p>
      <div class="period-tabs earn-tabs">${tabs.map((t) => `<button class="btn small ${t[0] === f ? 'active' : 'ghost'}" data-f="${t[0]}">${t[1]}</button>`).join('')}</div>
      <div class="earn-stats"><div><span>Total OTPs</span><b id="eN">0</b></div><div><span>Earnings</span><b id="eE">$0.0000</b></div></div>
      <div class="table-wrap earn-table"><table class="payout-report"><thead><tr><th>Range</th><th>Price</th><th>Qty</th><th class="num">Total</th></tr></thead><tbody id="eRows"></tbody></table></div>
      <div class="earn-form">
        <label for="eAmt">Earning to add ($)</label><input id="eAmt" type="number" step="any" inputmode="decimal" placeholder="e.g. 5.25">
        <label for="eDay">Counts on date</label><input id="eDay" type="date">
        <label for="eQty">OTP count (optional)</label><input id="eQty" type="number" min="0" step="1" inputmode="numeric" placeholder="0">
        <label for="eNote">Note (optional)</label><input id="eNote" maxlength="60" placeholder="Manual earning">
        <button class="btn" id="eGo" type="button">Add earning</button>
      </div></div>`;
    const close = () => { box.remove(); window.removeEventListener('hashchange', close); };
    window.addEventListener('hashchange', close);
    document.body.appendChild(box);
    const load = async (resetDate) => {
      const v = ++ver, r = await get('/api/admin/user-payout', { user_id: u.id, filter: f });
      if (v !== ver || !box.isConnected) return;
      d = r;
      $('#ePeriod', box).textContent = `· ${r.from === r.to ? r.from : r.from + ' to ' + r.to}`;
      $('#eN', box).textContent = fmt(r.totalN); $('#eE', box).textContent = money(r.totalEarn);
      $('#eRows', box).innerHTML = r.rows.map((x) => `<tr><td>${rangeIdentity(x.country, x.range)}</td><td class="numeric">${x.price === undefined ? '—' : money(x.price)}</td><td class="numeric">${fmt(x.n)}</td><td class="num">${money(x.earn)}</td></tr>`).join('') || '<tr><td colspan="4"><div class="empty">No earnings in this period.</div></td></tr>';
      const day = $('#eDay', box); day.max = r.today; if (resetDate) day.value = r.from;
      $('#eBal', box).textContent = money(r.user.balance);
    };
    box.onclick = (e) => {
      if (e.target === box || e.target.closest('[data-x]')) return close();
      const t = e.target.closest('[data-f]');
      if (t) { f = t.dataset.f; $$('[data-f]', box).forEach((x) => { const on = x === t; x.classList.toggle('active', on); x.classList.toggle('ghost', !on); }); load(true).catch(bad); }
    };
    $('#eGo', box).onclick = (e) => act(e.currentTarget, async () => {
      const amount = parseFloat($('#eAmt', box).value);
      if (!Number.isFinite(amount) || amount === 0) throw new Error('Enter the earning amount.');
      const r = await post('/api/admin/manual-earning', { user_id: u.id, amount, day: $('#eDay', box).value, qty: +$('#eQty', box).value || 0, note: $('#eNote', box).value.trim() });
      ok(r.msg); u.balance = r.balance;
      $('#eAmt', box).value = $('#eQty', box).value = $('#eNote', box).value = '';
      await load(false);
      if (onDone) await onDone();
    });
    await load(true).catch(bad);
  }

  /* ---- Admin: agents, ranges and the master pool use the existing business APIs. ---- */
  PAGES.agents = async (el, ctx) => {
    let users = (await get('/api/users')).users;
    if(!ctx.alive())return;
    el.innerHTML = `<div class="grid cols-2 agent-intro"><div class="card accent-card"><h2>Create agent</h2><label for="agentName">Agent username</label><input id="agentName" autocomplete="off"><label for="agentPassword">Password</label><input id="agentPassword" type="password" autocomplete="new-password"><button class="btn" id="agentCreate">Create agent</button><p class="muted">Agents manage their own team, allocate numbers and set rates for their users.</p></div><div class="card"><h2>How agent pricing works</h2><p class="muted">Set an agent's payout using Rates. The agent can then set a lower payout for their team users. The difference is the agent's margin.</p><p class="muted">Use Admin Dashboard to assign stock, create team users and manage accounts.</p><a class="btn small ghost" href="#/dashboard">Manage allocations</a></div></div><div class="card agents-card"><h2>Agents <span class="badge" id="agentCount"></span></h2><div id="agentRows"></div></div><div class="card agents-users-card"><h2>Users <span class="badge" id="directUserCount"></span></h2><div id="agentUserRows"></div></div><div id="ratesBox"></div>`;
    const draw=()=>{
      const agents=users.filter((u)=>u.role==='agent'), members=users.filter((u)=>u.role==='user');
      $('#agentCount',el).textContent=agents.length;$('#directUserCount',el).textContent=members.length;
      $('#agentRows',el).innerHTML=`<div class="table-wrap"><table><thead><tr><th>ID</th><th>Agent</th><th>Team</th><th>Numbers</th><th>SMS today</th><th>Balance</th><th>Status</th><th></th></tr></thead><tbody>${agents.map((u)=>`<tr data-id="${u.id}"><td>${u.id}</td><td>${esc(u.username)}</td><td>${members.filter((v)=>v.parent_id===u.id).length}</td><td>${fmt(u.nums)}</td><td>${fmt(u.today)}</td><td>${money(u.balance)}</td><td><button class="pill ${u.is_active?'ok':'bad'}" data-agent-action="toggle">${u.is_active?'Active':'Disabled'}</button></td><td class="row-actions"><button class="btn small earn-btn" data-agent-action="earn">+ Add earning</button> <button class="btn small ghost" data-agent-action="rates">Set rates</button></td></tr>`).join('')}</tbody></table>${agents.length?'':'<div class="empty">No agents yet.</div>'}</div>`;
      $('#agentUserRows',el).innerHTML=`<div class="table-wrap"><table><thead><tr><th>ID</th><th>User</th><th>Under agent</th><th>Numbers</th><th>Balance</th><th>Status</th><th></th></tr></thead><tbody>${members.map((u)=>`<tr data-id="${u.id}"><td>${u.id}</td><td>${esc(u.username)}${u.lb_hidden?' <span class="pill bad lb-tag">LB hidden</span>':''}</td><td>${esc(u.agent_name||'Direct user')}</td><td>${fmt(u.nums)}</td><td>${money(u.balance)}</td><td><span class="pill ${u.is_active?'ok':'bad'}">${u.is_active?'Active':'Disabled'}</span></td><td class="row-actions"><button class="btn small earn-btn" data-agent-action="earn">+ Add earning</button> <button class="btn small ghost" data-agent-action="lb">${u.lb_hidden?'Show LB':'Hide LB'}</button> <button class="btn small ghost" data-agent-action="rates">Set rates</button></td></tr>`).join('')}</tbody></table>${members.length?'':'<div class="empty">No users yet.</div>'}</div>`;
    };
    const refresh=async()=>{const d=await get('/api/users');if(!ctx.alive())return;users=d.users;draw();};draw();
    $('#agentCreate',el).onclick=(e)=>act(e.currentTarget,async()=>{const r=await post('/api/users',{username:$('#agentName',el).value.trim(),password:$('#agentPassword',el).value,role:'agent',parent_id:0});$('#agentName',el).value=$('#agentPassword',el).value='';ok(r.msg);await refresh();});
    on(el,'click','[data-agent-action]',(e,b)=>{const u=users.find((x)=>x.id===+b.closest('tr').dataset.id);if(b.dataset.agentAction==='rates')ratesPanel(el,u).catch(bad);else if(b.dataset.agentAction==='earn')earningModal(u,refresh);else if(b.dataset.agentAction==='lb')act(b,async()=>{const r=await post('/api/user-action',{user_id:u.id,action:u.lb_hidden?'lb_show':'lb_hide'});ok(r.msg);await refresh();});else act(b,async()=>{const r=await post('/api/user-action',{user_id:u.id,action:'toggle'});ok(r.msg);await refresh();});});
  };

  const nap = (ms) => new Promise((r) => setTimeout(r, ms));
  /** asks again (after a pause) when a request fails, e.g. Lamix rate limit, instead of giving up */
  async function again(fn, tries = 4) {
    for (let i = 1; ; i++) { try { return await fn(); } catch (e) { if (i >= tries || (e instanceof ApiErr && [401, 403].includes(e.status))) throw e; await nap(1500 * i); } }
  }
  async function syncAll(prog) {
    const totals={ranges:0,numbers:0,added:0,removed:0,capped:false};
    for(const step of ['ranges','numbers']){
      let cursor='',page=0;
      do{page++;if(prog)prog.textContent=`Syncing ${step}… page ${page}`;if(page>1)await nap(400);const r=await again(()=>post('/api/admin/lamix',{step,cursor}));cursor=r.next||'';if(step==='ranges')totals.ranges+=r.count;else{totals.numbers+=r.count;totals.added+=r.added;totals.removed+=r.removed||0;totals.capped=!!r.capped;}}while(cursor&&page<300);
      if(cursor)throw new Error('Sync paused after 300 pages. Continue from Lamix settings if more pages are needed.');
    }
    const empty=(await get('/api/admin/ranges')).ranges.filter((r)=>r.lamix_id&&!r.hidden&&!r.pool_avail);let got=0,failed=0,why='';
    for(const [i,r] of empty.entries()){if(prog)prog.textContent=`Requesting numbers… ${i+1}/${empty.length}: ${r.name}`;try{if(i)await nap(700);got+=(await again(()=>post('/api/request-range',{range_id:r.id}),3)).added||0;}catch(e){failed++;why=e.message;}}
    if(prog)prog.textContent=`Done: Lamix has ${totals.numbers} numbers (${totals.ranges} ranges). ${totals.added} new added, ${totals.removed} numbers Lamix no longer has were removed, ${got} received from requests.${totals.capped?' Warning: Lamix sent a full page (1000) and no more, so nothing was removed; the real total may be higher.':''}${failed?` ${failed} request(s) failed: ${why}`:''}`;
    ok('Sync finished.');return totals;
  }

  async function adminRangesView(el, ctx) {
    let data = await get('/api/admin/ranges'), q = '';
    if (!ctx.alive())return;
    const draw = () => {
      const list = data.ranges.filter((r) => !q || (r.name + ' ' + r.country).toLowerCase().includes(q));
      $('#rgRows', el).innerHTML = list.map((r) => `<tr data-id="${r.id}"><td>${rangeIdentity(r.country,r.name)}</td><td>${fmt(r.pool_avail)}</td><td><div class="range-price-controls"><input class="pr" type="number" step="0.0001" min="0" value="${Number(r.price).toFixed(4)}" aria-label="Payout for ${esc(r.name)}">${applySelect('')}<button class="btn small ghost" data-save="1">Save</button></div></td><td>${r.pool_avail === 0 && r.lamix_id ? ((r.requested_at && data.now - r.requested_at < 180) ? '<span class="pill ok">Requested</span>' : '<button class="btn small" data-req="1">Request range</button>') : ''}</td></tr>`).join('');
      $('#rgCount',el).textContent=data.ranges.length;
    };
    el.innerHTML = `<div class="card master-ranges"><div class="page-toolbar"><h2>Master pool ranges <span class="badge" id="rgCount">${data.ranges.length}</span></h2><a class="link-btn" href="#/cli">CLI Lookup</a></div><p class="muted">Set the payout per OTP for each range. Choose whether price changes also apply to received OTPs.</p><div class="page-toolbar"><button class="btn small" id="rgSync">Sync ranges from Lamix</button><input id="rgq" placeholder="Search ranges..." aria-label="Search ranges"></div><p class="muted" id="rgProgress"></p><div class="table-wrap"><table><thead><tr><th>Range</th><th>Free</th><th>Payout $</th><th></th></tr></thead><tbody id="rgRows"></tbody></table></div></div>`;
    draw(); $('#rgq', el).oninput = (e) => { q = e.target.value.trim().toLowerCase(); draw(); };
    $('#rgSync',el).onclick=(e)=>act(e.currentTarget,async()=>{await syncAll($('#rgProgress',el));data=await get('/api/admin/ranges');if(ctx.alive())draw();});
    on(el, 'click', '[data-save]', (e, b) => { const tr = b.closest('tr'), id = +tr.dataset.id; act(b, async () => { const r = await post('/api/admin/range-price', { range_id: id, price: tr.querySelector('.pr').value }); data.ranges.find((x) => x.id === id).price = +tr.querySelector('.pr').value; ok(r.msg + await repriceAll(r.reprice, tr.querySelector('select').value)); }); });
    on(el, 'click', '[data-req]', (e, b) => { const id = +b.closest('tr').dataset.id; act(b, async () => { const r = await post('/api/request-range', { range_id: id }); ok(r.added ? `${r.added} new numbers in the pool` : 'Requested — numbers appear after the next sync'); data = await get('/api/admin/ranges'); if(ctx.alive())draw(); }); });
  }

  PAGES.allocation = async (el, ctx) => {
    let data = await get('/api/admin/ranges'), q = '';
    if (!ctx.alive()) return;
    const picked = new Set();
    el.innerHTML = `${backLink()}<div class="card"><h2>Self Allocate ranges</h2><p class="muted">Removed ranges disappear from users' and agents' Self Allocate page. Master pool, numbers and history stay unchanged.</p><div class="page-toolbar"><input id="avq" placeholder="Search ranges..." aria-label="Search ranges"><button class="btn small ghost" id="avSelect" type="button">Select all</button><button class="btn small danger" id="avHide">Remove selected</button><button class="btn small ghost" id="avShow">Restore selected</button></div><div class="table-wrap"><table><thead><tr><th><input type="checkbox" id="avAll" aria-label="Select all shown"></th><th>Range</th><th>Free</th><th>Self Allocate</th></tr></thead><tbody id="avRows"></tbody></table></div></div>`;
    const shown = () => data.ranges.filter((r) => !q || (r.name + ' ' + r.country).toLowerCase().includes(q)).sort((x, y) => (y.pool_avail > 0) - (x.pool_avail > 0));
    const mark = () => { const list = shown(), all = list.length > 0 && list.every((r) => picked.has(r.id)); $('#avAll', el).checked = all; $('#avSelect', el).textContent = all ? 'Unselect all' : 'Select all'; };
    const toggle = (value) => { shown().forEach((r) => value ? picked.add(r.id) : picked.delete(r.id)); draw(); };
    const draw = () => { $('#avRows', el).innerHTML = shown().map((r) => `<tr><td><input type="checkbox" data-av="${r.id}" aria-label="Select ${esc(r.name)}" ${picked.has(r.id) ? 'checked' : ''}></td><td>${rangeIdentity(r.country, r.name)}</td><td>${fmt(r.pool_avail)}</td><td><span class="pill ${r.hidden ? 'bad' : 'ok'}">${r.hidden ? 'Removed' : 'Visible'}</span></td></tr>`).join('') || '<tr><td colspan="4"><div class="empty">No ranges.</div></td></tr>'; mark(); };
    const save = (btn, hidden) => act(btn, async () => { if (!picked.size) throw new Error('Select at least one range.'); const r = await post('/api/admin/allocation', { ids: [...picked], hidden }); ok(r.msg); picked.clear(); data = await get('/api/admin/ranges'); if (ctx.alive()) draw(); });
    draw();
    $('#avq', el).oninput = (e) => { q = e.target.value.trim().toLowerCase(); draw(); };
    on(el, 'change', '[data-av]', (e, b) => { b.checked ? picked.add(+b.dataset.av) : picked.delete(+b.dataset.av); mark(); });
    $('#avAll', el).onchange = (e) => toggle(e.target.checked);
    $('#avSelect', el).onclick = () => toggle(!shown().every((r) => picked.has(r.id)));
    $('#avHide', el).onclick = (e) => save(e.currentTarget, true);
    $('#avShow', el).onclick = (e) => save(e.currentTarget, false);
  };

  PAGES.syncRanges = async (el, ctx) => {
    let data = await get('/api/admin/ranges'), q = '';
    if (!ctx.alive()) return;
    el.innerHTML = `${backLink()}<div class="card"><h2>Sync Ranges <span class="badge" id="srCount">0</span></h2><p class="muted">Every range with free numbers shows here and in Self Allocate automatically (auto sync every 10 minutes). Ranges with zero numbers are not shown.</p><div class="page-toolbar"><button class="btn small" id="srSync">${ico('refresh')} Sync Ranges + Numbers</button><input id="srq" placeholder="Search ranges..." aria-label="Search ranges"></div><p class="muted" id="srProgress"></p><div class="table-wrap"><table><thead><tr><th>Range</th><th>Free numbers</th><th>Self Allocate</th></tr></thead><tbody id="srRows"></tbody></table></div></div>`;
    const draw = () => { const live = data.ranges.filter((r) => r.pool_avail > 0); $('#srCount', el).textContent = live.length; $('#srRows', el).innerHTML = live.filter((r) => !q || (r.name + ' ' + r.country).toLowerCase().includes(q)).map((r) => `<tr><td>${rangeIdentity(r.country, r.name)}</td><td>${fmt(r.pool_avail)}</td><td><span class="pill ${r.hidden ? 'bad' : 'ok'}">${r.hidden ? 'Removed by admin' : 'Visible'}</span></td></tr>`).join('') || '<tr><td colspan="3"><div class="empty">No ranges with numbers. Click Sync.</div></td></tr>'; };
    const reload = async () => { data = await get('/api/admin/ranges'); if (ctx.alive()) draw(); };
    draw();
    $('#srq', el).oninput = (e) => { q = e.target.value.trim().toLowerCase(); draw(); };
    $('#srSync', el).onclick = (e) => act(e.currentTarget, async () => { const prog = $('#srProgress', el); await syncAll(prog); await reload();
      });
    ctx.every(() => reload().catch(() => {}), 60000);
  };

  PAGES.priceSet = async (el, ctx) => {
    const [r, u] = await Promise.all([get('/api/admin/ranges'), get('/api/users')]);
    if (!ctx.alive()) return;
    const ranges = r.ranges.filter((x) => x.pool_avail > 0 && !x.hidden), users = u.users.filter((x) => x.role !== 'admin');
    let rates = {};
    el.innerHTML = `${backLink()}<div class="card" id="ps1"><h2>Price Set <span class="badge">${ranges.length} ranges</span></h2><p class="muted">Price per OTP. Save sets it as the normal payout and in the Master Pool; then pick users to give them the same price.</p><div class="page-toolbar"><input id="psAllPrice" type="number" min="0" step="any" placeholder="One price for all" aria-label="Price for all ranges"><button class="btn small ghost" id="psFill">Fill all</button></div><div>${ranges.map((x) => `<div class="price-row">${rangeIdentity(x.country, x.name)}<input type="number" min="0" step="any" data-price="${x.id}" value="${x.price}" placeholder="0" aria-label="Price for ${esc(x.name)}"></div>`).join('') || '<div class="empty">No ranges on the allocation page.</div>'}</div><button class="btn" id="psSave">Save</button></div>
      <div class="card" id="ps2" hidden><h2>Select users</h2><label class="check-inline"><input type="checkbox" id="psAllUsers"> Select all</label><div>${users.map((x) => `<label class="price-row"><span>${esc(x.username)} <small class="muted">${esc(x.role)}</small></span><input type="checkbox" data-user="${x.id}"></label>`).join('')}</div>
      <h2>Update which OTPs?</h2><p>${[['all', 'All OTPs'], ['today', "Today's OTPs"], ['week', "This week's OTPs"]].map(([v, l], i) => `<label class="check-inline"><input type="radio" name="psSince" value="${v}" ${i === 1 ? 'checked' : ''}> ${l}</label>`).join(' ')}</p><p class="muted">New OTPs always use the new price. A team user never gets more than their agent's price.</p><p class="muted" id="psProgress"></p><button class="btn" id="psApply">Apply price</button></div>`;
    $('#psFill', el).onclick = () => { const v = $('#psAllPrice', el).value; $$('[data-price]', el).forEach((i) => { i.value = v; }); };
    $('#psSave', el).onclick = (e) => act(e.currentTarget, async () => { rates = {}; $$('[data-price]', el).forEach((i) => { if (i.value !== '' && +i.value >= 0) rates[i.dataset.price] = +i.value; }); if (!Object.keys(rates).length) throw new Error('Enter at least one price.'); await post('/api/admin/price-set', { user_ids: [], rates }); ok('Prices saved to the Master Pool.'); $('#ps2', el).hidden = false; $('#ps2', el).scrollIntoView(); });
    $('#psAllUsers', el).onchange = (e) => $$('[data-user]', el).forEach((i) => { i.checked = e.target.checked; });
    $('#psApply', el).onclick = (e) => act(e.currentTarget, async () => {
      const chosen = users.filter((x) => $(`[data-user="${x.id}"]`, el).checked); if (!chosen.length) throw new Error('Select at least one user.');
      const since = $('[name="psSince"]:checked', el).value, range_ids = Object.keys(rates).map(Number), prog = $('#psProgress', el); let changed = 0;
      if (!confirm(`Set prices for ${range_ids.length} range(s) on ${chosen.length} user(s)? Balances change for the OTPs you chose to update.`)) return;
      await post('/api/admin/price-set', { user_ids: chosen.map((x) => x.id), rates });
      for (const [n, x] of chosen.entries()) { let last_id = 0, done = false; while (!done) { prog.textContent = `Updating ${x.username} (${n + 1}/${chosen.length})…`; const res = await post('/api/reprice', { kind: 'account', id: x.id, role: x.role, since, range_ids, last_id }); done = res.done; last_id = res.last_id; changed += res.changed; } }
      prog.textContent = `Done: ${changed} OTP(s) updated.`; ok('Prices saved.');
    });
  };

  PAGES.ranges = async (el, ctx) => {
    let [s,data]=await Promise.all([get('/api/admin/settings'),get('/api/admin/ranges')]);if(!ctx.alive())return;
    el.innerHTML=`<div class="card lamix-status"><div class="page-toolbar"><div><h2><span class="status-dot ${s.status.error?'bad':s.status.ok_at?'ok':'pending'}"></span>Lamix API: ${s.status.error?'Needs attention':s.status.ok_at?'Running':'Not fetched yet'}</h2><p class="muted">${s.status.error?esc(s.status.error):'Manage the master pool and request ranges from Lamix.'}</p></div><a class="btn small ghost" href="#/lamix">API settings</a></div></div><div class="card lamix-sync-card"><h2>Sync Ranges</h2><div class="inline-form"><button class="btn" id="rSyncNow">Sync ranges now</button><button class="btn ghost" id="rTest">Test connection</button></div><p class="muted" id="rSyncProgress"></p><p class="muted" id="rSummary"></p></div><div class="card lamix-master-card accent-card"><h2>Master Pool <span class="badge" id="rMasterCount"></span></h2><div class="table-wrap lamix-pool-scroll"><table><thead><tr><th>Range</th><th>Free</th><th>Allocated</th><th>Payout</th></tr></thead><tbody id="rMasterRows"></tbody></table></div></div><div class="card lamix-request-card"><h2>Request / Unassigned <span class="badge" id="rRequestCount"></span></h2><p class="muted">Pick a range and press Request. Lamix decides how many numbers are available; synced numbers appear in the Master Pool.</p><div class="table-wrap"><table><thead><tr><th>Range</th><th>Payout</th><th></th></tr></thead><tbody id="rRequestRows"></tbody></table></div></div>`;
   const recentCard = document.createElement('div');
recentCard.className = 'card accent-card';

recentCard.innerHTML = `
    <div class="page-toolbar">
        <h2>Recent Ranges</h2>
        <button class="btn small ghost" id="refreshRecent">
            Refresh
        </button>
    </div>
    <div id="recentRangeReport">Loading...</div>
`;

$('.lamix-sync-card', el).after(recentCard);

const loadRecentReport = async () => {
    const box = $('#recentRangeReport', recentCard);

    try {
        const result = await get('/api/admin/lamix/range-audit');
        const a = result.audit;

        if (!a) {
            box.textContent = 'No sync record yet.';
            return;
        }

        box.innerHTML = `
            <p>Ranges checked: <b>${fmt(a.ranges_checked)}</b></p>
            <p>Status: ${esc(a.status)}</p>
            <p>Last sync: ${esc(new Date(a.checked_at).toLocaleString())}</p>
        `;
    } catch (e) {
        box.textContent = e.message;
    }
};

$('#refreshRecent', recentCard).onclick = loadRecentReport;
loadRecentReport();
    const draw=()=>{const withNumbers=data.ranges.filter((r)=>r.pool_avail>0||Number(r.allocated)>0),empty=data.ranges.filter((r)=>!r.pool_avail);$('#rMasterCount',el).textContent=`${withNumbers.length} ranges with numbers`;$('#rRequestCount',el).textContent=`${empty.length} ranges with 0 free numbers`;$('#rSummary',el).textContent=`${data.ranges.length} ranges · ${withNumbers.length} with numbers · ${empty.length} without free numbers`;$('#rMasterRows',el).innerHTML=[...data.ranges].sort((x,y)=>(y.pool_avail>0)-(x.pool_avail>0)).map((r)=>`<tr><td>${rangeIdentity(r.country,r.name)}</td><td class="numeric">${fmt(r.pool_avail)}</td><td class="numeric">${fmt(r.allocated||0)}</td><td class="numeric">${money(r.price)}</td></tr>`).join('')||'<tr><td colspan="4"><div class="empty">No numbers in the pool yet.</div></td></tr>';$('#rRequestRows',el).innerHTML=empty.map((r)=>`<tr><td>${rangeIdentity(r.country,r.name)}</td><td>${money(r.price)}</td><td>${r.lamix_id?((r.requested_at&&data.now-r.requested_at<180)?'<span class="pill ok">Requested</span>':`<button class="btn small" data-request-range="${r.id}">${ico('send')} Request range</button>`):'<span class="muted">No Lamix range linked</span>'}</td></tr>`).join('')||'<tr><td colspan="3"><div class="empty">All ranges have free numbers.</div></td></tr>';};draw();
    const reload=async()=>{data=await get('/api/admin/ranges');if(ctx.alive())draw();};
    $('#rSyncNow',el).onclick=(e)=>act(e.currentTarget,async()=>{await syncAll($('#rSyncProgress',el));await reload();});$('#rTest',el).onclick=(e)=>act(e.currentTarget,async()=>{const r=await post('/api/admin/lamix',{step:'test'});$('#rSyncProgress',el).textContent=r.msg;ok(r.msg);});
    on(el,'click','[data-request-range]',(e,b)=>act(b,async()=>{const r=await post('/api/request-range',{range_id:+b.dataset.requestRange});ok(r.added?`${r.added} numbers added to the pool`:'Range requested.');await reload();}));
  };

  /* ---- admin: live OTP (50 per page) ---- */
  PAGES.live = async (el, ctx) => {
    let page = 1, q = '', date = '';
    el.innerHTML = `<div class="card flat live-card accent-card"><h2>Live OTP <span class="badge" id="lTot">0</span> <span class="badge" id="lLive">live</span></h2>
      <div class="inline-form"><div><input id="lq" placeholder="Number prefix or exact CLI..."></div><div><input id="ld" type="date" title="Panel day (05:00 - 05:00)"></div><button class="btn small ghost" id="lc">Clear</button><span class="muted" id="lInfo"></span></div><div id="lBody"></div></div>`;
    const load = async () => {
      const d = await get('/api/admin/live', { page, q, date }); if (!ctx.alive()) return; page = d.page;
      $('#lTot', el).textContent = d.total; $('#lInfo', el).textContent = d.total ? `Showing ${d.from}-${d.to} of ${d.total}` : ''; $('#lLive', el).style.display = page === 1 ? '' : 'none';
      $('#lBody', el).innerHTML = smsTable(d.rows, true) + pager(d.page, d.pages);
    };
    await load();
    let t; $('#lq', el).oninput = (e) => { clearTimeout(t); t = setTimeout(() => { q = e.target.value.trim(); page = 1; load().catch(bad); }, 350); };
    $('#ld', el).onchange = (e) => { date = e.target.value; page = 1; load().catch(bad); };
    $('#lc', el).onclick = () => { $('#lq', el).value = $('#ld', el).value = ''; q = date = ''; page = 1; load().catch(bad); };
    on(el, 'click', '[data-p]', (e, b) => { page = +b.dataset.p; load().catch(bad); window.scrollTo(0, 0); });
    ctx.onOtp(() => { if (page === 1) load().catch(() => {}); });      // only page 1 is live
  };

  /* ---- admin: Lamix settings + sync ---- */
  PAGES.lamix = async (el, ctx) => {
    let s=await get('/api/admin/settings');if(!ctx.alive())return;
    const when=(ms)=>ms?new Date(ms).toLocaleString():'never';
    const epDefaults={ranges:{method:'GET',path:'/ranges'},numbers:{method:'GET',path:'/numbers'},messages:{method:'GET',path:'/messages'},sign:{method:'POST',path:'/numbers/sign'},assign:{method:'POST',path:'/numbers/assign'},unassign:{method:'POST',path:'/numbers/unassign'}};
    const epLabels={ranges:'List ranges',numbers:'List my numbers',messages:'Incoming SMS / OTP',sign:'Request / sign numbers',assign:'Allocate numbers',unassign:'Release numbers'};
    el.innerHTML=`<div class="card lamix-config accent-card"><h2><span class="status-dot ${s.status.error?'bad':s.status.ok_at?'ok':'pending'}" id="lamixStatusDot"></span>Lamix API</h2><div class="grid cols-2 lamix-fields"><div class="lamix-general"><label for="sBase">Base URL</label><input id="sBase" value="${esc(s.lx_base)}"><label for="sKey">API key <span id="sKeyStatus" class="pill ${s.key_set?'ok':'bad'}">${s.key_set?'saved':'not set'}</span></label><input id="sKey" type="password" placeholder="${s.key_set?'leave empty to keep the current key':'paste your Lamix API key'}" autocomplete="off"><label class="check-inline lamix-check"><input id="sRemoveKey" type="checkbox"> Remove the saved key</label><label for="sDef">Default payout for newly synced ranges ($)</label><input id="sDef" type="number" step="0.0001" min="0" value="${Number(s.default_range_price||0).toFixed(4)}"><p class="muted">Every range synced from Lamix goes into the Master Pool automatically.</p><label for="sHour">Panel day starts at (hour, 0–23) — OTPs before this hour count for the previous day</label><input id="sHour" type="number" min="0" max="23" value="${s.day_start_hour}"><label for="sImp">On the very first fetch, import messages from the last (minutes)</label><input id="sImp" type="number" min="0" max="1440" value="${esc(s.lx_import_minutes)}"><label class="check-inline lamix-check"><input id="sNotify" type="checkbox" ${s.notify_allocations?'checked':''}> Tell Lamix about allocations (calls the allocate endpoint)</label></div><div class="lamix-endpoints"><label>Endpoints <span class="muted">(change if your Lamix account uses different routes)</span></label>${Object.keys(epDefaults).map((key)=>{const ep=(s.endpoints||{})[key]||epDefaults[key];return `<div class="endpoint-row" data-endpoint="${key}"><div class="endpoint-inputs"><select class="ep-method" aria-label="${epLabels[key]} method">${['GET','POST'].map((method)=>`<option value="${method}" ${method===ep.method?'selected':''}>${method}</option>`).join('')}</select><input class="ep-path" value="${esc(ep.path)}" aria-label="${epLabels[key]} endpoint"></div><small>${epLabels[key]}</small></div>`;}).join('')}</div></div><div class="inline-form lamix-actions"><button class="btn" id="sSave" type="button">Save Lamix settings</button><button class="btn ghost" id="sTest" type="button">Health check / Test connection</button><button class="btn ghost" id="sFetch" type="button">Fetch messages now</button><button class="btn ghost" id="sSync" type="button">Sync ranges + numbers now</button><span class="muted" id="sProg"></span></div><p class="muted lamix-inbox-status" id="lamixInboxStatus">Inbox: ${s.status.error?`<span class="pill bad">error</span> ${esc(s.status.error)}`:s.status.ok_at?`<span class="pill ok">running</span> last fetch ${esc(when(s.status.ok_at))}, last new SMS ${esc(when(s.status.new_at))}`:'not fetched yet — save your Lamix API key first'}</p>${s.status.notify_error?`<p class="alert err">${esc(s.status.notify_error)}</p>`:''}</div>
      <div class="card panel-config"><h2>Panel Settings</h2><div class="grid cols-2"><div><label for="sName">Panel name</label><input id="sName" value="${esc(s.panel_name)}"><label for="sTz">Time zone (hours from UTC; Pakistan = 5)</label><input id="sTz" type="number" min="-12" max="14" value="${s.tz_offset}"><label for="sPoll">Check for new SMS every (seconds)</label><input id="sPoll" type="number" min="2" max="60" value="${s.poll_sec}"></div><div><label for="sAuto">Auto sync ranges and numbers every (minutes; 0 = off)</label><input id="sAuto" type="number" min="0" max="1440" value="${esc(s.auto_sync_min)}"><label for="sQty">Numbers per range request</label><input id="sQty" type="number" min="1" max="500" value="${esc(s.range_request_qty)}"><label for="sMax">Maximum numbers per self-allocation</label><input id="sMax" type="number" min="1" max="5000" value="${esc(s.max_alloc)}"></div></div><button class="btn" id="sPanelSave">Save panel settings</button></div><div id="databaseSettings"></div>`;
    const val=(id)=>$(id,el).value;
    const removeApiBtn = document.createElement('button');

removeApiBtn.className = 'btn danger';
removeApiBtn.textContent = 'Remove API';
removeApiBtn.style.marginTop = '10px';

$('#sKey', el).after(removeApiBtn);

removeApiBtn.onclick = () => {
    if (!confirm('Remove the saved API connection?')) return;

    $('#sRemoveKey', el).checked = true;
    $('#sKey', el).value = '';
    $('#sSave', el).click();
};
    $('#sRemoveKey',el).onchange=(e)=>{$('#sKey',el).disabled=e.target.checked;if(e.target.checked)$('#sKey',el).value='';};
    $('#sSave',el).onclick=(e)=>act(e.currentTarget,async()=>{const endpoints={};$$('[data-endpoint]',el).forEach((row)=>{endpoints[row.dataset.endpoint]={method:$('.ep-method',row).value,path:$('.ep-path',row).value.trim()};});const r=await post('/api/admin/settings',{lx_base:val('#sBase'),lx_key:val('#sKey'),remove_key:$('#sRemoveKey',el).checked,notify_allocations:$('#sNotify',el).checked,default_range_price:val('#sDef'),day_start_hour:val('#sHour'),lx_import_minutes:val('#sImp'),endpoints});ok(r.msg);$('#sKey',el).value='';s=await get('/api/admin/settings');if(!ctx.alive())return;$('#sRemoveKey',el).checked=false;$('#sKey',el).disabled=false;$('#sKey',el).placeholder=s.key_set?'leave empty to keep the current key':'paste your Lamix API key';$('#sKeyStatus',el).textContent=s.key_set?'saved':'not set';$('#sKeyStatus',el).className='pill '+(s.key_set?'ok':'bad');});
    $('#sPanelSave',el).onclick=(e)=>act(e.currentTarget,async()=>{const r=await post('/api/admin/settings',{panel_name:val('#sName'),tz_offset:val('#sTz'),poll_sec:val('#sPoll'),auto_sync_min:val('#sAuto'),range_request_qty:val('#sQty'),max_alloc:val('#sMax')});ok(r.msg);const name=val('#sName').trim();if(name){cfg.panelName=name;$('.logo-name').textContent=name;baseTitle=$('#pageTitle').textContent+' - '+name;applyTitle();}cfg.pollSec=Math.max(2,+val('#sPoll')||5);stopEngine();startEngine();});
    $('#sTest',el).onclick=(e)=>act(e.currentTarget,async()=>{const r=await post('/api/admin/lamix',{step:'test'});$('#sProg',el).textContent=r.msg;ok(r.msg);});$('#sSync',el).onclick=(e)=>act(e.currentTarget,()=>syncAll($('#sProg',el)));
    $('#sFetch',el).onclick=(e)=>act(e.currentTarget,async()=>{const r=await get('/api/poll');setLive('sms_today',r.count,0);setLive('earn_today',r.earn_today,4);setLive('balance',r.balance,4);$('#sProg',el).textContent='Message check completed. New received SMS appear in Live OTP.';});
    if(window.AlphaDatabaseSettings)await window.AlphaDatabaseSettings.mount($('#databaseSettings',el),{get,post,esc,ico,act,ok,bad});
  };

  /* ================================================================ Panel Report (admin only) */
  PAGES.panelReport = async (el, ctx) => {
    let filter = 'today', from = '', to = '', data = null, busy = false;

    el.innerHTML = `${backLink()}
      <div class="card payout-header accent-card">
        <div class="page-toolbar">
          <div>
            <h2>Panel Report</h2>
            <p class="muted" id="prPeriod">Select a period and press <b>Fetch Data</b>.</p>
          </div>
          <div class="toolbar-actions">
            <button class="btn small" id="prFetch">${ico('refresh')} Fetch Data</button>
            <button class="btn small ghost" id="prExcel" disabled>${ico('download')} Download Excel</button>
          </div>
        </div>

        <div class="inline-form period-tabs" id="prTabs">
          ${[['today','Today'],['yesterday','Yesterday'],['7days','Last 7 Days'],['week','This Week'],['last_week','Last Week'],['month','This Month'],['last_month','Last Month'],['all','All Time']]
            .map(([v,l]) => `<button class="btn small ${v==='today'?'active':'ghost'}" data-f="${v}">${l}</button>`).join('')}
        </div>

        <div class="inline-form" id="prCustom" style="margin-top:14px">
          <div><label for="prFrom">Custom — from</label><input id="prFrom" type="date"></div>
          <div><label for="prTo">Custom — to</label><input id="prTo" type="date"></div>
          <button class="btn small ghost" id="prApplyCustom" type="button">Use custom range</button>
        </div>
      </div>

      <div class="card" id="prProgressCard" hidden>
        <div class="progress-track" style="height:8px;background:var(--hover);border-radius:6px;overflow:hidden;margin-top:8px">
          <div id="prProgressBar" style="height:100%;width:0%;background:linear-gradient(90deg,var(--a1),var(--a2));transition:width .25s ease"></div>
        </div>
        <p class="muted" id="prProgressText" style="margin-top:10px;font-size:12px">Preparing…</p>
      </div>

      <div id="prStats" class="dashboard-stats" style="display:none"></div>
      <div id="prBody"></div>`;

    const drawTabs = () => $$('#prTabs [data-f]', el).forEach(b => {
      const active = b.dataset.f === filter && !from;
      b.classList.toggle('active', active);
      b.classList.toggle('ghost', !active);
    });

    const drawStats = () => {
      const t = data.totals;
      $('#prStats', el).style.display = '';
      $('#prStats', el).innerHTML =
        statCard('users',  'Total Users',    fmt(t.users),   null, 0) +
        statCard('signal', 'Total Records',  fmt(t.records), null, 0) +
        statCard('message','Total SMS',      fmt(t.sms),     null, 0) +
        statCard('wallet', 'Total Earnings', money(t.earnings), null, 4);
    };

    const drawBody = () => {
      if (!data.users.length) {
        $('#prBody', el).innerHTML = `<div class="card"><div class="empty">No payout records in this period.</div></div>`;
        return;
      }
      $('#prBody', el).innerHTML = data.users.map(u => `
        <div class="card report-card accent-card">
          <h2>${esc(u.username)} ${u.agent_name ? `<small class="muted" style="font-weight:500">— agent: ${esc(u.agent_name)}</small>` : ''}</h2>
          <div class="table-wrap"><table class="payout-report">
            <thead><tr><th>Range</th><th>Country</th><th class="numeric">Payout rate</th><th class="numeric">SMS count</th><th class="num">Earnings (USD)</th></tr></thead>
            <tbody>${u.rows.map(r => `
              <tr>
                <td>${esc(r.range)}</td>
                <td>${esc(r.country || '—')}</td>
                <td class="numeric">${money(r.price)}</td>
                <td class="numeric">${fmt(r.n)}</td>
                <td class="num">${money(r.earn)}</td>
              </tr>`).join('')}
            </tbody>
            <tfoot><tr class="report-total">
              <td colspan="3">Subtotal — ${esc(u.username)}</td>
              <td class="numeric">${fmt(u.subtotalN)}</td>
              <td class="num">${money(u.subtotalEarn)}</td>
            </tr></tfoot>
          </table></div>
        </div>`).join('') + `
        <div class="card"><table class="payout-report"><tfoot><tr class="report-total">
          <td colspan="3"><b>Grand total — ${esc(data.from)} → ${esc(data.to)}</b></td>
          <td class="numeric"><b>${fmt(data.totals.sms)}</b></td>
          <td class="num"><b>${money(data.totals.earnings)}</b></td>
        </tr></tfoot></table></div>`;
    };

    const setProgress = (pct, label) => {
      $('#prProgressCard', el).hidden = false;
      $('#prProgressBar', el).style.width = Math.max(0, Math.min(100, pct)) + '%';
      $('#prProgressText', el).textContent = label;
    };

    const fetchData = (btn) => act(btn, async () => {
      if (busy) return;
      busy = true;
      $('#prExcel', el).disabled = true;
      data = null;
      const params = {};
      if (from && to) { params.from = from; params.to = to; }
      else            { params.filter = filter; }

      setProgress(15, 'Querying historical payout records…');
      const timer = setInterval(() => {
        const w = parseInt($('#prProgressBar', el).style.width) || 15;
        if (w < 90) setProgress(w + 7, 'Aggregating per user…');
      }, 260);

      try {
        data = await get('/api/admin/panel-report', params);
        clearInterval(timer);
        setProgress(100, `Ready — ${data.totals.users} users, ${data.totals.records} records.`);
        $('#prPeriod', el).innerHTML = `<b>${esc(data.from)}</b> → <b>${esc(data.to)}</b>`;
        drawStats();
        drawBody();
        $('#prExcel', el).disabled = !data.users.length;
      } catch (e) {
        clearInterval(timer);
        setProgress(0, 'Fetch failed. See the toast.');
        throw e;
      } finally {
        busy = false;
      }
    });

  const downloadExcel = (btn) => act(btn, async () => {
  if (!data) throw new Error('Fetch the data first.');
  
  const params = {};
  if (from && to) { params.from = from; params.to = to; }
  else            { params.filter = filter; }

  setProgress(50, 'Preparing individual OTP records…');
  
  const excelData = await get('/api/admin/panel-report-excel', params);
  setProgress(80, 'Generating Excel file…');

  const H = ['Username', 'Agent name', 'Time', 'Number', 'Range', 'CLI', 'OTP / Message', 'Earning ($)'];
  
  const safe = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return s.replace(/[&<>]/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[ch]));
  };
  const row = (cells, bold) => '<tr>' + cells.map(c => `<td${bold?' style="font-weight:600;background:#e2e8f0"':''}>${safe(c)}</td>`).join('') + '</tr>';

  let html = '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body><table border="1">';
  html += row([`Panel Report — ${excelData.from} to ${excelData.to}`, '', '', '', '', '', '', ''], true);
  html += row(['', '', '', '', '', '', '', '']);

  const users = {};
  for (const r of excelData.rows) {
    if (!users[r.user_id]) users[r.user_id] = { username: r.username, agent_name: r.agent_name, rows: [], totalSms: 0, totalEarn: 0 };
    users[r.user_id].rows.push(r);
    users[r.user_id].totalSms += 1;
    users[r.user_id].totalEarn += Number(r.rate);
  }

  let grandSms = 0, grandEarn = 0;

  for (const uid in users) {
    const u = users[uid];
    html += row([`USER: ${u.username}`, `AGENT: ${u.agent_name || '—'}`, `TOTAL SMS: ${u.totalSms}`, `TOTAL $: ${u.totalEarn.toFixed(4)}`, '', '', '', ''], true);
    html += '<tr>' + H.map(h => `<th style="background:#c7d2fe;font-weight:600">${safe(h)}</th>`).join('') + '</tr>';
    
    for (const r of u.rows) {
      const d = new Date(r.ts * 1000);
      const timeStr = d.toLocaleString('en-GB', { timeZone: 'Asia/Karachi', hour12: false }).replace(',', '');

      html += row([
        u.username,
        u.agent_name || '',
        timeStr,
        "'" + r.phone, 
        r.range_name,
        r.cli || '-',
        r.content || '-',
        Number(r.rate).toFixed(4)
      ]);
    }
    
    html += row(['', '', '', '', '', '', `Subtotal (${u.username})`, u.totalEarn.toFixed(4)], true);
    html += row(['', '', '', '', '', '', '', '']);
    
    grandSms += u.totalSms;
    grandEarn += u.totalEarn;
  }

  html += row(['', '', '', '', '', '', 'GRAND TOTAL', grandEarn.toFixed(4)], true);
  html += '</table></body></html>';

  const blob = new Blob([html], { type: 'application/vnd.ms-excel;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `panel-report-${excelData.from}-to-${excelData.to}.xls`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  
  setProgress(100, 'Excel downloaded successfully.');
  ok('Excel downloaded.');
});

    drawTabs();
    on(el, 'click', '[data-f]', (e, b) => { filter = b.dataset.f; from = to = ''; $('#prFrom', el).value = ''; $('#prTo', el).value = ''; drawTabs(); });
    $('#prApplyCustom', el).onclick = (e) => {
      const f = $('#prFrom', el).value, t = $('#prTo', el).value;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(f) || !/^\d{4}-\d{2}-\d{2}$/.test(t)) return bad(new Error('Pick both dates.'));
      if (f > t) return bad(new Error('The "from" date must be before "to".'));
      from = f; to = t;
      $$('#prTabs [data-f]', el).forEach(x => { x.classList.remove('active'); x.classList.add('ghost'); });
    };
    $('#prFetch', el).onclick = (e) => fetchData(e.currentTarget);
    $('#prExcel', el).onclick = (e) => downloadExcel(e.currentTarget);
  };

  /* ---- motivational quotes: a quote never repeats until all were shown ---- */
  const QUOTES = window.QUOTES || [];
  function pickQuote(seed) { let h = 0; for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return QUOTES[h % QUOTES.length] || ['Be a voice, not an echo.', '']; }
  function quotes(box, ctx) {
    if (!QUOTES.length) return;
    const tx = $('.q-text', box), by = $('.q-by', box), bar = $('.q-bar i', box), every = 9000;
    const seenQ = () => { try { return JSON.parse(localStorage.getItem('rooh_q_seen') || '[]'); } catch (e) { return []; } };
    const next = () => {
      let seen = seenQ(), pool = QUOTES.map((_, i) => i).filter((i) => !seen.includes(i)); if (!pool.length) { seen = []; pool = QUOTES.map((_, i) => i); }
      const pick = pool[Math.floor(Math.random() * pool.length)]; seen.push(pick); try { localStorage.setItem('rooh_q_seen', JSON.stringify(seen)); } catch (e) { /* ignore */ }
      [tx, by].forEach((e) => { e.classList.remove('swap'); void e.offsetWidth; e.classList.add('swap'); });
      tx.textContent = QUOTES[pick][0]; by.textContent = QUOTES[pick][1] ? '- ' + QUOTES[pick][1] : '';
      if (bar) { bar.classList.remove('run'); void bar.offsetWidth; bar.style.animationDuration = every + 'ms'; bar.classList.add('run'); }
    };
    next(); ctx.every(() => { if (!document.hidden) next(); }, every);
  }

  /* ================================================================ live OTP engine: every N seconds, sounds one by one, title counter */
  let seen = {}, baseCount = null, items = [], unread = 0, hiddenCount = 0, baseTitle = document.title, ticker = null, polling = 0, wl = null, ctxA = null, soundQ = 0, soundBusy = false, blocked = false;
  const soundOn = () => { try { return localStorage.getItem('sms_sound_enabled') !== 'false'; } catch (e) { return true; } };
  const soundIndex = () => { let v = '0'; try { v = localStorage.getItem('sms_sound_choice') || '0'; } catch (e) { /* ignore */ } const m = /^sound(\d+)$/.exec(v); const n = m ? +m[1] - 1 : +v; return n >= 0 && n < 15 ? n : 0; };
  const PARTS = { bell: [[1, 1, 5], [2.76, .55, 7.5], [5.4, .3, 11], [8.93, .15, 16]], mallet: [[1, 1, 9], [3.93, .35, 16], [9.2, .1, 30]], pluck: [[1, 1, 4.2], [2, .5, 6], [3, .3, 8], [4, .18, 10]], coin: [[1, 1, 3.2], [2, .45, 4.5], [3, .2, 6]], chime: [[1, 1, 4], [2, .4, 5.5], [3, .25, 7], [4, .15, 9], [5, .1, 11]], digital: [[1, 1, 6], [2, .3, 8], [3, .15, 10]], magic: [[1, 1, 3.5], [2, .5, 5], [3, .3, 6.5], [4, .2, 8], [5, .1, 10]], pop: [[1, 1, 4], [1.5, .3, 6], [2, .2, 8]], click: [[1, 1, 12], [2, .2, 15]], sine: [[1, 1, 4]] };
  const SOUNDS = [['Ping', null],
    ['Crystal bell', [['bell', 1318.5, 0, 900, .34], ['bell', 1975.5, 130, 900, .30], ['bell', 2637, 260, 1100, .26]]],
    ['Coin', [['coin', 987.8, 0, 110, .40], ['coin', 1318.5, 95, 650, .40], ['bell', 2637, 95, 450, .10]]],
    ['Marimba run', [523.3, 659.3, 784, 1046.5].map((f, i) => ['mallet', f, i * 110, 520, .42])],
    ['Harp glide', [392, 493.9, 587.3, 784, 987.8, 1174.7].map((f, i) => ['pluck', f, i * 75, 900, .30])],
    ['Success', [['bell', 784, 0, 160, .30], ['bell', 1046.5, 120, 160, .30], ['bell', 1318.5, 240, 160, .30], ...[1046.5, 1318.5, 1568].map((f) => ['bell', f, 380, 1100, .24])]],
    ['Bubble pop', [['sine', 380, 0, 130, .55, 1250], ['sine', 520, 170, 110, .45, 1500], ['sine', 700, 330, 100, .35, 1900]]],
    ['Soft chime', [['chime', 1046.5, 0, 600, .35], ['chime', 1318.5, 80, 600, .30], ['chime', 1760, 160, 700, .25], ['chime', 2093, 240, 800, .20]]],
    ['Digital beep', [['digital', 880, 0, 120, .40], ['digital', 1108.7, 60, 120, .35], ['digital', 1396.9, 120, 120, .30]]],
    ['Magic sparkle', [['magic', 1568, 0, 200, .35], ['magic', 1975.5, 70, 250, .30], ['magic', 2489, 140, 300, .25], ['magic', 3136, 210, 400, .20], ['magic', 3951, 280, 500, .15]]],
    ['Notification pop', [['pop', 1174.7, 0, 100, .45], ['pop', 1568, 50, 100, .40], ['pop', 2093, 100, 120, .35], ['pop', 2793.8, 150, 150, .30]]],
    ['Gentle bell', [['bell', 659.3, 0, 800, .35], ['bell', 880, 100, 900, .30], ['bell', 1174.7, 200, 1000, .25], ['bell', 1568, 300, 1200, .20]]],
    ['UI click', [['click', 2000, 0, 40, .40], ['click', 1500, 5, 60, .30], ['click', 1000, 10, 80, .20]]],
    ['Positive tone', [['chime', 523.3, 0, 500, .30], ['chime', 659.3, 50, 550, .28], ['chime', 784, 100, 600, .26], ['chime', 1046.5, 150, 700, .24], ['chime', 1318.5, 200, 800, .22]]],
    ['Alert pulse', [['digital', 880, 0, 150, .35], ['digital', 880, 200, 150, .30], ['digital', 1108.7, 400, 150, .28], ['digital', 1108.7, 600, 150, .25], ['digital', 1396.9, 800, 300, .30]]]];
  const bufCache = {};
  function buildSound(a, i) {
    if (bufCache[i]) return bufCache[i];
    const R = 44100; let out = new Float32Array(0);
    const grow = (n) => { if (out.length < n) { const o = new Float32Array(n); o.set(out); out = o; } };
    if (!SOUNDS[i][1]) {
      let p = 0, pos = 0;
      for (const [f, secs] of [[880, .14], [1320, .22]]) { const n = Math.floor(R * secs); grow(pos + n); for (let k = 0; k < n; k++) { p += 2 * Math.PI * f / R; out[pos + k] = Math.sin(p) * .55 * Math.min(1, k / 240) * (1 - (k / Math.max(1, n)) * .85); } pos += n; }
    } else for (const [kind, f0, startMs, durMs, vol, f1] of SOUNDS[i][1]) {
      const st = Math.floor(R * startMs / 1000), cnt = Math.floor(R * durMs / 1000), parts = PARTS[kind], ph = parts.map(() => 0);
      grow(st + cnt);
      for (let k = 0; k < cnt; k++) {
        const t = k / R, f = f1 ? f0 + (f1 - f0) * (k / Math.max(1, cnt)) : f0; let v = 0;
        for (let j = 0; j < parts.length; j++) { ph[j] += 2 * Math.PI * f * parts[j][0] / R; v += Math.sin(ph[j]) * parts[j][1] * Math.exp(-parts[j][2] * t); }
        out[st + k] += v * vol * Math.min(1, k / 90) * Math.min(1, (cnt - k) / 600);
      }
    }
    let peak = 0; for (let k = 0; k < out.length; k++) { const x = Math.abs(out[k]); if (x > peak) peak = x; }
    const gain = peak > .9 ? .9 / peak : 1; for (let k = 0; k < out.length; k++) out[k] *= gain;
    const buf = a.createBuffer(1, out.length, R); buf.getChannelData(0).set(out);
    return (bufCache[i] = buf);
  }
  function audio() {
    try { if (!ctxA) ctxA = new (window.AudioContext || window.webkitAudioContext)(); if (ctxA.state === 'suspended') ctxA.resume(); } catch (e) { /* no audio */ }
    return ctxA && ctxA.state === 'running' ? ctxA : null;
  }
  ['pointerdown', 'keydown', 'touchstart'].forEach((ev) => document.addEventListener(ev, () => { blocked = false; audio(); }, { passive: true }));
  function playOne() {
    const a = audio();
    if (!a) { soundQ = 0; if (!blocked) { blocked = true; toast('Sound is blocked by the browser', 'Click anywhere on the page once to enable alerts'); } return Promise.resolve(); }
    const buf = buildSound(a, soundIndex()), src = a.createBufferSource();
    src.buffer = buf; src.connect(a.destination); src.start();
    return new Promise((r) => setTimeout(r, buf.duration * 1000 + 150));
  }
  async function drain() {
    if (soundBusy) return; soundBusy = true;
    while (soundQ > 0) { soundQ--; await playOne(); }
    soundBusy = false;
  }
  function queueSound(n) { if (!soundOn() && n !== 1) return; soundQ = Math.min(soundQ + n, 25); drain(); }
  const applyTitle = () => { document.title = hiddenCount > 0 ? `(${hiddenCount}) 🔔 New OTP - ${baseTitle}` : baseTitle; };
  const setBadge = () => { const b = $('#bellBadge'); if (!b) return; b.textContent = unread > 99 ? '99+' : unread; b.classList.remove('show'); void b.offsetWidth; if (unread > 0) b.classList.add('show'); };
  function renderBell() { const l = $('#notifList'); if (!l) return; l.innerHTML = items.length ? items.slice(0, 20).map((it) => `<li><b>${esc(it.cli || 'SMS')}</b><small>${esc(it.number)}${it.user ? ' (' + esc(it.user) + ')' : ''} - ${esc(it.time)}</small></li>`).join('') : '<li class="empty">No new SMS yet</li>'; }
  function countTo(el, to, dec, dur) {
    const from = parseFloat(el.dataset.cur || '0') || 0; if (reduce || !dur) { el.textContent = fmt(to, dec); el.dataset.cur = to; return; }
    let t0 = null; const step = (ts) => { if (t0 === null) t0 = ts; const p = Math.min((ts - t0) / dur, 1), e = 1 - Math.pow(1 - p, 3); el.textContent = fmt(from + (to - from) * e, dec); if (p < 1) requestAnimationFrame(step); else el.dataset.cur = to; }; requestAnimationFrame(step);
  }
  const setLive = (name, v, dec) => $$(`[data-live="${name}"]`).forEach((e) => { e.textContent = (dec ? '$' : '') + fmt(v, dec); });
  async function poll() {
    if (!me || (polling && Date.now() - polling < 12000)) return;
    polling = Date.now();
    try {
      const d = await get('/api/poll');
      setLive('sms_today', d.count, 0); setLive('earn_today', d.earn_today, 4); setLive('balance', d.balance, 4);
      if (baseCount === null) { baseCount = d.count; d.latest.forEach((x) => { seen[x.id] = 1; }); countTo($('#topSmsCount'), d.count, 0, 900); return; }
      const fresh = d.latest.filter((x) => !seen[x.id]).reverse(); d.latest.forEach((x) => { seen[x.id] = 1; });
      const diff = Math.max(d.count - baseCount, fresh.length, 0); baseCount = d.count;
      const top = $('#topSmsCount'); if (top) countTo(top, d.count, 0, 600);
      if (diff > 0) {
        fresh.forEach((f) => items.unshift(f)); unread += diff; setBadge(); renderBell();
        const bell = $('#bellBtn'); if (bell) { bell.classList.remove('ringing'); void bell.offsetWidth; bell.classList.add('ringing'); setTimeout(() => bell.classList.remove('ringing'), 3800); }
        fresh.slice(-6).forEach((f, i) => setTimeout(() => toast('New SMS - ' + (f.cli || 'unknown'), `${f.number}${f.user ? ' (' + f.user + ')' : ''} - ${f.time}`), i * 700));
        queueSound(Math.min(Math.max(diff, fresh.length), 25));
        if (document.hidden) { hiddenCount += diff; applyTitle(); }
        window.dispatchEvent(new CustomEvent('otp:new', { detail: { count: d.count } }));
      }
    } catch (e) { /* offline: try again next round */ } finally { polling = 0; }
  }
  async function wakeLock() { try { if (navigator.wakeLock && !document.hidden && !wl) { wl = await navigator.wakeLock.request('screen'); wl.addEventListener('release', () => { wl = null; }); } } catch (e) { /* not allowed */ } }
  function startEngine() {
    stopEngine(); seen = {}; baseCount = null; items = []; unread = 0; hiddenCount = 0; poll();
    const ms = Math.max(2, cfg.pollSec) * 1000;
    try {
      const w = new Worker(URL.createObjectURL(new Blob([`setInterval(function(){postMessage(1)},${ms})`], { type: 'text/javascript' })));
      w.onmessage = poll; w.onerror = () => { w.terminate(); ticker = setInterval(poll, ms); }; ticker = w;
    } catch (e) { ticker = setInterval(poll, ms); }
    try { if (navigator.locks) navigator.locks.request('ti-panel-keepalive', () => new Promise(() => {})); } catch (e) { /* ignore */ }
    wakeLock(); document.addEventListener('visibilitychange', onVis);
  }
  function stopEngine() { if (ticker) { if (ticker.terminate) ticker.terminate(); else clearInterval(ticker); ticker = null; } document.removeEventListener('visibilitychange', onVis); }
  function onVis() { if (!document.hidden) { hiddenCount = 0; applyTitle(); poll(); wakeLock(); } }

  boot();
})();
