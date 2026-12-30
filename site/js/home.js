// Home page: the live count of open jobs near the visitor (GET /api/public/home/near), the quick picker
// ("I want a ... near ... posted ..."), "Use my location", the search bar that stays at the top on phones, and the
// businesses hiring here (GET /api/public/home).
// Where "near you" is: a ZIP code the visitor typed or chose before (kept in this browser only), their device
// location when they press "Use my location", or the area the host estimates from their IP address. Nothing is stored
// on the server.
(() => {
  const { $, $$, html, raw, api } = CJB;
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

// Scroll from the big photo at the top: the page goes straight on to the job categories (no half-way stop on the
// bottom of the photo), and scrolling back up from there returns to the top. Only between those two places.
(() => {
  const hero = document.querySelector('.hero2-video'), cats = document.getElementById('categories');
  if (!hero || !cats) return;
  const smooth = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  let lastY = scrollY, dir = 0, timer = 0, moving = false;
  const target = () => cats.getBoundingClientRect().top + scrollY - 40;   // the label stays clear of the header
  addEventListener('scroll', () => {
    const y = scrollY;
    if (y !== lastY) dir = y > lastY ? 1 : -1;
    lastY = y;
    if (moving) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const t = target();
      if (scrollY <= 2 || scrollY >= t - 2) return;          // already at the top or at the categories
      moving = true;
      scrollTo({ top: dir > 0 ? t : 0, behavior: smooth });
      setTimeout(() => { moving = false; lastY = scrollY; }, 700);
    }, 90);
  }, { passive: true });
})();

// "What people say" phone next to the ads: feedback an admin chose from people who agreed to it being shown
// (GET /api/feedback/showcase). Nothing is made up: with none chosen yet the phone says so and offers the form.
(() => {
  const list = document.getElementById('fb-phone-list'); if (!list) return;
  const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const month = m => { const [y, mo] = String(m).split('-').map(Number); return y ? new Date(Date.UTC(y, mo - 1, 15)).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : ''; };
  const empty = () => { list.innerHTML = '<div class="fb-phone-empty"><video class="fb-smile" muted loop playsinline preload="none" disablepictureinpicture aria-hidden="true" tabindex="-1" width="400" height="422" poster="media/fb-typing-poster.webp"><source src="media/fb-typing.webm" type="video/webm"><source src="media/fb-typing.mp4" type="video/mp4"></video><p><strong>No reviews to show yet.</strong></p><p>Tell us how SkiledJob is working for you. If you agree, your words may appear here.</p></div>'; };
  // The empty phone's video plays only while it is on screen.
  const playWhenSeen = () => {
    const v = list.querySelector('video.fb-smile'); if (!v || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    new IntersectionObserver(([e]) => { if (e.isIntersecting) v.play().catch(() => {}); else v.pause(); }, { threshold: 0.3 }).observe(v);
  };
  fetch('/api/feedback/showcase', { headers: { Accept: 'application/json' } }).then(r => (r.ok ? r.json() : { results: [] })).then(({ results = [] }) => {
    if (!results.length) { empty(); return playWhenSeen(); }
    list.innerHTML = results.map(f => `<figure class="fb-msg"><div class="fb-msg-top"><span class="fb-msg-av" aria-hidden="true">${esc((f.name || f.who).charAt(0).toUpperCase())}</span>
      <figcaption><strong>${esc(f.name || f.who)}</strong>${f.name ? `<span> · ${esc(f.who)}</span>` : ''}</figcaption></div>
      ${f.rating ? `<div class="fb-msg-stars" aria-label="${f.rating} out of 5 stars">${'★'.repeat(f.rating)}<span>${'★'.repeat(5 - f.rating)}</span></div>` : ''}
      <blockquote>${esc(f.message)}</blockquote><div class="fb-msg-when">${esc(month(f.month))}</div></figure>`).join('');
    // Moves to the next message every 5 s, like a feed; waits while the pointer or focus is on it, and never moves
    // for people who ask for less motion (they can scroll it).
    if (results.length < 2 || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let over = false, at = 0;
    const phone = list.closest('.fb-phone');
    phone.addEventListener('pointerenter', () => { over = true; }); phone.addEventListener('pointerleave', () => { over = false; });
    phone.addEventListener('focusin', () => { over = true; }); phone.addEventListener('focusout', e => { if (!phone.contains(e.relatedTarget)) over = false; });
    let seen = false; new IntersectionObserver(([e]) => { seen = e.isIntersecting; }, { threshold: 0.4 }).observe(phone);
    setInterval(() => {
      if (over || !seen || document.hidden) return;
      const items = list.querySelectorAll('.fb-msg');
      at = list.scrollTop + list.clientHeight >= list.scrollHeight - 4 ? 0 : Math.min(at + 1, items.length - 1);
      list.scrollTo({ top: Math.max(0, items[at].offsetTop - 8), behavior: 'smooth' });
    }, 5000);
  }).catch(empty);
})();
