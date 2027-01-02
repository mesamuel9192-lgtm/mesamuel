// Home page: the job search (keyword with suggestions, ZIP code, "Use my location"), the live count of open jobs near
// the visitor (GET /api/public/home/near), "Jobs near you", "Browse by job type" with live counts (GET /api/public/home),
// real reviews (GET /api/feedback/showcase) and the phone "Search jobs" bar.
// Where "near you" is: a ZIP code the visitor typed or chose before (kept in this browser only), their device location
// when they press "Use my location", or the area the host estimates from their IP address. Nothing is stored on the server.
// Nothing here is made up: a section with no real data says so or stays hidden.
/** The logo loader on white, in the page from its first moment: it goes once the first screen is complete (the category
 *  cards, the background picture and the fonts), at most 4 s after the loader showed, so a slow answer never holds it. */
(() => {
  const boot = document.querySelector('.sj-boot');
  if (!boot) return;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const picture = new Image();
  picture.src = matchMedia('(max-width:760px)').matches ? '/images/hero-green-bg-m.webp' : '/images/hero-green-bg.webp';
  const ready = Promise.allSettled([CJB.api.shared('/api/job-categories'), CJB.api.shared('/api/care-job-types'), picture.decode(), document.fonts?.ready]);
  // At least half a second on screen, so it never just flashes.
  const shown = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? performance.now();
  Promise.race([ready, wait(Math.max(0, shown + 4000 - performance.now()))])
    .then(() => wait(Math.max(0, shown + 500 - performance.now())))
    .then(() => { boot.classList.add('done'); setTimeout(() => boot.remove(), 400); });
})();

