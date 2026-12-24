// Shared helpers for every page: talking to the API, showing errors, the signed-in header,
// the weekly availability grid and maps. Exposed as window.CJB.
(() => {
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const state = { me: undefined, csrf: null, mePromise: null };

  class ApiError extends Error {
    constructor(status, message, fields, code) { super(message); this.status = status; this.fields = fields || {}; this.code = code; }
  }

  async function request(method, url, body, { form } = {}) {
    if (method !== 'GET' && !state.csrf && !/\/api\/(auth\/(login|register|password\/(forgot|reset))|admin\/auth\/login)$/.test(url)) {
      await (url.startsWith('/api/admin') ? request('GET', '/api/admin/auth/me').catch(() => {}) : me());
    }
    const opts = { method, headers: { Accept: 'application/json' }, credentials: 'same-origin' };
    if (state.csrf && method !== 'GET') opts.headers['X-CSRF-Token'] = state.csrf;
    if (form) opts.body = form;
    else if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    let res;
    try { res = await fetch(url, opts); } catch { throw new ApiError(0, "We couldn't reach the server. Check your connection and try again."); }
    let data = {};
    try { data = await res.json(); } catch {
      // A non-JSON error means the page is being served without the backend (e.g. a plain file server).
      if (!res.ok && [404, 405, 501].includes(res.status)) throw new ApiError(res.status, "The account service isn't running. Start the backend server (see README) and try again.");
    }
    if (data.csrfToken) state.csrf = data.csrfToken;
    if (!res.ok) {
      const msg = data.error || (res.status >= 500 ? 'Something went wrong on our side. Please try again.' : 'That didn\'t work. Please try again.');
      throw new ApiError(res.status, msg, data.fields, data.code);
    }
    return data;
  }
  const api = {
    get: url => request('GET', url),
    post: (url, body = {}) => request('POST', url, body),
    put: (url, body = {}) => request('PUT', url, body),
    patch: (url, body = {}) => request('PATCH', url, body),
    del: url => request('DELETE', url),
    upload: (url, file) => { const f = new FormData(); f.append('file', file); return request('POST', url, undefined, { form: f }); },
  };

  /** The signed-in user, or null. Cached for the page. */
  function me(force = false) {
    if (!force && state.me !== undefined) return Promise.resolve(state.me);
    if (!force && state.mePromise) return state.mePromise;
    state.mePromise = request('GET', '/api/auth/me').then(d => (state.me = d.user)).catch(() => (state.me = null));
    return state.mePromise;
  }
  const setMe = u => { state.me = u; };

  /** Send people to log in (and back here afterwards) when a page needs an account. */
  async function requireUser(role) {
    const u = await me();
    if (!u) { location.href = 'login.html?next=' + encodeURIComponent(location.pathname.split('/').pop() + location.search + location.hash); return new Promise(() => {}); }
    if (role && u.role !== role) { location.href = 'dashboard.html'; return new Promise(() => {}); }
    return u;
  }

  // ---------- Safe output ----------
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  /** Tagged template that escapes every value: html`<b>${name}</b>`. Use raw() for trusted markup. */
  const RAW = Symbol('raw');
  const raw = s => ({ [RAW]: s });
  const html = (strings, ...vals) => strings.reduce((out, s, i) => {
    const v = vals[i - 1];
    const val = v && v[RAW] !== undefined ? v[RAW] : Array.isArray(v) ? v.map(x => (x && x[RAW] !== undefined ? x[RAW] : esc(x))).join('') : esc(v);
    return out + val + s;
  });

  // ---------- Forms ----------
  function clearErrors(form) {
    $$('.err[data-for]', form).forEach(e => e.remove());
    $$('[aria-invalid]', form).forEach(e => e.removeAttribute('aria-invalid'));
    const top = $('.form-error', form); if (top) top.textContent = '';
  }
  /** Show an API error next to the matching fields (by name), plus a message at the top. */
  function showErrors(form, err) {
    clearErrors(form);
    let first = null;
    for (const [name, msg] of Object.entries(err.fields || {})) {
      const el = form.elements[name.split('.')[0]] || $(`[data-field="${name.split('.')[0]}"]`, form);
      const target = el instanceof RadioNodeList ? el[0]?.closest('fieldset') || el[0] : el;
      if (!target) continue;
      if (target.setAttribute) target.setAttribute('aria-invalid', 'true');
      const p = document.createElement('p'); p.className = 'err'; p.dataset.for = name; p.textContent = msg;
      (target.closest('.fieldwrap') || target).after(p);
      first ??= target;
    }
    let top = $('.form-error', form);
    if (!top) { top = document.createElement('p'); top.className = 'err form-error'; top.setAttribute('role', 'alert'); form.prepend(top); }
    top.textContent = err.message;
    (first?.focus ? first : top).focus?.();
  }
  /** Disable a button while an async action runs. */
  async function busy(btn, fn, label = 'Please wait...') {
    const text = btn.textContent; btn.disabled = true; btn.textContent = label; btn.setAttribute('aria-busy', 'true');
    try { return await fn(); } finally { btn.disabled = false; btn.textContent = text; btn.removeAttribute('aria-busy'); }
  }
  /** Submit handler that shows errors and disables the submit button. */
  function onSubmit(form, fn) {
    form.addEventListener('submit', async e => {
      e.preventDefault();
      clearErrors(form);
      const btn = $('button[type=submit], button:not([type])', form);
      try { await busy(btn, () => fn(form)); } catch (err) { if (err instanceof ApiError) showErrors(form, err); else { console.error(err); showErrors(form, new ApiError(0, 'Something went wrong. Please try again.')); } }
    });
  }
  const tags = s => String(s || '').split(',').map(x => x.trim()).filter(Boolean);
  const num = v => (v === '' || v == null ? null : Number(v));

  let toastTimer;
  function toast(msg) {
    let t = $('.toast');
    if (!t) { t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); document.body.append(t); }
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 4000);
  }

  // ---------- Labels and formatting ----------
  const CATEGORY = { 'child-care': 'Child care', 'senior-care': 'Senior care', 'adult-care': 'Adult care', 'pet-care': 'Pet care', housekeeping: 'Housekeeping', tutoring: 'Tutoring' };
  const EMPLOYMENT = { full_time: 'Full-time', part_time: 'Part-time', occasional: 'Occasional', live_in: 'Live-in', temporary: 'Temporary' };
  const DAYS = [['mon', 'Mon'], ['tue', 'Tue'], ['wed', 'Wed'], ['thu', 'Thu'], ['fri', 'Fri'], ['sat', 'Sat'], ['sun', 'Sun']];
  const SLOTS = [['morning', 'Morning', '6am-12pm'], ['afternoon', 'Afternoon', '12-5pm'], ['evening', 'Evening', '5-10pm'], ['overnight', 'Overnight', '10pm-6am']];
  const STATUS = {
    submitted: 'Submitted', under_review: 'Under review', shortlisted: 'Shortlisted', interview_requested: 'Interview requested',
    interview_scheduled: 'Interview scheduled', accepted: 'Accepted', rejected: 'Not selected', withdrawn: 'Withdrawn',
    draft: 'Draft', pending_approval: 'Waiting for approval', published: 'Published', paused: 'Paused', filled: 'Filled', expired: 'Closed',
    sent: 'Sent', viewed: 'Viewed', declined: 'Declined', requested: 'Requested', scheduled: 'Scheduled', reschedule_requested: 'New time suggested',
    cancelled: 'Cancelled', completed: 'Completed',
  };
  const money = n => (n == null ? '' : '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: n % 1 ? 2 : 0 }));
  function pay(p) {
    if (!p || (p.min == null && p.max == null)) return 'Pay not listed';
    const unit = p.unit === 'year' ? '/yr' : '/hr';
    return p.min != null && p.max != null && p.min !== p.max ? `${money(p.min)}-${money(p.max)}${unit}` : `${money(p.max ?? p.min)}${unit}`;
  }
  const rate = r => (!r || r.min == null ? 'Rate not listed' : r.max && r.max !== r.min ? `${money(r.min)}-${money(r.max)}/hr` : `From ${money(r.min)}/hr`);
  const date = d => (d ? new Date(d.length === 10 ? d + 'T00:00:00' : d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '');
  const dateTime = d => (d ? new Date(d).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
  const ago = d => { const s = (Date.now() - new Date(d)) / 1000; return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : date(d); };
  const miles = m => (m == null ? '' : `${m < 0.1 ? '< 0.1' : m} mi`);
  const statusBadge = s => html`<span class="badge s-${s}">${STATUS[s] || s}</span>`;
  function scheduleText(g) {
    const days = DAYS.filter(([k]) => g?.[k]?.length);
    if (!days.length) return 'Flexible';
    return days.map(([k, l]) => `${l} ${g[k].map(s => SLOTS.find(x => x[0] === s)?.[1].toLowerCase()).join('/')}`).join(', ');
  }

  /** Weekly grid of checkboxes. read() returns { mon: ['morning'], ... }. */
  function weekGrid(container, value = {}, { name = 'grid', legend = 'Weekly availability' } = {}) {
    container.innerHTML = html`<fieldset class="week" data-field="${name}"><legend>${legend}</legend><div class="week-scroll"><table><thead><tr><th scope="col"><span class="sr">Time</span></th>${DAYS.map(([, l]) => raw(html`<th scope="col">${l}</th>`))}</tr></thead><tbody>${SLOTS.map(([s, l, hint]) => raw(html`<tr><th scope="row">${l}<small>${hint}</small></th>${DAYS.map(([d, dl]) => raw(html`<td><label><input type="checkbox" data-d="${d}" data-s="${s}" ${value?.[d]?.includes(s) ? raw('checked') : ''}><span class="sr">${dl} ${l}</span></label></td>`))}</tr>`))}</tbody></table></div></fieldset>`;
    return { read: () => { const g = {}; $$('input:checked', container).forEach(i => (g[i.dataset.d] ??= []).push(i.dataset.s)); return g; } };
  }
  /** Read-only version of the grid. */
  const weekView = g => html`<table class="week view"><thead><tr><th></th>${DAYS.map(([, l]) => raw(html`<th scope="col">${l}</th>`))}</tr></thead><tbody>${SLOTS.map(([s, l]) => raw(html`<tr><th scope="row">${l}</th>${DAYS.map(([d]) => raw(g?.[d]?.includes(s) ? '<td class="on"><span class="sr">available</span>&#10003;</td>' : '<td></td>'))}</tr>`))}</tbody></table>`;

  // ---------- Exact weekly availability with a time zone ----------
  // Value: { tz: 'America/Chicago', days: { mon: [{ from: '09:00', to: '17:00' }] } }. Profiles saved before this
  // format hold the older shift grid ({ mon: ['morning'] }): shown as before, and turned into times when edited.
  const TIME_ZONES = [['America/New_York', 'Eastern Time'], ['America/Chicago', 'Central Time'], ['America/Denver', 'Mountain Time'],
    ['America/Phoenix', 'Arizona Time'], ['America/Los_Angeles', 'Pacific Time'], ['America/Anchorage', 'Alaska Time'],
    ['Pacific/Honolulu', 'Hawaii Time'], ['America/Puerto_Rico', 'Atlantic Time (Puerto Rico)']];
  const tzName = tz => TIME_ZONES.find(([k]) => k === tz)?.[1] || (tz || '').replace(/_/g, ' ');
  const deviceTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York'; } catch { return 'America/New_York'; } };
  const fmtTime = t => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
  const fmtRange = r => `${fmtTime(r.from)}–${fmtTime(r.to)}${r.to < r.from ? ' (next day)' : ''}`;
  const SHIFT_TIMES = { morning: ['06:00', '12:00'], afternoon: ['12:00', '17:00'], evening: ['17:00', '22:00'], overnight: ['22:00', '06:00'] };
  /** The older shift grid as time ranges (touching shifts joined). */
  function gridToDays(g) {
    const days = {};
    for (const [d] of DAYS) {
      const list = SLOTS.map(([k]) => k).filter(k => g?.[d]?.includes(k)).map(k => ({ from: SHIFT_TIMES[k][0], to: SHIFT_TIMES[k][1] }));
      const merged = [];
      for (const r of list) { const last = merged[merged.length - 1]; if (last && last.to === r.from) last.to = r.to; else merged.push({ ...r }); }
      if (merged.length) days[d] = merged.slice(0, 3);
    }
    return days;
  }
  function availabilityText(av) {
    if (!av?.days) return scheduleText(av);
    const days = DAYS.filter(([k]) => av.days[k]?.length);
    if (!days.length) return 'Not set';
    return days.map(([k, l]) => `${l} ${av.days[k].map(fmtRange).join(', ')}`).join('; ') + ` (${tzName(av.tz)})`;
  }
  /** Read-only view: one line a day. */
  function availabilityView(av) {
    if (!av?.days) return weekView(av);
    return html`<dl class="avail-view">${DAYS.map(([k, l]) => raw(html`<div><dt>${l}</dt><dd>${av.days[k]?.length ? av.days[k].map(fmtRange).join(', ') : raw('<span class="muted">Not available</span>')}</dd></div>`))}</dl><p class="muted">Times are in ${tzName(av.tz)}.</p>`;
  }
  /** Editor: a row per day (tick + up to 3 time ranges) and a time zone. read() returns { tz, days }. */
  function availabilityEditor(container, value, { legend = 'When can you work?' } = {}) {
    const days = value?.days || gridToDays(value || {});
    const tz = value?.tz || deviceTz();
    const zones = TIME_ZONES.some(([k]) => k === tz) ? TIME_ZONES : [...TIME_ZONES, [tz, tz.replace(/_/g, ' ')]];
    const rangeRow = (r = { from: '09:00', to: '17:00' }) => html`<div class="range"><input type="time" class="field" step="900" aria-label="From" value="${r.from}"><span>to</span><input type="time" class="field" step="900" aria-label="To" value="${r.to}"><button type="button" class="linkish" data-remove>Remove</button></div>`;
    container.innerHTML = html`<fieldset class="avail" data-field="availability"><legend>${legend}</legend>
      <div class="avail-tz"><label class="lab" for="avail-tz">Time zone</label><select class="field" id="avail-tz">${zones.map(([k, l]) => raw(html`<option value="${k}" ${k === tz ? raw('selected') : ''}>${l}</option>`))}</select></div>
      ${DAYS.map(([d, l]) => raw(html`<div class="avail-day" data-d="${d}"><label class="avail-on"><input type="checkbox" ${days[d]?.length ? raw('checked') : ''}> <b>${l}</b></label>
        <div class="avail-ranges"><div class="list">${raw((days[d] || []).map(rangeRow).join(''))}</div><button type="button" class="linkish" data-add>+ Add another time</button></div>
        <span class="muted avail-off">Not available</span></div>`))}
      <p class="hint">An end time earlier than the start time means the shift ends the next morning. <button type="button" class="linkish" data-copy>Copy Monday's times to Tuesday–Friday</button></p></fieldset>`;
    const row = d => $(`.avail-day[data-d="${d}"]`, container);
    const sync = day => {
      const on = $('input[type=checkbox]', day).checked, list = $('.list', day);
      if (on && !list.children.length) list.insertAdjacentHTML('beforeend', rangeRow());
      $('.avail-ranges', day).hidden = !on; $('.avail-off', day).hidden = on;
      $('[data-add]', day).hidden = list.children.length >= 3;
    };
    container.addEventListener('change', e => { const day = e.target.closest('.avail-day'); if (day && e.target.type === 'checkbox') sync(day); });
    container.addEventListener('click', e => {
      const day = e.target.closest('.avail-day');
      if (e.target.matches('[data-add]')) { $('.list', day).insertAdjacentHTML('beforeend', rangeRow({ from: '18:00', to: '22:00' })); sync(day); }
      if (e.target.matches('[data-remove]')) { e.target.closest('.range').remove(); if (!$('.list', day).children.length) $('input[type=checkbox]', day).checked = false; sync(day); }
      if (e.target.matches('[data-copy]')) {
        const mon = row('mon'), monRanges = $$('.range', mon).map(r => $$('input', r).map(i => i.value));
        for (const d of ['tue', 'wed', 'thu', 'fri']) {
          const day2 = row(d);
          $('input[type=checkbox]', day2).checked = $('input[type=checkbox]', mon).checked;
          $('.list', day2).innerHTML = monRanges.map(([from, to]) => rangeRow({ from, to })).join('');
          sync(day2);
        }
      }
    });
    $$('.avail-day', container).forEach(sync);
    return {
      read: () => {
        const out = { tz: $('#avail-tz', container).value, days: {} };
        for (const day of $$('.avail-day', container)) {
          if (!$('input[type=checkbox]', day).checked) continue;
          const ranges = $$('.range', day).map(r => { const [a, b] = $$('input', r); return { from: a.value, to: b.value }; }).filter(r => r.from && r.to);
          if (ranges.length) out.days[day.dataset.d] = ranges;
        }
        return out;
      },
    };
  }

  // ---------- Match display ----------
  const matchPill = m => (m ? html`<span class="match ${m.score >= 75 ? 'hi' : m.score >= 50 ? 'mid' : 'lo'}">${m.score}% match</span>` : '');
  const matchWhy = m => (!m ? '' : html`<details class="why"><summary>Why this match?</summary>${m.reasons.length ? raw(html`<ul class="good">${m.reasons.map(r => raw(html`<li>${r}</li>`))}</ul>`) : ''}${m.gaps.length ? raw(html`<ul class="gap">${m.gaps.map(r => raw(html`<li>${r}</li>`))}</ul>`) : ''}</details>`);

  // ---------- Maps (Leaflet + OpenStreetMap) ----------
  function makeMap(el) {
    if (!window.L) { el.innerHTML = '<p class="empty">The map could not load.</p>'; return null; }
    const map = L.map(el, { scrollWheelZoom: false }).setView([39.8, -98.6], 4);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
    const layer = L.layerGroup().addTo(map);
    let circle = null;
    return {
      map,
      /** Draw the search circle and the result points. Points are ZIP-centre approximations. */
      show(origin, radiusMiles, points, popup, onClick) {
        layer.clearLayers();
        if (circle) circle.remove();
        if (origin) {
          circle = L.circle([origin.lat, origin.lng], { radius: radiusMiles * 1609.344, color: '#0c4f43', weight: 1.5, fillOpacity: 0.04 }).addTo(map);
          map.fitBounds(circle.getBounds(), { padding: [10, 10] });
        }
        // Several results can share a ZIP centre: fan them out slightly so each can be clicked.
        const seen = {};
        for (const p of points) {
          const k = p.lat.toFixed(4) + ',' + p.lng.toFixed(4); const n = seen[k] = (seen[k] || 0) + 1;
          const off = n > 1 ? 0.0025 * Math.sqrt(n) : 0, ang = n * 2.4;
          const m = L.circleMarker([p.lat + off * Math.sin(ang), p.lng + off * Math.cos(ang)], { radius: 9, color: '#083a31', weight: 2, fillColor: '#ffdc82', fillOpacity: 0.95 }).addTo(layer);
          m.bindPopup(popup(p));
          if (onClick) m.on('click', () => onClick(p));
          p._marker = m;
        }
        setTimeout(() => map.invalidateSize(), 50);
      },
    };
  }

  /** Ask for device location once, only when the user clicks. Never stored unless they save it to their profile. */
  function deviceLocation() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject(new Error('Your browser can’t share location. Enter a ZIP code instead.'));
      navigator.geolocation.getCurrentPosition(
        p => resolve({ lat: +p.coords.latitude.toFixed(5), lng: +p.coords.longitude.toFixed(5) }),
        () => reject(new Error('Location access was not allowed. Enter a ZIP code instead.')),
        { timeout: 10000, maximumAge: 300000 },
      );
    });
  }

  // ---------- Header: show the account state on every page ----------
  async function header() {
    const nav = $('.top .nav'); const bar = $('.plain .bar .alt');
    const u = await me();
    if (!u) return;
    const login = nav && $('a.tab[href="login.html"]', nav);
    const join = nav && $('a.btn[href="register.html"]', nav);
    if (login) { login.textContent = 'My dashboard'; login.href = 'dashboard.html'; }
    if (join) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'btn sun'; b.textContent = 'Log out';
      b.addEventListener('click', logout); join.replaceWith(b);
    }
    if (bar && !location.pathname.endsWith('dashboard.html')) { bar.textContent = 'My dashboard'; bar.href = 'dashboard.html'; }
    try {
      const c = await api.get('/api/notifications/unread-count');
      const n = c.notifications + c.messages;
      if (n && login) { const s = document.createElement('span'); s.className = 'count'; s.textContent = n > 99 ? '99+' : n; s.setAttribute('aria-label', `${n} unread`); login.append(' ', s); }
    } catch { /* ignore */ }
  }
  async function logout() {
    try { await api.post('/api/auth/logout'); } catch { /* signed out anyway */ }
    state.me = null; state.csrf = null; location.href = 'index.html';
  }

  window.CJB = {
    $, $$, api, ApiError, me, setMe, requireUser, logout, esc, html, raw,
    onSubmit, showErrors, clearErrors, busy, toast, tags, num,
    CATEGORY, EMPLOYMENT, DAYS, SLOTS, STATUS, money, pay, rate, date, dateTime, ago, miles, statusBadge, scheduleText,
    weekGrid, weekView, availabilityEditor, availabilityView, availabilityText, matchPill, matchWhy, makeMap, deviceLocation,
  };
  document.addEventListener('DOMContentLoaded', header);
})();
