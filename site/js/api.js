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
      throw Object.assign(new ApiError(res.status, msg, data.fields, data.code), { body: data });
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
    /** A public GET shared by every script on the page (one request for the same address); a failure is not kept. */
    shared: url => (sharedGets[url] ??= request('GET', url).catch(e => { delete sharedGets[url]; throw e; })),
  };
  const sharedGets = {};

  /** The signed-in user, or null. Cached for the page. */
  function me(force = false) {
    if (!force && state.me !== undefined) return Promise.resolve(state.me);
    if (!force && state.mePromise) return state.mePromise;
    // Admin pages share this file but have no site member sign-in to ask for.
    if (document.body?.classList.contains('adm')) return Promise.resolve(state.me = null);
    state.mePromise = request('GET', '/api/auth/me').then(d => (state.me = d.user)).catch(() => (state.me = null));
    return state.mePromise;
  }
  const setMe = u => { state.me = u; };

  /** Send people to log in (and back here afterwards) when a page needs an account. */
  async function requireUser(role) {
    const u = await me();
    if (!u) { location.href = '/login?next=' + encodeURIComponent('/' + location.pathname.split('/').pop().replace(/\.html$/, '') + location.search + location.hash); return new Promise(() => {}); }
    if (role && u.role !== role) { location.href = '/dashboard'; return new Promise(() => {}); }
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
    let first = null; const loose = [];   // messages for fields this form has no input for
    for (const [name, msg] of Object.entries(err.fields || {})) {
      const head = name.split('.')[0], last = name.split('.').pop(), tail = /^\d+$/.test(last) ? head : last;   // "seeker.jobCategories" -> also try "jobCategories"
      const el = form.elements[head] || $(`[data-field="${head}"]`, form) || form.elements[tail] || $(`[data-field="${tail}"]`, form);
      const target = el instanceof RadioNodeList ? el[0]?.closest('fieldset') || el[0] : el;
      if (!target) { if (name !== '_' || msg !== err.message) loose.push(msg); continue; }
      if (target.setAttribute) target.setAttribute('aria-invalid', 'true');
      const p = document.createElement('p'); p.className = 'err'; p.dataset.for = name; p.textContent = msg;
      (target.closest('.fieldwrap') || target).after(p);
      // The message goes away as soon as the person changes that field (not only on the next submit).
      const wrap = target.closest?.('fieldset, .fieldwrap') || target;
      const fixed = () => { p.remove(); target.removeAttribute?.('aria-invalid'); wrap.removeEventListener('change', fixed); wrap.removeEventListener('input', fixed); };
      wrap.addEventListener?.('change', fixed); wrap.addEventListener?.('input', fixed);
      first ??= target;
    }
    let top = $('.form-error', form);
    if (!top) { top = document.createElement('p'); top.className = 'err form-error'; top.setAttribute('role', 'alert'); form.prepend(top); }
    top.textContent = loose.length ? `${err.message} ${loose.join(' ')}` : err.message;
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
  const CATEGORY = { 'child-care': 'Child care', 'senior-care': 'Senior care', 'adult-care': 'Adult care', 'pet-care': 'Pet care', housekeeping: 'Housekeeping', tutoring: 'Tutoring', dishwashing: 'Dishwasher / Dish cleaner' };
  /** The type of work: the care type, or for other work the job category (Warehouse & Logistics...). */
  const catLabel = j => j.careJobType?.name || (j.careCategory && CATEGORY[j.careCategory]) || j.category?.name || 'Other work';
  /** Employment type, or a plain note when the listing does not say. */
  const empLabel = t => EMPLOYMENT[t] || 'Hours not stated';
  /** "Pay listed on CareJobs.Now" with a link to the source, for listings whose pay comes from a job feed. */
  const payCredit = p => (p?.text && p.source && p.sourceUrl ? html`<small class="pay-credit">Pay as listed on <a href="${p.sourceUrl}" target="_blank" rel="noopener">${p.source}</a></small>` : '');
  /** The credit a source's licence asks for wherever its listings appear, e.g. "Data by YubHub (yubhub.co)". */
  const extCredit = c => (c?.text ? html`<small class="pay-credit">${c.text}${c.url ? raw(html` (<a href="${c.url}" target="_blank" rel="noopener">${c.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}</a>)`) : ''}</small>` : '');
  /** Direct Employer Job (apply here) or External Job Listing (apply on the employer's own site). */
  const kindBadge = j => (j.sourceType === 'aggregated'
    ? `<span class="kind-badge ext" title="Listed on ${esc(j.external?.source || 'another site')}. You apply on the employer's own site.">External Job Listing</span>`
    : j.easyApply === false ? '<span class="kind-badge direct" title="Posted on SkiledJob. This employer takes applications by message.">Direct Employer Job</span>'
    : '<span class="kind-badge easy" title="Posted on SkiledJob. Apply in a few steps with your saved profile.">⚡ Easy Apply</span>') + (j.workArrangement && j.workArrangement !== 'onsite' ? ' ' + waBadge(j) : '');
  const EMPLOYMENT = { full_time: 'Full-time', part_time: 'Part-time', occasional: 'Occasional', live_in: 'Live-in', temporary: 'Temporary', contract: 'Contract' };
  const DAYS = [['mon', 'Mon'], ['tue', 'Tue'], ['wed', 'Wed'], ['thu', 'Thu'], ['fri', 'Fri'], ['sat', 'Sat'], ['sun', 'Sun']];
  const SLOTS = [['morning', 'Morning', '6am-12pm'], ['afternoon', 'Afternoon', '12-5pm'], ['evening', 'Evening', '5-10pm'], ['overnight', 'Overnight', '10pm-6am']];
  const STATUS = {
    // Application workflow: New, Reviewing, Shortlisted, Interview, Hired, Rejected, Withdrawn.
    submitted: 'New', under_review: 'Reviewing', shortlisted: 'Shortlisted', interview_requested: 'Interview requested',
    interview_scheduled: 'Interview scheduled', accepted: 'Hired', rejected: 'Rejected', withdrawn: 'Withdrawn',
    draft: 'Draft', pending_approval: 'Waiting for approval', published: 'Published', paused: 'Paused', filled: 'Filled', expired: 'Closed',
    sent: 'Sent', viewed: 'Viewed', declined: 'Declined', requested: 'Requested', scheduled: 'Scheduled', reschedule_requested: 'New time suggested',
    cancelled: 'Cancelled', completed: 'Completed',
  };
  const money = n => (n == null ? '' : '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: n % 1 ? 2 : 0 }));
  function pay(p) {
    // Listings from a job feed: the pay exactly as the listing states it, naming the source (CareJobs.Now asks for this).
    if (p?.text) return p.source ? `${p.text} (pay listed on ${p.source})` : p.text;
    if (!p || (p.min == null && p.max == null)) return 'Pay not listed';
    const unit = p.unit === 'year' ? '/yr' : '/hr';
    return p.min != null && p.max != null && p.min !== p.max ? `${money(p.min)}-${money(p.max)}${unit}` : `${money(p.max ?? p.min)}${unit}`;
  }
  const rate = r => (!r || r.min == null ? 'Rate not listed' : r.max && r.max !== r.min ? `${money(r.min)}-${money(r.max)}/hr` : `From ${money(r.min)}/hr`);
  const date = d => (d ? new Date(d.length === 10 ? d + 'T00:00:00' : d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '');
  const dateTime = d => (d ? new Date(d).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
  const ago = d => { const s = (Date.now() - new Date(d)) / 1000; return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : date(d); };
  /** Distances: miles, or kilometres if the member chose them (kept in this browser only). */
  const units = () => { try { return localStorage.getItem('sj_units') === 'km' ? 'km' : 'mi'; } catch { return 'mi'; } };
  const setUnits = u => { try { localStorage.setItem('sj_units', u === 'km' ? 'km' : 'mi'); } catch { /* private mode */ } };
  const miles = m => { if (m == null) return ''; if (units() === 'km') { const k = Math.round(m * 1.609344 * 10) / 10; return `${k < 0.1 ? '< 0.1' : k} km`; } return `${m < 0.1 ? '< 0.1' : m} mi`; };
  /** The free introductory period (Admin → Subscriptions), as a banner. role: 'caregiver', 'employer' or null (everyone). */
  async function introBanner(role = null) {
    const o = (await siteMeta().catch(() => null))?.introOffer;
    if (!o) return '';
    const until = new Date(`${o.freeUntil}T00:00:00`).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' });
    const seeker = 'Job seekers: applying, Easy Apply, alerts and messages stay free after that too, and so does a free job search every day. Unlimited searching may become an optional one-time card payment later; it never renews automatically.';
    const employer = `Employers: posting jobs and receiving applications stay free. ${o.futurePlanNote ? o.futurePlanNote + ' ' : ''}${o.futureEmployerMonthlyUsd != null ? `Planned price for optional paid tools: $${o.futureEmployerMonthlyUsd} a month. ` : ''}Nothing is ever charged without your agreement, and we tell you at least ${o.noticeDays} days before anything changes.`;
    return html`<section class="intro-offer" aria-label="Free introductory period"><span class="io-tag">Free introductory period</span>
      <h3>Everything on SkiledJob is free until ${until}</h3>
      <p>No card needed and no automatic charges.</p>
      <details class="io-more"><summary><span class="io-show">Show more</span><span class="io-hide">Show less</span></summary>
      <ul>${role !== 'employer' ? raw(html`<li>${seeker}</li>`) : ''}${role !== 'caregiver' ? raw(html`<li>${employer}</li>`) : ''}</ul></details></section>`;
  }
  /** On site, Hybrid or Remote, when the employer said so (collected listings usually don't). */
  const WORK_ARRANGEMENT = { onsite: 'On site', hybrid: 'Hybrid', remote: 'Remote' };
  const waBadge = (j, all = false) => (j.workArrangement && (all || j.workArrangement !== 'onsite') ? `<span class="wa-badge ${j.workArrangement}">${WORK_ARRANGEMENT[j.workArrangement]}</span>` : '');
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
  /**
   * Editor: a weekly calendar (Mon–Sun, half-hour cells) with a time zone. Click or drag over the times you can work
   * (on a phone, tap the cells); quick choices fill common patterns. read() returns { tz, days } with up to 3 time
   * ranges a day; a block that runs past midnight into the next day is saved as one overnight range.
   * Nothing changes if the member does not touch the calendar (exact times saved earlier are kept as they are).
   */
  function availabilityEditor(container, value, { legend = 'When can you work?', name = 'availability' } = {}) {
    const original = value?.days ? value : null;
    const days0 = value?.days || gridToDays(value || {});
    const tz = value?.tz || deviceTz();
    const zones = TIME_ZONES.some(([k]) => k === tz) ? TIME_ZONES : [...TIME_ZONES, [tz, tz.replace(/_/g, ' ')]];
    const N = 48, keys = DAYS.map(([d]) => d);
    const toIdx = t => { const [h, m] = t.split(':').map(Number); return h * 2 + (m >= 30 ? 1 : 0); };
    const toIdxUp = t => { const [h, m] = t.split(':').map(Number); return Math.min(N, h * 2 + Math.ceil(m / 30)); };
    const idxTime = i => `${String(Math.floor(i / 2) % 24).padStart(2, '0')}:${i % 2 ? '30' : '00'}`;
    const label = i => { const h = Math.floor(i / 2) % 24, m = i % 2 ? '30' : ''; return `${h % 12 || 12}${m ? ':' + m : ''} ${h < 12 ? 'AM' : 'PM'}`; };
    // on[d][i]: the half hour starting at i/2 o'clock on day d
    const on = Object.fromEntries(keys.map(d => [d, Array(N).fill(false)]));
    keys.forEach((d, di) => (days0[d] || []).forEach(r => {
      const a = toIdx(r.from), b = toIdxUp(r.to);
      if (r.to > r.from) { for (let i = a; i < b; i++) on[d][i] = true; return; }
      for (let i = a; i < N; i++) on[d][i] = true;                    // overnight: to midnight, then the next morning
      const next = keys[(di + 1) % 7]; for (let i = 0; i < b; i++) on[next][i] = true;
    }));
    let touched = false;
    container.innerHTML = html`<fieldset class="avail cal" data-field="${name}"><legend>${legend}</legend>
      <div class="avail-tz"><label class="lab" for="avail-tz">Time zone</label><select class="field" id="avail-tz">${zones.map(([k, l]) => raw(html`<option value="${k}" ${k === tz ? raw('selected') : ''}>${l}</option>`))}</select></div>
      <p class="hint">Click or drag over the times you can work. On a phone, tap the half hours. Press again to clear.</p>
      <div class="cal-quick" role="group" aria-label="Quick choices"><button type="button" class="btn line sm" data-q="weekdays">Weekdays 9 AM–5 PM</button><button type="button" class="btn line sm" data-q="evenings">Evenings 5–10 PM</button><button type="button" class="btn line sm" data-q="weekends">Weekends 9 AM–5 PM</button><button type="button" class="btn line sm" data-q="clear">Clear all</button></div>
      <div class="cal-scroll"><div class="cal-grid" role="grid" aria-label="Weekly availability. Arrow keys move, Space marks a half hour.">
        <div class="cal-corner" aria-hidden="true"></div>${DAYS.map(([, l]) => raw(html`<div class="cal-day" role="columnheader">${l}</div>`))}
        ${raw(Array.from({ length: N }, (_, i) => `<div class="cal-time${i % 2 ? ' half' : ''}" aria-hidden="true">${i % 2 ? '' : label(i)}</div>` +
          DAYS.map(([d, l]) => `<button type="button" class="cal-cell${i % 2 ? ' half' : ''}" data-d="${d}" data-i="${i}" aria-pressed="false" aria-label="${l} ${label(i)}" tabindex="-1"></button>`).join('')).join(''))}
      </div></div>
      <p class="cal-sum" aria-live="polite"></p></fieldset>`;
    const grid = $('.cal-grid', container), sum = $('.cal-sum', container);
    const cell = (d, i) => $(`.cal-cell[data-d="${d}"][data-i="${i}"]`, grid);
    const ranges = d => {                                             // half-hour runs of one day, as [start, end) indexes
      const out = []; let s = -1;
      for (let i = 0; i <= N; i++) { if (i < N && on[d][i]) { if (s < 0) s = i; } else if (s >= 0) { out.push([s, i]); s = -1; } }
      return out;
    };
    const build = () => {
      const days = {};
      keys.forEach((d, di) => {
        const list = ranges(d).filter(([a]) => !(a === 0 && on[keys[(di + 6) % 7]][N - 1]));   // carried over from yesterday
        days[d] = list.map(([a, b]) => {
          if (b === N) {                                               // runs to midnight: join the next morning if it goes on
            const next = keys[(di + 1) % 7]; let e = 0; while (e < N && on[next][e]) e++;
            if (a === 0 && e === 0) return { from: '00:00', to: '23:59' };
            if (e === N) e = N - 1;
            return { from: idxTime(a), to: idxTime(e) };
          }
          return { from: idxTime(a), to: idxTime(b) };
        }).filter(r => r.from !== r.to);
        if (!days[d].length) delete days[d];
      });
      return days;
    };
    const paint = () => {
      keys.forEach(d => on[d].forEach((v, i) => { const c = cell(d, i); c.classList.toggle('on', v); c.setAttribute('aria-pressed', String(v)); }));
      const days = build(), many = DAYS.filter(([d]) => (days[d] || []).length > 3).map(([, l]) => l);
      sum.innerHTML = many.length
        ? html`<b class="cal-warn">Up to 3 blocks of time a day: join or clear some on ${many.join(', ')}.</b>`
        : html`${Object.keys(days).length ? `You can work: ${availabilityText({ tz: $('#avail-tz', container).value, days })}` : 'No times chosen yet.'}`;
    };
    const set = (d, i, v) => { on[d][i] = v; touched = true; };
    const QUICK = { weekdays: [['mon', 'tue', 'wed', 'thu', 'fri'], 18, 34], evenings: [keys, 34, 44], weekends: [['sat', 'sun'], 18, 34] };
    container.addEventListener('click', e => {
      const q = e.target.closest('[data-q]')?.dataset.q; if (!q) return;
      if (q === 'clear') keys.forEach(d => on[d].fill(false)); else { const [ds, a, b] = QUICK[q]; ds.forEach(d => { for (let i = a; i < b; i++) on[d][i] = true; }); }
      touched = true; paint();
    });
    $('#avail-tz', container).addEventListener('change', () => { touched = true; paint(); });
    // Mouse and pen: press and drag to mark (or clear, if the first cell was marked). Touch: a tap toggles one cell,
    // so the calendar can still be scrolled with a finger.
    let drag = null;
    grid.addEventListener('pointerdown', e => {
      const c = e.target.closest('.cal-cell'); if (!c) return;
      if (e.pointerType === 'touch') return;
      e.preventDefault(); c.focus({ preventScroll: true });
      drag = !on[c.dataset.d][+c.dataset.i]; set(c.dataset.d, +c.dataset.i, drag); paint();
    });
    grid.addEventListener('pointerover', e => { if (drag === null) return; const c = e.target.closest('.cal-cell'); if (c) { set(c.dataset.d, +c.dataset.i, drag); paint(); } });
    addEventListener('pointerup', () => { drag = null; });
    grid.addEventListener('click', e => {
      const c = e.target.closest('.cal-cell'); if (!c) return;
      if (e.pointerType === 'touch' || e.detail === 0) { set(c.dataset.d, +c.dataset.i, !on[c.dataset.d][+c.dataset.i]); paint(); }   // touch tap or keyboard
    });
    grid.addEventListener('keydown', e => {
      const c = e.target.closest('.cal-cell'); if (!c) return;
      let di = keys.indexOf(c.dataset.d), i = +c.dataset.i;
      const mv = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!mv) return;
      e.preventDefault(); di = Math.max(0, Math.min(6, di + mv[0])); i = Math.max(0, Math.min(N - 1, i + mv[1]));
      const n = cell(keys[di], i); c.tabIndex = -1; n.tabIndex = 0; n.focus();
    });
    cell('mon', 18).tabIndex = 0;
    paint();
    // Start the view at 6 AM (most work starts after that); earlier and later hours are a scroll away.
    requestAnimationFrame(() => { const s = $('.cal-scroll', container), r = cell('mon', 12); if (s && r) s.scrollTop = r.offsetTop - 34; });
    return {
      read: () => (!touched && original ? { tz: original.tz, days: original.days } : { tz: $('#avail-tz', container).value, days: build() }),
    };
  }

  // ---------- Match display ----------
  const matchPill = m => (m ? html`<span class="match ${m.score >= 75 ? 'hi' : m.score >= 50 ? 'mid' : 'lo'}">${m.score}% match</span>` : '');
  const matchWhy = m => (!m ? '' : html`<details class="why"><summary>Why this match?</summary>${m.reasons.length ? raw(html`<ul class="good">${m.reasons.map(r => raw(html`<li>${r}</li>`))}</ul>`) : ''}${m.gaps.length ? raw(html`<ul class="gap">${m.gaps.map(r => raw(html`<li>${r}</li>`))}</ul>`) : ''}</details>`);

  // ---------- Maps ----------
  // Google Maps when the server has a Google Maps key (GET /api/meta), otherwise OpenStreetMap (Leaflet).
  // Points are ZIP-centre approximations: never anyone's address. Scored points are drawn as "92%" tags.
  let metaP = null;
  const siteMeta = () => (metaP ??= request('GET', '/api/meta').catch(() => ({})));
  let googleP = null, googleFailed = false;
  function loadGoogle(key) {
    return (googleP ??= new Promise((resolve, reject) => {
      if (window.google?.maps?.Map) return resolve(window.google.maps);
      const cb = '__cjbMapsReady';
      window[cb] = () => resolve(window.google.maps);
      window.gm_authFailure = () => { googleFailed = true; document.dispatchEvent(new Event('cjb:google-failed')); };
      const s = document.createElement('script');
      s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&loading=async&callback=${cb}`;
      s.async = true; s.onerror = () => reject(new Error('Google Maps did not load'));
      setTimeout(() => reject(new Error('Google Maps took too long')), 12000);
      document.head.appendChild(s);
    }));
  }
  const fitClass = s => (s >= 75 ? 'hi' : s >= 50 ? 'mid' : 'lo');
  const pinHtml = p => `<span class="pin ${p.score != null ? fitClass(p.score) : 'dot'}${p.kind === 'web' ? ' web' : p.kind === 'place' ? ' place' : ''}">${p.score != null ? p.score + '%' : ''}</span>`;
  // Job board pins (job seeker's Find jobs): an orange briefcase, like a map of local jobs.
  /** Job cards, with the jobs that don't show pay set apart under their own heading (Special Jobs). */
  const noPay = j => j.pay && j.pay.min == null && j.pay.max == null;
  const payGroups = (jobs, card, { apart = true } = {}) => {
    const i = apart ? jobs.findIndex(noPay) : -1;
    if (i < 0) return jobs.map(card).join('');
    const head = '<div class="pay-apart" role="heading" aria-level="3"><b>Pay not listed</b><span>These employers didn\'t publish a wage. Check the pay before you apply.</span></div>';
    return jobs.slice(0, i).map(card).join('') + head + jobs.slice(i).map(card).join('');
  };
  // ---------- Job pictures and the map popup ----------
  /** The company's initial in a coloured circle (the colour follows the name, so it stays the same everywhere). */
  const initialBadge = (name, cls = '') => {
    const n = String(name || '?').trim(); let h = 0; for (const ch of n) h = (h * 31 + ch.codePointAt(0)) % 360;
    return `<span class="ini ${cls}" style="--ini-h:${h}" aria-hidden="true">${esc((n.match(/[A-Za-z0-9]/) || ['?'])[0].toUpperCase())}</span>`;
  };
  /** The company's logo in the initial's place; if it can't load, the initial shows instead (wired by bindLogos). */
  const logoBadge = (name, url, cls = '') => url
    ? `<span class="ini logo ${cls}" aria-hidden="true"><img src="${esc(url)}" alt="" loading="lazy" decoding="async" data-ini="${esc(name || '')}"></span>`
    : initialBadge(name, cls);
  const bindLogos = root => (root || document).querySelectorAll('.ini.logo img:not([data-bound])').forEach(img => {
    img.dataset.bound = '1';
    const fail = () => { const t = document.createElement('span'); t.innerHTML = initialBadge(img.dataset.ini, img.parentElement.className.replace(/\b(ini|logo)\b/g, '').trim()); img.parentElement.replaceWith(t.firstElementChild); };
    if (img.complete && !img.naturalWidth) fail(); else img.addEventListener('error', fail, { once: true });
  });
  /** A picture of the job's area from OpenStreetMap tiles (3 × 2 around the point), with a pin. Always the real area. */
  const areaMap = (pt, { w = 420, h = 280, zoom = 13 } = {}) => {
    if (!pt || pt.lat == null) return '';
    const n = 256 * 2 ** zoom, rad = pt.lat * Math.PI / 180;
    const px = (pt.lng + 180) / 360 * n, py = (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2 * n;
    const left = px - w / 2, top = py - h / 2, tiles = [];
    for (let tx = Math.floor(left / 256); tx <= Math.floor((left + w) / 256); tx++) {
      for (let ty = Math.floor(top / 256); ty <= Math.floor((top + h) / 256); ty++) {
        tiles.push(`<img src="https://tile.openstreetmap.org/${zoom}/${((tx % 2 ** zoom) + 2 ** zoom) % 2 ** zoom}/${ty}.png" alt="" style="left:${Math.round(tx * 256 - left)}px;top:${Math.round(ty * 256 - top)}px" loading="lazy" decoding="async">`);
      }
    }
    return `<span class="area-map" style="width:${w}px;height:${h}px">${tiles.join('')}<i class="area-pin"></i><small>© OpenStreetMap</small></span>`;
  };
  const daysAgo = t => { if (!t) return ''; const d = Math.floor((Date.now() - new Date(t)) / 864e5); return d <= 0 ? 'Posted today' : d === 1 ? 'Posted yesterday' : d < 31 ? `Posted ${d} days ago` : `Posted ${date(t)}`; };
  /** The job popup on every jobs map: picture, who, where (area only), how far, pay, type, posting date, contact.
   *  Contact details load when the popup opens, from the server, which decides what this viewer may see. */
  const jobPopup = (p, originLabel = '') => {
    const name = typeof p.employer === 'string' ? p.employer : p.employer?.name || '';
    const img = p.imageUrl ? `<img class="jp-img" src="${esc(p.imageUrl)}" alt="" loading="lazy" onerror="this.remove()">` : '';
    const where = p.location ? `${p.location.city}, ${p.location.state} ${p.location.zip}` : '';
    const ext = p.sourceType === 'aggregated';
    const domain = p.applyDomain || p.external?.applyDomain || '';
    const row = (label, value) => (value ? `<div><dt>${label}</dt><dd>${value}</dd></div>` : '');
    return `<div class="pop jp"><div class="jp-head">${img}${initialBadge(name, img ? 'over' : '')}</div>
      <div class="jp-body"><b class="jp-title">${esc(p.title)}</b><span class="jp-co">${esc(name)}${p.employerVerified || p.employer?.verified ? ' <span class="tick">Verified</span>' : ''}</span>
      <dl class="jp-facts">${row('Pay', `<b>${esc(pay(p.pay))}</b>`)}${row('Where', esc(where) + ' <span class="muted">(approximate area)</span>')}
      ${p.distanceMiles != null ? row('Distance', `${esc(miles(p.distanceMiles))}${originLabel ? ` from ${esc(originLabel)}` : ''}`) : ''}
      ${row('Type', esc([EMPLOYMENT[p.employmentType], catLabel(p)].filter(Boolean).join(' · ')))}${row('Posted', esc(daysAgo(p.postedAt || p.publishedAt)))}</dl>
      <div class="jp-contact" data-job-contact="${esc(p.id)}" data-ext="${ext ? 1 : 0}" data-domain="${esc(domain)}">${ext ? `<b>Contact</b><span>Apply and contact the employer on <b>${esc(domain || 'their own site')}</b>.</span>` : '<span class="muted">Loading contact details…</span>'}</div>${ext && p.credit ? extCredit(p.credit) : ''}
      <a class="btn main sm" href="/job?id=${esc(p.id)}">View job ›</a></div></div>`;
  };
  const CONTACT_WHY = { sign_in: 'Sign in as a job seeker to see it', after_applying: 'Shown after you apply', after_interview: 'Shown once an interview is scheduled', not_shared: null };
  /** Fill in a popup's contact details (direct employer jobs only; external jobs are contacted on the employer's site). */
  async function hydrateContact(root) {
    const el = root?.querySelector?.('[data-job-contact]:not([data-done])'); if (!el) return;
    el.dataset.done = '1';
    if (el.dataset.ext === '1') return;
    try {
      const d = await request('GET', `/api/jobs/${encodeURIComponent(el.dataset.jobContact)}/employer`);
      const c = d.contact || {}, hid = c.hidden || {};
      const line = (label, key, link) => c[key] ? `<div><dt>${label}</dt><dd>${link ? `<a href="${esc(link)}">${esc(c[key])}</a>` : esc(c[key])}</dd></div>`
        : CONTACT_WHY[hid[key]] ? `<div><dt>${label}</dt><dd class="muted">${CONTACT_WHY[hid[key]]}</dd></div>` : '';
      const rows = [d.employer?.contactPerson ? `<div><dt>Contact</dt><dd>${esc(d.employer.contactPerson)}</dd></div>` : '',
        line('Phone', 'phone', c.phone && 'tel:' + c.phone.replace(/[^\d+]/g, '')), line('Email', 'email', c.email && 'mailto:' + c.email),
        line('Address', 'address'), d.employer?.hiringHours ? `<div><dt>Hiring hours</dt><dd>${esc(d.employer.hiringHours)}</dd></div>` : ''].join('');
      el.innerHTML = rows ? `<dl class="jp-facts">${rows}</dl>` : `<span class="muted">${d.canMessage ? 'Message the employer from the job page.' : 'Sign in to contact the employer.'}</span>`;
    } catch { el.innerHTML = '<span class="muted">Contact details are on the job page.</span>'; }
  }

  const BRIEF_PIN = '<span class="pin brief"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="8" width="16" height="11" rx="2"/><path d="M9 8V6.5A1.5 1.5 0 0 1 10.5 5h3A1.5 1.5 0 0 1 15 6.5V8M4 13h16"/></svg></span>';
  const pinFor = p => (p.kind === 'brief' ? BRIEF_PIN : pinHtml(p));
  // Several results can share a ZIP centre: fan them out slightly so each can be clicked.
  function spread(points) {
    const seen = {};
    return points.filter(p => p && Number.isFinite(p.lat) && Number.isFinite(p.lng)).map(p => {
      const k = p.lat.toFixed(4) + ',' + p.lng.toFixed(4); const n = seen[k] = (seen[k] || 0) + 1;
      const off = n > 1 ? 0.0025 * Math.sqrt(n) : 0, ang = n * 2.4;
      return { p, lat: p.lat + off * Math.sin(ang), lng: p.lng + off * Math.cos(ang) };
    });
  }
  const legendHtml = () => `<div class="map-legend" aria-hidden="true"><span><span class="pin hi">90%</span>Strong fit (75%+)</span><span><span class="pin mid">60%</span>Good fit (50-74%)</span><span><span class="pin lo">30%</span>Partial fit</span><span><span class="you-key">${flagSvg}</span>Your location</span><span class="muted">Pins show approximate areas, never addresses.</span></div>`;
  // The centre of a distance search ("your location"): a flag whose pole foot is the exact point.
  const flagSvg = '<svg class="you-flag" viewBox="0 0 24 32" width="24" height="32" aria-hidden="true"><path d="M5 30V3" stroke="#1f2937" stroke-width="2.4" stroke-linecap="round"/><path d="M6 3h14l-4 5 4 5H6z" fill="#E5484D" stroke="#fff" stroke-width="1.2" stroke-linejoin="round"/><circle cx="5" cy="30" r="2" fill="#1f2937" stroke="#fff" stroke-width="1"/></svg>';
  const flagHtml = origin => `<span class="you-pin" title="${esc('Your location' + (origin.label ? ': ' + origin.label : ''))}">${flagSvg}</span>`;

  /** Like Google Maps: Ctrl (or Cmd) + mouse wheel zooms the map where the pointer is; the wheel alone scrolls the
   *  page and shows a short hint. Keyboard: click the map, then + / - to zoom and the arrow keys to move. */
  function wheelZoom(map) {
    const box = map.getContainer();
    const hint = document.createElement('div');
    hint.className = 'map-hint'; hint.hidden = true;
    hint.textContent = /Mac|iPhone|iPad/.test(navigator.platform) ? 'Use \u2318 + scroll to zoom the map' : 'Use Ctrl + scroll to zoom the map (or + and − keys)';
    box.appendChild(hint);
    let t;
    box.addEventListener('wheel', e => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const z = Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), map.getZoom() + (e.deltaY < 0 ? 1 : -1)));
        map.setZoomAround(map.mouseEventToContainerPoint(e), z);
        hint.hidden = true;
      } else { hint.hidden = false; clearTimeout(t); t = setTimeout(() => (hint.hidden = true), 1200); }
    }, { passive: false });
    // Keys while the pointer is over the map (no click needed): + / - zoom, arrow keys move. Typing in a box is left alone.
    let over = false;
    box.addEventListener('pointerenter', () => (over = true));
    box.addEventListener('pointerleave', () => (over = false));
    document.addEventListener('keydown', e => {
      if (!over || !box.isConnected || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
      const step = 120, move = { ArrowUp: [0, -step], ArrowDown: [0, step], ArrowLeft: [-step, 0], ArrowRight: [step, 0] }[e.key];
      if (e.key === '+' || e.key === '=') map.zoomIn();
      else if (e.key === '-' || e.key === '_') map.zoomOut();
      else if (move) map.panBy(move);
      else return;
      e.preventDefault();
    });
  }

  const CLUSTER_MIN = 25, CLUSTER_UNTIL = 13;
  function leafletMap(el) {
    if (!window.L) { el.innerHTML = '<p class="empty">The map could not load.</p>'; return null; }
    const map = L.map(el, { scrollWheelZoom: false }).setView([39.8, -98.6], 4);
    wheelZoom(map);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors', referrerPolicy: 'strict-origin-when-cross-origin' }).addTo(map);
    const layer = L.layerGroup().addTo(map);
    map.on('popupopen', e => hydrateContact(e.popup.getElement()));
    let circle = null, byId = {}, state = null;
    const pins = L.layerGroup().addTo(map);
    // Many pins close together are grouped into one round count (zoomed out); press it to zoom in. Pins are never
    // grouped from street level, and small result sets are never grouped.
    const draw = () => {
      if (!state) return;
      pins.clearLayers(); byId = {};
      const z = map.getZoom(), group = state.placed.length > CLUSTER_MIN && z < CLUSTER_UNTIL;
      const cells = new Map();
      for (const x of state.placed) {
        if (!group || x.p.id === state.solo) { cells.set(x.p.id, [x]); continue; }   // the one chosen with "Show on map" always gets its own pin
        const pt = map.project([x.lat, x.lng], z), key = `${Math.floor(pt.x / 64)}:${Math.floor(pt.y / 64)}`;
        (cells.get(key) || cells.set(key, []).get(key)).push(x);
      }
      for (const list of cells.values()) {
        if (list.length > 1) {
          const lat = list.reduce((a, x) => a + x.lat, 0) / list.length, lng = list.reduce((a, x) => a + x.lng, 0) / list.length;
          const size = list.length < 10 ? 'sm' : list.length < 50 ? 'md' : 'lg';
          const c = L.marker([lat, lng], { icon: L.divIcon({ className: 'pin-wrap', html: `<span class="cluster ${size}" role="button" aria-label="${list.length} places here, zoom in">${list.length}</span>`, iconSize: [0, 0] }), keyboard: true, zIndexOffset: 3000 }).addTo(pins);
          c.on('click', () => map.fitBounds(L.latLngBounds(list.map(x => [x.lat, x.lng])), { padding: [60, 60], maxZoom: CLUSTER_UNTIL }));
          continue;
        }
        const { p, lat, lng } = list[0];
        const m = L.marker([lat, lng], { icon: L.divIcon({ className: 'pin-wrap', html: pinFor(p), iconSize: [0, 0] }), title: p.title || p.name || '', riseOnHover: true, zIndexOffset: (p.score || 0) * 10 }).addTo(pins);
        m.bindPopup(state.popup(p), { offset: [0, -10], maxWidth: 320, autoPanPaddingTopLeft: [20, 90], autoPanPaddingBottomRight: [20, 20] }); byId[p.id] = m;
        if (state.onClick) m.on('click', () => state.onClick(p));
      }
    };
    map.on('zoomend', draw);
    let moved = null, showing = false;
    const area = () => { const c = map.getCenter(), ne = map.getBounds().getNorthEast(); return { lat: +c.lat.toFixed(5), lng: +c.lng.toFixed(5), radius: Math.max(1, Math.round(c.distanceTo(ne) / 1609.344 * 0.75)) }; };
    map.on('dragend', () => moved?.(area()));
    map.on('zoomend', () => { if (state && !showing) moved?.(area()); });
    return {
      onMove(cb) { moved = cb; },
      focus(id) {
        if (!state) return;
        const x = state.placed.find(o => o.p.id === id); if (!x) return;
        state.solo = id;
        map.setView([x.lat, x.lng], Math.max(map.getZoom(), 12), { animate: false });
        draw();
        byId[id]?.openPopup();
      },
      highlight(id) {
        for (const [k, m] of Object.entries(byId)) { m.getElement()?.querySelector('.pin')?.classList.toggle('active', k === id); m.setZIndexOffset?.(k === id ? 5000 : (m.options.zIndexOffset0 ??= m.options.zIndexOffset)); }
      },
      show(origin, radiusMiles, points, popup, onClick) {
        showing = true; setTimeout(() => { showing = false; }, 900);
        layer.clearLayers(); pins.clearLayers(); byId = {}; state = null;
        if (circle) circle.remove();
        if (origin) {
          circle = L.circle([origin.lat, origin.lng], { radius: radiusMiles * 1609.344, color: '#138662', weight: 1.5, fillColor: '#138662', fillOpacity: 0.04 }).addTo(map);
          map.fitBounds(circle.getBounds(), { padding: [10, 10] });
          // The flag sits under the pins: someone in the same ZIP code is placed at its centre, right where the flag is,
          // and must stay visible and clickable. The flag's pole still marks the spot.
          L.marker([origin.lat, origin.lng], { icon: L.divIcon({ className: 'pin-wrap', html: flagHtml(origin), iconSize: [0, 0] }), keyboard: false, interactive: false, zIndexOffset: -1000 }).addTo(layer);
        }
        const placed = spread(points);
        // A search with a centre shows the whole area searched (the circle, fitted above); the pins are inside it.
        if (!origin && placed.length > 1) map.fitBounds(L.latLngBounds(placed.map(x => [x.lat, x.lng])), { padding: [48, 48], maxZoom: 13 });
        else if (!origin && placed.length === 1) map.setView([placed[0].lat, placed[0].lng], 12);
        state = { placed, popup, onClick };
        draw();
        setTimeout(() => map.invalidateSize(), 50);
      },
    };
  }

  function googleMap(el, maps) {
    el.innerHTML = '';
    const map = new maps.Map(el, { center: { lat: 39.8, lng: -98.6 }, zoom: 4, gestureHandling: 'cooperative', streetViewControl: false, mapTypeControl: false, fullscreenControl: false, clickableIcons: false });
    const info = new maps.InfoWindow({ pixelOffset: new maps.Size(0, -14) });
    // An HTML tag on the map (no Map ID needed, unlike advanced markers).
    class Tag extends maps.OverlayView {
      constructor(pos, html, onClick) {
        super(); this.pos = pos; this.div = document.createElement('div'); this.div.className = 'pin-wrap'; this.div.innerHTML = html;
        this.div.addEventListener('click', e => { e.stopPropagation(); onClick(); });
      }
      onAdd() { this.getPanes().overlayMouseTarget.appendChild(this.div); }
      draw() { const pt = this.getProjection().fromLatLngToDivPixel(this.pos); if (pt) { this.div.style.left = pt.x + 'px'; this.div.style.top = pt.y + 'px'; } }
      onRemove() { this.div.remove(); }
    }
    let shapes = [], byId = {};
    info.addListener('domready', () => hydrateContact(document.querySelector('.gm-style-iw')));
    const open = e => { info.setContent(e.html); info.setPosition(e.pos); info.open({ map }); };
    return {
      focus(id) { const e = byId[id]; if (e) { map.setCenter(e.pos); map.setZoom(Math.max(map.getZoom(), 12)); open(e); } },
      highlight(id) {
        for (const [k, e] of Object.entries(byId)) { e.tag.div.querySelector('.pin')?.classList.toggle('active', k === id); e.tag.div.style.zIndex = k === id ? '1000' : String(1 + (e.score || 0)); }
      },
      show(origin, radiusMiles, points, popup, onClick) {
        shapes.forEach(s => s.setMap(null)); shapes = []; byId = {};
        if (origin) {
          const c = new maps.Circle({ map, center: { lat: origin.lat, lng: origin.lng }, radius: radiusMiles * 1609.344, strokeColor: '#138662', strokeWeight: 1.5, fillColor: '#138662', fillOpacity: 0.04, clickable: false });
          shapes.push(c); map.fitBounds(c.getBounds(), 10);
          const you = new Tag(new maps.LatLng(origin.lat, origin.lng), flagHtml(origin), () => {});
          you.div.style.zIndex = '0'; you.setMap(map); shapes.push(you);   // under the pins (see leafletMap)
        }
        const placed = spread(points);
        if (placed.length && !origin) {
          const b = new maps.LatLngBounds(); placed.forEach(x => b.extend({ lat: x.lat, lng: x.lng }));
          map.fitBounds(b, 56);
          maps.event.addListenerOnce(map, 'idle', () => { if (map.getZoom() > 13) map.setZoom(13); });
        }
        for (const { p, lat, lng } of placed) {
          const e = { pos: new maps.LatLng(lat, lng), html: popup(p), score: p.score };
          e.tag = new Tag(e.pos, pinFor(p), () => { open(e); if (onClick) onClick(p); });
          e.tag.div.style.zIndex = String(1 + (p.score || 0)); e.tag.setMap(map); shapes.push(e.tag); byId[p.id] = e;
        }
      },
    };
  }

  /** A map in el. Returns at once; show() draws as soon as the map is ready. */
  function makeMap(el, { legend = false } = {}) {
    if (legend) el.insertAdjacentHTML('afterend', legendHtml());
    let last = null, impl = null;
    const ready = siteMeta().then(async meta => {
      const key = meta?.map?.googleMapsKey;
      if (key && !googleFailed) {
        try {
          const g = googleMap(el, await loadGoogle(key));
          document.addEventListener('cjb:google-failed', () => { el.innerHTML = ''; impl = leafletMap(el); if (impl && last) impl.show(...last); }, { once: true });
          return g;
        } catch { el.innerHTML = ''; }
      }
      return leafletMap(el);
    });
    ready.then(m => { impl ??= m; });
    return {
      show: (...args) => { last = args; ready.then(() => impl?.show(...args)); },
      focus: id => ready.then(() => impl?.focus(id)),
      highlight: id => ready.then(() => impl?.highlight(id)),
      onMove: cb => ready.then(() => impl?.onMove?.(cb)),
    };
  }

  /** Job search, job pages, caregiver search and profiles are for members. For a visitor, the page shows a card
   *  with Join now and Log in (which comes back to this page) and resolves null; for a member, the user. */
  async function memberGate(what = 'jobs') {
    const u = await me();
    if (u) return u;
    const main = document.querySelector('main');
    const next = location.pathname + location.search;
    const t = {
      jobs: ['Join free to search and apply for jobs', 'Searching jobs, seeing job details and applying are for members. Create a free account or log in. It takes a minute.'],
      caregivers: ['Join free to find caregivers', 'Searching caregivers and seeing their profiles are for members. Create a free account or log in. It takes a minute.'],
    }[what] || [];
    if (main) {
      main.className = 'gate-main';
      main.innerHTML = html`<section class="wrap gate"><div class="gate-card">
        <h1>${t[0]}</h1><p>${t[1]}</p>
        <div class="gate-actions"><a class="btn main" href="/register">Join now</a><a class="btn line" href="/login?next=${encodeURIComponent(next)}">Log in</a></div>
        <p class="muted">Already a member? Log in and you come straight back here.</p></div></section>`;
    }
    return null;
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

  // ---------- Location picker: the ZIP centre, or an exact spot the member places on a map ----------
  /**
   * Under a ZIP input: choose "centre of the ZIP code" or "exact location" (click the map or drag the pin, or use
   * the device's location). Placing the pin fills in the ZIP code of that spot. The exact point stays private.
   * read() gives undefined (nothing changed: keep what is saved), null (use the ZIP centre) or { lat, lng }.
   */
  function locationPicker(box, zipInput, loc, { place = 'your' } = {}) {
    const saved = loc?.point || null, savedMode = loc?.precision && loc.precision !== 'zip' ? 'manual' : 'zip';
    let mode = savedMode, pin = saved, map = null, marker = null, touched = false;
    box.innerHTML = html`<div class="loc-modes" role="radiogroup" aria-label="How to set the location">
        <label class="loc-mode"><input type="radio" name="locmode" value="zip" ${mode === 'zip' ? raw('checked') : ''}><span><b>Centre of the ZIP code</b><small>Quick: distances are measured from the middle of the ZIP area.</small></span></label>
        <label class="loc-mode"><input type="radio" name="locmode" value="manual" ${mode === 'manual' ? raw('checked') : ''}><span><b>Set the exact location on the map</b><small>More accurate distances. Only used for matching: others only ever see the city.</small></span></label></div>
      <div class="loc-pick" hidden><p class="hint">Click the map or drag the pin to ${place} exact spot. The ZIP code fills in by itself.</p>
        <div class="loc-map" role="application" aria-label="Map: click to place the pin"></div>
        <div class="loc-tools"><button type="button" class="btn line sm" data-loc="device">Use my current location</button><button type="button" class="btn line sm" data-loc="center">Move the pin to the ZIP centre</button><span class="loc-read muted small" aria-live="polite"></span></div></div>`;
    const pick = $('.loc-pick', box), read = $('.loc-read', box);
    const zipCentre = async () => {
      const z = zipInput.value.trim(); if (!/^\d{5}$/.test(z)) return null;
      const r = await api.get(`/api/geo/zip/${z}`).catch(() => null); return r?.found ? r : null;
    };
    const say = t => { read.textContent = t; };
    async function setPin(lat, lng, { fillZip = true } = {}) {
      pin = { lat: +lat.toFixed(6), lng: +lng.toFixed(6) }; touched = true;
      marker.setLatLng([pin.lat, pin.lng]);
      say(`Pin at ${pin.lat.toFixed(5)}, ${pin.lng.toFixed(5)}`);
      if (!fillZip) return;
      const z = await api.get(`/api/geo/near?${new URLSearchParams(pin)}`).catch(() => null);
      if (z?.found) {
        if (zipInput.value.trim() !== z.zip) { zipInput.value = z.zip; zipInput.dispatchEvent(new Event('change')); }
        say(`Pin in ${z.city}, ${z.state} ${z.zip}`);
      }
    }
    async function open() {
      pick.hidden = false;
      if (!window.L) { $('.loc-map', box).innerHTML = '<p class="empty">The map could not load. Use the ZIP code instead.</p>'; return; }
      if (!map) {
        const c = pin || await zipCentre() || { lat: 39.8, lng: -98.6 };
        map = L.map($('.loc-map', box), { scrollWheelZoom: false }).setView([c.lat, c.lng], pin ? 16 : c.zip ? 13 : 4);
        wheelZoom(map);
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors', referrerPolicy: 'strict-origin-when-cross-origin' }).addTo(map);
        marker = L.marker([c.lat, c.lng], { draggable: true, autoPan: true, keyboard: true, title: 'Drag to the exact spot',
          icon: L.divIcon({ className: 'pin-wrap', html: '<span class="pin me" aria-hidden="true"></span>', iconSize: [0, 0] }) }).addTo(map);
        marker.on('dragend', () => { const p = marker.getLatLng(); setPin(p.lat, p.lng); });
        map.on('click', e => setPin(e.latlng.lat, e.latlng.lng));
        say(pin ? `Saved pin at ${pin.lat.toFixed(5)}, ${pin.lng.toFixed(5)}` : 'Click the map to place the pin.');
      }
      setTimeout(() => map.invalidateSize(), 30);
    }
    $$('input[name=locmode]', box).forEach(r => r.addEventListener('change', () => {
      mode = r.value; touched = true;
      if (mode === 'manual') open(); else pick.hidden = true;
    }));
    $('[data-loc=device]', box).addEventListener('click', async () => {
      try { const d = await deviceLocation(); await setPin(d.lat, d.lng); map.setView([d.lat, d.lng], 16); } catch (err) { toast(err.message); }
    });
    $('[data-loc=center]', box).addEventListener('click', async () => {
      const c = await zipCentre(); if (!c) { toast('Enter a 5-digit ZIP code first.'); return; }
      await setPin(c.lat, c.lng, { fillZip: false }); map.setView([c.lat, c.lng], 14);
    });
    if (mode === 'manual') open();
    return {
      read() {
        if (mode === 'zip') return savedMode === 'zip' && !touched ? undefined : null;
        if (!pin) throw new ApiError(400, 'Place the pin on the map, or choose "Centre of the ZIP code".', { zip: 'Place the pin on the map.' });
        return touched || savedMode !== 'manual' ? pin : undefined;
      },
    };
  }

  /** Gear icon for the Account settings buttons. */
  const GEAR_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>';

  // ---------- Alarm: a new invitation (job seeker) or a new application (employer) ----------
  // While someone is signed in, every page asks for new notifications every 30 seconds (only while the tab is
  // visible, and right away when it becomes visible again). A new invitation or application rings: a pop-up with a
  // short chime, the count in the tab title, and a desktop notification when the person has allowed those.
  // Which notifications ring, and whether there is a chime, is set by admins (Admin → Templates): the server marks
  // each notification with alarm: true/false and sends sound: true/false.
  function startAlarms(u) {
    const KEY = `cjb_alarm_seen_${u.id}`, bare = () => document.title.replace(/^\(\d+\) /, '');
    let seen = new Set(JSON.parse(localStorage.getItem(KEY) || '[]')), first = !localStorage.getItem(KEY), ringing = 0, timer;
    const remember = () => localStorage.setItem(KEY, JSON.stringify([...seen].slice(-200)));
    const chime = () => {
      try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        [[880, 0], [1320, 0.16]].forEach(([f, t]) => {
          const o = ctx.createOscillator(), g = ctx.createGain();
          o.type = 'sine'; o.frequency.value = f; o.connect(g); g.connect(ctx.destination);
          g.gain.setValueAtTime(0.0001, ctx.currentTime + t);
          g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + t + 0.02);
          g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.45);
          o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.5);
        });
        setTimeout(() => ctx.close(), 1200);
      } catch { /* sound is optional */ }
    };
    const box = () => $('#alarm-box') || document.body.appendChild(Object.assign(document.createElement('div'), { id: 'alarm-box', className: 'alarm-box' }));
    const popup = n => {
      const el = document.createElement('div');
      el.className = 'alarm'; el.setAttribute('role', 'alert');
      const icon = n.type === 'application.new' ? '<path d="M4 4h16v16H4z"/><path d="M8 9h8M8 13h8M8 17h5"/>' : n.type === 'reminder' ? '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M5 3 2 6M19 3l3 3"/>' : n.type.startsWith('alert.') ? '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21h4"/>' : '<path d="M4 6h16v12H4z"/><path d="m4 7 8 6 8-6"/>';
      el.innerHTML = html`<span class="alarm-ico"><svg viewBox="0 0 24 24" aria-hidden="true">${raw(icon)}</svg></span><div class="alarm-text"><b>${n.title}</b>${n.body ? raw(html`<span>${n.body}</span>`) : ''}
        <div class="alarm-actions"><a class="btn main sm" href="${n.link || '/dashboard#notifications'}">Open</a>${'Notification' in window && Notification.permission === 'default' ? raw('<button type="button" class="linkish" data-desk>Turn on desktop alerts</button>') : ''}</div></div>
        <button type="button" class="alarm-x" aria-label="Close">&times;</button>`;
      const close = () => { el.classList.add('out'); setTimeout(() => el.remove(), 300); };
      el.querySelector('.alarm-x').onclick = close;
      el.querySelector('a').addEventListener('click', () => api.post('/api/notifications/read', { ids: [n.id] }).catch(() => {}));
      el.querySelector('[data-desk]')?.addEventListener('click', e => { Notification.requestPermission().then(() => e.target.remove()); });
      box().prepend(el);
      setTimeout(close, 20000);
    };
    const desktop = n => {
      if (!('Notification' in window) || Notification.permission !== 'granted' || !document.hidden) return;
      try {
        const d = new Notification(n.title, { body: n.body || '', icon: '/favicon-64.png', tag: `cjb-${n.id}` });
        d.onclick = () => { window.focus(); location.href = n.link || '/dashboard#notifications'; d.close(); };
      } catch { /* not allowed here */ }
    };
    async function poll() {
      if (document.hidden) return;
      let r;
      try { r = await api.get('/api/notifications?unread=true&pageSize=10'); } catch { return; }
      const fresh = r.results.filter(n => n.alarm && !seen.has(n.id));
      fresh.forEach(n => seen.add(n.id));
      if (first) { first = false; remember(); return; }   // first visit on this device: no ring for older items
      if (fresh.length) {
        remember();
        ringing += fresh.length;
        document.title = `(${ringing}) ${bare()}`;
        if (r.sound !== false) chime();
        fresh.slice(0, 3).reverse().forEach(n => { popup(n); desktop(n); });
        document.dispatchEvent(new CustomEvent('cjb:notification', { detail: fresh }));
        refreshBell();
      }
    }
    const loop = () => { clearTimeout(timer); timer = setTimeout(async () => { await poll(); loop(); }, 30000); };
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { ringing = 0; document.title = bare(); poll(); } });
    poll(); loop();
  }

  // ---------- Announcements (Admin → Announcements): published notices on every page, for the group they are meant for ----------
  // Visitors see the ones for everyone; job seekers and employers also see their own. Closing one keeps it closed in this
  // browser until the admin edits it.
  const ANN_CLOSED = 'sj_ann_closed';
  async function announcements() {
    if (document.body?.classList.contains('adm') || $('.sj-ann, .sj-ann-strip')) return;
    const [m, u] = await Promise.all([siteMeta(), me()]);
    const list = (m?.announcements || []).filter(a => a.audience === 'all' || a.audience === u?.role);
    const key = a => `${a.id}:${a.updated_at || ''}`;
    let closed = []; try { closed = JSON.parse(localStorage.getItem(ANN_CLOSED) || '[]'); } catch { /* private mode */ }
    const a = list.find(x => !closed.includes(key(x)));
    if (!a) return;
    const link = /^(https?:\/\/|\/(?!\/))/i.test(a.link || '') ? a.link : null;
    const box = document.createElement('aside');
    box.setAttribute('aria-label', 'Announcement');
    // The home page: a thin strip above the header. Other pages: a card in the bottom-left corner.
    const strip = document.body.classList.contains('hp');
    box.className = strip ? 'sj-ann-strip' : 'sj-ann';
    if (strip) box.innerHTML = html`<p><b>${a.title}</b>${a.body ? ` · ${a.body}` : ''}</p>${link ? raw(html`<a href="${link}">Learn more</a>`) : ''}<button type="button" class="sj-ann-x" aria-label="Close this announcement">&times;</button>`;
    else box.innerHTML = html`<span class="sj-ann-tag">Announcement</span><p class="sj-ann-title">${a.title}</p>${a.body ? raw(html`<p class="sj-ann-body">${a.body}</p>`) : ''}${link ? raw(html`<a class="sj-ann-link" href="${link}">Learn more</a>`) : ''}<button type="button" class="sj-ann-x" aria-label="Close this announcement">&times;</button>`;
    $('.sj-ann-x', box).addEventListener('click', () => {
      closed = [...closed.filter(k => list.some(x => key(x) === k)), key(a)];
      try { localStorage.setItem(ANN_CLOSED, JSON.stringify(closed)); } catch { /* private mode */ }
      box.remove(); announcements();
    });
    if (strip) document.body.prepend(box); else document.body.append(box);
  }

  // ---------- Header: show the account state on every page ----------
  async function header() {
    const nav = $('.top .nav'); const bar = $('.plain .bar .alt');
    const u = await me();
    if (!u) return;
    if (['caregiver', 'employer'].includes(u.role)) startAlarms(u);
    // Signed-in members don't get the site footer (Find work, For employers, Resources, Company links).
    document.documentElement.classList.add('signed-in');
    if (document.body.classList.contains('hp')) return hpHeader(u);
    const login = nav && $('a.tab[href="/login"]', nav);
    const join = nav && $('a.btn[href="/register"], a.btn[data-post]', nav);
    if (login) { login.textContent = 'My dashboard'; login.href = '/dashboard'; }
    // The menu's "Post a job": the job form for employers; Saved jobs for job seekers (as on the home page).
    const navPost = nav && $('a.nav-post', nav);
    if (navPost) { if (u.role === 'employer') navPost.href = '/dashboard#post'; else { navPost.textContent = 'Saved jobs'; navPost.href = '/dashboard#saved'; } }
    // "Post a job": employers keep it (it opens the job form in their dashboard); other members get Log out in its place.
    const post = join?.matches('[data-post]') && u.role === 'employer' ? join : null;
    if (post) { post.href = '/dashboard#post'; post.removeAttribute('data-post'); }
    if (join) {
      // Account settings: name, email, phone, password, contact privacy and devices (dashboard → Account settings).
      const gear = document.createElement('a'); gear.className = 'tab acct-gear'; gear.href = '/dashboard#settings';
      gear.title = 'Account settings'; gear.innerHTML = GEAR_ICON + '<span class="gear-label">Account settings</span>';
      const b = document.createElement('button'); b.type = 'button'; b.className = 'btn line logout'; b.textContent = 'Log out';
      b.addEventListener('click', logout);
      // The bell: job seekers have it right after "My dashboard", employers after "Account settings".
      if (u.role === 'caregiver' && login) { login.after(bell()); join.replaceWith(gear, b); }
      else if (post) post.after(gear, bell(), b);
      else join.replaceWith(gear, bell(), b);
    }
    if (bar && !location.pathname.endsWith('/dashboard')) { bar.textContent = 'My dashboard'; bar.href = '/dashboard'; }
    refreshBell();
  }

  // Homepage header for members: Find Jobs, Saved jobs (Saved candidates for employers) and Help in the middle; the
  // bell and a round button with the member's initials on the right. The initials open My dashboard, Account settings
  // and Log out (the homepage script opens and closes these menus).
  function hpHeader(u) {
    const nav = $('.hp-top .hp-nav'), right = $('.hp-top .hp-right');
    if (!nav || !right) return;
    const mid = $('.hp-nav-mid', nav);
    if (mid) { mid.textContent = u.role === 'employer' ? 'Saved candidates' : 'Saved jobs'; mid.href = '/dashboard#saved'; }
    $('.hp-nav-signin', nav)?.remove();
    const name = [u.firstName, u.lastName].filter(Boolean).join(' ');
    const ini = ((u.firstName || '')[0] || '') + ((u.lastName || '')[0] || '') || (u.email || '?')[0];
    const acct = document.createElement('div'); acct.className = 'hp-dd hp-acct';
    acct.innerHTML = html`<button type="button" class="hp-avatar hp-dd-btn" aria-haspopup="true" aria-expanded="false" aria-controls="hp-acct-menu" aria-label="${name ? 'Account menu for ' + name : 'Account menu'}"><span aria-hidden="true">${ini.toUpperCase()}</span></button><div class="hp-dd-menu hp-dd-end" id="hp-acct-menu" hidden><a href="/dashboard">My dashboard</a><a href="/dashboard#settings">Account settings</a><hr><button type="button" data-logout>Log out</button></div>`;
    $('[data-logout]', acct).addEventListener('click', logout);
    $('.hp-signin', right)?.remove();
    $('.hp-join', right)?.replaceWith(bell(), acct);
    document.body.classList.add('hp-member');
    if (u.role === 'employer') hpEmployer(nav);
    refreshBell();
  }

  /** The home page for a signed-in employer: "Post a job" in place of "Find Jobs" (menu and hero), a button to find
   *  candidates near them, and what SkiledJob offers employers under it. The job search form stays in the page, hidden. */
  function hpEmployer(nav) {
    document.body.classList.add('hp-employer');
    const fj = $('a[data-nav="special"]', nav);
    if (fj) { fj.textContent = 'Post a job'; fj.href = '/dashboard#post'; fj.removeAttribute('data-nav'); }
    const form = $('#qp');
    if (!form || $('.hp-hire')) return;
    form.hidden = true;
    $('#hero-count')?.setAttribute('hidden', '');
    $('#qp-geo-msg')?.setAttribute('hidden', '');
    form.insertAdjacentHTML('afterend', '<div class="hp-hire" role="region" aria-label="Hiring">'
      + '<div class="hp-hire-t"><b>Hiring near you?</b><span>Post a job for free and find job seekers close to your business.</span></div>'
      + '<a class="hp-hire-main" href="/dashboard#post">Post a job</a><a class="hp-hire-alt" href="/dashboard#map">Find candidates near you</a></div>');
    const trust = $('.hp-trust');
    if (trust) {
      const tick = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
      trust.innerHTML = ['Posting a job is free', 'Job seekers near you', 'Applications in your dashboard'].map(t => `<li>${tick}${t}</li>`).join('');
    }
  }

  // ---------- Notification bell, next to Account settings ----------
  // The bell shows the number of unread notifications; a click opens the latest ones. Unread messages are counted
  // on "My dashboard" instead. The alarm (above) and the dashboard call refreshBell() when the numbers change.
  const BELL_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21h4"/></svg>';
  function bell() {
    const wrap = document.createElement('div'); wrap.className = 'bell-wrap';
    wrap.innerHTML = `<button type="button" class="tab acct-bell" id="acct-bell" aria-expanded="false" aria-controls="bell-panel" title="Notifications">${BELL_ICON}<span class="bell-label">Notifications</span><span class="bell-count" hidden></span></button>
      <div class="bell-panel" id="bell-panel" role="dialog" aria-label="Notifications" hidden></div>`;
    const btn = $('button', wrap), panel = $('.bell-panel', wrap);
    const close = () => { panel.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      if (!panel.hidden) return close();
      panel.hidden = false; btn.setAttribute('aria-expanded', 'true');
      panel.innerHTML = '<p class="bell-empty">Loading...</p>';
      try {
        const { results, unread } = await api.get('/api/notifications?pageSize=8');
        panel.innerHTML = html`<div class="bell-head"><b>Notifications</b>${unread ? raw('<button type="button" class="linkish" data-all>Mark all as read</button>') : ''}</div>` +
          (results.length ? html`<ul class="bell-list">${results.map(n => raw(html`<li class="${n.read ? '' : 'unread'}"><a href="${n.link || '/dashboard#notifications'}" data-id="${n.id}"><b>${n.title}</b>${n.body ? raw(html`<span>${n.body}</span>`) : ''}<small>${ago(n.createdAt)}</small></a></li>`))}</ul>`
            : '<p class="bell-empty">You\'re all caught up.</p>') +
          '<a class="bell-all" href="/dashboard#notifications">See all notifications</a>';
        $('[data-all]', panel)?.addEventListener('click', async () => { await api.post('/api/notifications/read', { all: true }).catch(() => {}); close(); refreshBell(); document.dispatchEvent(new CustomEvent('cjb:counts')); });
        $$('.bell-list a', panel).forEach(a => a.addEventListener('click', () => { api.post('/api/notifications/read', { ids: [Number(a.dataset.id)] }).then(refreshBell).catch(() => {}); close(); }));
      } catch { panel.innerHTML = '<p class="bell-empty">Could not load notifications. Try again.</p>'; }
    });
    panel.addEventListener('click', e => e.stopPropagation());
    document.addEventListener('click', close);
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !panel.hidden) { close(); btn.focus(); } });
    return wrap;
  }
  async function refreshBell() {
    const nav = $('.top .nav'); const dash = nav && $('a.tab[href="/dashboard"]', nav);
    try {
      const c = await api.get('/api/notifications/unread-count');
      const b = $('#acct-bell .bell-count');
      if (b) { b.hidden = !c.notifications; b.textContent = c.notifications > 99 ? '99+' : c.notifications; $('#acct-bell').setAttribute('aria-label', c.notifications ? `Notifications, ${c.notifications} unread` : 'Notifications'); }
      if (dash) {
        let s = $('.count', dash);
        if (c.messages) { if (!s) { s = document.createElement('span'); s.className = 'count'; dash.append(' ', s); } s.textContent = c.messages > 99 ? '99+' : c.messages; s.setAttribute('aria-label', `${c.messages} unread messages`); }
        else if (s) s.remove();
      }
    } catch { /* ignore */ }
  }
  async function logout() {
    try { await api.post('/api/auth/logout'); } catch { /* signed out anyway */ }
    try { window.SJTheme?.clear(); } catch { /* the look goes back to the device setting */ }
    state.me = null; state.csrf = null; location.href = '/';
  }

  // ---------- Employer info for job seekers (dashboard panel and job page) ----------
  const HIDDEN_WHY = {
    sign_in: 'Log in as a job seeker to see it.', not_shared: 'Not shared by the employer. Send a message instead.',
    after_applying: 'Shown after you apply or are invited.', after_interview: 'Shown once an interview is scheduled or you are hired.',
  };
  const EMPLOYER_KIND = { restaurant: 'Restaurant', business: 'Business', home: 'Private home' };
  /** Body of the employer info: the area, about, open positions and contact rows. d is GET /api/jobs/:id/employer. */
  function employerInfoHtml(d) {
    const e = d.employer, c = d.contact;
    const where = e.area ? `${e.area.city}, ${e.area.state} ${e.area.zip}` : '';
    const row = (label, value, key, link) => value
      ? html`<div><dt>${label}</dt><dd>${link ? raw(html`<a href="${link}">${value}</a>`) : value}</dd></div>`
      : c.hidden[key] ? html`<div><dt>${label}</dt><dd class="muted">${HIDDEN_WHY[c.hidden[key]]}</dd></div>` : '';
    const mapLink = c.address ? `https://www.openstreetmap.org/search?query=${encodeURIComponent(c.address)}` : '';
    const anyContact = c.phone || c.email || c.address || Object.keys(c.hidden).length;
    return html`<p class="meta ei-where"><span class="kind ${e.kind}">${EMPLOYER_KIND[e.kind]}</span>${e.verified ? raw(' <span class="tick">Verified</span>') : ''} · ${e.kind === 'home' ? `Home in the ${where} area` : where}</p>
      ${e.description ? raw(html`<p class="ei-about">${e.description}</p>`) : ''}
      <h3>Open positions <span class="count-pill">${d.totalOpenPositions} ${d.totalOpenPositions === 1 ? 'opening' : 'openings'}</span></h3>
      <ul class="ei-jobs">${raw(d.openings.map(j => html`<li class="${j.id === d.jobId ? 'this' : ''}"><div><b>${j.title}</b> <span class="muted">· ${CATEGORY[j.careCategory] || ''}</span>
        <p class="meta">${j.openPositions} of ${j.positions} ${j.positions === 1 ? 'position' : 'positions'} open · ${availabilityText(j.schedule)}${j.startDate ? ` · Starts ${date(j.startDate)}` : ''} · ${pay(j.pay)}</p></div>
        ${j.id === d.jobId ? raw('<span class="muted small">This job</span>') : raw(html`<a class="btn line sm" href="/job?id=${j.id}">Details</a>`)}</li>`).join(''))}</ul>
      <h3>Contact</h3>
      <dl class="ei-contact">
        ${raw(e.contactPerson ? html`<div><dt>Contact person</dt><dd>${e.contactPerson}</dd></div>` : '')}
        ${raw(row('Phone', c.phone, 'phone', c.phone ? 'tel:' + c.phone.replace(/[^+\d]/g, '') : ''))}
        ${raw(row('Email', c.email, 'email', c.email ? 'mailto:' + c.email : ''))}
        ${raw(row(e.kind === 'home' ? 'Home address' : 'Address', c.address, 'address', ''))}
        ${raw(c.address ? html`<div><dt></dt><dd><a href="${mapLink}" target="_blank" rel="noopener">Open in a map</a></dd></div>` : '')}
        ${raw(e.hiringHours ? html`<div><dt>Best time</dt><dd>${e.hiringHours}</dd></div>` : '')}
        ${raw(e.website ? html`<div><dt>Website</dt><dd><a href="${e.website}" target="_blank" rel="noopener nofollow">${e.website.replace(/^https?:\/\//, '')}</a></dd></div>` : '')}
        ${raw(anyContact ? '' : '<div><dt></dt><dd class="muted">No phone or email shared. Send a message instead.</dd></div>')}
      </dl>
      ${e.kind === 'home' ? raw('<p class="hint">Families share their home address only after an interview is set. Meet somewhere public first.</p>') : ''}`;
  }

  // ---------- Restaurants near a ZIP code (Overture Maps open data): places to ask about dishwasher work ----------
  const PLACE_KIND = { restaurant: 'Restaurant', fast_food: 'Fast food', cafe: 'Café' };
  const placeAddress = a => [a.street, [a.city, [a.state, a.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(', ');
  const directions = p => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.name)}%20${p.mapPoint.lat},${p.mapPoint.lng}`;
  function placeCard(p) {
    const addr = placeAddress(p.address);
    return html`<article class="place-card" id="r-${p.id}" data-id="${p.id}">
      <div class="pc-top"><h4>${p.name}</h4>${p.distanceMiles != null ? raw(html`<span class="muted small">${miles(p.distanceMiles)}</span>`) : ''}</div>
      <p class="meta">${PLACE_KIND[p.kind] || 'Restaurant'}${p.cuisine ? ` · ${p.cuisine}` : ''}${addr ? ` · ${addr}` : ''}</p>
      <p class="pc-links">${p.phone ? raw(html`<a class="btn line sm" href="tel:${p.phone.replace(/[^+\d]/g, '')}">Call ${p.phone}</a>`) : ''}${p.website ? raw(html`<a class="btn line sm" href="${p.website}" target="_blank" rel="noopener nofollow">Website</a>`) : ''}<a class="btn line sm" href="${directions(p)}" target="_blank" rel="noopener">Directions</a></p>
    </article>`;
  }
  const placePopup = p => `<div class="pop"><b>${esc(p.name)}</b><br>${esc(PLACE_KIND[p.kind] || 'Restaurant')}${p.cuisine ? ' · ' + esc(p.cuisine) : ''}<br>${esc(placeAddress(p.address))}${p.phone ? `<br><a href="tel:${esc(p.phone.replace(/[^+\d]/g, ''))}">${esc(p.phone)}</a>` : ''}<br><small>No job posted here yet. Ask about dishwasher work.</small></div>`;
  const placePoint = p => ({ id: p.id, lat: p.mapPoint.lat, lng: p.mapPoint.lng, kind: 'place', title: p.name, place: p });
  /** The restaurants section: header, note and a list that fills in. */
  const placesSection = () => `<section class="places" id="places"><div class="places-head"><h3>Restaurants near you</h3><a class="osm-credit" href="https://overturemaps.org/" target="_blank" rel="noopener">Places data: Overture Maps Foundation</a></div>
    <p class="hint">Restaurants, cafés and fast-food places near you. They haven't posted a job on SkiledJob, so there's no opening listed: call or stop by to ask about dishwasher work.</p>
    <div class="places-list" id="places-list"><p class="loading">Loading restaurants near you...</p></div></section>`;
  async function watchRestaurants(zip, radius, onData) {
    const list = $('#places-list');
    let r;
    try { r = await api.get(`/api/restaurants?${new URLSearchParams({ zip, radius: Math.min(Number(radius) || 10, 10) })}`); }
    catch (err) { if (list) list.innerHTML = html`<p class="muted">${err.message}</p>`; return; }
    if (!list?.isConnected) return;
    const n = r.results.length;
    list.innerHTML = n ? html`<p class="muted small">${n === 150 ? `The 150 nearest, all within ${miles(r.results[n - 1].distanceMiles)}` : `${n} within ${r.radius} miles`}</p>` + r.results.map(placeCard).join('')
      : '<p class="muted">No restaurants found near here. Try a larger distance.</p>';
    onData?.(r.results);
  }

  // ---------- Dishwashing jobs from other job sites (Jooble, Adzuna): labelled, linked to the original ad ----------
  const webPay = p => (p.min == null && p.max == null ? 'Pay not listed' : `${pay({ min: p.min, max: p.max, unit: p.unit })}${p.estimated ? ' (estimated)' : ''}`);
  const srcBadge = x => html`<a class="src-badge" href="${x.sourceUrl}" target="_blank" rel="noopener">Jobs by <b>${x.source}</b></a>`;
  const webCard = x => html`<article class="item dw-job web-job" id="r-${x.id}" data-id="${x.id}">
      <div class="rhead"><h3><a href="${x.detailUrl || x.url}">${x.title}</a> <span class="kind-badge ext">External Job Listing</span></h3><span class="pay-tag">${webPay(x.pay)}</span></div>
      <p class="meta">${x.company || 'Employer not named'} · ${x.location ? `${x.location.city}, ${x.location.state}` : x.locationLabel || ''}${x.distanceMiles != null ? ` · about ${miles(x.distanceMiles)}` : ''}${x.postedAt ? ` · Posted ${date(x.postedAt)}` : ''}</p>
      ${x.snippet ? raw(html`<p class="snip">${x.snippet}</p>`) : ''}
      <p class="web-src"><a class="btn line sm" href="${x.url}" target="_blank" rel="noopener nofollow">Apply on the company site ↗</a> <span class="muted small">Listed by ${x.source}</span></p>
      <p class="fine">You apply on the employer's own site; SkiledJob does not receive this application.</p></article>`;
  /** The "From other job sites" section. In accounts only sources whose terms allow it (inAccounts) are shown. */
  function webList(web, { inAccount = false } = {}) {
    if (!web) return '';
    const results = inAccount ? web.results.filter(x => x.inAccounts) : web.results;
    const head = html`<div class="web-head" id="web"><h3>External job listings</h3><p class="muted small">Collected from employers' public job boards and licensed job APIs, and checked every day.</p></div>`;
    if (!web.configured) return head + '<p class="muted small">Listings from other job sites aren\'t switched on yet.</p>';
    if (!results.length) return head + html`<p class="muted small">None found within ${web.radius} miles right now. We check again every day.</p>`;
    return head + results.map(webCard).join('');
  }
  const webPoint = x => ({ id: x.id, lat: x.mapPoint.lat, lng: x.mapPoint.lng, kind: 'web', title: x.title, w: x });
  const webPopup = w => `<div class="pop"><b>${esc(w.title)}</b><br>${esc(w.company || '')}<br>${esc(webPay(w.pay))}${w.distanceMiles != null ? ` · about ${esc(miles(w.distanceMiles))}` : ''}<br><a href="${esc(w.detailUrl || w.url)}">View</a> · <a href="${esc(w.url)}" target="_blank" rel="noopener nofollow">Apply on the company site</a> · ${esc(w.source || '')}</div>`;

  // Invite friends: a friend's link (/register?ref=CODE) is remembered on this browser for 30 days, so the code still
  // reaches sign-up after the visitor looks around first. The server decides whether it counts.
  const REF_KEY = 'sj_ref', REF_DAYS = 30;
  try {
    const ref = new URLSearchParams(location.search).get('ref');
    if (ref && /^[A-Za-z0-9]{8}$/.test(ref)) localStorage.setItem(REF_KEY, JSON.stringify({ code: ref.toUpperCase(), at: Date.now() }));
  } catch { /* storage switched off */ }
  function refCode() {
    try { const v = JSON.parse(localStorage.getItem(REF_KEY) || 'null'); return v && Date.now() - v.at < REF_DAYS * 864e5 ? v.code : null; } catch { return null; }
  }

  /** "Continue with Google": fills slot only when the server has Google sign-in turned on (otherwise nothing shows). */
  async function googleSlot(slot, href, label = 'Continue with Google') {
    if (!slot) return false;
    let on = false;
    try { on = !!(await api.get(slot.dataset.providers || '/api/auth/providers')).google; } catch { on = false; }
    if (!on) return false;
    slot.innerHTML = `<a class="g-btn" href="${esc(href)}"><svg class="g-logo" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg><span>${esc(label)}</span></a>`;
    // "or" goes between the two ways in: above the button when it comes after the form (Log in), below it otherwise.
    slot.insertAdjacentHTML(slot.classList.contains('g-after') ? 'afterbegin' : 'beforeend', '<p class="g-or"><span>or</span></p>');
    slot.hidden = false;
    return true;
  }
  // Join page: "Continue with Google" under each account type (shown only when Google sign-in is turned on).
  if (location.pathname.replace(/\.html$/, '') === '/register') {
    document.addEventListener('DOMContentLoaded', () => document.querySelectorAll('[data-g-role]').forEach(s => googleSlot(s, `/api/auth/google/start?role=${encodeURIComponent(s.dataset.gRole)}`)));
  }
  // Join page after "Continue with Google" without an account: keep the Google step on the way to the form.
  if (location.pathname.replace(/\.html$/, '') === '/register' && new URLSearchParams(location.search).get('google') === '1') {
    document.addEventListener('DOMContentLoaded', () => document.querySelectorAll('a[href^="/signup?role="]').forEach(a => { a.href += '&google=1'; }));
  }

  // ---------- Human check (Cloudflare Turnstile) ----------
  // Shown on sign-up, log in and forgot password only when a Super Admin has switched it on. Returns token(), which
  // goes in the request as humanToken, and reset() for a new try (each token works once).
  let turnstileReady = null;
  function loadTurnstile() {
    turnstileReady ??= new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      s.async = true; s.onload = () => resolve(window.turnstile); s.onerror = () => { turnstileReady = null; reject(new Error('The human check could not load.')); };
      document.head.append(s);
    });
    return turnstileReady;
  }
  async function humanCheck(form, url = '/api/auth/human-check', theme = 'light') {
    const off = { on: false, token: () => undefined, reset() {} };
    let cfg; try { cfg = await request('GET', url); } catch { return off; }
    if (!cfg?.enabled || !cfg.siteKey) return off;
    const box = document.createElement('div');
    box.className = 'human-check'; box.dataset.field = 'humanCheck';
    const submit = [...form.querySelectorAll('button')].filter(b => b.type === 'submit').pop();
    (submit || form.lastElementChild).before(box);
    try {
      const ts = await loadTurnstile();
      const id = ts.render(box, { sitekey: cfg.siteKey, theme, size: 'flexible' });
      return { on: true, token: () => ts.getResponse(id) || undefined, reset: () => { try { ts.reset(id); } catch { /* gone */ } } };
    } catch {
      box.innerHTML = '<p class="err">The human check could not load. Check your connection, then reload this page.</p>';
      return { on: true, token: () => undefined, reset() {} };
    }
  }

  window.CJB = { memberGate, refCode, googleSlot, humanCheck,
    $, $$, api, ApiError, me, setMe, requireUser, logout, esc, html, raw, GEAR_ICON, refreshBell,
    onSubmit, showErrors, clearErrors, busy, toast, tags, num,
    CATEGORY, EMPLOYMENT, DAYS, SLOTS, STATUS, money, pay, rate, date, dateTime, ago, miles, statusBadge, scheduleText,
    catLabel, empLabel, payCredit, extCredit, kindBadge, waBadge, WORK_ARRANGEMENT, units, setUnits, introBanner, weekGrid, weekView, availabilityEditor, availabilityView, availabilityText, matchPill, matchWhy, makeMap, deviceLocation, employerInfoHtml, placesSection, watchRestaurants, placePoint, placePopup, webList, webPoint, webPopup, locationPicker, payGroups, jobPopup, initialBadge, logoBadge, bindLogos, areaMap,
  };
  document.addEventListener('DOMContentLoaded', header);
  document.addEventListener('DOMContentLoaded', announcements);
})();
