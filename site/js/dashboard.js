// Dashboard for caregivers and employers. Sections are chosen with the URL hash (#profile, #jobs, ...).
(() => {
  const {
    $, $$, api, html, raw, esc, toast, busy, showErrors, clearErrors, tags, num, CATEGORY, EMPLOYMENT, STATUS,
    pay, rate, date, dateTime, ago, miles, statusBadge, scheduleText, weekGrid, weekView, availabilityEditor, availabilityText, matchPill, matchWhy,
    makeMap, deviceLocation, setMe, logout,
  } = CJB;
  const main = $('#dash-main'), nav = $('#dash-nav'), dlg = $('#dlg');
  // The menu row sticks just under the top bar on phones and tablets; the bar's height changes with the width.
  const topBar = document.querySelector('.top');
  if (topBar && 'ResizeObserver' in window) new ResizeObserver(() => document.documentElement.style.setProperty('--top-h', topBar.offsetHeight + 'px')).observe(topBar);
  // On phones the menu is one side-scrolling row: slide the chosen item to the middle so it and its neighbours show.
  function centerNav() {
    const curLink = nav.querySelector('a[aria-current="page"]');
    if (!curLink || nav.scrollWidth <= nav.clientWidth + 1) return;
    const left = curLink.getBoundingClientRect().left - nav.getBoundingClientRect().left + nav.scrollLeft - (nav.clientWidth - curLink.offsetWidth) / 2;
    nav.scrollTo({ left: Math.max(0, left), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  window.SJCenterNav = centerNav;
  let user, pollTimer;

  const ICON_PATHS = {
    home: '<path d="M12 21s7-6.4 7-11.5a7 7 0 1 0-14 0C5 14.6 12 21 12 21z"/><rect x="8.5" y="8" width="7" height="5" rx="1"/>',
    profile: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/>',
    dish: '<path d="M4 15h16"/><path d="M5 15a7 7 0 0 1 14 0"/><path d="M12 6v2"/><path d="M3 19h18"/>',
    recommended: '<path d="M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6-5.4-3-5.4 3 1.2-6-4.5-4.2 6.1-.7z"/>',
    map: '<path d="M9 4L3 6v14l6-2 6 2 6-2V4l-6 2z"/><path d="M9 4v14M15 6v14"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
    find: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
    saved: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>',
    applications: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6M9 12h6M9 16h4"/>',
    invitations: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>',
    messages: '<path d="M4 5h16v11H9l-5 4z"/>',
    interviews: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
    notifications: '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21h4"/>',
    alerts: '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21h4M18.5 3.5a7 7 0 0 1 2.5 4M5.5 3.5a7 7 0 0 0-2.5 4"/>',
    reminders: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M5 3 2 6M19 3l3 3"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>',
    post: '<path d="M12 5v14M5 12h14"/>',
    jobs: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/>',
    refer: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/><path d="M19 8v6M16 11h6"/>',
    overview: '<rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="5" rx="2"/><rect x="13" y="10" width="8" height="11" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/><path d="M7.5 14h2M11 14h2M14.5 14h2M7.5 17.5h2M11 17.5h2"/>',
    analytics: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    subscription: '<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18M7 15h4"/>',
  };
  const navIcon = k => `<svg class="ni" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[k] || ICON_PATHS.recommended}</svg>`;

  // The dashboard menu, in order. A third item starts a group: its heading is shown above it in the menu.
  const SECTIONS = {
    caregiver: [
      ['overview', 'Dashboard'],
      ['home', 'Special Jobs', 'Find work'], ['search', 'Search jobs'], ['saved', 'Saved jobs'], ['alerts', 'Job alerts'],
      ['profile', 'My profile', 'Your profile'],
      ['applications', 'My applications', 'Applications'], ['invitations', 'Invitations'], ['interviews', 'Interviews'], ['calendar', 'Calendar'],
      ['notifications', 'Notifications', 'Inbox'], ['reminders', 'Reminders'],
      ['refer', 'Invite friends', 'Account'], ['settings', 'Account settings'],
    ],
    employer: [
      ['overview', 'Dashboard'],
      ['post', 'Post a job', 'Hiring'], ['jobs', 'Manage jobs'], ['applications', 'Applications'], ['analytics', 'Hiring analytics'],
      ['find', 'Candidates', 'Candidates'], ['map', 'Candidates map'], ['recommended', 'Recommended candidates'], ['saved', 'Saved candidates'], ['alerts', 'Candidate alerts'],
      ['invitations', 'Invitations', 'Schedule'], ['interviews', 'Interviews'], ['calendar', 'Calendar'],
      ['notifications', 'Notifications', 'Inbox'], ['reminders', 'Reminders'],
      ['profile', 'Employer profile', 'Account'], ['subscription', 'Subscription'], ['settings', 'Account settings'],
    ],
  };

  // How often an alert is sent. Each message covers everything new since the last one.
  const FREQ = [['instant', 'As soon as found (every 5 minutes)'], ['hourly', 'At most once an hour'], ['daily', 'Once a day'], ['weekly', 'Once a week']];

  // ---------- small helpers ----------
  const h2 = (t, extra = '') => html`<div class="sec-head"><h2>${t}</h2>${raw(extra)}</div>`;
  const empty = (t, extra = '') => html`<div class="empty"><p>${t}</p>${raw(extra)}</div>`;
  const check = (name, value, label, on) => html`<label class="check"><input type="checkbox" name="${name}" value="${value}" ${on ? raw('checked') : ''}> ${label}</label>`;
  const field = (name, label, input, hint = '') => html`<div class="fieldwrap"><label class="lab" for="f-${name}">${label}</label>${raw(input)}${hint ? raw(html`<p class="hint">${hint}</p>`) : ''}</div>`;
  const input = (name, value = '', attrs = '') => html`<input class="field" id="f-${name}" name="${name}" value="${value ?? ''}" ${raw(attrs)}>`;
  const textarea = (name, value = '', rows = 4, max = 2000, placeholder = '') => html`<textarea class="field" id="f-${name}" name="${name}" rows="${rows}" maxlength="${max}"${placeholder ? raw(html` placeholder="${placeholder}"`) : ''}>${value ?? ''}</textarea>`;
  const select = (name, options, value) => html`<select class="field" id="f-${name}" name="${name}">${options.map(([v, l]) => raw(html`<option value="${v}" ${String(v) === String(value ?? '') ? raw('selected') : ''}>${l}</option>`))}</select>`;
  const checkedValues = (form, name) => $$(`input[name="${name}"]:checked`, form).map(i => i.value);
  const needVerified = () => user.verified ? '' : html`<p class="note">Verify your email first. <a href="/verify">Verify now</a></p>`;

  function openDlg(content, onSubmit) {
    dlg.innerHTML = content;
    dlg.showModal();
    $$('[data-close]', dlg).forEach(b => (b.onclick = () => dlg.close()));
    const form = $('form', dlg);
    if (form && onSubmit) form.addEventListener('submit', async e => {
      e.preventDefault();
      try { await busy($('.btn.main', form), () => onSubmit(form)); dlg.close(); } catch (err) { showErrors(form, err); }
    });
  }
  /** Run an action from a button, with a toast for errors. */
  const act = (btn, fn, label) => busy(btn, async () => { try { await fn(); } catch (err) { toast(err.message); } }, label);
  function wire(root, map) { for (const [sel, fn] of Object.entries(map)) $$(sel, root).forEach(el => el.addEventListener('click', e => fn(e.currentTarget, e))); }

  // ---------- Applications and Messages: one menu item, two tabs ----------
  /** The tab bar on top of Applications and Messages. unread: unread messages, shown on the Messages tab. */
  const inboxTabs = (cur, unread = 0) => html`<nav class="seg inbox-tabs" aria-label="Applications and messages">
    <a href="#applications" ${cur === 'applications' ? raw('aria-current="page"') : ''}>${user.role === 'caregiver' ? 'My applications' : 'Applications'}</a>
    <a href="#messages" ${cur === 'messages' ? raw('aria-current="page"') : ''}>Messages${unread ? raw(html` <span class="count">${unread}</span>`) : ''}</a></nav>`;
  /** Each application's chat button: "Open chat" with the unread count when a conversation with that person exists. */
  function markChats(convs) {
    for (const b of $$('[data-msg]', main)) {
      const c = convs.find(x => x.other?.id === b.dataset.msg && (!x.job || !b.dataset.job || x.job.id === b.dataset.job)) || convs.find(x => x.other?.id === b.dataset.msg);
      if (!c) continue;
      b.textContent = 'Open chat';
      if (c.unread) b.insertAdjacentHTML('beforeend', html` <span class="count">${c.unread}</span>`);
      if (c.lastMessage) b.title = `Last message: ${c.lastMessage.slice(0, 120)}`;
    }
  }
  const conversations = () => api.get('/api/conversations').then(r => r.results).catch(() => []);
  const unreadOf = convs => convs.reduce((n, c) => n + (c.unread || 0), 0);

  // ---------- Menu groups ----------
  // On computers each group (Hiring, Candidates, Schedule...) is a box whose heading opens and closes it. Closed groups are
  // remembered on this device; the group holding the open section always opens. Phones show the links in one row.
  const GRP_KEY = 'sj_nav_closed';
  const closedGroups = () => { try { return JSON.parse(localStorage.getItem(GRP_KEY) || '[]'); } catch { return []; } };
  const navLink = (k, l) => html`<a href="#${k}" data-s="${k}">${raw(navIcon(k))}<span class="nl">${l}</span><span class="count" data-count="${k}" hidden></span></a>`;
  function navGroups(list) {
    const closed = closedGroups();
    let out = '', i = 0;
    while (i < list.length) {
      const group = list[i][2];
      if (!group) { out += navLink(list[i][0], list[i][1]); i++; continue; }
      const items = [list[i++]];
      while (i < list.length && !list[i][2]) items.push(list[i++]);
      const id = 'g-' + group.toLowerCase().replace(/[^a-z]+/g, '-'), shut = closed.includes(group);
      out += html`<div class="dash-gbox${shut ? ' closed' : ''}" data-g="${group}"><button type="button" class="dash-grp" aria-expanded="${shut ? 'false' : 'true'}" aria-controls="${id}"><span>${group}</span><svg class="dash-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button><div class="dash-glinks" id="${id}">${raw(items.map(([k, l]) => navLink(k, l)).join(''))}</div></div>`;
    }
    return out;
  }
  function setGroup(box, open, save = true) {
    box.classList.toggle('closed', !open);
    $('.dash-grp', box).setAttribute('aria-expanded', String(open));
    if (!save) return;
    const g = box.dataset.g, closed = closedGroups().filter(x => x !== g);
    if (!open) closed.push(g);
    try { localStorage.setItem(GRP_KEY, JSON.stringify(closed)); } catch { /* not saved */ }
  }
  function wireNavGroups() {
    $$('.dash-gbox', nav).forEach(box => $('.dash-grp', box).addEventListener('click', () => setGroup(box, box.classList.contains('closed'))));
  }
  /** Open the group that holds a menu link (the open section, or an item the welcome guide points at). */
  window.SJOpenNavGroup = el => { const box = el?.closest?.('.dash-gbox.closed'); if (box) setGroup(box, true, false); };

  // ---------- Router ----------
  let shownSec = null;
  function route() {
    clearInterval(pollTimer);
    const [name, query] = location.hash.slice(1).split('?');
    const list = SECTIONS[user.role];
    const sec = name === 'messages' ? 'messages' : list.find(s => s[0] === name) ? name : list[0][0];
    const menuSec = sec === 'messages' ? 'applications' : sec;
    $$('a', nav).forEach(a => a.setAttribute('aria-current', a.dataset.s === menuSec ? 'page' : 'false'));
    window.SJOpenNavGroup(nav.querySelector('a[aria-current="page"]'));
    centerNav();
    const q =new URLSearchParams(query || '');
    // Moving within the same section (a calendar arrow, a filter, a saved change) redraws it in place: no
    // "Loading..." flash and the page stays where it was scrolled. Opening another section starts fresh.
    const same = sec === shownSec, y = scrollY;
    shownSec = sec;
    if (!same) { main.innerHTML = '<p class="loading">Loading...</p>'; ivCache = null; extCache = null; }
    const fn = (user.role === 'caregiver' ? CG : EMP)[sec] || COMMON[sec];
    document.body.classList.toggle('mapmode', MAP_SECTIONS.includes(sec));
    Promise.resolve(fn(q)).catch(err => { main.innerHTML = empty(err.message || 'Something went wrong.'); }).finally(() => { mapLayout(); if (same) scrollTo(0, y); });
  }
  const MAP_SECTIONS = ['home', 'dish', 'recommended', 'map'];
  let ivCache = null;   // interviews shown in the Calendar (see COMMON.calendar)
  let extCache = null;  // the member's own Google / Outlook calendar for the months shown (see extBox)
  let feedLink = null;
  /** Show a newly uploaded photo or logo in a .photo-row, in place of the old one or the "?" placeholder. */
  function setAvatar(row, url, alt) {
    const old = row?.querySelector('.avatar'); if (!old || !url) return;
    const img = Object.assign(document.createElement('img'), { className: 'avatar big', src: url + (url.includes('?') ? '&' : '?') + 't=' + Date.now(), alt });
    old.replaceWith(img);
  }  // the private calendar link just made (the server shows it only once)

  /** "Connect your calendar": one button per calendar. It makes the private link (an iCal feed of the member's
   *  interviews) when needed and opens that calendar's own "add calendar" page with it, so the calendar follows new
   *  and changed interviews by itself. No calendar password or account access is ever given to SkiledJob. */
  const CAL_TARGETS = {
    google: { label: 'Connect Google Calendar', url: f => 'https://calendar.google.com/calendar/r?cid=' + encodeURIComponent(f.webcal) },
    outlook: { label: 'Connect Outlook.com', url: f => 'https://outlook.live.com/calendar/0/addfromweb?' + new URLSearchParams({ url: f.url, name: 'SkiledJob interviews' }) },
    office: { label: 'Connect Outlook (work or school)', url: f => 'https://outlook.office.com/calendar/0/addfromweb?' + new URLSearchParams({ url: f.url, name: 'SkiledJob interviews' }) },
    apple: { label: 'Apple Calendar', url: f => f.webcal, same: true },
  };
  function calFeedBox(state) {
    const on = !!feedLink || !!state?.enabled;
    const buttons = html`<div class="feed-links">${raw(Object.entries(CAL_TARGETS).map(([k, t]) => html`<button type="button" class="btn ${k === 'google' ? 'main' : 'line'} sm" data-cal="${k}">${t.label}</button>`).join(''))}</div>`;
    const intro = html`<h4>Connect your calendar</h4><p class="hint">See your SkiledJob interviews in Google Calendar or Outlook. Press your calendar: it opens with SkiledJob ready to add, and new and changed interviews then appear there by themselves. SkiledJob never sees your calendar or its password.</p>`;
    if (feedLink) {
      return intro + buttons + html`<label class="lab" for="feed-url">Or copy your private link into any calendar app</label>
        <div class="feed-copy"><input class="field" id="feed-url" readonly value="${feedLink.url}"><button type="button" class="btn line sm" id="feed-copy">Copy</button></div>
        <p class="hint">Keep this link private: anyone who has it can see your interview times and job titles (never addresses or contact details). Calendar apps check it for changes every few hours; Google can take up to a day.</p>
        <p class="feed-acts"><button type="button" class="linkish" id="feed-new">Make a new link</button> · <button type="button" class="linkish" id="feed-off">Turn off</button></p>`;
    }
    if (on) {
      return intro + buttons + html`<p class="meta">Connected since ${date(state.createdAt)}. Connecting another calendar makes a new private link: calendars that use the old one stop getting updates until you connect them again.</p>
        <p class="feed-acts"><button type="button" class="linkish" id="feed-off">Disconnect (turn off the link)</button></p>`;
    }
    return intro + buttons;
  }
  function wireCalFeed(box, state) {
    const redraw = st => { box.innerHTML = calFeedBox(st); wireCalFeed(box, st); };
    box.querySelectorAll('[data-cal]').forEach(b => b.addEventListener('click', async () => {
      const t = CAL_TARGETS[b.dataset.cal];
      if (feedLink) { if (t.same) location.href = t.url(feedLink); else window.open(t.url(feedLink), '_blank', 'noopener'); return; }
      if (state?.enabled && !confirm('Make a new private link for this calendar? Calendars that use your old link stop getting updates until you connect them again.')) return;
      // The tab opens now, while the click still counts, so a pop-up blocker lets it through; it gets its address
      // once the link is made.
      const w = t.same ? null : window.open('', '_blank');
      try {
        feedLink = await api.post('/api/calendar/feed'); ivCache = null;
        if (t.same) location.href = t.url(feedLink);
        else if (w) { w.opener = null; w.location.href = t.url(feedLink); }
        else window.open(t.url(feedLink), '_blank', 'noopener');
        redraw({ enabled: true, createdAt: new Date().toISOString() });
      } catch (err) { w?.close(); toast(err.message); }
    }));
    $('#feed-new', box)?.addEventListener('click', async () => {
      if (!confirm('Make a new link? The old link stops working in every calendar app that uses it.')) return;
      try { feedLink = await api.post('/api/calendar/feed'); ivCache = null; redraw({ enabled: true, createdAt: new Date().toISOString() }); } catch (err) { toast(err.message); }
    });
    $('#feed-off', box)?.addEventListener('click', async () => {
      if (!confirm('Turn off your calendar link? Calendar apps that use it stop getting your interviews.')) return;
      try { await api.del('/api/calendar/feed'); feedLink = null; toast('Calendar link turned off.'); redraw({ enabled: false }); } catch (err) { toast(err.message); }
    });
    $('#feed-copy', box)?.addEventListener('click', async () => {
      const inp = $('#feed-url', box);
      try { await navigator.clipboard.writeText(inp.value); toast('Link copied.'); } catch { inp.select(); toast('Press Ctrl+C (or Cmd+C) to copy.'); }
    });
  }
  /** On map screens, everything above and below the cards moves into the left column, so the map can run
   *  from the menu bar to the bottom of the window. Screens without a map (e.g. setup forms) use the normal layout. */
  function mapLayout() {
    const split = $('.rec-split', main);
    document.body.classList.toggle('mapmode', !!split);
    if (!split || $('.rec-left', split)) return;
    const left = document.createElement('div'); left.className = 'rec-left';
    const list = $('.rec-list', split);
    const kids = [...main.children].filter(n => n !== split);
    const before = kids.filter(n => n.compareDocumentPosition(split) & Node.DOCUMENT_POSITION_FOLLOWING);
    left.append(...before, list, ...kids.filter(n => !before.includes(n)));
    split.prepend(left);
    // Leaflet measured the map before the move; let it measure again.
    dispatchEvent(new Event('resize'));
  }

  function wireBoard(q) {
    const f = $('.jb-search', main);
    f?.addEventListener('submit', e => {
      e.preventDefault();
      const p = new URLSearchParams();
      for (const k of ['q', 'jobCategory', 'radius', 'payMax']) { const v = f.elements[k].value.trim(); if (v) p.set(k, v); }
      if (q.get('quick')) p.set('quick', q.get('quick'));
      location.hash = 'home?' + p;
    });
    $$('input[name="jb-layout"]', main).forEach(i => i.addEventListener('change', () => { setLook({ layout: i.value }); route(); }));
    $$('input[name="jb-theme"]', main).forEach(i => i.addEventListener('change', () => setLook({ theme: i.value })));
  }

  async function start() {
    user = await CJB.requireUser();
    if (!['caregiver', 'employer'].includes(user.role)) { location.href = '/login'; return; }
    $('#d-kicker').textContent = user.role === 'caregiver' ? 'Job seeker dashboard' : 'Employer dashboard';
    $('#d-title').textContent = 'Welcome to SkiledJob';
    // A header photo for the account type (stock photos, not of the member).
    const photo = user.role === 'caregiver'
      ? ['images/seeker-hired.jpg', 'Find jobs near you, apply and chat with employers.']
      : ['images/employer-cafe.jpg', 'Post jobs, see matching job seekers on the map and hire.'];
    Object.assign($('#d-photo'), { src: photo[0], hidden: false });
    $('#d-lede').textContent = photo[1];
    if (!$('#d-settings')) $('#d-lede').insertAdjacentHTML('afterend', '<p><a class="btn line sm acct-btn" id="d-settings" href="#settings">' + CJB.GEAR_ICON + ' Account settings</a></p>');
    $('#verify-banner').hidden = !!user.verified;
    applyLook();
    nav.innerHTML = html`<p class="dash-who"><b>${user.firstName}</b><span>${user.role === 'caregiver' ? 'Job seeker' : 'Employer'}</span></p>` +
      navGroups(SECTIONS[user.role]) +
      '<button type="button" class="linkish" id="logout-btn">Log out</button>';
    $('#logout-btn').addEventListener('click', logout);
    wireNavGroups();
    window.SJTour?.maybeStart(user, nav);   // welcome guide for new accounts (js/tour.js)
    // "Step-by-step guide" in the top Help menu: starts the guide here, or on arrival from another page (?guide=1).
    window.SJStartGuide = () => window.SJTour?.start(user, nav);
    if (new URLSearchParams(location.search).get('guide') === '1') {
      history.replaceState(null, '', location.pathname + location.hash);
      setTimeout(() => window.SJStartGuide(), 700);
    }
    addEventListener('hashchange', route);
    route();
    refreshCounts();
    setInterval(refreshCounts, 30000);
  }
  // A new invitation or application rang (js/api.js): update the menu counts, and the open list if it is that one.
  document.addEventListener('cjb:notification', () => { refreshCounts(); if (/^#(notifications|invitations|applications)/.test(location.hash)) route(); });
  document.addEventListener('cjb:counts', () => { refreshCounts(); if (location.hash.startsWith('#notifications')) route(); });
  async function refreshCounts() {
    try {
      const c = await api.get('/api/notifications/unread-count');
      for (const [k, n] of [['notifications', c.notifications], ['applications', c.messages]]) {
        const el = $(`[data-count="${k}"]`, nav); if (el) { el.hidden = !n; el.textContent = n; }
      }
      CJB.refreshBell?.();
    } catch { /* ignore */ }
  }

  // =====================================================================
  // Shared sections
  // =====================================================================
  const COMMON = {
    // ---------- Alerts: job seekers get new jobs, employers get new candidates, near a ZIP code ----------
    async alerts() {
      const seeker = user.role === 'caregiver';
      const base = seeker ? '/api/caregiver/job-alerts' : '/api/employer/candidate-alerts';
      const [{ results, max }, cats, prof] = await Promise.all([api.get(base), api.get('/api/job-categories').catch(() => ({ results: [] })),
        api.get(seeker ? '/api/caregiver/profile' : '/api/employer/profile').catch(() => ({ profile: {} }))]);
      const zip = prof.profile?.location?.zip || '';
      const typeOpts = [['', seeker ? 'Any job type' : 'Any job type'], ...(cats.results || []).map(c => [c.slug, c.name])];
      const radius = select('radius', [['5', 'Within 5 miles'], ['10', 'Within 10 miles'], ['25', 'Within 25 miles'], ['50', 'Within 50 miles'], ['100', 'Within 100 miles']], '25');
      main.innerHTML = h2(seeker ? 'Job alerts' : 'Candidate alerts') + html`<p class="lede-s">${seeker
        ? 'Tell us what work you want. When a new job like it is posted near you, the alarm rings here and we email you.'
        : 'Tell us who you are looking for. When a new candidate like that joins near you, the alarm rings here and we email you.'}</p>
        <form class="card form-card" id="alf" novalidate><h3>New alert</h3>
          ${seeker ? raw(html`<div class="grid2">${raw(field('jobCategory', 'Job category', select('jobCategory', [['', 'All jobs'], ['care', 'Care Jobs'], ...(cats.results || []).filter(c => c.slug !== 'care').map(c => [c.slug, c.name])], '')))}
            ${raw(field('keywords', 'Keywords (optional)', input('keywords', '', 'maxlength="80" placeholder="e.g. cook, forklift, nanny"')))}</div>`)
          : raw(html`<div class="grid2">${raw(field('jobCategory', 'Job type', select('jobCategory', typeOpts, '')))}
            ${raw(field('careCategory', 'Or type of care', select('careCategory', [['', 'Any'], ...Object.entries(CATEGORY)], '')))}</div>`)}
          <div class="grid3">${raw(field('zip', 'ZIP code', input('zip', zip, 'inputmode="numeric" maxlength="5" placeholder="e.g. 10001" required')))}${raw(field('radius', 'Distance', radius))}${raw(field('frequency', 'How often', select('frequency', FREQ, 'instant')))}</div>
          <div class="al-email">${raw(check('email', 'true', 'Also email me (each email has a link to stop them)', true))}</div>
          <button class="btn main">Create alert</button> <span class="hint">You can keep up to ${max} alerts.</span></form>
        <h3 class="list-head">Your alerts</h3>` +
        (results.length ? html`<div class="cards-list">${results.map(a => raw(html`<article class="item al-item ${a.active ? '' : 'paused'}">
          <div class="rhead"><h3>${a.label}</h3><span class="badge ${a.active ? 'ok' : ''}">${a.active ? 'On' : 'Paused'}</span></div>
          <p class="meta">Near ${a.place} · within ${a.radius} miles · ${a.email ? 'Alarm and email' : 'Alarm only'}${a.lastSentAt ? ` · Last alert ${ago(a.lastSentAt)}` : ''}</p>
          <label class="al-freq">How often ${raw(html`<select class="field sm" data-freq="${a.id}">${FREQ.map(([k, l]) => raw(html`<option value="${k}" ${a.frequency === k ? raw('selected') : ''}>${l}</option>`))}</select>`)}</label>
          <div class="ractions"><a class="btn line sm" href="${a.link}">${seeker ? 'See matching jobs' : 'See matching candidates'}</a>
            <button type="button" class="btn line sm" data-toggle="${a.id}:${a.active ? 0 : 1}">${a.active ? 'Pause' : 'Turn on'}</button>
            <button type="button" class="btn line sm" data-mail="${a.id}:${a.email ? 0 : 1}">${a.email ? 'Stop emails' : 'Email me too'}</button>
            <button type="button" class="linkish" data-del="${a.id}">Delete</button></div></article>`))}</div>`
          : empty(seeker ? 'No job alerts yet. Create one above.' : 'No candidate alerts yet. Create one above.'));
      $$('[data-freq]', main).forEach(sel => sel.addEventListener('change', async () => {
        try { await api.patch(`${base}/${sel.dataset.freq}`, { frequency: sel.value }); toast('Saved. ' + FREQ.find(x => x[0] === sel.value)[1] + '.'); } catch (err) { toast(err.message); }
      }));
      CJB.onSubmit($('#alf'), async f => {
        const v = k => f.elements[k]?.value?.trim();
        const body = { zip: v('zip'), radius: Number(v('radius')), email: f.elements.email.checked, frequency: v('frequency'), jobCategory: v('jobCategory') || null };
        // Seekers pick one category: "Care Jobs" is the care section, any other is every job in that category.
        if (seeker) Object.assign(body, v('jobCategory') === 'care' ? { section: 'care', jobCategory: null } : { section: 'all' }, { keywords: v('keywords') || null });
        else body.careCategory = v('careCategory') || null;
        await api.post(base, body);
        toast('Alert created. We will let you know about new ones.');
        COMMON.alerts();
      });
      wire(main, {
        '[data-toggle]': b => { const [id, on] = b.dataset.toggle.split(':'); act(b, async () => { await api.patch(`${base}/${id}`, { active: on === '1' }); COMMON.alerts(); }); },
        '[data-mail]': b => { const [id, on] = b.dataset.mail.split(':'); act(b, async () => { await api.patch(`${base}/${id}`, { email: on === '1' }); COMMON.alerts(); }); },
        '[data-del]': b => { if (confirm('Delete this alert?')) act(b, async () => { await api.del(`${base}/${b.dataset.del}`); COMMON.alerts(); }); },
      });
    },

    // ---------- Reminders: a note that rings at the time the member chooses ----------
    async reminders() {
      const { results, max } = await api.get('/api/reminders');
      const pad = n => String(n).padStart(2, '0');
      const local = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
      const inHour = new Date(Date.now() + 3600_000); inHour.setMinutes(Math.ceil(inHour.getMinutes() / 5) * 5, 0, 0);
      const upcoming = results.filter(x => !x.sentAt), done = results.filter(x => x.sentAt);
      const when = x => new Date(x.remindAt).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      const card = x => html`<article class="item rem-item ${x.sentAt ? 'done' : ''}"><div class="rhead"><h3>${x.title}</h3><span class="badge ${x.sentAt ? '' : 'ok'}">${x.sentAt ? 'Done' : when(x)}</span></div>
        ${x.note ? raw(html`<p>${x.note}</p>`) : ''}<p class="meta">${x.sentAt ? `Rang ${ago(x.sentAt)}` : `Rings ${when(x)}`} · ${x.email ? 'Alarm and email' : 'Alarm only'}</p>
        <div class="ractions">${x.link ? raw(html`<a class="btn line sm" href="${x.link}">Open</a>`) : ''}<button type="button" class="linkish" data-del="${x.id}">Delete</button></div></article>`;
      main.innerHTML = h2('Reminders') + html`<p class="lede-s">Set a reminder for anything: calling someone back, an interview, a start date. At that time the alarm rings on SkiledJob and we email you.</p>
        <form class="card form-card" id="remf" novalidate><h3>New reminder</h3>
          ${raw(field('title', 'Remind me to', input('title', '', 'maxlength="120" required placeholder="e.g. Call the restaurant back"')))}
          <div class="grid2">${raw(field('remindAt', 'When', input('remindAt', local(inHour), `type="datetime-local" min="${local(new Date())}" required`)))}
            ${raw(field('link', 'Open this page (optional)', select('link', [['', 'Nothing'], ['/dashboard#messages', 'Messages'], ['/dashboard#interviews', 'Interviews'], ['/dashboard#applications', user.role === 'caregiver' ? 'My applications' : 'Applications'], ['/dashboard#invitations', 'Invitations'], [user.role === 'caregiver' ? '/dashboard#saved' : '/dashboard#jobs', user.role === 'caregiver' ? 'Saved jobs' : 'Manage jobs']], '')))}</div>
          ${raw(field('note', 'Note (optional)', textarea('note', '', 2, 500)))}
          ${raw(check('email', 'true', 'Also email me', true))}
          <button class="btn main">Add reminder</button> <span class="hint">Up to ${max} upcoming reminders.</span></form>
        <h3 class="list-head">Coming up</h3>${upcoming.length ? raw(html`<div class="cards-list">${upcoming.map(x => raw(card(x)))}</div>`) : raw(empty('No reminders coming up.'))}
        ${done.length ? raw(html`<h3 class="list-head">Done (last 30 days)</h3><div class="cards-list">${done.map(x => raw(card(x)))}</div>`) : ''}`;
      CJB.onSubmit($('#remf'), async f => {
        const at = f.elements.remindAt.value;
        if (!at) throw new CJB.ApiError(400, 'Choose when.', { remindAt: 'Choose when.' });
        await api.post('/api/reminders', { title: f.elements.title.value.trim(), note: f.elements.note.value.trim() || null, remindAt: new Date(at).toISOString(), link: f.elements.link.value || null, email: f.elements.email.checked });
        toast('Reminder added.');
        COMMON.reminders();
      });
      wire(main, { '[data-del]': b => { if (confirm('Delete this reminder?')) act(b, async () => { await api.del(`/api/reminders/${b.dataset.del}`); COMMON.reminders(); }); } });
    },

    async messages(q) {
      const { results } = await api.get('/api/conversations');
      const active = q.get('c') || results[0]?.id;
      main.innerHTML = h2(user.role === 'caregiver' ? 'My applications' : 'Applications') + inboxTabs('messages', unreadOf(results)) + (results.length ? html`<div class="inbox"><ul class="conv-list">${results.map(c => raw(html`<li><a href="#messages?c=${c.id}" class="${c.id === active ? 'on' : ''}"><b>${c.other.name}</b>${c.unread ? raw(html`<span class="count">${c.unread}</span>`) : ''}<small>${c.job ? c.job.title + ' · ' : ''}${ago(c.lastMessageAt)}</small><span class="preview">${c.lastMessage || ''}</span></a></li>`))}</ul><div class="thread" id="thread"></div></div>`
        : empty(user.role === 'employer' ? 'No messages yet. Press Chat on an application, or Message on a job seeker, to start a conversation.' : 'No messages yet. Employers can message you, and you can message employers after you apply or are invited.'));
      if (!active) return;
      const conv = results.find(c => c.id === active);
      const thread = $('#thread');
      // Live chat: the frame (header and send box) is drawn once; only the messages are refreshed,
      // so whatever is being typed is never lost.
      // The whole history stays reachable: the newest 50 messages are refreshed live, and "Show earlier messages"
      // loads older ones 50 at a time (kept in `older`), with a date line wherever the day changes.
      let lastSig = '', older = [], olderMore = null, latest = null;
      const dayLabel = iso => {
        const d0 = new Date(iso); d0.setHours(0, 0, 0, 0);
        const t0 = new Date(); t0.setHours(0, 0, 0, 0);
        const diff = Math.round((t0 - d0) / 86400000);
        return diff === 0 ? 'Today' : diff === 1 ? 'Yesterday' : d0.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: d0.getFullYear() === t0.getFullYear() ? undefined : 'numeric' });
      };
      const drawMsgs = (d, force) => {
        latest = d;
        const seenIds = new Set(d.messages.map(m => m.id));
        const all = [...older.filter(m => !seenIds.has(m.id)), ...d.messages];
        const more = older.length ? olderMore : d.hasMore;
        const lastMine = [...all].reverse().find(m => m.mine);
        const seen = lastMine && d.other.lastReadAt && new Date(d.other.lastReadAt) >= new Date(lastMine.createdAt);
        const sig = `${all.length}|${all[0]?.id || ''}|${all.at(-1)?.id || ''}|${seen ? 1 : 0}|${more ? 1 : 0}`;
        if (sig === lastSig && !force) return false;
        lastSig = sig;
        const box = $('.msgs', thread);
        const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
        let day = '';
        box.innerHTML = (more ? '<p class="chat-more"><button type="button" class="btn line sm" id="older-btn">Show earlier messages</button></p>' : all.length ? '<p class="chat-start">Start of your conversation</p>' : '') +
          (all.length ? all.map(m => {
            const label = dayLabel(m.createdAt), sep = label !== day ? html`<p class="chat-day"><span>${label}</span></p>` : '';
            day = label;
            return sep + html`<div class="msg ${m.mine ? 'mine' : ''}"><p>${m.body}</p><small>${dateTime(m.createdAt)}${m === lastMine && seen ? ' · Read' : ''}${!m.mine ? raw(html` · <button type="button" class="linkish rep" data-id="${m.id}">Report</button>`) : ''}</small></div>`;
          }).join('')
          : html`<p class="muted chat-empty">Say hello to ${d.other.name}.</p>`);
        if (!force && (atBottom || !box.dataset.ready)) box.scrollTop = box.scrollHeight;
        box.dataset.ready = '1';
        wire(box, { '.rep': b => reportDlg('message', b.dataset.id) });
        $('#older-btn', box)?.addEventListener('click', async e => {
          const first = all[0]; if (!first) return;
          e.target.disabled = true; e.target.textContent = 'Loading...';
          try {
            const r = await api.get(`/api/conversations/${active}/messages?before=${first.id}`);
            const h0 = box.scrollHeight, top0 = box.scrollTop;
            older = [...r.messages, ...older]; olderMore = r.hasMore;
            drawMsgs(latest, true);
            box.scrollTop = box.scrollHeight - h0 + top0;   // stay at the same message
          } catch { e.target.disabled = false; e.target.textContent = 'Show earlier messages'; }
        });
        return true;
      };
      const draw = async () => {
        const d = await api.get(`/api/conversations/${active}/messages`);
        const keep = $('textarea', thread)?.value || '';
        lastSig = '';
        thread.innerHTML = html`<div class="thread-head"><b>${d.other.name}</b><span><a href="${d.other.role === 'caregiver' ? '/caregiver?id=' + d.other.id : '#'}" ${d.other.role === 'caregiver' ? '' : raw('hidden')}>View profile</a>
          <button type="button" class="linkish" id="block-btn">${conv?.blockedByMe ? 'Unblock' : 'Block'}</button></span></div>
          <div class="msgs" tabindex="0" aria-live="polite" aria-label="Messages"></div>
          ${conv?.blockedByMe ? raw('<p class="note">You blocked this person. Unblock them to send messages.</p>') : raw(html`<form class="send" novalidate><label class="sr" for="m-body">Message</label><textarea class="field" id="m-body" name="body" rows="2" maxlength="5000" placeholder="Write a message. Enter sends, Shift+Enter adds a line.">${keep}</textarea><button class="btn main">Send</button></form>`)}`;
        drawMsgs(d);
        const form = $('form.send', thread);
        form?.addEventListener('submit', async e => {
          e.preventDefault();
          const body = form.elements.body.value.trim(); if (!body) return;
          try { await busy($('.btn', form), () => api.post(`/api/conversations/${active}/messages`, { body })); form.elements.body.value = ''; await poll(); form.elements.body.focus(); } catch (err) { showErrors(form, err); }
        });
        form?.elements.body.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });
        $('#block-btn', thread).addEventListener('click', async () => {
          if (!conv) return;
          if (!conv.blockedByMe && !confirm(`Block ${d.other.name}? Neither of you will be able to send messages.`)) return;
          await (conv.blockedByMe ? api.del(`/api/blocks/${d.other.id}`) : api.put(`/api/blocks/${d.other.id}`));
          conv.blockedByMe = !conv.blockedByMe; draw();
        });
        refreshCounts();
      };
      const poll = async () => { if (drawMsgs(await api.get(`/api/conversations/${active}/messages`))) refreshCounts(); };
      await draw();
      pollTimer = setInterval(() => { if (!document.hidden && document.body.contains(thread)) poll().catch(() => {}); }, 4000);
    },

    async notifications() {
      const { results, unread } = await api.get('/api/notifications?pageSize=50');
      main.innerHTML = h2('Notifications', unread ? '<button type="button" class="btn line sm" id="read-all">Mark all as read</button>' : '') +
        (results.length ? html`<ul class="notes">${results.map(n => raw(html`<li class="${n.read ? '' : 'unread'}"><a href="${n.link || '#notifications'}" data-id="${n.id}"><b>${n.title}</b>${n.body ? raw(html`<span>${n.body}</span>`) : ''}<small>${ago(n.createdAt)}</small></a></li>`))}</ul>` : empty("You're all caught up."));
      $('#read-all')?.addEventListener('click', async () => { await api.post('/api/notifications/read', { all: true }); refreshCounts(); route(); });
      $$('.notes a').forEach(a => a.addEventListener('click', () => api.post('/api/notifications/read', { ids: [Number(a.dataset.id)] }).then(refreshCounts).catch(() => {})));
    },

    async interviews() {
      const { results } = await api.get('/api/interviews');
      const isEmp = user.role === 'employer';
      main.innerHTML = h2('Interviews') + (results.length ? html`<div class="cards-list">${results.map(i => raw(html`<article class="item">
        <div class="rhead"><h3>${i.jobTitle}</h3>${raw(statusBadge(i.status))}</div>
        <p class="meta">With ${i.otherName} · <b>${dateTime(i.scheduledAt)}</b> · ${i.durationMinutes} min · ${{ in_person: 'In person', phone: 'Phone', video: 'Video' }[i.mode]}${i.mode === 'video' && i.meetingLink ? raw(html` · <a href="${i.meetingLink}" target="_blank" rel="noopener nofollow">Join the video call</a>`) : i.mode === 'in_person' && i.locationText ? ` · ${i.locationText}` : ''}</p>
        ${i.details ? raw(html`<p>${i.details}</p>`) : ''}
        ${i.proposedAt ? raw(html`<p class="note">${isEmp ? 'The caregiver suggested' : 'You suggested'} ${dateTime(i.proposedAt)} instead.</p>`) : ''}
        <div class="ractions">${raw(isEmp ? empInterviewActions(i) : cgInterviewActions(i))}</div></article>`))}</div>` : empty(isEmp ? 'No interviews yet. Request one from an application.' : 'No interviews yet.'));
      wire(main, interviewHandlers());
    },

    async settings() {
      const [{ user: u }, { sessions }] = await Promise.all([api.get('/api/auth/me'), api.get('/api/auth/sessions')]);
      main.innerHTML = h2('Account settings') + html`
        <form class="card form-card" id="acct" novalidate><h3>Contact details</h3>
          <div class="grid2">${raw(field('firstName', 'First name', input('firstName', u.firstName, 'autocomplete="given-name"')))}${raw(field('lastName', 'Last name', input('lastName', u.lastName, 'autocomplete="family-name"')))}</div>
          <div class="grid2">${raw(field('email', raw(html`Email ${raw(u.emailVerified ? '<span class="tick">Verified</span>' : '<a href="/verify">Not verified</a>')}`), input('email', u.email, 'type="email"')))}
          ${raw(field('phone', 'Phone', input('phone', u.phone, 'type="tel"')))}</div>
          <p class="hint">If you change your email or phone, we'll send a new code to verify it.</p>
          <div class="grid2">${raw(field('preferredContact', 'Best way to contact you', select('preferredContact', [['email', 'Email'], ['phone', 'Phone'], ['both', 'Both']], u.preferredContact)))}
          ${raw(field('bestTimeToContact', 'Best time to contact you', select('bestTimeToContact', [['', 'No preference'], ['Mornings', 'Mornings'], ['Afternoons', 'Afternoons'], ['Evenings', 'Evenings'], ['Weekends', 'Weekends'], ['Any time', 'Any time']], u.bestTimeToContact)))}</div>
          ${raw(field('additionalContact', 'Other contact details (optional)', input('additionalContact', u.additionalContact, 'maxlength="300"')))}
          <h3>Who can see your contact details</h3>
          <p class="hint">${user.role === 'caregiver' ? 'Signed-in employers' : 'Caregivers you contact'} can see these only if you allow it, and only once they're verified. Everyone can always reach you through messages.</p>
          ${raw(check('showEmail', 'true', 'Show my email address', u.showEmail))}${raw(check('showPhone', 'true', 'Show my phone number', u.showPhone))}
          <button class="btn main">Save contact details</button></form>
        <form class="card form-card" id="pw" novalidate><h3>Change password</h3>
          ${raw(field('currentPassword', 'Current password', '<input class="field" id="f-currentPassword" name="currentPassword" type="password" autocomplete="current-password">'))}
          ${raw(field('newPassword', 'New password', '<input class="field" id="f-newPassword" name="newPassword" type="password" autocomplete="new-password">', 'At least 10 characters, with letters and a number. You stay signed in here; other devices are signed out.'))}
          <button class="btn main">Change password</button></form>
        <section class="card form-card" id="appearance"><h3>Appearance</h3>
          <fieldset class="mode-pick"><legend class="hint">Light is the default. Your choice is saved on this device until you log out.</legend>
          ${raw([['light', 'Light', 'White background with dark text'], ['dark', 'Dark', 'Dark background with light text'], ['system', 'Use my device setting', 'Light or dark, the same as Windows or your phone']]
            .map(([k, l, d]) => html`<label class="mode-opt"><input type="radio" name="mode" value="${k}" ${(window.SJTheme ? SJTheme.get() : 'light') === k ? raw('checked') : ''}><span class="mode-sw mode-sw-${k}" aria-hidden="true"></span><span><b>${l}</b><small>${d}</small></span></label>`).join(''))}
          </fieldset></section>
        <section class="card form-card"><h3>Where you're signed in</h3><ul class="sessions">${sessions.map(s => raw(html`<li><b>${s.current ? 'This device' : (s.device || 'Unknown device').slice(0, 60)}</b><small>Last active ${ago(s.lastSeenAt)}${s.ip ? ` · ${s.ip}` : ''}</small>${s.current ? '' : raw(html`<button type="button" class="linkish" data-rev="${s.id}">Sign out</button>`)}</li>`))}</ul>
          ${sessions.length > 1 ? raw('<button type="button" class="btn line sm" id="rev-all">Sign out of all other devices</button>') : ''}</section>`;
      $$('input[name="mode"]', main).forEach(i => i.addEventListener('change', () => {
        if (!window.SJTheme) return;
        SJTheme.set(i.value);
        toast(i.value === 'system' ? 'Now following your device setting.' : `${i.value === 'dark' ? 'Dark' : 'Light'} look saved.`);
      }));
      CJB.onSubmit($('#acct'), async f => {
        const v = Object.fromEntries(new FormData(f));
        const r = await api.patch('/api/auth/account', { firstName: v.firstName, lastName: v.lastName, email: v.email, phone: v.phone, preferredContact: v.preferredContact, bestTimeToContact: v.bestTimeToContact || null, additionalContact: v.additionalContact || null, showEmail: !!v.showEmail, showPhone: !!v.showPhone });
        const contactChanged = r.user.email !== u.email || r.user.phone !== u.phone;
        setMe(r.user); user = r.user; $('#verify-banner').hidden = !!user.verified;
        toast(contactChanged ? 'Saved. Check for your new verification code.' : 'Contact details saved.');
        if (contactChanged) location.href = '/verify';
      });
      CJB.onSubmit($('#pw'), async f => { await api.post('/api/auth/password/change', { currentPassword: f.elements.currentPassword.value, newPassword: f.elements.newPassword.value }); f.reset(); toast('Password changed.'); route(); });
      wire(main, { '[data-rev]': b => act(b, async () => { await api.del(`/api/auth/sessions/${b.dataset.rev}`); route(); }), '#rev-all': b => act(b, async () => { await api.post('/api/auth/sessions/revoke-others'); toast('Signed out of other devices.'); route(); }) });
    },
  };

  /** Interview buttons (answer, suggest a time, reschedule, cancel), for the list and the calendar. */
  const interviewHandlers = (after = route) => ({
    '[data-iv-respond]': b => {
      const [id, action] = b.dataset.ivRespond.split(':');
      if (action === 'propose') return openDlg(html`<form novalidate><h2>Suggest another time</h2>${raw(field('proposedAt', 'New date and time', '<input class="field" id="f-proposedAt" name="proposedAt" type="datetime-local">'))}<div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Send</button></div></form>`,
        async f => { if (!f.elements.proposedAt.value) throw new CJB.ApiError(400, 'Choose a date and time.'); await api.post(`/api/interviews/${id}/respond`, { action, proposedAt: new Date(f.elements.proposedAt.value).toISOString() }); toast('Suggestion sent.'); after(); });
      act(b, async () => { await api.post(`/api/interviews/${id}/respond`, { action }); toast(action === 'accept' ? 'Interview confirmed.' : 'Interview declined.'); after(); });
    },
    '[data-iv-update]': b => {
      const [id, action] = b.dataset.ivUpdate.split(':');
      if (action === 'reschedule') return openDlg(html`<form novalidate><h2>Reschedule</h2>${raw(field('scheduledAt', 'New date and time', '<input class="field" id="f-scheduledAt" name="scheduledAt" type="datetime-local">'))}<div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Reschedule</button></div></form>`,
        async f => { if (!f.elements.scheduledAt.value) throw new CJB.ApiError(400, 'Choose a date and time.'); await api.post(`/api/interviews/${id}/update`, { action, scheduledAt: new Date(f.elements.scheduledAt.value).toISOString() }); toast('New time sent. The caregiver needs to confirm it.'); after(); });
      if (action === 'cancel' && !confirm('Cancel this interview?')) return;
      act(b, async () => { await api.post(`/api/interviews/${id}/update`, { action }); after(); });
    },
  });

  function reportDlg(type, id) {
    openDlg(html`<form novalidate><h2>Report</h2>${raw(field('reason', 'Reason', select('reason', [['harassment', 'Harassment'], ['scam', 'Scam'], ['inappropriate', 'Inappropriate'], ['safety', 'Safety concern'], ['discrimination', 'Discrimination'], ['other', 'Something else']])))}${raw(field('details', 'What happened? (at least 10 characters)', textarea('details', '', 3, 2000)))}<div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Send report</button></div></form>`,
      async f => { await api.post('/api/reports', { targetType: type, targetId: String(id), reason: f.elements.reason.value, details: f.elements.details.value.trim() }); toast('Thanks. Our team will review it.'); });
  }
  const cgInterviewActions = i => (['requested', 'reschedule_requested'].includes(i.status) ? html`<button type="button" class="btn main sm" data-iv-respond="${i.id}:accept">Accept</button><button type="button" class="btn line sm" data-iv-respond="${i.id}:propose">Suggest another time</button><button type="button" class="btn line sm" data-iv-respond="${i.id}:decline">Decline</button>`
    : i.status === 'scheduled' ? html`<button type="button" class="btn line sm" data-iv-respond="${i.id}:propose">Ask to reschedule</button><button type="button" class="btn line sm" data-iv-respond="${i.id}:decline">Cancel</button>` : '');
  const empInterviewActions = i => (['cancelled', 'declined', 'completed'].includes(i.status) ? ''
    : html`${i.status === 'reschedule_requested' ? raw(html`<button type="button" class="btn main sm" data-iv-update="${i.id}:accept_proposal">Accept suggested time</button>`) : ''}<button type="button" class="btn line sm" data-iv-update="${i.id}:reschedule">Reschedule</button>${i.status === 'scheduled' ? raw(html`<button type="button" class="btn line sm" data-iv-update="${i.id}:complete">Mark completed</button>`) : ''}<button type="button" class="btn line sm" data-iv-update="${i.id}:cancel">Cancel</button>`);

  // =====================================================================
  // Overview (the account's home), interview calendar and hiring analytics
  // =====================================================================
  const startOfDay = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const startOfWeek = d => addDays(startOfDay(d), -startOfDay(d).getDay());            // weeks start on Sunday
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const fromYmd = s => (/^\d{4}-\d{2}-\d{2}$/.test(s || '') ? new Date(`${s}T00:00:00`) : null);
  const timeOf = d => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const LIVE_IV = ['requested', 'scheduled', 'reschedule_requested'];
  const MODE_KEY = { phone: 'phone', video: 'video', in_person: 'inperson', ext: 'ext' };
  // ---------- The member's own Google / Outlook / iCloud calendar (read only, only they see it) ----------
  /** Its events as calendar items. An all-day event is a day (YYYY-MM-DD), kept on that day. */
  const extEvents = data => (data?.events || []).map((x, k) => {
    const start = x.allDay ? fromYmd(x.start) : new Date(x.start);
    const end = x.allDay ? fromYmd(x.end) : new Date(x.end);
    return { id: `x${k}`, external: true, title: x.title, otherName: x.title, jobTitle: x.title, allDay: x.allDay, start, end,
      durationMinutes: Math.max(15, Math.round((end - start) / 60000)), mode: 'ext', status: 'ext' };
  }).filter(e => !Number.isNaN(e.start.getTime()));
  const extWhen = e => e.allDay ? (sameDay(addDays(e.end, -1), e.start) || e.end <= e.start ? 'All day' : `All day, until ${addDays(e.end, -1).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`)
    : `${timeOf(e.start)} – ${timeOf(e.end)}`;
  const extLine = e => html`<li><button type="button" class="iv-line ev-ext" data-ev="${e.id}"><span class="iv-date"><b>${e.start.getDate()}</b>${e.start.toLocaleDateString(undefined, { month: 'short' })}</span>
    <span class="iv-text"><b>${e.title}</b><small>${e.start.toLocaleDateString(undefined, { weekday: 'short' })} ${extWhen(e)} · Your calendar</small></span></button></li>`;
  function extDlg(e) {
    if (!e) return;
    openDlg(html`<div class="dlg-body"><h2>${e.title}</h2><p class="meta">${e.start.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })} · ${extWhen(e)}</p>
      <p class="hint">From your own calendar${extCache?.data?.name ? ` (${extCache.data.name})` : ''}. Only you see it here. Change it in Google Calendar or Outlook.</p>
      <div class="dlg-actions"><button type="button" class="btn main" data-close>Close</button></div></div>`);
  }
  function extBox(data) {
    if (data?.connected) {
      return html`<h4>Your own calendar</h4><p class="meta">Showing <b>${data.name || data.hint || 'your calendar'}</b> in grey, read only. Only you see these events.</p>
        ${data.error ? raw(html`<p class="note">${data.error}</p>`) : ''}
        <p class="feed-acts"><button type="button" class="linkish" id="ext-change">Use another calendar</button> · <button type="button" class="linkish" id="ext-off">Stop showing it</button></p>`;
    }
    return html`<h4>Show your Google or Outlook calendar</h4><p class="hint">See your own events next to your interviews, so you can plan around them. Only you see them; SkiledJob can't change your calendar.</p>
      <form class="ext-form" novalidate><label class="lab" for="ext-address">Private iCal address</label><input class="field" id="ext-address" name="address" type="url" inputmode="url" autocomplete="off" placeholder="https://calendar.google.com/calendar/ical/…/basic.ics">
      <button class="btn main sm">Show my calendar</button></form>
      <details class="ext-help"><summary>Where do I find it?</summary>
        <p><b>Google Calendar:</b> on a computer, open Settings, choose your calendar on the left, and copy <b>Secret address in iCal format</b>.</p>
        <p><b>Outlook.com or Microsoft 365:</b> Settings → Calendar → Shared calendars → Publish a calendar → choose your calendar and <b>Can view all details</b> → Publish, then copy the <b>ICS</b> link.</p>
        <p>Keep this address private. You can stop showing it here any time; to cut it off completely, reset the address in Google or stop publishing in Outlook.</p></details>`;
  }
  function wireExt(box, data) {
    const reload = () => { extCache = null; route(); };
    $('#ext-off', box)?.addEventListener('click', e => { if (confirm('Stop showing your own calendar here?')) act(e.currentTarget, async () => { await api.del('/api/calendar/external'); toast('Your calendar is no longer shown.'); reload(); }); });
    $('#ext-change', box)?.addEventListener('click', () => { box.innerHTML = extBox(null); wireExt(box, null); $('#ext-address', box)?.focus(); });
    const form = $('form', box);
    form?.addEventListener('submit', async e => {
      e.preventDefault();
      try { await busy($('.btn', form), () => api.put('/api/calendar/external', { address: form.elements.address.value.trim() })); toast('Your calendar is shown.'); reload(); }
      catch (err) { showErrors(form, err); }
    });
  }
  const ivEvents = list => list.map(i => {
    const start = new Date(i.scheduledAt);
    return { ...i, start, end: new Date(start.getTime() + i.durationMinutes * 60000), off: !LIVE_IV.includes(i.status) && i.status !== 'completed' };
  }).sort((a, b) => a.start - b.start);
  const upcomingIv = evs => evs.filter(e => LIVE_IV.includes(e.status) && e.end > new Date());
  const ivWho = i => (i.otherName ? `with ${i.otherName}` : '');

  /** A small month calendar; days with interviews get a dot and open that day in the Calendar. */
  function miniMonth(month, evs, { nav = true, selected = null } = {}) {
    const first = new Date(month.getFullYear(), month.getMonth(), 1), from = startOfWeek(first), today = new Date();
    const prev = new Date(first.getFullYear(), first.getMonth() - 1, 1), next = new Date(first.getFullYear(), first.getMonth() + 1, 1);
    const cells = Array.from({ length: 42 }, (_, k) => addDays(from, k));
    const rows = cells[35].getMonth() !== first.getMonth() ? 5 : 6;
    return html`<div class="mini-cal"><div class="mc-head"><b>${first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</b>
      ${nav ? raw(html`<span><a class="mc-nav" href="#calendar?view=month&date=${ymd(prev)}" aria-label="Previous month">‹</a><a class="mc-nav" href="#calendar?view=month&date=${ymd(next)}" aria-label="Next month">›</a></span>`) : ''}</div>
      <div class="mc-grid" role="grid">${['S', 'M', 'T', 'W', 'T', 'F', 'S'].map(d => raw(html`<span class="mc-dow" aria-hidden="true">${d}</span>`))}
      ${cells.slice(0, rows * 7).map(d => {
        const n = evs.filter(e => !e.off && sameDay(e.start, d)).length;
        const cls = [d.getMonth() !== first.getMonth() ? 'out' : '', sameDay(d, today) ? 'today' : '', selected && sameDay(d, selected) ? 'sel' : '', n ? 'has' : ''].join(' ');
        return raw(html`<a class="mc-day ${cls}" href="#calendar?view=day&date=${ymd(d)}" aria-label="${d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}${n ? `, ${n} interview${n > 1 ? 's' : ''}` : ''}">${d.getDate()}</a>`);
      })}</div></div>`;
  }
  const ivLine = e => html`<li><button type="button" class="iv-line ev-${MODE_KEY[e.mode]}" data-ev="${e.id}"><span class="iv-date"><b>${e.start.getDate()}</b>${e.start.toLocaleDateString(undefined, { month: 'short' })}</span>
    <span class="iv-text"><b>${e.jobTitle}</b><small>${e.start.toLocaleDateString(undefined, { weekday: 'short' })} ${timeOf(e.start)} · ${MODE[e.mode]} ${ivWho(e)}</small></span>${raw(statusBadge(e.status))}</button></li>`;

  /** Download an interview as a calendar file (.ics) for Google, Outlook or Apple calendars. */
  function downloadIcs(i) {
    const f = d => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const t = s => String(s || '').replace(/[\\;,]/g, m => `\\${m}`).replace(/\r?\n/g, '\\n');
    const s = new Date(i.scheduledAt), e = new Date(s.getTime() + i.durationMinutes * 60000);
    const where = i.mode === 'video' ? (i.meetingLink || 'Video call') : i.mode === 'phone' ? 'Phone call' : (i.locationText || 'In person');
    const body = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//SkiledJob//Interviews//EN', 'BEGIN:VEVENT', `UID:${i.id}@skiledjob.com`, `DTSTAMP:${f(new Date())}`,
      `DTSTART:${f(s)}`, `DTEND:${f(e)}`, `SUMMARY:${t(`Interview: ${i.jobTitle}${i.otherName ? ` with ${i.otherName}` : ''}`)}`, `LOCATION:${t(where)}`,
      `DESCRIPTION:${t(i.details || '')}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([body], { type: 'text/calendar' })), download: 'interview.ics' });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  /** One interview: details and the same actions as the Interviews list. */
  function interviewEventDlg(i, after) {
    const isEmp = user.role === 'employer';
    const acts = isEmp ? empInterviewActions(i) : cgInterviewActions(i);
    openDlg(html`<div class="ev-dlg"><h2>${i.jobTitle}</h2><p class="meta">${raw(statusBadge(i.status))} ${MODE[i.mode]} interview ${ivWho(i)}</p>
      <dl class="ea-facts"><div><dt>When</dt><dd>${new Date(i.scheduledAt).toLocaleString(undefined, { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</dd></div>
        <div><dt>How long</dt><dd>${i.durationMinutes} minutes</dd></div>
        ${i.mode === 'video' && i.meetingLink ? raw(html`<div class="wide"><dt>Meeting link</dt><dd><a href="${i.meetingLink}" target="_blank" rel="noopener nofollow">Join the video call</a></dd></div>`) : ''}
        ${i.mode === 'in_person' && i.locationText ? raw(html`<div class="wide"><dt>Where</dt><dd>${i.locationText}</dd></div>`) : ''}
        ${i.details ? raw(html`<div class="wide"><dt>Details</dt><dd>${i.details}</dd></div>`) : ''}
        ${i.proposedAt ? raw(html`<div class="wide"><dt>Suggested new time</dt><dd>${dateTime(i.proposedAt)}</dd></div>`) : ''}</dl>
      <div class="ractions">${raw(acts)}</div>
      <div class="dlg-actions"><button type="button" class="btn line" id="ev-ics">Add to my calendar</button>${isEmp && i.applicationId ? raw('<button type="button" class="btn line" id="ev-app">View application</button>') : ''}<button type="button" class="btn main" data-close>Close</button></div></div>`);
    $('#ev-ics', dlg).onclick = () => downloadIcs(i);
    const appBtn = $('#ev-app', dlg); if (appBtn) appBtn.onclick = () => { dlg.close(); employerApplicationDlg(i.applicationId, after); };
    wire(dlg, interviewHandlers(() => { if (dlg.open) dlg.close(); after(); }));
  }

  /** Lay out a day's timed events side by side when they overlap. */
  function lanes(evs) {
    const out = [], ends = [];
    for (const e of evs) {
      let k = ends.findIndex(t => t <= e.start); if (k < 0) { k = ends.length; ends.push(0); }
      ends[k] = e.end; out.push({ e, lane: k });
    }
    return out.map(o => ({ ...o, of: ends.length }));
  }

  const OVERVIEW_TILE = (label, value, sub, href, icon) => html`<a class="ov-tile" href="${href}"><span class="ov-ico">${raw(navIcon(icon))}</span><span class="ov-num">${value}</span><span class="ov-lab">${label}</span>${sub ? raw(html`<small>${sub}</small>`) : ''}</a>`;
  const card = (title, body, more = '') => html`<section class="ov-card"><div class="ov-card-head"><h3>${title}</h3>${raw(more)}</div>${raw(body)}</section>`;

  Object.assign(COMMON, {
    async overview() {
      return user.role === 'employer' ? employerOverview() : seekerOverview();
    },

    // ---------- Calendar: interviews by month, week or day ----------
    async calendar(q) {
      // The interviews are loaded once and re-used while moving around the calendar; changing an interview loads them again.
      if (!ivCache || Date.now() - ivCache.at > 60000) {
        const [iv, feed] = await Promise.all([api.get('/api/interviews'), api.get('/api/calendar/feed').catch(() => null)]);
        ivCache = { at: Date.now(), results: iv.results, feed };
      }
      const { results } = ivCache;
      const view = ['month', 'week', 'day', 'list'].includes(q.get('view')) ? q.get('view') : 'week';   // every user, on every screen, starts in Week
      const at = fromYmd(q.get('date')) || startOfDay(new Date());
      const showOff = q.get('all') === '1';
      // The member's own calendar, for the month shown and a week either side (fetched again every 5 minutes).
      const winFrom = addDays(new Date(at.getFullYear(), at.getMonth(), 1), -7), winTo = addDays(winFrom, 52);
      if (!extCache || extCache.key !== ymd(winFrom) || Date.now() - extCache.at > 300000) {
        const data = await api.get('/api/calendar/external?' + new URLSearchParams({ from: winFrom.toISOString(), to: winTo.toISOString() })).catch(() => ({ connected: false }));
        extCache = { key: ymd(winFrom), at: Date.now(), data };
      }
      const ext = extEvents(extCache.data);
      const all = ivEvents(results), evs = [...all.filter(e => showOff || !e.off), ...ext].sort((a, b) => a.start - b.start);
      const link = (v, d, extra = {}) => '#calendar?' + new URLSearchParams({ view: v, date: ymd(d), ...(showOff ? { all: '1' } : {}), ...extra });
      const step = { month: d => new Date(d.getFullYear(), d.getMonth() + 1, 1), week: d => addDays(d, 7), day: d => addDays(d, 1), list: d => new Date(d.getFullYear(), d.getMonth() + 1, 1) }[view];
      const back = { month: d => new Date(d.getFullYear(), d.getMonth() - 1, 1), week: d => addDays(d, -7), day: d => addDays(d, -1), list: d => new Date(d.getFullYear(), d.getMonth() - 1, 1) }[view];
      const wk = startOfWeek(at);
      const title = view === 'day' ? at.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
        : view === 'week' ? `${wk.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – ${addDays(wk, 6).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`
          : at.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
      const chip = e => e.external ? html`<button type="button" class="ev ev-ext" data-ev="${e.id}" title="${e.title} · ${extWhen(e)} (your calendar)"><b>${e.allDay ? 'All day' : timeOf(e.start)}</b> ${e.title}</button>`
        : html`<button type="button" class="ev ev-${MODE_KEY[e.mode]} st-${e.status}" data-ev="${e.id}" title="${e.jobTitle} · ${timeOf(e.start)}"><b>${timeOf(e.start)}</b> ${e.otherName || e.jobTitle}</button>`;

      let grid;
      if (view === 'month') {
        const first = new Date(at.getFullYear(), at.getMonth(), 1), from = startOfWeek(first);
        const days = Array.from({ length: 42 }, (_, k) => addDays(from, k));
        const rows = days[35].getMonth() !== first.getMonth() ? 5 : 6;
        grid = html`<div class="cal-month" style="--rows:${rows}"><div class="cal-dows">${[0, 1, 2, 3, 4, 5, 6].map(k => raw(html`<span>${addDays(from, k).toLocaleDateString(undefined, { weekday: 'short' })}</span>`))}</div>
          <div class="cal-cells">${days.slice(0, rows * 7).map(d => {
            const mine = evs.filter(e => sameDay(e.start, d));
            return raw(html`<div class="cal-cell ${d.getMonth() !== first.getMonth() ? 'out' : ''} ${sameDay(d, new Date()) ? 'today' : ''}"><a class="cal-dnum" href="${link('day', d)}" aria-label="${d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}">${d.getDate()}</a>
              ${mine.slice(0, 3).map(e => raw(chip(e)))}${mine.length > 3 ? raw(html`<a class="ev-more" href="${link('day', d)}">+${mine.length - 3} more</a>`) : ''}</div>`);
          })}</div></div>`;
      } else if (view === 'list') {
        const month = evs.filter(e => e.start.getMonth() === at.getMonth() && e.start.getFullYear() === at.getFullYear());
        const byDay = [...new Set(month.map(e => ymd(e.start)))];
        grid = byDay.length ? html`<div class="cal-list">${byDay.map(k => raw(html`<h4>${fromYmd(k).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</h4><ul class="iv-lines">${month.filter(e => ymd(e.start) === k).map(e => raw(e.external ? extLine(e) : ivLine(e)))}</ul>`))}</div>`
          : empty(ext.length || extCache.data?.connected ? 'Nothing this month.' : 'No interviews this month.');
      } else {
        const cols = view === 'week' ? Array.from({ length: 7 }, (_, k) => addDays(wk, k)) : [at];
        const shown = evs.filter(e => !e.allDay && cols.some(c => sameDay(c, e.start)));
        // All-day events from the member's own calendar: a row above the hours.
        const dayLong = evs.filter(e => e.allDay && cols.some(c => c >= startOfDay(e.start) && c < (e.end > e.start ? e.end : addDays(e.start, 1))));
        const h0 = Math.min(8, ...shown.map(e => e.start.getHours())), h1 = Math.max(19, ...shown.map(e => e.end.getHours() + (e.end.getMinutes() ? 1 : 0)));
        const HOUR = 52;
        grid = html`<div class="cal-time ${view}" style="--cols:${cols.length};--hour:${HOUR}px"><div class="ct-head"><span></span>${cols.map(c => raw(html`<a href="${link('day', c)}" class="${sameDay(c, new Date()) ? 'today' : ''}"><small>${c.toLocaleDateString(undefined, { weekday: 'short' })}</small><b>${c.getDate()}</b></a>`))}</div>
          <div class="ct-body" style="height:${(h1 - h0) * HOUR}px"><div class="ct-hours">${Array.from({ length: h1 - h0 }, (_, k) => raw(html`<span style="top:${k * HOUR}px">${new Date(2000, 0, 1, h0 + k).toLocaleTimeString(undefined, { hour: 'numeric' })}</span>`))}</div>
          ${cols.map(c => raw(html`<div class="ct-col">${lanes(shown.filter(e => sameDay(c, e.start))).map(({ e, lane, of }) => {
            const top = ((e.start.getHours() - h0) * 60 + e.start.getMinutes()) / 60 * HOUR, hgt = Math.max(22, e.durationMinutes / 60 * HOUR - 2);
            return raw(html`<button type="button" class="ev block ev-${MODE_KEY[e.mode]} st-${e.status}" data-ev="${e.id}" style="top:${top}px;height:${hgt}px;left:calc(${lane} * 100% / ${of});width:calc(100% / ${of} - 4px)"><b>${timeOf(e.start)}</b><span>${e.jobTitle}</span><small>${MODE[e.mode]} ${ivWho(e)}</small></button>`);
          })}</div>`))}</div></div>`;
        if (dayLong.length) grid = html`<div class="cal-allday"><span class="muted">All day</span>${dayLong.map(e => raw(chip(e)))}</div>` + grid;
      }

      const up = upcomingIv(all);
      const kinds = [['phone', 'Phone'], ['video', 'Video'], ['in_person', 'In person']];
      main.innerHTML = h2('Calendar', `<a class="btn line sm" href="#interviews">List of interviews</a>`) +
        html`<p class="lede-s">${user.role === 'employer' ? 'Every interview you have set up with candidates.' : 'Every interview employers have invited you to.'} Times are shown in your own time zone. Open an interview to answer, reschedule or add it to your phone's calendar.</p>
        <div class="cal-wrap"><aside class="cal-side">${raw(miniMonth(at, all, { selected: at }))}
          <div class="cal-key"><h4>Interview types</h4><ul>${kinds.map(([k, l]) => raw(html`<li><span class="key ev-${MODE_KEY[k]}" aria-hidden="true"></span>${l}<b>${up.filter(e => e.mode === k).length}</b></li>`))}</ul>
            <p class="hint">Dashed: waiting for an answer. Numbers are upcoming interviews.</p></div>
          <div class="cal-up"><h4>Coming up</h4>${up.length ? raw(html`<ul class="iv-lines">${up.slice(0, 5).map(e => raw(ivLine(e)))}</ul>`) : raw('<p class="muted">No interviews coming up.</p>')}</div>
          <div class="cal-feed cal-ext" id="cal-ext">${raw(extBox(extCache.data))}</div>
          <div class="cal-feed" id="cal-feed">${raw(calFeedBox(ivCache.feed))}</div></aside>
        <section class="cal-main"><div class="cal-bar"><a class="btn line sm" href="${link(view, startOfDay(new Date()))}">Today</a>
          <a class="cal-arrow" href="${link(view, back(at))}" aria-label="Earlier">‹</a><a class="cal-arrow" href="${link(view, step(at))}" aria-label="Later">›</a>
          <h3>${title}</h3>
          <label class="check cal-off"><input type="checkbox" id="cal-all" ${showOff ? raw('checked') : ''}> Show cancelled and declined</label>
          <nav class="seg" aria-label="Calendar view">${[['day', 'Day'], ['week', 'Week'], ['month', 'Month'], ['list', 'List']].map(([v, l]) => raw(html`<a href="${link(v, at)}" ${v === view ? raw('aria-current="true"') : ''}>${l}</a>`))}</nav></div>
          ${raw(grid)}</section></div>`;
      wireCalFeed($('#cal-feed'), ivCache.feed);
      wireExt($('#cal-ext'), extCache.data);
      $('#cal-all').addEventListener('change', e => { location.hash = '#calendar?' + new URLSearchParams({ view, date: ymd(at), ...(e.target.checked ? { all: '1' } : {}) }); });
      $$('[data-ev]', main).forEach(b => b.addEventListener('click', () => b.dataset.ev.startsWith('x') ? extDlg(ext.find(e => e.id === b.dataset.ev))
        : interviewEventDlg(all.find(e => e.id === b.dataset.ev), () => { ivCache = null; route(); })));
    },
  });

  async function seekerOverview() {
    const [apps, ivs, saved, prof, recs, inv] = await Promise.all([
      api.get('/api/caregiver/applications'), api.get('/api/interviews'), api.get('/api/caregiver/saved-jobs'), api.get('/api/caregiver/profile'),
      api.get('/api/caregiver/recommended-jobs?' + new URLSearchParams({ pageSize: 6, special: '1', allCategories: 'true' })).catch(() => null),
      api.get('/api/caregiver/invitations').catch(() => ({ results: [] }))]);
    const p = prof.profile, evs = ivEvents(ivs.results), up = upcomingIv(evs);
    const active = apps.results.filter(a => a.status !== 'withdrawn');
    const moving = active.filter(a => !['accepted', 'rejected'].includes(a.status));
    const openInv = inv.results.filter(i => ['sent', 'viewed'].includes(i.status));
    const resumes = p.documents.filter(d => d.kind === 'resume');
    // What the profile still needs (the same things employers look at and matching uses).
    const steps = [
      [!!p.photoUrl, 'Add a profile photo'], [!!p.headline, 'Write a headline'], [!!p.intro, 'Write a short introduction'], [!!p.location, 'Add your ZIP code'],
      [(p.jobCategories || []).length + p.careCategories.length > 0, 'Choose the jobs you want'], [p.skills.length > 0, 'Add your skills'],
      [!!(p.availability && Object.values(p.availability).some(v => v?.length)), 'Set your weekly availability'], [resumes.length > 0 || !!p.resumeUrl, 'Add your resume'],
      [p.employment.length > 0 || !!p.experienceText, 'Add your work experience'],
    ];
    const done = steps.filter(s => s[0]).length, pctDone = Math.round(done / steps.length * 100);
    const feed = recs && !recs.needsLocation ? recs.results.slice(0, 5) : [];
    const intro = await CJB.introBanner('caregiver');
    main.innerHTML = html`<div class="ov"><div class="ov-hello"><h1>Welcome back, ${user.firstName}</h1><p>Your job search at a glance: applications, interviews and saved jobs.</p></div>${raw(intro)}
      <div class="ov-tiles">
        ${raw(OVERVIEW_TILE('Applications', active.length, moving.length ? `${moving.length} in progress` : 'Apply with Easy Apply', '#applications', 'applications'))}
        ${raw(OVERVIEW_TILE('Upcoming interviews', up.length, up[0] ? `Next: ${up[0].start.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${timeOf(up[0].start)}` : 'None scheduled', '#calendar', 'interviews'))}
        ${raw(OVERVIEW_TILE('Invitations', openInv.length, openInv.length ? 'Waiting for your answer' : 'From employers', '#invitations', 'invitations'))}
        ${raw(OVERVIEW_TILE('Saved jobs', saved.results.length, saved.results.filter(j => j.open).length + ' still open', '#saved', 'saved'))}
      </div>
      <div class="ov-grid">
        <div class="ov-col wide">
          ${raw(card('Jobs for you', feed.length ? html`<ul class="ov-feed">${feed.map(j => raw(html`<li><a href="/job?id=${j.id}"><span class="ov-logo" aria-hidden="true">${(j.employer?.name || j.title || '?').trim()[0].toUpperCase()}</span>
            <span class="ov-ft"><b>${j.title}</b><small>${j.employer?.name || ''}${j.location ? ` · ${j.location.city}, ${j.location.state}` : ''}${j.distanceMiles != null ? ` · ${miles(j.distanceMiles)}` : ''}</small></span>
            <span class="ov-fr">${raw(CJB.kindBadge(j))}<small>${pay(j.pay)}</small></span></a></li>`))}</ul>`
            : recs?.needsLocation ? empty('Add your ZIP code to see jobs near you.', '<a class="btn main sm" href="#profile">Add my ZIP code</a>') : empty('No jobs near you yet.'),
            '<a class="more-link" href="#home">See all jobs</a>'))}
          ${raw(card('Recent applications', active.length ? html`<ul class="ov-apps">${active.slice(0, 4).map(a => raw(html`<li><a href="#applications?id=${a.id}"><span class="ov-ft"><b>${a.job.title}</b><small>${a.job.employer.name} · applied ${date(a.appliedAt)}</small></span>${raw(statusBadge(a.status))}</a>${raw(appSteps(a.status))}</li>`))}</ul>`
            : empty("You haven't applied to any jobs yet.", '<a class="btn main sm" href="#home">Find jobs</a>'), '<a class="more-link" href="#applications">All applications</a>'))}
          ${raw(card('Saved jobs', saved.results.length ? html`<ul class="ov-feed">${saved.results.slice(0, 3).map(j => raw(html`<li><a href="/job?id=${j.id}"><span class="ov-logo" aria-hidden="true">${(j.employer?.name || j.title || '?').trim()[0].toUpperCase()}</span>
            <span class="ov-ft"><b>${j.title}</b><small>${j.employer?.name || ''}${j.location ? ` · ${j.location.city}, ${j.location.state}` : ''}</small></span>
            <span class="ov-fr"><span class="badge ${j.open ? 'ok' : ''}">${j.open ? 'Open' : 'Closed'}</span><small>${pay(j.pay)}</small></span></a></li>`))}</ul>`
            : empty('No saved jobs yet. Tap the bookmark on a job to keep it here.', '<a class="btn main sm" href="#home">Find jobs</a>'), '<a class="more-link" href="#saved">All saved jobs</a>'))}
        </div>
        <div class="ov-col">
          ${raw(card('Interview calendar', miniMonth(new Date(), evs) + (up.length ? html`<ul class="iv-lines">${up.slice(0, 3).map(e => raw(ivLine(e)))}</ul>` : '<p class="muted">No interviews coming up.</p>'), '<a class="more-link" href="#calendar">Open calendar</a>'))}
          ${raw(card('Your resume', html`${resumes.length ? raw(html`<ul class="ov-docs">${resumes.map(d => raw(html`<li><a href="${d.url}"><span class="doc-ico" aria-hidden="true">PDF</span><span class="ov-ft"><b>${d.name}</b><small>Uploaded ${date(d.createdAt)}</small></span></a></li>`))}</ul>`)
            : p.resumeUrl ? raw(html`<p class="meta">Your resume link is saved. <a href="${p.resumeUrl}" target="_blank" rel="noopener noreferrer">Open it</a></p>`) : raw('<p class="meta">Upload your resume once and choose it when you apply with Easy Apply.</p>')}
            <label class="ov-upload"><input type="file" id="ov-cv" accept="application/pdf"><span>${resumes.length ? 'Upload another PDF' : 'Upload your resume (PDF)'}</span><small>Up to 8 MB</small></label>`))}
          ${raw(card('Profile strength', html`<div class="ov-meter" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pctDone}" aria-label="Profile ${pctDone}% complete"><span style="width:${pctDone}%"></span></div>
            <p class="meta"><b>${pctDone}%</b> complete · ${done} of ${steps.length} steps</p>
            ${done < steps.length ? raw(html`<ul class="ov-todo">${steps.filter(s => !s[0]).slice(0, 4).map(s => raw(html`<li><a href="#profile">${s[1]}</a></li>`))}</ul>`) : raw('<p class="meta">Your profile is complete. Employers see everything they need.</p>')}`,
            '<a class="more-link" href="#profile">Edit profile</a>'))}
          ${raw(card('Invite friends', '<p class="meta">Know someone looking for work? Share your personal link.</p>', '<a class="more-link" href="#refer">Invite</a>'))}
        </div>
      </div></div>`;
    $('#ov-cv').addEventListener('change', async e => {
      const file = e.target.files[0]; if (!file) return;
      // Uploaded: open the profile, which fills in its empty parts from the resume for the person to check.
      try { const { document: d } = await api.upload('/api/caregiver/documents?kind=resume', file); toast('Resume uploaded.'); location.hash = `#profile?fill=${d.id}`; } catch (err) { toast(err.message); e.target.value = ''; }
    });
    $$('[data-ev]', main).forEach(b => b.addEventListener('click', () => interviewEventDlg(evs.find(e => e.id === b.dataset.ev), route)));
  }

  async function employerOverview() {
    const [an, ivs, apps] = await Promise.all([api.get('/api/employer/analytics?days=30'), api.get('/api/interviews'), api.get('/api/employer/applications')]);
    const evs = ivEvents(ivs.results), up = upcomingIv(evs);
    const fresh = apps.results.filter(a => a.status === 'submitted');
    const max = Math.max(1, ...an.funnel.map(f => f.n));
    const intro = await CJB.introBanner('employer');
    main.innerHTML = html`<div class="ov">${raw(intro)}
      <div class="ov-tiles">
        ${raw(OVERVIEW_TILE('Active jobs', an.jobs.active, `${an.jobs.posted} posted in 30 days`, '#jobs', 'jobs'))}
        ${raw(OVERVIEW_TILE('New applications', fresh.length, `${an.applications.total} in the last 30 days`, '#applications?status=submitted', 'applications'))}
        ${raw(OVERVIEW_TILE('Upcoming interviews', up.length, up[0] ? `Next: ${up[0].start.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${timeOf(up[0].start)}` : 'None scheduled', '#calendar', 'interviews'))}
        ${raw(OVERVIEW_TILE('Hires', an.hires.total, 'In the last 30 days', '#analytics', 'analytics'))}
      </div>
      <div class="ov-grid">
        <div class="ov-col wide">
          ${raw(card('Latest applications', apps.results.length ? html`<ul class="ov-apps">${apps.results.slice(0, 6).map(a => raw(html`<li><button type="button" class="ov-row" data-view="${a.id}">${a.caregiver.photoUrl ? raw(html`<img class="avatar" src="${a.caregiver.photoUrl}" alt="">`) : raw(html`<span class="ov-logo" aria-hidden="true">${(a.caregiver.name || '?')[0]}</span>`)}
            <span class="ov-ft"><b>${a.caregiver.name}</b><small>${a.job.title} · ${ago(a.appliedAt)}${a.hasResume ? ' · resume' : ''}</small></span>${raw(statusBadge(a.status))}</button></li>`))}</ul>`
            : empty('No applications yet.', '<a class="btn main sm" href="#recommended">Invite candidates</a>'), '<a class="more-link" href="#applications">All applications</a>'))}
          ${raw(card('Your jobs', an.perJob.length ? html`<table class="ov-table"><thead><tr><th>Job</th><th>Views</th><th>Applied</th><th>Interviews</th><th>Hired</th></tr></thead><tbody>${an.perJob.slice(0, 6).map(j => raw(html`<tr><td><a href="/job?id=${j.id}">${j.title}</a> ${raw(statusBadge(j.status))}</td><td>${j.views}</td><td>${j.applications}</td><td>${j.interviews}</td><td>${j.hired}</td></tr>`))}</tbody></table><p class="hint">Last 30 days.</p>`
            : empty('You have no open jobs.', '<a class="btn main sm" href="#post">Post a job</a>'), '<a class="more-link" href="#post">Post a job</a>'))}
        </div>
        <div class="ov-col">
          ${raw(card('Interview calendar', miniMonth(new Date(), evs) + (up.length ? html`<ul class="iv-lines">${up.slice(0, 3).map(e => raw(ivLine(e)))}</ul>` : '<p class="muted">No interviews coming up.</p>'), '<a class="more-link" href="#calendar">Open calendar</a>'))}
          ${raw(card('Hiring funnel', html`<ul class="fun">${an.funnel.map(f => raw(html`<li><span class="fun-l">${f.label}</span><span class="fun-bar"><span style="width:${Math.max(f.n ? 2 : 0, f.n / max * 100)}%"></span></span><b>${f.n}</b></li>`))}</ul><p class="hint">Applications in the last 30 days and how far they got.</p>`,
            '<a class="more-link" href="#analytics">Analytics</a>'))}
        </div>
      </div></div>`;
    wire(main, { '[data-view]': b => employerApplicationDlg(b.dataset.view, route) });
    $$('[data-ev]', main).forEach(b => b.addEventListener('click', () => interviewEventDlg(evs.find(e => e.id === b.dataset.ev), route)));
  }

  // ---------- Hiring analytics (employers) ----------
  const tip = (() => { let el; return { show(ev, text) { el ??= Object.assign(document.createElement('div'), { className: 'viz-tip', role: 'status' }); if (!el.isConnected) document.body.append(el); el.textContent = text; el.hidden = false; const r = el.getBoundingClientRect(); el.style.left = `${Math.min(innerWidth - r.width - 8, ev.clientX + 12)}px`; el.style.top = `${Math.max(8, ev.clientY - r.height - 12)}px`; }, hide() { if (el) el.hidden = true; } }; })();
  /** Applications and hires per day or week: grouped bars on one axis (both are counts). */
  function seriesChart(s) {
    const pts = s.points, W = 760, H = 240, L = 34, B = 26, T = 10, max = Math.max(1, ...pts.map(p => Math.max(p.applications, p.hires)));
    const nice = max <= 5 ? max : Math.ceil(max / 5) * 5, y = v => T + (H - T - B) * (1 - v / nice), gw = (W - L - 6) / pts.length, bw = Math.max(2, Math.min(16, gw / 2 - 3));
    const lab = d => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    const every = Math.ceil(pts.length / 8);
    const ticks = [...new Set([0, nice / 2, nice].map(Math.round))];
    const bar = (x, v, cls) => (v ? `<path class="${cls}" d="M${x},${y(0)}V${y(v) + 3}a3,3 0 0 1 3,-3h${bw - 6}a3,3 0 0 1 3,3V${y(0)}Z"/>` : '');
    return `<svg class="viz" viewBox="0 0 ${W} ${H}" role="img" aria-label="Applications and hires per ${s.unit}">
      ${ticks.map(t => `<line class="grid" x1="${L}" x2="${W}" y1="${y(t)}" y2="${y(t)}"/><text class="ax" x="${L - 6}" y="${y(t) + 4}" text-anchor="end">${t}</text>`).join('')}
      ${pts.map((p, k) => { const x = L + k * gw + gw / 2; return `<g class="grp" data-tip="${esc(`${s.unit === 'week' ? 'Week of ' : ''}${lab(p.start)}: ${p.applications} applications, ${p.hires} hires`)}">
        <rect class="hit" x="${L + k * gw}" y="${T}" width="${gw}" height="${H - T - B}"/>${bar(x - bw - 1, p.applications, 's1')}${bar(x + 1, p.hires, 's2')}
        ${k % every === 0 ? `<text class="ax" x="${x}" y="${H - 8}" text-anchor="middle">${lab(p.start)}</text>` : ''}</g>`; }).join('')}
      <line class="base" x1="${L}" x2="${W}" y1="${y(0)}" y2="${y(0)}"/></svg>`;
  }
  const hbars = (rows, total) => {
    const max = Math.max(1, ...rows.map(r => r.n));
    return html`<ul class="fun">${rows.map(r => raw(html`<li><span class="fun-l">${r.label}</span><span class="fun-bar" data-tip="${r.label}: ${r.n}${total ? ` (${total ? Math.round(r.n / total * 100) : 0}% of applications)` : ''}"><span style="width:${Math.max(r.n ? 2 : 0, r.n / max * 100)}%"></span></span><b>${r.n}</b></li>`))}</ul>`;
  };

  Object.assign(COMMON, { analytics: q => analyticsSection(q) });
  async function analyticsSection(q) {
    const days = ['7', '30', '90', '365'].includes(q.get('days')) ? q.get('days') : '30', jobId = q.get('job') || '';
    const p = new URLSearchParams({ days }); if (jobId) p.set('jobId', jobId);
    const [d, jobs] = await Promise.all([api.get(`/api/employer/analytics?${p}`), jobOptions(() => true)]);
    const dd = v => { if (v == null) return '–'; if (v < 1) { const h = Math.round(v * 24); return h < 1 ? 'Under 1 hour' : `${h} ${h === 1 ? 'hour' : 'hours'}`; } const n = Math.round(v * 10) / 10; return `${n} ${n === 1 ? 'day' : 'days'}`; }, pc = v => (v == null ? '–' : `${v}%`);
    const tile = (label, value, sub) => html`<div class="ov-tile static"><span class="ov-num">${value}</span><span class="ov-lab">${label}</span>${sub ? raw(html`<small>${sub}</small>`) : ''}</div>`;
    const periodName = { 7: 'last 7 days', 30: 'last 30 days', 90: 'last 90 days', 365: 'last 12 months' }[days];
    main.innerHTML = h2('Hiring analytics') + html`<form class="filters-row" id="anf">
        <label>Period ${raw(select('days', [['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days'], ['365', 'Last 12 months']], days))}</label>
        <label>Job ${raw(select('job', [['', 'All jobs'], ...jobs.map(j => [j.id, j.title])], jobId))}</label></form>
      <p class="lede-s">Your own jobs posted on SkiledJob, ${periodName}. Views count each signed-in person once a day; your own visits are not counted.</p>
      <div class="ov-tiles six">
        ${raw(tile('Job views', d.views.total, `${d.views.people} different people`))}
        ${raw(tile('Applications', d.applications.total, `${pc(d.conversion.viewToApply)} of views`))}
        ${raw(tile('Interviews', d.interviews.n, `${d.interviews.confirmed} confirmed`))}
        ${raw(tile('Hires', d.hires.total, `${pc(d.conversion.applyToHire)} of applications`))}
        ${raw(tile('Time to hire', dd(d.hires.medianDaysToHire), 'Median, application to hire'))}
        ${raw(tile('First reply', dd(d.medianDaysToFirstResponse), 'Median time to move an application'))}
      </div>
      <div class="ov-grid an">
        <div class="ov-col wide">
          ${raw(card(`Applications and hires per ${d.series.unit}`, html`<div class="viz-legend"><span><i class="sw s1"></i>Applications</span><span><i class="sw s2"></i>Hires</span></div>${raw(seriesChart(d.series))}
            <details class="viz-table"><summary>Show as a table</summary><table class="ov-table"><thead><tr><th>${d.series.unit === 'week' ? 'Week of' : 'Day'}</th><th>Applications</th><th>Hires</th></tr></thead><tbody>${d.series.points.map(x => raw(html`<tr><td>${date(x.start)}</td><td>${x.applications}</td><td>${x.hires}</td></tr>`))}</tbody></table></details>`))}
          ${raw(card('Each job', d.perJob.length ? html`<div class="table-scroll"><table class="ov-table"><thead><tr><th>Job</th><th>Status</th><th>Views</th><th>Applied</th><th>Shortlisted</th><th>Interview</th><th>Hired</th><th>Hire rate</th></tr></thead>
            <tbody>${d.perJob.map(j => raw(html`<tr><td><a href="#analytics?${new URLSearchParams({ days, job: j.id })}">${j.title}</a></td><td>${raw(statusBadge(j.status))}</td><td>${j.views}</td><td>${j.applications}</td><td>${j.shortlisted}</td><td>${j.interviews}</td><td>${j.hired}</td><td>${pc(j.conversion)}</td></tr>`))}</tbody></table></div>`
            : empty('No jobs in this period.', '<a class="btn main sm" href="#post">Post a job</a>')))}
        </div>
        <div class="ov-col">
          ${raw(card('Hiring funnel', hbars(d.funnel, d.applications.total) + html`<p class="hint">How far this period's applications got. ${d.applications.rejected} not selected, ${d.applications.withdrawn} withdrawn, ${d.applications.open} still waiting.</p>`))}
          ${raw(card('Where applicants came from', hbars(d.sources, d.applications.total) + html`<p class="hint">Invitations sent: ${d.invitations.sent}, accepted: ${d.invitations.accepted}. ${d.referredApplicants} ${d.referredApplicants === 1 ? 'applicant' : 'applicants'} joined SkiledJob through a friend's invitation.</p>`))}
        </div>
      </div>`;
    $('#anf').addEventListener('change', e => { const f = e.currentTarget, n = new URLSearchParams({ days: f.elements.days.value }); if (f.elements.job.value) n.set('job', f.elements.job.value); location.hash = `analytics?${n}`; });
    $$('[data-tip]', main).forEach(g => { g.addEventListener('mousemove', ev => tip.show(ev, g.dataset.tip)); g.addEventListener('mouseleave', tip.hide); });
  }

  // =====================================================================
  // Caregiver sections
  // =====================================================================
  const jobItem = (j, extra = '') => html`<article class="item"><div class="rhead"><h3><a href="/job?id=${j.id}">${j.title}</a></h3>${raw(matchPill(j.match))}</div>
    <p class="meta">${raw(CJB.kindBadge(j))} ${j.employer.name}${j.employer.verified ? raw(' <span class="tick">Verified</span>') : ''} · ${CJB.catLabel(j)} · ${CJB.empLabel(j.employmentType)}</p>
    <p class="meta"><b>${pay(j.pay)}</b> · ${j.location ? `${j.location.city}, ${j.location.state}` : ''}${j.distanceMiles != null ? ` · ${miles(j.distanceMiles)}` : ''}</p>
    <p class="meta">${j.sourceType === 'aggregated' && !(j.schedule && Object.keys(j.schedule).length) ? 'Schedule: see the listing' : `Schedule: ${availabilityText(j.schedule)}`}${j.startDate ? ` · Starts ${date(j.startDate)}` : ''}</p>${raw(matchWhy(j.match))}<div class="ractions">${raw(extra)}</div></article>`;

  // ---------- Look of the job seeker's account: layout and colour theme, chosen by the job seeker ----------
  const LAYOUTS = [['map', 'Map and list'], ['cards', 'Cards'], ['list', 'Compact list']];
  const THEMES = [['classic', 'Classic', '#138662', '#D98B3A'], ['lavender', 'Lavender', '#48F4BE', '#F5A524'], ['midnight', 'Midnight', '#0D372A', '#FF6B1A'], ['forest', 'Forest', '#0B3729', '#F5A623']];
  const lookKey = () => 'sj_look_' + (user?.id || '');
  const getLook = () => { try { return { layout: 'map', theme: 'classic', ...JSON.parse(localStorage.getItem(lookKey()) || '{}') }; } catch { return { layout: 'map', theme: 'classic' }; } };
  const setLook = v => { try { localStorage.setItem(lookKey(), JSON.stringify({ ...getLook(), ...v })); } catch { /* private mode */ } applyLook(); };
  function applyLook() {
    const t = getLook().theme;
    document.body.dataset.theme = user?.role === 'caregiver' && THEMES.some(x => x[0] === t) ? t : 'classic';
  }
  const lookPanel = look => html`<details class="jb-look"><summary><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h10M4 18h7"/><circle cx="17" cy="12" r="2"/><circle cx="14" cy="18" r="2"/></svg>Change the look</summary>
    <div class="jb-look-in"><fieldset><legend>Layout</legend>${raw(LAYOUTS.map(([k, l]) => html`<label class="jb-opt"><input type="radio" name="jb-layout" value="${k}" ${look.layout === k ? raw('checked') : ''}> ${l}</label>`).join(''))}</fieldset>
    <fieldset><legend>Colours</legend>${raw(THEMES.map(([k, l, a, b]) => html`<label class="jb-opt"><input type="radio" name="jb-theme" value="${k}" ${look.theme === k ? raw('checked') : ''}><span class="sw" style="--a:${a};--b:${b}" aria-hidden="true"></span> ${l}</label>`).join(''))}</fieldset>
    <p class="hint">Saved on this device for your account.</p></div></details>`;

  // ---------- Job board ----------
  const BRIEF = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="8" width="16" height="11" rx="2"/><path d="M9 8V6.5A1.5 1.5 0 0 1 10.5 5h3A1.5 1.5 0 0 1 15 6.5V8M4 13h16"/></svg>';
  const QUICK = [
    ['', 'All jobs nearby', {}], ['entry', 'No experience needed', { experienceLevel: 'entry' }], ['week', 'Hiring this week', { postedWithin: '7' }],
    ['ft', 'Full-time', { employmentType: 'full_time' }], ['pt', 'Part-time', { employmentType: 'part_time' }],
    ['drive', 'Driving jobs', { jobCategory: 'transportation-delivery' }],
  ];
  const PAY = [['', 'Any pay'], ['20', 'Pay to $20/hr'], ['15', 'Pay to $15/hr'], ['unlisted', 'Pay not listed']];
  const jbPopup = p => CJB.jobPopup({ ...p.j, id: p.id }, lastOrigin);
  let lastOrigin = '';
  const jbRow = (j, extra) => html`<article class="jb-row" id="r-${j.id}" data-id="${j.id}"><span class="jb-row-ic">${raw(BRIEF)}</span>
    <div class="jb-row-main"><h3><a href="/job?id=${j.id}">${j.title}</a></h3><p class="meta">${j.sourceType === 'aggregated' ? raw(CJB.kindBadge(j) + ' ') : ''}${j.employer.name} · ${CJB.catLabel(j)}</p>
    <p class="jb-row-meta"><span>${j.location ? `${j.location.city}, ${j.location.state}` : ''}${j.distanceMiles != null ? ` · ${miles(j.distanceMiles)}` : ''}</span><span><b>${pay(j.pay)}</b></span><span>${EMPLOYMENT[j.employmentType] || ''}</span>${j.match ? raw(html`<span class="fit ${j.match.score >= 75 ? 'hi' : j.match.score >= 50 ? 'mid' : 'lo'}">${j.match.score}% fit</span>`) : ''}</p></div>
    <div class="ractions">${raw(extra)}</div></article>`;

  const CG = {
    /** Invite friends: the member's own link, share buttons, email invitations and real counts from the database. */
    async refer() {
      const d = await api.get('/api/caregiver/referrals');
      const enc = encodeURIComponent;
      const msg = `Hey! I found a great job platform where you can discover job opportunities, connect with employers, and find jobs near you. Join using my referral link: ${d.link}`;
      const share = [
        ['WhatsApp', `https://wa.me/?text=${enc(msg)}`, 'wa'], ['Text message', `sms:?&body=${enc(msg)}`, 'sms'],
        ['Facebook', `https://www.facebook.com/sharer/sharer.php?u=${enc(d.link)}`, 'fb'], ['LinkedIn', `https://www.linkedin.com/sharing/share-offsite/?url=${enc(d.link)}`, 'li'],
        ['Your email app', `mailto:?subject=${enc('Join me on SkiledJob')}&body=${enc(msg)}`, 'mail'],
      ];
      const QUAL = { registered: 'creates a job seeker account with your link', profile_completed: 'creates a job seeker account with your link and completes their profile (skills, weekly availability and ZIP code)', applied: 'creates a job seeker account with your link and applies to a job on SkiledJob' };
      const P = d.program, s = d.stats;
      const STATUS_TXT = { registered: 'Registered', profile_completed: 'Profile completed', qualified: 'Qualified referral', rejected: 'Not counted' };
      const ACTIVITY = { registered: 'Created an account', profile_completed: 'Completed their profile', applied: 'Applied to a job' };
      const steps = r => html`<ol class="ref-steps" aria-label="Progress: ${STATUS_TXT[r.status]}">${[['Registered', true], ['Profile', r.profileCompleted], ['Applied', r.applied], ['Qualified', r.qualified]]
        .map(([l, on]) => raw(html`<li class="${on ? 'on' : ''}">${l}</li>`))}</ol>`;
      const REWARD = { pending: 'Waiting for review', approved: 'Approved', rejected: 'Declined', expired: 'Expired' };
      const programBox = P.enabled ? html`<div class="card ref-program"><h3>Rewards</h3>
          <p><b>${P.rewardAmount.toLocaleString('en-US')} ${P.rewardType}</b> for each friend who ${QUAL[P.qualifyOn]}.${P.rewardNote ? ` ${P.rewardNote}` : ''}</p>
          <p class="hint">Our team checks every reward before it is approved. Up to ${P.maxRewardsPerUser} rewards per member${P.endsAt ? ` · for friends who join by ${date(P.endsAt)}` : ''}${P.rewardExpiresDays ? ` · rewards expire after ${P.rewardExpiresDays} days` : ''}. A click on your link alone doesn't count.${P.active ? '' : ' This campaign is not running right now.'}</p></div>`
        : html`<p class="note">Invite friends to help them find work near them. You'll see here who joined with your link and how far they've got.</p>`;
      main.innerHTML = h2('Invite friends') + html`<p class="lede-s">Share your personal link. When a friend creates a job seeker account with it, they appear below.</p>
        ${raw(programBox)}
        <div class="card ref-link"><h3>Your referral link</h3>
          <div class="ref-copy"><input class="field" id="ref-url" value="${d.link}" readonly aria-label="Your referral link"><button type="button" class="btn main" data-copy="link">Copy link</button></div>
          <p class="hint">Your code: <b>${d.code}</b></p>
          <div class="ref-share">${share.map(([l, u, k]) => raw(html`<a class="btn line sm ref-${k}" href="${u}" ${k === 'sms' || k === 'mail' ? '' : raw('target="_blank" rel="noopener"')}>${l}</a>`))}
            <button type="button" class="btn line sm" data-copy="msg">Copy invitation message</button>${navigator.share ? raw('<button type="button" class="btn line sm" data-native>More…</button>') : ''}</div>
        </div>
        <form class="card form-card" id="ref-inv" novalidate><h3>Invite by email</h3>
          <div class="ref-copy">${raw(field('email', "Friend's email", input('email', '', 'type="email" autocomplete="off" maxlength="200" placeholder="friend@example.com"')))}<button class="btn main">Send invitation</button></div>
          <p class="hint">We send one email from SkiledJob with your first name and link. Up to ${d.invitesPerDay} a day. If your friend already has an account, we don't email them.</p>
        </form>
        <div class="stats">
          <div class="stat"><b>${s.invited}</b><span>Friends invited by email</span></div>
          <div class="stat"><b>${s.registered}</b><span>Signed up with your link</span></div>
          <div class="stat"><b>${s.profileCompleted}</b><span>Completed their profile</span></div>
          <div class="stat"><b>${s.applications}</b><span>Job applications by friends</span></div>
          <div class="stat"><b>${s.qualified}</b><span>Qualified referrals</span></div>
          ${P.enabled || d.rewards.length ? raw(html`<div class="stat"><b>${s.points.approved.toLocaleString('en-US')}</b><span>Points approved${s.points.pending ? ` · ${s.points.pending.toLocaleString('en-US')} waiting` : ''}</span></div>`) : ''}
        </div>
        <section class="card form-card" id="ref-board"><h3>Leaderboard</h3><p class="loading">Loading...</p></section>
        <h3 class="list-head">Friends who joined</h3>` +
        (d.referrals.length ? html`<div class="table-wrap"><table class="table ref-table"><thead><tr><th scope="col">Friend</th><th scope="col">Invited</th><th scope="col">Signed up</th><th scope="col">Status</th><th scope="col">Progress</th><th scope="col">Latest activity</th></tr></thead><tbody>
          ${d.referrals.map(r => raw(html`<tr><td>${r.name}</td><td>${r.invitedAt ? date(r.invitedAt) : '—'}</td><td>${date(r.registeredAt)}</td><td><span class="badge ${r.status === 'qualified' ? 'ok' : ''}">${STATUS_TXT[r.status]}</span></td><td>${raw(steps(r))}</td><td>${ACTIVITY[r.latestActivity] || ''} · ${ago(r.latestAt)}</td></tr>`))}</tbody></table></div>`
          : empty('No friends have joined with your link yet. Share it above.')) +
        (d.invites.length ? html`<h3 class="list-head">Email invitations</h3><div class="table-wrap"><table class="table"><thead><tr><th scope="col">Sent to</th><th scope="col">Date</th><th scope="col">Status</th></tr></thead><tbody>
          ${d.invites.map(i => raw(html`<tr><td>${i.email}</td><td>${date(i.sentAt)}</td><td><span class="badge ${i.status === 'registered' ? 'ok' : ''}">${i.status === 'registered' ? 'Registered' : 'Invitation sent'}</span></td></tr>`))}</tbody></table></div>` : '') +
        (d.rewards.length ? html`<h3 class="list-head">Rewards</h3><div class="table-wrap"><table class="table"><thead><tr><th scope="col">For</th><th scope="col">Reward</th><th scope="col">Status</th><th scope="col">Date</th></tr></thead><tbody>
          ${d.rewards.map(w => raw(html`<tr><td>${w.friend}</td><td>${w.amount.toLocaleString('en-US')} ${w.type}</td><td><span class="badge ${w.status === 'approved' ? 'ok' : ''}">${REWARD[w.status]}</span>${w.note ? raw(html`<br><small>${w.note}</small>`) : ''}</td><td>${date(w.decidedAt || w.createdAt)}${w.status === 'approved' && w.expiresAt ? ` · expires ${date(w.expiresAt)}` : ''}</td></tr>`))}</tbody></table></div>` : '');
      const copy = async (text, done) => {
        try { await navigator.clipboard.writeText(text); toast(done); } catch { const el = $('#ref-url'); el.select(); toast('Press Ctrl+C (or Cmd+C) to copy.'); }
      };
      const board = async () => {
        const b = await api.get('/api/caregiver/referrals/leaderboard'), box = $('#ref-board'); if (!box) return;
        box.innerHTML = html`<h3>Leaderboard</h3><p class="hint">Members with the most qualified referrals. Only people who choose to appear are listed, by first name and last initial.</p>
          ${b.top.length ? raw(html`<ol class="board">${b.top.map(x => raw(html`<li class="${x.you ? 'you' : ''}"><span class="b-place">${x.place}</span><span class="b-name">${x.name}${x.you ? ' (you)' : ''}</span><b>${x.qualified}</b></li>`))}</ol>`) : raw('<p class="muted">Nobody is listed yet.</p>')}
          <p class="meta">${b.me.qualified ? `You have ${b.me.qualified} qualified ${b.me.qualified === 1 ? 'referral' : 'referrals'}${b.showMe && b.me.place ? `, place ${b.me.place}` : ''}.` : 'Your qualified referrals will count here.'}</p>
          <label class="check"><input type="checkbox" id="board-me" ${b.showMe ? raw('checked') : ''}> Show my name on the leaderboard</label>`;
        $('#board-me').addEventListener('change', async e => { try { await api.put('/api/caregiver/referrals/leaderboard', { show: e.target.checked }); toast(e.target.checked ? 'You are on the leaderboard.' : 'Your name is hidden.'); board(); } catch (err) { toast(err.message); } });
      };
      board().catch(() => $('#ref-board')?.remove());
      wire(main, {
        '[data-copy]': b => copy(b.dataset.copy === 'msg' ? msg : d.link, b.dataset.copy === 'msg' ? 'Invitation message copied.' : 'Link copied.'),
        '[data-native]': () => navigator.share({ title: 'Join me on SkiledJob', text: msg, url: d.link }).catch(() => {}),
      });
      CJB.onSubmit($('#ref-inv'), async f => {
        await api.post('/api/caregiver/referrals/invite', { email: f.elements.email.value.trim() });
        toast('Invitation sent.');
        CG.refer();
      });
    },
    /** Find jobs: every open job near the job seeker (posted here or found on other job sites), on a map. */
    async home(q) {
      const look = getLook(); applyLook();
      const quick = QUICK.find(x => x[0] === (q.get('quick') || '')) || QUICK[0];
      const qs = new URLSearchParams({ pageSize: 50, special: '1', allCategories: 'true' });
      for (const k of ['radius', 'q', 'jobCategory', 'payMax']) if (q.get(k)) qs.set(k, q.get(k));
      for (const [k, v] of Object.entries(quick[2])) qs.set(k, v);
      const [r, cats] = await Promise.all([api.get(`/api/caregiver/recommended-jobs?${qs}`), api.get('/api/job-categories').catch(() => ({ results: [] }))]);
      const hero = html`<section class="jb-hero"><div class="jb-hero-text"><p class="kicker">Special Jobs · onsite work near you</p>
        <h2>Find local jobs <span>near you</span></h2>
        <p class="muted">Jobs posted here and jobs we found on other job sites, ranked for you. Many need no experience.</p></div>
        <form class="jb-search" role="search"><label class="sr" for="jb-q">What job?</label><input class="field" id="jb-q" name="q" placeholder="Job title or keyword, e.g. cashier" value="${q.get('q') || ''}" maxlength="80">
        <label class="sr" for="jb-cat">Category</label><select class="field" id="jb-cat" name="jobCategory"><option value="">All categories</option>${raw(cats.results.map(c => html`<option value="${c.slug}" ${q.get('jobCategory') === c.slug ? raw('selected') : ''}>${c.name}</option>`).join(''))}</select>
        <label class="sr" for="jb-rad">Distance</label><select class="field" id="jb-rad" name="radius">${raw([5, 10, 25, 50, 100].map(n => html`<option value="${n}" ${Number(r.radius || 25) === n ? raw('selected') : ''}>${n} miles</option>`).join(''))}</select>
        <label class="sr" for="jb-pay">Pay</label><select class="field" id="jb-pay" name="payMax">${raw(PAY.map(([v, l]) => html`<option value="${v}" ${(q.get('payMax') || '') === v ? raw('selected') : ''}>${l}</option>`).join(''))}</select>
        <button class="btn sun">Search</button></form>
        <nav class="jb-chips" aria-label="Quick filters">${raw(QUICK.map(([k, l]) => { const p = new URLSearchParams(q); k ? p.set('quick', k) : p.delete('quick'); return html`<a href="#home?${p}" ${quick[0] === k ? raw('aria-current="true"') : ''}>${l}</a>`; }).join(''))}</nav>
        ${raw(lookPanel(look))}</section>`;
      if (r.needsLocation) { main.innerHTML = hero + empty('Add your ZIP code to your profile to see jobs near you.', '<a class="btn main" href="#profile">Add my ZIP code</a>'); wireBoard(q); return; }
      const sum = html`<p class="muted rec-sum"><b>${r.total} ${r.total === 1 ? 'job' : 'jobs'}</b> within ${r.radius} miles of ${r.origin.label}${quick[0] ? ` · ${quick[1]}` : ''}. Jobs marked "From the web" are applied to on the employer's own site.</p>`;
      const actions = j => jobButtons(j);
      const none = empty('No jobs match here yet.', '<a class="btn line" href="#home?radius=100">Search 100 miles</a>');
      let body; const apart = q.get('payMax') !== 'unlisted';
      if (!r.results.length) body = none;
      else if (look.layout === 'cards') body = `<div class="jb-grid">${CJB.payGroups(r.results, j => jobTile(j, actions(j)), { apart })}</div>`;
      else if (look.layout === 'list') body = `<div class="jb-list">${CJB.payGroups(r.results, j => jbRow(j, actions(j)), { apart })}</div>`;
      else body = splitView(CJB.payGroups(r.results, j => jobTile(j, actions(j)), { apart }), 'Map of jobs near you');
      main.innerHTML = hero + sum + body;
      main.dataset.layout = look.layout;
      if (r.results.length && look.layout === 'map') {
        const m = makeMap($('#dmap'));
        lastOrigin = r.origin?.label || '';
        m.show(r.origin, r.radius, r.results.filter(j => j.mapPoint).map(j => ({ id: j.id, lat: j.mapPoint.lat, lng: j.mapPoint.lng, score: j.match?.score, title: j.title, j, kind: 'brief' })), jbPopup, pinClick);
        linkMap(m);
      }
      wireBoard(q);
      wire(main, { '[data-apply]': b => applyDlg(b), '[data-save]': b => act(b, async () => { await api.put(`/api/caregiver/saved-jobs/${b.dataset.save}`); b.textContent = 'Saved'; b.disabled = true; }) });
    },
    async profile(q = new URLSearchParams()) {
      const [{ profile: p }, jc] = await Promise.all([api.get('/api/caregiver/profile'), api.get('/api/job-categories').catch(() => ({ results: [] }))]);
      const cats = Object.entries(CATEGORY), emps = Object.entries(EMPLOYMENT);
      main.innerHTML = h2('My profile', html`<a class="btn line sm" href="/caregiver?id=${user.id}">See how employers see it</a>`) + html`
      <form class="card form-card" id="pf" novalidate>
        <div class="cv-note" id="cv-note" role="status" hidden></div>
        <div class="photo-row">${p.photoUrl ? raw(html`<img class="avatar big" src="${p.photoUrl}" alt="Your profile photo">`) : raw('<span class="avatar ph big" aria-hidden="true">?</span>')}
          <div><label class="lab" for="photo">Profile photo</label><input type="file" id="photo" accept="image/jpeg,image/png,image/webp"><p class="hint">JPG, PNG or WebP, up to 8 MB. A friendly, clear photo helps families trust you.</p></div></div>
        ${raw(field('headline', 'Headline', input('headline', p.headline, 'maxlength="120" placeholder="e.g. Patient nanny with 8 years of experience"')))}
        ${raw(field('intro', 'Short introduction', textarea('intro', p.intro, 4, 2000, 'e.g. I have looked after children aged 1 to 10 for 8 years. I am calm, reliable and love outdoor play, reading and helping with homework. I have CPR and first aid training.')))}
        <fieldset class="group"><legend>Location</legend><div class="grid2">${raw(field('zip', 'ZIP code', input('zip', p.location?.zip, 'inputmode="numeric" maxlength="5" placeholder="e.g. 10001"'), p.location ? `${p.location.city}, ${p.location.state}` : 'Used to find jobs near you. Others only ever see your city.'))}
          ${raw(field('maxTravelMiles', 'How far will you travel? (miles)', input('maxTravelMiles', p.maxTravelMiles, 'type="number" min="1" max="200"')))}</div>
          <div class="locpick" id="cg-loc"></div></fieldset>
        <fieldset class="group" data-field="careCategories"><legend>Care jobs you are looking for</legend><div class="checks">${cats.map(([k, l]) => raw(check('careCategories', k, l, p.careCategories.includes(k))))}</div></fieldset>
        <fieldset class="group" data-field="jobCategories"><legend>Special jobs you are looking for</legend><div class="checks">${(jc.results || []).map(c => raw(check('jobCategories', c.slug, c.name, (p.jobCategories || []).includes(c.slug))))}</div></fieldset>
        <fieldset class="group"><legend>Experience and skills</legend>
          <div class="grid2">${raw(field('experienceYears', 'Years of experience', input('experienceYears', p.experienceYears, 'type="number" min="0" max="70" step="0.5"')))}${raw(field('education', 'Education', input('education', p.education, 'maxlength="1000"')))}</div>
          ${raw(field('experienceText', 'Professional experience', textarea('experienceText', p.experienceText, 4, 4000)))}
          ${raw(field('skills', 'Caregiving skills', input('skills', p.skills.join(', ')), 'Separate with commas, e.g. Meal prep, Dementia care, Homework help'))}
          ${raw(field('certifications', 'Certifications', input('certifications', p.certifications.join(', ')), 'e.g. CPR, First aid, CNA, HHA'))}
          ${raw(field('languages', 'Languages', input('languages', p.languages.join(', '))))}</fieldset>
        <fieldset class="group"><legend>Availability and start date</legend><div id="avail"></div>
          <div class="grid2">${raw(field('availableFrom', 'Earliest start date', input('availableFrom', p.availableFrom, 'type="date"')))}${raw(field('hoursPerWeek', 'Hours per week (max)', input('hoursPerWeek', p.hoursPerWeek, 'type="number" min="1" max="80"')))}</div>
          ${raw(check('shareAvailability', 'true', 'Share my weekly availability and start date with employers', p.shareAvailability))}
          <p class="hint">Either way, they're used to match you with jobs that fit your time.</p></fieldset>
        <fieldset class="group"><legend>Work preferences</legend><div class="checks" data-field="employmentTypes">${emps.map(([k, l]) => raw(check('employmentTypes', k, l, p.employmentTypes.includes(k))))}</div>
          <div class="grid2">${raw(field('rateMin', 'Hourly rate from ($)', input('rateMin', p.rateMin, 'type="number" min="0" step="0.5"')))}${raw(field('rateMax', 'Hourly rate up to ($)', input('rateMax', p.rateMax, 'type="number" min="0" step="0.5"')))}</div>
          ${raw(check('hasTransportation', 'true', 'I have my own transportation', p.hasTransportation))}</fieldset>
        <fieldset class="group"><legend>Resume</legend>
          ${raw(field('resumeUrl', 'Link to your resume', input('resumeUrl', p.resumeUrl, 'type="url" inputmode="url" maxlength="500" placeholder="https://"'), 'Paste a share link from Google Drive, Dropbox, OneDrive or LinkedIn that starts with https:// and opens without a sign-in.'))}
          ${p.resumeUrl ? raw(html`<p class="hint"><a href="${p.resumeUrl}" target="_blank" rel="noopener noreferrer">Open my resume link</a> to check it works.</p>`) : ''}
          <div><label class="lab" for="resume-file">Or upload your resume (PDF)</label><input type="file" id="resume-file" accept="application/pdf">
            <p class="hint">Optional. When you upload one, we fill in the empty parts of this form from it, for you to check before you save.</p></div>
          ${p.documents.some(d => d.kind === 'resume') ? raw(html`<p class="hint">Uploaded: ${p.documents.filter(d => d.kind === 'resume').map(d => d.name).join(', ')} (listed under Other documents, where you can delete it).</p>`) : ''}
          ${raw(check('resumePublic', 'true', 'Make my resume public: every signed-in employer can see it', p.resumePublic))}
          <p class="hint">When this is off, only employers you apply to or who invite you can see your resume. Your references and other documents always stay private to them.</p></fieldset>
        <fieldset class="group"><legend>Employment history</legend><div id="emp-rows"></div><button type="button" class="btn line sm" id="add-emp">Add a job</button></fieldset>
        <fieldset class="group"><legend>References</legend><p class="hint">Employers can find job seekers with references more easily: they can search for them, and your profile shows how many you have. The names and contact details are only shown to employers you apply to or who invite you. Add only people who agreed to be contacted.</p><div id="ref-rows"></div><button type="button" class="btn line sm" id="add-ref">Add a reference</button></fieldset>
        ${raw(check('isVisible', 'true', 'Show my profile in caregiver search', p.isVisible))}
        <div class="sticky-save"><button class="btn main">Save profile</button></div>
      </form>
      <section class="card form-card"><h3>Other documents</h3><p class="hint">Only employers you apply to or who invite you can open these.</p>
        <ul class="docs">${p.documents.map(d => raw(html`<li><a href="${d.url}">${d.name}</a> <small>${d.kind === 'resume' ? 'Resume' : 'Document'} · ${date(d.createdAt)}</small> <button type="button" class="linkish" data-del-doc="${d.id}">Delete</button></li>`))}</ul>
        <div><label class="lab" for="doc">Upload a certificate or other document (PDF, JPG, PNG)</label><input type="file" id="doc" accept="application/pdf,image/jpeg,image/png"></div></section>`;
      const avail = availabilityEditor($('#avail'), p.availability, { legend: 'When can you work?' });
      const empRow = (e = {}) => html`<div class="repeat"><div class="grid2"><input class="field" name="e_employer" placeholder="Employer or family" value="${e.employerName || ''}" aria-label="Employer"><input class="field" name="e_role" placeholder="Your role" value="${e.role || ''}" aria-label="Role"></div><div class="grid2"><input class="field" type="date" name="e_start" value="${e.startDate || ''}" aria-label="Start date"><input class="field" type="date" name="e_end" value="${e.endDate || ''}" aria-label="End date (leave empty if current)"></div><textarea class="field" name="e_desc" rows="2" placeholder="What you did" aria-label="Description">${e.description || ''}</textarea><button type="button" class="linkish rm">Remove</button></div>`;
      const refRow = (r = {}) => html`<div class="repeat"><input class="field" name="r_name" placeholder="Name" value="${r.name || ''}" aria-label="Reference name"><input type="hidden" name="r_rel" value="${r.relationship || ''}"><div class="grid2"><input class="field" name="r_phone" type="tel" placeholder="Phone" value="${r.phone || ''}" aria-label="Phone"><input class="field" name="r_email" type="email" placeholder="Email" value="${r.email || ''}" aria-label="Email"></div><button type="button" class="linkish rm">Remove</button></div>`;
      const addRow = (box, markup) => { box.insertAdjacentHTML('beforeend', markup); $$('.rm', box).forEach(b => (b.onclick = () => b.closest('.repeat').remove())); };
      p.employment.forEach(e => addRow($('#emp-rows'), empRow(e)));
      p.references.forEach(r => addRow($('#ref-rows'), refRow(r)));
      $('#add-emp').onclick = () => addRow($('#emp-rows'), empRow());
      $('#add-ref').onclick = () => addRow($('#ref-rows'), refRow());

      const form = $('#pf');
      const picker = CJB.locationPicker($('#cg-loc'), form.elements.zip, p.location);
      CJB.onSubmit(form, async f => {
        const v = name => f.elements[name].value.trim();
        const zip = v('zip');
        const body = {
          headline: v('headline') || null, intro: v('intro') || null, experienceYears: num(v('experienceYears')) ?? 0,
          experienceText: v('experienceText') || null, education: v('education') || null,
          careCategories: checkedValues(f, 'careCategories'), jobCategories: checkedValues(f, 'jobCategories'), employmentTypes: checkedValues(f, 'employmentTypes'),
          skills: tags(v('skills')), certifications: tags(v('certifications')), languages: tags(v('languages')),
          availability: avail.read(), resumeUrl: v('resumeUrl') || null, resumePublic: f.elements.resumePublic.checked, availableFrom: v('availableFrom') || null, hoursPerWeek: num(v('hoursPerWeek')),
          shareAvailability: f.elements.shareAvailability.checked, rateMin: num(v('rateMin')), rateMax: num(v('rateMax')),
          hasTransportation: f.elements.hasTransportation.checked, maxTravelMiles: num(v('maxTravelMiles')) ?? 25, isVisible: f.elements.isVisible.checked,
          employment: $$('#emp-rows .repeat').map(r => ({ employerName: $('[name=e_employer]', r).value.trim(), role: $('[name=e_role]', r).value.trim(), startDate: $('[name=e_start]', r).value || null, endDate: $('[name=e_end]', r).value || null, description: $('[name=e_desc]', r).value.trim() || null })).filter(e => e.employerName || e.role),
          references: $$('#ref-rows .repeat').map(r => ({ name: $('[name=r_name]', r).value.trim(), relationship: $('[name=r_rel]', r).value.trim() || null, phone: $('[name=r_phone]', r).value.trim() || null, email: $('[name=r_email]', r).value.trim() || null })).filter(r => r.name),
        };
        if (zip) {
          body.zip = zip;
          const pin = picker.read(); // undefined: keep the saved location; null: ZIP centre; {lat, lng}: the pin
          if (pin !== undefined) body.manualLocation = pin;
        }
        await api.put('/api/caregiver/profile', body);
        toast('Profile saved. Your recommendations are updated.');
      });
      const up = (el, url, msg, done) => el.addEventListener('change', async () => {
        const file = el.files[0]; if (!file) return;
        try { done(await api.upload(url, file)); toast(msg); } catch (err) { toast(err.message); }
        el.value = '';
      });
      up($('#photo'), '/api/caregiver/profile/photo', 'Photo updated.', r => setAvatar($('.photo-row', form), r.photoUrl, 'Your profile photo'));
      up($('#doc'), '/api/caregiver/documents', 'Document uploaded.', ({ document: d }) =>
        $('.docs').insertAdjacentHTML('afterbegin', html`<li><a href="${d.url}">${d.name}</a> <small>Document · ${date(d.createdAt)}</small> <button type="button" class="linkish" data-del-doc="${d.id}">Delete</button></li>`));
      // A resume upload keeps the form as it is (nothing typed is lost) and fills in only its empty parts from the PDF.
      const fillFromResume = async docId => {
        const note = $('#cv-note');
        note.hidden = false; note.className = 'cv-note'; note.textContent = 'Reading your resume...';
        let r;
        try { r = await api.post(`/api/caregiver/documents/${docId}/read`); } catch (err) { note.textContent = err.message; return; }
        const f = r.found || {}, filled = [];
        const put = (name, value, label) => {
          const el = form.elements[name];
          if (value == null || value === '' || !el || (el.value.trim() && !(name === 'experienceYears' && +el.value === 0))) return;
          el.value = value; el.classList.add('from-cv'); filled.push(label);
        };
        put('headline', f.headline, 'headline'); put('intro', f.intro, 'introduction');
        put('experienceYears', f.experienceYears, 'years of experience'); put('education', f.education, 'education');
        put('experienceText', f.experienceText, 'professional experience');
        put('skills', f.skills?.join(', '), 'skills'); put('certifications', f.certifications?.join(', '), 'certifications'); put('languages', f.languages?.join(', '), 'languages');
        if (f.employment?.length && !$$('#emp-rows .repeat').length) {
          f.employment.forEach(e => addRow($('#emp-rows'), empRow(e)));
          $$('#emp-rows .repeat').forEach(r => r.classList.add('from-cv'));
          filled.push(`${f.employment.length} ${f.employment.length === 1 ? 'job' : 'jobs'} in your employment history`);
        }
        const contact = [f.name, f.email, f.phone].filter(Boolean);
        note.className = 'cv-note ' + (filled.length ? 'ok' : '');
        note.innerHTML = !r.readable ? html`<p>${r.message}</p>`
          : (filled.length ? html`<p><b>Filled in from your resume:</b> ${filled.join(', ')}. They are marked below. Check them, change anything that's wrong, then press <b>Save profile</b>.</p>`
            : html`<p>Your resume is uploaded. Every part of the form we could fill from it already has your own text, so nothing was changed.</p>`) +
            (contact.length ? html`<p class="hint">Contact details on your resume: ${contact.join(' · ')}. Your contact details are kept in <a href="#settings">Account settings</a>.</p>` : '');
        note.scrollIntoView({ behavior: 'smooth', block: 'center' });
        if (filled.length) toast('Check the filled-in parts, then press Save profile.');
      };
      $('#resume-file').addEventListener('change', async e => {
        const el = e.target, file = el.files[0]; if (!file) return;
        try {
          const { document: d } = await api.upload('/api/caregiver/documents?kind=resume', file);
          toast('Resume uploaded.');
          $('.docs').insertAdjacentHTML('afterbegin', html`<li><a href="${d.url}">${d.name}</a> <small>Resume · ${date(d.createdAt)}</small> <button type="button" class="linkish" data-del-doc="${d.id}">Delete</button></li>`);
          el.value = '';
          await fillFromResume(d.id);
        } catch (err) { toast(err.message); el.value = ''; }
      });
      if (q.get('fill')) { history.replaceState(null, '', '#profile'); fillFromResume(q.get('fill')); }
      // Delegated, so files added after the page was drawn can be deleted too.
      $('.docs').addEventListener('click', e => {
        const b = e.target.closest('[data-del-doc]'); if (!b || !confirm('Delete this file?')) return;
        act(b, async () => { await api.del(`/api/files/jobseeker/${b.dataset.delDoc}`); b.closest('li').remove(); toast('File deleted.'); });
      });
    },

    async recommended(q, sec = 'recommended') {
      const radius = q.get('radius') || '', cat = q.get('cat') || (q.get('all') ? 'all' : (sec === 'map' ? 'all' : ''));
      const title = sec === 'map' ? 'Care jobs near you' : 'Care Jobs';
      const qs = new URLSearchParams({ pageSize: 50, care: '1' });
      if (radius) qs.set('radius', radius);
      if (cat === 'all') qs.set('allCategories', 'true'); else if (cat && CATEGORY[cat]) qs.set('category', cat);
      const r = await api.get(`/api/caregiver/recommended-jobs?${qs}`);
      if (r.needsLocation) { main.innerHTML = h2(title) + empty('Add your ZIP code to your profile to see jobs near you.', '<a class="btn main" href="#profile">Complete your profile</a>'); return; }
      main.innerHTML = h2(title, radiusPicker(r.radius, sec, cat === 'all' ? '1' : '')) + catChips(cat, sec) +
        html`<p class="muted rec-sum"><b>${r.total} ${r.total === 1 ? 'job' : 'jobs'}</b> within ${r.radius} miles of ${r.origin.label}, ranked for you by distance, skills, experience, availability and start date, and certifications.</p>` +
        (!r.profileComplete ? html`<p class="note">Add your skills and weekly availability to your <a href="#profile">profile</a> for better matches.</p>` : '') +
        (r.results.length ? splitView(r.results.map(j => jobTile(j, jobButtons(j))).join(''), 'Map of recommended jobs')
          : empty('No matching jobs here yet.', `<a class="btn line" href="#${sec}?radius=50&cat=all">Widen the search</a>`));
      if (r.results.length) showJobs(r);
      wireRadius(sec);
      wire(main, { '[data-apply]': b => applyDlg(b), '[data-save]': b => act(b, async () => { await api.put(`/api/caregiver/saved-jobs/${b.dataset.save}`); b.textContent = 'Saved'; b.disabled = true; }) });
    },

    async dish(q) {
      const qs = new URLSearchParams({ pageSize: 50 });
      for (const k of ['origin', 'sort', 'shift', 'radius']) if (q.get(k)) qs.set(k, q.get(k));
      let r;
      try { r = await api.get(`/api/caregiver/dishwashing-jobs?${qs}`); }
      catch (err) { if (q.get('origin') === 'ip') { toast(err.message); location.hash = 'dish'; return; } throw err; }
      if (!r.ready) return dishSetup(r);
      const o = r.origin, ip = r.ipArea;
      const where = o.kind === 'ip'
        ? html`Searching near <b>${o.label}</b>, your area from your internet connection. <a href="#dish">Use my profile ZIP (${r.profileArea.label})</a>`
        : html`Searching near <b>${o.label}</b> (your profile ZIP).${ip && ip.milesFromProfile >= 5 ? raw(html` You seem to be near ${ip.label} right now, about ${ip.milesFromProfile} miles away. <a href="#dish?origin=ip">Search there instead</a>`) : ''}`;
      main.innerHTML = h2('Dishwashing jobs', radiusPicker(r.radius, 'dish')) +
        html`<p class="where">${raw(where)}</p>` +
        '<div class="dish-filters">' +
        hashChips('dish', q, 'sort', [['', 'Best match'], ['distance', 'Nearest'], ['pay', 'Highest pay'], ['start', 'Starts soonest']], 'Sort') +
        hashChips('dish', q, 'shift', [['', 'Any shift'], ...Object.entries(SHIFT_LABEL)], 'Shift') + '</div>' +
        html`<p class="muted rec-sum"><b>${r.total} dishwashing ${r.total === 1 ? 'job' : 'jobs'}</b> within ${r.radius} miles, matched to your shifts, your area and your start date (${date(r.availableFrom)}). <a href="#profile">Change my times or start date</a></p>` +
        // The map is always there: jobs posted here, and restaurants nearby (Overture Maps open data) to ask about work.
        splitView(r.results.length ? r.results.map(j => dishCard(j, jobButtons(j, 'Apply now'))).join('')
          : empty('No restaurant has posted a dishwasher job here yet.', '<a class="btn line" href="#dish?radius=50">Search 50 miles</a>'), 'Map of dishwashing jobs and restaurants').replace('class="rec-list"', 'class="rec-list one"');
      const areaZip = o.kind === 'ip' && ip ? ip.zip : r.profileArea.zip;
      // Jobs from other job sites (only sources whose terms allow showing them in an account), then restaurants.
      main.insertAdjacentHTML('beforeend', '<section class="web-in-account" id="web-list"><p class="loading">Looking for dishwashing jobs on other job sites...</p></section>' + CJB.placesSection() + html`<p class="web-more card">Looking for more? <a href="/dishwashing?zip=${areaZip}#web">See all dishwashing jobs near you from other job sites</a>. You apply to those on the original ad.</p>`);
      const m = showJobs(r);
      const jobPts = r.results.filter(j => j.mapPoint).map(j => ({ id: j.id, lat: j.mapPoint.lat, lng: j.mapPoint.lng, score: j.match?.score, title: j.title, j }));
      let webPts = [], placePts = [];
      const draw = () => {
        m.show(r.origin, r.radius, [...jobPts, ...webPts, ...placePts], p => (p.place ? CJB.placePopup(p.place) : p.w ? CJB.webPopup(p.w) : jobPopup(p)), pinClick);
        linkMap(m);
      };
      api.get(`/api/external-jobs?${new URLSearchParams({ zip: areaZip, radius: r.radius })}`).then(web => {
        const box = $('#web-list'); if (!box?.isConnected) return;
        box.innerHTML = CJB.webList(web, { inAccount: true });
        webPts = web.results.filter(x => x.inAccounts).map(CJB.webPoint);
        draw();
      }, () => $('#web-list')?.remove());
      CJB.watchRestaurants(areaZip, r.radius, places => { placePts = places.map(CJB.placePoint); draw(); });
      wireRadius('dish');
      wire(main, { '[data-apply]': b => applyDlg(b), '[data-save]': b => act(b, async () => { await api.put(`/api/caregiver/saved-jobs/${b.dataset.save}`); b.textContent = 'Saved'; b.disabled = true; }) });
    },

    map(q) { return CG.recommended(q, 'map'); },

    search() { location.href = '/search?type=jobs'; },

    async saved() {
      const { results } = await api.get('/api/caregiver/saved-jobs');
      main.innerHTML = h2('Saved jobs') + (results.length ? html`<div class="cards-list">${results.map(j => raw(jobItem(j, html`${j.open ? raw(html`<a class="btn main sm" href="/job?id=${j.id}">View job</a>`) : raw('<span class="muted">No longer open</span>')}<button type="button" class="btn line sm" data-unsave="${j.id}">Remove</button>`)))}</div>` : empty('No saved jobs yet.', '<a class="btn main" href="#recommended">See recommended jobs</a>'));
      wire(main, { '[data-unsave]': b => act(b, async () => { await api.del(`/api/caregiver/saved-jobs/${b.dataset.unsave}`); CG.saved(); }) });
    },

    async applications(q) {
      const [{ results }, convs] = await Promise.all([api.get('/api/caregiver/applications'), conversations()]);
      main.innerHTML = h2('My applications') + inboxTabs('applications', unreadOf(convs)) + (results.length ? html`<div class="cards-list">${results.map(a => raw(html`<article class="item app-item" id="app-${a.id}">
        <div class="rhead"><h3><a href="/job?id=${a.job.id}">${a.job.title}</a></h3>${raw(statusBadge(a.status))}</div>
        <p class="meta">${a.job.employer.name} · Applied ${date(a.appliedAt)} · ${pay(a.job.pay)}${a.reference ? ` · No. ${a.reference}` : ''}</p>
        <p class="meta">Resume sent: ${a.resume ? (a.resume.name || 'Resume link') : 'None'}${a.answerCount ? ` · ${a.answerCount} answers` : ''}${a.source === 'invitation' ? ' · Applied from an invitation' : ''}</p>
        ${raw(appSteps(a.status))}
        <div class="ractions"><button type="button" class="btn line sm" data-detail="${a.id}">View application</button><a class="btn line sm" href="/job?id=${a.job.id}">View job</a>${a.status === 'withdrawn' ? '' : raw(html`<button type="button" class="btn main sm" data-msg="${a.job.employer.id}" data-name="${a.job.employer.name}" data-job="${a.job.id}">Message employer</button>`)}${['accepted', 'rejected', 'withdrawn'].includes(a.status) ? '' : raw(html`<button type="button" class="btn line sm" data-withdraw="${a.id}">Withdraw</button>`)}
        ${a.status === 'accepted' ? raw(html`<button type="button" class="btn line sm" data-review="${a.id}">Review employer</button>`) : ''}</div></article>`))}</div>`
        : empty("You haven't applied to any jobs yet.", '<a class="btn main" href="#search">Find jobs with Easy Apply</a>'));
      wire(main, {
        '[data-withdraw]': b => { if (confirm('Withdraw this application? The employer may not let you apply again.')) act(b, async () => { await api.post(`/api/caregiver/applications/${b.dataset.withdraw}/withdraw`); toast('Application withdrawn.'); CG.applications(new URLSearchParams()); }); },
        '[data-review]': b => reviewDlg(b.dataset.review),
        '[data-msg]': b => messageDlg(b.dataset.msg, b.dataset.name, b.dataset.job),
        '[data-detail]': b => myApplicationDlg(b.dataset.detail),
      });
      markChats(convs);
      if (q?.get('id') && results.some(a => a.id === q.get('id'))) myApplicationDlg(q.get('id'));
    },

    async invitations() {
      const { results } = await api.get('/api/caregiver/invitations');
      main.innerHTML = h2('Invitations') + (results.length ? html`<div class="cards-list">${results.map(i => raw(html`<article class="item">
        <div class="rhead"><h3><a href="/job?id=${i.job.id}">${i.job.title}</a></h3>${raw(statusBadge(i.status))}</div>
        <p class="meta">From ${i.employer.name} · ${date(i.createdAt)}${['sent', 'viewed'].includes(i.status) ? ` · Expires ${date(i.expiresAt)}` : ''}</p>
        ${i.message ? raw(html`<blockquote>${i.message}</blockquote>`) : ''}
        <div class="ractions"><a class="btn line sm" href="/job?id=${i.job.id}">View job</a><button type="button" class="btn line sm" data-msg="${i.employer.id}" data-name="${i.employer.name}" data-job="${i.job.id}">Message employer</button>${['sent', 'viewed'].includes(i.status) ? raw(html`<button type="button" class="btn main sm" data-accept="${i.id}">Accept and apply</button><button type="button" class="btn line sm" data-decline="${i.id}">Decline</button>`) : ''}</div></article>`))}</div>`
        : empty('No invitations yet. Employers can invite you when your profile matches their job.'));
      wire(main, {
        '[data-accept]': b => openDlg(html`<form novalidate><h2>Accept and apply</h2>${raw(needVerified())}${raw(field('coverNote', 'A short note to the employer (optional)', textarea('coverNote', '', 4, 3000)))}<div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Send application</button></div></form>`,
          async f => { await api.post(`/api/caregiver/invitations/${b.dataset.accept}/respond`, { action: 'accept', coverNote: f.elements.coverNote.value.trim() || undefined }); toast('Application sent.'); CG.invitations(); }),
        '[data-msg]': b => messageDlg(b.dataset.msg, b.dataset.name, b.dataset.job),
        '[data-decline]': b => act(b, async () => { await api.post(`/api/caregiver/invitations/${b.dataset.decline}/respond`, { action: 'decline' }); CG.invitations(); }),
      });
    },
  };

  /** Where an application is: New → Reviewing → Shortlisted → Interview → Hired (or Rejected / Withdrawn). */
  function appSteps(status) {
    const order = ['submitted', 'under_review', 'shortlisted', 'interview', 'accepted'];
    const at = order.indexOf(['interview_requested', 'interview_scheduled'].includes(status) ? 'interview' : status);
    const names = ['New', 'Reviewing', 'Shortlisted', 'Interview', 'Hired'];
    if (status === 'rejected' || status === 'withdrawn') return html`<p class="app-end ${status}">${STATUS[status]}</p>`;
    return html`<ol class="app-steps" aria-label="Progress: ${STATUS[status] || status}">${names.map((n, i) => raw(html`<li class="${i < at ? 'done' : i === at ? 'on' : ''}">${n}</li>`))}</ol>`;
  }
  const MODE = { phone: 'Phone', video: 'Video', in_person: 'In person' };
  const interviewWhere = i => (i.mode === 'video' && i.meetingLink ? raw(html` · <a href="${i.meetingLink}" target="_blank" rel="noopener nofollow">Join the video call</a>`) : i.mode === 'in_person' && i.locationText ? ` · ${i.locationText}` : '');
  /** The job seeker's own application: exactly what was sent, and what happened since. */
  async function myApplicationDlg(id) {
    const { application: a } = await api.get(`/api/caregiver/applications/${id}`);
    const d = a.details || {};
    openDlg(html`<div class="app-detail"><h2>${a.job.title}</h2><p class="sub">${a.job.company} · Applied ${dateTime(a.appliedAt)}${a.reference ? ` · Application No. ${a.reference}` : ''}</p>
      ${raw(appSteps(a.status))}
      <h3>What you sent</h3><dl class="ea-facts"><div><dt>Name</dt><dd>${d.firstName || ''} ${d.lastName || ''}</dd></div><div><dt>Email</dt><dd>${d.email || ''}</dd></div>
        <div><dt>Phone</dt><dd>${d.phone || '—'}</dd></div><div><dt>Location</dt><dd>${d.city ? `${d.city}, ${d.state}` : '—'}</dd></div>
        <div><dt>Resume</dt><dd>${a.resume ? (a.resume.url ? raw(html`<a href="${a.resume.url}" target="_blank" rel="noopener">${a.resume.name}</a>`) : raw(html`<a href="${a.resume.link}" target="_blank" rel="noopener nofollow">Resume link</a>`)) : 'None'}</dd></div>
        <div class="wide"><dt>Skills</dt><dd>${(d.skills || []).join(', ') || '—'}</dd></div></dl>
      ${a.coverNote ? raw(html`<p><b>Your note:</b> ${a.coverNote}</p>`) : ''}
      ${a.answers?.length ? raw(html`<h3>Your answers</h3><dl class="ea-facts">${a.answers.map(x => raw(html`<div class="wide"><dt>${x.question}</dt><dd>${CJB.answerText(x.answer)}</dd></div>`))}</dl>`) : ''}
      ${a.interviews.length ? raw(html`<h3>Interviews</h3><ul class="plain-list">${a.interviews.map(i => raw(html`<li><b>${dateTime(i.scheduledAt)}</b> · ${MODE[i.mode]}${interviewWhere(i)} · ${STATUS[i.status] || i.status}${i.details ? raw(html`<br><small>${i.details}</small>`) : ''}</li>`))}</ul><p class="hint"><a href="#interviews">Answer interview invitations</a></p>`) : ''}
      <h3>History</h3><ol class="timeline">${a.history.map(h => raw(html`<li><span>${STATUS[h.to]}</span><small>${dateTime(h.at)}</small></li>`))}</ol>
      <div class="dlg-actions"><button type="button" class="btn line" data-close>Close</button></div></div>`);
  }
  /** Employer: send an interview invitation (phone, video with a meeting link, or in person with an address). */
  function interviewDlg(applicationId, name, after = route) {
    openDlg(html`<form novalidate><h2>Invite ${name} to an interview</h2>${raw(needVerified())}
      ${raw(field('scheduledAt', 'Date and time', '<input class="field" id="f-scheduledAt" name="scheduledAt" type="datetime-local">'))}
      <div class="grid2">${raw(field('mode', 'Interview type', select('mode', [['video', 'Video call'], ['phone', 'Phone call'], ['in_person', 'In person']], 'video')))}${raw(field('durationMinutes', 'Length (minutes)', input('durationMinutes', 30, 'type="number" min="10" max="480"')))}</div>
      <div data-for-mode="video">${raw(field('meetingLink', 'Meeting link (optional)', input('meetingLink', '', 'type="url" maxlength="500" placeholder="https://meet.google.com/..."')))}</div>
      <div data-for-mode="in_person" hidden>${raw(field('locationText', 'Interview address (optional)', input('locationText', '', 'maxlength="300" placeholder="Business name, street, city"')))}</div>
      ${raw(field('details', 'Instructions (optional)', textarea('details', '', 3, 1000)))}<p class="hint">The candidate gets an email and an alert, and can accept, decline or suggest another time. For in-person interviews, meet somewhere public first. See our <a href="/safety">Safety center</a>.</p>
      <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Send invitation</button></div></form>`,
      async f => {
        if (!f.elements.scheduledAt.value) throw new CJB.ApiError(400, 'Choose a date and time.', { scheduledAt: 'Choose a date and time.' });
        await api.post(`/api/employer/applications/${applicationId}/interviews`, {
          scheduledAt: new Date(f.elements.scheduledAt.value).toISOString(), mode: f.elements.mode.value, durationMinutes: Number(f.elements.durationMinutes.value) || 30,
          details: f.elements.details.value.trim() || undefined, meetingLink: f.elements.meetingLink.value.trim() || undefined, locationText: f.elements.locationText.value.trim() || undefined,
        });
        toast('Interview invitation sent.'); after();
      });
    const modeSel = $('#f-mode', dlg);
    const sync = () => $$('[data-for-mode]', dlg).forEach(x => (x.hidden = x.dataset.forMode !== modeSel.value));
    modeSel.addEventListener('change', sync); sync();
  }

  /** Employer: one application in full: details sent, answers, resume, private notes and every action. */
  async function employerApplicationDlg(id) {
    const { application: a } = await api.get(`/api/employer/applications/${id}`);
    const d = a.details || {};
    const name = `${d.firstName || ''} ${d.lastName || ''}`.trim() || 'Candidate';
    const open = !['withdrawn', 'accepted', 'rejected'].includes(a.status);
    openDlg(html`<div class="app-detail"><div class="rhead"><h2>${name}</h2>${raw(statusBadge(a.status))}</div>
      <p class="sub">${a.job.title} · Applied ${dateTime(a.appliedAt)}${a.reference ? ` · No. ${a.reference}` : ''}${a.matchScore != null ? ` · ${a.matchScore}% match` : ''}${a.source === 'invitation' ? ' · From your invitation' : ''}</p>
      ${raw(appSteps(a.status))}
      <div class="ractions">${open ? raw(html`${a.status !== 'shortlisted' ? raw(html`<button type="button" class="btn line sm" data-st="shortlisted">Shortlist</button>`) : ''}<button type="button" class="btn line sm" data-iv>Invite to interview</button><button type="button" class="btn main sm" data-st="accepted">Hire</button><button type="button" class="btn line sm" data-st="rejected">Reject</button>`) : ''}
        <button type="button" class="btn line sm" data-chat>Contact candidate</button><a class="btn line sm" href="/caregiver?id=${a.caregiverId}">Full profile</a></div>
      <h3>Candidate</h3><dl class="ea-facts">
        <div><dt>Email</dt><dd>${d.email || '—'}</dd></div><div><dt>Phone</dt><dd>${d.phone || '—'}</dd></div>
        <div><dt>Approximate location</dt><dd>${d.city ? `${d.city}, ${d.state}` : '—'}${d.distanceMiles != null ? ` · about ${miles(d.distanceMiles)} from the job` : ''}</dd></div>
        <div><dt>Experience</dt><dd>${d.experienceYears ? `${d.experienceYears} years` : 'Not given'}</dd></div>
        <div><dt>Education</dt><dd>${d.education || '—'}</dd></div>
        <div><dt>Resume</dt><dd>${a.resume ? (a.resume.url ? raw(html`<a href="${a.resume.url}">Download ${a.resume.name}</a>`) : raw(html`<a href="${a.resume.link}" target="_blank" rel="noopener nofollow">Open resume link</a>`)) : 'None attached'}</dd></div>
        <div class="wide"><dt>Skills</dt><dd>${(d.skills || []).join(', ') || '—'}</dd></div>
        ${d.certifications?.length ? raw(html`<div class="wide"><dt>Certifications</dt><dd>${d.certifications.join(', ')}</dd></div>`) : ''}
        ${d.headline ? raw(html`<div class="wide"><dt>Headline</dt><dd>${d.headline}</dd></div>`) : ''}
        ${d.experienceText ? raw(html`<div class="wide"><dt>About their experience</dt><dd>${d.experienceText}</dd></div>`) : ''}</dl>
      ${d.employment?.length ? raw(html`<h3>Work history</h3><ul class="plain-list">${d.employment.map(e => raw(html`<li><b>${e.role || 'Role'}</b> · ${e.employerName}${e.startDate ? ` · ${date(e.startDate)} – ${e.endDate ? date(e.endDate) : 'now'}` : ''}</li>`))}</ul>`) : ''}
      ${a.coverNote ? raw(html`<h3>Note from the candidate</h3><blockquote>${a.coverNote}</blockquote>`) : ''}
      ${a.answers?.length ? raw(html`<h3>Answers to your questions</h3><dl class="ea-facts">${a.answers.map(x => raw(html`<div class="wide"><dt>${x.question}</dt><dd>${CJB.answerText(x.answer)}</dd></div>`))}</dl>`) : ''}
      ${a.interviews.length ? raw(html`<h3>Interviews</h3><ul class="plain-list">${a.interviews.map(i => raw(html`<li><b>${dateTime(i.scheduledAt)}</b> · ${MODE[i.mode]}${interviewWhere(i)} · ${STATUS[i.status] || i.status}</li>`))}</ul>`) : ''}
      <h3>Private notes <small class="muted">only you see these</small></h3>
      <ul class="plain-list notes-list">${a.notes.map(n => raw(html`<li>${n.body} <small class="muted">${dateTime(n.at)}</small> <button type="button" class="linkish" data-del-note="${n.id}">Delete</button></li>`))}</ul>
      <form id="note-f" class="note-form" novalidate><textarea class="field" name="body" rows="2" maxlength="2000" placeholder="Add a note for your team" aria-label="New note"></textarea><button class="btn line sm">Add note</button></form>
      <h3>History</h3><ol class="timeline">${a.history.map(h => raw(html`<li><span>${STATUS[h.to]}</span><small>${dateTime(h.at)}</small>${h.note ? raw(html` <small>${h.note}</small>`) : ''}</li>`))}</ol>
      <div class="dlg-actions"><button type="button" class="btn line" data-close>Close</button></div></div>`);
    const again = () => employerApplicationDlg(id);
    $$('[data-st]', dlg).forEach(b => b.addEventListener('click', () => {
      const st = b.dataset.st;
      if (st === 'rejected' && !confirm("Reject this application? We'll let the candidate know.")) return;
      if (st === 'accepted' && !confirm("Hire this candidate? We'll let them know.")) return;
      act(b, async () => { await api.post(`/api/employer/applications/${id}/status`, { status: st }); toast(`Marked as ${STATUS[st].toLowerCase()}.`); await again(); });
    }));
    $('[data-iv]', dlg)?.addEventListener('click', () => interviewDlg(id, name, () => employerApplicationDlg(id)));
    $('[data-chat]', dlg).addEventListener('click', () => messageDlg(a.caregiverId, name, a.job.id));
    $$('[data-del-note]', dlg).forEach(b => b.addEventListener('click', () => act(b, async () => { await api.del(`/api/employer/applications/${id}/notes/${b.dataset.delNote}`); await again(); })));
    $('#note-f', dlg).addEventListener('submit', e => {
      e.preventDefault();
      const f = e.currentTarget, body = f.elements.body.value.trim();
      if (!body) return;
      act($('.btn', f), async () => { await api.post(`/api/employer/applications/${id}/notes`, { body }); toast('Note saved.'); await again(); });
    });
    dlg.addEventListener('close', () => { if (location.hash.startsWith('#applications')) route(); }, { once: true });
  }
  function radiusPicker(current, section, all) {
    const opts = [5, 10, 25, 50];
    const custom = !opts.includes(Number(current));
    return html`<form class="radius" data-sec="${section}" data-all="${all || ''}"><label for="rad">Distance</label><select id="rad" class="field sm">${opts.map(o => raw(html`<option value="${o}" ${Number(current) === o ? raw('selected') : ''}>${o} miles</option>`))}<option value="custom" ${custom ? raw('selected') : ''}>Custom</option></select><input class="field sm" type="number" min="1" max="100" value="${current}" aria-label="Custom miles" ${custom ? '' : raw('hidden')}><button class="btn line sm">Update</button></form>`;
  }
  function wireRadius() {
    // Keeps the other query values in the hash (e.g. the selected job).
    const f = $('form.radius'); if (!f) return;
    const sel = $('select', f), custom = $('input', f);
    sel.addEventListener('change', () => { custom.hidden = sel.value !== 'custom'; if (sel.value !== 'custom') f.requestSubmit(); });
    f.addEventListener('submit', e => {
      e.preventDefault();
      const r = sel.value === 'custom' ? Math.max(1, Number(custom.value) || 25) : sel.value;
      const q = new URLSearchParams(location.hash.split('?')[1] || ''); q.set('radius', r);
      if (f.dataset.job) q.set('job', f.dataset.job); if (f.dataset.all) q.set('all', 1);
      location.hash = `${f.dataset.sec}?${q}`;
    });
  }
  function reviewDlg(applicationId) {
    openDlg(html`<form novalidate><h2>Leave a review</h2><fieldset class="stars" data-field="rating"><legend>Rating</legend>${[1, 2, 3, 4, 5].map(n => raw(html`<label><input type="radio" name="rating" value="${n}"> ${n} ★</label>`))}</fieldset>${raw(field('body', 'Your review (optional)', textarea('body', '', 4, 2000)))}<div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Post review</button></div></form>`,
      async f => { await api.post('/api/reviews', { applicationId, rating: Number(f.elements.rating.value), body: f.elements.body.value.trim() || undefined }); toast('Thanks for your review.'); });
  }

  // =====================================================================
  // Employer sections
  // =====================================================================
  // ---------- Recommendation views: photo cards on the left, map on the right ----------
  const COVER = {
    'child-care': 'images/care-child.jpg', 'senior-care': 'images/care-senior.jpg', 'adult-care': 'images/care-adult.jpg',
    'pet-care': 'images/care-pet.jpg', housekeeping: 'images/care-housekeeping.jpg', tutoring: 'images/care-tutoring.jpg',
    dishwashing: 'images/about-m14.jpg?v=2',
  };
  /** Short schedule for cards: days with the same hours grouped, e.g. "Mon–Fri morning/afternoon". */
  function shortSchedule(v) {
    const days = [['mon', 'Mon'], ['tue', 'Tue'], ['wed', 'Wed'], ['thu', 'Thu'], ['fri', 'Fri'], ['sat', 'Sat'], ['sun', 'Sun']];
    const src = v?.days || v || {};
    const fmt = x => (typeof x === 'string' ? x : `${x.from}–${x.to}`);
    const groups = [];
    days.forEach(([k, l], i) => {
      const list = src[k] || [];
      const key = list.map(fmt).join(typeof list[0] === 'string' ? '/' : ', ');
      if (!key) return;
      const g = groups[groups.length - 1];
      if (g && g.key === key && g.last === i - 1) { g.to = l; g.last = i; } else groups.push({ key, from: l, to: l, last: i });
    });
    if (!groups.length) return 'Flexible';
    return groups.map(g => `${g.from}${g.to !== g.from ? '–' + g.to : ''} ${g.key}`).join(' · ');
  }
  const fitBadge = m => (m ? html`<span class="fit ${m.score >= 75 ? 'hi' : m.score >= 50 ? 'mid' : 'lo'}">${m.score}% fit</span>` : '');
  const CAT_COVER = {
    'restaurant-food-service': 'images/cat-restaurant.jpg', 'cleaning-janitorial': 'images/cat-cleaning.jpg', 'warehouse-distribution': 'images/cat-warehouse.jpg',
    'retail-grocery': 'images/cat-retail.jpg', 'hotel-hospitality': 'images/cat-hotel.jpg', 'general-labor-construction': 'images/cat-construction.jpg',
    'healthcare-support': 'images/cat-healthcare.jpg', 'childcare-education': 'images/cat-education.jpg', 'agriculture-outdoor': 'images/cat-outdoor.jpg', 'manufacturing-production': 'images/cat-manufacturing.jpg', 'security-building-services': 'images/cat-security.jpg', 'office-administrative': 'images/cat-office.jpg', 'automotive-car-services': 'images/cat-automotive.jpg', 'waste-recycling': 'images/cat-waste.jpg?v=2',
    'transportation-delivery': 'images/drive-van.jpg', 'personal-community-services': 'images/cat-personal.jpg',
    'professional-business-services': 'images/cat-professional.jpg', 'recruitment-talent-acquisition': 'images/cat-recruitment.jpg',
  };
  const coverFor = j => j.imageUrl || COVER[j.careCategory] || CAT_COVER[j.category?.slug] || 'media/hero-poster.webp?v=6';
  const jobTile = (j, extra = '') => html`<article class="tile" id="r-${j.id}" data-id="${j.id}">
    <a class="tile-img" href="/job?id=${j.id}" tabindex="-1" aria-hidden="true"><img src="${coverFor(j)}" alt="" loading="lazy">${raw(fitBadge(j.match))}</a>
    <div class="tile-body"><div class="tile-top"><h3><a href="/job?id=${j.id}">${j.title}</a></h3>${j.employer.verified ? raw('<span class="tick" title="Verified employer">Verified</span>') : ''}</div>
    <p class="meta">${j.sourceType === 'aggregated' ? raw(html`${raw(CJB.kindBadge(j))} ${j.employer.name}`) : raw(html`<button type="button" class="emp-link" data-emp="${j.id}">${j.employer.name}</button>`)} · ${CJB.catLabel(j)}</p>
    <p class="meta">${j.location ? `${j.location.city}, ${j.location.state}` : ''}${j.distanceMiles != null ? ` · ${miles(j.distanceMiles)}` : ''} · ${EMPLOYMENT[j.employmentType] || ''}</p>
    <p class="meta">${shortSchedule(j.schedule)}${j.startDate ? ` · Starts ${date(j.startDate)}` : ''}</p>
    <p class="tile-price"><b>${pay(j.pay)}</b></p>${raw(matchWhy(j.match))}<div class="ractions">${raw(extra)}</div></div></article>`;
  const cgTile = (c, extra = '') => html`<article class="tile" id="r-${c.id}" data-id="${c.id}">
    <a class="tile-img person" href="/caregiver?id=${c.id}" tabindex="-1" aria-hidden="true">${c.photoUrl ? raw(html`<img src="${c.photoUrl}" alt="" loading="lazy">`) : raw(html`<span class="initial">${c.name[0]}</span>`)}${raw(fitBadge(c.match))}</a>
    <div class="tile-body"><div class="tile-top"><h3><a href="/caregiver?id=${c.id}">${c.name}</a></h3>${c.verified?.account ? raw(html`<span class="tick" title="Email verified">Verified</span>`) : ''}</div>
    <p class="meta">${c.headline || (c.careCategories || []).map(x => CATEGORY[x]).join(', ')}</p>
    <p class="meta">${c.experienceYears} yrs experience${c.distanceMiles != null ? ` · about ${miles(c.distanceMiles)}` : ''}${c.location ? ` · ${c.location.city}` : ''}</p>
    ${c.availability ? raw(html`<p class="meta">${shortSchedule(c.availability)}${c.availability.tz ? ` (${c.availability.tz.split('/').pop().replace(/_/g, ' ')} time)` : ''}</p>`) : raw('<p class="meta muted">Availability private</p>')}
    <p class="tile-price"><b>${rate(c.rate)}</b>${c.referenceCount ? raw(html`<span class="ref-badge" title="References are shared once this person applies to your job or you invite them"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>${c.referenceCount} ${c.referenceCount === 1 ? 'reference' : 'references'}</span>`) : ''}</p>${raw(matchWhy(c.match))}<div class="ractions">${raw(extra)}</div></div></article>`;
  const splitView = (tiles, label) => `<div class="rec-split"><div class="rec-list">${tiles}</div><div class="rec-mapcol"><div class="map rec-map" id="dmap" role="region" aria-label="${esc(label)}"></div></div></div>`;
  const pinClick = p => {
    $$('.hl', main).forEach(t => t.classList.remove('hl'));
    const t = $(`#r-${CSS.escape(p.id)}`); if (t) { t.classList.add('hl'); t.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
  };
  /** Hovering a card lights up its pin. */
  const linkMap = m => $$('.rec-list [data-id], .places [data-id], .web-in-account [data-id]').forEach(t => {
    t.addEventListener('mouseenter', () => m.highlight(t.dataset.id));
    t.addEventListener('focusin', () => m.highlight(t.dataset.id));
  });
  function showJobs(r) {
    const m = makeMap($('#dmap'), { legend: true });
    m.show(r.origin, r.radius,
      r.results.filter(j => j.mapPoint).map(j => ({ id: j.id, lat: j.mapPoint.lat, lng: j.mapPoint.lng, score: j.match?.score, title: j.title, j })),
      jobPopup,
      pinClick);
    linkMap(m);
    return m;
  }
  const jobPopup = p => `<div class="pop"><b>${esc(p.j.title)}</b>${p.score != null ? ` · ${p.score}% fit` : ''}<br>${esc(p.j.employer?.name || '')}<br>${esc(pay(p.j.pay))}${p.j.distanceMiles != null ? ` · ${esc(miles(p.j.distanceMiles))}` : ''}<br><button type="button" class="linkish" data-emp="${esc(p.id)}">${p.j.careCategory === 'dishwashing' ? 'Restaurant info &amp; contact' : 'Employer info &amp; contact'}</button> · <a href="/job?id=${esc(p.id)}">View job</a></div>`;
  /** Job-type chips above the job seeker's recommendations, like category tabs. */
  const catChips = (current, sec) => `<nav class="chips" aria-label="Job type">${[['', 'My job types'], ...Object.entries(CATEGORY).filter(([k]) => k !== 'dishwashing'), ['all', 'All care jobs']]
    .map(([k, l]) => html`<a href="#${sec}${k ? `?cat=${k}` : ''}" ${current === k ? raw('aria-current="true"') : ''}>${l}</a>`).join('')}</nav>`;
  // ---------- Dishwashing jobs: ranked like a job-matching app, with a map ----------
  const FACTOR_LABEL = { availability: 'Schedule', distance: 'Distance', skills: 'Skills', experience: 'Experience', certifications: 'Certificates', pay: 'Pay' };
  const matchWord = s => (s >= 75 ? 'Strong match' : s >= 50 ? 'Good match' : 'Fair match');
  const SHIFT_LABEL = { morning: 'Morning (6am–12pm)', afternoon: 'Afternoon (12–5pm)', evening: 'Evening (5–10pm)', overnight: 'Overnight (10pm–6am)' };
  const dishCard = (j, extra = '') => {
    const f = j.match?.factors || {};
    const bars = Object.entries(FACTOR_LABEL).filter(([k]) => f[k]?.weight).map(([k, l]) => {
      const p = Math.round((f[k].score || 0) * 100);
      return html`<div class="jr-f" title="${f[k].detail}"><span>${l}</span><i><b style="width:${p}%" class="${p >= 75 ? 'hi' : p >= 50 ? 'mid' : 'lo'}"></b></i><em>${p}%</em></div>`;
    }).join('');
    const s = j.match?.score ?? 0;
    return html`<article class="jr" id="r-${j.id}" data-id="${j.id}">
      <div class="jr-main">
        <h3><a href="/job?id=${j.id}">${j.title}</a></h3>
        <p class="meta"><button type="button" class="emp-link" data-emp="${j.id}">${j.employer.name}</button>${j.employer.verified ? raw(' <span class="tick">Verified</span>') : ''} · ${j.location ? `${j.location.city}, ${j.location.state}` : ''}${j.distanceMiles != null ? ` · ${miles(j.distanceMiles)}` : ''}</p>
        <div class="jr-tags"><span>${EMPLOYMENT[j.employmentType] || ''}</span><span>${shortSchedule(j.schedule)}</span>${j.startDate ? raw(html`<span>Starts ${date(j.startDate)}</span>`) : ''}<span class="pay-tag">${pay(j.pay)}</span></div>
        <div class="jr-factors">${raw(bars)}</div>
        ${raw(matchWhy(j.match))}
        <div class="ractions">${raw(extra)}</div>
      </div>
      <div class="jr-score ${s >= 75 ? 'hi' : s >= 50 ? 'mid' : 'lo'}"><div class="ring" style="--p:${s}"><span>${s}%</span></div><b>${matchWord(s)}</b></div>
    </article>`;
  };
  /** Chip links that change one value in the section's hash and keep the others. */
  function hashChips(sec, q, key, options, label) {
    const cur = q.get(key) || '';
    return `<nav class="chips" aria-label="${esc(label)}">${options.map(([v, l]) => {
      const p = new URLSearchParams(q); if (v) p.set(key, v); else p.delete(key);
      return html`<a href="#${sec}${p.toString() ? '?' + p : ''}" ${cur === v ? raw('aria-current="true"') : ''}>${l}</a>`;
    }).join('')}</nav>`;
  }
  /** Before matching dishwashing jobs: available times, ZIP code and start date (the IP area suggests the ZIP). */
  function dishSetup(r) {
    const need = new Set(r.missing), p = r.profile, ip = r.ipArea;
    const step = (k, n, t) => html`<h3 class="step-h"><span class="num ${need.has(k) ? '' : 'done'}">${need.has(k) ? n : '✓'}</span>${t}</h3>`;
    main.innerHTML = h2('Dishwashing jobs') + html`<div class="card form-card dish-setup">
      <p class="lead">Tell us three things and we'll match you with dishwashing jobs nearby, ranked by how well each one fits, on a map.</p>
      <form id="dsf" novalidate>
        ${raw(step('availability', 1, 'When can you work?'))}<div id="dish-avail"></div>
        ${raw(step('zip', 2, 'Your ZIP code'))}
        <div class="grid2">${raw(field('dzip', 'ZIP code', input('dzip', p.zip || ip?.zip || '', 'inputmode="numeric" maxlength="5" placeholder="e.g. 10001" autocomplete="postal-code" required')))}
          <div class="ipbox">${ip ? raw(html`<p class="hint">${p.zip ? 'From your internet connection you seem to be near' : 'Filled in from your internet connection:'} <b>${ip.label}</b>. Change it if you want to work somewhere else.</p>${p.zip && p.zip !== ip.zip ? raw(html`<button type="button" class="btn line sm" id="use-ip" data-zip="${ip.zip}">Use ${ip.zip}</button>`) : ''}`) : raw('<p class="hint">We couldn\'t tell your area from your connection. Enter your ZIP code.</p>')}</div></div>
        ${raw(step('availableFrom', 3, 'When can you start?'))}
        <div class="grid2">${raw(field('dfrom', 'Earliest start date', input('dfrom', p.availableFrom || '', `type="date" min="${new Date().toISOString().slice(0, 10)}" required`)))}</div>
        <div class="sticky-save"><button class="btn main">Show my dishwashing matches</button></div>
      </form></div>`;
    const avail = availabilityEditor($('#dish-avail'), p.availability, { legend: 'Days and times you can work' });
    $('#use-ip')?.addEventListener('click', e => { $('#f-dzip').value = e.currentTarget.dataset.zip; });
    CJB.onSubmit($('#dsf'), async f => {
      const a = avail.read(), zip = f.elements.dzip.value.trim(), from = f.elements.dfrom.value;
      const errs = {};
      if (!Object.keys(a.days).length) errs.availability = 'Choose at least one day and time.';
      if (!/^\d{5}$/.test(zip)) errs.dzip = 'Enter a 5-digit ZIP code.';
      if (!from) errs.dfrom = 'Choose the earliest date you can start.';
      if (Object.keys(errs).length) { showErrors(f, { message: 'Please fill in all three.', fields: errs }); return; }
      await api.put('/api/caregiver/profile', { availability: a, zip, availableFrom: from, careCategories: [...new Set([...(p.careCategories || []), 'dishwashing'])] });
      toast('Saved. Here are your dishwashing matches.');
      CG.dish(new URLSearchParams());
    });
  }

  const cgItem = (c, extra = '') => html`<article class="item person" id="r-${c.id}">${c.photoUrl ? raw(html`<img class="avatar" src="${c.photoUrl}" alt="">`) : raw(html`<span class="avatar ph" aria-hidden="true">${c.name[0]}</span>`)}<div>
    <div class="rhead"><h3><a href="/caregiver?id=${c.id}">${c.name}</a></h3>${raw(matchPill(c.match))}</div>
    <p class="meta">${c.headline || ''}</p>
    <p class="meta"><b>${rate(c.rate)}</b> · ${c.experienceYears} yrs exp${c.distanceMiles != null ? ` · about ${miles(c.distanceMiles)}` : ''}${c.certifications?.length ? ` · ${c.certifications.join(', ')}` : ''}</p>
    ${c.availability || c.availableFrom ? raw(html`<p class="meta">Available: ${availabilityText(c.availability)}${c.availableFrom ? ` · Can start ${date(c.availableFrom)}` : ''}</p>`) : raw('<p class="meta muted">Availability private</p>')}
    ${raw(matchWhy(c.match))}<div class="ractions">${raw(extra)}</div></div></article>`;

  async function jobOptions(filter = j => j.status === 'published') {
    const { results } = await api.get('/api/employer/jobs');
    return results.filter(filter);
  }
  // ---------- What job seekers see about an employer ----------
  /** Employer form part: street address, hiring hours, and which contact details to show to job seekers. */
  function shareFields(p) {
    const home = !['business', 'agency', 'facility'].includes(p.orgType);
    return html`<fieldset class="group share-group"><legend>What job seekers see</legend>
      <p class="hint">${home
        ? 'You are a family: your home address is never public. Phone and email you turn on are shown only to job seekers who applied to your job or you invited; your street address only to someone with a scheduled interview or who you hired.'
        : 'Turned-on details are shown to signed-in job seekers when they open your business from a job. Job seekers can always message you.'}</p>
      <div class="grid2">${raw(field('streetAddress', home ? 'Street address (never public)' : 'Street address', input('streetAddress', p.streetAddress, 'maxlength="200" autocomplete="street-address" placeholder="123 Main St"')))}
        ${raw(field('hiringHours', 'Best time to call or stop by', input('hiringHours', p.hiringHours, 'maxlength="200" placeholder="Mon–Fri 2–4 pm"')))}</div>
      <div class="share-checks">${raw(check('sharePhone', 'true', 'Show my phone number', p.share?.phone))}${raw(check('shareEmail', 'true', 'Show my email', p.share?.email))}${raw(check('shareAddress', 'true', home ? 'Show my street address after an interview is set or I hire' : 'Show my street address', p.share?.address))}</div>
    </fieldset>`;
  }
  const readShare = f => ({
    streetAddress: f.elements.streetAddress.value.trim() || null, hiringHours: f.elements.hiringHours.value.trim() || null,
    share: { phone: f.elements.sharePhone.checked, email: f.elements.shareEmail.checked, address: f.elements.shareAddress.checked },
  });

  /** Job seeker opens an employer from a job: who they are, the open positions, and the contact details they may see. */
  async function employerDlg(jobId) {
    let d;
    try { d = await api.get(`/api/jobs/${jobId}/employer`); } catch (err) { toast(err.message); return; }
    const e = d.employer;
    openDlg(html`<div class="emp-info">
      <div class="ei-head">${e.logoUrl ? raw(html`<img class="avatar" src="${e.logoUrl}" alt="">`) : raw(html`<span class="avatar ph" aria-hidden="true">${e.name[0]}</span>`)}
        <h2>${e.name}</h2>
        <button type="button" class="x" data-close aria-label="Close">×</button></div>
      ${raw(CJB.employerInfoHtml(d))}
      <div class="dlg-actions">${d.canMessage ? raw(html`<button type="button" class="btn line" id="ei-msg">Message ${e.kind === 'home' ? 'the family' : 'the employer'}</button>`) : ''}
        ${d.relation.applicationStatus ? raw(html`<span class="badge s-${d.relation.applicationStatus}">${STATUS[d.relation.applicationStatus]}</span>`) : raw(html`<button type="button" class="btn main" id="ei-apply" data-apply="${d.jobId}" data-title="${d.openings.find(j => j.id === d.jobId)?.title || ''}">Apply</button>`)}</div>
    </div>`);
    $('#ei-msg', dlg)?.addEventListener('click', () => { dlg.close(); messageDlg(e.id, e.name, d.jobId); });
    $('#ei-apply', dlg)?.addEventListener('click', b => { dlg.close(); applyDlg(b.currentTarget); });
  }
  // Any element with data-emp="<job id>" (card names, map popups) opens the employer info.
  main.addEventListener('click', ev => {
    const t = ev.target.closest('[data-emp]');
    if (!t || user?.role !== 'caregiver') return;
    ev.preventDefault(); employerDlg(t.dataset.emp);
  });

  // Buttons under a job: our own Apply form for jobs posted here; a listing from another job site is applied to
  // on that site, so it gets "View and apply" (the job page links to the original listing).
  function jobButtons(j, label = 'Apply') {
    const save = html`<button type="button" class="btn line sm" data-save="${j.id}">Save</button>`;
    return j.sourceType === 'aggregated' || (j.applicationType && j.applicationType !== 'internal')
      ? html`<a class="btn main sm" href="/job?id=${j.id}">View and apply</a>` + save
      : j.easyApply === false ? html`<a class="btn main sm" href="/job?id=${j.id}">Details</a>` + save
      : html`<button type="button" class="btn main sm" data-apply="${j.id}" data-title="${j.title}">⚡ Easy Apply</button><a class="btn line sm" href="/job?id=${j.id}">Details</a>` + save;
  }

  // Job seeker applies without leaving the dashboard: the Easy Apply steps (js/easyapply.js).
  function applyDlg(btn) {
    const { apply: jobId } = btn.dataset;
    if (!user.verified) { toast('Verify your email first, then apply.'); return; }
    CJB.easyApply(jobId, {
      onDone: () => {
        const same = $$(`.rec-list [data-apply="${CSS.escape(jobId)}"]`);
        (same.length ? same : [btn]).forEach(b => b.replaceWith(Object.assign(document.createElement('span'), { className: 'badge s-submitted', textContent: 'Applied' })));
      },
    });
  }
  async function inviteDlg(caregiverId, name, jobId) {
    const [jobs, quota] = await Promise.all([jobOptions(), api.get('/api/employer/invitations/quota')]);
    if (!jobs.length) { toast('Publish a job first, then invite caregivers to it.'); return; }
    openDlg(html`<form novalidate><h2>Invite ${name} to apply</h2><p class="sub">${quota.remaining} of ${quota.limit} invitations left in this ${quota.windowDays}-day period.</p>${raw(needVerified())}
      ${raw(field('jobId', 'Job', select('jobId', jobs.map(j => [j.id, j.title]), jobId)))}${raw(field('message', 'Message (optional)', textarea('message', '', 4, 1000)))}
      <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main" ${quota.remaining ? '' : raw('disabled')}>Send invitation</button></div></form>`,
      async f => { const r = await api.post('/api/employer/invitations', { caregiverId, jobId: f.elements.jobId.value, message: f.elements.message.value.trim() || undefined }); toast(`Invitation sent. ${r.quota.remaining} left.`); });
  }
  // Opens the existing chat with this person, or a box to send the first message.
  async function messageDlg(recipientId, name, jobId) {
    const { results } = await api.get('/api/conversations').catch(() => ({ results: [] }));
    const found = results.find(c => c.other?.id === recipientId);
    if (found) { location.hash = `messages?c=${found.id}`; return; }
    openDlg(html`<form novalidate><h2>Message ${name}</h2>${raw(needVerified())}${raw(field('body', 'Message', textarea('body', '', 5, 5000)))}<div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Send</button></div></form>`,
      async f => { const r = await api.post('/api/conversations', { recipientId, jobId, body: f.elements.body.value.trim() }); location.hash = `messages?c=${r.conversationId}`; });
  }

  // A job is a Care job (a type of care, in Care Jobs) or a Special job (a job category, in Special Jobs).
  const CARE_KIND = '__care';   // the "Care" choice in the job category list (not a real category slug)
  function jobForm(j = {}, { jobCats = [], kind = 'care' } = {}) {
    const cats = Object.entries(CATEGORY), emps = Object.entries(EMPLOYMENT);
    const special = kind === 'special';
    return html`<form class="card form-card" id="jf" novalidate>
      ${raw(field('jobCategory', 'Job category', select('jobCategory', [['', 'Choose a job category...'], [CARE_KIND, 'Care (child, senior, adult or pet care, housekeeping, tutoring)'], ...jobCats.map(c => [c.slug, c.name])], j.id ? (special ? (j.category?.slug || '') : CARE_KIND) : ''), 'Care jobs appear in Care Jobs. Every other category appears in Special Jobs.'))}
      ${raw(field('title', 'Job title', input('title', j.title, `maxlength="120" placeholder="${special ? 'e.g. Warehouse associate, day shift' : 'e.g. After-school nanny for two kids'}"`)))}
      <div class="grid2"><div class="kind-care" ${j.id && !special ? '' : raw('hidden')}>${raw(field('careCategory', 'Type of care', select('careCategory', [['', 'Choose...'], ...cats], j.careCategory === 'other' ? '' : j.careCategory)))}</div>
        ${raw(field('employmentType', 'Employment type', select('employmentType', [['', 'Choose...'], ...emps], j.employmentType)))}</div>
      ${raw(field('description', 'Job description', textarea('description', j.description, 5, 5000)))}
      ${raw(field('responsibilities', 'Responsibilities (optional)', textarea('responsibilities', j.responsibilities, 3, 3000)))}
      <fieldset class="group"><legend>Requirements</legend>
        ${raw(field('skills', 'Required skills', input('skills', (j.skills || []).join(', ')), 'Separate with commas. Used to rank candidates.'))}
        <div class="grid2">${raw(field('certifications', 'Required certifications', input('certifications', (j.certifications || []).join(', '))))}${raw(field('experienceYears', 'Years of experience required', input('experienceYears', j.experienceYears ?? 0, 'type="number" min="0" max="40" step="0.5"')))}</div></fieldset>
      <fieldset class="group"><legend>Pay and benefits</legend><div class="grid3">${raw(field('payMin', 'Pay from ($)', input('payMin', j.pay?.min, 'type="number" min="0" step="0.5"')))}${raw(field('payMax', 'Pay up to ($)', input('payMax', j.pay?.max, 'type="number" min="0" step="0.5"')))}${raw(field('payUnit', 'Per', select('payUnit', [['hour', 'Hour'], ['year', 'Year']], j.pay?.unit || 'hour')))}</div>
        ${raw(field('benefits', 'Benefits (optional)', textarea('benefits', j.benefits, 2, 2000)))}</fieldset>
      <fieldset class="group"><legend>Schedule and start date</legend><div id="jgrid"></div>${raw(field('scheduleNote', 'Schedule notes (optional)', input('scheduleNote', j.scheduleNote, 'maxlength="300" placeholder="e.g. Breaks: 30 minutes for lunch"')))}
        <div class="grid3">${raw(field('startDate', 'Start date', input('startDate', j.startDate, 'type="date"')))}${raw(field('positions', 'Number of positions', input('positions', j.positions ?? 1, 'type="number" min="1" max="100"')))}${raw(field('deadline', 'Application deadline (optional)', input('deadline', j.deadline, 'type="date"')))}</div>
        ${raw(check('showStartDate', 'true', 'Show the start date to candidates', j.showStartDate ?? true))}</fieldset>
      <fieldset class="group"><legend>Location</legend>${raw(field('zip', special ? 'ZIP code where the work is' : 'ZIP code where care happens', input('zip', j.location?.zip, 'inputmode="numeric" maxlength="5"'), 'Job seekers see the city and an approximate map area, never the address.'))}
        <div class="fieldwrap"><span class="lab" id="wa-lab">Where the work happens</span><div class="seg-radio" role="radiogroup" aria-labelledby="wa-lab">${raw([['onsite', 'On site'], ['hybrid', 'Hybrid'], ['remote', 'Remote']].map(([v, l]) => html`<label><input type="radio" name="workArrangement" value="${v}" ${(j.workArrangement || 'onsite') === v ? raw('checked') : ''}> ${l}</label>`).join(''))}</div><p class="hint">Hybrid and remote jobs still need a ZIP code: job seekers see the city, and distance search uses it.</p></div></fieldset>
      <fieldset class="group ea-set"><legend>⚡ Easy Apply</legend>
        ${raw(check('easyApply', 'true', 'Take applications on SkiledJob with Easy Apply (job seekers apply in a few steps with their saved profile and resume)', j.easyApply ?? true))}
        <p class="hint">Turned off, job seekers message you instead of applying.</p>
        <div id="jq-wrap"><h4>Screening questions <small class="muted">optional, up to 10</small></h4><div id="jq"></div>
          <div class="jq-add"><button type="button" class="btn line sm" data-addq="text">+ Add a question</button><button type="button" class="btn line sm" data-addq="work_authorization">+ Work authorization</button><button type="button" class="btn line sm" data-addq="salary">+ Pay expectation</button><button type="button" class="btn line sm" data-addq="availability">+ Availability</button></div></div></fieldset>
      ${raw(check('allowReapply', 'true', 'Let applicants who withdrew apply again', j.allowReapply))}
      <div class="sticky-save"><button class="btn line" name="draft" value="1">Save as draft</button><button class="btn main" name="publish" value="1">${j.id ? 'Save changes' : 'Save and publish'}</button></div></form>`;
  }
  /** Screening questions editor for the job form. read() gives the list the API expects. */
  const Q_KINDS = [['text', 'Text answer'], ['yes_no', 'Yes / no'], ['choice', 'Multiple choice'], ['salary', 'Pay expectation'], ['availability', 'Availability'], ['work_authorization', 'Work authorization (yes / no)']];
  const Q_PRESET = { work_authorization: 'Are you legally allowed to work in the United States?', salary: 'What pay do you expect?', availability: 'When can you start, and which days and hours can you work?', text: '' };
  function questionsEditor(box, initial = []) {
    const row = (q = {}) => html`<div class="jq-row"><div class="grid3">
        <div class="fieldwrap wide2"><label class="lab">Question</label><input class="field" name="q-text" maxlength="300" value="${q.question || ''}" placeholder="e.g. Do you have a forklift certificate?"></div>
        <div class="fieldwrap"><label class="lab">Answer type</label><select class="field" name="q-kind">${Q_KINDS.map(([v, l]) => raw(html`<option value="${v}" ${q.kind === v ? raw('selected') : ''}>${l}</option>`))}</select></div></div>
      <div class="fieldwrap q-opts" ${q.kind === 'choice' ? '' : raw('hidden')}><label class="lab">Choices (separate with commas)</label><input class="field" name="q-options" maxlength="800" value="${(q.options || []).join(', ')}" placeholder="Morning, Evening, Overnight"></div>
      <div class="jq-foot"><label class="check"><input type="checkbox" name="q-required" ${q.required ? raw('checked') : ''}> Required</label><button type="button" class="linkish" data-rmq>Remove</button></div></div>`;
    const sync = () => {
      $$('.jq-row', box).forEach(r => { $('.q-opts', r).hidden = $('[name=q-kind]', r).value !== 'choice'; });
      $$('[data-addq]').forEach(b => (b.disabled = $$('.jq-row', box).length >= 10));
    };
    const add = q => { box.insertAdjacentHTML('beforeend', row(q)); sync(); };
    initial.forEach(add);
    box.addEventListener('change', sync);
    box.addEventListener('click', e => { if (e.target.closest('[data-rmq]')) { e.target.closest('.jq-row').remove(); sync(); } });
    $$('[data-addq]').forEach(b => b.addEventListener('click', () => {
      const kind = b.dataset.addq;
      add({ kind, question: Q_PRESET[kind], required: kind === 'work_authorization' });
      $$('.jq-row', box).at(-1).querySelector('[name=q-text]').focus();
    }));
    sync();
    return {
      read: () => $$('.jq-row', box).map(r => ({
        question: $('[name=q-text]', r).value.trim(), kind: $('[name=q-kind]', r).value, required: $('[name=q-required]', r).checked,
        options: $('[name=q-kind]', r).value === 'choice' ? $('[name=q-options]', r).value.split(',').map(x => x.trim()).filter(Boolean) : [],
      })).filter(q => q.question),
    };
  }
  function bindJobForm(existing) {
    const form = $('#jf');
    const qEditor = questionsEditor($('#jq'), existing?.questions || []);
    const syncEasy = () => { $('#jq-wrap').hidden = !form.elements.easyApply.checked; };
    form.elements.easyApply.addEventListener('change', syncEasy); syncEasy();
    const legendFor = k => (k === 'special' ? 'When is the work needed?' : 'When is care needed?');
    const kindNow = () => { const c = form.elements.jobCategory.value; return !c ? '' : c === CARE_KIND ? 'care' : 'special'; };
    const grid = availabilityEditor($('#jgrid'), existing?.schedule || {}, { name: 'schedule', legend: legendFor(kindNow()) });
    const syncKind = () => {
      const special = kindNow() === 'special';
      $('.kind-care', form).hidden = kindNow() !== 'care';
      const lg = $('#jgrid legend'); if (lg) lg.textContent = legendFor(kindNow());
      const zl = form.elements.zip?.closest('.fieldwrap')?.querySelector('label'); if (zl) zl.textContent = special ? 'ZIP code where the work is' : 'ZIP code where care happens';
      form.elements.title.placeholder = special ? 'e.g. Warehouse associate, day shift' : 'e.g. After-school nanny for two kids';
    };
    form.elements.jobCategory.addEventListener('change', syncKind);
    let submitter = 'publish';
    $$('.sticky-save button', form).forEach(b => b.addEventListener('click', () => (submitter = b.name)));
    CJB.onSubmit(form, async f => {
      const v = n => f.elements[n].value.trim();
      if (!kindNow()) throw new CJB.ApiError(400, 'Choose a job category.', { jobCategory: 'Choose a job category.' });
      const body = {
        title: v('title'), employmentType: v('employmentType') || undefined,
        ...(kindNow() === 'special' ? { careCategory: 'other', jobCategory: v('jobCategory') || null } : { careCategory: v('careCategory') || undefined, jobCategory: null }),
        description: v('description'), responsibilities: v('responsibilities') || null, benefits: v('benefits') || null,
        skills: tags(v('skills')), certifications: tags(v('certifications')), experienceYears: num(v('experienceYears')) ?? 0,
        payMin: num(v('payMin')), payMax: num(v('payMax')), payUnit: v('payUnit'), schedule: grid.read(), scheduleNote: v('scheduleNote') || null,
        startDate: v('startDate') || null, showStartDate: f.elements.showStartDate.checked, positions: num(v('positions')) ?? 1,
        deadline: v('deadline') || null, allowReapply: f.elements.allowReapply.checked, zip: v('zip'),
        easyApply: f.elements.easyApply.checked, questions: qEditor.read(), workArrangement: f.elements.workArrangement.value || 'onsite',
      };
      const saved = existing ? await api.put(`/api/employer/jobs/${existing.id}`, body) : await api.post('/api/employer/jobs', body);
      const job = saved.job;
      if (submitter === 'publish' && ['draft', 'rejected'].includes(job.status)) {
        try {
          const p = await api.post(`/api/employer/jobs/${job.id}/status`, { status: 'published' });
          toast(p.job.status === 'pending_approval' ? 'Saved. Your job will go live once our team approves it.' : 'Your job is live. Matching candidates nearby are being notified.');
        } catch (err) { toast(`Saved as a draft. ${err.message}`); }
      } else toast(existing ? 'Changes saved.' : 'Draft saved.');
      location.hash = 'jobs';
    });
  }

  const JOB_ACTIONS = {
    draft: [['published', 'Publish']], pending_approval: [['draft', 'Withdraw from review']], rejected: [['draft', 'Move to drafts to edit']],
    published: [['paused', 'Pause'], ['filled', 'Mark as filled'], ['expired', 'Close']], paused: [['published', 'Resume'], ['filled', 'Mark as filled'], ['expired', 'Close']],
    filled: [['published', 'Reopen']], expired: [['published', 'Repost']],
  };

  const EMP = {
    async profile() {
      const [{ profile: p }, jc] = await Promise.all([api.get('/api/employer/profile'), api.get('/api/job-categories').catch(() => ({ results: [] }))]);
      main.innerHTML = h2('Employer profile') + html`<form class="card form-card" id="ef" novalidate>
        <div class="photo-row">${p.logoUrl ? raw(html`<img class="avatar big" src="${p.logoUrl}" alt="Your logo or photo">`) : raw('<span class="avatar ph big" aria-hidden="true">?</span>')}
          <div><label class="lab" for="logo">Logo or photo</label><input type="file" id="logo" accept="image/jpeg,image/png,image/webp"></div></div>
        <div class="grid2">${raw(field('orgType', 'You are a', select('orgType', [['family', 'Family'], ['agency', 'Care agency'], ['facility', 'Care facility'], ['business', 'Business'], ['other', 'Other']], p.orgType)))}
        ${raw(field('orgName', 'Organization name (leave empty for families)', input('orgName', p.orgName, 'maxlength="120"')))}</div>
        <div class="grid2">${raw(field('contactPerson', 'Contact person', input('contactPerson', p.contactPerson, 'maxlength="120"')))}${raw(field('zip', 'ZIP code', input('zip', p.location?.zip, 'inputmode="numeric" maxlength="5" placeholder="e.g. 10001"'), p.location ? `${p.location.city}, ${p.location.state}` : ''))}</div>
        <fieldset class="group"><legend>Location</legend><div class="locpick" id="em-loc"></div></fieldset>
        <fieldset class="group" data-field="careCategories"><legend>Care jobs you post</legend><div class="checks">${Object.entries(CATEGORY).map(([k, l]) => raw(check('careCategories', k, l, (p.careCategories || []).includes(k))))}</div></fieldset>
        <fieldset class="group" data-field="jobCategories"><legend>Special jobs you post</legend><div class="checks">${(jc.results || []).map(c => raw(check('jobCategories', c.slug, c.name, (p.jobCategories || []).includes(c.slug))))}</div></fieldset>
        ${raw(field('description', 'About you', textarea('description', p.description, 4, 3000)))}
        <div class="grid3">${raw(field('phone', 'Phone', input('phone', p.phone, 'type="tel"')))}${raw(field('email', 'Email', input('email', p.email, 'type="email"')))}${raw(field('website', 'Website', input('website', p.website, 'type="url" placeholder="https://"')))}</div>
        ${raw(shareFields(p))}
        <div class="sticky-save"><button class="btn main">Save profile</button></div></form>
        <section class="card form-card"><h3>Verification <span class="badge v-${p.verificationStatus}">${{ unverified: 'Not verified', pending: 'Under review', verified: 'Verified', rejected: 'Not approved' }[p.verificationStatus]}</span></h3>
          <p class="hint">Agencies and businesses can upload a business license or registration to get a Verified badge. Only our team can see these files.</p>
          <ul class="docs">${p.verificationDocuments.map(d => raw(html`<li>${d.name} <small>${date(d.createdAt)}</small></li>`))}</ul>
          <label class="lab" for="vdoc">Upload a verification document (PDF, JPG, PNG)</label><input type="file" id="vdoc" accept="application/pdf,image/jpeg,image/png"></section>`;
      const picker = CJB.locationPicker($('#em-loc'), $('#ef').elements.zip, p.location, { place: 'your restaurant, business or home\'s' });
      CJB.onSubmit($('#ef'), async f => {
        const v = n => f.elements[n].value.trim();
        const pin = v('zip') ? picker.read() : undefined;
        await api.put('/api/employer/profile', { careCategories: checkedValues(f, 'careCategories'), jobCategories: checkedValues(f, 'jobCategories'), orgType: v('orgType'), orgName: v('orgName') || null, contactPerson: v('contactPerson') || undefined, description: v('description') || null, phone: v('phone') || null, email: v('email') || null, website: v('website') || null, zip: v('zip') || undefined, ...(pin !== undefined ? { manualLocation: pin } : {}), ...readShare(f) });
        toast('Profile saved.');
      });
      // Uploads change only that part of the page, so anything typed in the form stays.
      $('#logo').addEventListener('change', async e => {
        const el = e.target; if (!el.files[0]) return;
        try { const r = await api.upload('/api/employer/profile/logo', el.files[0]); setAvatar($('#ef .photo-row'), r.logoUrl, 'Your logo or photo'); toast('Logo updated.'); } catch (err) { toast(err.message); }
        el.value = '';
      });
      $('#vdoc').addEventListener('change', async e => {
        const el = e.target; if (!el.files[0]) return;
        try {
          const { document: d, profile: np } = await api.upload('/api/employer/verification-documents', el.files[0]);
          el.closest('section').querySelector('.docs').insertAdjacentHTML('beforeend', html`<li>${d.name} <small>${date(d.createdAt)}</small></li>`);
          const badge = el.closest('section').querySelector('h3 .badge');
          if (badge && np?.verificationStatus) { badge.className = `badge v-${np.verificationStatus}`; badge.textContent = { unverified: 'Not verified', pending: 'Under review', verified: 'Verified', rejected: 'Not approved' }[np.verificationStatus]; }
          toast('Document uploaded. Our team will review it.');
        } catch (err) { toast(err.message); }
        el.value = '';
      });
    },

    async post(q) {
      const editId = q.get('edit');
      const [existing, cats, prof, tpls] = await Promise.all([editId ? api.get(`/api/employer/jobs/${editId}`).then(r => r.job) : null,
        api.get('/api/job-categories').catch(() => ({ results: [] })), api.get('/api/employer/profile').catch(() => ({ profile: {} })),
        editId ? { results: [] } : api.get('/api/job-ad-templates').catch(() => ({ results: [] }))]);
      // A job ad template (made by our team in Admin → Job ad templates) fills the form; the employer edits it freely.
      const tpl = (tpls.results || []).find(t => t.id === q.get('tpl'));
      // New jobs start in the section the employer chose at sign-up (Special if they chose only Special job types).
      const p = prof.profile || {};
      const kind = existing ? (existing.careCategory === 'other' ? 'special' : 'care') : tpl ? tpl.kind : (q.get('kind') === 'special' || (p.jobCategories?.length && !p.careCategories?.length) ? 'special' : 'care');
      const fromTpl = tpl && {
        title: tpl.title, description: tpl.description, responsibilities: tpl.responsibilities, benefits: tpl.benefits, employmentType: tpl.employmentType,
        skills: tpl.skills, certifications: tpl.certifications, experienceYears: tpl.experienceYears,
        pay: { min: tpl.payMin, max: tpl.payMax, unit: tpl.payUnit }, payUnit: tpl.payUnit,
        careCategory: tpl.kind === 'care' ? tpl.careCategory : 'other', category: tpl.jobCategory ? { slug: tpl.jobCategory } : null,
      };
      const preset = existing || fromTpl || (kind === 'special' && p.jobCategories?.length === 1 ? { category: { slug: p.jobCategories[0] } } : kind === 'care' && p.careCategories?.length === 1 ? { careCategory: p.careCategories[0] } : {});
      const picker = !existing && tpls.results?.length ? html`<div class="card form-card tpl-pick"><label class="lab" for="tpl-sel">Start from a template</label>
        <select class="field" id="tpl-sel"><option value="">Blank job post</option>${tpls.results.map(t => raw(html`<option value="${t.id}" ${t.id === tpl?.id ? raw('selected') : ''}>${t.name}</option>`))}</select>
        <p class="hint">Ready-made job posts from our team. Choose one, then change anything you like before you publish.</p></div>` : '';
      main.innerHTML = h2(existing ? 'Edit job' : 'Post a job') + needVerified() + picker + jobForm(preset, { jobCats: cats.results || [], kind });
      $('#tpl-sel')?.addEventListener('change', e => { location.hash = e.target.value ? `post?tpl=${e.target.value}` : 'post'; });
      bindJobForm(existing);
    },

    async jobs() {
      const { results } = await api.get('/api/employer/jobs');
      main.innerHTML = h2('Manage jobs', '<a class="btn main sm" href="#post">Post a job</a>') + (results.length ? html`<div class="cards-list">${results.map(j => raw(html`<article class="item">
        <div class="rhead"><h3>${j.status === 'published' ? raw(html`<a href="/job?id=${j.id}">${j.title}</a>`) : j.title}</h3>${raw(statusBadge(j.status))}</div>
        <p class="meta">${CJB.catLabel(j)} · ${CJB.empLabel(j.employmentType)} · ${pay(j.pay)} · ${j.location ? `${j.location.city}, ${j.location.state}` : ''}</p>
        <p class="meta">${j.applicationCount} application${j.applicationCount === 1 ? '' : 's'}${j.publishedAt ? ` · Published ${date(j.publishedAt)}` : ''}${j.deadline ? ` · Closes ${date(j.deadline)}` : ''}${j.startDate ? ` · Starts ${date(j.startDate)}${j.showStartDate ? '' : ' (hidden)'}` : ''}</p>
        ${j.moderationNote ? raw(html`<p class="note">Note from our team: ${j.moderationNote}</p>`) : ''}
        <div class="ractions"><a class="btn line sm" href="#applications?job=${j.id}">Applicants</a>${j.status === 'published' ? raw(html`<a class="btn line sm" href="#recommended?job=${j.id}">Recommended candidates</a>`) : ''}<a class="btn line sm" href="#post?edit=${j.id}">Edit</a>
        ${(JOB_ACTIONS[j.status] || []).map(([s, l]) => raw(html`<button type="button" class="btn line sm" data-status="${j.id}:${s}">${l}</button>`))}
        ${j.status === 'draft' ? raw(html`<button type="button" class="linkish" data-delete="${j.id}">Delete</button>`) : ''}</div></article>`))}</div>`
        : empty("You haven't posted any jobs yet.", '<a class="btn main" href="#post">Post your first job</a>'));
      wire(main, {
        '[data-status]': b => { const [id, s] = b.dataset.status.split(':'); act(b, async () => { const r = await api.post(`/api/employer/jobs/${id}/status`, { status: s }); toast(`Job is now ${STATUS[r.job.status].toLowerCase()}.`); EMP.jobs(); }); },
        '[data-delete]': b => { if (confirm('Delete this draft?')) act(b, async () => { await api.del(`/api/employer/jobs/${b.dataset.delete}`); EMP.jobs(); }); },
      });
    },

    find() { location.href = '/search?type=caregivers'; },

    async dish() {
      const [{ results }, { profile }, ipRes] = await Promise.all([api.get('/api/employer/jobs'), api.get('/api/employer/profile'), fetch('/api/geo/ip', { credentials: 'same-origin' }).then(x => x.json()).catch(() => ({}))]);
      const mine = results.filter(j => j.careCategory === 'dishwashing');
      const ip = ipRes?.found ? ipRes : null;
      const zip = profile.location?.zip || ip?.zip || '';
      const today = new Date().toISOString().slice(0, 10);
      main.innerHTML = h2('Dishwasher hiring') + needVerified() + html`<div class="card form-card">
        <h3>Post a dishwasher job</h3><p class="hint">Job seekers are matched on your shifts, your restaurant's area and the start date, so those are required.</p>
        <form id="djf" novalidate>
          <div class="grid2">${raw(field('title', 'Job title', input('title', 'Dishwasher', 'maxlength="120" required')))}${raw(field('employmentType', 'Employment type', select('employmentType', Object.entries(EMPLOYMENT), 'part_time')))}</div>
          <div id="dgrid"></div>
          <div class="grid2">${raw(field('startDate', 'Start date', input('startDate', '', `type="date" min="${today}" required`)))}
            ${raw(field('zip', "Restaurant ZIP code", input('zip', zip, 'inputmode="numeric" maxlength="5" placeholder="e.g. 10001" required'), ip ? `From your internet connection you seem to be near ${ip.city}, ${ip.state} ${ip.zip}.` : ''))}</div>
          <div class="grid2">${raw(field('payMin', 'Pay from ($/hr)', input('payMin', '', 'type="number" min="0" step="0.25"')))}${raw(field('payMax', 'Pay up to ($/hr)', input('payMax', '', 'type="number" min="0" step="0.25"')))}</div>
          <div class="grid2">${raw(field('positions', 'Openings', input('positions', 1, 'type="number" min="1" max="100"')))}${raw(field('skills', 'Skills', input('skills', 'Dishwashing, Kitchen cleaning')))}</div>
          ${raw(field('description', 'Description', textarea('description', 'Keep dishes, pots and kitchen tools clean and ready during service. Help keep the kitchen tidy and take out trash and recycling.', 4, 5000)))}
          <div class="sticky-save"><button class="btn main" value="publish">Publish job</button> <button class="btn line" value="draft">Save draft</button></div>
        </form></div>
        <form class="card form-card" id="dsf" novalidate><h3>Your restaurant, as job seekers see it</h3>
          <div class="grid2">${raw(field('orgName', 'Restaurant name', input('orgName', profile.orgName, 'maxlength="120"')))}${raw(field('contactPerson', 'Contact person', input('contactPerson', profile.contactPerson, 'maxlength="120"')))}</div>
          <div class="grid2">${raw(field('phone', 'Phone', input('phone', profile.phone, 'type="tel"')))}${raw(field('email', 'Email', input('email', profile.email, 'type="email"')))}</div>
          ${raw(shareFields({ ...profile, orgType: 'business' }))}
          <button class="btn line">Save restaurant details</button></form>
        <h3>Your dishwasher jobs</h3>` +
        (mine.length ? html`<div class="cards-list">${mine.map(j => raw(html`<article class="item"><div class="rhead"><h3>${j.title}</h3>${raw(statusBadge(j.status))}</div>
          <p class="meta">${shortSchedule(j.schedule)}${j.startDate ? ` · Starts ${date(j.startDate)}` : ''} · ${pay(j.pay)} · ${j.location ? `${j.location.city}, ${j.location.state} ${j.location.zip}` : ''}</p>
          <p class="meta">${j.applicationCount} application${j.applicationCount === 1 ? '' : 's'}</p>
          <div class="ractions">${j.status === 'published' ? raw(html`<a class="btn main sm" href="#recommended?job=${j.id}">See matching job seekers on the map</a>`) : ''}<a class="btn line sm" href="#applications?job=${j.id}">Applications</a><a class="btn line sm" href="#post?edit=${j.id}">Edit</a></div></article>`))}</div>`
          : empty('No dishwasher jobs yet. Post one above.'));
      CJB.onSubmit($('#dsf'), async sf => {
        const v = n => sf.elements[n].value.trim();
        await api.put('/api/employer/profile', { orgName: v('orgName') || null, contactPerson: v('contactPerson') || undefined, phone: v('phone') || null, email: v('email') || null, ...(['business', 'agency', 'facility'].includes(profile.orgType) ? {} : { orgType: 'business' }), ...readShare(sf) });
        toast('Restaurant details saved.');
      });
      const grid = weekGrid($('#dgrid'), {}, { name: 'schedule', legend: 'Shifts you need covered' });
      const f = $('#djf');
      let submitter = 'publish';
      $$('button[value]', f).forEach(b => b.addEventListener('click', () => (submitter = b.value)));
      CJB.onSubmit(f, async () => {
        const v = n => f.elements[n].value.trim();
        const job = (await api.post('/api/employer/jobs', {
          title: v('title'), careCategory: 'dishwashing', employmentType: v('employmentType'), description: v('description'),
          skills: tags(v('skills')), certifications: [], experienceYears: 0, payMin: num(v('payMin')), payMax: num(v('payMax')), payUnit: 'hour',
          schedule: grid.read(), startDate: v('startDate') || null, positions: num(v('positions')) ?? 1, zip: v('zip'),
        })).job;
        if (submitter === 'publish') {
          try {
            const p = await api.post(`/api/employer/jobs/${job.id}/status`, { status: 'published' });
            toast(p.job.status === 'pending_approval' ? 'Saved. Your job will go live once our team approves it.' : 'Your dishwasher job is live. Matching job seekers nearby are being notified.');
          } catch (err) { toast(`Saved as a draft. ${err.message}`); }
        } else toast('Draft saved.');
        EMP.dish();
      });
    },

    async recommended(q) {
      const jobs = await jobOptions();
      if (!jobs.length) { main.innerHTML = h2('Recommended candidates') + empty('Publish a job to see candidates ranked for it.', '<a class="btn main" href="#post">Post a job</a>'); return; }
      const jobId = q.get('job') && jobs.some(j => j.id === q.get('job')) ? q.get('job') : jobs[0].id;
      const radius = q.get('radius') || '';
      const r = await api.get(`/api/employer/jobs/${jobId}/recommended-caregivers?pageSize=50${radius ? '&radius=' + radius : ''}${q.get('all') ? '&allCategories=true' : ''}`);
      main.innerHTML = h2('Recommended candidates', radiusPicker(r.radius, 'recommended', q.get('all')).replace('<form class="radius"', `<form class="radius" data-job="${esc(jobId)}"`)) +
        html`<form class="inline-pick"><label for="pick-job">For job</label>${raw(select('pickjob', jobs.map(j => [j.id, j.title]), jobId).replace('id="f-pickjob"', 'id="pick-job"'))}</form>
        <p class="muted rec-sum"><b>${r.total} ${r.total === 1 ? 'candidate' : 'candidates'}</b> within ${r.radius} miles, ranked by distance from the job, required skills, experience, availability and start date, certifications and pay. Rankings help you decide; they never reject anyone automatically.</p>` +
        (r.results.length ? splitView(r.results.map(c => cgTile(c, html`${c.applied ? raw('<span class="badge s-submitted">Applied</span>') : c.invited ? raw('<span class="badge s-sent">Invited</span>') : raw(html`<button type="button" class="btn main sm" data-invite="${c.id}" data-name="${c.name}">Invite to apply</button>`)}<a class="btn line sm" href="/caregiver?id=${c.id}">Profile</a><button type="button" class="btn line sm" data-msg="${c.id}" data-name="${c.name}">Message</button><button type="button" class="linkish" data-savecg="${c.id}">Save</button>`)).join(''), 'Map of recommended candidates')
          : empty('No candidates match within this distance yet.', html`<a class="btn line" href="#recommended?job=${jobId}&radius=50&all=1">Widen the search</a>`));
      $('#pick-job').addEventListener('change', e => { location.hash = `recommended?job=${e.target.value}`; });
      if (r.results.length) {
        const m = makeMap($('#dmap'), { legend: true });
        m.show(r.origin, r.radius,
          r.results.filter(c => c.mapPoint).map(c => ({ id: c.id, lat: c.mapPoint.lat, lng: c.mapPoint.lng, score: c.match?.score, name: c.name, c })),
          p => `<div class="pop"><b>${esc(p.c.name)}</b>${p.score != null ? ` · ${p.score}% fit` : ''}<br>${esc(p.c.headline || '')}<br>${esc(rate(p.c.rate))}${p.c.distanceMiles != null ? ` · about ${esc(miles(p.c.distanceMiles))}` : ''}<br><a href="/caregiver?id=${esc(p.id)}">View profile</a></div>`,
          pinClick);
        linkMap(m);
      }
      wireRadius('recommended');
      wireCaregiverActions(jobId);
    },

    async map(q) {
      const jobs = await jobOptions(j => j.location);
      const jobId = q.get('job') || jobs.find(j => j.status === 'published')?.id || jobs[0]?.id;
      const job = jobs.find(j => j.id === jobId);
      const { profile } = await api.get('/api/employer/profile');
      const zip = q.get('zip') || job?.location?.zip || profile.location?.zip || '';
      const radius = q.get('radius') || 25;
      main.innerHTML = h2('Candidates map') + html`<form class="card searchbar mini" id="mf" novalidate><div class="row1">
        ${raw(field('mzip', 'ZIP code (your job location)', input('mzip', zip, 'inputmode="numeric" maxlength="5"')))}
        ${raw(field('mrad', 'Distance', select('mrad', [['5', '5 miles'], ['10', '10 miles'], ['25', '25 miles'], ['50', '50 miles'], ['custom', 'Custom']], [5, 10, 25, 50].includes(+radius) ? radius : 'custom')))}
        ${raw(field('mcustom', 'Miles', input('mcustom', radius, 'type="number" min="1" max="100"')))}
        ${raw(field('mskills', 'Skills', input('mskills', q.get('skills') || '', 'placeholder="comma-separated"')))}
        ${raw(field('mcerts', 'Certifications', input('mcerts', q.get('certifications') || '')))}
        ${raw(field('mexp', 'Min. years', input('mexp', q.get('minExperience') || '', 'type="number" min="0"')))}
        ${raw(field('mavail', 'Can start by', input('mavail', q.get('availableBy') || '', 'type="date"')))}
        <button class="btn main">Search</button></div></form><p class="count" id="mcount"></p><div class="rec-split"><div class="rec-list" id="mlist"></div><div class="rec-mapcol"><div class="map rec-map" id="dmap" role="region" aria-label="Map of caregivers near you"></div></div></div>`;
      const f = $('#mf');
      const customWrap = f.elements.mcustom.closest('.fieldwrap');
      const sync = () => (customWrap.hidden = f.elements.mrad.value !== 'custom'); f.elements.mrad.addEventListener('change', sync); sync();
      f.addEventListener('submit', e => {
        e.preventDefault();
        const p = new URLSearchParams({ zip: f.elements.mzip.value.trim(), radius: f.elements.mrad.value === 'custom' ? f.elements.mcustom.value || 25 : f.elements.mrad.value });
        for (const [k, n] of [['skills', 'mskills'], ['certifications', 'mcerts'], ['minExperience', 'mexp'], ['availableBy', 'mavail']]) if (f.elements[n].value) p.set(k, f.elements[n].value.trim());
        if (jobId) p.set('job', jobId);
        location.hash = `map?${p}`;
      });
      if (!zip) { $('#mlist').innerHTML = empty('Enter a ZIP code to see candidates nearby.'); return; }
      const sq = new URLSearchParams({ zip, radius, pageSize: 50 });
      for (const k of ['skills', 'certifications', 'minExperience', 'availableBy']) if (q.get(k)) sq.set(k, q.get(k));
      try {
        const [list, pts] = await Promise.all([api.get(`/api/caregivers/nearby?${sq}`), api.get(`/api/caregivers/map?${sq}`)]);
        $('#mcount').textContent = `${list.total} candidates within ${list.radius} miles of ${list.origin.label}. Pins show approximate areas.`;
        $('#mlist').innerHTML = list.results.map(c => cgTile(c, html`<button type="button" class="btn main sm" data-invite="${c.id}" data-name="${c.name}">Invite</button><a class="btn line sm" href="/caregiver?id=${c.id}">Profile</a>`)).join('') || empty('No candidates in this area yet. Try a larger distance.');
        const m = makeMap($('#dmap'), { legend: false });
        m?.show(list.origin, list.radius, pts.points,
          p => `<div class="pop"><b>${esc(p.name)}</b><br>${esc(p.headline || '')}<br>${esc(rate(p.rate))}<br><a href="/caregiver?id=${esc(p.id)}">View profile</a></div>`,
          pinClick);
        if (m) linkMap(m);
        wireCaregiverActions(jobId);
      } catch (err) { $('#mlist').innerHTML = empty(err.message); }
    },

    async applications(q) {
      const jobs = await jobOptions(() => true);
      const jobId = q.get('job') || '', status = q.get('status') || '', sort = q.get('sort') || 'newest';
      const p = new URLSearchParams({ sort }); if (jobId) p.set('jobId', jobId); if (status) p.set('status', status);
      const [{ results }, convs] = await Promise.all([api.get(`/api/employer/applications?${p}`), conversations()]);
      const statuses = ['submitted', 'under_review', 'shortlisted', 'interview_requested', 'interview_scheduled', 'accepted', 'rejected', 'withdrawn'];
      main.innerHTML = h2('Applications') + inboxTabs('applications', unreadOf(convs)) + html`<form class="filters-row" id="af">
        <label>Job ${raw(select('job', [['', 'All jobs'], ...jobs.map(j => [j.id, j.title])], jobId))}</label>
        <label>Status ${raw(select('status', [['', 'All active'], ...statuses.map(s => [s, STATUS[s]])], status))}</label>
        <label>Sort ${raw(select('sort', [['newest', 'Newest'], ['oldest', 'Oldest'], ['match', 'Best match'], ['experience', 'Most experience']], sort))}</label></form>` +
        (results.length ? html`<div class="cards-list">${results.map(a => raw(cgItem({ ...a.caregiver, match: a.matchScore != null ? { score: a.matchScore, reasons: [], gaps: [] } : null }, html`
          <span class="app-meta">${raw(statusBadge(a.status))} <small>${a.job.title} · applied ${date(a.appliedAt)}${a.reference ? ` · No. ${a.reference}` : ''}${a.answerCount ? ` · ${a.answerCount} answers` : ''}${a.hasResume ? ' · resume attached' : ''}</small></span>
          ${a.coverNote ? raw(html`<blockquote>${a.coverNote}</blockquote>`) : ''}
          <button type="button" class="btn main sm" data-view="${a.id}">View application</button>
          <a class="btn line sm" href="/caregiver?id=${a.caregiver.id}" data-open="${a.id}">View profile</a>
          <button type="button" class="btn main sm" data-msg="${a.caregiver.id}" data-name="${a.caregiver.name}" data-job="${a.job.id}">Chat</button>
          ${['withdrawn', 'accepted', 'rejected'].includes(a.status) ? '' : raw(html`
            ${a.status !== 'shortlisted' ? raw(html`<button type="button" class="btn line sm" data-app="${a.id}:shortlisted">Shortlist</button>`) : ''}
            <button type="button" class="btn line sm" data-interview="${a.id}" data-name="${a.caregiver.name}">Request interview</button>
            <button type="button" class="btn main sm" data-app="${a.id}:accepted">Hire</button>
            <button type="button" class="btn line sm" data-app="${a.id}:rejected">Reject</button>`)}
          ${a.status === 'accepted' ? raw(html`<button type="button" class="btn line sm" data-review="${a.id}">Review candidate</button>`) : ''}`)))}</div>`
          : empty('No applications yet. Invite recommended candidates to apply.', '<a class="btn main" href="#recommended">See recommended candidates</a>'));
      $('#af').addEventListener('change', e => { const f = e.currentTarget; const n = new URLSearchParams(); for (const k of ['job', 'status', 'sort']) if (f.elements[k].value) n.set(k, f.elements[k].value); location.hash = `applications?${n}`; });
      wire(main, {
        '[data-open]': (a, e) => { e.preventDefault(); api.get(`/api/employer/applications/${a.dataset.open}`).finally(() => (location.href = a.href)); },
        '[data-app]': b => {
          const [id, s] = b.dataset.app.split(':');
          if (s === 'rejected' && !confirm("Reject this application? We'll let the caregiver know.")) return;
          if (s === 'accepted' && !confirm('Hire this candidate? We\'ll let them know they were accepted.')) return;
          act(b, async () => { await api.post(`/api/employer/applications/${id}/status`, { status: s }); toast(`Marked as ${STATUS[s].toLowerCase()}.`); route(); });
        },
        '[data-interview]': b => interviewDlg(b.dataset.interview, b.dataset.name),
        '[data-view]': b => employerApplicationDlg(b.dataset.view),
        '[data-msg]': b => messageDlg(b.dataset.msg, b.dataset.name, b.dataset.job),
        '[data-review]': b => reviewDlg(b.dataset.review),
      });
      markChats(convs);
    },

    async invitations() {
      const { results, quota } = await api.get('/api/employer/invitations');
      main.innerHTML = h2('Invitations') + html`<p class="quota"><b>${quota.remaining}</b> of ${quota.limit} invitations left in this ${quota.windowDays}-day period (${quota.plan === 'paid' ? 'Paid' : 'Free'} plan).${quota.nextSlotAt ? ` Next one frees up ${date(quota.nextSlotAt)}.` : ''} ${quota.plan === 'free' ? raw('<a href="#subscription">See plans</a>') : ''}</p>` +
        (results.length ? html`<table class="table"><thead><tr><th>Candidate</th><th>Job</th><th>Sent</th><th>Status</th></tr></thead><tbody>${results.map(i => raw(html`<tr><td><a href="/caregiver?id=${i.caregiver.id}">${i.caregiver.name}</a></td><td>${i.job.title}</td><td>${date(i.createdAt)}</td><td>${raw(statusBadge(i.status))}</td></tr>`))}</tbody></table>`
          : empty("You haven't invited anyone yet.", '<a class="btn main" href="#recommended">See recommended candidates</a>'));
    },

    async saved() {
      const { results } = await api.get('/api/employer/saved-caregivers');
      main.innerHTML = h2('Saved candidates') + (results.length ? html`<div class="cards-list">${results.map(c => raw(cgItem(c, html`<a class="btn line sm" href="/caregiver?id=${c.id}">View profile</a><button type="button" class="btn main sm" data-invite="${c.id}" data-name="${c.name}">Invite</button><button type="button" class="linkish" data-unsave="${c.id}">Remove</button>`)))}</div>` : empty('No saved candidates yet.', '<a class="btn main" href="/search?type=caregivers">Find candidates</a>'));
      wireCaregiverActions();
      wire(main, { '[data-unsave]': b => act(b, async () => { await api.del(`/api/employer/saved-caregivers/${b.dataset.unsave}`); EMP.saved(); }) });
    },

    async subscription() {
      const [s, intro] = await Promise.all([api.get('/api/employer/subscription'), CJB.introBanner('employer')]);
      main.innerHTML = h2('Subscription') + intro + html`<div class="cards three plans">
        <div class="card ${s.plan === 'free' ? 'current' : ''}"><h3>Free</h3><p class="price">$0</p><ul><li>Post jobs and receive applications</li><li>Recommended candidates and map search</li><li>${s.invitations.plan === 'free' ? s.invitations.limit : 2} invitations every ${s.invitations.windowDays} days</li></ul>${s.plan === 'free' ? raw('<p class="badge s-accepted">Your plan</p>') : ''}</div>
        <div class="card ${s.plan === 'paid' ? 'current' : ''}"><h3>Paid</h3><p class="price">${s.pricing?.paid_monthly_usd != null ? `$${s.pricing.paid_monthly_usd}/mo` : 'Pricing coming soon'}</p><ul><li>Everything in Free</li><li>50 invitations every ${s.invitations.windowDays} days</li></ul>${s.plan === 'paid' ? raw(html`<p class="badge s-accepted">Your plan${s.endsAt ? ` until ${date(s.endsAt)}` : ''}</p>`) : raw('<a class="btn line" href="/help#contact">Contact us to upgrade</a>')}</div></div>
        <p class="quota">This period: <b>${s.invitations.used}</b> of ${s.invitations.limit} invitations used.</p>
        <p class="hint">Online payment isn't available yet. Our team activates paid plans.</p>`;
    },
  };

  function wireCaregiverActions(jobId) {
    wire(main, {
      '[data-invite]': b => inviteDlg(b.dataset.invite, b.dataset.name, jobId).catch(err => toast(err.message)),
      '[data-msg]': b => messageDlg(b.dataset.msg, b.dataset.name, jobId),
      '[data-savecg]': b => act(b, async () => { await api.put(`/api/employer/saved-caregivers/${b.dataset.savecg}`); b.textContent = 'Saved'; b.disabled = true; }),
    });
  }

  start();
})();
