// Map + list search for caregivers (families) or jobs (caregivers).
// Switching between Special Jobs, Care Jobs and Find caregivers happens in place: the search area is rebuilt from its
// original markup for the new mode, without loading the page again (Back and Forward work too).
const SEARCH_MAIN = document.querySelector('main');
const SEARCH_PRISTINE = SEARCH_MAIN.innerHTML;
let searchGen = 0;
function switchSearch(url, push) {
  if (push) history.pushState(null, '', url);
  SEARCH_MAIN.innerHTML = SEARCH_PRISTINE;
  startSearch();
  scrollTo(0, 0);
}
SEARCH_MAIN.addEventListener('click', e => {
  const a = e.target.closest('.seg a[data-mode]');
  if (!a || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  if (a.getAttribute('aria-current') === 'page') return;
  // Keep the place already chosen.
  const u = new URL(a.href), f = document.querySelector('#search-form');
  for (const k of ['zip', 'radius']) { const v = f?.elements[k]?.value; if (v) u.searchParams.set(k, v); }
  switchSearch(u.href, true);
});
addEventListener('popstate', () => { if (location.pathname.replace(/\.html$/, '') === '/search') switchSearch(location.href, false); });
startSearch();

async function startSearch() {
  const gen = ++searchGen;
  const { $, $$, api, html, raw, esc, pay, rate, miles, CATEGORY, EMPLOYMENT, matchPill, matchWhy, makeMap, deviceLocation, scheduleText, availabilityText, date } = CJB;
  const params = new URLSearchParams(location.search);
  const type = params.get('type') === 'jobs' ? 'jobs' : 'caregivers';
  if (!(await CJB.memberGate(type === 'caregivers' ? 'caregivers' : 'jobs'))) return;   // members only
  const form = $('#search-form'), results = $('#results'), msg = $('#s-msg');
  let device = null; // used for this search only, never saved
  let page = 1;
  let placeSearch = false; // a state or city search: distances from its centre mean little

  // Three searches: Special Jobs (onsite work in 18 categories, posted here or found on job sites
  // unless changed), Care Jobs (caregiving jobs posted here, and from the CareJobs.Now feed) and caregivers (for families).
  const mode = type === 'caregivers' ? 'caregivers' : params.get('care') ? 'care' : 'special';
  $$('.seg a').forEach(a => a.setAttribute('aria-current', a.dataset.mode === mode ? 'page' : 'false'));
  const me0 = await CJB.me();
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
  const TITLES = { special: ['Special Jobs near you', 'Find jobs'], care: ['Care jobs near you', 'Find care jobs'], caregivers: ['Find candidates near you', 'Find candidates'] };
  $('#s-title').textContent = TITLES[mode][0];
  document.title = TITLES[mode][1] + ' | SkiledJob';
  if (type === 'jobs') {
    form.elements.special.value = mode === 'special' ? '1' : '';
    form.elements.care.value = mode === 'care' ? '1' : '';
    form.elements.payMax.innerHTML = (mode === 'special'
      ? [['', 'Any pay'], ['20', 'Up to $20/hr'], ['15', 'Up to $15/hr'], ['unlisted', 'Pay not listed']]
      : [['', 'Any pay'], ['20', 'Up to $20/hr'], ['15', 'Up to $15/hr']]).map(([v, l]) => html`<option value="${v}">${l}</option>`).join('');
    // Special Jobs: the job category takes the place of "Type of care" in the main row.
    if (mode === 'special') {
      const careWrap = form.elements.category?.closest('.fieldwrap'), jobWrap = form.elements.jobCategory?.closest('.fieldwrap');
      if (careWrap && jobWrap) { careWrap.before(jobWrap); careWrap.hidden = true; form.elements.category.disabled = true; jobWrap.classList.remove('only-jobs'); }
    }
    // Care Jobs: caregiving jobs posted here and from the CareJobs.Now feed; no marketplace category or job source filters.
    if (mode === 'care') for (const n of ['jobCategory', 'source']) { const w = form.elements[n]?.closest('.fieldwrap'); if (w) w.hidden = true; if (form.elements[n]) form.elements[n].disabled = true; }
    // Location filter: any US state, then a city in it. A state replaces the distance limit.
    const catWrap = form.elements.category.closest('.fieldwrap');
    catWrap.insertAdjacentHTML('afterend', `<div class="fieldwrap"><label class="lab" for="s-state">State</label><select class="field" id="s-state" name="state"><option value="">Any state</option></select></div>
      <div class="fieldwrap"><label class="lab" for="s-city">City</label><input class="field" id="s-city" name="city" list="s-city-list" maxlength="60" autocomplete="off" disabled placeholder="Pick a state first"><datalist id="s-city-list"></datalist></div>`);
    if (mode === 'care') {
      catWrap.insertAdjacentHTML('beforebegin', '<div class="fieldwrap"><label class="lab" for="s-caretype">Care job</label><select class="field" id="s-caretype" name="careJobType"><option value="">All care jobs</option></select></div>');
      api.get('/api/care-job-types').then(r => {
        form.elements.careJobType.insertAdjacentHTML('beforeend', r.results.map(t => html`<option value="${t.slug}">${t.name}</option>`).join(''));
        if (params.get('careJobType')) form.elements.careJobType.value = params.get('careJobType');
      }).catch(() => {});
    }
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
  for (const [k, v] of params) { const el = form.elements[k]; if (el && el.type !== 'checkbox') el.value = v; else if (el) el.checked = v === 'true'; }
  const stateSel = form.elements.state, cityIn = form.elements.city;
  let statesReady = Promise.resolve();
  if (stateSel) {
    const syncCity = () => { cityIn.disabled = !stateSel.value; cityIn.placeholder = stateSel.value ? 'Any city' : 'Pick a state first'; if (!stateSel.value) cityIn.value = ''; };
    statesReady = api.get('/api/geo/states').then(r => {
      stateSel.insertAdjacentHTML('beforeend', r.results.map(x => html`<option value="${x.code}">${x.name}</option>`).join(''));
      if (params.get('state')) stateSel.value = params.get('state');
      syncCity();
    }).catch(() => {});
    let t;
    const suggest = () => { clearTimeout(t); t = setTimeout(() => {
      if (!stateSel.value) return;
      api.get(`/api/geo/cities?state=${encodeURIComponent(stateSel.value)}&q=${encodeURIComponent(cityIn.value.trim())}`)
        .then(r => { $('#s-city-list').innerHTML = r.results.map(c => html`<option value="${c}">`).join(''); }).catch(() => {});
    }, 200); };
    stateSel.addEventListener('change', () => { cityIn.value = ''; syncCity(); suggest(); });
    cityIn.addEventListener('input', suggest);
    cityIn.addEventListener('focus', suggest);
  }
  // A link that picks a job category or type (e.g. from the home page) shows the filters it set.
  if (type === 'jobs' && (params.get('jobCategory') || params.get('q'))) { const more = $('details.more', form); if (more) more.open = true; }
  if (params.get('radius') && !['5', '10', '25', '50', '100'].includes(params.get('radius'))) { form.elements.radius.value = 'custom'; form.elements.custom.value = params.get('radius'); }
  const customWrap = $('.custom-wrap', form);
  let maxRadius = 3000;
  api.get('/api/meta').then(m => {
    if (m?.map?.maxRadius > 0) {
      maxRadius = m.map.maxRadius;
      form.elements.custom.max = maxRadius;
      const hint = $('#s-custom-hint'); if (hint) hint.textContent = `Up to ${maxRadius.toLocaleString('en-US')} miles`;
    }
  }).catch(() => {});
  const syncCustom = () => { customWrap.hidden = form.elements.radius.value !== 'custom'; };
  form.elements.radius.addEventListener('change', syncCustom); syncCustom();

  const map = makeMap($('#map'));
  $('#map').insertAdjacentHTML('afterend', '<button type="button" class="btn main sm map-here" id="map-here" hidden>Search this area</button>');
  let here = null;
  map.onMove(a => { here = a; $('#map-here').hidden = false; });
  $('#map-here').addEventListener('click', () => {
    if (!here) return;
    device = { lat: here.lat, lng: here.lng };
    form.elements.zip.value = '';
    if (form.elements.state) { form.elements.state.value = ''; form.elements.state.dispatchEvent(new Event('change')); }
    form.elements.radius.value = 'custom'; form.elements.custom.value = Math.min(maxRadius, here.radius); syncCustom();
    $('#map-here').hidden = true; page = 1; run();
  });

  function query() {
    const q = new URLSearchParams();
    const f = new FormData(form);
    for (const [k, v] of f) if (v !== '' && !['custom', 'radius'].includes(k)) q.set(k, v);
    // Custom distance: 1 mile up to the site's maximum (Admin → Platform settings), so the search and the map agree.
    if (form.elements.radius.value === 'custom') {
      const miles = Math.min(maxRadius, Math.max(1, Math.round(Number(form.elements.custom.value) || 15)));
      form.elements.custom.value = miles;
      q.set('radius', String(miles));
    } else q.set('radius', form.elements.radius.value);
    if (device) { q.delete('zip'); q.set('lat', device.lat); q.set('lng', device.lng); }
    return q;
  }

  const jobCardHtml = j => html`<article class="rcard" id="r-${j.id}" data-id="${j.id}">
    <div class="rhead"><h2><a href="/job?id=${j.id}">${j.title}</a></h2>${raw(matchPill(j.match))}</div>
    <p class="meta">${raw(CJB.kindBadge(j))} ${j.employer.name}${j.employer.verified ? raw(' <span class="tick" title="Verified organization">Verified</span>') : ''} · ${CJB.catLabel(j)} · ${CJB.empLabel(j.employmentType)}</p>
    <p class="meta"><b>${j.pay?.text ? j.pay.text : pay(j.pay)}</b> · ${j.location ? `${j.location.city}, ${j.location.state}` : ''}${j.distanceMiles != null && !placeSearch ? ` · ${miles(j.distanceMiles)}` : ''}${raw(CJB.payCredit(j.pay) ? ' · ' + CJB.payCredit(j.pay) : '')}${raw(CJB.extCredit(j.external?.credit) ? ' · ' + CJB.extCredit(j.external?.credit) : '')}</p>
    <p class="meta">${j.sourceType === 'aggregated' && !(j.schedule && Object.keys(j.schedule).length) ? 'Schedule: see the listing' : `Schedule: ${availabilityText(j.schedule)}`}${j.startDate ? ` · Starts ${date(j.startDate)}` : ''}</p>
    ${raw(matchWhy(j.match))}
    <div class="ractions"><a class="btn main sm" href="/job?id=${j.id}">View job</a>${me0?.role === 'caregiver' ? raw(html`<button type="button" class="bookmark" data-save="${j.id}" aria-pressed="false" aria-label="Save ${j.title}" title="Save job"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h12v18l-6-4-6 4z"/></svg></button>`) : ''}<button type="button" class="linkish show-on-map">Show on map</button></div></article>`;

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
    if (!q.get('zip') && !q.get('lat') && !q.get('state')) {
      const u = await CJB.me();
      if (!(type === 'jobs' && u?.role === 'caregiver')) { msg.hidden = false; msg.textContent = 'Enter a ZIP code or use your location to search.'; results.innerHTML = ''; $('#s-count').textContent = ''; return; }
    }
    msg.hidden = true;
    results.innerHTML = '<p class="loading">Searching...</p>';
    if (gen !== searchGen) return; // the visitor switched to another search meanwhile
    if (push) { const shown = new URLSearchParams(q); shown.delete('lat'); shown.delete('lng'); shown.delete('pageSize'); shown.set('type', type); history.replaceState(null, '', '?' + shown); }
    try {
      const base = type === 'jobs' ? '/api/jobs' : '/api/caregivers';
      const [list, pts] = await Promise.all([api.get(`${base}/nearby?${q}`), api.get(`${base}/map?${q}`)]);
      if (gen !== searchGen) return;
      const byPlace = type === 'jobs' && !!q.get('state');
      placeSearch = byPlace;
      const where = byPlace ? (q.get('city') ? `in ${q.get('city')}, ${q.get('state')}` : `in ${stateSel.selectedOptions[0]?.textContent || q.get('state')}`) : `within ${list.radius} miles of ${list.origin.label}`;
      $('#s-count').textContent = `${list.total} ${type === 'jobs' ? (list.total === 1 ? 'job' : 'jobs') : (list.total === 1 ? 'caregiver' : 'caregivers')} ${where}`;
      results.innerHTML = list.results.length ? (type === 'jobs' ? CJB.payGroups(list.results, jobCardHtml, { apart: q.get('special') === '1' && q.get('payMax') !== 'unlisted' }) : list.results.map(cgCardHtml).join(''))
        : html`<div class="empty"><p><b>No ${type === 'jobs' ? 'jobs' : 'caregivers'} found here yet.</b></p><p>${type === 'jobs' && q.get('state') ? 'Try another city, the whole state, or fewer filters.' : 'Try a larger distance or fewer filters.'}</p></div>`;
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
      msg.hidden = false; msg.textContent = err.message;
    }
  }

  form.addEventListener('submit', e => { e.preventDefault(); page = 1; if (form.elements.zip.value) device = null; run(); });
  $('#s-locate').addEventListener('click', async e => {
    const b = e.currentTarget; b.disabled = true; b.textContent = 'Finding you...';
    try { device = await deviceLocation(); form.elements.zip.value = ''; page = 1; await run(); b.textContent = 'Using your location'; }
    catch (err) { msg.hidden = false; msg.textContent = err.message; b.textContent = 'Use my location'; }
    finally { b.disabled = false; }
  });

  // Signed-in caregivers searching jobs start from their profile location.
  syncTools();
  statesReady.finally(() => run({ push: false }));
}