(() => {
  const { $, $$, html, raw, api } = CJB;
  const form = $('#qp'); if (!form) return;
  const zipIn = $('#qp-zip'), whatIn = $('#qp-what'), geoBtn = $('#qp-geo'), msg = $('#qp-geo-msg');
  const count = $('#hero-count');
  const ZIP_KEY = 'sj_zip';
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const n = x => Number(x || 0).toLocaleString('en-US');
  const place = a => (a?.city ? `${a.city}, ${a.state}` : a?.zip ? `ZIP ${a.zip}` : 'you');
  const store = { get: () => { try { return localStorage.getItem(ZIP_KEY); } catch { return null; } }, set: z => { try { localStorage.setItem(ZIP_KEY, z); } catch { /* private mode */ } } };

  let home = null;          // GET /api/public/home
  let point = null;         // { lat, lng } from "Use my location", sent with the search
  let seq = 0;              // the latest "near" request wins
  let counted = false;      // the job count counts up once

  /** Point every "near you" link at the chosen area. */
  function nearLinks(area) {
    const q = point ? `&lat=${point.lat}&lng=${point.lng}${area?.zip ? `&zip=${area.zip}` : ''}` : area?.zip ? `&zip=${area.zip}` : '';
    $$('[data-near]').forEach(a => { a.href = a.href.replace(/&(lat|lng|zip)=[^&]*/g, '') + q; });
  }

  /** The number counts up once (0.9 s); straight to the number for people who ask for less motion. */
  function countUp(el, to) {
    if (still || counted || to < 20) { el.textContent = n(to); counted = true; return; }
    counted = true;
    const t0 = performance.now();
    const step = t => { const k = Math.min(1, (t - t0) / 900); el.textContent = n(Math.round(to * (1 - Math.pow(1 - k, 3)))); if (k < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }

  function showNational() {
    count.textContent = 'Add your ZIP code, or use your location, to see open jobs near you.';
    renderJobs(null);
  }

  async function loadNear(q) {
    const my = ++seq;
    let d;
    try { d = await api.get('/api/public/home/near?' + new URLSearchParams(q)); } catch { d = null; }
    if (my !== seq) return null;
    if (!d?.found) { showNational(); return null; }
    const where = place(d.area);
    if (d.openJobs) {
      count.innerHTML = html`<b class="hp-num">0</b> open ${d.openJobs === 1 ? 'job' : 'jobs'} within ${d.radiusMiles} miles of ${where}`;
      countUp($('.hp-num', count), d.openJobs);
    } else count.textContent = `No open jobs within ${d.radiusMiles} miles of ${where} yet. Try a nearby ZIP code.`;
    nearLinks(d.area);
    renderJobs(d);
    return d;
  }

  // ---------- Jobs near you ----------
  const jobsBox = $('#hp-jobs'), nearSub = $('#near-sub');
  const PIN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 10c0 5-5.5 10.2-7.4 11.8a1 1 0 0 1-1.2 0C9.5 20.2 4 15 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/></svg>';
  const money = v => `$${Number(v) % 1 ? Number(v).toFixed(2) : Number(v)}`;
  function payText(p) {
    if (p?.text) return p.text;
    if (!p || (p.min == null && p.max == null)) return null;
    const unit = p.unit === 'year' ? '/yr' : '/hr';
    const big = v => (p.unit === 'year' && v >= 1000 ? `$${Math.round(v / 1000)}k` : money(v));
    return p.min != null && p.max != null && p.min !== p.max ? `${big(p.min)}–${big(p.max).replace('$', '')}${unit}` : `${big(p.max ?? p.min)}${unit}`;
  }
  function posted(d) {
    if (!d) return '';
    const days = Math.floor((Date.now() - new Date(d)) / 864e5);
    return days <= 0 ? 'Posted today' : days === 1 ? 'Posted yesterday' : days < 30 ? `Posted ${days} days ago` : `Posted ${new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
  }
  const away = m => (m == null ? '' : m < 1 ? 'Under 1 mi away' : `${Math.round(m)} mi away`);
  /** One job card. j: a job from the member search (/api/jobs/nearby) or the public "near" list. */
  function card(j) {
    const co = j.employer?.name || j.employer || '';
    const city = j.location ? `${j.location.city}, ${j.location.state}` : j.city ? `${j.city}, ${j.state}` : '';
    const miles = j.distanceMiles ?? j.miles;
    const type = j.employmentType ? CJB.empLabel(j.employmentType) : (j.category?.name || j.category || '');
    const p = payText(j.pay);
    const credit = j.external?.credit?.text || (j.sourceType === 'aggregated' && j.external?.source ? `Listed on ${j.external.source}` : '');
    return html`<a class="hp-job" href="/job?id=${j.id}">
      <span class="hp-job-t">${j.title}</span>
      ${co ? raw(html`<span class="hp-job-co">${co}</span>`) : ''}
      ${p ? raw(html`<span class="hp-job-pay">${p}</span>`) : raw('<span class="hp-job-pay hp-dim">Pay not listed</span>')}
      <span class="hp-job-meta">${raw(PIN)}${[away(miles), city].filter(Boolean).join(' · ')}</span>
      <span class="hp-job-foot">${type ? raw(html`<span class="hp-tag">${type}</span>`) : ''}<span class="hp-job-when">${posted(j.postedAt)}</span></span>
      ${credit ? raw(html`<span class="hp-job-src">${credit}</span>`) : ''}</a>`;
  }
  let member;   // the signed-in member, or null
  async function renderJobs(near) {
    if (!jobsBox) return;
    const area = near?.area;
    // Members: the same search as Find Jobs, near the place in their profile.
    if (member) {
      try {
        const list = await api.get('/api/jobs/nearby?special=1&radius=25&page=1&pageSize=6');
        if (list.results?.length) {
          nearSub.textContent = `Closest to ${list.origin.label}.`;
          jobsBox.innerHTML = list.results.map(card).join('');
          return;
        }
      } catch { /* no place in the profile yet: the public list below */ }
    }
    // Visitors: jobs businesses posted on SkiledJob near them (searching every job is for members).
    if (near?.jobs?.length) {
      nearSub.textContent = `Posted on SkiledJob near ${place(area)}.`;
      jobsBox.innerHTML = near.jobs.slice(0, 6).map(card).join('');
      return;
    }
    nearSub.textContent = area ? `Near ${place(area)}.` : 'Real open jobs, closest first.';
    const total = near?.openJobs || 0;
    jobsBox.innerHTML = member
      ? html`<div class="hp-empty"><p><b>Add your ZIP code to your profile</b> to see the jobs closest to you here.</p><a class="hp-btn" href="/dashboard#profile">Add my ZIP code</a></div>`
      : total
        ? html`<div class="hp-empty"><p><b>${n(total)} open ${total === 1 ? 'job' : 'jobs'} near ${place(area)}.</b> Join free to see every job and apply in a few taps.</p><div class="hp-empty-go"><a class="hp-btn" href="/register">Join free</a><a class="hp-link" href="/login">Sign in</a></div></div>`
        : area
          ? html`<div class="hp-empty"><p><b>No open jobs near ${place(area)} yet.</b> Try a nearby ZIP code, or a larger distance.</p></div>`
          : html`<div class="hp-empty"><p><b>Type your ZIP code above</b> to see open jobs near you.</p></div>`;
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

  // Keyword box: a category name (or its first word: "warehouse") searches that category; anything else is a keyword.
  let cats = [];
  api.shared('/api/job-categories').then(({ results }) => { cats = results; if (document.activeElement === whatIn) suggest(); }).catch(() => {});

  // Suggestions: the categories when the box is empty; matching categories and job titles while typing.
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
    if (form.elements.radius.value === '25') off.push(form.elements.radius);
    skip(...off);
  });

  // ---------- Browse by job type: live counts ----------
  const ICONS = {
    'healthcare-support': '<path d="M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7Z"/><path d="M3.2 12h6.3l.5-1 2 4.5 2-7 1.5 3.5h5.3"/>',
    'retail-grocery': '<circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2 2h2l2.7 12.4a2 2 0 0 0 2 1.6h9.7a2 2 0 0 0 2-1.6L22 7H5.1"/>',
    'professional-business-services': '<rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>',
    'restaurant-food-service': '<path d="M3 2v7a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2V2M7 2v20"/><path d="M21 15V2a5 5 0 0 0-5 5v6a2 2 0 0 0 2 2h3Zm0 0v7"/>',
    'manufacturing-production': '<path d="M2 20a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8l-7 5V8l-7 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/><path d="M7 18h1M12 18h1M17 18h1"/>',
    'transportation-delivery': '<path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2M15 18H9"/><path d="M19 18h2a1 1 0 0 0 1-1v-3.6a1 1 0 0 0-.2-.6l-3.5-4.4a1 1 0 0 0-.8-.4H14"/><circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/>',
    'warehouse-distribution': '<path d="M11 21.7a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.7l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.7z"/><path d="M12 22V12M3.3 7l8.7 5 8.7-5M7.5 4.3l9 5.1"/>',
    'office-administrative': '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4M10 9H8M16 13H8M16 17H8"/>',
    'cleaning-janitorial': '<path d="M9.9 15.5a2 2 0 0 0-1.4-1.4l-6.1-1.6a.5.5 0 0 1 0-1l6.1-1.6a2 2 0 0 0 1.4-1.4l1.6-6.1a.5.5 0 0 1 1 0l1.6 6.1a2 2 0 0 0 1.4 1.4l6.1 1.6a.5.5 0 0 1 0 1l-6.1 1.6a2 2 0 0 0-1.4 1.4l-1.6 6.1a.5.5 0 0 1-1 0z"/>',
    'personal-community-services': '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>',
    'general-labor-construction': '<path d="M2 18a1 1 0 0 0 1 1h18a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1H3a1 1 0 0 0-1 1z"/><path d="M10 10V5a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v5M4 15v-3a6 6 0 0 1 6-6M14 6a6 6 0 0 1 6 6v3"/>',
    'security-building-services': '<path d="M20 13c0 5-3.5 7.5-7.7 9a1 1 0 0 1-.6 0C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.2-2.7a1.2 1.2 0 0 1 1.6 0C14.5 3.8 17 5 19 5a1 1 0 0 1 1 1z"/>',
    'automotive-car-services': '<path d="M19 17h2a1 1 0 0 0 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10l-2.2-2.3A2.5 2.5 0 0 0 12 7H5a1.6 1.6 0 0 0-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4a1 1 0 0 0 1 1h2"/><circle cx="7" cy="17" r="2"/><path d="M9 17h6"/><circle cx="17" cy="17" r="2"/>',
    'childcare-education': '<path d="M21.4 10.9a1 1 0 0 0 0-1.8l-8.6-3.9a2 2 0 0 0-1.7 0L2.6 9.1a1 1 0 0 0 0 1.8l8.6 3.9a2 2 0 0 0 1.7 0z"/><path d="M22 10v6M6 12.5V16a6 3 0 0 0 12 0v-3.5"/>',
    'recruitment-talent-acquisition': '<circle cx="10" cy="7" r="4"/><path d="M10.3 15H7a4 4 0 0 0-4 4v2"/><circle cx="17" cy="17" r="3"/><path d="m21 21-1.9-1.9"/>',
    'hotel-hospitality': '<path d="M2 4v16M2 8h18a2 2 0 0 1 2 2v10M2 17h20M6 8v9"/>',
    'agriculture-outdoor': '<path d="M7 20h10M10 20c5.5-2.5.8-6.4 3-10"/><path d="M9.5 9.4c1.1.8 1.8 2.2 2.3 3.7-2 .4-3.5.4-4.8-.3-1.2-.6-2.3-1.9-3-4.2 2.8-.5 4.4 0 5.5.8zM14.1 6a7 7 0 0 0-1.1 4c1.9-.1 3.3-.6 4.3-1.4 1-1 1.6-2.3 1.7-4.6-2.7.1-4 1-4.9 2z"/>',
    'waste-recycling': '<path d="M7 19H4.8a1.8 1.8 0 0 1-1.6-2.7L7.2 9.5M11 19h8.2a1.8 1.8 0 0 0 1.6-2.7l-1.3-2.1M14 16l-3 3 3 3M8.3 13.6 7.2 9.5l-4.1 1.1M9.3 5.8l1.1-1.9a1.8 1.8 0 0 1 3.1 0l3.9 6.8M13.4 9.6l4.1 1.1 1.1-4.1"/>',
  };
  const SHORT = {
    'healthcare-support': 'Healthcare', 'retail-grocery': 'Retail', 'professional-business-services': 'Business', 'restaurant-food-service': 'Restaurants',
    'manufacturing-production': 'Manufacturing', 'transportation-delivery': 'Driving', 'warehouse-distribution': 'Warehouse', 'office-administrative': 'Office',
    'cleaning-janitorial': 'Cleaning', 'personal-community-services': 'Community', 'general-labor-construction': 'Construction', 'security-building-services': 'Security',
    'automotive-car-services': 'Automotive', 'childcare-education': 'Childcare', 'recruitment-talent-acquisition': 'Recruiting', 'hotel-hospitality': 'Hotels',
    'agriculture-outdoor': 'Outdoor', 'waste-recycling': 'Recycling',
  };
  const icon = slug => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[slug] || ICONS['professional-business-services']}</svg>`;
  $$('#hp-types .hp-ti').forEach(s => { s.innerHTML = icon(s.dataset.slug); });
  function types() {
    const box = $('#hp-types'); if (!box) return; const cs = (home?.categories || []).filter(c => c.openJobs > 0).slice(0, 12);
    if (!cs.length) { $$('.hp-tn', box).forEach(s => { s.textContent = ''; }); return; }
    box.innerHTML = cs.map(c => html`<li><a href="/search?type=jobs&amp;special=1&amp;jobCategory=${c.slug}" data-near aria-label="${c.name}: ${n(c.openJobs)} open jobs"><span class="hp-ti">${raw(icon(c.slug))}</span><b>${SHORT[c.slug] || c.name}</b><span class="hp-tn">${n(c.openJobs)} jobs</span></a></li>`).join('');
  }

  // Businesses hiring on SkiledJob (shown once there are 3 or more).
  function hiring() {
    const box = $('#biz-hiring'); if (!box || !home || home.employers.length < 3) return;
    box.innerHTML = html`<p class="hp-hiring-h">Hiring on SkiledJob now</p><ul>${home.employers.slice(0, 6).map(e => raw(html`<li><b>${e.name}</b><span>${e.openJobs} open ${e.openJobs === 1 ? 'job' : 'jobs'}${e.city ? ` · ${e.city}, ${e.state}` : ''}</span></li>`))}</ul>`;
    box.hidden = false;
  }

  // ---------- Phones: a "Search jobs" bar once the search has scrolled away; it goes back to the search ----------
  const dock = $('#hp-dock'), hero = $('.hp-hero');
  if (dock && hero && 'IntersectionObserver' in window) {
    const small = matchMedia('(max-width: 760px)');
    let gone = false;
    const sync = () => { dock.hidden = !(gone && small.matches); document.body.classList.toggle('hp-dock-on', !dock.hidden); };
    new IntersectionObserver(([e]) => { gone = !e.isIntersecting && e.boundingClientRect.top < 0; sync(); }, { rootMargin: '-120px 0px 0px 0px' }).observe(form);
    small.addEventListener('change', sync);
  }
  // The phone menu closes when one of its links is used ("Job types" stays on this page).
  $$('.hp-top .nav a').forEach(l => l.addEventListener('click', () => { const t = $('.hp-top'); if (t.classList.contains('menu')) { t.classList.remove('menu'); $('.hp-burger').setAttribute('aria-expanded', 'false'); } }));
  document.addEventListener('click', e => {
    const a = e.target.closest('[data-to-search]'); if (!a) return;
    e.preventDefault();
    window.scrollTo({ top: 0, behavior: still ? 'auto' : 'smooth' });
    setTimeout(() => whatIn.focus({ preventScroll: true }), still ? 0 : 350);
  });

  (async () => {
    const kept = store.get(), saved = /^\d{5}$/.test(kept || '') ? kept : null;
    if (saved) zipIn.value = saved;
    // The page data, the member, and the area estimated from the IP address (live site only) are asked for together.
    const homeP = api.shared('/api/public/home').catch(() => null);
    const meP = CJB.me().catch(() => null);
    const ipArea = () => api.get('/api/geo/ip').catch(() => null);
    const geoP = saved ? null : ipArea();
    // "Jobs near you" does not wait for the counts: each part shows as soon as its own answer is here.
    homeP.then(h => { home = h; types(); hiring(); });
    member = await meP;
    if (saved && await loadNear({ zip: saved })) return;
    const g = await (geoP || ipArea());
    if (g?.found) {
      if (!zipIn.value) zipIn.value = g.zip;
      if (await loadNear({ zip: g.zip })) return;
    }
    showNational();
  })();
})();

// "What people say": feedback an admin chose from people who agreed to it being shown (GET /api/feedback/showcase).
// Nothing is made up: with none chosen, the section stays hidden.
(() => {
  const sec = document.getElementById('reviews'), box = document.getElementById('hp-revs'); if (!sec || !box) return;
  const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  fetch('/api/feedback/showcase', { headers: { Accept: 'application/json' } }).then(r => (r.ok ? r.json() : { results: [] })).then(({ results = [] }) => {
    if (!results.length) return;
    box.innerHTML = results.slice(0, 3).map(f => `<figure class="hp-rev">
      ${f.rating ? `<p class="hp-stars" aria-label="${f.rating} out of 5 stars">${'★'.repeat(f.rating)}<span aria-hidden="true">${'★'.repeat(5 - f.rating)}</span></p>` : ''}
      <blockquote>${esc(f.message)}</blockquote>
      <figcaption><b>${esc((f.name || f.who || '').split(' ')[0])}</b>${f.name && f.who ? ` · ${esc(f.who)}` : ''}</figcaption></figure>`).join('');
    sec.hidden = false;
  }).catch(() => {});
})();

// The top bar is see-through over the photo at the top; after 40px of scrolling it gets a solid green background
// (header.scrolled) so its white text stays readable over photos and white sections.
(() => {
  const bar = document.querySelector('.hp-top');
  if (!bar) return;
  const solid = () => bar.classList.toggle('scrolled', window.scrollY > 40);
  solid(); window.addEventListener('scroll', solid, { passive: true });
})();

// Header dropdowns (Help, and the members' initials menu that api.js adds): a button with aria-haspopup opens its
// menu on click, Enter or Space; Escape or a click elsewhere closes it, and only one is open at a time.
(() => {
  const top = document.querySelector('.hp-top');
  if (!top) return;
  const parts = dd => [dd.querySelector('.hp-dd-btn'), dd.querySelector('.hp-dd-menu')];
  const set = (dd, on) => { const [b, m] = parts(dd); if (!b || !m) return; b.setAttribute('aria-expanded', on); m.hidden = !on; dd.classList.toggle('open', on); };
  const closeAll = except => top.querySelectorAll('.hp-dd.open').forEach(d => d !== except && set(d, false));
  document.addEventListener('click', e => {
    const btn = e.target.closest('.hp-top .hp-dd-btn');
    if (btn) { const dd = btn.closest('.hp-dd'); closeAll(dd); set(dd, !dd.classList.contains('open')); return; }
    if (e.target.closest('.hp-top .hp-dd-menu a, .hp-top .hp-dd-menu button')) { closeAll(); return; }
    if (!e.target.closest('.hp-top .hp-dd-menu')) closeAll();
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    const open = top.querySelector('.hp-dd.open');
    if (open) { e.stopImmediatePropagation(); set(open, false); parts(open)[0].focus(); }
  }, true);
})();

// The first screen and Job types behave like two pages: scrolling down anywhere in the first screen glides to Job types
// (its heading under the top bar), and scrolling up from the top of Job types glides back to the top, so the space between
// them is never stopped on. Computer-size screens only; everywhere else the page scrolls normally.
(() => {
  const target = document.getElementById('drive-types');
  if (!target || !document.getElementById('categories') || !window.matchMedia('(min-width: 761px)').matches) return;   // home page only
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let busyUntil = 0;
  const stop = () => { const head = target.querySelector('.eyebrow, h2'); return Math.max(0, Math.round(target.getBoundingClientRect().top + window.scrollY + (head ? head.offsetTop - 100 : 0))); };
  const glide = (e, top) => { e.preventDefault(); busyUntil = Date.now() + (calm ? 100 : 900); window.scrollTo({ top, behavior: calm ? 'auto' : 'smooth' }); };
  const go = (e, down) => {
    if (Date.now() < busyUntil) { e.preventDefault(); return; }   // swallow the rest of a trackpad flick while gliding
    const y = window.scrollY, s = stop();
    if (down && y < s - 4) glide(e, s);
    else if (!down && y > 0 && y <= s + 4) glide(e, 0);
  };
  window.addEventListener('wheel', e => { if (e.deltaY && !e.ctrlKey) go(e, e.deltaY > 0); }, { passive: false });
  window.addEventListener('keydown', e => {
    const k = e.key, down = ['PageDown', 'ArrowDown'].includes(k) || (k === ' ' && !e.shiftKey), up = ['PageUp', 'ArrowUp'].includes(k) || (k === ' ' && e.shiftKey);
    if ((!down && !up) || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.target.closest && e.target.closest('input, textarea, select, button, [contenteditable], [role="listbox"], .jc-grid')) return;
    go(e, down);
  });
})();

// Job types on phones: "Show more" opens the full description, the skills and the list of jobs (styles.css hides the button on computers).
(() => {
  const btn = document.getElementById('jt-more'), main = btn && btn.closest('.jt-main');
  if (!main) return;
  btn.addEventListener('click', () => {
    const open = main.classList.toggle('open');
    btn.setAttribute('aria-expanded', String(open));
    btn.textContent = open ? 'Show less' : 'Show more';
  });
})();

// SkiledJob ads slideshow: one card at a time; arrows, dots and a pause button. It moves by itself every 7 s, but waits
// while the pointer or keyboard focus is on it, while it is off screen or the tab is hidden, and never moves by itself
// for visitors who ask for less motion (they still have the arrows and dots).
(() => {
  const stage = document.getElementById('promo-stage'); if (!stage) return;
  // Phones see a short card; "Show more" opens the description, list and small print of that card (styles.css hides the button on computers).
  stage.querySelectorAll('.promo-body').forEach((body, n) => {
    const h = body.querySelector('.promo-h'); if (!h) return;
    const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'promo-more', textContent: 'Show more' });
    btn.setAttribute('aria-expanded', 'false');
    btn.addEventListener('click', () => {
      const open = body.classList.toggle('open');
      btn.setAttribute('aria-expanded', String(open));
      btn.textContent = open ? 'Show less' : 'Show more';
    });
    h.after(btn);
  });
  const slides = [...stage.querySelectorAll('.promo-slide')], dots = [...document.querySelectorAll('.promo-dot')];
  // No pause button: the ads stop moving while the pointer or keyboard focus is on them, and never move for people
  // whose device asks for less motion.
  const box = stage.closest('.promo-main') || stage.closest('.promo');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  let at = 0, stopped = reduce.matches, over = false, seen = false, last = Date.now();
  // A picture that fails (a dropped connection, or during a site update) is tried once more after 3 s; if it fails
  // again its box is left as a plain colour instead of a broken-picture icon.
  const retry = img => {
    if (img.dataset.retried) { img.closest('.promo-art')?.classList.add('noimg'); return; }
    img.dataset.retried = '1';
    setTimeout(() => { const u = new URL(img.getAttribute('src'), location.href); u.searchParams.set('r', Date.now()); img.src = u.pathname + u.search; }, 3000);
  };
  slides.forEach(s => s.querySelectorAll('.promo-art img').forEach(img => {
    img.addEventListener('error', () => retry(img));
    img.addEventListener('load', () => img.closest('.promo-art')?.classList.remove('noimg'));
    if (img.complete && img.getAttribute('src') && !img.naturalWidth) retry(img);
  }));
  const load = i => { const img = slides[i % slides.length].querySelector('img[data-src]'); if (img) { img.src = img.dataset.src; img.removeAttribute('data-src'); } };
  const show = n => {
    at = (n + slides.length) % slides.length; last = Date.now();
    load(at); load(at + 1);
    slides.forEach((s, i) => { const off = i !== at; s.classList.toggle('off', off); s.inert = off; if (off) s.setAttribute('aria-hidden', 'true'); else s.removeAttribute('aria-hidden'); s.classList.toggle('in', !off); });
    dots.forEach((d, i) => (i === at ? d.setAttribute('aria-current', 'true') : d.removeAttribute('aria-current')));
  };
  document.getElementById('promo-prev').addEventListener('click', () => show(at - 1));
  document.getElementById('promo-next').addEventListener('click', () => show(at + 1));
  dots.forEach((d, i) => d.addEventListener('click', () => show(i)));
  new IntersectionObserver(([e], o) => { if (e.isIntersecting) { load(1); o.disconnect(); } }, { rootMargin: '300px' }).observe(stage);
  box.addEventListener('pointerenter', () => { over = true; });
  box.addEventListener('pointerleave', () => { over = false; });
  box.addEventListener('focusin', () => { over = true; });
  box.addEventListener('focusout', e => { if (!box.contains(e.relatedTarget)) over = false; });
  new IntersectionObserver(([e]) => { seen = e.isIntersecting; }, { threshold: 0.4 }).observe(box);
  // Each ad stays at least 7 s, counted again after every arrow or dot click.
  setInterval(() => { if (!stopped && !over && seen && !document.hidden && Date.now() - last >= 7000) show(at + 1); }, 1000);
})();

// "Explore job categories": the cards rise in one after another the first time the section comes on screen.
// Visitors who ask for less motion, and browsers without IntersectionObserver, see the cards straight away.
(() => {
  const sec = document.getElementById('categories');
  if (!sec || !('IntersectionObserver' in window) || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (sec.getBoundingClientRect().top < innerHeight * 0.85) { sec.classList.add('jc-anim', 'jc-in'); return; }
  sec.classList.add('jc-anim');
  new IntersectionObserver(([e], o) => { if (e.isIntersecting) { sec.classList.add('jc-in'); o.disconnect(); } }, { threshold: 0.15 }).observe(sec);
})();


// Ads: the green button on an ad first opens a window with that ad's whole description (picture, text, points and
// small print). The window keeps the ad's own buttons, so the next step (sign up, search, post a job) is one click
// away. Ctrl/middle click still follows the link directly.
(() => {
  const stage = document.getElementById('promo-stage'); if (!stage) return;
  const { html, raw } = CJB;
  let dlg = null;
  const make = () => {
    dlg = document.createElement('dialog');
    dlg.id = 'promo-about'; dlg.className = 'dlg jc-about promo-about'; dlg.setAttribute('aria-labelledby', 'promo-about-h');
    document.body.append(dlg);
    dlg.addEventListener('click', e => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });
  };
  const text = el => (el ? el.textContent.trim() : '');
  stage.addEventListener('click', e => {
    const btn = e.target.closest('.promo-cta a.btn.main');
    if (!btn || e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;
    const card = btn.closest('.promo-slide'); if (!card) return;
    e.preventDefault();
    if (!dlg) make();
    const img = card.querySelector('.promo-art img');
    const src = img && (img.getAttribute('src') || img.dataset.src);
    const logo = card.querySelector('.promo-art-logo');
    const links = [...card.querySelectorAll('.promo-cta a')].map(a => html`<a class="btn ${a.classList.contains('main') ? 'main' : 'line'}" href="${a.getAttribute('href')}"${a.hasAttribute('data-post') ? raw(' data-post') : ''}>${text(a)}</a>`).join('');
    const note = card.querySelector('.promo-note');
    dlg.innerHTML = html`<div class="jc-about-in">
      ${logo ? raw(`<div class="jc-about-img promo-about-logo">${logo.innerHTML}</div>`) : src ? raw(html`<img class="jc-about-img" src="${src}" alt="" decoding="async">`) : ''}
      <div class="jc-about-body">
        <p class="promo-about-k">${text(card.querySelector('.promo-kicker'))}</p>
        <h2 id="promo-about-h">${text(card.querySelector('.promo-h'))}</h2>
        <p>${text(card.querySelector('.promo-sub'))}</p>
        <ul class="jc-about-list">${[...card.querySelectorAll('.promo-points li')].map(li => raw(html`<li>${text(li)}</li>`))}</ul>
        ${note && note.innerHTML.trim() ? raw(`<p class="hint">${note.innerHTML}</p>`) : ''}
        <div class="dlg-actions"><button type="button" class="btn line" data-close>Close</button>${raw(links)}</div>
      </div></div>`;
    dlg.showModal();
  });
})();

