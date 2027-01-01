// Map + list search for jobs (job seekers) or candidates (employers).
// Searches start from the member's own profile location (the server enforces it). Job seekers have a number of
// free job searches a day (the server counts them); paging, sorting and the map of a search are not new searches.
const SEARCH_MAIN = document.querySelector('main');
const SEARCH_PRISTINE = SEARCH_MAIN.innerHTML;
let searchGen = 0;
function switchSearch(url, push) {
  if (push) history.pushState(null, '', url);
  SEARCH_MAIN.innerHTML = SEARCH_PRISTINE;
  startSearch();
  scrollTo(0, 0);
}
addEventListener('popstate', () => { if (location.pathname.replace(/\.html$/, '') === '/search') switchSearch(location.href, false); });
startSearch();

async function startSearch() {
  const gen = ++searchGen;
  const { $, $$, api, html, raw, esc, pay, rate, miles, CATEGORY, EMPLOYMENT, matchPill, matchWhy, makeMap, scheduleText, availabilityText, date } = CJB;
  const params = new URLSearchParams(location.search);
  const type = params.get('type') === 'jobs' ? 'jobs' : 'caregivers';
  // Visitors: the jobs near the area their connection shows, as a summary (no details, no applying, no other place).
  if (type === 'jobs' && !(await CJB.me())) return visitorJobs(gen);
  if (!(await CJB.memberGate(type === 'caregivers' ? 'caregivers' : 'jobs'))) return;   // members only
  const form = $('#search-form'), results = $('#results'), msg = $('#s-msg');
  let page = 1;
  const placeSearch = false; // searches are always around the profile location
  const CARE = '__care';     // "Care" in the job category list: Care Jobs (not a real category slug)
  const me0 = await CJB.me();
  const seeker = type === 'jobs' && me0?.role === 'caregiver';
  // Job seekers have a daily free search limit only while the Super Admin has card payments switched on, and not
  // while a paid unlock runs. The server decides; the page only follows what /api/jobs/search-quota says.
  let limited = false;
  const VIEW_KEY = 'sj_search_view';
  let view = (() => { try { return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'map'; } catch { return 'map'; } })();
  $('.seg').insertAdjacentHTML('afterend', `<div class="s-tools"><div class="seg small" role="group" aria-label="Show results as"><button type="button" data-view="list">List</button><button type="button" data-view="map">Map</button></div>
    <div class="seg small" role="group" aria-label="Distance in"><button type="button" data-units="mi">Miles</button><button type="button" data-units="km">Km</button></div></div>`);
  const syncTools = () => {
    $('main').classList.toggle('s-list', view === 'list');
    $$('[data-view]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
    $$('[data-units]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.units === CJB.units())));
    if (view === 'list') { const more = $('details.more'); if (more) more.open = true; }
    dispatchEvent(new Event('resize'));
  };
  $$('[data-view]').forEach(b => b.addEventListener('click', () => { view = b.dataset.view; try { localStorage.setItem(VIEW_KEY, view); } catch { /* private mode */ } syncTools(); }));
  $$('[data-units]').forEach(b => b.addEventListener('click', () => { CJB.setUnits(b.dataset.units); syncTools(); run({ push: false }); }));
  $('#s-title').textContent = type === 'jobs' ? 'Find jobs near you' : 'Find candidates near you';
  document.title = (type === 'jobs' ? 'Find jobs' : 'Find candidates') + ' | SkiledJob';
  // One job category list: "Care" (Care Jobs: caregiving jobs posted here and from the CareJobs.Now feed) is one of
  // the categories. Care shows the care filters; any other category searches Special Jobs in that category.
  let syncCat = () => {};
  if (type === 'jobs') {
    form.elements.payMax.innerHTML = [['', 'Any pay'], ['20', 'Up to $20/hr'], ['15', 'Up to $15/hr'], ['unlisted', 'Pay not listed']].map(([v, l]) => html`<option value="${v}">${l}</option>`).join('');
    const careWrap = form.elements.category.closest('.fieldwrap'), jobWrap = form.elements.jobCategory.closest('.fieldwrap');
    careWrap.before(jobWrap); jobWrap.classList.remove('only-jobs');
    form.elements.jobCategory.options[0].insertAdjacentHTML('afterend', `<option value="${CARE}">Care</option>`);
    careWrap.insertAdjacentHTML('beforebegin', '<div class="fieldwrap"><label class="lab" for="s-caretype">Care job</label><select class="field" id="s-caretype" name="careJobType"><option value="">All care jobs</option></select></div>');
    api.get('/api/care-job-types').then(r => {
      form.elements.careJobType.insertAdjacentHTML('beforeend', r.results.map(t => html`<option value="${t.slug}">${t.name}</option>`).join(''));
      if (params.get('careJobType')) form.elements.careJobType.value = params.get('careJobType');
    }).catch(() => {});
    syncCat = () => {
      const v = form.elements.jobCategory.value, care = v === CARE;
      form.elements.care.value = care ? '1' : '';
      form.elements.special.value = v && !care ? '1' : '';
      for (const n of ['careJobType', 'category']) { const w = form.elements[n].closest('.fieldwrap'); w.hidden = !care; form.elements[n].disabled = !care; }
      const src = form.elements.source; if (src) { src.closest('.fieldwrap').hidden = care; src.disabled = care; }
    };
    form.elements.jobCategory.addEventListener('change', syncCat);
    if (params.get('care')) form.elements.jobCategory.value = CARE;
    syncCat();
  }
  if (type === 'jobs') {
    form.elements.postedWithin?.closest('.fieldwrap').insertAdjacentHTML('beforebegin', '<div class="fieldwrap only-jobs"><label class="lab" for="s-arr">Where the work happens</label><select class="field" id="s-arr" name="arrangement"><option value="">On site, hybrid or remote</option><option value="onsite">On site</option><option value="hybrid">Hybrid</option><option value="remote">Remote</option></select></div>');
  } else {
    // Candidates: the industry they want to work in (their chosen job categories).
    const jc = form.elements.jobCategory?.closest('.fieldwrap');
    if (jc) { jc.classList.remove('only-jobs'); jc.querySelector('label').textContent = 'Industry they want'; }
  }
  $$(type === 'jobs' ? '.only-caregivers' : '.only-jobs', form).forEach(el => el.remove());
  const sorts = type === 'jobs' ? [['', 'Best match / nearest'], ['distance', 'Nearest'], ['newest', 'Newest'], ['pay', 'Highest pay']] : [['distance', 'Nearest'], ['references', 'Has references first'], ['experience', 'Most experience'], ['rate', 'Lowest rate']];
  $('#s-sort').innerHTML = sorts.map(([v, l]) => html`<option value="${v}">${l}</option>`).join('');

  // Job categories are configurable by admins: fill the filter from the server, then restore the URL's choice.
  const catSel = form.elements.jobCategory;
  const catsReady = catSel ? api.get('/api/job-categories').then(r => {
    catSel.insertAdjacentHTML('beforeend', r.results.map(c => html`<option value="${c.slug}">${c.name}</option>`).join(''));
    if (params.get('jobCategory')) catSel.value = params.get('jobCategory');
    // Job type (e.g. Taxi Driver inside Transportation & Delivery): shown when the chosen category has types;
    // picking one searches job titles and descriptions for its words, through the Keywords field.
    const types = Object.fromEntries(r.results.map(c => [c.slug, c.jobTypes || []]));
    catSel.closest('.fieldwrap').insertAdjacentHTML('afterend', '<div class="fieldwrap only-jobs" id="s-jobtype-wrap" hidden><label class="lab" for="s-jobtype">Job type</label><select class="field" id="s-jobtype"></select></div>');
    const typeSel = $('#s-jobtype'), typeWrap = $('#s-jobtype-wrap'), kw = form.elements.q;
    const syncTypes = () => {
      const list = types[catSel.value] || [];
      typeWrap.hidden = !list.length;
      typeSel.innerHTML = '<option value="">All job types</option>' + list.map(t => html`<option value="${t.search}">${t.title}</option>`).join('');
      typeSel.value = list.some(t => t.search === kw.value) ? kw.value : '';
    };
    catSel.addEventListener('change', () => { if ([...typeSel.options].some(o => o.value && o.value === kw.value)) kw.value = ''; syncTypes(); });
    typeSel.addEventListener('change', () => { kw.value = typeSel.value; });
    kw.addEventListener('input', () => { typeSel.value = [...typeSel.options].some(o => o.value === kw.value) ? kw.value : ''; });
    syncTypes();
  }).catch(() => {}) : Promise.resolve();
  // Restore the search from the URL so it can be shared or bookmarked.
  for (const [k, v] of params) { if (['care', 'special'].includes(k)) continue; const el = form.elements[k]; if (el && el.type !== 'checkbox') el.value = v; else if (el) el.checked = v === 'true'; }
  if (type === 'jobs') { catsReady.then(() => { if (params.get('care')) form.elements.jobCategory.value = CARE; syncCat(); }); syncCat(); }
  if (form.elements.radius && !['5', '10', '25', '50', '100'].includes(form.elements.radius.value)) form.elements.radius.value = '25';
  // Full time / Part time: the employment type filter.
  const empSel = form.elements.employmentType;
  const syncHours = () => $$('[data-emp]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.emp === (['full_time', 'part_time'].includes(empSel.value) ? empSel.value : ''))));
  $$('[data-emp]').forEach(b => b.addEventListener('click', () => {
    empSel.value = b.dataset.emp; syncHours();
    if (limited) { msg.hidden = false; msg.textContent = 'Press Search to see jobs with these hours.'; } else { page = 1; run(); }
  }));
  empSel.addEventListener('change', syncHours); syncHours();
  const statesReady = Promise.resolve();
  // A link that picks a job category or type (e.g. from the home page) shows the filters it set.
  if (type === 'jobs' && (params.get('jobCategory') || params.get('q'))) { const more = $('details.more', form); if (more) more.open = true; }
  const map = makeMap($('#map'));
  // No ZIP box, "Use my location" or "Search this area": searches start from the profile location (server-enforced).

  // Where searches start, and (job seekers) how many free searches are left today.
  const quotaEl = $('#s-quota');
  async function showQuota() {
    const qt = await api.get('/api/jobs/search-quota').catch(() => null);
    if (!qt) return null;
    $('#s-place').textContent = qt.place || 'No location in your profile yet';
    if (!seeker) return qt;
    limited = !!qt.limitActive && !qt.unlockedUntil;
    quotaEl.hidden = !qt.limitActive && !qt.unlockedUntil;
    if (qt.unlockedUntil) { quotaEl.textContent = `You have unlimited job searches until ${CJB.dateTime ? CJB.dateTime(qt.unlockedUntil) : new Date(qt.unlockedUntil).toLocaleString()}.`; return qt; }
    if (!limited) return qt;
    const o = qt.paidUnlock || {};
    quotaEl.textContent = qt.remaining > 0
      ? `You have ${qt.remaining} free job ${qt.remaining === 1 ? 'search' : 'searches'} left today. Choose your filters, then press Search.`
      : 'You have used today\'s free job search. You can still open its results, change the sort or see other pages. A new free search is available after midnight (UTC).';
    if (o.available) {
      quotaEl.insertAdjacentHTML('beforeend', html` <button type="button" class="btn main sm s-unlock" id="s-unlock">Unlock unlimited searches for ${o.days} days: $${(o.priceCents / 100).toFixed(2)}</button><small class="s-unlock-note">One card payment on Stripe's secure page. It does not renew automatically.</small>`);
      $('#s-unlock').addEventListener('click', e => CJB.busy(e.currentTarget, async () => {
        try { const r = await api.post('/api/payments/search-unlock/checkout', {}); location.href = r.url; }
        catch (err) { msg.hidden = false; msg.textContent = err.message; }
      }));
    }
    return qt;
  }

  function query() {
    const q = new URLSearchParams();
    for (const [k, v] of new FormData(form)) if (v !== '' && k !== 'radius' && !(k === 'jobCategory' && v === CARE)) q.set(k, v);
    q.set('radius', form.elements.radius.value || '25');
    return q;
  }

  // Job card: company initial, title and company, the key facts as chips, then schedule, match and the actions.
  const PIN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>';
  const CLOCK = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
  const BAG = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';
  const jobCardHtml = j => {
    const payText = j.pay?.text ? j.pay.text : pay(j.pay);
    const sched = j.sourceType === 'aggregated' && !(j.schedule && Object.keys(j.schedule).length) ? 'Schedule: see the listing' : `Schedule: ${availabilityText(j.schedule)}`;
    const credits = [CJB.payCredit(j.pay), CJB.extCredit(j.external?.credit)].filter(Boolean).join(' · ');
    return html`<article class="rcard jcard" id="r-${j.id}" data-id="${j.id}">
    <div class="jc-top"><span class="jc-logo" aria-hidden="true">${(j.employer.name || j.title || '?').trim()[0].toUpperCase()}</span>
      <div class="jc-head"><div class="rhead"><h2><a href="/job?id=${j.id}">${j.title}</a></h2>${raw(matchPill(j.match))}</div>
        <p class="jc-co">${j.employer.name}${j.employer.verified ? raw(' <span class="tick" title="Verified organization">Verified</span>') : ''}</p></div>
      ${me0?.role === 'caregiver' ? raw(html`<button type="button" class="bookmark" data-save="${j.id}" aria-pressed="false" aria-label="Save ${j.title}" title="Save job"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h12v18l-6-4-6 4z"/></svg></button>`) : ''}</div>
    <ul class="jc-chips">${payText ? raw(html`<li class="jc-pay">${payText}</li>`) : ''}
      ${j.location ? raw(html`<li>${raw(PIN)}${j.location.city}, ${j.location.state}${j.distanceMiles != null && !placeSearch ? ` · ${miles(j.distanceMiles)}` : ''}</li>`) : ''}
      ${j.employmentType ? raw(html`<li>${raw(BAG)}${CJB.empLabel(j.employmentType)}</li>`) : ''}<li>${CJB.catLabel(j)}</li></ul>
    <p class="jc-sched">${raw(CLOCK)}<span>${sched}${j.startDate ? ` · Starts ${date(j.startDate)}` : ''}</span></p>
    ${raw(matchWhy(j.match))}
    <div class="jc-foot"><span class="jc-src">${raw(CJB.kindBadge(j))}${raw(credits)}</span>
      <span class="ractions"><button type="button" class="linkish show-on-map">Show on map</button><a class="btn main sm" href="/job?id=${j.id}">View job</a></span></div></article>`;
  };

  const cgCardHtml = c => html`<article class="rcard person" id="r-${c.id}" data-id="${c.id}">
    ${c.photoUrl ? raw(html`<img class="avatar" src="${c.photoUrl}" alt="">`) : raw(html`<span class="avatar ph" aria-hidden="true">${c.name[0]}</span>`)}
    <div><div class="rhead"><h2><a href="/caregiver?id=${c.id}">${c.name}</a></h2></div>
    <p class="meta">${c.headline || (c.careCategories || []).map(x => CATEGORY[x]).join(', ')}</p>
    <p class="meta"><b>${rate(c.rate)}</b> · ${c.experienceYears} yrs exp · ${c.location ? `${c.location.city}, ${c.location.state}` : ''} · ${miles(c.distanceMiles)}</p>
    ${c.availableFrom || c.availability ? raw(html`<p class="meta">Available: ${availabilityText(c.availability)}${c.availableFrom ? ` · Can start ${date(c.availableFrom)}` : ''}</p>`) : ''}
    <p class="meta">${c.referenceCount ? raw(html`<span class="ref-badge" title="References are shared once this person applies to your job or you invite them"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>${c.referenceCount} ${c.referenceCount === 1 ? 'reference' : 'references'}</span>`) : ''}${c.verified.account ? raw(html`<span class="tick">Email verified</span>`) : ''}${c.rating ? ` · ★ ${c.rating.average} (${c.rating.count})` : ''}</p>
    <div class="ractions"><a class="btn main sm" href="/caregiver?id=${c.id}">View profile</a><button type="button" class="linkish show-on-map">Show on map</button></div></div></article>`;

  async function run({ push = true } = {}) {
    const q = query();
    q.set('page', page); q.set('pageSize', 20);
    msg.hidden = true;
    results.innerHTML = '<p class="loading">Searching...</p>';
    if (gen !== searchGen) return; // the visitor switched to another search meanwhile
    if (push) { const shown = new URLSearchParams(q); shown.delete('pageSize'); shown.set('type', type); history.replaceState(null, '', '?' + shown); }
    try {
      const base = type === 'jobs' ? '/api/jobs' : '/api/caregivers';
      const [list, pts] = await Promise.all([api.get(`${base}/nearby?${q}`), api.get(`${base}/map?${q}`)]);
      if (gen !== searchGen) return;
      const byPlace = false;
      const where = `within ${list.radius} miles of ${list.origin.label}`;
      $('#s-count').textContent = `${list.total} ${type === 'jobs' ? (list.total === 1 ? 'job' : 'jobs') : (list.total === 1 ? 'caregiver' : 'caregivers')} ${where}`;
      results.innerHTML = list.results.length ? (type === 'jobs' ? CJB.payGroups(list.results, jobCardHtml, { apart: q.get('special') === '1' && q.get('payMax') !== 'unlisted' }) : list.results.map(cgCardHtml).join(''))
        : html`<div class="empty"><p><b>No ${type === 'jobs' ? 'jobs' : 'caregivers'} found here yet.</b></p><p>Try a larger distance or fewer filters.</p></div>`;
      // A state or city search has no distance circle: the map fits the jobs found.
      map?.show(byPlace ? null : list.origin, list.radius, pts.points,
        p => type === 'jobs'
          ? CJB.jobPopup(p, list.origin.label)
          : `<b>${esc(p.name)}</b><br>${esc(p.headline || '')}<br>${esc(rate(p.rate))} · about ${esc(miles(p.distanceMiles))}<br><a href="/caregiver?id=${esc(p.id)}">View profile</a>`,
        p => { const card = $(`#r-${CSS.escape(p.id)}`); if (card) { $$('.rcard.hl').forEach(c => c.classList.remove('hl')); card.classList.add('hl'); card.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } });
      $$('[data-save]', results).forEach(b => b.addEventListener('click', async () => {
        const on = b.getAttribute('aria-pressed') === 'true';
        try { await (on ? api.del : api.put)(`/api/caregiver/saved-jobs/${b.dataset.save}`); b.setAttribute('aria-pressed', String(!on)); CJB.toast(on ? 'Removed from saved jobs.' : 'Saved. Find it in your dashboard under Saved jobs.'); }
        catch (err) { CJB.toast(err.message); }
      }));
      $$('.show-on-map', results).forEach(b => b.addEventListener('click', () => {
        const p = pts.points.find(x => x.id === b.closest('.rcard').dataset.id);
        if (p) { map.focus(p.id); $('#map').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
      }));
      const pages = Math.ceil(list.total / list.pageSize);
      $('#pager').innerHTML = pages > 1 ? html`<button type="button" class="btn line sm" data-p="${page - 1}" ${page <= 1 ? raw('disabled') : ''}>Previous</button><span>Page ${page} of ${pages}</span><button type="button" class="btn line sm" data-p="${page + 1}" ${page >= pages ? raw('disabled') : ''}>Next</button>` : '';
      $$('#pager [data-p]').forEach(b => b.addEventListener('click', () => { page = +b.dataset.p; run(); results.scrollIntoView({ behavior: 'smooth' }); }));
    } catch (err) {
      results.innerHTML = '';
      $('#pager').innerHTML = ''; $('#s-count').textContent = '';
      // The daily limit is explained in the note above the filters; here only what happened.
      msg.hidden = false; msg.textContent = err.code === 'search_limit' ? 'That is a new search, and today\'s free search is already used. Go back to your earlier filters to see its results again.' : err.message;
      if (err.code === 'needs_location') msg.insertAdjacentHTML('beforeend', ' <a href="/dashboard#profile">Add it in your profile</a>');
    }
    if (limited) showQuota();
  }

  form.addEventListener('submit', e => { e.preventDefault(); page = 1; run(); });

  syncTools();
  // Back from Stripe: the server checks the payment with Stripe before unlocking anything.
  if (seeker && params.get('unlock')) {
    const sid = params.get('session_id');
    const clean = new URLSearchParams(location.search); clean.delete('unlock'); clean.delete('session_id');
    history.replaceState(null, '', '?' + clean);
    if (params.get('unlock') === 'done' && sid) {
      try { const r = await api.post('/api/payments/search-unlock/confirm', { sessionId: sid }); CJB.toast(`Thank you! You have unlimited job searches until ${new Date(r.unlockedUntil).toLocaleString()}.`); }
      catch (err) { msg.hidden = false; msg.textContent = err.message; }
    } else if (params.get('unlock') === 'cancelled') { msg.hidden = false; msg.textContent = 'Payment cancelled. Nothing was charged.'; }
  }
  const qt = await showQuota();
  if (gen !== searchGen) return;
  // Job seekers: opening the page does not use their free search, unless a link chose a search (e.g. a job category).
  const fromLink = [...params.keys()].some(k => !['type', 'special', 'unlock', 'session_id'].includes(k));
  if (!limited || fromLink) Promise.all([statesReady, catsReady]).finally(() => run({ push: false }));
  else if (qt && !qt.place) { msg.hidden = false; msg.textContent = 'Add your ZIP code to your profile to search for jobs near you.'; msg.insertAdjacentHTML('beforeend', ' <a href="/dashboard#profile">Add it in your profile</a>'); }
}

/** Visitors (not signed in): local jobs only, near the city their internet connection shows (the server decides the
 *  place; there is no ZIP box). Each job is a summary: title, company, town, distance, pay, hours and category. Seeing a
 *  job's details, saving it and applying are for members, so every card and map pin leads to Join free / Log in. */
async function visitorJobs(gen) {
  const { $, $$, api, html, raw, esc, pay, miles, makeMap } = CJB;
  const form = $('#search-form'), results = $('#results'), msg = $('#s-msg');
  const next = encodeURIComponent(location.pathname + location.search);
  const JOIN = '/register', LOGIN = `/login?next=${next}`;
  document.title = 'Jobs near you | SkiledJob';
  $('#s-title').textContent = 'Jobs near you';
  $('#s-lede').textContent = 'Local jobs near the area your internet connection shows (approximate). Join free to search by ZIP code, see job details and apply.';
  // Only distance, job category and hours: no place, keywords or other filters.
  $('.s-place-edit').textContent = 'Join to search another place';
  $('.s-place-edit').href = JOIN;
  const jobWrap = form.elements.jobCategory.closest('.fieldwrap');
  form.elements.category.closest('.fieldwrap').replaceWith(jobWrap);
  jobWrap.classList.remove('only-jobs');
  form.insertAdjacentHTML('beforeend', '<input type="hidden" name="employmentType" value="">');
  $('details.more', form)?.remove();
  const emp = form.elements.employmentType;
  api.get('/api/job-categories').then(r => {
    form.elements.jobCategory.insertAdjacentHTML('beforeend', r.results.map(c => html`<option value="${c.slug}">${c.name}</option>`).join(''));
  }).catch(() => {});
  const VIEW_KEY = 'sj_search_view';
  let view = (() => { try { return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'map'; } catch { return 'map'; } })();
  $('.seg').insertAdjacentHTML('afterend', '<div class="s-tools"><div class="seg small" role="group" aria-label="Show results as"><button type="button" data-view="list">List</button><button type="button" data-view="map">Map</button></div></div>');
  const sync = () => {
    $('main').classList.toggle('s-list', view === 'list');
    $$('[data-view]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
    $$('[data-emp]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.emp === emp.value)));
    dispatchEvent(new Event('resize'));
  };
  $$('[data-view]').forEach(b => b.addEventListener('click', () => { view = b.dataset.view; try { localStorage.setItem(VIEW_KEY, view); } catch { /* private mode */ } sync(); }));
  $$('[data-emp]').forEach(b => b.addEventListener('click', () => { emp.value = b.dataset.emp; sync(); run(); }));
  const map = makeMap($('#map'));
  const PIN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>';
  const BAG = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';
  const payOf = j => (j.pay?.text ? j.pay.text : pay(j.pay));
  const card = j => html`<article class="rcard jcard v-card" id="r-${j.key}" data-id="${j.key}">
    <div class="jc-top"><span class="jc-logo" aria-hidden="true">${(j.employer || j.title || '?').trim()[0].toUpperCase()}</span>
      <div class="jc-head"><div class="rhead"><h2>${j.title}</h2></div><p class="jc-co">${j.employer}${j.employerVerified ? raw(' <span class="tick" title="Verified organization">Verified</span>') : ''}</p></div></div>
    <ul class="jc-chips">${payOf(j) ? raw(html`<li class="jc-pay">${payOf(j)}</li>`) : ''}
      ${j.location ? raw(html`<li>${raw(PIN)}${j.location.city}, ${j.location.state}${j.distanceMiles != null ? ` · ${miles(j.distanceMiles)}` : ''}</li>`) : ''}
      ${j.employmentType ? raw(html`<li>${raw(BAG)}${CJB.empLabel(j.employmentType)}</li>`) : ''}<li>${CJB.catLabel(j)}</li></ul>
    <div class="jc-foot"><span class="jc-src">${raw(CJB.extCredit(j.credit))}</span>
      <span class="ractions"><button type="button" class="linkish show-on-map">Show on map</button><a class="btn main sm" href="${JOIN}">Join free to see details</a></span></div></article>`;
  const popup = p => `<div class="pop jp v-pop"><div class="jp-body"><b class="jp-title">${esc(p.title)}</b><span class="jp-co">${esc(p.employer)}</span>
    <dl class="jp-facts">${payOf(p) ? `<div><dt>Pay</dt><dd><b>${esc(payOf(p))}</b></dd></div>` : ''}${p.location ? `<div><dt>Where</dt><dd>${esc(p.location.city)}, ${esc(p.location.state)} <span class="muted">(approximate area)</span></dd></div>` : ''}
    ${p.distanceMiles != null ? `<div><dt>Distance</dt><dd>${esc(miles(p.distanceMiles))}</dd></div>` : ''}<div><dt>Type</dt><dd>${esc([CJB.empLabel(p.employmentType), CJB.catLabel(p)].filter(Boolean).join(' · '))}</dd></div></dl>
    <p class="muted">Join free to see the details and apply.</p><a class="btn main sm" href="${JOIN}">Join free</a> <a href="${LOGIN}">Log in</a></div></div>`;

  async function run() {
    results.innerHTML = '<p class="loading">Finding jobs near you...</p>';
    msg.hidden = true; $('#pager').innerHTML = '';
    const q = new URLSearchParams();
    for (const [k, v] of new FormData(form)) if (v !== '') q.set(k, v);
    try {
      const r = await api.get(`/api/jobs/visitor?${q}`);
      if (gen !== searchGen) return;
      if (!r.origin) {
        $('#s-place').textContent = 'We could not tell your area';
        $('#s-count').textContent = '';
        results.innerHTML = html`<div class="empty"><p><b>We could not tell which area you are in.</b></p><p>Join free to search for jobs near your ZIP code.</p><p><a class="btn main sm" href="${JOIN}">Join free</a> <a class="btn line sm" href="${LOGIN}">Log in</a></p></div>`;
        map?.show(null, r.radius, [], () => '');
        return;
      }
      $('#s-place').textContent = `${r.origin.label} (approximate)`;
      $('#s-count').textContent = `${r.total} ${r.total === 1 ? 'job' : 'jobs'} within ${r.radius} miles of ${r.origin.label}`;
      const more = r.total - r.results.length;
      results.innerHTML = r.results.length
        ? r.results.map(card).join('') + (more > 0 ? html`<div class="empty v-more"><p><b>${more} more ${more === 1 ? 'job' : 'jobs'} near you.</b></p><p>Join free to see them all, search by ZIP code, see job details and apply.</p><p><a class="btn main sm" href="${JOIN}">Join free</a> <a class="btn line sm" href="${LOGIN}">Log in</a></p></div>` : '')
        : html`<div class="empty"><p><b>No jobs found near you yet.</b></p><p>Try a larger distance or another category.</p></div>`;
      const pts = r.points.map(p => ({ ...p, id: p.key }));
      map?.show(r.origin, r.radius, pts, popup, p => { const c = $(`#r-${CSS.escape(p.id)}`); if (c) { $$('.rcard.hl').forEach(x => x.classList.remove('hl')); c.classList.add('hl'); c.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } });
      $$('.show-on-map', results).forEach(b => b.addEventListener('click', () => { map.focus(b.closest('.rcard').dataset.id); $('#map').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }));
    } catch (err) {
      results.innerHTML = ''; $('#s-count').textContent = '';
      msg.hidden = false; msg.textContent = err.message;
    }
  }
  form.addEventListener('submit', e => { e.preventDefault(); run(); });
  sync();
  run();
}
