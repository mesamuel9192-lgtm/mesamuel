// Home page: the live job count, the quick picker ("I want a ... job near ... posted ..."), "Use my location",
// "Jobs near you now" (real jobs posted here by businesses: GET /api/public/home and /api/public/home/near),
// the search bar that stays at the top on phones, and the businesses hiring here.
// Where "near you" is: a ZIP code the visitor typed or chose before (kept in this browser only), their device
// location when they press "Use my location", or the area the host estimates from their IP address. Nothing is stored
// on the server.
(() => {
  const { $, $$, html, raw, api } = CJB;
  const form = $('#qp'); if (!form) return;
  const zipIn = $('#qp-zip'), whatIn = $('#qp-what'), geoBtn = $('#qp-geo'), msg = $('#qp-geo-msg');
  const count = $('#hero-count'), cards = $('#near-jobs'), head = $('#near-h'), sub = $('#near-sub'), all = $('#near-all');
  const ZIP_KEY = 'sj_zip';
  const n = x => Number(x || 0).toLocaleString('en-US');
  const money = v => `$${Number(v).toLocaleString('en-US', { maximumFractionDigits: v % 1 ? 2 : 0 })}`;
  const pay = p => {
    if (!p) return 'Pay not listed';
    const lo = p.min, hi = p.max, unit = p.unit === 'year' ? '/yr' : '/hr';
    if (lo != null && hi != null && hi !== lo) return `${money(lo)}–${money(hi)}${unit}`;
    return `${money(lo ?? hi)}${unit}`;
  };
  const posted = t => {
    if (!t) return '';
    const h = (Date.now() - new Date(t)) / 3600000;
    return h < 1 ? 'Posted just now' : h < 24 ? `Posted ${Math.floor(h)} h ago` : h < 48 ? 'Posted yesterday' : `Posted ${Math.floor(h / 24)} days ago`;
  };
  const place = a => (a?.city ? `${a.city}, ${a.state}` : a?.zip ? `ZIP ${a.zip}` : 'you');
  const store = { get: () => { try { return localStorage.getItem(ZIP_KEY); } catch { return null; } }, set: z => { try { localStorage.setItem(ZIP_KEY, z); } catch { /* private mode */ } } };

  let home = null;          // GET /api/public/home
  let point = null;         // { lat, lng } from "Use my location", sent with the search
  let seq = 0;              // the latest "near" request wins

  const card = j => html`<article class="jcard">
    <div class="jcard-tags">${j.checked ? raw('<span class="tag-ok" title="An admin approved this job before it went live."><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg>Checked listing</span>') : ''}<span class="jcard-when">${posted(j.postedAt)}</span></div>
    <h3><a href="/job?id=${j.id}">${j.title}</a></h3>
    <p class="jcard-emp">${j.employer}${j.verified ? raw(' <span class="tick" title="Verified business">Verified</span>') : ''}</p>
    <ul class="jcard-facts">
      <li class="jf-pay">${pay(j.pay)}</li>
      <li>${j.miles != null ? `${CJB.miles(j.miles)} · ` : ''}${j.city}, ${j.state}</li>
      <li>${CJB.empLabel(j.employmentType)}${j.shift ? ` · ${j.shift}` : ''}</li>
    </ul>
    <div class="jcard-foot"><span class="jcard-src">Posted on SkiledJob</span><a class="btn main sm" href="/job?id=${j.id}" aria-label="${`Apply: ${j.title}`}">Apply</a></div>
  </article>`;

  function showCards(list, { title, note }) {
    head.textContent = title; sub.textContent = note;
    cards.removeAttribute('aria-busy');
    cards.innerHTML = list.length ? list.map(card).join('')
      : html`<div class="jcards-empty"><p>No businesses have posted jobs on SkiledJob near here yet.</p><a class="btn line" href="${all.href}">Search all jobs near you</a><p class="muted">The search also shows jobs we found on other job sites.</p></div>`;
  }

  /** Point every "near you" link at the chosen area. */
  function nearLinks(area) {
    const q = point ? `&lat=${point.lat}&lng=${point.lng}${area?.zip ? `&zip=${area.zip}` : ''}` : area?.zip ? `&zip=${area.zip}` : '';
    $$('[data-near]').forEach(a => { a.href = a.href.replace(/&(lat|lng|zip)=[^&]*/g, '') + q; });
    all.href = '/search?type=jobs&special=1' + q;
  }

  function showNational() {
    if (!home) return;
    count.textContent = 'Add your ZIP code, or use your location, to see open jobs near you.';
    showCards(home.latest, { title: 'Newest jobs on SkiledJob', note: 'The latest jobs posted here by local businesses.' });
  }

  async function loadNear(q) {
    const my = ++seq;
    let d;
    try { d = await api.get('/api/public/home/near?' + new URLSearchParams(q)); } catch { d = null; }
    if (my !== seq) return null;
    if (!d?.found) { showNational(); return null; }
    const where = place(d.area);
    count.innerHTML = d.openJobs
      ? html`<b>${n(d.openJobs)}</b> open ${d.openJobs === 1 ? 'job' : 'jobs'} within ${d.radiusMiles} miles of ${where}`
      : html`No open jobs within ${d.radiusMiles} miles of ${where} yet. Try a nearby ZIP code.`;
    if (d.jobs.length) showCards(d.jobs, { title: 'Jobs near you now', note: `Posted on SkiledJob by businesses near ${where}, nearest first.` });
    else if (home?.latest.length) showCards(home.latest, { title: 'Newest jobs on SkiledJob', note: `No business has posted a job here within 50 miles of ${where} yet. These are the newest anywhere.` });
    else showCards([], { title: 'Jobs near you now', note: '' });
    nearLinks(d.area);
    return d;
  }

  // ZIP code typed by the visitor: remembered in this browser, and the count and jobs follow it.
  let typing;
  zipIn.addEventListener('input', () => {
    clearTimeout(typing);
    point = null; setPoint();
    const z = zipIn.value.trim();
    if (!/^\d{5}$/.test(z)) return;
    typing = setTimeout(() => { store.set(z); msg.textContent = ''; loadNear({ zip: z }); }, 350);
  });

  // "Use my location": the device's position, only when asked; it is rounded and not stored.
  const setPoint = () => {
    form.elements.lat.disabled = form.elements.lng.disabled = !point;
    if (point) { form.elements.lat.value = point.lat; form.elements.lng.value = point.lng; }
  };
  geoBtn.addEventListener('click', () => {
    if (!navigator.geolocation) { msg.textContent = 'This browser cannot share your location. Type your ZIP code instead.'; return; }
    geoBtn.disabled = true; msg.textContent = 'Finding your location...';
    navigator.geolocation.getCurrentPosition(async pos => {
      point = { lat: Math.round(pos.coords.latitude * 1000) / 1000, lng: Math.round(pos.coords.longitude * 1000) / 1000 };
      setPoint();
      const d = await loadNear(point);
      geoBtn.disabled = false;
      if (!d) { point = null; setPoint(); msg.textContent = 'Your location looks to be outside the United States. Type a US ZIP code instead.'; return; }
      if (d.area.zip) { zipIn.value = d.area.zip; store.set(d.area.zip); }
      msg.textContent = `Showing jobs near ${place(d.area)}.`;
    }, err => {
      geoBtn.disabled = false;
      msg.textContent = err.code === 1 ? 'Location is turned off for this site. Type your ZIP code instead.' : 'Could not find your location. Type your ZIP code instead.';
    }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 });
  });

  // Quick picker: a category name (or its first word: "warehouse") searches that category; anything else is a keyword.
  let cats = [];
  api.shared('/api/job-categories').then(({ results }) => { cats = results; if (document.activeElement === whatIn) suggest(); }).catch(() => {});

  // Suggestions under "I want a": the categories when the box is empty; matching categories and job titles while typing.
  const list = $('#qp-list');
  let opts = [], active = -1;
  const words = s => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const hits = (text, v) => words(text).some(w => w.startsWith(v)) || text.toLowerCase().includes(v);
  function suggest() {
    const v = whatIn.value.trim().toLowerCase();
    if (!cats.length) return close();
    let groups;
    if (!v) groups = [{ h: 'Job categories', items: cats.map(c => ({ value: c.name, label: c.name })) }];
    else {
      const cs = cats.filter(c => hits(c.name, v)).slice(0, 4).map(c => ({ value: c.name, label: c.name, note: 'Category' }));
      const seen = new Set();
      const ts = cats.flatMap(c => (c.jobTypes || []).map(t => ({ t, c })))
        .filter(({ t }) => hits(t.title, v) && !seen.has(t.title.toLowerCase()) && seen.add(t.title.toLowerCase()))
        .sort((a, b) => (b.t.title.toLowerCase().startsWith(v) - a.t.title.toLowerCase().startsWith(v)) || a.t.title.length - b.t.title.length)
        .slice(0, 6).map(({ t, c }) => ({ value: t.search || t.title, label: t.title, note: c.name }));
      groups = [{ h: 'Categories', items: cs }, { h: 'Job titles', items: ts }].filter(g => g.items.length);
    }
    opts = groups.flatMap(g => g.items);
    if (!opts.length) return close();
    let i = 0;
    list.innerHTML = groups.map(g => html`<div class="qp-grp" role="group" aria-label="${g.h}"><p class="qp-grp-h" aria-hidden="true">${g.h}</p>${g.items.map(o => raw(html`<div class="qp-opt" role="option" id="qp-o${i++}" aria-selected="false"><span>${o.label}</span>${o.note ? raw(html`<small>${o.note}</small>`) : ''}</div>`))}</div>`).join('');
    active = -1;
    list.hidden = false; whatIn.setAttribute('aria-expanded', 'true');
  }
  function close() { list.hidden = true; whatIn.setAttribute('aria-expanded', 'false'); whatIn.removeAttribute('aria-activedescendant'); active = -1; }
  function move(to) {
    const els = $$('.qp-opt', list); if (!els.length) return;
    active = (to + els.length) % els.length;
    els.forEach((el, k) => el.setAttribute('aria-selected', String(k === active)));
    whatIn.setAttribute('aria-activedescendant', els[active].id);
    els[active].scrollIntoView({ block: 'nearest' });
  }
  function pick(k) { whatIn.value = opts[k].value; close(); zipIn.focus(); }
  whatIn.addEventListener('focus', suggest);
  whatIn.addEventListener('input', suggest);
  whatIn.addEventListener('blur', () => setTimeout(close, 120));
  whatIn.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (list.hidden) suggest();
      move(e.key === 'ArrowDown' ? active + 1 : (active < 0 ? -1 : active - 1));
    } else if (e.key === 'Enter' && !list.hidden && active >= 0) { e.preventDefault(); pick(active); }
    else if (e.key === 'Escape' && !list.hidden) { e.preventDefault(); close(); }
  });
  list.addEventListener('mousedown', e => e.preventDefault());   // keep the focus in the box
  list.addEventListener('click', e => { const o = e.target.closest('.qp-opt'); if (o) pick(Number(o.id.slice(4))); });
  /** Leave empty or replaced fields out of the search address for this submit only. */
  const skip = (...els) => { els.forEach(el => { el.disabled = true; }); setTimeout(() => els.forEach(el => { el.disabled = false; }), 0); };
  form.addEventListener('submit', () => {
    const v = whatIn.value.trim().toLowerCase();
    const c = v && cats.find(x => x.name.toLowerCase() === v || x.name.toLowerCase().split(/[\s&,]+/)[0] === v);
    form.elements.jobCategory.disabled = !c;
    if (c) form.elements.jobCategory.value = c.slug;
    const off = [];
    if (c || !v) off.push(whatIn);
    if (!zipIn.value.trim()) off.push(zipIn);
    if (!form.elements.postedWithin.value) off.push(form.elements.postedWithin);
    skip(...off);
  });

  // Phones: once the big search box scrolls away, a small one stays at the top of the screen.
  const bar = $('#qbar');
  if (bar && 'IntersectionObserver' in window) {
    const small = matchMedia('(max-width: 760px)');
    let gone = false;
    const sync = () => { bar.hidden = !(gone && small.matches); if (!bar.hidden) bar.elements.zip.value = /^\d{5}$/.test(zipIn.value) ? zipIn.value : ''; };
    new IntersectionObserver(([e]) => { gone = !e.isIntersecting && e.boundingClientRect.top < 0; sync(); }).observe(form);
    small.addEventListener('change', sync);
    bar.addEventListener('submit', () => { if (!bar.elements.zip.value) skip(bar.elements.zip); });
  }

  // Businesses hiring on SkiledJob (shown once there are 3 or more).
  function hiring() {
    const box = $('#biz-hiring'); if (!box || !home || home.employers.length < 3) return;
    box.innerHTML = html`<p class="biz-hiring-h">Hiring on SkiledJob now</p><ul>${home.employers.slice(0, 6).map(e => raw(html`<li><b>${e.name}</b>${e.verified ? raw(' <span class="tick" title="Verified business">Verified</span>') : ''}<span>${e.openJobs} open ${e.openJobs === 1 ? 'job' : 'jobs'}${e.city ? ` · ${e.city}, ${e.state}` : ''}</span></li>`))}</ul>`;
    box.hidden = false;
  }

  (async () => {
    const kept = store.get(), saved = /^\d{5}$/.test(kept || '') ? kept : null;
    if (saved) zipIn.value = saved;
    // The page data and the area estimated from the IP address (live site only) are asked for at the same time.
    const homeP = api.shared('/api/public/home').catch(() => null);
    const ipArea = () => api.get('/api/geo/ip').catch(() => null);
    const geoP = saved ? null : ipArea();
    home = await homeP;
    hiring();
    if (saved && await loadNear({ zip: saved })) return;
    const g = await (geoP || ipArea());
    if (g?.found) {
      if (!zipIn.value) zipIn.value = g.zip;
      if (await loadNear({ zip: g.zip })) return;
    }
    if (home) showNational();
    else { cards.removeAttribute('aria-busy'); cards.closest('section').hidden = true; }
  })();
})();
