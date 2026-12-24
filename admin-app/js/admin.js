// Admin app: sign-in (password + mandatory authenticator code) and the console.
// Served only by the admin server (ADMIN_PORT). Everything is enforced on the server:
// approved network, admin account, MFA and permissions.
(() => {
  const { $, $$, api, html, raw, toast, busy, showErrors, date, dateTime, STATUS, ApiError } = CJB;
  const onLogin = location.pathname.endsWith('/login.html') || location.pathname.endsWith('/login');

  // ======================= Sign in =======================
  if (onLogin) {
    const login = $('#a-login'), mfa = $('#a-mfa');
    CJB.onSubmit(login, async f => {
      const r = await api.post('/api/admin/auth/login', { email: f.elements.email.value.trim(), password: f.elements.password.value });
      login.hidden = true; mfa.hidden = false;
      if (r.mfa === 'setup') {
        $('#a-setup').hidden = false; $('#a-qr').src = r.qrDataUrl; $('#a-secret').textContent = r.secret;
        $('#a-mfa-intro').textContent = 'Then enter the 6-digit code it shows.';
      }
      $('#a-code').focus();
    });
    CJB.onSubmit(mfa, async f => {
      await api.post('/api/admin/auth/mfa', { code: f.elements.code.value.trim() });
      location.href = '/';
    });
    return;
  }

  // ======================= Console =======================
  const main = $('#a-main'), nav = $('#a-nav'), dlg = $('#dlg');
  let admin, siteUrl = '';

  const SECTIONS = [
    ['overview', 'Overview', null], ['accounts', 'Accounts', 'users.manage'], ['fraud', 'Fraud monitoring', 'fraud.review'],
    ['jobs', 'Job moderation', 'jobs.moderate'], ['webjobs', 'Web job search', 'webjobs.manage'], ['reports', 'Reports', 'reports.review'],
    ['verifications', 'Employer verification', 'employers.verify'], ['audit', 'Audit log', 'audit.view'],
    ['admins', 'Administrators', 'super'], ['settings', 'Platform settings', 'super'], ['rules', 'Fraud rules', 'super'],
    ['announcements', 'Announcements', 'super'], ['vpn', 'Approved networks', 'super'],
    ['subscriptions', 'Subscriptions', 'super'], ['security', 'Security events', 'super'],
  ];
  const allowed = ([, , p]) => !p || (p === 'super' ? admin.role === 'super_admin' : admin.permissions.includes(p));
  const can = p => admin.role === 'super_admin' || admin.permissions.includes(p);

  const h2 = (t, extra = '') => html`<div class="sec-head"><h2>${t}</h2>${raw(extra)}</div>`;
  const empty = t => html`<div class="empty"><p>${t}</p></div>`;
  const name = x => `${x.first_name || ''} ${x.last_name || ''}`.trim();
  const json = v => (v && Object.keys(v).length ? JSON.stringify(v) : '');
  const site = p => siteUrl.replace(/\/$/, '') + p; // links to the public Care Job Board site
  const act = (btn, fn) => busy(btn, async () => { try { await fn(); } catch (err) { toast(err.message); } });
  function wire(map, root = main) { for (const [sel, fn] of Object.entries(map)) $$(sel, root).forEach(el => el.addEventListener('click', e => fn(e.currentTarget))); }
  function openDlg(content, onSubmit) {
    dlg.innerHTML = content; if (!dlg.open) dlg.showModal();
    $$('[data-close]', dlg).forEach(b => (b.onclick = () => dlg.close()));
    const form = $('form', dlg);
    form?.addEventListener('submit', async e => {
      e.preventDefault();
      try { await busy($('.btn.main', form), () => onSubmit(form)); dlg.close(); } catch (err) { showErrors(form, err); }
    });
  }
  /** Ask for a reason (kept in the audit log), then run fn(reason). */
  const reasonDlg = (title, label, fn, required = true, intro = '') => openDlg(html`<form novalidate><h2>${title}</h2>${intro ? raw(html`<p class="sub">${intro}</p>`) : ''}<label class="lab" for="r-why">${label}</label><textarea class="field" id="r-why" name="reason" rows="3" maxlength="500"></textarea><div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Confirm</button></div></form>`,
    async f => { const v = f.elements.reason.value.trim(); if (required && !v) throw new ApiError(400, 'Give a reason. It is kept in the audit log.', { reason: 'Required.' }); await fn(v); });
  const qs = () => new URLSearchParams(location.hash.split('?')[1] || '');
  const go = (sec, params) => { location.hash = `${sec}${params && [...params].length ? '?' + params : ''}`; };

  async function start() {
    try { const me = await api.get('/api/admin/auth/me'); admin = me.user; siteUrl = me.siteUrl || ''; }
    catch (err) {
      if (err.status === 401) { location.href = '/login.html'; return; }
      main.innerHTML = empty(err.message); return;
    }
    $('#a-who').textContent = `${admin.name} (${admin.role === 'super_admin' ? 'Super Admin' : 'Admin'})`;
    $('#a-logout').addEventListener('click', async () => { await api.post('/api/admin/auth/logout').catch(() => {}); location.href = '/login.html'; });
    nav.innerHTML = SECTIONS.filter(allowed).map(([k, l]) => html`<a href="#${k}" data-s="${k}">${l}</a>`).join('');
    addEventListener('hashchange', route);
    route();
  }
  function route() {
    const sec = location.hash.slice(1).split('?')[0];
    const entry = SECTIONS.filter(allowed).find(s => s[0] === sec) || SECTIONS[0];
    $$('a', nav).forEach(a => a.setAttribute('aria-current', a.dataset.s === entry[0] ? 'page' : 'false'));
    main.innerHTML = '<p class="loading">Loading...</p>';
    Promise.resolve(VIEWS[entry[0]](qs())).catch(err => {
      if (err.status === 401) { location.href = '/login.html'; return; }
      main.innerHTML = empty(err.message);
    });
  }

  const table = (heads, rows) => (rows.length ? html`<div class="table-wrap"><table class="table"><thead><tr>${heads.map(h => raw(html`<th scope="col">${h}</th>`))}</tr></thead><tbody>${raw(rows.join(''))}</tbody></table></div>` : empty('Nothing here.'));
  const badge = (s, label) => html`<span class="badge s-${s}">${label || STATUS[s] || s}</span>`;
  const statusBadge = s => badge(s === 'active' ? 'accepted' : 'rejected', s);
  const riskBadge = n => badge(n >= 70 ? 'rejected' : n >= 40 ? 'under_review' : 'accepted', `Risk ${n}`);
  const sevBadge = s => badge(s === 'high' ? 'rejected' : s === 'medium' ? 'under_review' : 'draft', s);
  /** VPN / proxy / Tor / hosting flags from the IP provider. Signals only, never proof. */
  const ipFlags = x => [x.is_vpn && 'VPN', x.is_proxy && 'Proxy', x.is_tor && 'Tor', x.is_datacenter && 'Hosting'].filter(Boolean).join(', ');
  const place = x => [x.city, x.region, x.country].filter(Boolean).join(', ');
  const openAccount = { '[data-acct]': b => accountDlg(b.dataset.acct) };

  const VIEWS = {
    async overview() {
      const links = SECTIONS.filter(allowed).slice(1);
      main.innerHTML = h2(`Welcome, ${admin.name.split(' ')[0]}`) + html`<p class="muted">Your access: ${admin.role === 'super_admin' ? 'everything (Super Admin)' : admin.permissions.join(', ') || 'no permissions yet. Ask a Super Admin.'}</p>
        <div class="cards three">${links.map(([k, l]) => raw(html`<a class="card linkcard" href="#${k}"><h3>${l}</h3></a>`))}</div>`;
      if (admin.role !== 'super_admin') return;
      const a = await api.get('/api/admin/analytics');
      const sum = (rows, f = () => true) => rows.filter(f).reduce((n, r) => n + r.n, 0);
      main.insertAdjacentHTML('beforeend', html`<h3>Platform activity</h3><p class="hint">${a.note}</p><div class="stats">
        ${[['Caregivers', sum(a.users, r => r.role === 'caregiver')], ['Employers', sum(a.users, r => r.role === 'employer')], ['Published jobs', sum(a.jobs, r => r.status === 'published')],
          ['Applications (30 days)', a.totals.applications_30d], ['Interviews (30 days)', a.totals.interviews_30d], ['Invitations (30 days)', a.totals.invitations_30d],
          ['Messages (30 days)', a.totals.messages_30d], ['Paid employers', a.totals.paid_employers],
          ['Open fraud alerts', a.totals.open_alerts], ['High-risk accounts', a.totals.high_risk], ['Open reports', a.totals.open_reports]].map(([l, n]) => raw(html`<div class="stat"><b>${n}</b><span>${l}</span></div>`))}</div>
        <div class="grid2"><div><h4>Jobs by status</h4>${raw(table(['Status', 'Count'], a.jobs.map(r => html`<tr><td>${STATUS[r.status] || r.status}</td><td>${r.n}</td></tr>`)))}</div>
        <div><h4>Applications by status</h4>${raw(table(['Status', 'Count'], a.applications.map(r => html`<tr><td>${STATUS[r.status] || r.status}</td><td>${r.n}</td></tr>`)))}</div></div>
        <h4>Sign-ups, last 30 days</h4>${raw(table(['Day', 'Role', 'New accounts'], a.signups.map(r => html`<tr><td>${date(r.day)}</td><td>${r.role}</td><td>${r.n}</td></tr>`)))}`);
    },

    async accounts(q) {
      const p = new URLSearchParams({ pageSize: 50, page: q.get('page') || 1 });
      for (const k of ['q', 'role', 'status', 'minRisk', 'sort']) if (q.get(k)) p.set(k, q.get(k));
      const r = await api.get(`/api/admin/accounts?${p}`);
      const opt = (k, v, l) => raw(html`<option value="${v}" ${q.get(k) === v ? raw('selected') : ''}>${l}</option>`);
      main.innerHTML = h2('Accounts') + html`<p class="muted">Caregivers (Job Seeker project) and employers (Employer project), through the shared account registry.</p>
        <form class="filters-row" id="uf"><label>Search <input class="field" name="q" value="${q.get('q') || ''}" placeholder="Name, email, phone or account ID"></label>
        <label>Type <select class="field" name="role"><option value="">All</option>${opt('role', 'caregiver', 'Caregivers')}${opt('role', 'employer', 'Employers')}</select></label>
        <label>Status <select class="field" name="status"><option value="">All</option>${['active', 'suspended', 'banned'].map(v => opt('status', v, v))}</select></label>
        <label>Risk <select class="field" name="minRisk"><option value="">Any</option>${opt('minRisk', '40', '40 or more')}${opt('minRisk', '70', '70 or more')}</select></label>
        <label>Sort <select class="field" name="sort"><option value="">Newest</option>${opt('sort', 'risk', 'Highest risk')}</select></label><button class="btn main sm">Search</button></form>
        <p class="count">${r.total} accounts</p>` +
        table(['Name', 'Type', 'Email', 'Verified', 'Status', 'Risk', 'Alerts', 'Reports', 'Registered from', 'Joined', ''], r.results.map(u => html`<tr>
          <td>${u.name || raw('<span class="muted">Project unavailable</span>')}${u.is_sample ? raw(' <span class="badge s-draft">Sample</span>') : ''}</td><td>${u.role}</td><td>${u.email || ''}</td>
          <td>${[u.emailVerified && 'Email', u.phoneVerified && 'Phone'].filter(Boolean).join(', ') || 'No'}</td><td>${raw(statusBadge(u.status))}</td><td>${raw(riskBadge(u.risk_score))}</td>
          <td>${u.open_alerts || ''}</td><td>${u.open_reports || ''}</td><td><code>${u.registration_ip || ''}</code></td><td>${date(u.created_at)}</td>
          <td><button type="button" class="btn line sm" data-acct="${u.id}">Open</button></td></tr>`)) +
        pager(r.total, r.page, r.pageSize, 'accounts', q);
      $('#uf').addEventListener('submit', e => { e.preventDefault(); const n = new URLSearchParams(); for (const [k, v] of new FormData(e.target)) if (v) n.set(k, v); go('accounts', n); });
      wire(openAccount);
    },

    async fraud(q) {
      const status = q.get('status') || 'open';
      const [alerts, shared] = await Promise.all([api.get(`/api/admin/fraud/alerts?status=${status}`), api.get('/api/admin/fraud/shared-ips?days=30')]);
      main.innerHTML = h2('Fraud monitoring') + html`<p class="muted">Risk scores and alerts are signals for a person to review. A VPN, a proxy or a shared address is not proof of fraud on its own: families, offices and mobile networks share addresses, and many people use VPNs for privacy. Nothing here acts automatically.</p>
        <form class="filters-row" id="ipf"><label>Look up an IP address <input class="field" name="ip" placeholder="203.0.113.7"></label><button class="btn main sm">Look up</button></form><div id="ip-out"></div>
        <h3>Alerts</h3><div class="seg" role="group" aria-label="Status">${[['open', 'Open'], ['acknowledged', 'Acknowledged'], ['resolved', 'Resolved'], ['dismissed', 'Dismissed'], ['all', 'All']].map(([v, l]) => raw(html`<a class="${v === status ? 'on' : ''}" href="#fraud?status=${v}">${l}</a>`))}</div>` +
        table(['Raised', 'Account', 'Type', 'Severity', 'Risk', 'Status', 'Signals', ''], alerts.results.map(x => html`<tr><td>${dateTime(x.created_at)}</td><td>${x.name} <small class="muted">${x.role}</small></td><td>${x.kind.replaceAll('_', ' ')}</td>
          <td>${raw(sevBadge(x.severity))}</td><td>${x.risk_score}</td><td>${x.status}${x.account_status !== 'active' ? ` (account ${x.account_status})` : ''}</td><td class="small">${(x.details.fired || []).join(', ')}</td>
          <td class="ractions"><button type="button" class="btn line sm" data-acct="${x.account_id}">Investigate</button>
          ${['open', 'acknowledged'].includes(x.status) ? raw(html`${x.status === 'open' ? raw(html`<button type="button" class="btn line sm" data-alert="${x.id}:acknowledged">Acknowledge</button>`) : ''}<button type="button" class="btn line sm" data-alert="${x.id}:resolved">Resolve</button><button type="button" class="btn line sm" data-alert="${x.id}:dismissed">Dismiss</button>`) : ''}</td></tr>`)) +
        html`<h3>Addresses used by several accounts (30 days)</h3>` +
        table(['IP', 'Accounts', 'Flags', 'Approx. location', 'Last seen', ''], shared.results.map(x => html`<tr><td><code>${x.ip}</code></td><td>${x.accounts}</td><td>${ipFlags(x)}</td><td>${place(x)}</td><td>${dateTime(x.last_seen)}</td><td><button type="button" class="btn line sm" data-ip="${x.ip}">Accounts</button></td></tr>`));
      const lookup = async ip => {
        const r = await api.get(`/api/admin/fraud/ip/${encodeURIComponent(ip)}`);
        const i = r.intel;
        $('#ip-out').innerHTML = html`<div class="card"><h4><code>${r.ip}</code></h4><p>${i ? raw(html`${ipFlags(i) || 'No VPN, proxy, Tor or hosting flags'} · ${place(i) || 'location unknown'} · source: ${i.provider}`) : 'No IP intelligence available (private address, or IPINTEL_DRIVER is none).'}</p>
          ${raw(table(['Account', 'Type', ''], r.accounts.map(a => html`<tr><td>${a.name}</td><td>${a.role || ''}</td><td><button type="button" class="btn line sm" data-acct="${a.id}">Open</button></td></tr>`)))}</div>`;
        wire(openAccount, $('#ip-out'));
      };
      CJB.onSubmit($('#ipf'), f => lookup(f.elements.ip.value.trim()));
      wire({
        ...openAccount,
        '[data-ip]': b => act(b, () => lookup(b.dataset.ip)),
        '[data-alert]': b => {
          const [id, s] = b.dataset.alert.split(':');
          reasonDlg({ acknowledged: 'Acknowledge alert', resolved: 'Resolve alert', dismissed: 'Dismiss alert' }[s], 'Note (optional)', async note => { await api.post(`/api/admin/fraud/alerts/${id}`, { status: s, note: note || undefined }); route(); }, false);
        },
      });
    },

    async jobs(q) {
      const status = q.get('status') || 'pending_approval';
      const { results } = await api.get(`/api/admin/jobs?status=${status}`);
      main.innerHTML = h2('Job moderation') + html`<div class="seg" role="group" aria-label="Status">${[['pending_approval', 'Waiting'], ['published', 'Published'], ['rejected', 'Rejected'], ['all', 'All']].map(([v, l]) => raw(html`<a class="${v === status ? 'on' : ''}" href="#jobs?status=${v}">${l}</a>`))}</div>` +
        (results.length ? html`<div class="cards-list">${results.map(j => raw(html`<article class="item"><div class="rhead"><h3>${j.title}</h3>${raw(badge(j.status))}</div>
          <p class="meta">${j.employer_name} · ${j.employer_email} · created ${date(j.created_at)}${j.open_reports ? ` · ${j.open_reports} open report(s)` : ''}</p>
          <details><summary>Description</summary><p class="pre">${j.description}</p></details>${j.moderation_note ? raw(html`<p class="note">Note: ${j.moderation_note}</p>`) : ''}
          <div class="ractions">${j.status === 'pending_approval' ? raw(html`<button type="button" class="btn main sm" data-mod="${j.id}:approve">Approve</button><button type="button" class="btn line sm" data-mod="${j.id}:reject">Reject</button>`) : ''}
          ${j.status === 'published' ? raw(html`<a class="btn line sm" href="${site(`/job.html?id=${j.id}`)}" target="_blank" rel="noopener">View</a><button type="button" class="btn line sm" data-mod="${j.id}:unpublish">Take down</button>`) : ''}
          ${can('users.manage') ? raw(html`<button type="button" class="btn line sm" data-acct="${j.employer_id}">Employer account</button>`) : ''}</div></article>`))}</div>` : empty('No jobs here.'));
      wire({
        ...openAccount,
        '[data-mod]': b => {
          const [id, action] = b.dataset.mod.split(':');
          if (action === 'approve') return act(b, async () => { await api.post(`/api/admin/jobs/${id}/moderate`, { action }); toast('Job approved and published.'); route(); });
          reasonDlg(action === 'reject' ? 'Reject this job' : 'Take this job down', 'Note for the employer (they will see it)', async note => { await api.post(`/api/admin/jobs/${id}/moderate`, { action, note }); toast('Done. The employer has been told.'); route(); });
        },
      });
    },

    async webjobs(q) {
      const d = await api.get('/api/admin/web-jobs');
      const used = d.usage.bySource.jooble || 0;
      const when = t => (t ? dateTime(t) : 'Not yet');
      const areaRow = a => html`<tr><td><code>${a.zip}</code></td><td>${a.label || ''}</td><td>${when(a.lastSearchedAt)}</td><td>${a.found ?? ''}</td><td>${a.liveListings}</td>
        <td>${a.error ? raw(html`<span class="badge s-rejected" title="${a.error}">${a.error.slice(0, 40)}</span>`) : a.lastSearchedAt ? raw(badge('accepted', 'OK')) : ''}</td>
        <td class="ractions"><button type="button" class="btn line sm" data-run="${a.zip}">Search now</button><a class="btn line sm" href="#webjobs?zip=${a.zip}">Listings</a></td></tr>`;
      main.innerHTML = h2('Web job search') + html`<p class="muted">Dishwashing jobs from other job sites (${d.sources.map(x => x.name).join(', ') || 'no source switched on'}), shown on the public Dishwasher jobs page and in dishwasher accounts. People apply on the original ad. ${d.schedule}</p>
        ${d.configured ? '' : raw(html`<p class="note">No job-search API key is set on the server (JOOBLE_API_KEY), so nothing can be searched.</p>`)}
        <div class="stats">${[['Live listings', d.totals.live], ['Areas with listings', d.totals.areas], ['Hidden by admins', d.totals.hidden],
          [`Jooble searches today (UTC), of ${d.usage.joobleBudget}`, used]].map(([l, n]) => raw(html`<div class="stat"><b>${n}</b><span>${l}</span></div>`))}</div>
        <form class="card form-card" id="wf" novalidate><h3>Automatic search</h3>
          <label class="check"><input type="checkbox" name="enabled" ${d.settings.enabled ? raw('checked') : ''}> Search these areas automatically every day</label>
          <div class="fieldwrap"><label class="lab" for="w-zips">Areas (5-digit ZIP codes; each one covers about 50 miles around it)</label>
          <textarea class="field" id="w-zips" name="zips" rows="4">${d.settings.zips.join(' ')}</textarea>
          <p class="hint">${d.settings.zips.length} areas. Each area uses one Jooble search a day; the free key allows 100 a day and the site stops at ${d.usage.joobleBudget}, keeping room for visitors searching new areas.</p></div>
          <div class="ractions"><button class="btn main">Save</button><button type="button" class="btn line" id="w-run">Search all areas now</button><button type="button" class="btn line" id="w-force">Search all again, even if searched today</button></div>
          <div id="w-result" aria-live="polite"></div></form>
        <h3>Automatic areas</h3>` +
        table(['ZIP', 'Area', 'Last searched', 'Found then', 'Live now', 'Status', ''], d.areas.map(areaRow)) +
        (d.visitors.length ? html`<h3>Also searched because visitors looked there</h3>` + table(['ZIP', 'Area', 'Last searched', 'Found then', 'Live now', 'Status', ''], d.visitors.map(areaRow)) : '') +
        html`<h3 id="wl">Listings${q.get('zip') ? ` near ${q.get('zip')}` : ''}</h3>
        <form class="filters-row" id="wlf"><label>ZIP <input class="field" name="zip" value="${q.get('zip') || ''}" maxlength="5" inputmode="numeric"></label>
        <label>Title or company <input class="field" name="q" value="${q.get('q') || ''}"></label>
        <label class="check"><input type="checkbox" name="hidden" value="1" ${q.get('hidden') ? raw('checked') : ''}> Include hidden and expired</label><button class="btn main sm">Show</button></form><div id="wlist"><p class="loading">Loading...</p></div>`;

      const zipsOf = f => f.elements.zips.value.split(/[^0-9]+/).filter(Boolean);
      CJB.onSubmit($('#wf'), async f => {
        await api.put('/api/admin/web-jobs/settings', { enabled: f.elements.enabled.checked, zips: zipsOf(f) });
        toast('Automatic search saved.'); route();
      });
      const run = (btn, body) => act(btn, async () => {
        const box = $('#w-result');
        box.innerHTML = '<p class="loading">Searching... this can take up to a minute.</p>';
        const r = await api.post('/api/admin/web-jobs/run', body);
        const why = { time: 'Stopped after about 40 seconds; run it again for the rest.', budget: "Stopped: today's Jooble searches are used up. The rest run tomorrow." }[r.stopped] || '';
        box.innerHTML = html`<p class="note">Searched ${r.searched} of ${r.areas} areas, ${r.found} listings found or refreshed${r.errors ? `, ${r.errors} errors` : ''}. Areas searched within the last day were skipped${body.force ? ' (not this time: forced)' : ''}. ${r.left ? `${r.left} areas not reached. ` : ''}${why}</p>`;
        toast('Search finished.');
        setTimeout(route, 2500);
      });
      $('#w-run').addEventListener('click', e => run(e.currentTarget, {}));
      $('#w-force').addEventListener('click', e => { if (confirm('Search every area again now? Each area uses one of today\'s Jooble searches.')) run(e.currentTarget, { force: true }); });
      wire({ '[data-run]': b => run(b, { zips: [b.dataset.run], force: true }) });
      $('#wlf').addEventListener('submit', e => { e.preventDefault(); const n = new URLSearchParams(); for (const [k, v] of new FormData(e.target)) if (v) n.set(k, v); go('webjobs', n); });

      const lp = new URLSearchParams(); for (const k of ['zip', 'q', 'hidden']) if (q.get(k)) lp.set(k, q.get(k));
      const { results } = await api.get(`/api/admin/web-jobs/listings?${lp}`);
      $('#wlist').innerHTML = table(['Title', 'Company', 'Place', 'Source', 'First seen', 'Status', ''], results.map(x => html`<tr>
        <td><a href="${x.url}" target="_blank" rel="noopener nofollow">${x.title}</a></td><td>${x.company || ''}</td><td>${[x.city, x.state].filter(Boolean).join(', ')} ${x.zip || ''}</td><td>${x.source}</td><td>${date(x.first_seen_at)}</td>
        <td>${x.hidden ? raw(badge('rejected', 'Hidden')) : new Date(x.expires_at) < new Date() ? raw(badge('draft', 'Expired')) : raw(badge('accepted', 'Shown'))}</td>
        <td>${x.hidden ? raw(html`<button type="button" class="btn line sm" data-unhide="${x.id}">Show again</button>`) : raw(html`<button type="button" class="btn line sm" data-hide="${x.id}">Hide</button>`)}</td></tr>`));
      wire({
        '[data-hide]': b => reasonDlg('Hide this listing', 'Why? (kept in the audit log)', async reason => { await api.post(`/api/admin/web-jobs/listings/${b.dataset.hide}/hide`, { hidden: true, reason }); toast('Listing hidden.'); route(); }),
        '[data-unhide]': b => act(b, async () => { await api.post(`/api/admin/web-jobs/listings/${b.dataset.unhide}/hide`, { hidden: false }); toast('Listing shown again.'); route(); }),
      }, $('#wlist'));
      if (q.get('zip') || q.get('q')) $('#wl').scrollIntoView();
    },

    async reports(q) {
      const status = q.get('status') || 'open';
      const { results } = await api.get(`/api/admin/reports?status=${status}`);
      main.innerHTML = h2('Reports') + html`<div class="seg" role="group" aria-label="Status">${[['open', 'Open'], ['reviewing', 'Reviewing'], ['resolved', 'Resolved'], ['dismissed', 'Dismissed'], ['all', 'All']].map(([v, l]) => raw(html`<a class="${v === status ? 'on' : ''}" href="#reports?status=${v}">${l}</a>`))}</div>` +
        (results.length ? html`<div class="cards-list">${results.map(r => raw(html`<article class="item"><div class="rhead"><h3>${r.reason.replace('_', ' ')}: ${r.target_type}</h3>${raw(badge(r.status === 'open' ? 'submitted' : r.status === 'reviewing' ? 'under_review' : r.status === 'resolved' ? 'accepted' : 'withdrawn', r.status))}</div>
          <p class="meta">Reported: ${r.reported_name || 'unknown'}${r.reported_role ? ` (${r.reported_role}, ${r.reported_status}, risk ${r.reported_risk})` : ''} · by ${r.reporter_name} (${r.reporter_role || ''}) · ${dateTime(r.created_at)}</p>
          ${r.details ? raw(html`<blockquote>${r.details}</blockquote>`) : ''}${r.message ? raw(html`<p><b>Reported message:</b></p><blockquote>${r.message}</blockquote>`) : ''}
          ${r.target_type === 'job' ? raw(html`<p><a href="${site(`/job.html?id=${r.target_id}`)}" target="_blank" rel="noopener">Open the job</a></p>`) : ''}${r.resolution_note ? raw(html`<p class="note">Resolution: ${r.resolution_note}</p>`) : ''}
          <div class="ractions">${r.reported_account_id && can('users.manage') ? raw(html`<button type="button" class="btn line sm" data-acct="${r.reported_account_id}">Open account</button>`) : ''}
          ${['open', 'reviewing'].includes(r.status) ? raw(html`${r.status === 'open' ? raw(html`<button type="button" class="btn line sm" data-rep="${r.id}:reviewing">Mark reviewing</button>`) : ''}<button type="button" class="btn main sm" data-rep="${r.id}:resolved">Resolve</button><button type="button" class="btn line sm" data-rep="${r.id}:dismissed">Dismiss</button>`) : ''}</div></article>`))}</div>` : empty('No reports here.'));
      wire({
        ...openAccount,
        '[data-rep]': b => {
          const [id, s] = b.dataset.rep.split(':');
          if (s === 'reviewing') return act(b, async () => { await api.post(`/api/admin/reports/${id}`, { status: s }); route(); });
          reasonDlg(s === 'resolved' ? 'Resolve report' : 'Dismiss report', 'What was done (optional)', async note => { await api.post(`/api/admin/reports/${id}`, { status: s, resolutionNote: note || undefined }); route(); }, false);
        },
      });
    },

    async verifications() {
      const { results } = await api.get('/api/admin/employer-verifications');
      main.innerHTML = h2('Employer verification') + (results.length ? html`<div class="cards-list">${results.map(e => raw(html`<article class="item"><div class="rhead"><h3>${e.org_name || name(e)}</h3><span class="muted">${e.org_type}</span></div>
        <p class="meta">${e.email}${e.website ? raw(html` · <a href="${e.website}" target="_blank" rel="noopener nofollow">${e.website}</a>`) : ''} · submitted ${date(e.updated_at)}</p>
        <ul class="docs">${e.documents.map(d => raw(html`<li><a href="/api/admin/files/${d.id}" target="_blank" rel="noopener">${d.name}</a> <small>${date(d.createdAt)}</small></li>`))}</ul>
        <div class="ractions"><button type="button" class="btn main sm" data-ver="${e.id}:verified">Verify</button><button type="button" class="btn line sm" data-ver="${e.id}:rejected">Reject</button></div></article>`))}</div>` : empty('No employers are waiting for verification.'));
      wire({
        '[data-ver]': b => {
          const [id, status] = b.dataset.ver.split(':');
          reasonDlg(status === 'verified' ? 'Verify this employer' : 'Reject verification', 'Note for the employer (optional)', async note => { await api.post(`/api/admin/employers/${id}/verification`, { status, note: note || undefined }); toast('Saved. The employer has been told.'); route(); }, false);
        },
      });
    },

    async audit(q) {
      const p = new URLSearchParams({ pageSize: 100 }); if (q.get('action')) p.set('action', q.get('action')); if (q.get('actorType')) p.set('actorType', q.get('actorType'));
      const { results } = await api.get(`/api/admin/audit-logs?${p}`);
      main.innerHTML = h2('Audit log') + html`<form class="filters-row" id="af"><label>Action starts with <input class="field" name="action" value="${q.get('action') || ''}" placeholder="e.g. admin."></label>
        <label>Actor <select class="field" name="actorType"><option value="">Anyone</option>${['admin', 'caregiver', 'employer', 'system'].map(v => raw(html`<option ${q.get('actorType') === v ? raw('selected') : ''}>${v}</option>`))}</select></label><button class="btn main sm">Filter</button></form>` +
        table(['When', 'Actor', 'Action', 'Target', 'IP', 'Details'], results.map(a => html`<tr><td>${dateTime(a.created_at)}</td><td>${a.actor}</td><td><code>${a.action}</code></td><td>${a.target_type ? `${a.target_type} ${a.target_id || ''}` : ''}</td><td>${a.ip || ''}</td><td class="small">${json(a.meta)}</td></tr>`));
      $('#af').addEventListener('submit', e => { e.preventDefault(); const n = new URLSearchParams(); for (const [k, v] of new FormData(e.target)) if (v) n.set(k, v.trim()); go('audit', n); });
    },

    // ---------------- Super Admin ----------------
    async admins() {
      const { results, availablePermissions: perms } = await api.get('/api/admin/admins');
      main.innerHTML = h2('Administrators', '<button type="button" class="btn main sm" id="new-admin">Add administrator</button>') +
        table(['Name', 'Email', 'Role', 'Permissions', 'Two-step', 'Last sign-in', 'Status', ''], results.map(a => html`<tr><td>${name(a)}</td><td>${a.email}</td><td>${a.role === 'super_admin' ? 'Super Admin' : 'Admin'}</td>
          <td>${a.role === 'super_admin' ? 'All' : a.permissions.join(', ') || 'None'}</td><td>${a.mfa_enabled_at ? 'Set up' : 'Not yet'}</td><td>${a.last_login_at ? dateTime(a.last_login_at) : 'Never'}</td><td>${a.status}</td>
          <td class="ractions">${a.id === admin.id ? raw('<span class="muted">You</span>') : raw(html`${a.role === 'admin' ? raw(html`<button type="button" class="btn line sm" data-perm="${a.id}" data-has="${a.permissions.join(',')}">Permissions</button>`) : ''}
            <button type="button" class="btn line sm" data-astatus="${a.id}:${a.status === 'active' ? 'suspended' : 'active'}">${a.status === 'active' ? 'Suspend' : 'Reactivate'}</button>
            <button type="button" class="btn line sm" data-mfa="${a.id}">Reset two-step</button>`)}</td></tr>`));
      const permChecks = has => perms.map(p => html`<label class="check"><input type="checkbox" name="perm" value="${p}" ${has.includes(p) ? raw('checked') : ''}> ${p}</label>`).join('');
      $('#new-admin').addEventListener('click', () => openDlg(html`<form novalidate><h2>Add administrator</h2><p class="sub">There is no public admin sign-up. They will set up two-step verification the first time they sign in, from an approved network.</p>
        <div class="grid2"><div class="fieldwrap"><label class="lab" for="n-first">First name</label><input class="field" id="n-first" name="firstName"></div><div class="fieldwrap"><label class="lab" for="n-last">Last name</label><input class="field" id="n-last" name="lastName"></div></div>
        <div class="fieldwrap"><label class="lab" for="n-email">Email</label><input class="field" id="n-email" name="email" type="email"></div>
        <div class="fieldwrap"><label class="lab" for="n-pw">Temporary password</label><input class="field" id="n-pw" name="password" type="password" autocomplete="new-password"><p class="hint">At least 10 characters with letters and a number. Share it securely.</p></div>
        <div class="fieldwrap"><label class="lab" for="n-role">Role</label><select class="field" id="n-role" name="role"><option value="admin">Admin</option><option value="super_admin">Super Admin</option></select></div>
        <fieldset class="group" data-field="permissions"><legend>Permissions (Admins only)</legend>${raw(permChecks([]))}</fieldset>
        <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Create</button></div></form>`,
        async f => { await api.post('/api/admin/admins', { firstName: f.elements.firstName.value.trim(), lastName: f.elements.lastName.value.trim(), email: f.elements.email.value.trim(), password: f.elements.password.value, role: f.elements.role.value, permissions: $$('input[name=perm]:checked', f).map(i => i.value) }); toast('Administrator added.'); route(); }));
      wire({
        '[data-perm]': b => openDlg(html`<form novalidate><h2>Permissions</h2>${raw(permChecks(b.dataset.has.split(',')))}<div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Save</button></div></form>`,
          async f => { await api.put(`/api/admin/admins/${b.dataset.perm}/permissions`, { permissions: $$('input[name=perm]:checked', f).map(i => i.value) }); toast('Permissions saved.'); route(); }),
        '[data-astatus]': b => { const [id, status] = b.dataset.astatus.split(':'); reasonDlg(status === 'suspended' ? 'Suspend administrator' : 'Reactivate administrator', 'Reason', async reason => { await api.post(`/api/admin/admins/${id}/status`, { status, reason }); route(); }); },
        '[data-mfa]': b => { if (confirm('Reset two-step verification? They will be signed out and must set it up again.')) act(b, async () => { await api.post(`/api/admin/admins/${b.dataset.mfa}/reset-mfa`); toast('Two-step verification reset.'); route(); }); },
      });
    },

    async settings() {
      const { results } = await api.get('/api/admin/settings');
      const LABELS = {
        match_weights_jobs: ['Ranking weights: jobs shown to caregivers', 'How much each factor counts in a job\'s match score (0-100). Weights are relative; they don\'t need to add up to 100.'],
        match_weights_caregivers: ['Ranking weights: caregivers shown to employers', 'Scores only help people decide. They never reject anyone automatically.'],
        map: ['Map and search distance', 'Radius options are in miles, separated by commas.'],
        invitation_limits: ['Invitation limits', 'How many invitations an employer can send in each rolling window, by plan.'],
        jobs: ['Job posting', 'Turn on approval to review every new job before it goes live.'],
        pricing: ['Pricing', 'Leave the monthly price empty if paid plans are not on sale yet.'],
      };
      main.innerHTML = h2('Platform settings') + html`<p class="muted">Stored in the Website project.</p>` + results.filter(s => LABELS[s.key]).map(s => html`<form class="card form-card" data-key="${s.key}" novalidate><h3>${LABELS[s.key][0]}</h3><p class="hint">${LABELS[s.key][1]}</p>
        <div class="grid3">${raw(Object.entries(s.value).map(([k, v]) => input(s.key, k, v)).join(''))}</div><p class="hint">Last changed ${dateTime(s.updated_at)}</p><button class="btn main">Save</button></form>`).join('');
      $$('form[data-key]', main).forEach(f => CJB.onSubmit(f, async () => {
        await api.put(`/api/admin/settings/${f.dataset.key}`, readForm(f));
        toast('Setting saved. It applies within a few seconds.');
      }));
    },

    async rules() {
      const { value } = await api.get('/api/admin/fraud-rules');
      const LABEL = {
        vpn: 'VPN address', proxy: 'Proxy address', tor: 'Tor exit node', datacenter: 'Hosting / datacenter address', shared_ip: 'Address shared by many accounts',
        failed_logins: 'Many failed sign-ins (24 h)', reports: 'Several open reports', message_burst: 'Message burst (24 h)', invitation_burst: 'Invitation burst (24 h)', unverified_old: 'Unverified after 7 days',
      };
      main.innerHTML = h2('Fraud rules') + html`<p class="muted">How the risk score (0-100) is built. Each signal adds its weight when it fires; the total is capped at 100. Alerts are opened for a person to review; accounts are never blocked automatically.</p>
        <form class="card form-card" id="rf" novalidate><h3>Signal weights</h3><div class="grid3">${raw(Object.entries(value.weights).map(([k, v]) => html`<div class="fieldwrap"><label class="lab" for="w-${k}">${LABEL[k] || k}</label><input class="field" id="w-${k}" name="w.${k}" type="number" min="0" max="100" value="${v}"></div>`).join(''))}</div>
        <h3>Thresholds</h3><div class="grid3">
          <div class="fieldwrap"><label class="lab" for="t-alert">Open an alert at</label><input class="field" id="t-alert" name="t.alert" type="number" min="1" max="100" value="${value.thresholds.alert}"></div>
          <div class="fieldwrap"><label class="lab" for="t-high">High severity at</label><input class="field" id="t-high" name="t.high" type="number" min="1" max="100" value="${value.thresholds.high}"></div></div>
        <h3>When signals fire</h3><div class="grid3">${raw(['shared_ip_min_accounts', 'failed_logins_min', 'reports_min', 'message_burst_min', 'invitation_burst_min'].map(k => html`<div class="fieldwrap"><label class="lab" for="m-${k}">${k.replaceAll('_', ' ')}</label><input class="field" id="m-${k}" name="${k}" type="number" min="1" value="${value[k]}"></div>`).join(''))}</div>
        <button class="btn main">Save rules</button></form>`;
      CJB.onSubmit($('#rf'), async f => {
        const body = { weights: {}, thresholds: {} };
        $$('input', f).forEach(i => {
          const n = Number(i.value);
          if (i.name.startsWith('w.')) body.weights[i.name.slice(2)] = n;
          else if (i.name.startsWith('t.')) body.thresholds[i.name.slice(2)] = n;
          else body[i.name] = n;
        });
        await api.put('/api/admin/fraud-rules', body);
        toast('Rules saved. New scores use them from now on.');
      });
    },

    async announcements() {
      const { results } = await api.get('/api/admin/announcements');
      const form = (a = {}) => html`<form novalidate><h2>${a.id ? 'Edit announcement' : 'New announcement'}</h2>
        <div class="fieldwrap"><label class="lab" for="an-title">Title</label><input class="field" id="an-title" name="title" maxlength="150" value="${a.title || ''}"></div>
        <div class="fieldwrap"><label class="lab" for="an-body">Text</label><textarea class="field" id="an-body" name="body" rows="3" maxlength="2000">${a.body || ''}</textarea></div>
        <div class="grid2"><div class="fieldwrap"><label class="lab" for="an-link">Link (optional)</label><input class="field" id="an-link" name="link" value="${a.link || ''}"></div>
        <div class="fieldwrap"><label class="lab" for="an-aud">Shown to</label><select class="field" id="an-aud" name="audience">${[['all', 'Everyone'], ['caregiver', 'Caregivers'], ['employer', 'Employers']].map(([v, l]) => raw(html`<option value="${v}" ${a.audience === v ? raw('selected') : ''}>${l}</option>`))}</select></div></div>
        <div class="grid2"><div class="fieldwrap"><label class="lab" for="an-end">Ends (optional)</label><input class="field" id="an-end" name="endsAt" type="date" value="${a.ends_at ? a.ends_at.slice(0, 10) : ''}"></div>
        <label class="check"><input type="checkbox" name="published" ${a.published ? raw('checked') : ''}> Published</label></div>
        <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Save</button></div></form>`;
      const save = id => async f => {
        const body = { title: f.elements.title.value.trim(), body: f.elements.body.value.trim() || null, link: f.elements.link.value.trim() || null, audience: f.elements.audience.value,
          endsAt: f.elements.endsAt.value ? new Date(f.elements.endsAt.value + 'T23:59:59').toISOString() : null, published: f.elements.published.checked };
        if (id) await api.put(`/api/admin/announcements/${id}`, body); else await api.post('/api/admin/announcements', body);
        toast('Announcement saved.'); route();
      };
      main.innerHTML = h2('Announcements', '<button type="button" class="btn main sm" id="new-ann">New announcement</button>') + html`<p class="muted">Public notices shown on the site (Website project).</p>` +
        table(['Title', 'Shown to', 'Published', 'Ends', ''], results.map(a => html`<tr><td>${a.title}</td><td>${a.audience}</td><td>${a.published ? 'Yes' : 'No'}</td><td>${a.ends_at ? date(a.ends_at) : ''}</td>
          <td class="ractions"><button type="button" class="btn line sm" data-edit="${a.id}">Edit</button><button type="button" class="btn line sm" data-delann="${a.id}">Delete</button></td></tr>`));
      $('#new-ann').addEventListener('click', () => openDlg(form(), save()));
      wire({
        '[data-edit]': b => { const a = results.find(x => String(x.id) === b.dataset.edit); openDlg(form(a), save(a.id)); },
        '[data-delann]': b => { if (confirm('Delete this announcement?')) act(b, async () => { await api.del(`/api/admin/announcements/${b.dataset.delann}`); route(); }); },
      });
    },

    async vpn() {
      const { results, yourIp } = await api.get('/api/admin/vpn-networks');
      main.innerHTML = h2('Approved networks') + html`<p class="muted">The admin app and every admin request only work from these networks (your VPN's exit addresses). Caregivers and employers are not affected.${yourIp ? raw(html` Your current address: <code>${yourIp}</code>.`) : ''}</p>` +
        table(['Network', 'Label', 'Added', ''], results.map(n => html`<tr><td><code>${n.cidr}</code></td><td>${n.label}</td><td>${date(n.created_at)}</td><td><button type="button" class="btn line sm" data-del="${n.id}">Remove</button></td></tr>`)) +
        html`<form class="card form-card" id="vf" novalidate><h3>Add a network</h3><div class="grid2"><div class="fieldwrap"><label class="lab" for="v-cidr">Network (CIDR)</label><input class="field" id="v-cidr" name="cidr" placeholder="203.0.113.0/24"></div>
        <div class="fieldwrap"><label class="lab" for="v-label">Label</label><input class="field" id="v-label" name="label" placeholder="Office VPN"></div></div><button class="btn main">Add network</button></form>`;
      CJB.onSubmit($('#vf'), async f => { await api.post('/api/admin/vpn-networks', { cidr: f.elements.cidr.value.trim(), label: f.elements.label.value.trim() }); toast('Network added.'); route(); });
      wire({ '[data-del]': b => { if (confirm('Remove this network? Admins on it will lose access right away.')) act(b, async () => { await api.del(`/api/admin/vpn-networks/${b.dataset.del}`); route(); }); } });
    },

    async subscriptions() {
      const { results } = await api.get('/api/admin/subscriptions');
      main.innerHTML = h2('Subscriptions', '<button type="button" class="btn main sm" id="new-sub">Set an employer\'s plan</button>') +
        html`<p class="muted">Online payments are not connected yet. Use this to activate or end paid plans by hand.</p>` +
        table(['Employer', 'Email', 'Plan', 'Starts', 'Ends', 'Note'], results.map(s => html`<tr><td>${s.employer_name}</td><td>${s.email}</td><td>${s.plan}</td><td>${date(s.starts_at)}</td><td>${s.ends_at ? date(s.ends_at) : 'No end date'}</td><td>${s.note || ''}</td></tr>`));
      $('#new-sub').addEventListener('click', () => openDlg(html`<form novalidate><h2>Set an employer's plan</h2>
        <div class="fieldwrap"><label class="lab" for="sb-q">Find the employer by email</label><input class="field" id="sb-q" name="q" type="email"></div>
        <div class="grid2"><div class="fieldwrap"><label class="lab" for="sb-plan">Plan</label><select class="field" id="sb-plan" name="plan"><option value="paid">Paid</option><option value="free">Free</option></select></div>
        <div class="fieldwrap"><label class="lab" for="sb-months">Months (empty = no end date)</label><input class="field" id="sb-months" name="months" type="number" min="1" max="36" value="1"></div></div>
        <div class="fieldwrap"><label class="lab" for="sb-note">Note</label><input class="field" id="sb-note" name="note" maxlength="300"></div>
        <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Save plan</button></div></form>`,
        async f => {
          const email = f.elements.q.value.trim();
          const found = (await api.get(`/api/admin/accounts?role=employer&q=${encodeURIComponent(email)}`)).results.find(u => (u.email || '').toLowerCase() === email.toLowerCase());
          if (!found) throw new ApiError(404, 'No employer has that email.', { q: 'No employer has that email.' });
          await api.post('/api/admin/subscriptions', { employerId: found.id, plan: f.elements.plan.value, months: f.elements.months.value ? Number(f.elements.months.value) : null, note: f.elements.note.value.trim() || undefined });
          toast('Plan saved. The employer has been told.'); route();
        }));
    },

    async security(q) {
      const kind = q.get('kind') || '';
      const { results } = await api.get(`/api/admin/security-events?pageSize=200${kind ? '&kind=' + encodeURIComponent(kind) : ''}`);
      const kinds = ['admin_ip_blocked', 'admin_login', 'admin_login_failed', 'admin_locked', 'admin_mfa_failed', 'admin_mfa_reset', 'admin_created', 'login_failed', 'account_locked', 'login_blocked_status',
        'password_reset', 'account_suspend', 'account_ban', 'account_restore', 'account_revoke_sessions', 'account_require_verification', 'fraud_rules_changed', 'vpn_network_added', 'vpn_network_removed'];
      main.innerHTML = h2('Security events') + html`<form class="filters-row" id="sf"><label>Type <select class="field" name="kind"><option value="">All</option>${kinds.map(k => raw(html`<option ${k === kind ? raw('selected') : ''}>${k}</option>`))}</select></label></form>` +
        table(['When', 'Type', 'Account / admin', 'IP', 'Details'], results.map(e => html`<tr><td>${dateTime(e.created_at)}</td><td><code>${e.kind}</code></td>
          <td>${e.admin_email || ''}${e.account_id ? raw(html`<button type="button" class="linkish" data-acct="${e.account_id}">member account</button>`) : ''}</td><td>${e.ip || ''}</td><td class="small">${json(e.meta)}</td></tr>`));
      $('#sf').addEventListener('change', e => go('security', new URLSearchParams(e.target.value ? { kind: e.target.value } : {})));
      wire(openAccount);
    },
  };

  function input(key, k, v) {
    const id = `s-${key}-${k}`;
    if (typeof v === 'boolean') return html`<label class="check"><input type="checkbox" id="${id}" name="${k}" ${v ? raw('checked') : ''}> ${k.replaceAll('_', ' ')}</label>`;
    if (Array.isArray(v)) return html`<div class="fieldwrap"><label class="lab" for="${id}">${k.replaceAll('_', ' ')}</label><input class="field" id="${id}" name="${k}" data-type="list" value="${v.join(', ')}"></div>`;
    if (typeof v === 'string') return html`<div class="fieldwrap"><label class="lab" for="${id}">${k.replaceAll('_', ' ')}</label><input class="field" id="${id}" name="${k}" data-type="text" value="${v}" readonly></div>`;
    return html`<div class="fieldwrap"><label class="lab" for="${id}">${k.replaceAll('_', ' ')}</label><input class="field" id="${id}" name="${k}" type="number" step="any" data-type="number" value="${v ?? ''}"></div>`;
  }
  function readForm(f) {
    const body = {};
    $$('input', f).forEach(i => {
      if (i.type === 'checkbox') body[i.name] = i.checked;
      else if (i.dataset.type === 'list') body[i.name] = i.value.split(',').map(x => Number(x.trim())).filter(x => x > 0);
      else if (i.dataset.type === 'text') body[i.name] = i.value;
      else body[i.name] = i.value === '' ? null : Number(i.value);
    });
    return body;
  }

  function pager(total, page, size, sec, q) {
    const pages = Math.ceil(total / size); if (pages <= 1) return '';
    const link = p => { const n = new URLSearchParams(q); n.set('page', p); return `#${sec}?${n}`; };
    return html`<nav class="pager" aria-label="Pages">${page > 1 ? raw(html`<a class="btn line sm" href="${link(page - 1)}">Previous</a>`) : ''}<span>Page ${page} of ${pages}</span>${page < pages ? raw(html`<a class="btn line sm" href="${link(page + 1)}">Next</a>`) : ''}</nav>`;
  }

  const ACTIONS = {
    suspend: ['Suspend', 'They are signed out and cannot sign in until restored. An employer\'s open jobs are paused.'],
    ban: ['Block', 'They are signed out and blocked. An employer\'s open jobs are paused.'],
    restore: ['Restore', 'The account becomes active again and its sign-in lock is cleared.'],
    revoke_sessions: ['Sign out everywhere', 'Ends every active session. They can sign in again.'],
    require_verification: ['Require re-verification', 'They must confirm their email and phone again before applying, inviting or messaging.'],
  };

  /** Investigate one member account: registry, member project, IP history, alerts, notes, actions. */
  async function accountDlg(id) {
    if (!can('users.manage')) { toast('You need the "users.manage" permission to open accounts.'); return; }
    let d;
    try { d = await api.get(`/api/admin/accounts/${id}`); } catch (err) { toast(err.message); return; }
    const a = d.account, m = d.member;
    const who = m ? `${m.first_name} ${m.last_name}` : 'Member details unavailable';
    const available = Object.keys(ACTIONS).filter(k => !(k === 'restore' && a.status === 'active') && !(k === 'suspend' && a.status === 'suspended') && !(k === 'ban' && a.status === 'banned'));
    dlg.innerHTML = html`<div class="dlg-wide"><h2>${who}</h2>
      <p class="sub">${a.role} · account <code>${a.id}</code>${m ? ` · ${m.email} · ${m.phone || 'no phone'}` : ''}${a.is_sample ? ' · sample data' : ''}</p>
      ${d.projectReachable ? '' : raw(html`<p class="note">The ${a.role === 'caregiver' ? 'Job Seeker' : 'Employer'} project could not be reached, so only registry data is shown.</p>`)}
      <dl class="facts-list"><div><dt>Status</dt><dd>${a.status}${a.status_reason ? ` (${a.status_reason})` : ''}${a.verification_required ? ' · re-verification required' : ''}</dd></div>
      <div><dt>Risk score</dt><dd>${raw(riskBadge(a.risk_score))} ${a.risk_updated_at ? raw(html`<small class="muted">updated ${dateTime(a.risk_updated_at)}</small>`) : ''}</dd></div>
      <div><dt>Registered</dt><dd>${dateTime(a.created_at)} from <code>${a.registration_ip || 'unknown'}</code></dd></div>
      <div><dt>Last sign-in</dt><dd>${a.last_login_at ? raw(html`${dateTime(a.last_login_at)} from <code>${a.last_login_ip || ''}</code>`) : 'Never'}</dd></div>
      ${m ? raw(html`<div><dt>Verified</dt><dd>Email: ${m.email_verified_at ? 'yes' : 'no'}, phone: ${m.phone_verified_at ? 'yes' : 'no'}</dd></div>
      <div><dt>Active sessions</dt><dd>${d.sessions.length}${m.locked_until && new Date(m.locked_until) > new Date() ? ' · sign-in locked' : ''}</dd></div>`) : ''}</dl>
      <p>${a.role === 'caregiver' ? raw(html`<a href="${site(`/caregiver.html?id=${a.id}`)}" target="_blank" rel="noopener">Open public profile</a>`) : ''}</p>
      <div class="ractions">${available.map(k => raw(html`<button type="button" class="btn ${k === 'restore' ? 'main' : 'line'} sm" data-action="${k}">${ACTIONS[k][0]}</button>`))}
        ${can('fraud.review') ? raw('<button type="button" class="btn line sm" id="a-analyze">Recompute risk</button>') : ''}</div>

      <h3>Fraud alerts</h3>${raw(table(['Raised', 'Type', 'Severity', 'Status', 'Signals'], d.alerts.map(x => html`<tr><td>${dateTime(x.created_at)}</td><td>${x.kind.replaceAll('_', ' ')}</td><td>${raw(sevBadge(x.severity))}</td><td>${x.status}</td><td class="small">${(x.details.fired || []).join(', ')}</td></tr>`)))}
      <h3>IP history</h3><p class="hint">Location is approximate. VPN and shared-address flags are signals to weigh, not proof.</p>
      ${raw(table(['When', 'Event', 'IP', 'Flags', 'Approx. location', 'Accounts on this IP'], d.ipHistory.map(x => html`<tr><td>${dateTime(x.created_at)}</td><td>${x.event}</td><td><code>${x.ip || ''}</code></td><td>${ipFlags(x)}</td><td>${place(x)}</td><td>${x.accounts_on_ip > 1 ? x.accounts_on_ip : ''}</td></tr>`)))}
      <h3>Risk score history</h3>${raw(table(['When', 'Score', 'Signals'], d.riskHistory.map(x => html`<tr><td>${dateTime(x.computed_at)}</td><td>${x.score}</td><td class="small">${(x.signals.fired || []).join(', ') || 'none'}</td></tr>`)))}
      <h3>Notes</h3>${raw(table(['When', 'By', 'Note'], d.notes.map(n => html`<tr><td>${dateTime(n.created_at)}</td><td>${n.by || ''}</td><td>${n.body}</td></tr>`)))}
      <form id="a-note" novalidate><label class="lab" for="a-note-body">Add a note (staff only)</label><textarea class="field" id="a-note-body" name="body" rows="2" maxlength="4000"></textarea><button class="btn line sm">Add note</button></form>
      <h3>Admin actions</h3>${raw(table(['When', 'Action', 'By', 'Reason', 'Result'], d.actions.map(x => html`<tr><td>${dateTime(x.created_at)}</td><td>${x.action.replaceAll('_', ' ')}</td><td>${x.by || ''}</td><td>${x.reason}</td><td>${x.result}${x.error ? ` (${x.error})` : ''}</td></tr>`)))}
      <h3>Reports against this account</h3>${raw(table(['When', 'Type', 'Reason', 'Status', 'Details'], d.reports.map(r => html`<tr><td>${date(r.created_at)}</td><td>${r.target_type}</td><td>${r.reason}</td><td>${r.status}</td><td>${r.details || r.message_excerpt || ''}</td></tr>`)))}
      ${d.jobs.length ? raw(html`<h3>Jobs</h3>${raw(table(['Title', 'Status', 'Created'], d.jobs.map(j => html`<tr><td>${j.title}</td><td>${STATUS[j.status]}</td><td>${date(j.created_at)}</td></tr>`)))}`) : ''}
      ${d.applications.length ? raw(html`<h3>Applications</h3>${raw(table(['Job', 'Status', 'Applied'], d.applications.map(x => html`<tr><td>${x.title}</td><td>${STATUS[x.status]}</td><td>${date(x.created_at)}</td></tr>`)))}`) : ''}
      <h3>Recent security events</h3>${raw(table(['When', 'Type', 'IP'], d.securityEvents.map(e => html`<tr><td>${dateTime(e.created_at)}</td><td>${e.kind}</td><td>${e.ip || ''}</td></tr>`)))}
      <div class="dlg-actions"><button type="button" class="btn line" data-close>Close</button></div></div>`;
    if (!dlg.open) dlg.showModal();
    $$('[data-close]', dlg).forEach(b => (b.onclick = () => dlg.close()));
    $('#a-analyze', dlg)?.addEventListener('click', e => act(e.currentTarget, async () => { const r = await api.post(`/api/admin/accounts/${a.id}/analyze`); toast(`Risk score: ${r.score}`); accountDlg(a.id); }));
    CJB.onSubmit($('#a-note', dlg), async f => { await api.post(`/api/admin/accounts/${a.id}/notes`, { body: f.elements.body.value.trim() }); accountDlg(a.id); });
    $$('[data-action]', dlg).forEach(b => (b.onclick = () => {
      const k = b.dataset.action;
      reasonDlg(`${ACTIONS[k][0]}: ${who}`, 'Reason (kept in the audit log)', async reason => {
        await api.post(`/api/admin/accounts/${a.id}/actions`, { action: k, reason });
        toast('Done. The change applies in the member\'s project right away.');
        if (location.hash.startsWith('#accounts') || location.hash.startsWith('#fraud')) route();
      }, true, ACTIONS[k][1]);
    }));
  }

  start();
})();
