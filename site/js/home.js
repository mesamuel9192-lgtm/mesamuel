// Home page: the live count of open jobs near the visitor (GET /api/public/home/near), the quick picker
// ("I want a ... near ... posted ..."), "Use my location", the search bar that stays at the top on phones, and the
// businesses hiring here (GET /api/public/home).
// Where "near you" is: a ZIP code the visitor typed or chose before (kept in this browser only), their device
// location when they press "Use my location", or the area the host estimates from their IP address. Nothing is stored
// on the server.
(() => {
  const { $, $$, html, raw, api } = CJB;
  // Background video behind the first screen (decorative, silent). The poster photo shows first; the video is asked
  // for only after the page has loaded, and never when the visitor asks for less motion, has data saver on or is on
  // a slow (2G/3G) connection: then only the poster shows. Phones get the 720 px version.
  (() => {
    const v = $('#hero-vid'), btn = $('#hero-vid-btn'); if (!v || !btn) return;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)');
    const net = navigator.connection;
    const slow = !!net && (net.saveData || /(^|-)(2g|3g)$/.test(net.effectiveType || ''));
    if (reduce.matches || slow) return;
    const set = playing => {
      btn.setAttribute('aria-label', playing ? 'Pause background video' : 'Play background video');
      btn.classList.toggle('paused', !playing);
    };
    const start = () => {
      const w = matchMedia('(max-width: 767px)').matches ? 720 : 1280;
      v.innerHTML = `<source src="media/hero-${w}.webm?v=6" type="video/webm"><source src="media/hero-${w}.mp4?v=6" type="video/mp4">`;
      v.addEventListener('playing', () => { v.classList.add('on'); btn.hidden = false; }, { once: true });
      v.load();
      v.play().catch(() => {});   // the poster stays if the browser refuses to play
    };
    btn.addEventListener('click', () => { if (v.paused) { v.play().catch(() => {}); set(true); } else { v.pause(); set(false); } });
    v.addEventListener('play', () => set(true));
    v.addEventListener('pause', () => set(false));
    reduce.addEventListener('change', () => { if (reduce.matches) v.pause(); });
    const later = () => (window.requestIdleCallback ? requestIdleCallback(start, { timeout: 2000 }) : setTimeout(start, 300));
    document.readyState === 'complete' ? later() : addEventListener('load', later, { once: true });
  })();

  const form = $('#qp'); if (!form) return;
  const zipIn = $('#qp-zip'), whatIn = $('#qp-what'), geoBtn = $('#qp-geo'), msg = $('#qp-geo-msg');
  const count = $('#hero-count');
  const ZIP_KEY = 'sj_zip';
  const n = x => Number(x || 0).toLocaleString('en-US');
  const place = a => (a?.city ? `${a.city}, ${a.state}` : a?.zip ? `ZIP ${a.zip}` : 'you');
  const store = { get: () => { try { return localStorage.getItem(ZIP_KEY); } catch { return null; } }, set: z => { try { localStorage.setItem(ZIP_KEY, z); } catch { /* private mode */ } } };

  let home = null;          // GET /api/public/home
  let point = null;         // { lat, lng } from "Use my location", sent with the search
  let seq = 0;              // the latest "near" request wins

  /** Point every "near you" link at the chosen area. */
  function nearLinks(area) {
    const q = point ? `&lat=${point.lat}&lng=${point.lng}${area?.zip ? `&zip=${area.zip}` : ''}` : area?.zip ? `&zip=${area.zip}` : '';
    $$('[data-near]').forEach(a => { a.href = a.href.replace(/&(lat|lng|zip)=[^&]*/g, '') + q; });
  }

  function showNational() {
    count.textContent = 'Add your ZIP code, or use your location, to see open jobs near you.';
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
    showNational();
  })();
})();

// SkiledJob ads slideshow: one card at a time; arrows, dots and a pause button. It moves by itself every 7 s, but waits
// while the pointer or keyboard focus is on it, while it is off screen or the tab is hidden, and never moves by itself
// for visitors who ask for less motion (they still have the arrows and dots).
(() => {
  const stage = document.getElementById('promo-stage'); if (!stage) return;
  const slides = [...stage.querySelectorAll('.promo-slide')], dots = [...document.querySelectorAll('.promo-dot')];
  const pauseBtn = document.getElementById('promo-pause'), box = stage.closest('.promo');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  let at = 0, stopped = reduce.matches, over = false, seen = false, last = Date.now();
  const load = i => { const img = slides[i % slides.length].querySelector('img[data-src]'); if (img) { img.src = img.dataset.src; img.removeAttribute('data-src'); } };
  const show = n => {
    at = (n + slides.length) % slides.length; last = Date.now();
    load(at); load(at + 1);
    slides.forEach((s, i) => { const off = i !== at; s.classList.toggle('off', off); s.inert = off; if (off) s.setAttribute('aria-hidden', 'true'); else s.removeAttribute('aria-hidden'); s.classList.toggle('in', !off); });
    dots.forEach((d, i) => (i === at ? d.setAttribute('aria-current', 'true') : d.removeAttribute('aria-current')));
  };
  const setPaused = p => {
    stopped = p; pauseBtn.classList.toggle('paused', p);
    pauseBtn.setAttribute('aria-label', p ? 'Play the ads' : 'Pause the ads');
  };
  document.getElementById('promo-prev').addEventListener('click', () => show(at - 1));
  document.getElementById('promo-next').addEventListener('click', () => show(at + 1));
  dots.forEach((d, i) => d.addEventListener('click', () => show(i)));
  pauseBtn.addEventListener('click', () => setPaused(!stopped));
  setPaused(stopped);
  new IntersectionObserver(([e], o) => { if (e.isIntersecting) { load(1); o.disconnect(); } }, { rootMargin: '300px' }).observe(stage);
  box.addEventListener('pointerenter', () => { over = true; });
  box.addEventListener('pointerleave', () => { over = false; });
  box.addEventListener('focusin', () => { over = true; });
  box.addEventListener('focusout', e => { if (!box.contains(e.relatedTarget)) over = false; });
  new IntersectionObserver(([e]) => { seen = e.isIntersecting; }, { threshold: 0.4 }).observe(box);
  // Each ad stays at least 7 s, counted again after every arrow or dot click.
  setInterval(() => { if (!stopped && !over && seen && !document.hidden && Date.now() - last >= 7000) show(at + 1); }, 1000);
})();
