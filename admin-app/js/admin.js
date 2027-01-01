// Admin app: sign-in (password + mandatory authenticator code) and the console.
// Served only by the admin server (ADMIN_PORT). Everything is enforced on the server:
// approved network, admin account, MFA and permissions.
(() => {
  const { $, $$, api, html, raw, esc, toast, busy, showErrors, date, dateTime, STATUS, ApiError } = CJB;
  const onLogin = location.pathname.endsWith('/login.html') || location.pathname.endsWith('/login');

  // ======================= Sign in =======================
  if (onLogin) {
    const login = $('#a-login'), mfa = $('#a-mfa'), gSlot = $('#g-slot');
    const q = new URLSearchParams(location.search);
    const askCode = () => { login.hidden = true; gSlot.hidden = true; mfa.hidden = false; $('#a-code').focus(); };
    // Sign in with Google (existing admins only; shown only when it is turned on). The authenticator code is still asked.
    if (q.get('step') === 'mfa') {
      api.get('/api/admin/auth/session').then(r => { if (r.session?.mfa === 'required') askCode(); else if (r.session?.mfa === 'done') location.href = '/'; }).catch(() => {});
    } else {
      CJB.googleSlot(gSlot, '/api/admin/auth/google/start', 'Continue with Google');
    }
    if (q.get('google_error')) showErrors(login, new ApiError(400, q.get('google_error').slice(0, 200)));
    const loginHuman = CJB.humanCheck(login, '/api/admin/auth/human-check', 'dark');   // Cloudflare check, when switched on
    CJB.onSubmit(login, async f => {
      const h = await loginHuman;
      const r = await api.post('/api/admin/auth/login', { email: f.elements.email.value.trim(), password: f.elements.password.value, humanToken: h.token() }).catch(e => { h.reset(); throw e; });
      if (r.mfa !== 'required') { location.href = '/'; return; }   // two-step verification is off for this admin
      login.hidden = true; mfa.hidden = false;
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
    ['overview', 'Dashboard', null, 'Home'], ['traffic', 'Site traffic', 'analytics.view'], ['locations', 'Location map', ['analytics.view', 'fraud.review', 'users.manage']],
    ['accounts', 'Accounts', 'users.manage', 'People'], ['fraud', 'Fraud monitoring', 'fraud.review'], ['verifications', 'Employer verification', 'employers.verify'], ['reports', 'Reports', 'reports.review'], ['feedback', 'Feedback', 'reports.review'], ['referrals', 'Referrals', 'referrals.manage'],
    ['alljobs', 'All jobs', ['jobs.moderate', 'collector.manage'], 'Jobs'], ['jobs', 'Job moderation', 'jobs.moderate'], ['applications', 'Applications', 'applications.manage'], ['collector', 'Job collection', 'collector.manage'],
    ['templates', 'Email & alarm templates', 'templates.manage', 'Content'], ['jobads', 'Job ad templates', 'templates.manage'],
    ['audit', 'Audit log', 'audit.view', 'Records'],
    ['admins', 'Administrators', 'super', 'Super Admin'], ['company-messages', 'Company messages', 'super'], ['company-applications', 'Applications at SkiledJob', 'super'], ['ghosts', 'Ghost accounts', 'super'], ['leads', 'Market (Lead Discovery)', 'super'], ['settings', 'Platform settings', 'super'], ['rules', 'Fraud rules', 'super'],
    ['announcements', 'Announcements', 'super'], ['vpn', 'Sign-in networks', 'super'], ['subscriptions', 'Subscriptions', 'super'], ['security', 'Security events', 'super'],
    ['account', 'Account settings', null, 'My account'],
  ];
  // Menu items that are apps of their own, with their own sign-in: they open in a new tab.
  const NEW_TAB = { leads: 'https://market.skiledjob.com/' };
  const allowed = ([, , p]) => !p || admin.role === 'super_admin' || (p !== 'super' && [].concat(p).some(x => admin.permissions.includes(x)));
  const can = p => admin.role === 'super_admin' || admin.permissions.includes(p);
  // "View and change" for a permission (the server checks it again on every change). Older sessions without levels: change.
  const canEdit = p => admin.role === 'super_admin' || (admin.permissions.includes(p) && (admin.access?.[p] ?? 'edit') === 'edit');
  // Permissions that have something to change. audit.view and analytics.view are only ever looked at.
  const CHANGEABLE = new Set(['users.manage', 'applications.manage', 'fraud.review', 'jobs.moderate', 'reports.review', 'employers.verify', 'collector.manage', 'templates.manage', 'referrals.manage']);
  /** A page this admin may only look at: action buttons are hidden and forms locked, with a note saying why. */
  function markViewOnly(entry) {
    const p = entry[2];
    const ro = typeof p === 'string' && CHANGEABLE.has(p) && !canEdit(p);
    main.classList.toggle('ro', ro);
    if (!ro) return;
    $$('form:not(.filters-row)', main).forEach(f => { for (const el of f.elements) el.disabled = true; });
    if (!$('.ro-note', main)) {
      const note = document.createElement('p');
      note.className = 'ro-note';
      note.textContent = 'View only: you can look at this page but not change anything. A Super Admin can give you change access.';
      const head = $('h1, h2, .page-head', main);
      if (head) head.after(note); else main.prepend(note);
    }
  }

  const h2 = (t, extra = '') => html`<div class="sec-head"><h2>${t}</h2>${raw(extra)}</div>`;
  const empty = t => html`<div class="empty"><p>${t}</p></div>`;
  const name = x => `${x.first_name || ''} ${x.last_name || ''}`.trim();
  const json = v => (v && Object.keys(v).length ? JSON.stringify(v) : '');
  const site = p => siteUrl.replace(/\/$/, '') + p; // links to the public SkiledJob site
  const act = (btn, fn) => busy(btn, async () => { try { await fn(); } catch (err) { toast(err.message); } });

  const AUTO_CHECKED = new Set();   // addresses the location map has already sent for a VPN check

  /** Maps: Ctrl (or Cmd) + mouse wheel zooms the map where the pointer is; the wheel alone still scrolls the page.
   *  The + and - buttons, double-click and the keyboard (+ / - and arrows, once the map has focus) work as well. */
  // Every Admin map opens on America and Europe (not Asia); zoom in to see any place in detail.
  const AMERICA_EUROPE = [[22, -128], [56, 33]];
  function openOnAmericaEurope(map, points = [], maxZoom = 11, wholeRegion = false) {
    map.invalidateSize();
    const region = L.latLngBounds(AMERICA_EUROPE);
    const inside = wholeRegion ? [] : points.filter(p => region.contains(p));
    map.fitBounds(inside.length ? L.latLngBounds(inside) : region, { padding: [20, 20], maxZoom });
  }
  /** Keep a map on the United States and Europe: it cannot be dragged to Asia or zoomed out to the whole world.
   *  The area runs from Hawaii and Alaska in the west to Turkey and western Russia in the east. */
  const US_EUROPE_LIMIT = [[12, -172], [72, 48]];
  function lockToUsEurope(map) {
    const limit = L.latLngBounds(US_EUROPE_LIMIT);
    map.setMaxBounds(limit);
    map.options.maxBoundsViscosity = 1;
    const floor = () => map.setMinZoom(Math.max(2, Math.floor(map.getBoundsZoom(limit, true) * 10) / 10));
    floor(); map.on('resize', floor);
  }
  const inUsEurope = p => L.latLngBounds(US_EUROPE_LIMIT).contains([p.lat, p.lng]);
  /** A plain map under the markers instead of street tiles: light sea, white land, country borders and thin US state
   *  lines (Natural Earth 1:50m outlines, public domain, kept in data/map-us-europe.json), with US state names and, as
   *  you zoom in, city names (Natural Earth populated places, data/us-places.json). No streets and no addresses, and
   *  nothing is asked from another map service. Both files are downloaded once per visit. */
  let mapShapes = null;
  const loadShapes = () => (mapShapes ||= fetch('data/map-us-europe.json?v=1').then(r => {
    if (!r.ok) throw new Error('map outlines ' + r.status);
    return r.json();
  }).catch(e => { mapShapes = null; throw e; }));
  function simpleBase(map, { dark = false } = {}) {
    map.getContainer().classList.add('simple-map');
    if (dark) map.getContainer().classList.add('thermal');
    map.setMaxZoom(9);                                   // the outlines are country and state level
    map.attributionControl.addAttribution('Map outlines: Natural Earth');
    map.createPane('land').style.zIndex = 200;          // under the markers
    loadShapes().then(geo => {
      L.geoJSON(geo, {
        pane: 'land', interactive: false,
        style: f => f.properties.k === 's'
          ? { color: dark ? '#26324A' : '#C5CCD8', weight: dark ? 0.6 : 0.8, fill: false }
          : { color: dark ? '#334155' : '#97A3B6', weight: dark ? 0.8 : 1, fillColor: dark ? '#0E1526' : '#FCFCFA', fillOpacity: 1 },
      }).addTo(map);
    }).catch(() => {
      const note = document.createElement('div');
      note.className = 'map-hint'; note.textContent = 'The map outlines could not be loaded. The markers are still correct.';
      map.getContainer().appendChild(note);
    });
    placeNames(map);
  }
  /** Dashboard: a heat map of job postings, like an infrared photo. Jobs are counted in small areas on the screen (they
   *  follow the zoom), and each area is coloured by its share of all matching open job postings: dark purple = few,
   *  red and orange = many, yellow and white = the most. Drawn at the screen's full resolution, so it stays sharp.
   *  Above the map: category, source, spot size and full screen. Hover an area for its numbers; click to zoom in.
   *  A table by state (same filters) is under the map. Drawn after the rest of the dashboard, so it never holds it up. */
  const HEAT_STOPS = [[0, 'rgba(40,10,90,0)'], [0.1, 'rgba(58,12,120,.75)'], [0.3, '#8E1BA8'], [0.5, '#E0245E'], [0.68, '#FF6A00'], [0.85, '#FFC400'], [1, '#FFFFFF']];
  const HEAT_SIZES = { 1: 6, 2: 9, 3: 14 };   // spot radius in screen pixels: small (detail), medium, large (overview)
  let heatPalette = null;
  const heatStamps = new Map();
  function heatPal() {
    if (heatPalette) return heatPalette;
    const c = document.createElement('canvas'); c.width = 256; c.height = 1;
    const g = c.getContext('2d'), gr = g.createLinearGradient(0, 0, 256, 0);
    for (const [at, col] of HEAT_STOPS) gr.addColorStop(at, col);
    g.fillStyle = gr; g.fillRect(0, 0, 256, 1);
    return (heatPalette = g.getImageData(0, 0, 256, 1).data);
  }
  // One soft dot per size, made at the screen's pixel density (r = radius in device pixels).
  function heatStamp(r) {
    if (heatStamps.has(r)) return heatStamps.get(r);
    const c = document.createElement('canvas'); c.width = c.height = r * 2;
    const g = c.getContext('2d'), rg = g.createRadialGradient(r, r, 0, r, r, r);
    rg.addColorStop(0, 'rgba(0,0,0,1)'); rg.addColorStop(0.3, 'rgba(0,0,0,.8)'); rg.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = rg; g.fillRect(0, 0, r * 2, r * 2);
    heatStamps.set(r, c);
    return c;
  }
  const pctText = p => (p > 0 && p < 0.01 ? 'under 0.01' : p >= 10 ? p.toFixed(1) : p.toFixed(2)) + '%';
  async function jobHeatMap() {
    const anchor = main.querySelector('.kpis') || main.querySelector('.page-head');
    if (!anchor) return;
    anchor.insertAdjacentHTML('afterend', `<section class="panel" id="ov-heat">${panelHead('globe', 'Job postings heat map', 'Like an infrared photo: the hotter the colour, the bigger the area\'s share of the open job postings shown (dark purple = few, red and orange = many, yellow and white = the most). Hover an area for its numbers; click to zoom in.', '<a class="btn line sm" href="#alljobs">All jobs</a>')}
      <form class="heat-tools" id="ov-heattools" novalidate>
        <label>Category <select class="field" name="category"><option value="">All categories</option></select></label>
        <label>Source <select class="field" name="source"><option value="">All sources</option><option value="employer">Posted here</option><option value="aggregated">From job sites</option></select></label>
        <label>Spot size <input type="range" name="size" min="1" max="3" step="1" value="2" aria-valuetext="Medium"></label>
        <button type="button" class="btn line sm" id="ov-heatfull">Full screen</button>
      </form>
      <div class="heat-wrap" id="ov-heatwrap"><div class="state-map loading-map" id="ov-heatmap" role="img" aria-label="Heat map of open job postings. The table below lists the numbers by state."></div></div>
      <div class="heat-legend" id="ov-legend"></div><details class="day-table"><summary>Show the numbers by state as a table</summary><div id="ov-statetable"></div></details></section>`);
    const box = $('#ov-heatmap'), tools = $('#ov-heattools'), wrap = $('#ov-heatwrap');
    const filter = () => { const p = new URLSearchParams(); for (const k of ['category', 'source']) if (tools.elements[k].value) p.set(k, tools.elements[k].value); return p; };
    let mp = { places: [], jobs: 0 }, names = {};
    const stateTable = bs => {
      $('#ov-statetable').innerHTML = table(['State', 'Open job postings', 'Share'], bs.states.map(st => html`<tr><td><a href="#alljobs?state=${st.state}">${names[st.state] || st.state}</a></td><td class="num">${num(st.n)}</td><td class="num">${pctText(st.pct)}</td></tr>`))
        + html`<p class="muted small">${num(bs.total)} open job postings with a US state${bs.noState ? `; ${num(bs.noState)} more have no place (remote or not given) and are not on the map` : ''}.</p>`;
    };
    try {
      const [first, bs, places, cats] = await Promise.all([api.get('/api/admin/jobs/map'), api.get('/api/admin/jobs/by-state').catch(() => null),
        fetch('data/us-places.json?v=2').then(r => r.json()).catch(() => ({ states: [] })), api.get('/api/admin/job-categories').catch(() => ({ results: [] })), loadLeaflet()]);
      if (!box.isConnected) return;
      mp = first;
      names = Object.fromEntries((places.states || []).map(([n, , , c]) => [c, n]));
      tools.elements.category.insertAdjacentHTML('beforeend', html`<option value="care">Care Jobs</option>${raw((cats.results || []).filter(c => c.slug !== 'care').map(c => html`<option value="${c.slug}">${c.name}</option>`).join(''))}<option value="none">No category</option>`);
      if (bs) stateTable(bs);
      box.classList.remove('loading-map');
      const pal = heatPal();
      const map = L.map(box, { scrollWheelZoom: false, preferCanvas: true, zoomSnap: 0.25, zoomDelta: 0.5 });
      wheelZoom(map);
      simpleBase(map, { dark: true });
      let cells = [], cellPx = 6;
      const tip = L.tooltip({ direction: 'top', offset: [0, -8], className: 'state-tip' });
      const Heat = L.Layer.extend({
        onAdd(m) {
          this._c = L.DomUtil.create('canvas', 'heat-canvas leaflet-zoom-hide');
          m.getPanes().overlayPane.appendChild(this._c);
          m.on('moveend resize', this.redraw, this);
          this.redraw();
        },
        onRemove(m) { this._c.remove(); m.off('moveend resize', this.redraw, this); },
        redraw() {
          const m = this._map; if (!m) return;
          const size = m.getSize(), c = this._c, dpr = Math.min(2, window.devicePixelRatio || 1);
          const rad = HEAT_SIZES[tools.elements.size.value] || 9;
          cellPx = Math.max(4, Math.round(rad * 0.7));
          L.DomUtil.setPosition(c, m.containerPointToLayerPoint([0, 0]));
          // Full resolution: the canvas has as many pixels as the screen shows (sharp on high-density screens).
          c.width = Math.round(size.x * dpr); c.height = Math.round(size.y * dpr);
          c.style.width = size.x + 'px'; c.style.height = size.y + 'px';
          const g = c.getContext('2d');
          // Count the postings in each small area (centre = the postings' average position).
          const bins = new Map();
          for (const [lat, lng, , n] of mp.places) {
            const p = m.latLngToContainerPoint([lat, lng]);
            if (p.x < -rad || p.y < -rad || p.x > size.x + rad || p.y > size.y + rad) continue;
            const k = Math.floor(p.x / cellPx) + ',' + Math.floor(p.y / cellPx);
            const b = bins.get(k) || bins.set(k, { n: 0, x: 0, y: 0 }).get(k);
            b.n += n; b.x += p.x * n; b.y += p.y * n;
          }
          const total = mp.jobs || 1;
          cells = [...bins.values()].map(b => ({ n: b.n, x: b.x / b.n, y: b.y / b.n, pct: (b.n / total) * 100 }));
          const maxPct = Math.max(0, ...cells.map(x => x.pct)), maxN = Math.max(0, ...cells.map(x => x.n));
          const stamp = heatStamp(Math.round(rad * dpr)), r = rad * dpr;
          for (const x of cells) {
            // Strength: share of the busiest area on a log scale, curved so only the true hot spots burn white (glows add up).
            g.globalAlpha = 0.06 + 0.62 * Math.pow(Math.log1p(x.n) / Math.log1p(maxN || 1), 2);
            g.drawImage(stamp, x.x * dpr - r, x.y * dpr - r);
          }
          const img = g.getImageData(0, 0, c.width, c.height), px = img.data;
          for (let i = 3; i < px.length; i += 4) {
            const a = px[i];
            if (!a) continue;
            const j = a * 4;
            px[i - 3] = pal[j]; px[i - 2] = pal[j + 1]; px[i - 1] = pal[j + 2]; px[i] = pal[j + 3];
          }
          g.putImageData(img, 0, 0);
          // Legend: the colour scale, the biggest share of one area at this zoom, and how wide an area is.
          const h = size.y / 2, km = m.distance(m.containerPointToLatLng([0, h]), m.containerPointToLatLng([cellPx, h])) / 1000;
          const mi = km / 1.609, across = mi >= 10 ? Math.round(mi / 5) * 5 : mi >= 1 ? Math.round(mi) : Math.round(mi * 10) / 10;
          $('#ov-legend').innerHTML = html`<span class="muted small">${num(mp.jobs)} open job postings on the map; one area is about ${across} miles across at this zoom:</span>
            <span class="heat-scale"><span>Fewest</span><i class="ir"></i><span>Most: ${pctText(maxPct)} in one area</span></span>`;
        },
      });
      const heat = new Heat().addTo(map);
      // Hover: the numbers of the nearest area; click: zoom in there.
      const near = pt => { let best = null, d = cellPx * 1.6; for (const x of cells) { const dd = Math.hypot(x.x - pt.x, x.y - pt.y); if (dd < d) { d = dd; best = x; } } return best; };
      map.on('mousemove', e => {
        const x = near(e.containerPoint);
        if (!x) { map.closeTooltip(tip); return; }
        tip.setLatLng(map.containerPointToLatLng([x.x, x.y])).setContent(html`<b>${num(x.n)} job postings</b><br>${pctText(x.pct)} of the postings shown`);
        if (!map.hasLayer(tip)) tip.addTo(map);
      });
      map.on('mouseout', () => map.closeTooltip(tip));
      map.on('click', e => { const x = near(e.containerPoint); if (x) map.setView(map.containerPointToLatLng([x.x, x.y]), Math.min(map.getMaxZoom(), map.getZoom() + 2)); });
      map.fitBounds([[24.5, -125], [49.5, -66.5]]);
      // Toolbar: a new category or source reads that set of jobs; spot size only redraws.
      let seq = 0;
      const reload = async () => {
        const my = ++seq, p = filter();
        box.classList.add('is-busy');
        try {
          const [m2, b2] = await Promise.all([api.get('/api/admin/jobs/map?' + p), api.get('/api/admin/jobs/by-state?' + p).catch(() => null)]);
          if (my !== seq || !box.isConnected) return;
          mp = m2; heat.redraw(); if (b2) stateTable(b2);
        } catch { toast('The map could not load these jobs.'); } finally { if (my === seq) box.classList.remove('is-busy'); }
      };
      tools.elements.category.addEventListener('change', reload);
      tools.elements.source.addEventListener('change', reload);
      tools.elements.size.addEventListener('input', e => { e.target.setAttribute('aria-valuetext', { 1: 'Small', 2: 'Medium', 3: 'Large' }[e.target.value]); heat.redraw(); });
      // Full screen: the map fills the screen and the mouse wheel zooms freely; Esc or the button goes back.
      const full = $('#ov-heatfull');
      full.addEventListener('click', () => (document.fullscreenElement ? document.exitFullscreen() : wrap.requestFullscreen?.()).catch?.(() => {}));
      document.addEventListener('fullscreenchange', function onFs() {
        if (!wrap.isConnected) { document.removeEventListener('fullscreenchange', onFs); return; }
        const on = document.fullscreenElement === wrap;
        wrap.classList.toggle('is-full', on); full.textContent = on ? 'Exit full screen' : 'Full screen';
        if (on) { wrap.appendChild(tools); wrap.appendChild($('#ov-legend')); map.scrollWheelZoom.enable(); }
        else { wrap.before(tools); wrap.after($('#ov-legend')); map.scrollWheelZoom.disable(); }
        setTimeout(() => map.invalidateSize(), 60);
      });
    } catch {
      if (box.isConnected) { box.classList.remove('loading-map'); box.textContent = 'The map could not load. Open All jobs to see every job.'; }
    }
  }
  /** State names from zoom 4, then city names by size as you zoom in (biggest first). Labels only: they never catch a click. */
  let placesData = null;
  const CITY_STEPS = [[5, 1e6], [6, 3e5], [7, 1e5], [8, 0]];   // [from zoom, at least this many people]
  function placeNames(map) {
    map.createPane('names').style.zIndex = 450;          // above the points, so names stay readable
    map.getPane('names').style.pointerEvents = 'none';
    (placesData ||= fetch('data/us-places.json?v=2').then(r => (r.ok ? r.json() : Promise.reject(new Error('places ' + r.status)))).catch(e => { placesData = null; throw e; }))
      .then(p => {
        const label = (name, ll, cls) => L.marker(ll, { pane: 'names', interactive: false, keyboard: false,
          icon: L.divIcon({ className: 'map-name ' + cls, html: html`<span>${name}</span>`, iconSize: null }) });
        // Zoomed out: two-letter codes (TX, OH), so small states do not overlap; full names from zoom 6.
        const states = L.layerGroup(p.states.map(([n, lat, lng, code]) => L.marker([lat, lng], { pane: 'names', interactive: false, keyboard: false,
          icon: L.divIcon({ className: 'map-name is-state', html: html`<span><b class="st-ab">${code}</b><b class="st-nm">${n}</b></span>`, iconSize: null }) })));
        // Cities big enough for this zoom, biggest first; a name too close to one already shown (or to a state name) is left out.
        const cityLabels = p.cities.map(([n, lat, lng, pop]) => ({ pop, m: label(n, [lat, lng], 'is-city') }));
        const cities = L.layerGroup().addTo(map);
        const sync = () => {
          const z = map.getZoom();
          if (z >= 4) states.addTo(map); else states.remove();
          const step = [...CITY_STEPS].reverse().find(([from]) => z >= from);
          cities.clearLayers();
          if (step) {
            const taken = z >= 4 ? p.states.map(([, lat, lng]) => map.latLngToLayerPoint([lat, lng])) : [];
            for (const c of cityLabels) {
              if (c.pop < step[1]) break;                 // sorted by population, biggest first
              const pt = map.latLngToLayerPoint(c.m.getLatLng());
              if (taken.some(t => Math.abs(t.x - pt.x) < 70 && Math.abs(t.y - pt.y) < 16)) continue;
              taken.push(pt); cities.addLayer(c.m);
            }
          }
          map.getContainer().classList.toggle('names-full', z >= 6);
        };
        map.on('zoomend', sync); sync();
      }).catch(() => {});                                 // without names the map still works
  }
  function wheelZoom(map) {
    const box = map.getContainer();
    const hint = document.createElement('div');
    hint.className = 'map-hint'; hint.textContent = 'Hold Ctrl and scroll to zoom the map'; hint.hidden = true;
    box.appendChild(hint);
    let t;
    box.addEventListener('wheel', e => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const z = map.getZoom() + (e.deltaY < 0 ? 1 : -1);
        map.setZoomAround(map.mouseEventToContainerPoint(e), Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), z)));
        hint.hidden = true;
      } else {
        hint.hidden = false; clearTimeout(t); t = setTimeout(() => (hint.hidden = true), 1200);
      }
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

  /** After approving, rejecting or closing an item: show the result in its row or card right away, and in a list
   *  of items waiting for review take it out, so the page does not have to load again. */
  // onEmpty: called once the last row of its list has been removed (e.g. to load the next listings).
  function markDone(el, label, { remove = false, countEl = null, onEmpty = null } = {}) {
    if (!el) return;
    const actions = el.querySelector('td:last-child, .ractions');
    if (actions) actions.innerHTML = `<span class="done-chip">${esc(label)}</span>`;
    el.classList.add('is-done');
    if (!remove) return;
    setTimeout(() => {
      el.classList.add('is-gone');
      setTimeout(() => {
        const list = el.parentElement;
        el.remove();
        if (countEl) { const n = Math.max(0, (parseInt(countEl.textContent.replace(/\D/g, ''), 10) || 1) - 1); countEl.textContent = countEl.textContent.replace(/[\d,]+/, n.toLocaleString('en-US')); }
        if (onEmpty && list && !list.children.length) onEmpty();
      }, 350);
    }, 700);
  }
  let leafletReady;
  const loadLeaflet = () => (leafletReady ||= new Promise((ok, fail) => {
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = '/vendor/leaflet/leaflet.css'; document.head.append(css);
    const js = document.createElement('script'); js.src = '/vendor/leaflet/leaflet.js'; js.onload = ok; js.onerror = () => { leafletReady = null; fail(new Error('The map could not load.')); }; document.head.append(js);
  }));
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
  /** Permanent deletes: a reason for the audit log, and DELETE typed to confirm. fn(reason) does the delete. */
  const deleteDlg = (title, intro, fn) => openDlg(html`<form novalidate><h2>${title}</h2><p class="sub">${intro}</p>
    <label class="lab" for="d-why">Reason (kept in the audit log)</label><textarea class="field" id="d-why" name="reason" rows="3" maxlength="500"></textarea>
    <label class="lab" for="d-confirm">Type DELETE to confirm</label><input class="field" id="d-confirm" name="confirm" autocomplete="off" spellcheck="false">
    <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main danger">Delete permanently</button></div></form>`,
    async f => {
      const reason = f.elements.reason.value.trim(), confirm = f.elements.confirm.value.trim();
      const fields = {};
      if (!reason) fields.reason = 'Give a reason. It is kept in the audit log.';
      if (confirm !== 'DELETE') fields.confirm = 'Type DELETE in capital letters.';
      if (Object.keys(fields).length) throw new ApiError(400, 'Check the highlighted fields.', { fields });
      await fn(reason);
    });
  /** The last IP's approximate place and its VPN, proxy and hosting check, as small labels. Unknown when the IP couldn't be checked.
   *  Hosting: a data-centre address (many VPN services run on these), not a home or mobile connection. Signals, not proof. */
  const ipCheckChips = c => {
    if (!c) return raw('<span class="ipchk unk" title="This IP has not been checked by the IP lookup service">Not checked</span>');
    const chip = (label, v) => html`<span class="ipchk ${v === true ? 'yes' : v === false ? 'no' : 'unk'}">${label}: ${v === true ? 'Yes' : v === false ? 'No' : 'Unknown'}</span>`;
    const place = c.place ? html`<span class="ipplace" title="Approximate place of this IP's network (city level), not the member's address">${c.place}</span>` : '';
    return raw(place + chip('VPN', c.vpn) + chip('Proxy', c.proxy) + chip('Hosting', c.datacenter) + (c.tor ? '<span class="ipchk yes">Tor</span>' : ''));
  };
  // ----- The browser extensions: "Bandana to SkillJob" (0.4.2 and later) and "Adzuna Job Fetcher" (1.1.0 and later) -----
  // Each one's content script runs on this admin site only: it says hello, and passes "Connect the extension" (a new upload
  // key) to the extension, which checks the key is for this site's upload API, saves it and tests the connection.
  // Both listen on this page, so each has its own message types and only gets the key made for its own source.
  const EXTS = {
    'bandana-extension': { name: 'Bandana to SkillJob', min: '0.4.2', hello: 'hello', connect: 'connect', param: 'extension', source: 'Bandana (browser extension)', config: { url: 'https://www.bandana.com', credit: 'Job from Bandana' } },
    'adzuna-extension': { name: 'Adzuna Job Fetcher', min: '1.1.0', hello: 'hello-adzuna', connect: 'connect-adzuna', param: 'adzuna', source: 'Adzuna (browser extension)', config: { url: 'https://www.adzuna.com', credit: 'Job from Adzuna' } },
  };
  const extOf = x => EXTS[x.identifier] || EXTS['bandana-extension'];
  const extWaiters = new Map();
  window.addEventListener('message', e => {
    if (e.source !== window || e.origin !== location.origin || e.data?.source !== 'skiledjob-extension') return;
    const ext = Object.values(EXTS).find(v => v.hello === e.data.type);
    if (ext) {
      ext.version = String(e.data.version || '').slice(0, 20);
      $$('.ext-here').forEach(el => { if (EXTS[el.dataset.ext] === ext) el.textContent = extState(ext); });
    }
    if (e.data.type === 'connect-result' && extWaiters.has(e.data.nonce)) extWaiters.get(e.data.nonce)(e.data);
  });
  window.postMessage({ source: 'skiledjob-admin', type: 'ping' }, location.origin);
  const extConnect = (ext, payload) => new Promise(done => {
    const nonce = crypto.randomUUID();
    const t = setTimeout(() => { extWaiters.delete(nonce); done({ ok: false, error: 'The extension did not answer. Reload it in chrome://extensions, then reload this page and try again.' }); }, 20000);
    extWaiters.set(nonce, r => { clearTimeout(t); extWaiters.delete(nonce); done(r); });
    window.postMessage({ source: 'skiledjob-admin', type: ext.connect, nonce, ...payload }, location.origin);
  });
  const extState = ext => (ext.version ? `Found (version ${ext.version})` : 'Not found in this browser');
  // Opened from the extension's "Connect with my SkiledJob dashboard" (#collector?...&connect=extension, or connect=adzuna): start
  // "Connect the extension" by itself, once per source state, so saving the source (switched on, with its permission
  // note) carries on to the connection.
  let extAutoSig = null;
  function clearConnectParam() {
    const [sec, query] = location.hash.slice(1).split('?');
    const p = new URLSearchParams(query || '');
    if (!p.has('connect')) return;
    p.delete('connect');
    history.replaceState(null, '', `#${sec}${[...p].length ? '?' + p : ''}`);
  }
  function autoConnectExtension(d, param) {
    const id = Object.keys(EXTS).find(k => EXTS[k].param === param);
    const x = d.sources.find(s => s.kind === 'extension' && s.identifier === id);
    if (!canEdit('collector.manage')) { clearConnectParam(); toast('You need "View and change" access to Job collection to connect the extension. A Super Admin can give it to you.'); return; }
    if (!x) { addExtension(id); return; }
    const sig = `${x.id}|${x.enabled}|${!!x.terms_note}`;
    if (sig === extAutoSig) return;
    extAutoSig = sig;
    const t0 = Date.now();
    const wait = () => (extOf(x).version || Date.now() - t0 > 3000 ? connectExtension(x, d) : setTimeout(wait, 150));
    wait();
  }
  /** Connections made for other people: each has its own code, and can be turned off without touching the others. */
  const personSources = d => d.sources.filter(x => x.kind === 'extension' && x.config?.person);
  function peoplePanel(d) {
    const edit = canEdit('collector.manage');
    const rows = personSources(d).sort((a, b) => a.config.person.localeCompare(b.config.person)).map(x => html`<tr><td><b>${x.config.person}</b></td>
      <td>${EXTS[x.identifier.split(':')[0]]?.name || x.name}</td><td>${raw(x.enabled ? badge('accepted', 'Allowed') : badge('draft', 'Turned off'))}</td>
      <td>${x.upload_key?.last_used_at ? dateTime(x.upload_key.last_used_at) : 'Not connected yet'}</td><td class="num">${num(x.active_jobs)}</td><td class="num">${num(x.held_jobs)}</td>
      <td>${edit ? raw(html`<button type="button" class="btn line sm" data-person-switch="${x.id}">${x.enabled ? 'Turn off' : 'Turn on'}</button> <button type="button" class="btn line sm" data-person-code="${x.id}">New code</button>`) : ''}</td></tr>`);
    return `<section class="panel" id="ext-people">${panelHead('collector', 'People with a connection', 'Give each person their own connection code. They paste it into the extension and need no admin account. Nobody can send jobs without a code, and every job waits for review.',
      edit ? '<button type="button" class="btn main sm" id="person-add">New connection</button>' : '')}${rows.length ? table(['Person', 'Extension', 'Permission', 'Last used', 'Live', 'Held', ''], rows) : '<p class="muted">Nobody else has a connection yet.</p>'}</section>`;
  }
  /** The code is shown once: only its hash is kept. */
  function showCode(person, ext, code) {
    openDlg(html`<div><h2>Connection code for ${person}</h2>
      <p class="sub">Send this code to ${person}. In ${ext}, they paste it under "Connection code" and press Connect. It is shown only now; if it is lost, make a new one.</p>
      <label class="lab" for="pc-code">Connection code</label><input class="field code-ip" id="pc-code" readonly value="${code}">
      <div class="dlg-actions"><button type="button" class="btn line" id="pc-copy">Copy code</button><button type="button" class="btn main" data-close>Done</button></div></div>`);
    $('#pc-copy', dlg).onclick = async () => { try { await navigator.clipboard.writeText(code); toast('Code copied.'); } catch { $('#pc-code', dlg).select(); toast('Press Ctrl+C to copy the code.'); } };
    $$('[data-close]', dlg).forEach(b => (b.onclick = () => { dlg.close(); route(); }));
  }
  function wirePeople(d) {
    const find = b => d.sources.find(x => String(x.id) === (b.dataset.personSwitch || b.dataset.personCode));
    $('#person-add')?.addEventListener('click', () => {
      const noted = id => d.sources.some(s => s.kind === 'extension' && s.identifier === id && s.terms_note);
      openDlg(html`<form novalidate><h2>New connection</h2>
        <div class="fieldwrap"><label class="lab" for="pn-name">Person's name</label><input class="field" id="pn-name" name="person" maxlength="80"></div>
        <div class="fieldwrap"><label class="lab" for="pn-ext">Extension</label><select class="field" id="pn-ext" name="ext">${raw(Object.keys(EXTS).map(id => html`<option value="${id}">${EXTS[id].name}</option>`).join(''))}</select></div>
        <div class="fieldwrap" id="pn-why"><label class="lab" for="pn-terms">Why collecting from this source is permitted</label><textarea class="field" id="pn-terms" name="termsNote" rows="2" maxlength="1000"></textarea></div>
        <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Make the code</button></div></form>`, async f => {
        const ext = f.elements.ext.value, person = f.elements.person.value.trim();
        const r = await api.post(`/api/admin/collector/extensions/${ext}/connections`, { person, termsNote: f.elements.termsNote.value.trim() || null });
        setTimeout(() => showCode(person, EXTS[ext].name, r.code), 0);   // this dialog closes first
      });
      const why = () => { $('#pn-why', dlg).hidden = noted($('#pn-ext', dlg).value); };
      $('#pn-ext', dlg).addEventListener('change', why); why();
    });
    wire({
      '[data-person-switch]': b => act(b, async () => { const x = find(b); await api.patch(`/api/admin/collector/sources/${x.id}/enabled`, { enabled: !x.enabled }); toast(x.enabled ? `${x.config.person} can no longer send jobs.` : `${x.config.person} can send jobs again.`); route(); }),
      '[data-person-code]': b => { const x = find(b), p = x.config.person; openDlg(html`<form novalidate><h2>New code for ${p}</h2><p class="sub">The old code stops working. ${p} has to paste the new one.</p>
        <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Make the code</button></div></form>`, async () => {
        const r = await api.post(`/api/admin/collector/sources/${x.id}/upload-key`);
        setTimeout(() => showCode(p, EXTS[x.identifier.split(':')[0]].name, r.code), 0);
      }); },
    });
  }
  /** Extensions without a source yet: each still gets a row with a button, which adds the source and then connects. */
  const missingExts = d => (canEdit('collector.manage') ? Object.keys(EXTS).filter(id => !d.sources.some(s => s.kind === 'extension' && s.identifier === id)) : []);
  /** Add an extension's source (every job held for review), then carry on to "Connect the extension". */
  function addExtension(id) {
    const ext = EXTS[id];
    clearConnectParam();
    openDlg(html`<form novalidate><h2>Connect ${ext.name}</h2>
      <p class="sub">This adds "${ext.source}" to your sources. Its jobs are saved in SkiledJob's job database and wait for your review before they go live.</p>
      <label class="lab" for="ext-terms">Why collecting from this source is permitted</label><textarea class="field" id="ext-terms" name="termsNote" rows="3" maxlength="1000" placeholder="For example: licence or written permission"></textarea>
      <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Add and connect</button></div></form>`, async f => {
      const termsNote = f.elements.termsNote.value.trim();
      if (!termsNote) throw new ApiError(400, 'Say why collecting is permitted.', { termsNote: 'Required.' });
      await api.post('/api/admin/collector/sources', { name: ext.source, kind: 'extension', identifier: id, config: ext.config, termsNote, enabled: true, requiresReview: true, intervalHours: 24 });
      history.replaceState(null, '', `#collector?tab=sources&connect=${ext.param}`);
      route();
    });
  }
  /** Connect the extension in this browser to an extension source: a new upload key, handed straight to it. */
  function connectExtension(x, d) {
    const ext = extOf(x);
    if (!x.enabled || !x.terms_note) {
      openDlg(html`<div><h2>Before connecting</h2><p class="sub">SkiledJob refuses uploads from "${x.name}" until it is switched on and says why collecting is permitted.</p>
        <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button type="button" class="btn main" id="ext-edit">Edit the source</button></div></div>`);
      $('#ext-edit', dlg).onclick = () => sourceDlg(d, x);
      return;
    }
    if (!ext.version) {
      openDlg(html`<div><h2>The extension was not found</h2><p class="sub">Open this page in the Chrome that has "${ext.name}" version ${ext.min} or later.</p>
        <ol class="steps-list"><li>Open chrome://extensions and turn on Developer mode.</li><li>Load the extension folder (Load unpacked), or press Reload on it after updating its files.</li><li>Reload this page, then press Connect the extension again.</li></ol>
        ${ext.connect === 'connect' ? raw('<p class="hint">An older version can still be connected by hand: press Make upload key under Sources and paste the key into the extension.</p>') : ''}
        <div class="dlg-actions"><button type="button" class="btn main" data-close>OK</button></div></div>`);
      return;
    }
    openDlg(html`<form novalidate><h2>Connect the extension</h2>
      <p class="sub">A new upload key for "${x.name}" is made and sent straight to ${ext.name} in this browser (version ${ext.version}), which tests it. The key is never shown. The old key stops working.</p>
      <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Connect</button></div></form>`, async () => {
      const k = await api.post(`/api/admin/collector/sources/${x.id}/upload-key`);
      const r = await extConnect(ext, { key: k.key, endpoint: k.endpoint, websiteUrl: k.websiteUrl });
      if (!r.ok) throw new ApiError(400, `${r.error || 'The extension could not connect.'} The new key is not in use: press Connect the extension again.`);
      toast(`Connected. The extension saves its jobs to SkiledJob ("${r.sourceName}").`);
      clearConnectParam();
      route();
    });
  }

  const qs = () => new URLSearchParams(location.hash.split('?')[1] || '');
  const go = (sec, params) => { location.hash = `${sec}${params && [...params].length ? '?' + params : ''}`; };

  let earlyOverview = null;
  async function start() {
    const sec0 = location.hash.slice(1).split('?')[0];
    if ((!sec0 || sec0 === 'overview') && !qs().get('days')) earlyOverview = api.get('/api/admin/dashboard?days=14').catch(() => null);
    try { const me = await api.get('/api/admin/auth/me'); admin = me.user; siteUrl = me.siteUrl || ''; }
    catch (err) {
      if (err.status === 401) { location.href = '/login.html'; return; }
      main.innerHTML = empty(err.message); return;
    }
    $('#a-who').textContent = admin.name;
    $('#a-role').textContent = admin.role === 'super_admin' ? 'Super Admin' : 'Admin';
    $('#a-avatar').textContent = admin.name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
    if (siteUrl) $('#a-site').href = siteUrl; else $('#a-site').hidden = true;
    if (admin.role !== 'super_admin') $$('[data-super]').forEach(el => el.remove());
    const side = $('#a-side'), menu = $('#a-menu');
    menu.addEventListener('click', () => { const open = side.classList.toggle('open'); menu.setAttribute('aria-expanded', String(open)); });
    topBar();
    $('#a-logout').addEventListener('click', async () => { await api.post('/api/admin/auth/logout').catch(() => {}); location.href = '/login.html'; });
    drawNav();
    addEventListener('hashchange', route);
    route();
  }
  // ---------- Side menu: groups that open and close ----------
  // Each group (Home, People, Jobs...) has a header button that folds its links away. What is folded is kept
  // in this browser (localStorage), and the group holding the page being shown always opens.
  const NAV_KEY = 'adm-nav-closed';
  const closedGroups = () => { try { return new Set(JSON.parse(localStorage.getItem(NAV_KEY) || '[]')); } catch { return new Set(); } };
  const saveClosed = set => { try { localStorage.setItem(NAV_KEY, JSON.stringify([...set])); } catch { /* private mode: not kept */ } };
  function drawNav() {
    const groups = [];
    let name = '';
    for (const s of SECTIONS) { if (s[3]) name = s[3]; if (!allowed(s)) continue; const g = groups[groups.length - 1]; if (g && g.name === name) g.items.push(s); else groups.push({ name, items: [s] }); }
    const closed = closedGroups();
    nav.innerHTML = groups.map((g, i) => {
      const open = !closed.has(g.name), id = `nav-g${i}`;
      return html`<div class="nav-grp${open ? '' : ' shut'}" data-g="${g.name}"><button type="button" class="grp" aria-expanded="${String(open)}" aria-controls="${id}"><span>${g.name}</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>
        <div class="grp-links" id="${id}">${raw(g.items.map(([k, l]) => html`<a href="${NEW_TAB[k] || '#' + k}" data-s="${k}" ${raw(NEW_TAB[k] ? 'target="_blank" rel="noopener noreferrer" title="Opens in a new tab"' : '')}>${raw(icon(k))}<span>${l}</span></a>`).join(''))}</div></div>`;
    }).join('');
    nav.addEventListener('click', e => {
      const b = e.target.closest('.grp'); if (!b) return;
      setGroup(b.parentElement, b.getAttribute('aria-expanded') !== 'true');
    });
  }
  function setGroup(box, open) {
    box.classList.toggle('shut', !open);
    box.querySelector('.grp').setAttribute('aria-expanded', String(open));
    const set = closedGroups(); open ? set.delete(box.dataset.g) : set.add(box.dataset.g); saveClosed(set);
  }

  // ---------- Top bar: search, tasks, Add New, user menu ----------
  let afterRender = null;
  const POPS = [['#a-bell', '#a-tasks'], ['#a-add', '#a-addmenu'], ['#a-user', '#a-usermenu']];
  function closePops(except) {
    // A menu can be missing: "Add new" is removed for an admin who may not add anything.
    for (const [b, p] of POPS) if (p !== except && $(p)) { $(p).hidden = true; $(b)?.setAttribute('aria-expanded', 'false'); }
  }
  /** Go to a section, then run fn once it has rendered (e.g. open its "add" dialog). */
  function openThen(hash, fn) {
    afterRender = fn;
    if (location.hash === hash) route(); else location.hash = hash;
  }
  // The bell's counts come from one small request (before: the whole analytics and job collection data, twice).
  async function loadTasks() {
    const x = await api.get('/api/admin/tasks');
    const t = [];
    if (x.openReports) t.push(['#reports', 'New reports to review', x.openReports, 'reports']);
    if (x.openAlerts) t.push(['#fraud', 'Open fraud alerts', x.openAlerts, 'fraud']);
    if (x.highRisk) t.push(['#fraud', 'High-risk accounts', x.highRisk, 'security']);
    if (x.held) t.push(['#collector?tab=listings&filter=held', 'External listings held for review', x.held, 'collector']);
    if (x.failedRuns7d) t.push(['#collector?tab=runs', 'Failed collection runs (7 days)', x.failedRuns7d, 'clock']);
    return { tasks: t, openReports: x.openReports || 0 };
  }
  function topBar() {
    for (const [b, p] of POPS) $(b).addEventListener('click', e => {
      e.stopPropagation(); const pop = $(p), open = pop.hidden;
      closePops(p); pop.hidden = !open; $(b).setAttribute('aria-expanded', String(open));
    });
    document.addEventListener('click', e => { if (!e.target.closest('.menu-wrap')) closePops(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closePops(); });
    $('#a-search').addEventListener('submit', e => {
      e.preventDefault();
      const q = $('#a-q').value.trim();
      if (!can('users.manage')) { toast('You need the "users.manage" permission to search accounts.'); return; }
      go('accounts', new URLSearchParams(q ? { q } : {}));
    });
    if (!can('reports.review')) $('#a-reports').remove();
    // Add New: only what this admin can create.
    const adds = [
      canEdit('collector.manage') && ['Job source', () => openThen('#collector?tab=sources', () => $('#c-add')?.click())],
      canEdit('collector.manage') && ['Job category', () => openThen('#collector?tab=categories', () => $('#cat-add')?.click())],
      admin.role === 'super_admin' && ['Announcement', () => openThen('#announcements', () => $('#new-ann')?.click())],
      admin.role === 'super_admin' && ['Administrator', () => openThen('#admins', () => $('#new-admin')?.click())],
      admin.role === 'super_admin' && ['Approved network', () => openThen('#vpn', () => $('#v-cidr')?.focus())],
    ].filter(Boolean);
    if (!adds.length) $('#a-add').closest('.menu-wrap').remove();
    else {
      $('#a-addmenu').innerHTML = '<p class="pop-head">Add new</p>' + adds.map(([l], i) => html`<button type="button" data-add="${i}">${l}</button>`).join('');
      $$('[data-add]', $('#a-addmenu')).forEach(b => b.addEventListener('click', () => { closePops(); adds[Number(b.dataset.add)][1](); }));
    }
    refreshTasks();
  }
  let tasksAt = 0;
  async function refreshTasks({ force = false } = {}) {
    // The top bar and the Overview both ask for this when the page opens: one request is enough.
    if (!force && Date.now() - tasksAt < 3000) return;
    tasksAt = Date.now();
    const { tasks, openReports } = await loadTasks().catch(() => ({ tasks: [], openReports: 0 }));
    const n = tasks.reduce((a, t) => a + t[2], 0), bellBadge = $('.dot-badge', $('#a-bell'));
    bellBadge.hidden = !n; bellBadge.textContent = n > 99 ? '99+' : n;
    $('#a-bell').title = n ? `${n} things waiting` : 'Nothing waiting';
    const rb = $('#a-reports .dot-badge'); if (rb) { rb.hidden = !openReports; rb.textContent = openReports; }
    $('#a-tasks').innerHTML = '<p class="pop-head">Waiting for an admin</p>' + (tasks.length
      ? tasks.map(([href, label, c]) => html`<a href="${href}">${label}<span class="n">${num(c)}</span></a>`).join('')
      : '<p class="pop-empty">Nothing is waiting.</p>');
  }

  // Redrawing the section already shown (after approving, filtering, saving...) happens in place: no "Loading..." and
  // the page stays where it was scrolled. Opening another section starts fresh.
  let shownSec = null;
  function route() {
    const sec = location.hash.slice(1).split('?')[0];
    const entry = SECTIONS.filter(allowed).find(s => s[0] === sec) || SECTIONS[0];
    const same = entry[0] === shownSec, y = scrollY;
    shownSec = entry[0];
    $$('a', nav).forEach(a => a.setAttribute('aria-current', a.dataset.s === entry[0] ? 'page' : 'false'));
    const cur = nav.querySelector(`a[data-s="${entry[0]}"]`)?.closest('.nav-grp.shut'); if (cur) setGroup(cur, true);
    $('#a-side').classList.remove('open'); $('#a-menu').setAttribute('aria-expanded', 'false');
    closePops();
    document.title = `${entry[1]} | Admin | SkiledJob`;
    if (!same) main.innerHTML = '<p class="loading">Loading...</p>';
    Promise.resolve(VIEWS[entry[0]](qs())).then(() => { markViewOnly(entry); const f = afterRender; afterRender = null; f?.(); if (same) scrollTo(0, y); }).catch(err => {
      if (err.status === 401) { location.href = '/login.html'; return; }
      main.innerHTML = empty(err.message);
    });
  }

  /** A column heading that sorts the Accounts list; pressing it again turns the order around. */
  const SORT_FIRST = { type: 'asc', status: 'asc', lastip: 'asc' };
  function sortHead(q, label, key) {
    const curKey = q.get('sort') || 'joined', on = curKey === key;
    const curDir = q.get('dir') || SORT_FIRST[curKey] || 'desc';
    const next = new URLSearchParams(q); next.delete('page'); next.set('sort', key);
    next.set('dir', on ? (curDir === 'asc' ? 'desc' : 'asc') : (SORT_FIRST[key] || 'desc'));
    const arrow = on ? (curDir === 'asc' ? ' ▲' : ' ▼') : '';
    return raw(html`<a class="th-sort${on ? ' on' : ''}" href="#accounts?${next}" aria-sort="${on ? (curDir === 'asc' ? 'ascending' : 'descending') : 'none'}" title="Sort by ${label}">${label}${arrow}</a>`);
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
  /** Accounts list: what is verified and when ("Email · Dec 24, 2026"), one line each. */
  const verifiedWhen = u => {
    const parts = [['Email', u.emailVerified, u.emailVerifiedAt], ['Phone', u.phoneVerified, u.phoneVerifiedAt]].filter(p => p[1]);
    return parts.length ? raw(parts.map(([k, , at]) => html`<div class="vwhen">${k}${at ? raw(html` <small>· ${date(at)}</small>`) : ''}</div>`).join('')) : 'No';
  };

  // ---------- Icons (stroke icons, 24x24) ----------
  const ICON = {
    dashboard: '<path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6h-4v6H5a1 1 0 0 1-1-1z"/>',
    account: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 11-7.4"/><circle cx="18" cy="17" r="2.5"/><path d="M18 13v1.5M18 19.5V21M14 17h1.5M20.5 17H22"/>',
    traffic: '<path d="M3 20h18M6 16V11M11 16V6M16 16v-4M21 16V8"/>',
    applications: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/>',
    alljobs: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5h6v2M3 13h18"/>',
    locations: '<path d="M12 21s7-6.4 7-11.5a7 7 0 1 0-14 0C5 14.6 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
    accounts: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a5.5 5.5 0 0 1 3.5 6"/>',
    fraud: '<path d="M12 3 4 6v6c0 4.5 3.4 8 8 9 4.6-1 8-4.5 8-9V6z"/><path d="M12 8v4M12 15.5v.5"/>',
    verifications: '<path d="M12 3 4 6v6c0 4.5 3.4 8 8 9 4.6-1 8-4.5 8-9V6z"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
    reports: '<path d="M5 21V4h11l-1.5 4L16 12H5"/>',
    feedback: '<path d="M4 5h16v11H8l-4 4z"/><path d="M8 9h8M8 12h5"/>',
    'company-messages': '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
    leads: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.2-4.2M8.5 11h5M11 8.5v5"/>',
    ghosts: '<path d="M5 20V10a7 7 0 0 1 14 0v10l-2.3-1.6L14.3 20 12 18.4 9.7 20l-2.4-1.6z"/><circle cx="9.5" cy="10.5" r="1"/><circle cx="14.5" cy="10.5" r="1"/>',
    'company-applications': '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>',
    referrals: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/><path d="M19 8v6M16 11h6"/>',
    jobs: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 13h18"/>',
    collector: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.5 3.8 5.5 3.8 9S14.5 18.5 12 21c-2.5-2.5-3.8-5.5-3.8-9S9.5 5.5 12 3z"/>',
    audit: '<path d="M8 4h10a2 2 0 0 1 2 2v14l-3-2-3 2-3-2-3 2V6"/><path d="M8 4a2 2 0 0 0-2 2v3h4M12 9h5M12 13h5"/>',
    admins: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    templates: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
    jobads: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    rules: '<path d="M4 6h10M4 12h16M4 18h7M17 4v4M14 18h6M17 16v4"/>',
    announcements: '<path d="M3 11v2a1 1 0 0 0 1 1h3l5 4V6L7 10H4a1 1 0 0 0-1 1zM16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12"/>',
    vpn: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
    subscriptions: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18M7 15h3"/>',
    security: '<path d="M12 3 4 6v6c0 4.5 3.4 8 8 9 4.6-1 8-4.5 8-9V6z"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    click: '<path d="m9 9 11 4-5 2-2 5z"/><path d="M5 3v3M3 5h3M5.5 9.5 3.5 11.5M9.5 5.5l2-2"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a5.5 5.5 0 0 1 3.5 6"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.5 3.8 5.5 3.8 9S14.5 18.5 12 21c-2.5-2.5-3.8-5.5-3.8-9S9.5 5.5 12 3z"/>',
    inbox: '<path d="M3 13h5l1.5 3h5L16 13h5M5 5h14l2 8v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-6z"/>',
    check: '<path d="M20 6 9 17l-5-5"/>', clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    chat: '<path d="M4 5h16v11H8l-4 4z"/>', calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
    phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/>',
    bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4"/>',
  };
  const icon = k => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[k] || ICON.dashboard}</svg>`;
  const num = n => Number(n || 0).toLocaleString('en-US');
  const panelHead = (ic, title, sub = '', right = '') => html`<div class="panel-head"><span class="p-icon">${raw(icon(ic))}</span><div><h2>${title}</h2>${sub ? raw(html`<p>${sub}</p>`) : ''}</div>${right ? raw(html`<div class="p-right">${raw(right)}</div>`) : ''}</div>`;
  const pageHead = (title, sub = '', right = '') => html`<div class="page-head"><div><h1>${title}</h1>${sub ? raw(html`<p>${sub}</p>`) : ''}</div>${raw(right)}</div>`;
  /** Trend line for a stat card (decorative: the card states the number and the change in words). */
  const spark = pts => {
    if (!pts || pts.length < 2) return '';
    const W = 96, H = 30, max = Math.max(...pts), min = Math.min(...pts), y = v => H - 3 - ((v - min) / (max - min || 1)) * (H - 6);
    return `<svg class="spark" viewBox="0 0 ${W} ${H}" aria-hidden="true" preserveAspectRatio="none"><path d="${pts.map((v, i) => `${i ? 'L' : 'M'}${((i * W) / (pts.length - 1)).toFixed(1)},${y(v).toFixed(1)}`).join('')}"/></svg>`;
  };
  const changeTag = (c, days) => (c == null ? '' : html`<span class="k-change ${c > 0 ? 'up' : c < 0 ? 'down' : 'flat'}" title="Compared with the ${days} days before">${c > 0 ? '↑' : c < 0 ? '↓' : ''} ${Math.abs(c)}%<span class="sr"> compared with the ${days} days before</span></span>`);
  const kpi = (label, value, sub, ic, href, x = {}) => html`<div class="kpi"><span class="k-label">${label}</span><b class="k-value">${value}</b>
    ${x.points ? raw(html`<div class="k-foot">${raw(spark(x.points))}${raw(changeTag(x.change, x.days))}</div>`) : ''}
    <span class="k-sub">${href ? raw(html`<a href="${href}">${sub}</a>`) : sub}</span></div>`;
  const ago = t => {
    const s = (Date.now() - new Date(t)) / 1000;
    if (s < 60) return 'just now'; if (s < 3600) return `${Math.floor(s / 60)} min ago`; if (s < 86400) { const n = Math.floor(s / 3600); return `about ${n} hour${n === 1 ? '' : 's'} ago`; }
    return date(t);
  };

  // ---------- Line chart: one y-axis, up to three series, crosshair + tooltip, keyboard, table view ----------
  // Series colours are the first three validated categorical slots (blue, orange, aqua) on a white surface.
  const SERIES = ['#257de0', '#089166', '#00b894', '#a78bfa', '#f5c542'];
  function lineChart(rows, series, { label, w = 760, h = 250, tableView: withTable = true }) {
    const W = w, H = h, L = 44, R = 12, T = 12, B = 28, iw = W - L - R, ih = H - T - B;
    const max = Math.max(1, ...rows.flatMap(r => series.map(s => r[s.key])));
    const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10000, 20000, 50000].find(s => max / s <= 5) || Math.ceil(max / 5);
    const top = Math.ceil(max / step) * step;
    const x = i => L + (rows.length < 2 ? iw / 2 : (i * iw) / (rows.length - 1));
    const y = v => T + ih - (v / top) * ih;
    const ticks = []; for (let v = 0; v <= top; v += step) ticks.push(v);
    const every = Math.max(1, Math.ceil(rows.length / 8));
    const short = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    const path = k => rows.map((r, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(r[k]).toFixed(1)}`).join('');
    const id = 'c' + Math.random().toString(36).slice(2, 8);
    const svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}" tabindex="0" id="${id}">
      <g class="grid">${ticks.map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/>`).join('')}</g>
      <g class="axis">${ticks.map(v => `<text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${num(v)}</text>`).join('')}
        ${rows.map((r, i) => (i % every === 0 || i === rows.length - 1 ? `<text x="${x(i)}" y="${H - 8}" text-anchor="middle">${short(r.day)}</text>` : '')).join('')}</g>
      <line class="baseline" x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}"/>
      ${series.map((s, k) => `<path class="series" d="${path(s.key)}" stroke="${SERIES[k]}"/>`).join('')}
      <g class="hover" visibility="hidden"><line class="cross" y1="${T}" y2="${T + ih}"/>${series.map((s, k) => `<circle class="dot" r="4.5" fill="${SERIES[k]}"/>`).join('')}</g>
      <rect x="${L}" y="${T}" width="${iw}" height="${ih}" fill="transparent" class="hit"/></svg>`;
    const legend = series.length < 2 ? '' : `<div class="legend">${series.map((s, k) => `<span><i style="background:${SERIES[k]}"></i>${esc(s.label)}</span>`).join('')}</div>`;
    const tableView = `<details class="table-view"><summary>Show as a table</summary>${table(['Day', ...series.map(s => s.label)], rows.map(r => html`<tr><td>${short(r.day)}</td>${raw(series.map(s => `<td class="num">${num(r[s.key])}</td>`).join(''))}</tr>`))}</details>`;
    const wireUp = root => {
      const el = root.querySelector('#' + id); if (!el) return;
      const box = el.parentElement, hov = el.querySelector('.hover'), cross = hov.querySelector('.cross'), dots = hov.querySelectorAll('.dot');
      const tip = document.createElement('div'); tip.className = 'chart-tip'; tip.hidden = true; box.appendChild(tip);
      let cur = -1;
      const show = i => {
        cur = Math.max(0, Math.min(rows.length - 1, i)); const r = rows[cur];
        hov.setAttribute('visibility', 'visible'); cross.setAttribute('x1', x(cur)); cross.setAttribute('x2', x(cur));
        series.forEach((s, k) => { dots[k].setAttribute('cx', x(cur)); dots[k].setAttribute('cy', y(r[s.key])); });
        tip.innerHTML = `<b>${short(r.day)}</b><br>${series.map((s, k) => `<span class="sw" style="background:${SERIES[k]}"></span>${esc(s.label)}: <b>${num(r[s.key])}</b>`).join('<br>')}`;
        const scale = el.getBoundingClientRect().width / W;
        tip.style.left = `${x(cur) * scale}px`; tip.style.top = `${Math.min(...series.map(s => y(r[s.key]))) * scale}px`; tip.hidden = false;
      };
      const hide = () => { hov.setAttribute('visibility', 'hidden'); tip.hidden = true; };
      el.addEventListener('pointermove', e => { const b = el.getBoundingClientRect(); const px = ((e.clientX - b.left) / b.width) * W; show(Math.round(((px - L) / iw) * (rows.length - 1))); });
      el.addEventListener('pointerleave', hide);
      el.addEventListener('blur', hide);
      el.addEventListener('keydown', e => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); show((cur < 0 ? rows.length - 1 : cur) + (e.key === 'ArrowRight' ? 1 : -1)); } });
    };
    return { html: `${legend}<div class="chart">${svg}</div>${withTable ? tableView : ''}`, wire: wireUp };
  }
  /** Floating tooltip for a chart box. */
  const tipFor = box => { let t = box.querySelector(':scope > .chart-tip'); if (!t) { t = document.createElement('div'); t.className = 'chart-tip'; t.hidden = true; box.appendChild(t); } return t; };
  const niceTop = max => { const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10000, 20000, 50000].find(x => max / x <= 4) || Math.ceil(max / 4); return { step, top: Math.max(step, Math.ceil(max / step) * step) }; };

  /** Rounded vertical bars for one series; the largest bar is black and labelled (like a pinned tooltip). */
  function pillBars(rows, { label, color = '#16b4ec', pale = false, valueLabel = 'Count', w = 560, h = 250 }) {
    if (!rows.length || rows.every(r => !r.n)) return { html: `<div class="empty-chart">No ${esc(valueLabel.toLowerCase())} yet.</div>`, wire() {} };
    const L = 34, R = 8, T = 50, B = 26, iw = w - L - R, ih = h - T - B;
    const { step, top } = niceTop(Math.max(...rows.map(r => r.n)));
    const slot = iw / rows.length, bw = Math.max(6, Math.min(24, slot * 0.5)), x = i => L + slot * i + slot / 2, y = v => T + ih - (v / top) * ih;
    const ticks = []; for (let v = 0; v <= top; v += step) ticks.push(v);
    const peak = rows.reduce((m, r, i) => (r.n > rows[m].n ? i : m), 0);
    const every = Math.max(1, Math.ceil(rows.length / 10));
    const id = 'pb' + Math.random().toString(36).slice(2, 8);
    const bar = (r, i) => {
      const hgt = Math.max(bw, (r.n / top) * ih), y0 = T + ih - hgt;
      const fill = i === peak ? '#45F7BF' : pale ? '#4a3346' : color;
      return `<rect class="bar" data-i="${i}" x="${(x(i) - bw / 2).toFixed(1)}" y="${y0.toFixed(1)}" width="${bw.toFixed(1)}" height="${hgt.toFixed(1)}" rx="${(bw / 2).toFixed(1)}" fill="${fill}" ${!r.n ? 'opacity=".35"' : ''}/>`;
    };
    const svg = `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}" id="${id}" tabindex="0">
      <g class="grid">${ticks.map(v => `<line x1="${L}" x2="${w - R}" y1="${y(v)}" y2="${y(v)}"/>`).join('')}</g>
      <g class="axis">${ticks.map(v => `<text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${num(v)}</text>`).join('')}
        ${rows.map((r, i) => (i % every === 0 || i === rows.length - 1 ? `<text x="${x(i)}" y="${h - 8}" text-anchor="middle">${esc(r.label)}</text>` : '')).join('')}</g>
      ${rows.map(bar).join('')}
      ${rows.map((r, i) => `<rect class="hit" data-i="${i}" x="${L + slot * i}" y="${T}" width="${slot}" height="${ih}" fill="transparent"/>`).join('')}</svg>`;
    const tableView = `<details class="table-view"><summary>Show as a table</summary>${table([' ', valueLabel], rows.map(r => html`<tr><td>${r.full || r.label}</td><td class="num">${num(r.n)}</td></tr>`))}</details>`;
    return {
      html: `<div class="chart">${svg}</div>${tableView}`,
      wire(root) {
        const el = root.querySelector('#' + id); if (!el) return;
        const box = el.parentElement, tip = tipFor(box), bars = el.querySelectorAll('.bar');
        const place = i => {
          const r = rows[i], scale = el.getBoundingClientRect().width / w;
          tip.innerHTML = html`${r.full || r.label}<br><b>${num(r.n)}</b> ${r.n === 1 ? valueLabel.toLowerCase().replace(/s$/, '') : valueLabel.toLowerCase()}`;
          tip.style.left = `${x(i) * scale}px`; tip.style.top = `${(T + ih - Math.max(bw, (r.n / top) * ih)) * scale}px`; tip.hidden = false;
        };
        const show = i => { bars.forEach((b, k) => b.classList.toggle('dim', k !== i)); place(i); cur = i; };
        const reset = () => { bars.forEach(b => b.classList.remove('dim')); place(peak); cur = -1; };
        let cur = -1;
        el.querySelectorAll('.hit').forEach(hz => { hz.addEventListener('pointerenter', () => show(Number(hz.dataset.i))); });
        el.addEventListener('pointerleave', reset);
        el.addEventListener('keydown', e => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); show(Math.max(0, Math.min(rows.length - 1, (cur < 0 ? peak : cur) + (e.key === 'ArrowRight' ? 1 : -1)))); } });
        el.addEventListener('blur', reset);
        requestAnimationFrame(reset);
      },
    };
  }

  /** Donut of parts of a whole, with the total in the middle, a legend with values, and hover. */
  function donut(parts, { label, centerLabel = 'Total' }) {
    const total = parts.reduce((a, p) => a + p.n, 0);
    const legend = `<div class="legend">${parts.map(p => `<span><i style="background:${p.color}"></i>${esc(p.label)} <b>${num(p.n)}</b></span>`).join('')}</div>`;
    if (!total) return { html: legend + '<div class="empty-chart">Nothing to show yet.</div>', wire() {} };
    const R = 70, SW = 30, C = 2 * Math.PI * R, gap = parts.filter(p => p.n).length > 1 ? 3 : 0, id = 'dn' + Math.random().toString(36).slice(2, 8);
    let off = 0;
    const segs = parts.map((p, i) => {
      if (!p.n) return '';
      const len = (p.n / total) * C, d = `<circle class="seg" data-i="${i}" r="${R}" cx="100" cy="100" fill="none" stroke="${p.color}" stroke-width="${SW}" stroke-dasharray="${Math.max(0.1, len - gap).toFixed(2)} ${(C - len + gap).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 100 100)"/>`;
      off += len; return d;
    }).join('');
    const svg = `<svg class="donut" viewBox="0 0 200 200" role="img" aria-label="${esc(label)}: ${parts.map(p => `${p.label} ${p.n}`).join(', ')}" id="${id}">${segs}
      <text x="100" y="94" text-anchor="middle" font-size="12" fill="#7b7f8c" class="c-label">${esc(centerLabel)}</text><text x="100" y="116" text-anchor="middle" font-size="22" font-weight="700" fill="#101114" class="c-val">${num(total)}</text></svg>`;
    return {
      html: legend + `<div class="chart">${svg}</div>`,
      wire(root) {
        const el = root.querySelector('#' + id); if (!el) return;
        const segEls = el.querySelectorAll('.seg'), cl = el.querySelector('.c-label'), cv = el.querySelector('.c-val');
        segEls.forEach(sg => {
          sg.addEventListener('pointerenter', () => { const p = parts[Number(sg.dataset.i)]; segEls.forEach(o => o.classList.toggle('dim', o !== sg)); cl.textContent = p.label; cv.textContent = `${num(p.n)} · ${Math.round((p.n / total) * 100)}%`; });
        });
        el.addEventListener('pointerleave', () => { segEls.forEach(o => o.classList.remove('dim')); cl.textContent = centerLabel; cv.textContent = num(total); });
      },
    };
  }

  /** Paired thin bars per day for two series on one axis, legend on top, hover per day. */
  function pairBars(rows, series, { label, w = 420, h = 250 }) {
    const L = 34, R = 6, T = 10, B = 26, iw = w - L - R, ih = h - T - B;
    const max = Math.max(0, ...rows.flatMap(r => series.map(s => r[s.key])));
    const legend = `<div class="legend">${series.map(s => `<span><i style="background:${s.color}"></i>${esc(s.label)}</span>`).join('')}</div>`;
    if (!max) return { html: legend + '<div class="empty-chart">No visits recorded yet.</div>', wire() {} };
    const { step, top } = niceTop(max);
    const slot = iw / rows.length, bw = Math.max(2, Math.min(9, slot * 0.28)), y = v => T + ih - (v / top) * ih;
    const ticks = []; for (let v = 0; v <= top; v += step) ticks.push(v);
    const every = Math.max(1, Math.ceil(rows.length / 6)), id = 'pr' + Math.random().toString(36).slice(2, 8);
    const short = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    const svg = `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}" id="${id}">
      <g class="grid">${ticks.map(v => `<line x1="${L}" x2="${w - R}" y1="${y(v)}" y2="${y(v)}"/>`).join('')}</g>
      <g class="axis">${ticks.map(v => `<text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${num(v)}</text>`).join('')}
        ${rows.map((r, i) => (i % every === 0 ? `<text x="${L + slot * i + slot / 2}" y="${h - 8}" text-anchor="middle">${short(r.day)}</text>` : '')).join('')}</g>
      ${rows.map((r, i) => series.map((s, k) => { const v = r[s.key], hh = (v / top) * ih, cx = L + slot * i + slot / 2 + (k - 0.5) * (bw + 2); return v ? `<rect class="bar" data-i="${i}" x="${(cx - bw / 2).toFixed(1)}" y="${(T + ih - hh).toFixed(1)}" width="${bw.toFixed(1)}" height="${hh.toFixed(1)}" rx="${Math.min(bw / 2, hh / 2).toFixed(1)}" fill="${s.color}"/>` : ''; }).join('')).join('')}
      ${rows.map((r, i) => `<rect class="hit" data-i="${i}" x="${L + slot * i}" y="${T}" width="${slot}" height="${ih}" fill="transparent"/>`).join('')}</svg>`;
    const tableView = `<details class="table-view"><summary>Show as a table</summary>${table(['Day', ...series.map(s => s.label)], rows.map(r => html`<tr><td>${short(r.day)}</td>${raw(series.map(s => `<td class="num">${num(r[s.key])}</td>`).join(''))}</tr>`))}</details>`;
    return {
      html: legend + `<div class="chart">${svg}</div>${tableView}`,
      wire(root) {
        const el = root.querySelector('#' + id); if (!el) return;
        const box = el.parentElement, tip = tipFor(box), bars = el.querySelectorAll('.bar');
        el.querySelectorAll('.hit').forEach(hz => hz.addEventListener('pointerenter', () => {
          const i = Number(hz.dataset.i), r = rows[i], scale = el.getBoundingClientRect().width / w;
          bars.forEach(b => b.classList.toggle('dim', Number(b.dataset.i) !== i));
          tip.innerHTML = `<b>${short(r.day)}</b><br>${series.map(s => `<span class="sw" style="background:${s.color}"></span>${esc(s.label)}: <b>${num(r[s.key])}</b>`).join('<br>')}`;
          tip.style.left = `${(L + slot * i + slot / 2) * scale}px`; tip.style.top = `${y(Math.max(...series.map(s => r[s.key]))) * scale}px`; tip.hidden = false;
        }));
        el.addEventListener('pointerleave', () => { bars.forEach(b => b.classList.remove('dim')); tip.hidden = true; });
      },
    };
  }

  /** Horizontal bars for one series (no legend needed): label, bar, value. */
  const barList = (rows, label, value) => {
    const max = Math.max(1, ...rows.map(value));
    return rows.length ? `<div class="bars">${rows.map(r => `<div class="bar-row"><div><div class="b-label" title="${esc(label(r))}">${esc(label(r))}</div><div class="b-track"><div class="b-fill" style="width:${(value(r) / max) * 100}%"></div></div></div><span class="b-val">${num(value(r))}</span></div>`).join('')}</div>` : empty('No data yet.');
  };

  // ======================= New views =======================
  const NEW_VIEWS = {
    // Lead Discovery (a separate app): its overview numbers only. No names or email addresses come to SkiledJob.
    async leads(q) {
      const days = [7, 30, 90].includes(Number(q.get('days'))) ? Number(q.get('days')) : 30;
      const s = await api.get(`/api/admin/lead-discovery/stats?days=${days}`);
      // "Open Market": the Lead Discovery app itself, in a new tab, with its own sign-in (LEAD_DISCOVERY_APP_URL).
      const open = s.appUrl ? html`<a class="btn main" href="${s.appUrl}" target="_blank" rel="noopener noreferrer">Open Market</a>` : '';
      const head = sub => pageHead('Market (Lead Discovery)', sub, '<div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">' + (s.configured && !s.error ? `<div class="seg-ctl" role="group" aria-label="Period">${[7, 30, 90].map(d => `<a href="#leads?days=${d}" aria-current="${d === days}">${d} days</a>`).join('')}</div>` : '') + open + '</div>');
      const note = 'Overview numbers from the Lead Discovery app (Market). Names, profiles and email addresses stay in Lead Discovery: open it with "Open Market" and sign in there.';
      if (!s.configured) {
        main.innerHTML = head(note) + html`<section class="panel">${raw(panelHead('leads', 'Market is not connected here'))}<p>Market (Lead Discovery) runs on its own computer, and this admin server has no connection to it, so there are no numbers to show here. Open the admin on the computer where Market runs to see them.</p><p class="muted small">For the server administrator: set LEAD_DISCOVERY_URL and LEAD_DISCOVERY_API_KEY on this server, with an address this server can reach, then restart it.</p></section>`;
        return;
      }
      if (s.error) { main.innerHTML = head(note) + html`<section class="panel">${raw(panelHead('leads', 'Lead Discovery is not answering'))}<p>${s.error}</p></section>`; return; }
      const t = s.totals;
      const chart = lineChart(s.daily, [{ key: 'saved', label: 'US leads saved' }, { key: 'checked', label: 'Profiles checked' }, { key: 'emails', label: 'Public emails' }], { label: `Lead Discovery, last ${days} days`, w: 1240, h: 280 });
      main.innerHTML = head(note) +
        `<div class="kpis">${kpi('Profiles discovered', num(t.profilesDiscovered), `${num(t.profilesChecked)} checked`, 'leads', null, { points: s.daily.map(r => r.checked) })}${kpi('US-based profiles', num(t.usProfiles), 'Saved as leads', 'globe', null, { points: s.daily.map(r => r.saved) })}${kpi('Public emails found', num(t.publicEmails), 'Made public by the person', 'templates', null, { points: s.daily.map(r => r.emails) })}${kpi('Failed requests', num(s.failedRequests), `Last ${days} days`, 'security')}</div>` +
        `<div class="kpis">${kpi('Opted-in subscribers', num(t.optedIn), `${num(t.awaitingConfirmation)} waiting to confirm`, 'users')}${kpi('Verified addresses', num(t.verifiedEmails), `${num(t.mailable)} can be emailed`, 'admins')}${kpi('Unsubscribed', num(t.unsubscribed), `${num(t.suppressed)} never to be emailed`, 'eye')}${kpi('Bounces', num(t.bounces), 'Reported by the email service', 'click')}</div>` +
        `<section class="panel">${panelHead('traffic', 'US leads saved per day (UTC)', 'Hover or use the arrow keys for daily numbers')}${chart.html}</section>` +
        `<div class="grid-2 even"><section class="panel">${panelHead('admins', 'Leads by profession')}${barList(s.byProfession, r => r.label, r => r.count)}</section>` +
        `<section class="panel">${panelHead('globe', 'Leads by state, top 10')}${barList(s.byState, r => r.label, r => r.count)}</section></div>`;
      chart.wire(main);
    },
    async account() {
      const { account: a, sessions, signIns } = await api.get('/api/admin/account');
      const others = sessions.filter(x => !x.current).length;
      const look = window.AdmTheme ? AdmTheme.get() : 'dark';
      main.innerHTML = pageHead('Account settings', 'Your own admin account: name, email, password, authenticator app and signed-in devices.') +
        html`<section class="panel" id="ac-look">${raw(panelHead('eye', 'Appearance', 'Dark is the default. Your choice is saved on this device.'))}<fieldset class="seg-ctl"><legend class="sr">Appearance</legend><label><input type="radio" name="look" value="dark" ${raw(look === 'dark' ? 'checked' : '')}> Dark (default)</label><label><input type="radio" name="look" value="light" ${raw(look === 'light' ? 'checked' : '')}> Light</label></fieldset></section>` +
        html`<div class="grid-2">
        <form class="panel" id="ac-profile" novalidate>${raw(panelHead('admins', 'Profile', `${a.role === 'super_admin' ? 'Super Admin' : 'Admin'} since ${date(a.created_at)}`))}
          <div class="grid2"><div class="fieldwrap"><label class="lab" for="ac-first">First name</label><input class="field" id="ac-first" name="firstName" maxlength="60" value="${a.first_name}" autocomplete="given-name"></div>
          <div class="fieldwrap"><label class="lab" for="ac-last">Last name</label><input class="field" id="ac-last" name="lastName" maxlength="60" value="${a.last_name}" autocomplete="family-name"></div></div>
          <div class="fieldwrap"><label class="lab" for="ac-email">Email (you sign in with it)</label><input class="field" id="ac-email" name="email" type="email" value="${a.email}" autocomplete="email"></div>
          <div class="fieldwrap" id="ac-pw-wrap" hidden><label class="lab" for="ac-pw">Current password (needed to change your email)</label><input class="field" id="ac-pw" name="currentPassword" type="password" autocomplete="current-password"></div>
          <button class="btn main">Save profile</button></form>
        <form class="panel" id="ac-password" novalidate>${raw(panelHead('vpn', 'Password', a.password_changed_at ? `Last changed ${dateTime(a.password_changed_at)}` : 'Never changed since the account was created'))}
          <div class="fieldwrap"><label class="lab" for="ac-cur">Current password</label><input class="field" id="ac-cur" name="currentPassword" type="password" autocomplete="current-password"></div>
          <div class="fieldwrap"><label class="lab" for="ac-new">New password</label><input class="field" id="ac-new" name="newPassword" type="password" autocomplete="new-password"><p class="hint">At least 10 characters, with letters and a number. Your other devices are signed out.</p></div>
          <button class="btn main">Change password</button></form></div>
        <div class="grid-2">
        <section class="panel">${raw(panelHead('security', 'Two-step verification', a.mfa_enabled_at ? `On since ${dateTime(a.mfa_enabled_at)}` : 'Off'))}
          ${a.mfa_enabled_at
            ? raw(html`<p class="muted">Every sign-in needs a 6-digit code from your authenticator app. If you get a new phone, move the code to it here. The old app stops working once the new one is confirmed.</p>
              <div class="row-gap"><button type="button" class="btn line" id="ac-mfa">Move to a new authenticator app</button> <button type="button" class="btn line" id="ac-mfa-off">Turn off</button></div>`)
            : raw(html`<p class="muted">Off: you sign in with your email and password only. Turn it on to also need a 6-digit code from an authenticator app (such as Google Authenticator or Microsoft Authenticator) at every sign-in. This protects the account if the password leaks.</p>
              <button type="button" class="btn main" id="ac-mfa">Turn on two-step verification</button>`)}</section>
        <section class="panel">${raw(panelHead('globe', 'Signed-in devices', `${sessions.length} active`, others ? '<button type="button" class="btn line sm" id="ac-signout">Sign out other devices</button>' : ''))}
          ${raw(table(['Device', 'IP address', 'Last active'], sessions.map(x => html`<tr><td>${(x.user_agent || 'Unknown browser').slice(0, 70)}${x.current ? raw(' <span class="pill green">This device</span>') : ''}</td><td><span class="code-ip">${x.ip || ''}</span></td><td>${dateTime(x.last_seen_at)}</td></tr>`)))}</section></div>
        <section class="panel">${raw(panelHead('clock', 'Recent sign-ins', 'Your last 10 sign-ins'))}
          ${raw(table(['When', 'IP address', 'Browser'], signIns.map(x => html`<tr><td>${dateTime(x.created_at)}</td><td><span class="code-ip">${x.ip || ''}</span></td><td class="small">${(x.user_agent || '').slice(0, 90)}</td></tr>`)))}</section>`;
      $$('#ac-look input[name=look]').forEach(r => r.addEventListener('change', () => { if (r.checked && window.AdmTheme) { AdmTheme.set(r.value); toast(r.value === 'light' ? 'Light look on.' : 'Dark look on.'); } }));
      const pf = $('#ac-profile');
      pf.elements.email.addEventListener('input', () => { $('#ac-pw-wrap').hidden = pf.elements.email.value.trim().toLowerCase() === String(a.email).toLowerCase(); });
      CJB.onSubmit(pf, async f => {
        const body = { firstName: f.elements.firstName.value.trim(), lastName: f.elements.lastName.value.trim(), email: f.elements.email.value.trim() };
        if (!$('#ac-pw-wrap').hidden) body.currentPassword = f.elements.currentPassword.value;
        await api.put('/api/admin/account', body);
        admin.name = `${body.firstName} ${body.lastName}`; admin.email = body.email;
        $('#a-who').textContent = admin.name;
        $('#a-avatar').textContent = admin.name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
        toast('Profile saved.'); route();
      });
      CJB.onSubmit($('#ac-password'), async f => {
        await api.post('/api/admin/account/password', { currentPassword: f.elements.currentPassword.value, newPassword: f.elements.newPassword.value });
        f.reset(); toast('Password changed. Your other devices were signed out.'); route();
      });
      $('#ac-signout')?.addEventListener('click', e => act(e.currentTarget, async () => { const r = await api.post('/api/admin/account/sessions/revoke-others'); toast(`Signed out ${r.signedOut} other device${r.signedOut === 1 ? '' : 's'}.`); route(); }));
      const turningOn = !a.mfa_enabled_at;
      $('#ac-mfa-off')?.addEventListener('click', () => openDlg(html`<form novalidate><h2>Turn off two-step verification</h2><p class="sub">After this you sign in with your email and password only.</p>
        <div class="fieldwrap"><label class="lab" for="mo-pw">Current password</label><input class="field" id="mo-pw" name="currentPassword" type="password" autocomplete="current-password"></div>
        <div class="fieldwrap"><label class="lab" for="mo-code">Code from your authenticator app</label><input class="field" id="mo-code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6"></div>
        <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Turn off</button></div></form>`, async f => {
        await api.post('/api/admin/account/mfa/disable', { currentPassword: f.elements.currentPassword.value, code: f.elements.code.value.trim() });
        toast('Two-step verification is off.'); route();
      }));
      $('#ac-mfa').addEventListener('click', () => openDlg(html`<form novalidate><h2>${turningOn ? 'Turn on two-step verification' : 'Move to a new authenticator app'}</h2><p class="sub">First confirm it's you.</p>
        <div class="fieldwrap"><label class="lab" for="mf-pw">Current password</label><input class="field" id="mf-pw" name="currentPassword" type="password" autocomplete="current-password"></div>
        <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Continue</button></div></form>`, async f => {
        const r = await api.post('/api/admin/account/mfa/start', { currentPassword: f.elements.currentPassword.value });
        setTimeout(() => openDlg(html`<form novalidate><h2>${turningOn ? 'Scan with your authenticator app' : 'Scan with your new app'}</h2>
          <p class="sub">${turningOn ? 'Scan this QR code with an authenticator app, then enter the 6-digit code it shows. Two-step verification turns on when you confirm.' : 'Scan this QR code with the authenticator app on your new phone, then enter the 6-digit code it shows. Until you confirm, your old app keeps working.'}</p>
          <img src="${r.qrDataUrl}" alt="QR code for your new authenticator app" width="200" height="200" style="display:block;margin:8px auto">
          <p class="hint">Can't scan? Enter this key: <code>${r.secret}</code></p>
          <div class="fieldwrap"><label class="lab" for="mf-code">Code from the new app</label><input class="field" id="mf-code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6"></div>
          <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Confirm new app</button></div></form>`, async g => {
          await api.post('/api/admin/account/mfa/confirm', { code: g.elements.code.value.trim() });
          toast(turningOn ? 'Two-step verification is on. Other devices were signed out.' : 'Your new authenticator app is set up. Other devices were signed out.'); route();
        }), 0);
      }));
    },

    async overview(q) {
      const days = [7, 14, 30, 90].includes(Number(q.get('days'))) ? Number(q.get('days')) : 14;
      const early = days === 14 ? earlyOverview : null;
      earlyOverview = null;
      const [d, logs] = await Promise.all([
        early ? early.then(x => x || api.get(`/api/admin/dashboard?days=${days}`)) : api.get(`/api/admin/dashboard?days=${days}`),
        can('audit.view') ? api.get('/api/admin/audit-logs?pageSize=6').catch(() => null) : null,
      ]);
      const first = admin.name.split(' ')[0];
      const x = st => ({ points: st.points.map(p => p.n), change: st.change, days });
      const cards = [];
      if (d.jobs) cards.push(kpi('Active jobs', num(d.jobs.kinds.direct + d.jobs.kinds.external), `${num(d.jobs.posted.total)} posted in ${days} days`, '', '#collector', x(d.jobs.posted)));
      if (d.traffic) cards.push(kpi('Visitors', num(d.traffic.visitors.total), `${num(d.traffic.views.total)} page views`, '', '#traffic?days=' + Math.max(days, 7), x(d.traffic.visitors)));
      if (d.applications) cards.push(kpi('Applications', num(d.applications.submitted.total), 'To direct employer jobs', '', null, x(d.applications.submitted)));
      if (d.members) {
        const js = d.members.jobSeekers, em = d.members.employers;
        const pts = js.points.map((p, i) => ({ n: p.n + em.points[i].n })), prev = js.previous + em.previous, cur = js.total + em.total;
        cards.push(kpi('New members', num(cur), `${num(js.total)} job seekers · ${num(em.total)} employers`, '', '#accounts', { points: pts.map(p => p.n), change: prev ? Math.round(((cur - prev) / prev) * 100) : null, days }));
      }
      if (d.traffic && cards.length < 4) cards.push(kpi('Clicks', num(d.traffic.clicks.total), 'Links and buttons pressed', '', '#traffic', x(d.traffic.clicks)));

      const STAGES = [['submitted', 'Applied'], ['under_review', 'Reviewing'], ['shortlisted', 'Shortlisted'], ['interview_requested', 'Interview asked'], ['interview_scheduled', 'Interview set'], ['accepted', 'Hired'], ['rejected', 'Not selected'], ['withdrawn', 'Withdrawn']];
      const stageN = k => (d.applications?.stages || []).filter(r => r.status === k).reduce((a, r) => a + r.n, 0);
      const pipeline = d.applications ? pillBars(STAGES.filter(([k]) => stageN(k) || ['submitted', 'under_review', 'shortlisted', 'interview_scheduled', 'accepted'].includes(k)).map(([k, l]) => ({ label: l, n: stageN(k) })), { label: 'Applications by stage', valueLabel: 'Applications' }) : null;
      const shortDayW = dd => new Date(dd + 'T00:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
      const shortDay = dd => new Date(dd + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
      const visitors = d.traffic ? pillBars(d.traffic.visitors.points.map(p => ({ label: shortDay(p.day), full: shortDay(p.day), n: p.n })), { label: `Visitors per day, last ${days} days`, pale: true, valueLabel: 'Visitors', w: 560 }) : null;
      const kinds = d.jobs ? donut([{ label: 'Direct', n: d.jobs.kinds.direct, color: '#2f4ff0' }, { label: 'External', n: d.jobs.kinds.external, color: '#16b4ec' }, { label: 'Held', n: d.jobs.kinds.held, color: '#099065' }], { label: 'Jobs on the board' }) : null;
      const pairs = d.traffic ? pairBars(d.traffic.views.points.map((p, i) => ({ day: p.day, views: p.n, clicks: d.traffic.clicks.points[i].n })), [{ key: 'views', label: 'Page views', color: '#2f4ff0' }, { key: 'clicks', label: 'Clicks', color: '#16b4ec' }], { label: `Page views and clicks per day, last ${days} days` }) : null;
      const AV = ['#2f4ff0', '#16b4ec', '#099065', '#8b5cf6'];
      const initials = t => String(t || '?').replace(/[^A-Za-z ]/g, ' ').trim().split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase() || '?';
      const color = t => AV[[...String(t)].reduce((a, c) => a + c.charCodeAt(0), 0) % AV.length];
      // Day by day: the four numbers above, per day, as one chart and a table (newest day first).
      const daySeries = [
        d.jobs?.byDay && { key: 'fetched', label: 'Jobs fetched', pts: d.jobs.byDay.fetched.points },
        d.jobs?.byDay && { key: 'employer', label: 'Jobs posted by employers', pts: d.jobs.byDay.employer.points },
        d.traffic && { key: 'visitors', label: 'Visitors', pts: d.traffic.visitors.points },
        d.traffic && { key: 'views', label: 'Page views', pts: d.traffic.views.points, tableOnly: true },
        d.applications && { key: 'apps', label: 'Applications', pts: d.applications.submitted.points },
        d.members && { key: 'seekers', label: 'New job seekers', pts: d.members.jobSeekers.points },
        d.members && { key: 'employers', label: 'New employers', pts: d.members.employers.points },
      ].filter(Boolean);
      const dayRows = (daySeries[0]?.pts || []).map((p, i) => Object.fromEntries([['day', p.day], ...daySeries.map(sr => [sr.key, sr.pts[i]?.n || 0])]));
      // One small chart per number, each on its own scale (jobs posted run into the thousands, applications into single digits).
      const dayGroups = [
        { title: 'Visitors and page views', keys: ['visitors', 'views'] },
        { title: 'Applications', keys: ['apps'] }, { title: 'New members', keys: ['seekers', 'employers'] },
      ].map(gp => ({ ...gp, series: daySeries.filter(sr => gp.keys.includes(sr.key)).map(sr => ({ key: sr.key, label: sr.label })) })).filter(gp => gp.series.length);
      const dayCharts = dayRows.length ? dayGroups.map(gp => ({ title: gp.title, c: lineChart(dayRows, gp.series, { label: `${gp.title} per day, last ${days} days`, w: 600, h: 210, tableView: false }) })) : [];
      const dayChart = dayCharts.length ? { html: `<div class="day-grid">${dayCharts.map(x => `<div class="day-cell"><h3>${esc(x.title)}</h3>${x.c.html}</div>`).join('')}</div>`, wire: root => dayCharts.forEach(x => x.c.wire(root)) } : null;
      const jobDay = d.jobs?.byDay && dayRows.length ? [
        { key: 'fetched', title: 'Fetched from job sources', sub: 'Saved by the job collector that day', st: d.jobs.byDay.fetched },
        { key: 'employer', title: 'Posted by employers', sub: 'Went live on SkiledJob that day', st: d.jobs.byDay.employer },
      ].map(x => ({ ...x, c: lineChart(dayRows, [{ key: x.key, label: x.title }], { label: `${x.title} per day, last ${days} days`, w: 600, h: 210, tableView: false }) })) : null;
      const jobDayTable = jobDay ? table(['Day', 'Fetched from job sources', 'Posted by employers', 'Total'], [...dayRows].reverse().map(r => html`<tr><td>${shortDayW(r.day)}</td><td class="num">${num(r.fetched)}</td><td class="num">${num(r.employer)}</td><td class="num">${num(r.fetched + r.employer)}</td></tr>`)
        .concat(html`<tr class="row-total"><td><b>Total</b></td><td class="num"><b>${num(jobDay[0].st.total)}</b></td><td class="num"><b>${num(jobDay[1].st.total)}</b></td><td class="num"><b>${num(jobDay[0].st.total + jobDay[1].st.total)}</b></td></tr>`)) : '';
      const chg = st => st.change == null ? 'No earlier figure' : `${st.change > 0 ? '+' : ''}${st.change}% vs the ${days} days before`;
      const jobDayPanel = jobDay ? `<section class="panel">${panelHead('collector', 'Jobs per day', `New jobs each day, last ${days} days: fetched from job sources and posted by employers. Hover or use the arrow keys for each day.`, can('collector.manage') ? '<a class="btn line sm" href="#collector">Job collector</a>' : '')}<div class="day-grid">${jobDay.map(x => `<div class="day-cell"><h3>${esc(x.title)} · ${num(x.st.total)}</h3><p class="muted day-sub">${esc(x.sub)} · ${chg(x.st)}</p>${x.c.html}</div>`).join('')}</div><details class="day-table"><summary>Show the jobs for each day</summary>${jobDayTable}</details></section>` : '';
      const dayTotals = Object.fromEntries(daySeries.map(sr => [sr.key, dayRows.reduce((a, r) => a + r[sr.key], 0)]));
      const dayTable = dayRows.length ? table(['Day', ...daySeries.map(sr => sr.label)], [...dayRows].reverse().map(r => html`<tr><td>${shortDayW(r.day)}</td>${raw(daySeries.map(sr => html`<td class="num">${num(r[sr.key])}</td>`).join(''))}</tr>`)
        .concat(html`<tr class="row-total"><td><b>Total</b></td>${raw(daySeries.map(sr => html`<td class="num"><b>${num(dayTotals[sr.key])}</b></td>`).join(''))}</tr>`)) : '';
      const panel = (title, sub, body, right = '') => `<section class="panel">${panelHead('dashboard', title, sub, right)}${body}</section>`;
      const period = `<label class="sr" for="ov-days">Period</label><select class="select-chip" id="ov-days">${[[7, 'Last 7 days'], [14, 'Last 14 days'], [30, 'Last 30 days'], [90, 'Last 90 days']].map(([v, l]) => `<option value="${v}" ${v === days ? 'selected' : ''}>${l}</option>`).join('')}</select>`;

      const typesChart = d.hiring?.topTypes.length ? pillBars(d.hiring.topTypes.map(t => ({ label: t.label, full: t.label, n: t.n })), { label: 'Applications by job type', valueLabel: 'Applications' }) : null;
      main.innerHTML = pageHead('Dashboard', `Welcome back, ${first}. Figures for the last ${days} days, compared with the ${days} days before.`, period) +
        (cards.length ? `<div class="kpis">${cards.join('')}</div>` : '') +
        jobDayPanel +
        (dayChart ? `<section class="panel">${panelHead('traffic', 'Day by day', 'Jobs, visitors, applications and new members per day. Hover or use the arrow keys for each day.')}${dayChart.html}<details class="day-table"><summary>Show the numbers for each day</summary>${dayTable}</details></section>` : '') +
        ((pipeline || visitors) ? `<div class="grid-2">${pipeline ? panel('Applications by stage', 'All applications to direct employer jobs', pipeline.html, '<a class="btn line sm" href="#jobs">Jobs</a>') : ''}${visitors ? panel('Visitors per day', 'Distinct visitors on the public site', visitors.html, '<a class="btn line sm" href="#traffic">Details</a>') : ''}</div>` : '') +
        `<div class="grid-3">` +
          (kinds ? panel('Jobs on the board', 'Direct employer jobs, external listings, and listings held for review', kinds.html, can('collector.manage') ? '<a class="btn line sm" href="#collector">Manage</a>' : '') : '') +
          panel('Recent activity', 'Latest entries in the audit log', logs ? (logs.results.length ? `<div class="feed">${logs.results.map(l => html`<div class="feed-item"><span class="f-av" style="background:${color(l.actor || l.actor_type)}" aria-hidden="true">${initials(l.actor || l.actor_type)}</span><div class="f-text"><b>${l.action.replaceAll(/[._]/g, ' ')}${l.target_type ? ` · ${l.target_type.replaceAll('_', ' ')}` : ''}</b><small>${l.actor || l.actor_type} · ${ago(l.created_at)}</small></div><span class="f-date">${new Date(l.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span></div>`).join('')}</div><a class="more-link" href="#audit">View the audit log</a>` : empty('No activity yet.')) : empty('You need the audit.view permission to see activity.')) +
          (pairs ? panel('Page views and clicks', 'Per day on the public site', pairs.html) : '') +
        `</div>` +
        (d.hiring ? `<div class="grid-2">${panel('Hiring on SkiledJob', `Direct employer jobs, last ${days} days`, `<div class="hire-kpis">
            <div><b>${num(d.hiring.hires.total)}</b><span>Hires</span><small>${d.hiring.hires.change == null ? 'No earlier figure' : `${d.hiring.hires.change > 0 ? '+' : ''}${d.hiring.hires.change}% vs the ${days} days before`}</small></div>
            <div><b>${num(d.hiring.interviews.total)}</b><span>Interviews set up</span><small>${d.hiring.interviews.change == null ? 'No earlier figure' : `${d.hiring.interviews.change > 0 ? '+' : ''}${d.hiring.interviews.change}% vs before`}</small></div>
            <div><b>${d.hiring.medianDaysToHire == null ? '–' : d.hiring.medianDaysToHire}</b><span>Median days to hire</span><small>From application to hire</small></div></div>`)}
          ${panel('Busiest job types', `Applications by job type, last ${days} days`, typesChart ? typesChart.html : empty('No applications in this period.'))}</div>` : '');
      for (const c of [pipeline, visitors, kinds, pairs, typesChart, dayChart, ...(jobDay || []).map(x => x.c)]) c?.wire(main);
      if (can('jobs.moderate') || can('collector.manage')) jobHeatMap();
      $('#ov-days').addEventListener('change', e => go('overview', new URLSearchParams({ days: e.target.value })));
      refreshTasks();
    },

    async traffic(q) {
      const days = [7, 14, 30, 90].includes(Number(q.get('days'))) ? Number(q.get('days')) : 30;
      const t = await api.get(`/api/admin/traffic?days=${days}`);
      const chart = lineChart(t.daily, [{ key: 'views', label: 'Page views' }, { key: 'clicks', label: 'Clicks' }, { key: 'visitors', label: 'Visitors' }], { label: `Site traffic, last ${days} days`, w: 1240, h: 300 });
      const ipChart = lineChart(t.daily, [{ key: 'ips', label: 'IP addresses' }], { label: `Distinct IP addresses per day, last ${days} days`, w: 1240, h: 200 });
      const range = `<div class="seg-ctl" role="group" aria-label="Period">${[7, 14, 30, 90].map(d => `<a href="#traffic?days=${d}" aria-current="${d === days}">${d} days</a>`).join('')}</div>`;
      main.innerHTML = pageHead('Site traffic', `Page views, clicks and visitor IP addresses on the public site. Kept for ${t.retentionDays} days.`, range) +
        `<div class="kpis">${kpi('Page views', num(t.totals.views), `${num(t.totals.last24h)} events in the last 24 hours`, 'eye', null, { points: t.daily.map(r => r.views) })}${kpi('Clicks', num(t.totals.clicks), 'Links and buttons pressed', 'click', null, { points: t.daily.map(r => r.clicks) })}${kpi('Visitors', num(t.totals.visitors), `${num(t.totals.members)} signed-in members`, 'users', null, { points: t.daily.map(r => r.visitors) })}${kpi('IP addresses', num(t.totals.ips), 'Distinct addresses', 'globe', null, { points: t.daily.map(r => r.ips) })}</div>` +
        `<section class="panel">${panelHead('traffic', 'Views, clicks and visitors per day', 'Hover or use the arrow keys for daily numbers')}${chart.html}</section>` +
        `<div class="grid-2 even"><section class="panel">${panelHead('eye', 'Top pages', 'Page views')}${barList(t.topPages, r => r.path, r => r.views)}</section>` +
        `<section class="panel">${panelHead('click', 'Most clicked', 'Links and buttons')}${barList(t.topClicks, r => `${r.target} (${r.path})`, r => r.n)}</section></div>` +
        `<section class="panel">${panelHead('globe', 'IP addresses per day')}${ipChart.html}</section>` +
        `<section class="panel">${panelHead('globe', 'Visitors by IP address', 'Location is approximate. VPN or shared-address flags are signals, not proof of anything.')}` +
        table(['IP address', 'Approx. location', 'Views', 'Clicks', 'Visitors', 'Members', 'Flags', 'Last seen', ''], t.ips.map(r => html`<tr><td><span class="code-ip">${r.ip}</span></td><td>${r.place || 'Unknown'}</td><td class="num">${num(r.views)}</td><td class="num">${num(r.clicks)}</td><td class="num">${num(r.visitors)}</td>
          <td>${raw(r.members.map(m => html`<button type="button" class="linkish" data-acct="${m.id}">${m.name}</button>${m.role ? ` (${m.role === 'caregiver' ? 'job seeker' : m.role})` : ''}`).join('<br>') || '<span class="muted">Not signed in</span>')}</td>
          <td>${r.flags.join(', ')}</td><td>${ago(r.lastAt)}</td><td><button type="button" class="btn line sm" data-ip="${r.ip}">Activity</button></td></tr>`)) + `</section>`;
      chart.wire(main); ipChart.wire(main);
      wire({ ...openAccount, '[data-ip]': b => act(b, async () => {
        const d = await api.get(`/api/admin/traffic/ip/${encodeURIComponent(b.dataset.ip)}`);
        openDlg(html`<div class="dlg-wide"><h2>Activity from <span class="code-ip">${d.ip}</span></h2><p class="sub">The latest ${d.events.length} events. Times are in your time zone.</p>
          ${raw(table(['When', 'Event', 'Page', 'Clicked', 'Member', 'Referrer', 'Browser'], d.events.map(e => html`<tr><td>${dateTime(e.at)}</td><td>${e.kind === 'view' ? 'Page view' : 'Click'}</td><td>${e.path}</td><td>${e.target || ''}</td><td>${e.user_id ? raw(html`<button type="button" class="linkish" data-acct="${e.user_id}">${e.role === 'caregiver' ? 'Job seeker' : e.role || 'Member'}</button>`) : ''}</td><td class="small">${e.referrer || ''}</td><td class="small">${(e.user_agent || '').slice(0, 80)}</td></tr>`)))}
          <div class="dlg-actions"><button type="button" class="btn line" data-close>Close</button></div></div>`);
        wire(openAccount, dlg);
      }) });
    },

    async locations(q) {
      const days = [1, 7, 30, 90].includes(Number(q.get('days'))) ? Number(q.get('days')) : 7;
      const show = ['all', 'visitors', 'members', 'signins', 'flagged', 'employers', 'seekers', 'admins'].includes(q.get('show')) ? q.get('show') : 'all';
      /** Account type of a point: Employer, Job seeker, Admin or Visitor (not signed in). */
      const TYPE = { employer: ['Employer', 'emp'], caregiver: ['Job seeker', 'seek'], admin: ['Admin', 'adm'], super_admin: ['Super Admin', 'adm'] };
      const typeOf = p => (p.kind === 'visitor' ? ['Visitor', 'vis'] : TYPE[p.role] || ['Member', 'vis']);
      const typeChip = p => { const [l, c] = typeOf(p); return `<span class="type-chip t-${c}">${l}</span>`; };
      const [d] = await Promise.all([api.get(`/api/admin/locations?days=${days}`), loadLeaflet()]);
      const KIND = {
        visitor: { label: 'Visitor (not signed in)', color: '#16b4ec' },
        'member-visit': { label: 'Signed-in member viewing', color: '#099065' },
        'sign-in': { label: 'Member sign-in', color: '#2f4ff0' },
        'admin-sign-in': { label: 'Admin sign-in', color: '#c9ccd6' },
      };
      const keep = p => show === 'all' || (show === 'visitors' && p.kind === 'visitor') || (show === 'members' && p.kind === 'member-visit')
        || (show === 'signins' && (p.kind === 'sign-in' || p.kind === 'admin-sign-in')) || (show === 'flagged' && p.flags.length)
        || (show === 'employers' && p.role === 'employer') || (show === 'seekers' && p.role === 'caregiver') || (show === 'admins' && ['admin', 'super_admin'].includes(p.role) && p.kind !== 'visitor');
      const pts = d.points.filter(keep);
      const flagged = d.points.filter(p => p.flags.length).length, unchecked = [...new Set(d.points.filter(p => !p.checked && p.ip).map(p => p.ip))];
      const providerOff = d.provider === 'none';
      const link = (k, v) => { const p = new URLSearchParams({ days, show }); p.set(k, v); return '#locations?' + p; };
      const range = `<div class="seg-ctl" role="group" aria-label="Period">${[1, 7, 30, 90].map(n => `<a href="${link('days', n)}" aria-current="${n === days}">${n === 1 ? '24 hours' : n + ' days'}</a>`).join('')}</div>`;
      const filters = `<div class="seg-ctl" role="group" aria-label="Show">${[['all', 'Everyone'], ['visitors', 'Visitors'], ['seekers', 'Job seekers'], ['employers', 'Employers'], ['admins', 'Admins'], ['signins', 'Sign-ins'], ['flagged', 'VPN / proxy']].map(([k, l]) => `<a href="${link('show', k)}" aria-current="${k === show}">${l}</a>`).join('')}</div>`;
      const who = p => p.accountId ? html`<button type="button" class="linkish" data-acct="${p.accountId}">${p.name}</button>` : html`<b>${p.name}</b>`;
      const roleWord = r => (r === 'caregiver' ? 'job seeker' : r === 'super_admin' ? 'Super Admin' : r || '');
      const flagCell = p => p.flags.length ? html`<span class="badge s-rejected">${p.flags.join(', ')}</span>` : p.checked ? '<span class="badge loc-ok">Not flagged</span>' : '<span class="muted">Not checked</span>';
      const activity = p => p.kind === 'visitor' || p.kind === 'member-visit' ? html`Viewed ${p.path}${p.views > 1 ? ` (${p.views} views)` : ''}` : (p.event === 'register' ? 'Registered' : 'Signed in');
      main.innerHTML = pageHead('Location map', `Where people last viewed the site and where members last signed in, in the last ${days === 1 ? '24 hours' : days + ' days'}. Locations are approximate (about city level) and come from the internet connection, so a VPN or mobile network can show another city.`, range) +
        (providerOff ? '<div class="note warn"><b>VPN and proxy checks are off.</b> No IP intelligence provider is chosen, so no address has been checked yet. A Super Admin can turn checks on by setting IPINTEL_DRIVER on the server (for example ipapi_is). VPN or proxy use is a signal to look at, never proof of fraud.</div>' : '') +
        `<div class="kpis">${kpi('Visitors', num(d.points.filter(p => p.kind === 'visitor').length), 'Not signed in', 'eye')}${kpi('Members viewing', num(d.points.filter(p => p.kind === 'member-visit').length), 'Signed in while browsing', 'admins')}${kpi('Sign-ins', num(d.points.filter(p => p.kind === 'sign-in' || p.kind === 'admin-sign-in').length), 'Latest per person', 'security')}${kpi('VPN / proxy', num(flagged), unchecked.length ? `${num(unchecked.length)} addresses not checked` : 'All addresses checked', 'globe')}</div>` +
        `<section class="panel">${panelHead('locations', 'Map', `${num(pts.filter(p => p.lat != null && inUsEurope(p)).length)} of ${num(pts.length)} shown on the map (United States and Europe)${pts.some(p => p.lat != null && !inUsEurope(p)) ? `; ${num(pts.filter(p => p.lat != null && !inUsEurope(p)).length)} elsewhere are listed in the table below` : ''}${d.unmapped ? '; some have no location yet' : ''}`, filters)}
          <div class="loc-legend" aria-label="Legend">${Object.values(KIND).map(k => `<span><i style="background:${k.color}"></i>${k.label}</span>`).join('')}<span><i class="ring"></i>VPN / proxy flagged</span></div>
          <div id="loc-map" class="loc-map" role="region" aria-label="Map of latest locations. The table below lists the same people."></div></section>` +
        `<section class="panel">${panelHead('globe', 'Latest location per person', 'Newest first', canEdit('fraud.review') && unchecked.length && !providerOff ? `<button type="button" class="btn main sm" id="loc-check">Check ${Math.min(25, unchecked.length)} addresses for VPN / proxy</button>` : '')}` +
        table(['Who', 'Approx. location', 'IP address', 'VPN / proxy', 'Last activity', 'When', ''], pts.map(p => html`<tr>
          <td>${raw(who(p))} ${raw(typeChip(p))}<br><span class="muted small">${KIND[p.kind].label}</span></td>
          <td>${p.place || 'Unknown'}${p.precision === 'city centre' ? raw(' <span class="muted small">(city centre)</span>') : ''}</td>
          <td><span class="code-ip">${p.ip || ''}</span></td><td>${raw(flagCell(p))}</td><td>${activity(p)}</td><td>${dateTime(p.at)}</td>
          <td>${p.ip && canEdit('fraud.review') && !providerOff ? raw(html`<button type="button" class="btn line sm" data-check="${p.ip}">${p.checked ? 'Check again' : 'Check'}</button>`) : ''}</td></tr>`)) + '</section>';

      // Map: one marker per person; flagged addresses get a dark ring. Popups repeat the table row.
      const map = L.map('loc-map', { scrollWheelZoom: false, zoomSnap: 0.1 }).setView([42, -45], 3);
      wheelZoom(map);
      simpleBase(map);
      const bounds = [];
      // People in the same city share a point: fan them out a little so each can be clicked.
      const seen = new Map();
      for (const p of pts.filter(x => x.lat != null)) {
        const key = p.lat.toFixed(2) + ',' + p.lng.toFixed(2), n = seen.get(key) || 0; seen.set(key, n + 1);
        const a = n * 2.399, r = n ? 0.012 * Math.sqrt(n) : 0;
        const ll = [p.lat + r * Math.sin(a), p.lng + r * Math.cos(a)];
        bounds.push(ll);
        L.circleMarker(ll, { radius: 8, color: p.flags.length ? '#b42318' : '#fff', weight: p.flags.length ? 4 : 2, fillColor: KIND[p.kind].color, fillOpacity: 0.95 })
          .bindPopup(html`<b>${p.name}</b> ${raw(typeChip(p))}<br>${KIND[p.kind].label}<br>Location: ${p.place || 'Unknown place'}<br>IP: <span class="code-ip">${p.ip || ''}</span><br>VPN / proxy: ${raw(p.flags.length ? `<b class="flag-hit">${esc(p.flags.join(', '))}</b>` : p.checked ? '<span class="flag-ok">Not flagged</span>' : 'Not checked yet')}<br>${activity(p)}<br>${dateTime(p.at)}`)
          .addTo(map);
      }
      // Measure again once the page has laid out, or Leaflet draws only part of the tiles.
      // Always America and Europe, wherever people are: a sign-in from elsewhere is still in the table and on the map.
      const fit = () => { openOnAmericaEurope(map, bounds, 9, true); lockToUsEurope(map); };
      fit(); requestAnimationFrame(fit); setTimeout(fit, 300);

      // Unchecked addresses are checked as the map opens (25 at a time, each address once per session), so the
      // VPN / proxy column fills in without a button. A provider error leaves them unchecked, not flagged.
      const autoIps = providerOff || !canEdit('fraud.review') ? [] : unchecked.filter(ip => !AUTO_CHECKED.has(ip)).slice(0, 25);
      if (autoIps.length) {
        autoIps.forEach(ip => AUTO_CHECKED.add(ip));
        api.post('/api/admin/locations/check', { ips: autoIps }).then(r => { if (Object.values(r.results).some(x => x.checked) && location.hash.startsWith('#locations')) route(); }).catch(() => {});
      }
      const check = async ips => {
        const r = await api.post('/api/admin/locations/check', { ips });
        const hits = Object.values(r.results).filter(x => x.flags.length).length;
        toast(`Checked ${Object.keys(r.results).length} address${Object.keys(r.results).length === 1 ? '' : 'es'}: ${hits} flagged.`);
        route();
      };
      wire({ ...openAccount, '#loc-check': b => act(b, () => check(unchecked.slice(0, 25))), '[data-check]': b => act(b, () => check([b.dataset.check])) });
    },

    async collector(q) {
      // "Start collection now": asks GitHub to start the collector (GitHub Actions). Super Admin only; shown only
      // when the server has a GitHub token, so it is never a button that does nothing.
      const runPanel = d => {
        const sup = admin.role === 'super_admin';
        const action = sup && d.canStartRun ? '<button type="button" class="btn main sm" id="cr-start">Collect all jobs now</button>' : '';
        const note = !d.canStartRun && sup ? 'The "Collect all jobs now" button appears here once GITHUB_DISPATCH_TOKEN (a GitHub token for this repository with "Actions: Read and write") is added in Vercel and the site is redeployed. Until then all jobs are collected every hour.'
          : !sup ? 'Only a Super Admin can start a run from here.' : 'Collects from every job source now (company job boards, USAJOBS, Jooble, Bandana...), for up to 15 minutes. Jooble and Bandana keep their daily free limits; a source that keeps failing waits for its retry time.';
        return html`<section class="panel" id="cr-panel">${raw(panelHead('clock', 'Collection runs', 'The collector runs on GitHub Actions every hour.', action))}<p class="hint" id="cr-status">${d.canStartRun ? 'Checking the latest run...' : ''}</p><p class="hint">${note}</p></section>`;
      };
      const wireRunPanel = d => {
        const out = $('#cr-status'); if (!out || !d.canStartRun) return;
        const show = async () => {
          const st = await api.get('/api/admin/collector/run-status').catch(() => null);
          const r = st?.run;
          out.textContent = !st ? 'Could not check the latest run.' : st.error ? st.error : !r ? 'No runs yet.'
            : r.status === 'completed' ? `Latest run: ${r.conclusion === 'success' ? 'finished' : r.conclusion || 'finished'} (${dateTime(r.updated_at)}${r.event === 'workflow_dispatch' ? ', started by hand' : ''}).`
            : `A run is ${r.status === 'in_progress' ? 'in progress' : 'waiting to start'} (started ${dateTime(r.started_at)}).`;
          const btn = $('#cr-start'); if (btn) btn.disabled = !!r && r.status !== 'completed';
        };
        show();
        $('#cr-start')?.addEventListener('click', e => act(e.currentTarget, async () => {
          await api.post('/api/admin/collector/start-run');
          toast('Collection run started. It takes up to 15 minutes; refresh this page to see new listings.');
          setTimeout(show, 4000);
        }));
      };

      const tab = ['overview', 'sources', 'companies', 'listings', 'runs', 'duplicates', 'categories', 'settings'].includes(q.get('tab')) ? q.get('tab') : 'overview';
      const d = await api.get('/api/admin/collector');
      const s = d.stats, when = x => (x ? dateTime(x) : 'Not yet');
      const tabs = [['overview', 'Overview'], ['sources', `Sources (${d.sources.length - personSources(d).length})`], ['companies', `Companies${d.companies ? ` (${d.companies.total})` : ''}`], ['listings', 'Imported listings'], ['runs', 'Runs and errors'], ['duplicates', 'Duplicates'], ['categories', 'Categories'], ['settings', 'Settings']];
      const head = pageHead('Job collection', 'External job listings collected from public job-board APIs and feeds, next to direct employer jobs.', d.settings.enabled ? '<span class="pill-live"><span class="dot"></span>Collection on</span>' : '<span class="pill gray">Collection paused</span>') +
        `<nav class="tabs" aria-label="Job collection">${tabs.map(([k, l]) => `<a href="#collector?tab=${k}" aria-current="${k === tab ? 'page' : 'false'}">${esc(l)}</a>`).join('')}</nav>`;
      const runLabel = r => (r ? html`${raw(badge(r.status === 'success' ? 'accepted' : r.status === 'failed' ? 'rejected' : 'under_review', r.status))} <small class="muted">${dateTime(r.started_at)}</small>` : 'Never run');
      // The extension is connected and running when its upload key sent jobs in the last 2 hours.
      const extRunning = x => !!(x.enabled && x.upload_key?.last_used_at && Date.now() - new Date(x.upload_key.last_used_at) < 2 * 3600e3);
      const sourceRow = x => html`<tr><td><b>${x.name}</b><br><small class="muted">${x.kind.replace('_', ' ')} · ${x.identifier}</small></td><td>${x.enabled ? raw(badge('accepted', 'On')) : raw(badge('draft', 'Off'))}${x.requires_review ? raw(' <span class="pill amber">Review all</span>') : ''}</td>
        <td class="num">${num(x.active_jobs)}</td><td class="num">${num(x.held_jobs)}</td><td>${raw(runLabel(x.last_run))}${x.consecutive_failures ? raw(html`<br><small class="muted">${x.consecutive_failures} failures in a row, next try ${dateTime(x.next_run_at)}</small>`) : ''}</td>
        <td><button type="button" class="btn line sm" data-edit="${x.id}">Edit</button> ${x.kind === 'extension'
          ? raw((extRunning(x) ? html`${raw(badge('accepted', 'Running'))} ` : '') + (canEdit('collector.manage') ? html`<button type="button" class="btn ${extRunning(x) ? 'line' : 'main'} sm" data-ext-connect="${x.id}">${extRunning(x) ? 'Reconnect' : 'Connect the extension'}</button>` : '') + (admin.role === 'super_admin' ? html` <button type="button" class="btn line sm" data-ukey="${x.id}" data-name="${x.name}">${x.upload_key ? 'New upload key' : 'Make upload key'}</button>` : '')
            + html`<br><small class="muted">${x.upload_key ? `Upload key …${x.upload_key.key_hint}, ${x.upload_key.last_used_at ? `last used ${dateTime(x.upload_key.last_used_at)}` : 'not used yet'}` : 'No upload key yet'}</small>`)
          : x.enabled ? raw(html`<button type="button" class="btn line sm" data-run="${x.id}" data-feed="${x.kind === 'xml_feed' ? '1' : ''}">${x.kind === 'xml_feed' ? 'Fetch now' : 'Run next'}</button>`) : ''}</td></tr>`;
      const missingRow = id => html`<tr><td><b>${EXTS[id].source}</b><br><small class="muted">extension · ${id}</small></td><td>${raw(badge('draft', 'Not added'))}</td>
        <td class="num">0</td><td class="num">0</td><td>Never run</td><td><button type="button" class="btn main sm" data-ext-add="${id}">Connect the extension</button></td></tr>`;

      // Care jobs from the CareJobs.Now feed: fetched by this server once a day, or now with the button.
      const careFeedPanel = cf => {
        if (!cf?.installed) return '<section class="panel"><p class="muted">The CareJobs.Now feed is not set up yet: run the database migrations.</p></section>';
        const last = cf.lastRun, ok = cf.lastSuccessfulRun;
        const status = cf.running ? '<span class="pill amber">Fetching now...</span>' : last ? badge(last.status === 'success' ? 'accepted' : last.status === 'failed' ? 'rejected' : 'under_review', last.status) : '';
        return html`<section class="panel" id="carejobs">${raw(panelHead('collector', 'Care jobs feed (CareJobs.Now)', 'Caregiver, Home Health Aide, CNA, Personal Care Assistant, Direct Support Professional, Nursing Assistant, Housekeeper and Companion Caregiver jobs from the free CareJobs.Now XML feed. Read automatically once a day; listings no longer in the feed are closed.',
            html`<button type="button" class="btn main sm" id="cj-fetch" title="Starts a collection run of every job source now, and fetches this care jobs feed" ${cf.running ? raw('disabled') : ''}>${cf.running ? 'Fetching...' : 'Fetch Jobs Now'}</button>`))}
          <div class="kpis">${raw(kpi('Last successful fetch', cf.lastSuccessAt ? dateTime(cf.lastSuccessAt) : 'Not yet', cf.feedBuiltAt ? `Feed file built ${dateTime(cf.feedBuiltAt)}` : 'Feed rebuilt each morning (US time)', 'clock'))}
            ${raw(kpi('Imported in that fetch', ok ? num(ok.created + ok.updated) : '0', ok ? `${num(ok.created)} new, ${num(ok.updated)} updated, ${num(ok.unchanged)} unchanged, ${num(ok.closed)} closed` : 'No successful fetch yet', 'collector'))}
            ${raw(kpi('Open care jobs', num(cf.openJobs), 'Shown in Care Jobs on the site', 'jobs'))}</div>
          <p>Last run: ${raw(status)} ${last ? raw(html`<small class="muted">${last.trigger === 'manual' ? 'by an admin' : 'scheduled'} · ${dateTime(last.startedAt)}${last.finishedAt ? ` to ${dateTime(last.finishedAt)}` : ''}</small>`) : 'never'}</p>
          ${last?.message ? raw(html`<p class="muted small">${last.message}</p>`) : ''}${cf.lastError && last?.status !== 'success' ? raw(html`<p class="err">${cf.lastError}</p>`) : ''}
          ${raw(table(['Care job type', 'Open jobs'], cf.byType.map(t => html`<tr><td>${t.name}</td><td class="num">${num(t.count)}</td></tr>`)))}
          <p class="hint">Rules from carejobs.now/job-feed: every listing links to the page the feed gives, pay is shown as stated with CareJobs.Now named as its source, the file is read about once a day and is never passed on. A fetch reads about 1 GB and takes one to three minutes; when the file has not changed since the last fetch, nothing is downloaded.</p></section>`;
      };

      if (tab === 'overview') {
        const cf = await api.get('/api/admin/collector/carejobs').catch(() => null);
        const exts = d.sources.filter(x => x.kind === 'extension' && !x.config?.person);
        const extPanel = exts.length || missingExts(d).length ? `<section class="panel" id="ext-panel">${panelHead('collector', 'Browser extensions', 'Collect jobs on Bandana and Adzuna in your browser and save them in SkiledJob\'s job database (Employer project), held for review.')}` +
          table(['Source', 'Status', 'Connection', 'Extension in this browser', ''], exts.map(x => html`<tr><td><b>${x.name}</b><br><small class="muted">${num(x.active_jobs)} live, ${num(x.held_jobs)} held</small></td>
            <td>${x.enabled ? raw(badge('accepted', 'On')) : raw(badge('draft', 'Off'))}${x.terms_note ? '' : raw(' <small class="muted">needs a permission note</small>')}</td>
            <td>${x.upload_key ? (x.upload_key.last_used_at ? `Connected · last upload or check ${dateTime(x.upload_key.last_used_at)}` : 'Key made, not used yet') : 'Not connected'}</td>
            <td class="ext-here" data-ext="${x.identifier}">${extState(extOf(x))}</td>
            <td>${canEdit('collector.manage') ? raw(html`<button type="button" class="btn main sm" data-ext-connect="${x.id}">Connect the extension</button>`) : ''}</td></tr>`).concat(missingExts(d).map(id => html`<tr><td><b>${EXTS[id].source}</b></td><td>${raw(badge('draft', 'Not added'))}</td><td>Not connected</td>
            <td class="ext-here" data-ext="${id}">${extState(EXTS[id])}</td><td><button type="button" class="btn main sm" data-ext-add="${id}">Connect the extension</button></td></tr>`))) + '</section>' : '';
        const im = d.imported;
        const importedPanel = im?.boards ? html`<section class="panel">${raw(panelHead('collector', 'Company job boards from the job database file', `${num(im.boards)} companies' public Greenhouse, Lever and Ashby boards. Each is read every 3 days through its public API; only Special Jobs are kept.`))}
          <p>${num(im.active_jobs)} live jobs, ${num(im.held_jobs)} held for review · ${num(im.collected)} of ${num(im.boards)} boards read by the collector so far${im.failing ? ` · ${num(im.failing)} failing (they wait longer each time)` : ''}.</p>
          <p class="hint">They are not listed under Sources one by one. Greenhouse and Lever boards are under Companies.</p></section>` : '';
        main.innerHTML = head + careFeedPanel(cf) + extPanel + peoplePanel(d) + importedPanel + runPanel(d) + `<div class="kpis">${kpi('Direct employer jobs', num(s.direct), 'Apply on SkiledJob', 'jobs')}${kpi('External listings', num(s.active), 'Apply on the company site', 'collector')}${kpi('Held for review', num(s.held), `${num(s.suspicious)} with warning signs`, 'eye', '#collector?tab=listings&filter=held')}${kpi('Closed or expired', num(s.expired), `${num(s.errors_7d)} errors in 7 days`, 'clock', '#collector?tab=runs')}</div>` +
          `<section class="panel">${panelHead('collector', 'Sources', 'Each source is collected on its own schedule. Failing sources wait longer each time (up to 7 days).', '<a class="btn main sm" href="#collector?tab=sources">Manage sources</a>')}${table(['Source', 'Status', 'Active', 'Held', 'Last run', ''], d.sources.filter(x => !x.config?.person).map(sourceRow))}</section>` +
          `<section class="panel">${panelHead('globe', 'Jobs by provider', 'Open listings per source type, and the last successful sync of any source of that type.')}${table(['Provider', 'Sources (on)', 'Open listings', 'All listings', 'Last successful sync', 'Failing'], (d.providers || []).map(p => html`<tr><td><b>${KIND_LABEL[p.kind] || p.kind}</b></td><td class="num">${p.sources} (${p.enabled})</td><td class="num">${num(p.active_jobs)}</td><td class="num">${num(p.all_jobs)}</td><td>${when(p.last_success_at)}</td><td>${p.failing ? raw(badge('rejected', `${p.failing} failing`)) : raw(badge('accepted', 'OK'))}</td></tr>`))}</section>` +
          `<div class="grid-2 even"><section class="panel">${panelHead('dashboard', 'Listings by category')}${barList(d.categories.filter(c => c.jobs), c => c.name, c => c.jobs)}</section>` +
          `<section class="panel">${panelHead('clock', 'Search API usage', 'Requests per day (daily limits are shared)')}${table(['Day', 'API', 'Requests'], d.apiUsage.map(u => html`<tr><td>${date(u.day)}</td><td>${u.api}</td><td class="num">${u.requests}</td></tr>`))}</section></div>` +
          html`<p class="hint">The collector runs on a schedule (GitHub Actions, every hour). "Run next" puts a source first in line for the next run. Settings: moderation ${d.settings.moderation}, ${d.settings.verify_batch} links checked per run, listings closed after ${d.settings.stale_days} days unseen.</p>`;
        wireRunPanel(d);
        wirePeople(d);
      } else if (tab === 'sources') {
        main.innerHTML = head + peoplePanel(d) + `<section class="panel">${panelHead('collector', 'Sources', 'Only public job-board APIs, published feeds and licensed APIs. No scraping, logins or paywalls.', '<button type="button" class="btn main sm" id="c-add">Add a source</button>')}${table(['Source', 'Status', 'Active', 'Held', 'Last run', ''], [...missingExts(d).map(missingRow), ...d.sources.filter(x => !x.config?.person).map(sourceRow)])}</section>`;
        wirePeople(d);
        $('#c-add').addEventListener('click', () => sourceDlg(d));
      } else if (tab === 'companies') {
        const page = Number(q.get('page')) || 1, p = new URLSearchParams({ page });
        for (const k of ['q', 'type', 'status']) if (q.get(k)) p.set(k, q.get(k));
        const r = await api.get(`/api/admin/collector/companies?${p}`);
        const o = (k, v, l) => raw(html`<option value="${v}" ${(q.get(k) || '') === v ? raw('selected') : ''}>${l}</option>`);
        const board = (kind, id, on) => id ? html`<a href="${kind === 'greenhouse' ? `https://job-boards.greenhouse.io/${id}` : `https://jobs.lever.co/${id}`}" target="_blank" rel="noopener noreferrer">${kind === 'greenhouse' ? 'Greenhouse' : 'Lever'}: ${id}</a>${on === false ? ' (off)' : ''}` : '';
        const chk = { valid: ['accepted', 'Valid'], not_found: ['rejected', 'Board gone'], error: ['under_review', 'Check failed'], pending: ['draft', 'Waiting for check'] };
        main.innerHTML = head + html`<section class="panel">${raw(panelHead('collector', 'Company registry', 'Greenhouse and Lever job boards. The collector also finds boards on its own: from application links in collected listings, and from employer names (accepted only when the board carries the same company name). Every board is validated through its public API and re-checked weekly.', '<button type="button" class="btn main sm" id="co-add">Add a company</button>'))}
          <p class="muted">Discovery has tried ${num(r.checks?.tried || 0)} board names and found ${num(r.checks?.found || 0)}${r.checks?.last ? `; last check ${dateTime(r.checks.last)}` : ''}. ${d.settings.discovery === false ? 'Automatic discovery is off (Settings).' : `Up to ${d.settings.discovery_checks ?? 40} checks per collector run.`}</p>
          <form class="filters-row" id="cof"><label>Search<input class="field" name="q" value="${q.get('q') || ''}" placeholder="Company or board name"></label>
          <label>Added<select class="field" name="type">${o('type', '', 'Any way')}${o('type', 'manual', 'By an admin')}${o('type', 'discovered', 'Found automatically')}</select></label>
          <label>Status<select class="field" name="status">${o('status', '', 'Any')}${o('status', 'active', 'Collected')}${o('status', 'off', 'Removed / off')}${o('status', 'valid', 'Valid board')}${o('status', 'not_found', 'Board gone')}${o('status', 'pending', 'Waiting for check')}${o('status', 'error', 'Check failed')}</select></label><button class="btn line sm">Show</button></form>
          <p class="count">${num(r.total)} companies</p></section>` +
          table(['Company', 'Job boards', 'Added', 'Check', 'Open jobs', ''], r.results.map(c => html`<tr><td><b>${c.company_name}</b>${c.website ? raw(html`<br><a class="small" href="${c.website}" target="_blank" rel="noopener noreferrer">${c.website.replace(/^https?:\/\//, '')}</a>`) : ''}</td>
            <td>${raw([board('greenhouse', c.greenhouse_board_token, c.greenhouse_enabled), board('lever', c.lever_site_identifier, c.lever_enabled)].filter(Boolean).join('<br>'))}</td>
            <td>${c.source_type === 'discovered' ? 'Found automatically' : 'By an admin'}<br><small class="muted">${c.discovered_from || ''} ${date(c.created_at)}</small></td>
            <td>${raw(badge(...(chk[c.check_status] || ['draft', c.check_status])))}<br><small class="muted">${c.last_checked_at ? dateTime(c.last_checked_at) : ''}${c.check_note ? ` · ${c.check_note}` : ''}</small></td>
            <td class="num">${num(c.active_jobs)}${c.open_jobs != null ? raw(html`<br><small class="muted">${num(c.open_jobs)} on the board</small>`) : ''}</td>
            <td>${c.is_active ? raw(html`<button type="button" class="btn line sm" data-co-del="${c.id}" data-name="${c.company_name}">Remove</button>`) : raw(html`<button type="button" class="btn line sm" data-co-on="${c.id}">Collect again</button>`)}</td></tr>`)) +
          pager(r.total, page, 100, 'collector', (() => { const n = new URLSearchParams(q); n.set('tab', 'companies'); return n; })());
        $('#cof').addEventListener('submit', e => { e.preventDefault(); const n = new URLSearchParams({ tab: 'companies' }); for (const [k, v] of new FormData(e.target)) if (v) n.set(k, v); go('collector', n); });
        $('#co-add').addEventListener('click', () => openDlg(html`<form novalidate><h2>Add a company</h2>
          <p class="sub">Enter the company's Greenhouse board token or Lever site name: the part after boards.greenhouse.io/ or jobs.lever.co/ (you can paste the whole address). The board is checked through its public API right away. Only onsite US jobs in the job categories, paying up to $25/hour (or not showing pay), are kept.</p>
          <div class="fieldwrap"><label class="lab" for="co-name">Company name</label><input class="field" id="co-name" name="companyName" maxlength="160"></div>
          <div class="grid2"><div class="fieldwrap"><label class="lab" for="co-gh">Greenhouse board</label><input class="field" id="co-gh" name="greenhouse" placeholder="acme"></div>
          <div class="fieldwrap"><label class="lab" for="co-lv">Lever site</label><input class="field" id="co-lv" name="lever" placeholder="acme"></div></div>
          <div class="fieldwrap"><label class="lab" for="co-web">Website (optional)</label><input class="field" id="co-web" name="website" placeholder="https://"></div>
          <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Check and add</button></div></form>`, async f => {
          const v = n => f.elements[n].value.trim() || undefined;
          const res = await api.post('/api/admin/collector/companies', { companyName: f.elements.companyName.value.trim(), greenhouse: v('greenhouse'), lever: v('lever'), website: v('website') });
          toast(res.company.check_status === 'valid' ? `Added. ${num(res.company.open_jobs || 0)} jobs on the board; they are collected at the next run.` : 'Added. The board could not be reached just now; the collector checks it again at the next run.');
          route();
        }));
        wire({
          '[data-co-del]': b => { if (confirm(`Remove ${b.dataset.name}? Its job boards stop being collected and its open listings close. You can collect it again later.`)) act(b, async () => { const r2 = await api.del(`/api/admin/collector/companies/${b.dataset.coDel}`); toast(`Removed. ${r2.closed} open listings closed.`); route(); }); },
          '[data-co-on]': b => act(b, async () => { await api.post(`/api/admin/collector/companies/${b.dataset.coOn}/activate`); toast('It is collected again at the next run.'); route(); }),
        });
      } else if (tab === 'listings') {
        const filter = q.get('filter') || 'held', page = Number(q.get('page')) || 1;
        const p = new URLSearchParams({ filter, page }); if (q.get('source')) p.set('source', q.get('source')); if (q.get('q')) p.set('q', q.get('q'));
        const r = await api.get(`/api/admin/collector/jobs?${p}`);
        const F = [['held', 'Held for review'], ['suspicious', 'Warning signs'], ['active', 'Active'], ['expired', 'Closed or expired'], ['rejected', 'Rejected'], ['noplace', 'No ZIP yet'], ['all', 'All']];
        main.innerHTML = head + html`<form class="filters-row" id="lf"><label>Show<select class="field" name="filter">${raw(F.map(([k, l]) => html`<option value="${k}" ${k === filter ? raw('selected') : ''}>${l}</option>`).join(''))}</select></label>
          <label>Source<select class="field" name="source"><option value="">All sources</option>${raw(d.sources.map(x => html`<option value="${x.id}" ${String(x.id) === q.get('source') ? raw('selected') : ''}>${x.name}</option>`).join(''))}</select></label>
          <label>Title or company<input class="field" name="q" value="${q.get('q') || ''}"></label><button class="btn line sm">Apply</button></form>` +
          `<p class="muted" id="lf-count">${num(r.total)} listings</p>` +
          // Ticked rows can be approved or rejected together.
          html`<div class="bulk-bar" id="bulk-bar"><label class="check"><input type="checkbox" id="bulk-all"> Select all on this page</label>
            <span class="muted" id="bulk-n">0 selected</span>
            ${r.total > r.results.length ? raw(html`<button type="button" class="btn line sm" id="bulk-every" hidden>Select all ${num(Math.min(r.total, 2000))} that match</button>`) : ''}
            <button type="button" class="btn main sm" id="bulk-approve" disabled>Approve selected</button>
            <button type="button" class="btn line sm" id="bulk-reject" disabled>Reject selected</button></div>` +
          table(['', 'Listing', 'Source', 'Status', 'Seen / checked', ''], r.results.map(j => html`<tr><td class="pick"><input type="checkbox" class="bulk-pick" value="${j.id}" data-status="${j.status}" aria-label="Select ${j.title}"></td><td><b>${j.title}</b><br><small>${j.company_name || ''}${j.city ? ` · ${j.city}, ${j.state}` : ''}</small>${j.needs_place ? raw(html`<br><span class="noplace">No ZIP yet: ${j.listed_city || 'city unknown'}, ${j.listed_state || ''}. ${j.default_zip ? `Default ZIP ${j.default_zip.zip} (${j.default_zip.city}): approving puts it there on the map.` : 'No default ZIP found: choose one when you approve it.'}</span>`) : ''}${j.suspicious_reasons?.length ? raw(html`<ul class="reasons">${raw(j.suspicious_reasons.map(x => html`<li>${x}</li>`).join(''))}</ul>`) : ''}${j.moderation_note ? raw(html`<br><small class="muted">Note: ${j.moderation_note}</small>`) : ''}</td>
            <td>${j.source_name}<br><a href="${j.original_job_url || j.application_url}" target="_blank" rel="noopener noreferrer">Original listing ↗</a></td>
            <td>${raw(badge(j.status === 'published' ? 'accepted' : j.status === 'pending_approval' ? 'under_review' : 'rejected', STATUS[j.status] || j.status))}<br><small class="muted">${j.verification_status}${j.verification_note ? `: ${j.verification_note}` : ''}</small></td>
            <td><small>Seen ${j.last_seen_at ? date(j.last_seen_at) : '-'}<br>Checked ${j.last_verified_at ? date(j.last_verified_at) : '-'}</small></td>
            <td>${raw([j.status === 'pending_approval' && html`<button type="button" class="btn main sm" data-mod="approve" data-id="${j.id}" data-city="${j.needs_place ? j.listed_city || '' : ''}" data-state="${j.needs_place ? j.listed_state || '' : ''}" data-noplace="${j.needs_place ? '1' : ''}">${j.needs_place ? 'Choose ZIP and approve' : 'Approve'}</button>`, j.status !== 'rejected' && html`<button type="button" class="btn line sm" data-mod="reject" data-id="${j.id}">Reject</button>`, j.status === 'published' && html`<button type="button" class="btn line sm" data-mod="expire" data-id="${j.id}">Close</button>`, ['rejected', 'expired'].includes(j.status) && html`<button type="button" class="btn line sm" data-mod="restore" data-id="${j.id}" data-city="${j.needs_place ? j.listed_city || '' : ''}" data-state="${j.needs_place ? j.listed_state || '' : ''}" data-noplace="${j.needs_place ? '1' : ''}">Restore</button>`].filter(Boolean).join(' '))}</td></tr>`)) +
          pager(r.total, page, 100, 'collector', (() => { const n = new URLSearchParams(q); n.set('tab', 'listings'); return n; })());
        // When every row on this page has been approved or rejected, load the listings still waiting (they move up
        // into this page), or the last page that still has listings. Before, the table just stayed empty.
        let reloading = false;
        const refill = () => {
          if (reloading) return; reloading = true;
          const left = parseInt($('#lf-count')?.textContent.replace(/\D/g, ''), 10) || 0;
          const n = new URLSearchParams(q); n.set('tab', 'listings');
          const target = Math.min(page, Math.max(1, Math.ceil(left / 100)));
          if (target > 1) n.set('page', target); else n.delete('page');
          const hash = `#collector?${n}`;
          if (location.hash === hash) route(); else location.hash = hash;
        };
        $('#lf').addEventListener('submit', e => { e.preventDefault(); const n = new URLSearchParams({ tab: 'listings' }); for (const [k, v] of new FormData(e.target)) if (v) n.set(k, v); go('collector', n); });
        // Bulk approve / reject.
        const picks = () => $$('.bulk-pick:checked');
        // "Select all that match": every listing in this view (all pages, up to 2,000), found again by the server.
        let every = false;
        const everyN = Math.min(r.total, 2000);
        const syncBulk = () => {
          const sel = picks(), all = $$('.bulk-pick');
          if (every && sel.length < all.length) every = false;
          $('#bulk-n').textContent = every ? `All ${num(everyN)} that match selected` : `${sel.length} selected`;
          $('#bulk-approve').disabled = !every && !sel.some(x => x.dataset.status === 'pending_approval');
          $('#bulk-reject').disabled = !every && !sel.some(x => x.dataset.status !== 'rejected');
          $('#bulk-all').checked = all.length > 0 && sel.length === all.length;
          $('#bulk-all').indeterminate = sel.length > 0 && sel.length < all.length;
          const eb = $('#bulk-every');
          if (eb) { eb.hidden = !(all.length && sel.length === all.length); eb.textContent = every ? 'Only this page' : `Select all ${num(everyN)} that match`; }
        };
        $('#bulk-all').addEventListener('change', e => { $$('.bulk-pick').forEach(x => { x.checked = e.target.checked; }); syncBulk(); });
        $('#bulk-every')?.addEventListener('click', () => { every = !every; syncBulk(); });
        $$('.bulk-pick').forEach(x => x.addEventListener('change', syncBulk));
        const bulk = async (action, note) => {
          if (every) {
            const match = { filter, ...(q.get('source') ? { source: q.get('source') } : {}), ...(q.get('q') ? { q: q.get('q') } : {}) };
            const r2 = await api.post('/api/admin/collector/jobs/moderate-many', { match, action, ...(note ? { note } : {}) });
            toast(`${num(r2.changed)} ${action === 'approve' ? 'approved and published' : 'rejected'}${r2.placed ? ` (${num(r2.placed)} placed at their default ZIP)` : ''}${r2.skipped ? `, ${num(r2.skipped)} skipped (not waiting for approval, or no default ZIP found: approve those one at a time)` : ''}.`);
            every = false; route();
            return;
          }
          const ids = picks().map(x => x.value);
          const r2 = await api.post('/api/admin/collector/jobs/moderate-many', { ids, action, ...(note ? { note } : {}) });
          toast(`${num(r2.changed)} ${action === 'approve' ? 'approved and published' : 'rejected'}${r2.placed ? ` (${num(r2.placed)} placed at their default ZIP)` : ''}${r2.skipped ? `, ${num(r2.skipped)} skipped (not waiting for approval, or no default ZIP found: approve those one at a time)` : ''}.`);
          // Update the ticked rows right away, like the one-at-a-time buttons (no need to reload the whole page).
          // A row leaves the list when it no longer matches the filter shown.
          const changed = new Set(r2.ids || []), label = action === 'approve' ? 'Approved and published' : 'Rejected';
          const leaves = filter !== 'all' && !(filter === 'rejected' && action === 'reject') && !(filter === 'active' && action === 'approve');
          $$('.bulk-pick').forEach(x => {
            if (!changed.has(x.value)) return;
            x.checked = false; x.disabled = true; x.dataset.status = action === 'approve' ? 'published' : 'rejected';
            markDone(x.closest('tr'), label, { remove: leaves, countEl: $('#lf-count'), onEmpty: refill });
          });
          syncBulk();
        };
        $('#bulk-approve').addEventListener('click', e => { if (every && !confirm(`Approve and publish all ${num(everyN)} listings that match? Listings without a ZIP go to their city's default ZIP; those without one are skipped.`)) return; act(e.currentTarget, () => bulk('approve')); });
        $('#bulk-reject').addEventListener('click', () => reasonDlg(`Reject ${every ? num(everyN) : picks().length} listings`, 'Reason (kept in the audit log)', note => bulk('reject', note)));
        syncBulk();
        wire({ '[data-mod]': b => {
          const DONE = { approve: 'Approved and published', reject: 'Rejected', expire: 'Closed', restore: 'Restored' };
          const waiting = ['held', 'suspicious'].includes(filter), row = b.closest('tr');
          const run = (note, zip, alsoZips = []) => api.post(`/api/admin/collector/jobs/${b.dataset.id}/moderate`, { action: b.dataset.mod, ...(note ? { note } : {}), ...(zip ? { zip } : {}), ...(alsoZips.length ? { alsoZips } : {}) })
            .then(() => { toast(`${DONE[b.dataset.mod] || 'Saved'}${zip ? ` with ZIP ${[zip, ...alsoZips].join(', ')}` : ''}.`); markDone(row, DONE[b.dataset.mod] || 'Saved', { remove: waiting || filter !== 'all', countEl: $('#lf-count'), onEmpty: refill }); });
          if ((b.dataset.mod === 'approve' || b.dataset.mod === 'restore') && b.dataset.noplace) {
            // No ZIP was found for the listing's city: choose one (suggestions from the same state), then it goes live on the map.
            const { city, state } = b.dataset;
            openDlg(html`<form novalidate><h2>Choose the ZIP code</h2><p class="sub">The listing says <b>${city || 'no city'}, ${state}</b>, which is not in our ZIP list (it may be a neighbourhood or a township). The city's common ZIP is chosen for you; change it if another fits better. The listing is placed at that ZIP's centre on the map.</p>
              <div id="zs-list" class="zs-list"><p class="muted">Looking for ZIP codes…</p></div>
              <label class="lab" for="zs-zip">ZIP code</label><input class="field" id="zs-zip" name="zip" inputmode="numeric" maxlength="29" placeholder="5 digits; more than one: 07719, 07727" autocomplete="off">
              <p class="hint">Click more than one suggestion to show the listing at each ZIP (for a town with two common ZIP codes).</p>
              <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">${b.dataset.mod === 'restore' ? 'Restore' : 'Approve'} and put on the map</button></div></form>`,
            async f => {
              const zips = [...new Set(f.elements.zip.value.split(/[\s,]+/).filter(Boolean))];
              if (!zips.length || zips.length > 5 || zips.some(x => !/^\d{5}$/.test(x))) throw new ApiError(400, 'Enter 5-digit ZIP codes (up to 5), separated by commas.', { zip: 'Enter 5-digit ZIP codes.' });
              await run(undefined, zips[0], zips.slice(1));
            });
            api.get(`/api/admin/collector/zip-suggest?${new URLSearchParams({ city: city || '', state: state || '' })}`).then(z => {
              const box = $('#zs-list'); if (!box) return;
              box.innerHTML = z.results.length ? html`<p class="lab">Suggestions in ${state}</p><div class="zs-chips">${z.results.map(x => raw(html`<button type="button" class="btn line sm" data-zip="${x.zip}">${x.zip} · ${x.city}${x.default ? ' (default)' : x.main ? ' (common ZIP)' : ''}</button>`))}</div>`
                : html`<p class="muted">No close match in ${state}. Look up the ZIP for ${city}, ${state} and type it below.</p>`;
              // Clicking a suggestion adds it or takes it away; the box lists the chosen ZIPs, the first is the main one.
              const typed = () => $('#zs-zip').value.split(/[\s,]+/).filter(Boolean);
              const show = () => { const t = typed(); $$('[data-zip]', box).forEach(o => o.classList.toggle('main', t.includes(o.dataset.zip))); };
              const pick = c => { const t = typed(), z = c.dataset.zip; $('#zs-zip').value = (t.includes(z) ? t.filter(x => x !== z) : [...t, z]).slice(0, 5).join(', '); show(); };
              $$('[data-zip]', box).forEach(c => c.addEventListener('click', () => pick(c)));
              $('#zs-zip').addEventListener('input', show);
              // Default: the place's own ZIP when it was found; otherwise every common ZIP suggested (up to two towns).
              const chips = $$('[data-zip]', box);
              if (chips.length && !$('#zs-zip').value) {
                const common = z.results.filter(x => x.main);
                const start = z.results[0]?.default ? [z.results[0]] : common.length > 1 ? common.slice(0, 2) : [z.results[0]];
                $('#zs-zip').value = start.map(x => x.zip).join(', '); show();
              }
            }).catch(() => { const box = $('#zs-list'); if (box) box.innerHTML = ''; });
          } else if (b.dataset.mod === 'approve' || b.dataset.mod === 'restore') act(b, () => run());
          else reasonDlg(b.dataset.mod === 'reject' ? 'Reject this listing' : 'Close this listing', 'Reason (kept in the audit log)', run);
        } });
      } else if (tab === 'runs') {
        const [runs, errs] = await Promise.all([api.get('/api/admin/collector/runs'), api.get('/api/admin/collector/errors')]);
        main.innerHTML = head + `<section class="panel">${panelHead('clock', 'Run history')}${table(['Started', 'Source', 'Type', 'Status', 'Fetched', 'New', 'Updated', 'Held', 'Closed', 'Errors', 'Time'], runs.results.map(r => html`<tr><td>${dateTime(r.started_at)}</td><td>${r.source_name || 'All'}</td><td>${r.kind}</td><td>${raw(badge(r.status === 'success' ? 'accepted' : r.status === 'failed' ? 'rejected' : 'under_review', r.status))}${r.message ? raw(html`<br><small class="muted">${r.message}</small>`) : ''}</td><td class="num">${r.fetched}</td><td class="num">${r.created}</td><td class="num">${r.updated}</td><td class="num">${r.held}</td><td class="num">${r.closed}</td><td class="num">${r.errors}</td><td class="num">${r.seconds ?? ''}s</td></tr>`))}</section>` +
          `<section class="panel">${panelHead('fraud', 'Errors and failed tasks')}${table(['When', 'Source', 'Stage', 'Message'], errs.results.map(e => html`<tr><td>${dateTime(e.created_at)}</td><td>${e.source_name || ''}</td><td>${e.stage || ''}</td><td class="small">${e.message}</td></tr>`))}</section>`;
      } else if (tab === 'duplicates') {
        const r = await api.get('/api/admin/collector/duplicates');
        main.innerHTML = head + `<section class="panel">${panelHead('check', 'Duplicates skipped', 'A listing that matched one already on the board was not added again.')}${table(['When', 'From source', 'Skipped listing', 'Kept listing', 'Rule', 'Similarity'], r.results.map(x => html`<tr><td>${dateTime(x.detected_at)}</td><td>${x.source_name}</td><td>${x.title || x.external_identifier || ''}</td><td>${x.kept_title}<br><small class="muted">${x.kept_company || ''} · ${x.kept_source || 'Direct employer'}</small></td><td>${(x.rule || '').replaceAll('_', ' ')}</td><td class="num">${x.similarity != null ? Math.round(x.similarity * 100) + '%' : ''}</td></tr>`))}</section>`;
      } else if (tab === 'categories') {
        main.innerHTML = head + `<section class="panel">${panelHead('dashboard', 'Job categories', 'Listings are sorted by title and description keywords. Keywords in the title count most.', '<button type="button" class="btn main sm" id="cat-add">Add a category</button>')}${table(['Category', 'Keywords', 'Jobs', 'Shown', ''], d.categories.map(c => html`<tr><td><b>${c.name}</b><br><small class="muted">${c.slug}</small></td><td class="small">${c.keywords.join(', ')}</td><td class="num">${num(c.jobs)}</td><td>${c.enabled ? 'Yes' : 'No'}</td><td><button type="button" class="btn line sm" data-cat="${c.slug}">Edit</button></td></tr>`))}</section>`;
        const catDlg = c => openDlg(html`<form novalidate><h2>${c ? `Edit ${c.name}` : 'Add a category'}</h2>
          ${c ? '' : raw('<div class="fieldwrap"><label class="lab" for="ct-slug">Id (lowercase, dashes)</label><input class="field" id="ct-slug" name="slug" maxlength="40"></div>')}
          <div class="fieldwrap"><label class="lab" for="ct-name">Name</label><input class="field" id="ct-name" name="name" maxlength="60" value="${c?.name || ''}"></div>
          <div class="fieldwrap"><label class="lab" for="ct-kw">Keywords (comma-separated)</label><textarea class="field" id="ct-kw" name="keywords" rows="4">${(c?.keywords || []).join(', ')}</textarea></div>
          <div class="grid2"><div class="fieldwrap"><label class="lab" for="ct-sort">Order</label><input class="field" id="ct-sort" name="sort" type="number" min="0" max="1000" value="${c?.sort ?? 100}"></div><label class="check"><input type="checkbox" name="enabled" ${!c || c.enabled ? raw('checked') : ''}> Show in search filters</label></div>
          <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Save</button></div></form>`, async f => {
          const body = { name: f.elements.name.value.trim(), keywords: f.elements.keywords.value.split(',').map(x => x.trim()).filter(Boolean), sort: Number(f.elements.sort.value) || 0, enabled: f.elements.enabled.checked };
          if (c) await api.put(`/api/admin/collector/categories/${c.slug}`, body); else await api.post('/api/admin/collector/categories', { ...body, slug: f.elements.slug.value.trim() });
          toast('Saved.'); route();
        });
        $('#cat-add').addEventListener('click', () => catDlg(null));
        wire({ '[data-cat]': b => catDlg(d.categories.find(c => c.slug === b.dataset.cat)) });
      } else {
        const st = d.settings, sup = admin.role === 'super_admin';
        main.innerHTML = head + html`<form class="panel" id="cs" novalidate>${raw(panelHead('settings', 'Global collection settings', sup ? 'Only a Super Admin can change these.' : 'Only a Super Admin can change these. You can view them.'))}
          <label class="check"><input type="checkbox" name="enabled" ${st.enabled ? raw('checked') : ''} ${sup ? '' : raw('disabled')}> Collect new listings</label>
          <div class="grid2"><div class="fieldwrap"><label class="lab" for="cs-mod">Hold listings for review</label><select class="field" id="cs-mod" name="moderation" ${sup ? '' : raw('disabled')}>${raw([['none', 'Never (publish right away)'], ['suspicious', 'Only listings with warning signs'], ['all', 'Every new listing']].map(([k, l]) => html`<option value="${k}" ${k === st.moderation ? raw('selected') : ''}>${l}</option>`).join(''))}</select></div>
          <div class="fieldwrap"><label class="lab" for="cs-vb">Links checked per run</label><input class="field" id="cs-vb" name="verify_batch" type="number" min="0" max="2000" value="${st.verify_batch}" ${sup ? '' : raw('disabled')}></div>
          <div class="fieldwrap"><label class="lab" for="cs-sd">Close a listing not seen for (days)</label><input class="field" id="cs-sd" name="stale_days" type="number" min="3" max="120" value="${st.stale_days}" ${sup ? '' : raw('disabled')}></div>
          <div class="fieldwrap"><label class="lab" for="cs-ma">Search-API listings expire after (days)</label><input class="field" id="cs-ma" name="max_age_days" type="number" min="7" max="365" value="${st.max_age_days}" ${sup ? '' : raw('disabled')}></div></div>
          <label class="check"><input type="checkbox" name="discovery" ${st.discovery !== false ? raw('checked') : ''} ${sup ? '' : raw('disabled')}> Find Greenhouse and Lever company job boards automatically</label>
          <div class="grid2"><div class="fieldwrap"><label class="lab" for="cs-dc">Board checks per run</label><input class="field" id="cs-dc" name="discovery_checks" type="number" min="0" max="200" value="${st.discovery_checks ?? 40}" ${sup ? '' : raw('disabled')}></div></div>
          <div class="grid2"><div class="fieldwrap"><label class="lab" for="cs-pc">Special Jobs: highest starting pay ($ per hour)</label><input class="field" id="cs-pc" name="special_pay_cap" type="number" min="10" max="200" step="1" value="${st.special_pay_cap ?? 25}" ${sup ? '' : raw('disabled')}><p class="hint">Company-board jobs whose pay starts above this are left out. Jobs without pay are kept. A source can have its own cap.</p></div>
          <div class="fieldwrap"><label class="lab" for="cs-qb">Check quiet company boards every (hours)</label><input class="field" id="cs-qb" name="quiet_board_hours" type="number" min="24" max="720" value="${st.quiet_board_hours ?? 168}" ${sup ? '' : raw('disabled')}><p class="hint">A board with nothing to show waits this long before its next check, so boards with jobs get the time.</p></div></div>
          ${sup ? raw('<button class="btn main">Save settings</button>') : ''}</form>`;
        if (sup) CJB.onSubmit($('#cs'), async f => {
          await api.put('/api/admin/collector/settings', { enabled: f.elements.enabled.checked, moderation: f.elements.moderation.value, verify_batch: Number(f.elements.verify_batch.value), stale_days: Number(f.elements.stale_days.value), max_age_days: Number(f.elements.max_age_days.value), discovery: f.elements.discovery.checked, discovery_checks: Number(f.elements.discovery_checks.value) || 0,
            special_pay_cap: Number(f.elements.special_pay_cap.value) || 25, quiet_board_hours: Number(f.elements.quiet_board_hours.value) || 168 });
          toast('Settings saved.'); route();
        });
      }
      wire({
        '[data-edit]': b => sourceDlg(d, d.sources.find(x => String(x.id) === b.dataset.edit)),
        '[data-ext-add]': b => addExtension(b.dataset.extAdd),
        '[data-ext-connect]': b => connectExtension(d.sources.find(x => String(x.id) === b.dataset.extConnect), d),
        // Upload key for a browser extension: shown once, here only; a new key replaces the old one.
        '[data-ukey]': b => openDlg(html`<form novalidate><h2>Upload key: ${b.dataset.name}</h2>
            <p class="sub">The extension sends jobs with this key. A new key stops the old one working. Only an admin with this page can make one, and it is shown only now.</p>
            <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Make the key</button></div></form>`,
          async f => {
            const k = await api.post(`/api/admin/collector/sources/${b.dataset.ukey}/upload-key`);
            // This dialog closes when the form is done; the key opens in a new one right after.
            setTimeout(() => {
              openDlg(html`<div><h2>Copy the upload key now</h2>
                <p class="sub">Paste it into the extension (dashboard → SkillJob). It is not shown again; if it is lost, make a new one.</p>
                <label class="lab" for="uk-key">Upload key</label><input class="field code-ip" id="uk-key" readonly value="${k.key}">
                <label class="lab" for="uk-end">API endpoint</label><input class="field code-ip" id="uk-end" readonly value="${k.endpoint}">
                <div class="dlg-actions"><button type="button" class="btn line" id="uk-copy">Copy key</button><button type="button" class="btn main" data-close>Done</button></div></div>`);
              $('#uk-copy', dlg).onclick = () => { navigator.clipboard?.writeText(k.key); toast('Key copied.'); };
              $$('[data-close]', dlg).forEach(x => (x.onclick = () => { dlg.close(); route(); }));
            }, 0);
          }),
        '[data-run]': b => act(b, async () => { await api.post(`/api/admin/collector/sources/${b.dataset.run}/run`); toast(b.dataset.feed ? 'Fetching care jobs now. The result shows on the Overview tab.' : 'This source runs first at the next collector run.'); }),
      });
      // "Fetch Jobs Now": starts a collection run of every job source right away (GitHub Actions, the same as
      // "Collect all jobs now") and fetches the CareJobs.Now feed; then refreshes the care panel every 5 seconds.
      const fetchBtn = $('#cj-fetch');
      const poll = async () => {
        if (!$('#carejobs')) return;   // left the page
        const cf = await api.get('/api/admin/collector/carejobs').catch(() => null);
        if (!cf || !$('#carejobs')) return;
        $('#carejobs').outerHTML = careFeedPanel(cf);
        const b = $('#cj-fetch'); if (b) b.addEventListener('click', start);
        if (cf.running) setTimeout(poll, 5000);
        else if (cf.lastRun) toast(cf.lastRun.status === 'success' ? `Care jobs fetched: ${num(cf.lastRun.created)} new, ${num(cf.lastRun.updated)} updated, ${num(cf.lastRun.closed)} closed.` : `Fetch ended: ${cf.lastRun.status}.`);
      };
      async function start(e) {
        await act(e.currentTarget, async () => {
          const [all, care] = await Promise.allSettled([
            api.post('/api/admin/collector/start-run'),
            api.post('/api/admin/collector/carejobs/fetch'),
          ]);
          const why = r => (r.reason && (r.reason.message || r.reason.error)) || 'it could not start';
          const parts = [
            all.status === 'fulfilled' ? 'Collection run of every job source started: new listings appear within about 15 to 35 minutes.' : `Every-source run not started: ${why(all)}`,
            care.status === 'fulfilled' ? 'Care jobs feed: fetching now.' : `Care jobs feed: ${why(care)}`,
          ];
          if (all.status === 'rejected' && care.status === 'rejected') throw new Error(parts.join(' '));
          toast(parts.join(' '));
          if (care.status === 'fulfilled') setTimeout(poll, 3000);
          if (all.status === 'fulfilled') setTimeout(() => $('#cr-status') && route(), 4000);
        });
      }
      if (fetchBtn) fetchBtn.addEventListener('click', start);
      if ($('#carejobs') && $('#cj-fetch')?.disabled && $('#carejobs .pill.amber')) setTimeout(poll, 5000);
      if (Object.values(EXTS).some(v => v.param === q.get('connect'))) autoConnectExtension(d, q.get('connect'));
    },

    async vpn() {
      const { results, yourIp, mode, recentSignIns } = await api.get('/api/admin/vpn-networks');
      const anyMode = mode === 'any';
      main.innerHTML = pageHead('Sign-in networks', 'Choose where admins can sign in from. Job seekers and employers are not affected.') +
        html`<section class="panel">${raw(panelHead('vpn', 'Where admins can sign in', yourIp ? `Your current address: ${yourIp}` : ''))}
          <div class="seg-ctl" role="group" aria-label="Sign-in mode"><button type="button" data-mode="any" aria-pressed="${anyMode}">Any network (VPN friendly)</button><button type="button" data-mode="approved" aria-pressed="${!anyMode}">Approved networks only</button></div>
          <p class="muted">${anyMode
            ? 'Admins can sign in from any IP address, so a VPN that changes address works. The password and authenticator code are still required, and the first sign-in from a new address is logged as a security event.'
            : 'Admin sign-in and every admin request only work from the networks below. Use this when your VPN has fixed exit addresses.'}</p></section>` +
        `<section class="panel">${panelHead('globe', 'Recent admin sign-ins', 'Last 30 days, by address')}${table(['Admin', 'IP address', 'Sign-ins', 'Last'], recentSignIns.map(x => html`<tr><td>${x.email}</td><td><span class="code-ip">${x.ip}</span></td><td class="num">${x.n}</td><td>${dateTime(x.last_at)}</td></tr>`))}</section>` +
        `<section class="panel">${panelHead('vpn', 'Approved networks', anyMode ? 'Not enforced while "Any network" is on.' : 'Enforced now.')}${table(['Network', 'Label', 'Added', ''], results.map(n => html`<tr><td><span class="code-ip">${n.cidr}</span></td><td>${n.label}</td><td>${date(n.created_at)}</td><td><button type="button" class="btn line sm" data-del="${n.id}">Remove</button></td></tr>`))}` +
        html`<form id="vf" novalidate><h3>Add a network</h3><div class="grid2"><div class="fieldwrap"><label class="lab" for="v-cidr">Network (CIDR)</label><input class="field" id="v-cidr" name="cidr" placeholder="203.0.113.0/24"></div>
        <div class="fieldwrap"><label class="lab" for="v-label">Label</label><input class="field" id="v-label" name="label" placeholder="Office VPN"></div></div><button class="btn main">Add network</button></form></section>`;
      CJB.onSubmit($('#vf'), async f => { await api.post('/api/admin/vpn-networks', { cidr: f.elements.cidr.value.trim(), label: f.elements.label.value.trim() }); toast('Network added.'); route(); });
      wire({
        '[data-del]': b => { if (confirm('Remove this network? Admins on it lose access right away when "Approved networks only" is on.')) act(b, async () => { await api.del(`/api/admin/vpn-networks/${b.dataset.del}`); route(); }); },
        '[data-mode]': b => { if (b.getAttribute('aria-pressed') === 'true') return; reasonDlg(b.dataset.mode === 'any' ? 'Allow sign-in from any network' : 'Allow approved networks only', 'Reason (kept in the audit log)', async () => { await api.put('/api/admin/vpn-networks/mode', { mode: b.dataset.mode }); toast('Saved.'); route(); }, false); },
      });
    },
  };

  const GHOST_KIND = { invited: 'Invited', applied: 'Applied', messaged: 'Sent a message', reported: 'Reported it', hidden: 'Hidden from them', unhidden: 'Shown again',
    shown: 'Can see the job seeker side', unshown: 'Taken off the job seeker list', employer_invited: 'Invited the job seeker side to a job', ghost_applied: 'The job seeker side applied to their job' };
  const GHOST_KINDS_SUMMARY = evs => Object.entries(evs.reduce((o, e) => ((o[e.kind] = (o[e.kind] || 0) + 1), o), {})).map(([k, n]) => `${GHOST_KIND[k] || k} ${n}×`).join(', ');
  // ----- Ghost accounts: contact details and the job seeker side -----
  const contactFields = (c = {}) => html`<div class="grid2"><div class="fieldwrap"><label class="lab" for="gc-email">Contact email (your own monitored inbox)</label><input class="field" id="gc-email" name="contactEmail" type="email" maxlength="200" value="${c.email || ''}"></div>
    <div class="fieldwrap"><label class="lab" for="gc-phone">Contact phone (your own monitored number)</label><input class="field" id="gc-phone" name="contactPhone" maxlength="30" value="${c.phone || ''}"></div></div>
    <label class="check"><input type="checkbox" name="showContact" ${c.show ? raw('checked') : ''}> Show these contact details to members who can see the ghost</label>
    <p class="hint">Never a real member's details. When the switch is off, members see no email or phone and can only message through SkiledJob.</p>`;
  const seekerFields = (sk = {}, cats = []) => html`<div class="fieldwrap"><label class="lab" for="gs-head">Headline</label><input class="field" id="gs-head" name="headline" maxlength="120" value="${sk.headline || ''}" placeholder="For example: Home care aide, 6 years"></div>
    <div class="grid2"><div class="fieldwrap"><label class="lab" for="gs-exp">Years of experience</label><input class="field" id="gs-exp" name="experienceYears" type="number" min="0" max="60" value="${sk.experience_years ?? 0}"></div>
    <div class="fieldwrap"><label class="lab" for="gs-skills">Skills (comma-separated)</label><input class="field" id="gs-skills" name="skills" maxlength="600" value="${(sk.skills || []).join(', ')}"></div></div>
    <fieldset class="fieldwrap cat-pick"><legend class="lab">Job types</legend><div class="cat-grid">${raw(cats.map(c => html`<label class="cat-opt"><input type="checkbox" name="jobCategories" value="${c.slug}" ${(sk.job_categories || []).includes(c.slug) ? raw('checked') : ''}><span>${c.name}</span></label>`).join(''))}</div><p class="hint">Tick every job type that fits.</p></fieldset>
    <div class="fieldwrap"><label class="lab" for="gs-intro">Introduction</label><textarea class="field" id="gs-intro" name="intro" rows="4" maxlength="3000">${sk.intro || ''}</textarea></div>`;
  const seekerBody = f => ({ headline: f.elements.headline.value.trim() || undefined, intro: f.elements.intro.value.trim() || undefined,
    experienceYears: Number(f.elements.experienceYears.value) || 0, skills: f.elements.skills.value.split(',').map(x => x.trim()).filter(Boolean).slice(0, 20),
    jobCategories: [...f.querySelectorAll('input[name="jobCategories"]:checked')].map(o => o.value) });
  const contactBody = f => ({ contactEmail: f.elements.contactEmail.value.trim(), contactPhone: f.elements.contactPhone.value.trim() || undefined, showContact: f.elements.showContact.checked });
  const jobCats = () => api.get('/api/admin/job-categories').then(r => r.results || []).catch(() => []);

  function ghostContactPanel(g) {
    const shown = g.ghost_show_contact;
    return html`<section class="panel">${raw(panelHead('company-messages', 'Contact details', 'What members who can see this ghost (on either side) see as its email and phone.', '<button type="button" class="btn line sm" id="g-contact">Change</button>'))}
      <p>${g.ghost_contact_email || 'No email'} · ${g.ghost_contact_phone || 'No phone'} · ${raw(badge(shown ? 'accepted' : 'draft', shown ? 'Shown to members' : 'Hidden from members'))}</p></section>` +
      html`<section class="panel">${raw(panelHead('templates', 'Default invitation message', 'The invite form starts with this message. An invitation sent with an empty message uses it.', '<button type="button" class="btn line sm" id="g-invmsg">Change</button>'))}
      ${g.ghost_invite_message ? raw(html`<p class="g-invmsg">${g.ghost_invite_message}</p>`) : raw('<p class="muted">No default message yet. Invitations go out without a message unless you write one.</p>')}</section>`;
  }
  function ghostSeekerPanel(d) {
    const sk = d.seeker;
    if (!sk) {
      return html`<section class="panel">${raw(panelHead('ghosts', 'Job seeker side', 'The same person as a job seeker. Employers you choose see it in their candidate search and on their map, near them; nobody else does.', '<button type="button" class="btn main sm" id="gs-add">Add the job seeker side</button>'))}
        <p class="muted">Not made yet.</p></section>`;
    }
    const live = sk.viewers.filter(v => !v.hidden_at), gone = sk.viewers.filter(v => v.hidden_at);
    return html`<section class="panel">${raw(panelHead('ghosts', 'Job seeker side', 'Seen only by the employers below, each near their own ZIP code. It cannot sign in and gets no email.', '<button type="button" class="btn line sm" id="gs-edit">Edit profile</button> <button type="button" class="btn main sm" id="gs-apply">Apply to a job</button>'))}
      <p><b>${sk.headline || 'No headline'}</b> · ${sk.experience_years} years · ${(sk.job_categories || []).join(', ') || 'no job types'}${sk.zip ? ` · home area ${sk.city}, ${sk.state} ${sk.zip}` : ''}</p>
      <p class="meta">Resume: ${sk.resumes.length ? raw(sk.resumes.map(f => html`<a href="${f.url}" target="_blank" rel="noopener">${f.name}</a>`).join(', ')) : 'none'}
        · <label class="linkish" for="gs-file">Upload a resume (PDF or Word)</label><input type="file" id="gs-file" accept=".pdf,.doc,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/msword" hidden></p>
      <h4>Employers who can see it</h4>
      <form class="filters-row" id="gs-view" novalidate><input class="field" name="email" type="email" style="min-width:min(100%,340px)" placeholder="Employer's email" aria-label="Employer's email"><button class="btn line sm">Let them see it</button></form>
      ${raw(table(['Employer', 'Shown at', 'Since', ''], live.map(v => html`<tr><td>${raw(html`<button type="button" class="linkish" data-acct="${v.viewer_id}">${v.employer.name}</button>`)}</td><td>${v.zip ? `${v.city}, ${v.state} ${v.zip}` : ''}</td><td>${dateTime(v.created_at)}</td>
        <td><button type="button" class="btn line sm" data-gs-off="${v.viewer_id}">Take off the list</button></td></tr>`)))}
      ${gone.length ? raw(html`<p class="meta">No longer shown to: ${gone.map(v => `${v.employer.name} (${v.hidden_reason === 'reported' ? 'they reported it' : 'taken off'})`).join(', ')}</p>`) : ''}</section>`;
  }
  function wireGhostExtras(g, d) {
    $('#g-contact')?.addEventListener('click', () => openDlg(html`<form novalidate><h2>Contact details</h2>${raw(contactFields({ email: g.ghost_contact_email, phone: g.ghost_contact_phone, show: g.ghost_show_contact }))}
      <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Save</button></div></form>`, async f => {
      await api.put(`/api/admin/ghosts/${g.id}/contact`, contactBody(f)); toast('Saved.'); route();
    }));
    $('#g-invmsg')?.addEventListener('click', () => openDlg(html`<form novalidate><h2>Default invitation message</h2>
      <p class="sub">Members invited by ${g.first_name} ${g.last_name} see this with the invitation. Leave it empty to have no default.</p>
      <div class="fieldwrap"><label class="lab" for="g-invmsg-t">Message</label><textarea class="field" id="g-invmsg-t" name="message" rows="6" maxlength="1000">${g.ghost_invite_message || ''}</textarea></div>
      <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Save</button></div></form>`, async f => {
      const r = await api.put(`/api/admin/ghosts/${g.id}/invite-message`, { message: f.elements.message.value.trim() });
      toast(r.message ? 'Default message saved.' : 'Default message removed.'); route();
    }));
    $('#gs-add')?.addEventListener('click', async () => { const cats = await jobCats(); openDlg(html`<form novalidate class="dlg-wide"><h2>Add the job seeker side</h2>
      <p class="sub">${g.first_name} ${g.last_name} as a job seeker. Nobody sees it until you add employers to its list.</p>${raw(seekerFields({}, cats))}
      <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Add</button></div></form>`, async f => {
      await api.post(`/api/admin/ghosts/${g.id}/seeker`, seekerBody(f)); toast('Job seeker side added. Upload a resume and choose who can see it.'); route();
    }); });
    $('#gs-edit')?.addEventListener('click', async () => { const cats = await jobCats(); openDlg(html`<form novalidate class="dlg-wide"><h2>Job seeker profile</h2>${raw(seekerFields(d.seeker, cats))}
      <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Save</button></div></form>`, async f => {
      await api.put(`/api/admin/ghosts/${g.id}/seeker`, seekerBody(f)); toast('Saved.'); route();
    }); });
    $('#gs-file')?.addEventListener('change', async e => {
      const file = e.target.files[0]; if (!file) return;
      try { await api.upload(`/api/admin/ghosts/${g.id}/seeker/resume`, file); toast('Resume uploaded.'); route(); } catch (err) { toast(err.message); }
    });
    if ($('#gs-view')) CJB.onSubmit($('#gs-view'), async f => {
      const r = await api.post(`/api/admin/ghosts/${g.id}/seeker/viewers`, { email: f.elements.email.value.trim() });
      toast(`${r.employer.name} can now see it, at ZIP ${r.zip}${r.miles != null ? ` (${r.miles} miles from them)` : ''}.`); route();
    });
    $$('[data-gs-off]').forEach(b => b.addEventListener('click', () => { if (confirm('Take this employer off the list? The job seeker side disappears from their search, map and inbox.')) act(b, async () => { await api.del(`/api/admin/ghosts/${g.id}/seeker/viewers/${b.dataset.gsOff}`); toast('Taken off the list.'); route(); }); }));
    $('#gs-apply')?.addEventListener('click', async () => {
      const { results } = await api.get(`/api/admin/ghosts/${g.id}/seeker/jobs`);
      const open = results.filter(j => !j.applied);
      openDlg(html`<form novalidate><h2>Apply as ${g.first_name} ${g.last_name}</h2>
        <p class="sub">Only open jobs of employers on the list. Its newest resume goes with the application, and the employer gets the usual notice.</p>
        ${open.length ? raw(html`<div class="fieldwrap"><label class="lab" for="ga-job">Job</label><select class="field" id="ga-job" name="jobId">${raw(open.map(j => html`<option value="${j.id}">${j.title} · ${j.employer}${j.zip ? ` · ${j.zip}` : ''}</option>`).join(''))}</select></div>
          <div class="fieldwrap"><label class="lab" for="ga-note">Cover note (optional)</label><textarea class="field" id="ga-note" name="coverNote" rows="4" maxlength="3000"></textarea></div>`)
          : raw('<p class="muted">No open jobs to apply to. Add an employer with open jobs to the list first.</p>')}
        <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button>${open.length ? raw('<button class="btn main">Apply</button>') : ''}</div></form>`, async f => {
        await api.post(`/api/admin/ghosts/${g.id}/seeker/apply`, { jobId: f.elements.jobId.value, coverNote: f.elements.coverNote.value.trim() || undefined }); toast('Applied.'); route();
      });
    });
  }

  /** One ghost account: its jobs, the members invited, what they did, messages to it, and who it is hidden from. */
  async function ghostDetail(id, q) {
    const d = await api.get(`/api/admin/ghosts/${encodeURIComponent(id)}`);
    const g = d.ghost, gname = g.org_name || `${g.first_name} ${g.last_name}`;
    const open = d.jobs.filter(j => j.status === 'published' && (!j.deadline || j.deadline.slice(0, 10) >= new Date().toISOString().slice(0, 10)));
    const conv = q.get('c') && d.conversations.find(c => c.id === q.get('c'));
    const member = m => m ? raw(html`<button type="button" class="linkish" data-acct="${m.id}">${m.name}</button>`) : '—';
    main.innerHTML = pageHead(gname, `Ghost account of ${g.first_name} ${g.last_name}${g.city ? ` · ${g.city}, ${g.state} ${g.zip}` : ''} · since ${date(g.created_at)}`,
      (/^\d{5}$/.test(g.zip || '') ? html`<a class="btn line" href="#alljobs?zip=${g.zip}&radius=25">Jobs near ${g.zip} on the map</a> ` : '<a class="btn line" href="#alljobs">Jobs map by ZIP code</a> ') + '<a class="btn line" href="#ghosts">All ghost accounts</a>') +
      html`<section class="panel">${raw(panelHead('ghosts', 'Check a member', 'Every job seeker is listed below, with what you can do for each one on their row: open their account, post a job near them (a ZIP code a few miles from theirs is filled in), invite them to a ghost job, or hide this ghost account from them. Only invited members can see a ghost job.'))}
        <form class="filters-row" id="gm-f" novalidate role="search"><input class="field" name="q" type="search" style="min-width:min(100%,340px)" placeholder="Search by name, email, ZIP or city" aria-label="Search members" autocomplete="off"></form>
        <div id="gm-list" aria-live="polite"></div></section>` +
      `<section class="panel">${panelHead('alljobs', 'Ghost jobs', 'Seen only by invited members. They close on their own after 14 days.', '<button type="button" class="btn main sm" id="g-post">Post a ghost job</button>')}` +
      table(['Job', 'Where', 'Status', 'Closes', 'Invited', 'Applied', ''], d.jobs.map(j => html`<tr><td>${j.title}</td><td>${j.city ? `${j.city}, ${j.state} ${j.zip}` : j.zip || ''}</td>
        <td>${raw(badge(open.includes(j) ? 'published' : 'expired', open.includes(j) ? 'Open' : 'Closed'))}</td><td>${j.deadline ? date(j.deadline) : ''}</td><td class="num">${j.invitations}</td><td class="num">${j.applications}</td>
        <td>${open.includes(j) ? raw(html`<button type="button" class="btn line sm" data-g-close="${j.id}">Close now</button>`) : ''}</td></tr>`)) + '</section>' +
      `<section class="panel">${panelHead('reports', 'What members did', 'Applying or writing to a ghost job is a sign to review, not proof of fraud. A member who reports the ghost account is marked safe and stops seeing it.')}` +
      table(['When', 'Member', 'What', 'Job', 'Account'], d.events.map(e => html`<tr><td>${dateTime(e.created_at)}</td><td>${member(e.member)}</td><td>${GHOST_KIND[e.kind] || e.kind}${e.detail?.reason ? ` (${e.detail.reason})` : ''}${e.detail?.placedNear ? ` (job placed ${e.detail.miles} miles from them)` : ''}</td><td>${e.jobTitle || ''}</td>
        <td>${e.trust_status === 'safe' ? raw('<span class="badge s-accepted">Safe</span> ') : ''}${e.account_status && e.account_status !== 'active' ? raw(badge(e.account_status === 'banned' ? 'rejected' : 'under_review', e.account_status)) : ''}</td></tr>`)) + '</section>' +
      ghostContactPanel(g) + ghostSeekerPanel(d) +
      `<section class="panel">${panelHead('company-messages', 'Messages to this ghost account', 'Answer as the ghost account (as the employer or the job seeker side, whichever the member wrote to). Members get the usual new-message notice.')}` +
      (d.conversations.length ? html`<div class="g-convs">${d.conversations.map(c => raw(html`<a class="g-conv ${conv && conv.id === c.id ? 'on' : ''}" href="#ghosts?id=${g.id}&c=${c.id}"><b>${c.other.name}</b>${c.asSeeker ? raw(' <span class="pill">to the job seeker side</span>') : ''}${c.unread ? raw(html` <span class="badge s-submitted">${c.unread} new</span>`) : ''}<small class="muted">${c.lastMessage || ''}</small></a>`))}</div><div id="g-thread"></div>` : empty('No messages yet.')) + '</section>' +
      `<section class="panel">${panelHead('vpn', 'Hidden from', 'Members who reported this ghost account, or that you hid it from. They do not see its jobs, invitations or messages.')}` +
      table(['Member', 'Why', 'Since', ''], d.hidden.map(h => html`<tr><td>${member(h.member)}</td><td>${h.reason === 'reported' ? 'They reported it' : 'Hidden by an admin'}</td><td>${dateTime(h.created_at)}</td><td><button type="button" class="btn line sm" data-g-unhide="${h.viewer_id}">Show again</button></td></tr>`)) + '</section>';

    wireGhostExtras(g, d);
    const preset = { ghostId: g.id, name: gname, zip: g.zip };
    $('#g-post').addEventListener('click', async () => { const cats = await api.get('/api/admin/job-categories').then(r => r.results || []).catch(() => []); postJobDlg(cats, preset); });
    const invite = m => openDlg(html`<form novalidate><h2>Invite ${m.name}</h2>
      <p class="sub">They get the usual invitation notice and can then see the job. Nobody else can.</p>
      ${m.zip ? raw(html`<label class="check"><input type="checkbox" name="near" checked> Place the job near them</label><p class="hint">A copy of the job is posted at a ZIP code 2 to 6 miles from theirs (${m.zip}), so the employer seems close by. Their own ZIP code is never used.</p>`) : raw('<p class="hint">They have no ZIP code on their profile, so the job keeps its own place.</p>')}
      <div class="fieldwrap"><label class="lab" for="gi-job">Job</label><select class="field" id="gi-job" name="jobId">${raw(open.map(j => html`<option value="${j.id}">${j.title} · ${j.zip || ''}</option>`).join(''))}</select></div>
      <div class="fieldwrap"><label class="lab" for="gi-msg">Message (optional)</label><textarea class="field" id="gi-msg" name="message" rows="5" maxlength="1000">${g.ghost_invite_message || ''}</textarea>
        <p class="hint">${g.ghost_invite_message ? 'Starts with this ghost account\'s default message. Change it for this member if you like.' : 'This ghost account has no default message yet.'}</p></div>
      <label class="check"><input type="checkbox" name="saveAsDefault"> Save this message as the default for this ghost account</label>
      <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Send invitation</button></div></form>`, async f => {
      const r = await api.post(`/api/admin/ghosts/${g.id}/invite`, { caregiverId: m.id, jobId: f.elements.jobId.value, message: f.elements.message.value.trim() || undefined, near: !!f.elements.near?.checked, saveAsDefault: !!f.elements.saveAsDefault?.checked });
      toast(r.placed ? `Invitation sent. The job was placed in ${r.placed.city}, ${r.placed.state} ${r.placed.zip}, ${r.placed.miles} miles from them.` : 'Invitation sent.'); route();
    });
    // The member list: 25 a page, newest first; typing searches as you go.
    let mq = '', mpage = 1, mtimer;
    const members = async () => {
      const r = await api.get(`/api/admin/ghosts/${g.id}/members?q=${encodeURIComponent(mq)}&page=${mpage}`);
      const tag = m => [m.invited ? '<span class="badge s-submitted">Invited</span>' : '', m.hidden ? '<span class="badge s-rejected">Hidden from them</span>' : '',
        m.status !== 'active' ? badge('rejected', m.status) : ''].join(' ');
      $('#gm-list').innerHTML = (r.results.length ? table(['Member', 'Email', 'Where', 'Joined', '', ''], r.results.map(m => html`<tr><td><b>${m.name}</b></td><td>${m.email}</td>
          <td>${m.zip ? `${m.city || ''}${m.city ? ', ' : ''}${m.state || ''} ${m.zip}` : raw('<span class="muted">No ZIP code</span>')}</td><td>${date(m.joined)}</td><td>${raw(tag(m))}</td>
          <td class="gm-acts"><button type="button" class="btn line sm" data-gm-acct="${m.id}">Open account</button>${m.zip ? raw(html` <button type="button" class="btn line sm" data-gm-post="${m.email}">Post a job near them</button>`) : ''}${!m.hidden && m.status === 'active' ? raw(html` <button type="button" class="btn main sm" data-gm-inv="${m.id}" ${open.length ? '' : raw('disabled title="Post a ghost job first"')}>Invite to a job</button>`) : ''}${!m.hidden ? raw(html` <button type="button" class="btn line sm" data-gm-hide="${m.id}">Hide from them</button>`) : ''}</td></tr>`))
        : empty(mq ? 'No job seeker matches this search.' : 'No job seekers yet.')) +
        (r.pages > 1 ? html`<div class="pager"><button type="button" class="btn line sm" data-gm-page="${r.page - 1}" ${r.page > 1 ? '' : raw('disabled')}>Previous</button>
          <span class="muted small">Page ${r.page} of ${r.pages} · ${r.total} members</span><button type="button" class="btn line sm" data-gm-page="${r.page + 1}" ${r.page < r.pages ? '' : raw('disabled')}>Next</button></div>`
          : html`<p class="muted small">${r.total} member${r.total === 1 ? '' : 's'}</p>`);
      $$('[data-gm-acct]', $('#gm-list')).forEach(b => b.addEventListener('click', () => accountDlg(b.dataset.gmAcct)));
      $$('[data-gm-post]', $('#gm-list')).forEach(b => b.addEventListener('click', () => postNear(b)));
      $$('[data-gm-hide]', $('#gm-list')).forEach(b => b.addEventListener('click', () => act(b, async () => { await api.post(`/api/admin/ghosts/${g.id}/hide`, { caregiverId: b.dataset.gmHide }); toast('Hidden from them.'); route(); })));
      $$('[data-gm-inv]', $('#gm-list')).forEach(b => b.addEventListener('click', () => invite(r.results.find(m => m.id === b.dataset.gmInv))));
      $$('[data-gm-page]', $('#gm-list')).forEach(b => b.addEventListener('click', () => { mpage = Number(b.dataset.gmPage); members(); }));
    };
    $('#gm-f').addEventListener('submit', e => { e.preventDefault(); clearTimeout(mtimer); mq = e.target.elements.q.value.trim(); mpage = 1; members(); });
    $('#gm-f').elements.q.addEventListener('input', e => { clearTimeout(mtimer); mtimer = setTimeout(() => { mq = e.target.value.trim(); mpage = 1; members(); }, 300); });
    // "Post a job near them": the job form with a ZIP code a few miles from the member's (never their own).
    const postNear = b => act(b, async () => {
      const [r, cats] = await Promise.all([api.get(`/api/admin/ghosts/${g.id}/member?email=${encodeURIComponent(b.dataset.gmPost)}`), api.get('/api/admin/job-categories').then(x => x.results || []).catch(() => [])]);
      postJobDlg(cats, { ...preset, zip: r.member.near?.zip || r.member.zip });
    });
    members();
    wire({
      '[data-acct]': b => accountDlg(b.dataset.acct),
      '[data-g-close]': b => { if (confirm('Close this ghost job now? Invited members can no longer apply.')) act(b, async () => { await api.post(`/api/admin/ghosts/${g.id}/jobs/${b.dataset.gClose}/close`); route(); }); },
      '[data-g-unhide]': b => act(b, async () => { await api.del(`/api/admin/ghosts/${g.id}/hide/${b.dataset.gUnhide}`); toast('They can see it again if invited.'); route(); }),
    });
    if (conv) {
      const t = await api.get(`/api/admin/ghosts/${g.id}/conversations/${conv.id}`);
      const box = $('#g-thread'); if (!box) return;
      const as = t.asSeeker ? `${g.first_name} ${g.last_name} (job seeker side)` : gname;
      box.innerHTML = html`<h3>With ${t.other.name}</h3><div class="g-msgs">${t.messages.map(m => raw(html`<div class="g-msg ${m.mine ? 'mine' : ''}"><p>${m.body}</p><small class="muted">${m.mine ? 'Ghost account' : t.other.name} · ${dateTime(m.createdAt)}</small></div>`))}</div>
        <form id="g-reply" novalidate><label class="lab" for="g-body">Answer as ${as}</label><textarea class="field" id="g-body" name="body" rows="3" maxlength="5000"></textarea><button class="btn main sm">Send</button></form>`;
      CJB.onSubmit($('#g-reply'), async f => { await api.post(`/api/admin/ghosts/${g.id}/conversations/${conv.id}`, { body: f.elements.body.value.trim() }); toast('Sent.'); route(); });
    }
  }

  const CARE = 'care';   // the Care Jobs category: its jobs also need a type of care
  const CARE_TYPES = [['child-care', 'Child care'], ['senior-care', 'Senior care'], ['adult-care', 'Adult care'], ['pet-care', 'Pet care'], ['housekeeping', 'Housekeeping'], ['tutoring', 'Tutoring']];
  /** Post a Care or Special job on an employer's behalf: the job belongs to that employer and goes live at once. */
  function postJobDlg(jobCats, preset = null) {
    let picked = preset;
    const opts = (list, sel = '') => list.map(([v, l]) => html`<option value="${v}" ${v === sel ? raw('selected') : ''}>${l}</option>`).join('');
    openDlg(html`<form novalidate class="dlg-wide"><h2>${preset?.ghostId ? 'Post a ghost job' : preset ? 'Post a job at SkiledJob' : 'Post a job for an employer'}</h2>
      <p class="sub">${preset?.ghostId ? `Posted as the ghost account ${preset.name}. It is never shown in search, on the map or in lists, and no "new job" emails go out: only members you invite see it. It closes on its own after 14 days.` : preset ? "The job goes live right away on the company site's Careers page, where people apply without an account. It is recorded in the audit log."
        : "The job is posted on the employer's behalf: it shows their name, applications go to their dashboard, and it goes live right away. It is recorded in the audit log."}</p>
      ${raw(preset?.ghostId ? '' : preset ? html`<p class="hint" id="pj-picked">Posting as <b>${preset.name}</b> (${preset.email}), the company jobs account.</p>`
        : html`<div class="fieldwrap" data-field="employerId"><label class="lab" for="pj-q">Employer</label><input class="field" id="pj-q" placeholder="Search by name, organization, email or ZIP" autocomplete="off">
        <div id="pj-list" class="pick-list" role="listbox" aria-label="Employers"></div><p class="hint" id="pj-picked">No employer chosen yet.</p></div>`)}
      <div class="grid2"><div class="fieldwrap" data-field="jobCategory"><label class="lab" for="pj-jc">Job category</label><select class="field" id="pj-jc" name="jobCategory"><option value="">Choose a category...</option>${raw(opts([[CARE, 'Care Jobs'], ...jobCats.filter(c => c.slug !== CARE).map(c => [c.slug, c.name])]))}</select></div>
        <div class="fieldwrap" id="pj-care" data-field="careCategory" hidden><label class="lab" for="pj-cc">Type of care</label><select class="field" id="pj-cc" name="careCategory"><option value="">Choose...</option>${raw(opts(CARE_TYPES))}</select></div>
        <div class="fieldwrap"><label class="lab" for="pj-et">Employment type</label><select class="field" id="pj-et" name="employmentType"><option value="">Choose...</option>${raw(opts([['full_time', 'Full-time'], ['part_time', 'Part-time'], ['temporary', 'Temporary'], ['occasional', 'Occasional'], ['live_in', 'Live-in']]))}</select></div></div>
      <div class="fieldwrap"><label class="lab" for="pj-t">Job title</label><input class="field" id="pj-t" name="title" maxlength="120"></div>
      <div class="fieldwrap"><label class="lab" for="pj-d">Job description</label><textarea class="field" id="pj-d" name="description" rows="5" maxlength="5000"></textarea></div>
      <div class="grid3"><div class="fieldwrap"><label class="lab" for="pj-pmin">Pay from ($)</label><input class="field" id="pj-pmin" name="payMin" type="number" min="0" step="0.5"></div>
        <div class="fieldwrap"><label class="lab" for="pj-pmax">Pay up to ($)</label><input class="field" id="pj-pmax" name="payMax" type="number" min="0" step="0.5"></div>
        <div class="fieldwrap"><label class="lab" for="pj-pu">Per</label><select class="field" id="pj-pu" name="payUnit"><option value="hour">Hour</option><option value="year">Year</option></select></div></div>
      <div class="fieldwrap"><label class="lab" for="pj-wa">Where the work is done</label><select class="field" id="pj-wa" name="workArrangement">${raw(opts([['onsite', 'On site'], ['hybrid', 'Hybrid'], ['remote', 'Remote']]))}</select></div>
      <div class="grid3"><div class="fieldwrap"><label class="lab" for="pj-zip">ZIP code of the job</label><input class="field" id="pj-zip" name="zip" inputmode="numeric" maxlength="5"></div>
        <div class="fieldwrap"><label class="lab" for="pj-sd">Start date (optional)</label><input class="field" id="pj-sd" name="startDate" type="date"></div>
        <div class="fieldwrap"><label class="lab" for="pj-pos">Positions</label><input class="field" id="pj-pos" name="positions" type="number" min="1" max="100" value="1"></div></div>
      <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Post the job</button></div></form>`, async f => {
      const v = n => f.elements[n].value.trim();
      const n = x => (x === '' ? null : Number(x));
      const cat = v('jobCategory');
      if (!cat) { $('#pj-jc').focus(); throw new Error('Choose a job category.'); }
      const special = cat !== CARE;
      const r = await api.post(preset?.ghostId ? `/api/admin/ghosts/${preset.ghostId}/jobs` : '/api/admin/jobs/post', {
        employerId: preset?.ghostId ? undefined : picked?.id, title: v('title'), description: v('description'), employmentType: v('employmentType') || undefined,
        ...(special ? { careCategory: 'other', jobCategory: v('jobCategory') || null } : { careCategory: v('careCategory') || undefined }),
        payMin: n(v('payMin')), payMax: n(v('payMax')), payUnit: v('payUnit'), workArrangement: v('workArrangement'), zip: v('zip'), startDate: v('startDate') || null, positions: Number(v('positions')) || 1,
      });
      if (preset?.ghostId) { toast(`Posted. Only members you invite can see it; it closes on ${date(r.job.deadline)}.`); route(); return; }
      toast('The job is live.');
      window.open(site(`/job.html?id=${r.job.id}`), '_blank', 'noopener');
      route();
    });
    const list = $('#pj-list'), q = $('#pj-q');
    // Care Jobs asks for the type of care; every other category is posted as it is.
    const sync = () => { $('#pj-care').hidden = $('#pj-jc').value !== CARE; };
    $('#pj-jc').addEventListener('change', sync);
    if (preset?.ghostId) { if (preset.zip) $('#pj-zip').value = preset.zip; return; }
    if (preset) {
      // A company job: pick the category when the account names only one.
      if (preset.jobCategories?.length === 1) { $('#pj-jc').value = preset.jobCategories[0]; sync(); }
      if (preset.zip) $('#pj-zip').value = preset.zip;
      return;
    }
    let t;
    const search = async () => {
      const r = await api.get(`/api/admin/jobs/employers?q=${encodeURIComponent(q.value.trim())}`);
      list.innerHTML = r.results.map(e => html`<button type="button" class="pick-item" data-emp="${e.id}" ${e.status !== 'active' ? raw('disabled') : ''}><b>${e.name}</b> <span class="muted small">${e.contact} · ${e.email || ''}${e.zip ? ` · ${e.city}, ${e.state} ${e.zip}` : ''}${e.status !== 'active' ? ` · ${e.status}` : ''}</span></button>`).join('') || '<p class="muted small">No employers found.</p>';
      $$('[data-emp]', list).forEach(b => b.addEventListener('click', () => {
        picked = r.results.find(e => e.id === b.dataset.emp);
        $('#pj-picked').textContent = `Posting for ${picked.name} (${picked.contact}).`;
        list.innerHTML = '';
        if (picked.zip && !$('#pj-zip').value) $('#pj-zip').value = picked.zip;
        // Start with what the employer chose at sign-up: their one job category, or Care Jobs and their type of care.
        const care = (picked.careCategories || []).filter(c => CARE_TYPES.some(([k]) => k === c));
        if (picked.jobCategories?.length === 1 && !care.length) $('#pj-jc').value = picked.jobCategories[0];
        else if (care.length && !picked.jobCategories?.length) { $('#pj-jc').value = CARE; if (care.length === 1) $('#pj-cc').value = care[0]; }
        sync();
      }));
    };
    q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(search, 250); });
    search();
  }

  const HEARD_LABEL = { search: 'Search engine', social: 'Social media', friend: 'Friend, family or coworker', job_site: 'Another job site', ad: 'Advertisement', employer: 'An employer or agency', other: 'Other' };
// Location alerts are approximate (city level) and never shown to the member.
const ALERT_KIND = { risk_score: 'Risk score', location_mismatch: 'Signs in away from own state', many_locations: 'Signs in from many places' };
const alertKind = k => ALERT_KIND[k] || String(k).replaceAll('_', ' ');
const KIND_LABEL = { greenhouse: 'Greenhouse', lever: 'Lever', ashby: 'Ashby', smartrecruiters: 'SmartRecruiters', workable: 'Workable', teamtailor: 'Teamtailor', pinpoint: 'Pinpoint', breezy: 'Breezy HR', bamboohr: 'BambooHR', recruitee: 'Recruitee', rss: 'RSS / Atom feeds', authorized_api: 'Search APIs (Jooble, USAJOBS, Apify)', remoteok: 'Remote OK', arbeitnow: 'Arbeitnow', xml_feed: 'CareJobs.Now feed (care jobs)' };
  const KIND_OPTION = { greenhouse: 'Greenhouse job board', lever: 'Lever job board', ashby: 'Ashby job board', smartrecruiters: 'SmartRecruiters company', workable: 'Workable company (account name)', teamtailor: 'Teamtailor company (name.teamtailor.com)', pinpoint: 'Pinpoint company (name.pinpointhq.com)', breezy: 'Breezy HR company (name.breezy.hr)', bamboohr: 'BambooHR company (name.bamboohr.com)', recruitee: 'Recruitee company (name.recruitee.com)', rss: 'RSS / Atom feed', authorized_api: 'Licensed search API', remoteok: 'Remote OK (public API)', arbeitnow: 'Arbeitnow (public API)', extension: 'Browser extension (uploads)' };

  /** Add or edit a collection source. */
  function sourceDlg(d, x) {
    const c = x?.config || {};
    openDlg(html`<form novalidate class="dlg-wide"><h2>${x ? `Edit ${x.name}` : 'Add a source'}</h2>
      <p class="sub">Use only public job-board APIs (Greenhouse, Lever, Ashby, SmartRecruiters), feeds the employer publishes, or an API you are licensed to use.</p>
      <p class="note" id="sd-sr-note" ${x?.kind === 'smartrecruiters' ? '' : raw('hidden')}><b>SmartRecruiters:</b> enter each employer's company identifier (the name after jobs.smartrecruiters.com/). Separate several with commas: each becomes its own source with its own status. Only published US postings are read, through the public Posting API (no key). Only onsite, non-IT jobs paying up to $25/hour are kept; jobs that don't show pay are kept and listed apart. The listing text belongs to the employer: add a company only if its terms allow the reuse, and say so below.</p>
      <div class="grid2"><div class="fieldwrap"><label class="lab" for="sd-name">Company or feed name</label><input class="field" id="sd-name" name="name" maxlength="120" value="${x?.name || ''}"></div>
      <div class="fieldwrap"><label class="lab" for="sd-kind">Type</label><select class="field" id="sd-kind" name="kind">${raw(d.kinds.map(k => html`<option value="${k}" ${k === x?.kind ? raw('selected') : ''}>${KIND_OPTION[k] || k}</option>`).join(''))}</select></div></div>
      <div class="fieldwrap"><label class="lab" for="sd-id">Board name, feed URL or API name</label><input class="field" id="sd-id" name="identifier" maxlength="500" value="${x?.identifier || ''}" placeholder="acme  ·  AcmeFoods, OtherCo  ·  https://example.com/jobs.rss  ·  ${d.authorizedApis.join(', ')}"></div>
      <div class="grid2"><div class="fieldwrap"><label class="lab" for="sd-cat">Default category (optional)</label><select class="field" id="sd-cat" name="category"><option value="">Decide from each listing</option>${raw(d.categories.map(k => html`<option value="${k.slug}" ${k.slug === c.category ? raw('selected') : ''}>${k.name}</option>`).join(''))}</select></div>
      <div class="fieldwrap" data-not-ext><label class="lab" for="sd-int">Collect every (hours)</label><input class="field" id="sd-int" name="intervalHours" type="number" min="1" max="720" value="${x?.interval_hours || 24}"></div></div>
      <p class="note" id="sd-ext-note" ${x?.kind === 'extension' ? '' : raw('hidden')}><b>Browser extension:</b> jobs arrive when the extension sends them, so there is no schedule, search words or ZIP codes to set here. Switch the source on, say why collecting is permitted, save, then press Connect the extension.</p>
      <div class="grid2" data-not-ext><div class="fieldwrap"><label class="lab" for="sd-kw">Search keywords (search APIs)</label><input class="field" id="sd-kw" name="keywords" value="${(c.keywords || []).join(', ')}"></div>
      <div class="fieldwrap"><label class="lab" for="sd-zips">ZIP codes to search around (search APIs)</label><input class="field" id="sd-zips" name="zips" value="${(c.zips || []).join(', ')}"></div></div>
      <div id="sd-apify" ${String(x?.identifier || '').startsWith('apify') ? '' : raw('hidden')}>
        <p class="note"><b>Apify (ATS Jobs Scraper):</b> company career-site jobs from the official public feeds of 12 hiring systems, run on Apify with the APIFY_API_TOKEN secret. The search keywords above are job title keywords. Apify charges per job (about $1 per 1,000), so every run stops at the job and spending limits below. A long run is picked up by the next collection run.</p>
        <div class="fieldwrap"><label class="lab" for="sd-ap-co">Companies (board URLs or ats:slug, one per line; optional)</label><textarea class="field" id="sd-ap-co" name="apCompanies" rows="2" placeholder="https://apply.workable.com/acme&#10;bamboohr:acme">${(c.companies || []).join('\n')}</textarea></div>
        <label class="check"><input type="checkbox" name="apAll" ${c.searchAllBoards ? raw('checked') : ''}> Also search every company board in Apify's directory (31,000+ companies)</label>
        <div class="grid2"><div class="fieldwrap"><label class="lab" for="sd-ap-sys">Hiring systems (empty: all 12)</label><input class="field" id="sd-ap-sys" name="apSystems" value="${(c.boardSystems || []).join(', ')}" placeholder="workable, personio, bamboohr"></div>
        <div class="fieldwrap"><label class="lab" for="sd-ap-ex">Leave out job titles with</label><input class="field" id="sd-ap-ex" name="apExclude" value="${(c.excludeKeywords || []).join(', ')}" placeholder="engineer, manager"></div></div>
        <div class="grid2"><div class="fieldwrap"><label class="lab" for="sd-ap-max">Most jobs per run</label><input class="field" id="sd-ap-max" name="apMaxJobs" type="number" min="1" max="20000" value="${c.maxJobs || 2000}"></div>
        <div class="fieldwrap"><label class="lab" for="sd-ap-usd">Spending limit per run (US$)</label><input class="field" id="sd-ap-usd" name="apCharge" type="number" min="0.1" max="100" step="0.1" value="${c.maxChargeUsd || 2}"></div></div>
      </div>
      <div class="fieldwrap"><label class="lab" for="sd-terms">Why collecting from this source is permitted</label><textarea class="field" id="sd-terms" name="termsNote" rows="2" maxlength="1000" placeholder="Public job board API; or licence / written permission">${x?.terms_note || ''}</textarea></div>
      <label class="check"><input type="checkbox" name="enabled" ${!x || x.enabled ? raw('checked') : ''}> Collect from this source</label>
      <label class="check"><input type="checkbox" name="requiresReview" ${x?.requires_review ? raw('checked') : ''}> Hold every new listing for review</label>
      <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Save source</button></div></form>`, async f => {
      const list = v => v.split(',').map(s => s.trim()).filter(Boolean);
      const config = { ...c };
      for (const k of ['category', 'keywords', 'zips']) delete config[k];
      // A browser extension has no schedule, search words or ZIP codes: the hidden fields never block Save.
      const ext = f.elements.kind.value === 'extension';
      if (f.elements.category.value) config.category = f.elements.category.value;
      if (!ext && list(f.elements.keywords.value).length) config.keywords = list(f.elements.keywords.value);
      if (!ext && list(f.elements.zips.value).length) config.zips = list(f.elements.zips.value);
      if (ext) f.elements.intervalHours.value = x?.interval_hours >= 1 && x.interval_hours <= 720 ? x.interval_hours : 24;
      // Apify: companies, systems and the per-run job and spending limits (collector/sources/apify.py).
      if (f.elements.kind.value === 'authorized_api' && f.elements.identifier.value.trim().startsWith('apify')) {
        const lines = f.elements.apCompanies.value.split(/[\n,]+/).map(s => s.trim()).filter(Boolean);
        const systems = list(f.elements.apSystems.value.toLowerCase()), exclude = list(f.elements.apExclude.value);
        for (const k of ['companies', 'boardSystems', 'excludeKeywords']) delete config[k];
        if (lines.length) config.companies = lines;
        if (systems.length) config.boardSystems = systems;
        if (exclude.length) config.excludeKeywords = exclude;
        config.searchAllBoards = f.elements.apAll.checked;
        config.maxJobs = Number(f.elements.apMaxJobs.value) || 2000;
        config.maxChargeUsd = Number(f.elements.apCharge.value) || 2;
      }
      const body = { name: f.elements.name.value.trim(), kind: f.elements.kind.value, identifier: f.elements.identifier.value.trim(), config, termsNote: f.elements.termsNote.value.trim() || null, enabled: f.elements.enabled.checked, requiresReview: f.elements.requiresReview.checked, intervalHours: Number(f.elements.intervalHours.value) || 24 };
      if (x) await api.put(`/api/admin/collector/sources/${x.id}`, body);
      else {
        const r = await api.post('/api/admin/collector/sources', body);
        if (r.sources) { toast(`${r.sources.length} SmartRecruiters ${r.sources.length === 1 ? 'company' : 'companies'} added${r.existing.length ? `; already listed: ${r.existing.join(', ')}` : ''}.`); route(); return; }
      }
      toast('Source saved.'); route();
    });
    const kindSel = $('#sd-kind'), note = $('#sd-sr-note');
    const showKind = () => {
      const ext = kindSel.value === 'extension';
      note.hidden = kindSel.value !== 'smartrecruiters';
      $('#sd-ext-note').hidden = !ext;
      $$('[data-not-ext]', dlg).forEach(el => (el.hidden = ext));
      $('#sd-apify').hidden = !(kindSel.value === 'authorized_api' && $('#sd-id').value.trim().startsWith('apify'));
    };
    kindSel?.addEventListener('change', showKind);
    $('#sd-id')?.addEventListener('input', showKind);
    if (kindSel) showKind();
  }


  const VIEWS = {
    async accounts(q) {
      const p = new URLSearchParams({ pageSize: 50, page: q.get('page') || 1 });
      for (const k of ['q', 'role', 'status', 'minRisk', 'sort', 'dir']) if (q.get(k)) p.set(k, q.get(k));
      const r = await api.get(`/api/admin/accounts?${p}`);
      const opt = (k, v, l) => raw(html`<option value="${v}" ${q.get(k) === v ? raw('selected') : ''}>${l}</option>`);
      main.innerHTML = h2('Accounts') + html`<p class="muted">Caregivers (Job Seeker project) and employers (Employer project), through the shared account registry.</p>
        <form class="filters-row" id="uf"><label>Search <input class="field" name="q" value="${q.get('q') || ''}" placeholder="Name, email, phone or account ID"></label>
        <label>Type <select class="field" name="role"><option value="">All</option>${opt('role', 'caregiver', 'Caregivers')}${opt('role', 'employer', 'Employers')}</select></label>
        <label>Status <select class="field" name="status"><option value="">All</option>${['active', 'suspended', 'banned'].map(v => opt('status', v, v))}</select></label>
        <label>Risk <select class="field" name="minRisk"><option value="">Any</option>${opt('minRisk', '40', '40 or more')}${opt('minRisk', '70', '70 or more')}</select></label>
        <label>Sort by <select class="field" name="sort"><option value="">Joined</option>${opt('sort', 'risk', 'Risk')}${opt('sort', 'alerts', 'Alerts')}${opt('sort', 'reports', 'Reports')}${opt('sort', 'lastlogin', 'Last sign-in')}${opt('sort', 'lastip', 'Last IP')}${opt('sort', 'status', 'Status')}${opt('sort', 'type', 'Type')}</select></label>
        <label>Order <select class="field" name="dir"><option value="">Default</option>${opt('dir', 'desc', 'High to low / newest first')}${opt('dir', 'asc', 'Low to high / oldest first')}</select></label><button class="btn main sm">Search</button></form>
        <p class="count">${r.total} accounts</p>` +
        html`<p class="hint">Last IP: the last sign-in, or the sign-up address if they never signed in again. The place is where the IP's network is (city level), not the member's address. Hosting means a data-centre address, which many VPN services use. VPN, proxy and hosting are signals to weigh, not proof of fraud.</p>` +
        table(['Name', sortHead(q, 'Type', 'type'), 'Email', 'Verified', sortHead(q, 'Status', 'status'), sortHead(q, 'Risk', 'risk'), sortHead(q, 'Alerts', 'alerts'), sortHead(q, 'Reports', 'reports'), sortHead(q, 'Last IP', 'lastip'), sortHead(q, 'Last sign-in', 'lastlogin'), sortHead(q, 'Joined', 'joined'), ''], r.results.map(u => html`<tr>
          <td>${u.name || raw(u.state === 'deleting' ? '<span class="muted">Being deleted</span>' : '<span class="muted">Project unavailable</span>')}${u.is_sample ? raw(' <span class="badge s-draft">Sample</span>') : ''}${u.state === 'deleting' ? raw(' <span class="badge s-removed">Delete not finished</span>') : ''}</td><td>${u.role}</td><td class="brk">${u.email || ''}</td>
          <td>${verifiedWhen(u)}</td><td>${raw(statusBadge(u.status))}</td><td>${raw(riskBadge(u.risk_score))}</td>
          <td>${u.open_alerts || ''}</td><td>${u.open_reports || ''}</td><td class="lastip">${u.lastIp ? raw(html`<code>${u.lastIp}</code><div class="ipchks">${ipCheckChips(u.lastIpCheck)}</div>`) : raw('<span class="muted">None</span>')}</td><td>${u.last_login_at ? dateTime(u.last_login_at) : raw('<span class="muted">Never</span>')}</td><td>${date(u.created_at)}</td>
          <td class="nowrap"><button type="button" class="btn line sm" data-acct="${u.id}">Open</button>${canEdit('users.manage') && u.state !== 'deleting' ? raw(u.status === 'banned'
            ? html` <button type="button" class="btn line sm" data-quick="restore" data-id="${u.id}" data-name="${u.name || 'this account'}">Unblock</button>`
            : html` <button type="button" class="btn line sm danger-line" data-quick="ban" data-id="${u.id}" data-name="${u.name || 'this account'}">Block</button>`) : ''}</td></tr>`)) +
        pager(r.total, r.page, r.pageSize, 'accounts', q);
      $('#uf').addEventListener('submit', e => { e.preventDefault(); const n = new URLSearchParams(); for (const [k, v] of new FormData(e.target)) if (v) n.set(k, v); go('accounts', n); });
      wire(openAccount);
      // Block / Unblock straight from the list: the same action as in the account window, with a required reason.
      $$('[data-quick]', main).forEach(b => (b.onclick = () => {
        const k = b.dataset.quick, label = k === 'ban' ? 'Block' : 'Unblock';
        reasonDlg(`${label}: ${b.dataset.name}`, 'Reason (kept in the audit log)', async reason => {
          await api.post(`/api/admin/accounts/${b.dataset.id}/actions`, { action: k, reason });
          toast(k === 'ban' ? 'Account blocked. They are signed out and cannot sign in.' : 'Account unblocked. They can sign in again.');
          route();
        }, true, ACTIONS[k][1]);
      }));
    },

    async fraud(q) {
      const status = q.get('status') || 'open';
      const [alerts, shared] = await Promise.all([api.get(`/api/admin/fraud/alerts?status=${status}`), api.get('/api/admin/fraud/shared-ips?days=30')]);
      const blocked = await api.get('/api/admin/fraud/blocked-emails').catch(() => ({ results: [] }));
      main.innerHTML = h2('Fraud monitoring') + html`<p class="muted">Risk scores and alerts are signals for a person to review. A VPN, a proxy or a shared address is not proof of fraud on its own: families, offices and mobile networks share addresses, and many people use VPNs for privacy. Nothing here acts automatically.</p>
        <form class="filters-row" id="ipf"><label>Look up an IP address <input class="field" name="ip" placeholder="203.0.113.7"></label><button class="btn main sm">Look up</button></form><div id="ip-out"></div>
        <h3>Alerts</h3><div class="seg" role="group" aria-label="Status">${[['open', 'Open'], ['acknowledged', 'Acknowledged'], ['resolved', 'Resolved'], ['dismissed', 'Dismissed'], ['all', 'All']].map(([v, l]) => raw(html`<a class="${v === status ? 'on' : ''}" href="#fraud?status=${v}">${l}</a>`))}</div>` +
        table(['Raised', 'Account', 'Type', 'Severity', 'Risk', 'Status', 'Signals', ''], alerts.results.map(x => html`<tr><td>${dateTime(x.created_at)}</td><td>${x.name} <small class="muted">${x.role}</small></td><td>${alertKind(x.kind)}</td>
          <td>${raw(sevBadge(x.severity))}</td><td>${x.risk_score}</td><td>${x.status}${x.account_status !== 'active' ? ` (account ${x.account_status})` : ''}</td><td class="small">${(x.details.fired || []).join(', ')}</td>
          <td class="ractions"><button type="button" class="btn line sm" data-acct="${x.account_id}">Investigate</button>
          ${['open', 'acknowledged'].includes(x.status) ? raw(html`${x.status === 'open' ? raw(html`<button type="button" class="btn line sm" data-alert="${x.id}:acknowledged">Acknowledge</button>`) : ''}<button type="button" class="btn line sm" data-alert="${x.id}:resolved">Resolve</button><button type="button" class="btn line sm" data-alert="${x.id}:dismissed">Dismiss</button>`) : ''}</td></tr>`)) +
        html`<h3>Emails blocked from signing up</h3><p class="muted small">An email is blocked for 24 hours after more than 6 sign-up or code requests in an hour, or after 2 sign-ups cancelled for wrong codes in a day. Only a masked hint of the email is kept.</p>` +
        table(['Email', 'Reason', 'Blocked until', ''], blocked.results.map(x => html`<tr><td>${x.emailHint}</td><td>${x.reason}</td><td>${dateTime(x.blockedUntil)}</td><td><button type="button" class="btn line sm" data-unblock="${x.id}">Lift block</button></td></tr>`)) +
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
        '[data-unblock]': b => act(b, async () => { await api.post(`/api/admin/fraud/blocked-emails/${b.dataset.unblock}/release`); toast('Block lifted.'); route(); }),
        '[data-alert]': b => {
          const [id, s] = b.dataset.alert.split(':');
          reasonDlg({ acknowledged: 'Acknowledge alert', resolved: 'Resolve alert', dismissed: 'Dismiss alert' }[s], 'Note (optional)', async note => { await api.post(`/api/admin/fraud/alerts/${id}`, { status: s, note: note || undefined }); route(); }, false);
        },
      });
    },

    async alljobs(q) {
      const p = new URLSearchParams({ pageSize: 50, page: q.get('page') || 1 });
      for (const k of ['q', 'zip', 'source', 'status', 'category', 'state', 'sort', 'payBelow']) if (q.get(k)) p.set(k, q.get(k));
      if (q.get('zip') && q.get('radius')) p.set('radius', q.get('radius'));
      const asMap = q.get('view') !== 'table';
      const RADII = ['10', '25', '50', '100', '250', '500'];
      // "Find low pay jobs": one button for every job whose highest listed pay is under LOW_PAY dollars an hour.
      const LOW_PAY = 12, FEDERAL_MIN = 7.25, low = q.get('payBelow');
      const lowHref = (() => { const n = new URLSearchParams(q); n.delete('page');
        if (low) { n.delete('payBelow'); if (n.get('sort') === 'payLow') n.delete('sort'); } else { n.set('payBelow', String(LOW_PAY)); n.set('sort', 'payLow'); }
        return '#alljobs?' + n; })();
      const hourly = j => { const v = Number(j.pay_max) || Number(j.pay_min); return !v ? null : j.pay_unit === 'year' ? v / 2080 : v; };
      // The list and the filters are shown at once; the map (one point per place) is drawn when it arrives.
      const [r, cats] = await Promise.all([api.get(`/api/admin/jobs/all?${p}`), api.get('/api/admin/job-categories').catch(() => ({ results: [] }))]);
      const onMap = new Set(r.results.filter(j => j.lat != null).map(j => j.id));
      const optHtml = (k, v, l, dflt = '') => html`<option value="${v}" ${(q.get(k) || dflt) === v ? raw('selected') : ''}>${l}</option>`;
      const opt = (...a) => raw(optHtml(...a));   // optHtml for lists joined into one string
      const link = (k, v) => { const n = new URLSearchParams(q); v ? n.set(k, v) : n.delete(k); n.delete('page'); return '#alljobs?' + n; };
      const payText = j => {
        if (!Number(j.pay_min) && !Number(j.pay_max)) return 'Not listed';   // none, or 0 from a job site
        const f = v => (j.pay_unit === 'year' && v >= 1000 ? '$' + Math.round(v / 1000) + 'k' : '$' + Number(v).toFixed(Number(v) % 1 ? 2 : 0));
        return [j.pay_min, j.pay_max].filter(v => v != null).map(f).join('–') + (j.pay_unit === 'year' ? '/yr' : '/hr');
      };
      const sourceText = j => (j.source_type === 'employer' ? 'Posted here' : `Web · ${j.source_name || 'job site'}`);
      const pages = Math.max(1, Math.ceil(r.total / r.pageSize));
      const views = `<div class="seg-ctl" role="group" aria-label="View"><a href="${link('view', '')}" aria-current="${asMap}">Map and table</a><a href="${link('view', 'table')}" aria-current="${!asMap}">Table only</a></div>`;
      main.innerHTML = pageHead('All jobs', 'Every job on SkiledJob: jobs employers posted here and jobs collected from job sites. Use Job moderation or Job collection to approve, reject or take jobs down.', views + (canEdit('jobs.moderate') ? ' <button type="button" class="btn main sm" id="aj-post">Post a job</button>' : '')) +
        `<div class="kpis">${kpi('Open jobs', num(r.counts.published), 'Published now', 'jobs', link('status', ''))}${kpi('Posted here', num(r.counts.employer), 'Open jobs from employers on SkiledJob', 'admins', '#alljobs?source=employer')}${kpi('From job sites', num(r.counts.aggregated), 'Open jobs collected from the web', 'globe', '#alljobs?source=aggregated')}${kpi('Waiting for approval', num(r.counts.waiting), `${num(r.counts.all)} jobs in total, any status`, 'shield', '#alljobs?status=pending_approval')}</div>` +
        html`<section class="panel"><form class="filters-row" id="aj-f">
          <label>Search <input class="field" name="q" value="${q.get('q') || ''}" placeholder="Title, company, city or ZIP"></label>
          <label>Near ZIP code <input class="field" name="zip" value="${q.get('zip') || ''}" inputmode="numeric" pattern="\\d{5}" maxlength="5" placeholder="60601" style="width:7em" title="Jobs within the distance of this ZIP code"></label>
          <label>Within <select class="field" name="radius">${raw(RADII.map(v => optHtml('radius', v, `${v} miles`, '25')).join(''))}</select></label>
          <label>Source <select class="field" name="source">${opt('source', '', 'All sources')}${opt('source', 'employer', 'Posted here')}${opt('source', 'aggregated', 'From job sites')}</select></label>
          <label>Status <select class="field" name="status">${opt('status', 'published', 'Published', 'published')}${opt('status', 'pending_approval', 'Waiting for approval', 'published')}${opt('status', 'paused', 'Paused', 'published')}${opt('status', 'filled', 'Filled', 'published')}${opt('status', 'expired', 'Expired / closed', 'published')}${opt('status', 'rejected', 'Rejected', 'published')}${opt('status', 'draft', 'Draft', 'published')}${opt('status', 'all', 'Any status', 'published')}</select></label>
          <label>Category <select class="field" name="category">${opt('category', '', 'All categories')}${raw(cats.results.map(c => optHtml('category', c.slug, c.name)).join(''))}${opt('category', 'none', 'No category')}</select></label>
          <label>State <select class="field" name="state">${opt('state', '', 'All states')}${raw(r.states.map(s => optHtml('state', s, s)).join(''))}</select></label>
          <label>Sort <select class="field" name="sort">${opt('sort', '', 'Newest')}${opt('sort', 'oldest', 'Oldest')}${opt('sort', 'pay', 'Highest pay')}${opt('sort', 'payLow', 'Lowest pay')}${opt('sort', 'title', 'Title A–Z')}</select></label>
          ${low ? raw(html`<label>Pay under ($/hr) <input class="field" name="payBelow" type="number" min="1" max="200" step="0.25" value="${low}" style="width:8em"></label>`) : ''}
          <button class="btn main sm">Show</button>
          <a class="btn ${low ? 'main' : 'line'} sm" id="aj-low" href="${lowHref}" aria-pressed="${low ? 'true' : 'false'}">${low ? 'Show all pay' : `Find low pay jobs (under $${LOW_PAY}/hr)`}</a></form>
          <p class="count">${num(r.total)} ${r.total === 1 ? 'job' : 'jobs'}${r.area ? ` within ${r.area.radius} miles of ${r.area.zip} (${r.area.city}, ${r.area.state})` : ''}${low ? ` with pay under $${low}/hr (yearly pay counted as 2,080 hours; jobs with no listed pay are left out)` : ''}${asMap ? raw(' · <span id="aj-mapcount">loading the map…</span>') : ''}${pages > 1 ? ` · table page ${r.page} of ${pages}` : ''}</p>` +
        (asMap ? `<div class="loc-legend"><span><i style="background:#099065"></i>Posted here</span><span><i style="background:#2f4ff0"></i>From job sites</span><span><i class="ring" style="border-color:#9aa1ad"></i>Not published (waiting, closed…)</span></div><div id="aj-map" class="loc-map" role="region" aria-label="Map of jobs. The table below lists the same jobs."></div>` : '') +
        (table(['Job', 'Company', 'Source', 'Category', 'Location', 'Pay', 'Status', 'Posted', ''], r.results.map(j => html`<tr>
          <td><b>${j.title}</b>${j.employment_type ? raw(html`<br><span class="muted small">${j.employment_type.replace('_', ' ')}</span>`) : ''}</td>
          <td>${j.company || ''}</td><td>${sourceText(j)}</td><td>${j.category_name || raw('<span class="muted">None</span>')}</td>
          <td>${j.city ? `${j.city}, ${j.state} ${j.zip}` : ''}</td><td>${payText(j)}${hourly(j) != null && hourly(j) < FEDERAL_MIN ? raw(html`<br><span class="badge warn" title="Under the federal minimum wage of $7.25 an hour. It may be a tipped job or a mistake in the listing.">Under $7.25 minimum</span>`) : ''}</td><td>${raw(badge(j.status))}</td>
          <td>${date(j.posted_at || j.published_at || j.created_at)}</td>
          <td class="nowrap">${onMap.has(j.id) ? raw(html`<button type="button" class="btn line sm" data-pin="${j.id}">Map</button> `) : ''}${j.status === 'published' ? raw(html`<a class="btn line sm" href="${site(`/job.html?id=${j.id}`)}" target="_blank" rel="noopener">View</a> `) : ''}${j.source_type === 'aggregated' && j.original_job_url ? raw(html`<a class="btn line sm" href="${j.original_job_url}" target="_blank" rel="noopener noreferrer">Original</a> `) : ''}${j.source_type === 'employer' && can('users.manage') ? raw(html`<button type="button" class="btn line sm" data-acct="${j.employer_id}">Employer</button>`) : ''}</td></tr>`))) +
        (pages > 1 ? html`<nav class="pager" aria-label="Pages">${r.page > 1 ? raw(html`<a class="btn line sm" href="${link('page', String(r.page - 1))}">Previous</a>`) : ''}<span>Page ${r.page} of ${pages}</span>${r.page < pages ? raw(html`<a class="btn line sm" href="${link('page', String(r.page + 1))}">Next</a>`) : ''}</nav>` : '') + '</section>';
      if (asMap) {
        const box = $('#aj-map'), count = $('#aj-mapcount');
        box.classList.add('loading-map');
        Promise.all([api.get(`/api/admin/jobs/map?${p}`), loadLeaflet()]).then(([mp]) => {
          if (!box.isConnected) return;   // the admin went to another page meanwhile
          box.classList.remove('loading-map');
          if (count) count.textContent = `${num(mp.jobs)} on the map`;
          const map = L.map(box, { scrollWheelZoom: false, preferCanvas: true, zoomSnap: 0.1 }).setView([42, -45], 3);
          wheelZoom(map);
          simpleBase(map);
          const EMP_LABEL = { full_time: 'Full-time', part_time: 'Part-time', temporary: 'Temporary', occasional: 'Occasional', live_in: 'Live-in', contract: 'Contract' };
          const WORK_LABEL = { onsite: 'On site', hybrid: 'Hybrid', remote: 'Remote' };
          const payText = j => (j.pay_min == null && j.pay_max == null ? 'Pay not listed' : [j.pay_min, j.pay_max].filter(v => v != null).map(v => '$' + Number(v).toLocaleString('en-US')).join('–') + (j.pay_unit === 'year' ? '/yr' : '/hr'));
          const bounds = [], pins = new Map(), key = (lat, lng, k) => `${lat},${lng},${k}`;
          // One job's details, read when it is chosen (sending them for every job would be too big).
          const showJob = async (pop, id, back) => {
            pop.setContent('Loading…');
            try {
              const j = await api.get(`/api/admin/jobs/map/${id}`);
              const extra = [EMP_LABEL[j.employment_type], WORK_LABEL[j.work_arrangement], j.positions > 1 ? `${j.positions} positions` : '', j.closes ? `closes ${date(j.closes)}` : ''].filter(Boolean).join(' · ');
              pop.setContent(html`<div class="map-pop">${back ? raw('<button type="button" class="linkish" data-back>← All jobs here</button><br>') : ''}<b>${j.title}</b><br>${j.company || ''}<br>${j.city}, ${j.state} ${j.zip}<br>${payText(j)} · ${j.category_name || 'No category'}${extra ? raw(html`<br>${extra}`) : ''}<br>${j.source_type === 'employer' ? 'Posted here' : 'From ' + (j.source_name || 'a job site')} · ${STATUS[j.status] || j.status} · posted ${date(j.posted)}
                <br><a href="${site(`/job.html?id=${j.id}`)}" target="_blank" rel="noopener">Open the job</a>${j.original_job_url ? raw(html` · <a href="${j.original_job_url}" target="_blank" rel="noopener noreferrer">Original posting</a>`) : ''}</div>`);
              if (back) pop.getElement()?.querySelector('[data-back]')?.addEventListener('click', back);
            } catch { pop.setContent('The job could not be loaded.'); }
          };
          // A place: its only job straight away, or the list of its jobs (10 at a time) to choose from.
          const showPlace = (lat, lng, k) => {
            const pop = L.popup({ maxWidth: 320 }).setLatLng([lat, lng]).setContent('Loading…').openOn(map);
            const list = async pg => {
              pop.setContent('Loading…');
              try {
                const at = await api.get(`/api/admin/jobs/map/at?${p}&lat=${lat}&lng=${lng}&kind=${k}&page=${pg}`);
                if (at.total === 1) return showJob(pop, at.results[0].id);
                const pages = Math.max(1, Math.ceil(at.total / at.pageSize));
                pop.setContent(html`<div class="map-pop"><b>${num(at.total)} jobs here</b><ul class="map-list">${raw(at.results.map(j => html`<li><button type="button" class="linkish" data-job="${j.id}">${j.title}</button><br><span class="muted small">${j.company || ''}</span></li>`).join(''))}</ul>${pages > 1 ? raw(html`<div class="map-pager">${pg > 1 ? raw('<button type="button" class="linkish" data-pg="-1">← Previous</button>') : ''}<span>Page ${pg} of ${pages}</span>${pg < pages ? raw('<button type="button" class="linkish" data-pg="1">Next →</button>') : ''}</div>`) : ''}</div>`);
                const el = pop.getElement();
                el?.querySelectorAll('[data-job]').forEach(b => b.addEventListener('click', () => showJob(pop, b.dataset.job, () => list(pg))));
                el?.querySelectorAll('[data-pg]').forEach(b => b.addEventListener('click', () => list(pg + Number(b.dataset.pg))));
              } catch { pop.setContent('The jobs could not be loaded.'); }
            };
            list(1);
          };
          for (const [lat, lng, k, n] of mp.places) {
            const color = k & 1 ? '#099065' : '#2f4ff0', live = !!(k & 2);
            bounds.push([lat, lng]);
            const m = L.circleMarker([lat, lng], { radius: n >= 100 ? 4.5 : n >= 10 ? 3.5 : 3, color: live ? '#fff' : color, weight: live ? 0.8 : 1.2, fillColor: live ? color : '#fff', fillOpacity: 0.95 })
              .on('click', () => showPlace(lat, lng, k))
              .addTo(map);
            pins.set(key(lat, lng, k), m);
          }
          // Near a ZIP code: the searched area as a circle around the ZIP centre, and the map fitted to it.
          const area = mp.area && L.circle([mp.area.lat, mp.area.lng], { radius: mp.area.radius * 1609.344, color: '#138662', weight: 1.5, fillColor: '#138662', fillOpacity: 0.05, interactive: false }).addTo(map);
          if (area) L.marker([mp.area.lat, mp.area.lng], { title: `ZIP ${mp.area.zip}`, keyboard: false }).addTo(map).bindTooltip(`ZIP ${mp.area.zip} · ${mp.area.city}, ${mp.area.state}`);
          // Fit the jobs that are in America or Europe (never zoomed out to Asia), or the ZIP code's circle.
          const fit = () => { if (area) { map.fitBounds(area.getBounds(), { padding: [12, 12] }); return; } openOnAmericaEurope(map, bounds, 11); lockToUsEurope(map); };
          fit(); requestAnimationFrame(fit); setTimeout(fit, 300);
          // "Map" in the table: go to the job's place and show that job.
          main.querySelectorAll('[data-pin]').forEach(b => b.addEventListener('click', () => {
            const j = r.results.find(x => x.id === b.dataset.pin); if (!j || j.lat == null) return;
            box.scrollIntoView({ behavior: 'smooth', block: 'center' });
            map.setView([j.lat, j.lng], Math.max(map.getZoom(), 12));
            const pop = L.popup({ maxWidth: 320 }).setLatLng([j.lat, j.lng]).setContent('Loading…').openOn(map);
            showJob(pop, j.id, pins.has(key(j.lat, j.lng, j.map_kind)) ? () => { map.closePopup(pop); showPlace(j.lat, j.lng, j.map_kind); } : null);
          }));
        }).catch(() => { box.classList.remove('loading-map'); box.textContent = 'The map could not load. The table below lists the same jobs.'; if (count) count.textContent = 'the map could not load'; });
      }
      $('#aj-f').addEventListener('submit', e => {
        e.preventDefault();
        const n = new URLSearchParams();
        if (!asMap) n.set('view', 'table');
        for (const [k, v] of new FormData(e.target)) if (String(v).trim() && !(k === 'status' && v === 'published')) n.set(k, String(v).trim());
        // The distance only means something with a ZIP code.
        if (!n.get('zip')) n.delete('radius');
        else if (!/^\d{5}$/.test(n.get('zip'))) { toast('Enter a 5-digit ZIP code.'); e.target.elements.zip.focus(); return; }
        location.hash = 'alljobs' + (String(n) ? '?' + n : '');
      });
      wire(openAccount);
      $('#aj-post')?.addEventListener('click', () => postJobDlg(cats.results || []));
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
          const card = b.closest('article'), remove = status !== 'all';
          if (action === 'approve') return act(b, async () => { await api.post(`/api/admin/jobs/${id}/moderate`, { action }); toast('Job approved and published.'); markDone(card, 'Approved and published', { remove }); });
          reasonDlg(action === 'reject' ? 'Reject this job' : 'Take this job down', 'Note for the employer (they will see it)', async note => { await api.post(`/api/admin/jobs/${id}/moderate`, { action, note }); toast('Done. The employer has been told.'); markDone(card, action === 'reject' ? 'Rejected' : 'Taken down', { remove }); });
        },
      });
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
          if (s === 'reviewing') return act(b, async () => { await api.post(`/api/admin/reports/${id}`, { status: s }); route(); refreshTasks({ force: true }); });
          reasonDlg(s === 'resolved' ? 'Resolve report' : 'Dismiss report', 'What was done (optional)', async note => { await api.post(`/api/admin/reports/${id}`, { status: s, resolutionNote: note || undefined }); route(); refreshTasks(); }, false);
        },
      });
    },

    // ---------- Feedback and "Contact us" messages from the site: permission reports.review ----------
    async feedback(q) {
      const status = ['new', 'read', 'done', 'all'].includes(q.get('status')) ? q.get('status') : 'new';
      const { results, counts } = await api.get(`/api/admin/feedback?status=${status}`);
      const KIND = { feedback: 'Feedback', question: 'Question', safety: 'Safety concern', business: 'Listing a business', press: 'Press', other: 'Other' };
      const seg = [['new', 'New'], ['read', 'Read'], ['done', 'Done'], ['all', 'All']];
      main.innerHTML = h2('Feedback') + html`<p class="muted">Messages people send with "Send feedback" (on every page) and the Help page's "Contact us" form. Reply from your own email when they leave an address.</p>
        <div class="seg" role="group" aria-label="Status">${seg.map(([v, l]) => raw(html`<a class="${v === status ? 'on' : ''}" href="#feedback?status=${v}">${l}${v !== 'all' && counts[v] ? ` (${counts[v]})` : ''}</a>`))}</div>` +
        (results.length ? html`<div class="cards-list">${results.map(f => raw(html`<article class="item"><div class="rhead"><h3>${KIND[f.kind] || f.kind}${f.rating ? ` · ${'★'.repeat(f.rating)}${'☆'.repeat(5 - f.rating)}` : ''}</h3>${raw(badge(f.status === 'new' ? 'submitted' : f.status === 'read' ? 'under_review' : 'accepted', f.status))}</div>
          <p class="meta">${dateTime(f.createdAt)} · ${f.member ? `${f.member.name} (${f.member.role === 'employer' ? 'employer' : 'job seeker'})` : (f.name || 'Visitor')}${f.email ? raw(html` · <a href="mailto:${f.email}">${f.email}</a>`) : ''}${f.page ? ` · from ${f.page}` : ''}</p>
          <blockquote>${f.message}</blockquote>
          ${f.showcase ? raw(html`<p class="fb-show on">On the home page${f.showcase.name ? ` as "${f.showcase.name}"` : ''} since ${date(f.showcase.at)}</p>`) : f.mayPublish ? raw(html`<p class="fb-show">Agreed to be shown on the site</p>`) : ''}
          <div class="ractions">${f.showcase ? raw(html`<button type="button" class="btn line sm" data-fbshow="${f.id}:off">Take off the home page</button>`) : f.mayPublish ? raw(html`<button type="button" class="btn main sm" data-fbshow="${f.id}:on" data-fbname="${(f.member?.name || f.name || '').trim().split(/\s+/)[0] || ''}">Show on home page</button>`) : ''}
          ${f.member && can('users.manage') ? raw(html`<button type="button" class="btn line sm" data-acct="${f.member.id}">Open account</button>`) : ''}
          ${f.status !== 'read' ? raw(html`<button type="button" class="btn line sm" data-fb="${f.id}:read">Mark read</button>`) : ''}${f.status !== 'done' ? raw(html`<button type="button" class="btn main sm" data-fb="${f.id}:done">Done</button>`) : raw(html`<button type="button" class="btn line sm" data-fb="${f.id}:new">Mark new</button>`)}</div></article>`))}</div>` : empty('No messages here.'));
      wire({
        ...openAccount,
        '[data-fb]': b => { const [id, s] = b.dataset.fb.split(':'); return act(b, async () => { await api.post(`/api/admin/feedback/${id}`, { status: s }); route(); }); },
        // Home page "What people say": only the words, the stars and the name typed here (a first name, or empty).
        '[data-fbshow]': b => { const [id, how] = b.dataset.fbshow.split(':');
          if (how === 'off') return act(b, async () => { await api.post(`/api/admin/feedback/${id}/showcase`, { show: false }); toast('Taken off the home page.'); route(); });
          openDlg(html`<form novalidate><h2>Show on the home page</h2><p class="sub">The message and its stars appear in "What people say" on the home page, with the name below and "Job seeker", "Employer" or "Visitor". Never an email or a full name.</p>
            <div class="fieldwrap"><label class="lab" for="fbs-n">Name to show (a first name, or leave empty)</label><input class="field" id="fbs-n" name="name" maxlength="40" value="${b.dataset.fbname}"></div>
            <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Show it</button></div></form>`, async f => {
            await api.post(`/api/admin/feedback/${id}/showcase`, { show: true, name: f.elements.name.value.trim() || null }); toast('Shown on the home page.'); route(); }); },
      });
    },

    // ---------- Messages from the company site's Contact page (com.skiledjob.com/contact): Super Admin ----------
    // ---------- Ghost accounts (Super Admin): employer accounts run by Super Admins to find fraud ----------
    async ghosts(q) {
      if (q.get('id')) return ghostDetail(q.get('id'), q);
      const { results } = await api.get('/api/admin/ghosts');
      main.innerHTML = pageHead('Ghost accounts', 'Accounts run by Super Admins to find fraud: one made-up person as an employer and, if you add it, as a job seeker. A ghost account and its jobs never appear in search, on the map, in lists or on employer pages: only members you invite see its jobs, and only employers you choose see its job seeker side. It cannot sign in and receives no email. What members do with it is shown here as signs to review, not proof.', '<button type="button" class="btn main" id="g-new">New ghost account</button>') +
        (results.length ? table(['Ghost account', 'Area', 'Open jobs', 'Invited', 'Applied', 'Messaged', 'Reported', 'Hidden from', ''], results.map(g => html`<tr>
          <td><a href="#ghosts?id=${g.id}">${g.org_name || `${g.first_name} ${g.last_name}`}</a><br><small class="muted">${g.first_name} ${g.last_name} · since ${date(g.created_at)}</small></td>
          <td>${g.city ? `${g.city}, ${g.state} ${g.zip}` : g.zip || ''}</td><td class="num">${g.open_jobs}</td><td class="num">${g.invitations}</td>
          <td class="num">${g.applied}</td><td class="num">${g.messaged}</td><td class="num">${g.reported}</td><td class="num">${g.hidden_from}</td>
          <td><a class="btn line sm" href="#ghosts?id=${g.id}">Open</a></td></tr>`)) : empty('No ghost accounts yet. Make one, post a job near a member you want to check, and invite them.'));
      $('#g-new').addEventListener('click', async () => { const cats = await jobCats(); openDlg(html`<form novalidate class="dlg-wide"><h2>New ghost account</h2>
        <p class="sub">An employer account nobody can sign in to. Its name is what invited members see. Choose the ZIP code of the area it seems to be in; each job can have its own ZIP code.</p>
        <div class="grid2"><div class="fieldwrap"><label class="lab" for="g-fn">First name</label><input class="field" id="g-fn" name="firstName" maxlength="60"></div>
        <div class="fieldwrap"><label class="lab" for="g-ln">Last name</label><input class="field" id="g-ln" name="lastName" maxlength="60"></div></div>
        <div class="grid2"><div class="fieldwrap"><label class="lab" for="g-on">Organization (optional)</label><input class="field" id="g-on" name="orgName" maxlength="120"></div>
        <div class="fieldwrap"><label class="lab" for="g-ot">Kind of employer</label><select class="field" id="g-ot" name="orgType"><option value="family">Family</option><option value="agency">Agency</option><option value="facility">Facility</option><option value="business" selected>Business</option><option value="other">Other</option></select></div></div>
        <div class="fieldwrap"><label class="lab" for="g-zip">ZIP code</label><input class="field" id="g-zip" name="zip" inputmode="numeric" maxlength="5"></div>
        ${raw(contactFields())}
        <label class="check"><input type="checkbox" name="asSeeker" id="g-as" checked> Also make the job seeker side (the same person, looking for work)</label>
        <div id="g-sk">${raw(seekerFields({}, cats))}</div>
        <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Create</button></div></form>`, async f => {
        const v = n => f.elements[n].value.trim();
        const asSeeker = f.elements.asSeeker.checked;
        const r = await api.post('/api/admin/ghosts', { firstName: v('firstName'), lastName: v('lastName'), orgName: v('orgName') || undefined, orgType: v('orgType'), zip: v('zip'),
          ...contactBody(f), asSeeker, ...(asSeeker ? { seeker: seekerBody(f) } : {}) });
        toast(asSeeker ? 'Ghost account created. Upload a resume and choose which employers see the job seeker side.' : 'Ghost account created.'); go('ghosts', new URLSearchParams({ id: r.id }));
      });
      $('#g-as')?.addEventListener('change', e => { $('#g-sk').hidden = !e.target.checked; }); });
    },

    async 'company-messages'(q) {
      const status = ['new', 'read', 'replied', 'archived', 'all'].includes(q.get('status')) ? q.get('status') : 'new';
      const { results, counts } = await api.get(`/api/admin/company-messages?status=${status}`);
      const seg = [['new', 'New'], ['read', 'Read'], ['replied', 'Replied'], ['archived', 'Archived'], ['all', 'All']];
      const BADGE = { new: 'submitted', read: 'under_review', replied: 'accepted', archived: 'rejected' };
      const now = t => { try { return new Date().toLocaleTimeString('en-US', { timeZone: t, hour: 'numeric', minute: '2-digit' }); } catch { return ''; } };
      main.innerHTML = h2('Company messages') + html`<p class="muted">People who wrote to SkiledJob on the company site's Contact page. Reply from your own email. Only Super Admins see this page.</p>
        <div class="seg" role="group" aria-label="Status">${seg.map(([v, l]) => raw(html`<a class="${v === status ? 'on' : ''}" href="#company-messages?status=${v}">${l}${v !== 'all' && counts[v] ? ` (${counts[v]})` : ''}</a>`))}</div>` +
        (results.length ? html`<div class="cards-list">${results.map(m => raw(html`<article class="item"><div class="rhead"><h3>${m.full_name}</h3>${raw(badge(BADGE[m.status] || 'submitted', m.status))}</div>
          <p class="meta">${dateTime(m.created_at)} · <a href="mailto:${m.email}">${m.email}</a> · <a href="${m.linkedin_url}" target="_blank" rel="noopener noreferrer">LinkedIn profile</a></p>
          <dl class="cm-facts"><div><dt>Lives in</dt><dd>${m.country}</dd></div><div><dt>Citizenship</dt><dd>${m.citizenship}</dd></div>
            <div><dt>Time zone</dt><dd>${m.time_zone}${now(m.time_zone) ? ` (now ${now(m.time_zone)})` : ''}</dd></div><div><dt>Best time to talk</dt><dd>${m.best_time || '—'}</dd></div></dl>
          <h4>About them</h4><blockquote>${m.about}</blockquote>
          <h4>How they would work with us</h4><blockquote>${m.approach}</blockquote>
          <div class="ractions">${m.status === 'new' ? raw(html`<button type="button" class="btn line sm" data-cm="${m.id}:read">Mark read</button>`) : ''}
          ${m.status !== 'replied' ? raw(html`<button type="button" class="btn main sm" data-cm="${m.id}:replied">Replied</button>`) : ''}
          ${m.status !== 'archived' ? raw(html`<button type="button" class="btn line sm" data-cm="${m.id}:archived">Archive</button>`) : raw(html`<button type="button" class="btn line sm" data-cm="${m.id}:new">Mark new</button>`)}</div></article>`))}</div>` : empty('No messages here.'));
      wire({
        '[data-cm]': b => { const [id, s] = b.dataset.cm.split(':'); return act(b, async () => { await api.post(`/api/admin/company-messages/${id}`, { status: s }); route(); }); },
      });
    },

    // ---------- Applications to jobs employers posted on SkiledJob: permission applications.manage ----------
    async applications(q) {
      const status = ['submitted', 'under_review', 'shortlisted', 'interview', 'accepted', 'rejected', 'withdrawn', 'all'].includes(q.get('status')) ? q.get('status') : 'all';
      const page = Math.max(1, Number(q.get('page')) || 1);
      const p = new URLSearchParams({ status, page, pageSize: 50 });
      if (q.get('q')) p.set('q', q.get('q'));
      const r = await api.get(`/api/admin/applications?${p}`);
      const LABEL = { submitted: 'New', under_review: 'Reviewing', shortlisted: 'Shortlisted', interview_requested: 'Interview asked', interview_scheduled: 'Interview set', accepted: 'Hired', rejected: 'Not selected', withdrawn: 'Withdrawn' };
      const SETTABLE = ['submitted', 'under_review', 'shortlisted', 'accepted', 'rejected'];
      const seg = [['all', 'All'], ['submitted', 'New'], ['under_review', 'Reviewing'], ['shortlisted', 'Shortlisted'], ['interview', 'Interview'], ['accepted', 'Hired'], ['rejected', 'Not selected'], ['withdrawn', 'Withdrawn']];
      const all = Object.values(r.counts).reduce((a, b) => a + b, 0);
      const link = s => { const n = new URLSearchParams(); if (s !== 'all') n.set('status', s); if (q.get('q')) n.set('q', q.get('q')); return '#applications' + (String(n) ? '?' + n : ''); };
      const edit = canEdit('applications.manage');
      main.innerHTML = pageHead('Applications', "Every application to jobs employers posted on SkiledJob. Change a status when an employer can't, or to fix a mistake: the applicant is told, as when the employer changes it, and the change is kept in the history and the audit log.") +
        html`<div class="seg" role="group" aria-label="Status">${seg.map(([v, l]) => raw(html`<a class="${v === status ? 'on' : ''}" href="${link(v)}">${l} (${v === 'all' ? all : v === 'interview' ? (r.counts.interview_requested || 0) + (r.counts.interview_scheduled || 0) : (r.counts[v] || 0)})</a>`))}</div>
        <form class="filters-row" id="ap-f" role="search"><input class="field" name="q" style="min-width:min(100%,380px)" value="${q.get('q') || ''}" placeholder="Search applicant, email, job title or employer" aria-label="Search applications"><button class="btn line sm">Search</button></form>` +
        (r.results.length ? table(['Applicant', 'Job', 'Employer', 'Applied', 'Status', ''], r.results.map(a => html`<tr>
          <td>${a.applicant.email ? raw(html`<button type="button" class="linkish" data-acct="${a.applicant.id}">${a.applicant.name}</button><br><small class="muted">${a.applicant.email}</small>`) : a.applicant.name}</td>
          <td><a href="${site(`/job.html?id=${a.job.id}`)}" target="_blank" rel="noopener">${a.job.title}</a>${a.hasResume ? raw(' <small class="muted">· resume</small>') : ''}</td>
          <td><button type="button" class="linkish" data-acct="${a.employer.id}">${a.employer.name}</button></td>
          <td>${dateTime(a.appliedAt)}</td>
          <td>${raw(badge(a.status, LABEL[a.status] || a.status))}</td>
          <td class="nowrap">${edit && a.status !== 'withdrawn' ? raw(html`<select class="field sm" data-ap-set="${a.id}" aria-label="Change status of ${a.applicant.name}'s application"><option value="">Change status…</option>${raw(SETTABLE.filter(s => s !== a.status).map(s => html`<option value="${s}">${LABEL[s]}</option>`).join(''))}</select> `) : ''}<button type="button" class="btn line sm" data-ap-hist="${a.id}">History</button></td></tr>`))
          + pager(r.total, page, 50, 'applications', q) : empty('No applications here.'));
      $('#ap-f').addEventListener('submit', e => {
        e.preventDefault();
        const n = new URLSearchParams(); if (status !== 'all') n.set('status', status);
        const v = e.target.elements.q.value.trim(); if (v) n.set('q', v);
        location.hash = 'applications' + (String(n) ? '?' + n : '');
      });
      wire(openAccount);
      $$('[data-ap-set]', main).forEach(sel => sel.addEventListener('change', () => {
        const to = sel.value; if (!to) return;
        const a = r.results.find(x => x.id === sel.dataset.apSet);
        sel.value = '';
        reasonDlg(`Set to "${LABEL[to]}"`, 'Reason (kept in the history and the audit log)', async why => {
          await api.post(`/api/admin/applications/${a.id}/status`, { status: to, note: why });
          toast('Status changed.'); route();
        }, true, `${a.applicant.name}'s application for ${a.job.title} (${a.employer.name}) is now "${LABEL[a.status]}". ${to === 'rejected' ? 'Any planned interview is cancelled. ' : ''}${to === 'submitted' ? 'The applicant is not notified when it goes back to New.' : 'The applicant is notified.'}`);
      }));
      $$('[data-ap-hist]', main).forEach(b => b.addEventListener('click', () => act(b, async () => {
        const a = r.results.find(x => x.id === b.dataset.apHist);
        const h = await api.get(`/api/admin/applications/${a.id}/history`);
        openDlg(html`<form><h2>History</h2><p class="sub">${a.applicant.name} · ${a.job.title} · ${a.employer.name}</p>
          ${raw(table(['When', 'Change', 'By', 'Note'], h.results.map(x => html`<tr><td>${dateTime(x.at)}</td><td>${x.from ? `${LABEL[x.from] || x.from} → ` : ''}${LABEL[x.to] || x.to}</td><td>${x.by}</td><td>${x.note || ''}</td></tr>`)) || empty('Applied; no changes yet.'))}
          <div class="dlg-actions"><button type="button" class="btn line" data-close>Close</button></div></form>`, () => {});
      })));
    },

    // ---------- Applications for SkiledJob's own jobs (com.skiledjob.com/careers): Super Admin ----------
    async 'company-applications'(q) {
      const status = ['new', 'reviewing', 'interview', 'hired', 'rejected', 'archived', 'all'].includes(q.get('status')) ? q.get('status') : 'new';
      const [{ results, counts }, { value: acct }] = await Promise.all([api.get(`/api/admin/company-applications?status=${status}`), api.get('/api/admin/company-jobs')]);
      const seg = [['new', 'New'], ['reviewing', 'Reviewing'], ['interview', 'Interview'], ['hired', 'Hired'], ['rejected', 'Not selected'], ['archived', 'Archived'], ['all', 'All']];
      const LABEL = Object.fromEntries(seg);
      const BADGE = { new: 'submitted', reviewing: 'under_review', interview: 'under_review', hired: 'accepted', rejected: 'rejected', archived: 'rejected' };
      const kb = n => (n ? `${Math.max(1, Math.round(n / 1024))} KB` : '');
      const HEARD = { linkedin: 'LinkedIn', skiledjob: 'SkiledJob job board', search: 'Search engine', referral: 'A friend or someone at SkiledJob', social: 'Social media', other: 'Other' };
      const post = acct.employer_id
        ? '<button type="button" class="btn main sm" id="ca-post">Post a job at SkiledJob</button>'
        : '<a class="btn line sm" href="#settings">Link the company jobs account first</a>';
      // A list on the left; the chosen application in full on the right (#company-applications?status=…&id=…).
      const sel = results.find(a => String(a.id) === q.get('id')) || results[0];
      const initials = a => `${a.first_name[0] || ''}${a.last_name[0] || ''}`.toUpperCase();
      const avatar = (a, cls) => (a.has_photo
        ? html`<span class="ca-av ${cls}"><img src="/api/admin/company-applications/${a.id}/photo?v=${encodeURIComponent(a.photo_at || '')}" alt=""></span>`
        : html`<span class="ca-av ${cls}" aria-hidden="true">${initials(a)}</span>`);
      const place = n => (!n ? '' : n.private ? 'Local network' : n.unavailable ? '' : [n.city, n.region, n.country].filter(Boolean).join(', '));
      const flagged = n => !!(n && (n.vpn || n.proxy || n.tor || n.datacenter));
      const yn = v => (v == null ? raw('<span class="ca-flag unk">Unknown</span>') : v ? raw('<span class="ca-flag yes">Yes</span>') : raw('<span class="ca-flag no">No</span>'));
      const network = a => {
        const n = a.network;
        if (!n) return html`<p class="muted">No IP address was recorded for this application.</p>`;
        if (n.private) return html`<p class="muted">Sent from a local or private network (${a.ip}), so there is nothing to look up. This happens when testing on your own computer.</p>`;
        if (n.unavailable) return html`<p class="muted">IP ${a.ip}. The VPN / proxy check is not available right now${n.provider === 'none' ? ' (no IP intelligence provider is set on the server: IPINTEL_DRIVER)' : ''}.</p>`;
        return html`<dl class="cm-facts ca-net"><div><dt>Applied from</dt><dd>${place(n) || 'Unknown'} <small class="muted">(approximate, from the IP)</small></dd></div>
          <div><dt>IP address</dt><dd><code>${a.ip}</code></dd></div><div><dt>VPN</dt><dd>${yn(n.vpn)}</dd></div><div><dt>Proxy</dt><dd>${yn(n.proxy)}</dd></div>
          <div><dt>Tor</dt><dd>${yn(n.tor)}</dd></div><div><dt>Data center / hosting</dt><dd>${yn(n.datacenter)}</dd></div></dl>
          <p class="ca-note">Checked by ${n.provider}${n.checkedAt ? ` on ${dateTime(n.checkedAt)}` : ''}. These are indicators only: a VPN, proxy or shared network does not prove fraud.</p>`;
      };
      const detail = a => html`<section class="ca-detail item" aria-label="Application">
        <div class="ca-top">${raw(avatar(a, 'lg'))}
          <div class="ca-who"><div class="rhead"><h3>${a.first_name} ${a.last_name}</h3>${raw(badge(BADGE[a.status] || 'submitted', LABEL[a.status] || a.status))}</div>
            <p class="meta">Applied for <b>${a.job_title}</b> · ${dateTime(a.created_at)}</p>
            <div class="ca-photo-act"><label class="btn line sm">${a.has_photo ? 'Change photo' : 'Upload photo'}<input type="file" accept="image/jpeg,image/png,image/webp" data-ca-photo="${a.id}" hidden></label>
              ${a.has_photo ? raw(html`<button type="button" class="btn line sm" data-ca-unphoto="${a.id}">Remove photo</button> <small class="muted">${a.photo_source === 'admin' ? 'Uploaded by an admin' : 'Added by the applicant'}</small>`) : raw('<small class="muted">No photo yet</small>')}</div></div></div>
        <h4>Contact and details</h4>
        <dl class="cm-facts"><div><dt>Email</dt><dd><a href="mailto:${a.email}">${a.email}</a></dd></div><div><dt>Phone</dt><dd>${a.phone || '—'}</dd></div>
          <div><dt>LinkedIn</dt><dd>${a.linkedin_url ? raw(html`<a href="${a.linkedin_url}" target="_blank" rel="noopener noreferrer">Profile</a>`) : '—'}</dd></div>
          <div><dt>Resume</dt><dd>${a.has_resume ? raw(html`<a href="/api/admin/company-applications/${a.id}/resume" target="_blank" rel="noopener">${a.resume_name || 'resume.pdf'}</a> <small>${kb(a.resume_size)}</small>`) : 'Not attached'}</dd></div>
          <div><dt>Salary expectation</dt><dd>${a.salary_expectation || '—'}</dd></div><div><dt>Heard about it from</dt><dd>${HEARD[a.heard_from] || '—'}</dd></div></dl>
        <h4>Location and network</h4>${raw(network(a))}
        ${a.why_new ? raw(html`<h4>Why they are looking for a new opportunity</h4><blockquote>${a.why_new}</blockquote>`) : ''}
        ${a.current_work ? raw(html`<h4>Currently working on</h4><blockquote>${a.current_work}</blockquote>`) : ''}
        <h4>Status</h4>
        <div class="ractions">${seg.filter(([v]) => v !== 'all' && v !== a.status).map(([v, l]) => raw(html`<button type="button" class="btn ${v === 'interview' || v === 'hired' ? 'main' : 'line'} sm" data-ca="${a.id}:${v}">${v === 'new' ? 'Mark new' : l}</button>`))}</div></section>`;
      main.innerHTML = pageHead('Applications at SkiledJob', "People who applied for SkiledJob's own open jobs on the company site's Careers page. They apply there without a SkiledJob account. Only Super Admins see this page.", post) +
        html`<div class="seg" role="group" aria-label="Status">${seg.map(([v, l]) => raw(html`<a class="${v === status ? 'on' : ''}" href="#company-applications?status=${v}">${l}${v !== 'all' && counts[v] ? ` (${counts[v]})` : ''}</a>`))}</div>` +
        (results.length ? html`<div class="ca-split"><nav class="ca-list" aria-label="Applications">${results.map(a => raw(html`<a class="ca-row ${a === sel ? 'on' : ''}" href="#company-applications?status=${status}&id=${a.id}" ${a === sel ? raw('aria-current="true"') : ''}>
            ${raw(avatar(a, ''))}<span class="ca-row-t"><b>${a.first_name} ${a.last_name}</b><span>${a.job_title}</span>
            <small>${date(a.created_at)}${place(a.network) ? ` · ${place(a.network)}` : ''}${flagged(a.network) ? raw(' · <span class="ca-flag yes">VPN / proxy</span>') : ''}</small></span>
            ${raw(badge(BADGE[a.status] || 'submitted', LABEL[a.status] || a.status))}</a>`))}</nav>${raw(detail(sel))}</div>` : empty('No applications here.'));
      wire({
        '[data-ca]': b => { const [id, s] = b.dataset.ca.split(':'); return act(b, async () => { await api.post(`/api/admin/company-applications/${id}`, { status: s }); route(); }); },
        '[data-ca-unphoto]': b => act(b, async () => { await api.del(`/api/admin/company-applications/${b.dataset.caUnphoto}/photo`); toast('Photo removed.'); route(); }),
      });
      $$('[data-ca-photo]', main).forEach(inp => inp.addEventListener('change', async () => {
        const file = inp.files[0]; inp.value = '';
        if (!file) return;
        if (!/^image\/(jpeg|png|webp)$/.test(file.type)) { toast('Choose a JPG, PNG or WebP image.'); return; }
        if (file.size > 2 * 1024 * 1024) { toast('The photo must be 2 MB or smaller.'); return; }
        try { await api.upload(`/api/admin/company-applications/${inp.dataset.caPhoto}/photo`, file); toast('Photo saved.'); route(); } catch (e) { toast(e.message); }
      }));
      $('#ca-post')?.addEventListener('click', async () => {
        const [cats, emp] = await Promise.all([api.get('/api/admin/job-categories').catch(() => ({ results: [] })), api.get(`/api/admin/jobs/employers?q=${encodeURIComponent(acct.email)}`)]);
        const me = (emp.results || []).find(e => e.id === acct.employer_id);
        if (!me) { toast('The company jobs account was not found. Check it in Platform settings.'); return; }
        postJobDlg(cats.results || [], { ...me, email: acct.email });
      });
    },

    // ---------- Referrals (Invite friends): permission referrals.manage; the program settings: Super Admin ----------
    async referrals(q) {
      const tab = ['overview', 'list', 'rewards', 'program'].includes(q.get('tab')) ? q.get('tab') : 'overview';
      const tabs = [['overview', 'Overview'], ['list', 'Referrals'], ['rewards', 'Rewards'], ...(admin.role === 'super_admin' ? [['program', 'Program settings']] : [])];
      const head = h2('Referrals', html`<a class="btn line sm" href="/api/admin/referrals/export.csv?kind=referrals">Export referrals (CSV)</a> <a class="btn line sm" href="/api/admin/referrals/export.csv?kind=rewards">Export rewards (CSV)</a>`) +
        html`<div class="seg" role="group" aria-label="Referrals">${tabs.map(([v, l]) => raw(html`<a class="${v === tab ? 'on' : ''}" href="#referrals?tab=${v}">${l}</a>`))}</div>`;
      const who = (f, l, e) => html`${`${f} ${l}`}<br><small class="muted">${e}</small>`;
      const FLAG = { same_network: 'Same network as the referrer', many_in_a_day: 'Many sign-ups in one day' };
      const QUAL = { registered: 'Creates a job seeker account', profile_completed: 'Completes their profile (skills, availability, ZIP)', applied: 'Applies to a job on SkiledJob' };
      const ov = await api.get('/api/admin/referrals/overview');
      const P = ov.program;

      if (tab === 'overview') {
        const t = ov.totals, rw = Object.fromEntries(ov.rewards.map(x => [x.status, x]));
        const max = Math.max(1, ...ov.last30Days.map(d => d.registered));
        main.innerHTML = head + html`<p class="muted">Program: <b>${P.enabled ? 'Rewards on' : 'Rewards off (tracking only)'}</b> · qualifies when the friend: ${QUAL[P.qualifyOn]}${P.enabled ? ` · ${P.rewardAmount} ${P.rewardType}, approved by a person` : ''}</p>
          <div class="stats">${[['Members with a code', t.codes], ['Email invitations', t.invites], ['Sign-ups from referrals', t.registered], ['Profiles completed', t.profile_completed], ['Friends who applied', t.applied],
            ['Applications by friends', t.applications], ['Qualified referrals', t.qualified], ['Flagged for review', t.flagged], ['Rewards waiting', rw.pending?.n || 0], ['Points approved', rw.approved?.points || 0]]
            .map(([l, v]) => raw(html`<div class="stat"><b>${Number(v).toLocaleString('en-US')}</b><span>${l}</span></div>`))}</div>
          <h3>Sign-ups from referrals, last 30 days</h3>
          <div class="ref-bars" role="img" aria-label="Sign-ups per day">${ov.last30Days.map(d => raw(html`<span title="${d.day}: ${d.registered}" style="height:${Math.round((d.registered / max) * 100)}%"></span>`))}</div>
          <h3>Top referrers</h3>` + table(['Member', 'Sign-ups', 'Qualified'], ov.topReferrers.map(x => html`<tr><td>${raw(who(x.first_name, x.last_name, x.email))}</td><td>${x.referrals}</td><td>${x.qualified}</td></tr>`));
        return;
      }

      if (tab === 'list') {
        const p = new URLSearchParams({ q: q.get('q') || '', filter: q.get('filter') || '' });
        const { results } = await api.get(`/api/admin/referrals?${p}`);
        main.innerHTML = head + html`<form class="filters-row" id="rf"><label>Search <input class="field" name="q" value="${q.get('q') || ''}" placeholder="Code, name or email"></label>
          <label>Show <select class="field" name="filter">${[['', 'All'], ['flagged', 'Flagged'], ['qualified', 'Qualified'], ['rejected', 'Rejected']].map(([v, l]) => raw(html`<option value="${v}" ${q.get('filter') === v ? raw('selected') : ''}>${l}</option>`))}</select></label><button class="btn main sm">Search</button></form>` +
          table(['Referrer', 'Friend', 'Code', 'Signed up', 'Progress', 'Review', 'Reward', ''], results.map(x => html`<tr data-row="${x.id}"><td>${raw(who(x.referrer_first, x.referrer_last, x.referrer_email))}${x.referrer_status !== 'active' ? raw(html`<br>${raw(badge('withdrawn', x.referrer_status))}`) : ''}</td>
            <td>${raw(who(x.referred_first, x.referred_last, x.referred_email))}${x.referred_status !== 'active' ? raw(html`<br>${raw(badge('withdrawn', x.referred_status))}`) : ''}</td><td><code>${x.code}</code></td><td>${dateTime(x.registered_at)}${x.invited_at ? raw(html`<br><small class="muted">Invited ${date(x.invited_at)}</small>`) : ''}</td>
            <td class="small">${x.profile_completed_at ? 'Profile ✓' : 'Profile –'} · ${x.applications} applications${x.qualified_at ? raw(html`<br><b>Qualified ${date(x.qualified_at)}</b>`) : ''}</td>
            <td>${raw(badge(x.review_status === 'flagged' ? 'under_review' : x.review_status === 'rejected' ? 'rejected' : 'accepted', x.review_status))}${x.flags.length ? raw(html`<br><small>${x.flags.map(f => FLAG[f] || f).join(', ')}</small>`) : ''}${x.review_note ? raw(html`<br><small class="muted">${x.review_note}</small>`) : ''}</td>
            <td>${x.reward_status ? `${x.reward_amount} · ${x.reward_status}` : '—'}</td>
            <td class="ractions">${x.review_status === 'flagged' ? raw(html`<button type="button" class="btn line sm" data-rev="${x.id}:clear">Clear</button>`) : ''}${x.review_status !== 'rejected' ? raw(html`<button type="button" class="btn line sm" data-rev="${x.id}:reject">Reject</button>`) : ''}</td></tr>`));
        $('#rf').addEventListener('submit', e => { e.preventDefault(); const n = new URLSearchParams({ tab: 'list' }); for (const [k, v] of new FormData(e.target)) if (v.trim()) n.set(k, v.trim()); go('referrals', n); });
        wire({
          '[data-rev]': b => {
            const [id, action] = b.dataset.rev.split(':');
            reasonDlg(action === 'clear' ? 'Clear the warning' : 'Reject this referral', action === 'clear' ? 'Why it is fine (optional, kept in the audit log)' : 'Reason (kept in the audit log)',
              async note => { await api.post(`/api/admin/referrals/${id}/review`, { action, note: note || undefined }); toast(action === 'clear' ? 'Warning cleared.' : 'Referral rejected.'); route(); },
              action === 'reject', action === 'reject' ? 'The referral will not count, and a reward waiting for review is declined with it.' : 'A shared network or many sign-ups alone do not prove fraud. Clear it when you have checked.');
          },
        });
        return;
      }

      if (tab === 'rewards') {
        const st = ['pending', 'approved', 'rejected', 'expired'].includes(q.get('status')) ? q.get('status') : 'pending';
        const { results } = await api.get(`/api/admin/referrals/rewards?status=${st}`);
        main.innerHTML = head + html`<div class="seg" role="group" aria-label="Reward status">${[['pending', 'Waiting'], ['approved', 'Approved'], ['rejected', 'Declined'], ['expired', 'Expired']].map(([v, l]) => raw(html`<a class="${v === st ? 'on' : ''}" href="#referrals?tab=rewards&status=${v}">${l}</a>`))}</div>` +
          table(['Member', 'For friend', 'Reward', 'Created', 'Checks', 'History', ''], results.map(w => html`<tr><td>${raw(who(w.referrer_first, w.referrer_last, w.referrer_email))}</td><td>${raw(who(w.referred_first, w.referred_last, w.referred_email))}</td>
            <td><b>${w.amount} ${w.reward_type}</b>${w.campaign ? raw(html`<br><small>${w.campaign}</small>`) : ''}</td><td>${dateTime(w.created_at)}${w.expires_at ? raw(html`<br><small class="muted">Expires ${date(w.expires_at)}</small>`) : ''}</td>
            <td class="small">${w.review_status === 'flagged' ? raw(html`<b>Warning:</b> ${w.flags.map(f => FLAG[f] || f).join(', ')}`) : w.review_status === 'cleared' ? 'Warning cleared' : 'No warnings'}${w.referrer_status !== 'active' ? raw(html`<br>Member is ${w.referrer_status}`) : ''}${w.referred_status !== 'active' ? raw(html`<br>Friend is ${w.referred_status}`) : ''}</td>
            <td class="small">${(w.history || []).map(h => `${h.action} (${h.actorType}) ${date(h.at)}${h.note ? `: ${h.note}` : ''}`).join(' · ')}</td>
            <td class="ractions">${w.status === 'pending' ? raw(html`<button type="button" class="btn main sm" data-rw="${w.id}:approve">Approve</button><button type="button" class="btn line sm" data-rw="${w.id}:reject">Decline</button>`) : ''}</td></tr>`));
        wire({
          '[data-rw]': b => {
            const [id, action] = b.dataset.rw.split(':');
            reasonDlg(action === 'approve' ? 'Approve this reward' : 'Decline this reward', action === 'approve' ? 'Note (optional, kept in the audit log)' : 'Reason (the member sees it)',
              async note => { await api.post(`/api/admin/referrals/rewards/${id}`, { action, note: note || undefined }); toast(action === 'approve' ? 'Reward approved. The member has been told.' : 'Reward declined. The member has been told.'); route(); },
              action === 'reject');
          },
        });
        return;
      }

      // Program settings (Super Admin; the server checks this too)
      const num = (n, l, v, hint = '', attrs = '') => html`<div class="fieldwrap"><label class="lab" for="p-${n}">${l}</label><input class="field" id="p-${n}" name="${n}" type="number" value="${v}" ${raw(attrs)}>${hint ? raw(html`<p class="hint">${hint}</p>`) : ''}</div>`;
      main.innerHTML = head + html`<form class="card form-card" id="rp" novalidate><h3>Rewards program</h3>
        <p class="hint">Sign-ups are tracked whether rewards are on or not. A reward is only created when a referral qualifies, and it always waits for a person to approve it.</p>
        <label class="check"><input type="checkbox" name="enabled" ${P.enabled ? raw('checked') : ''}> Rewards on</label>
        <div class="grid3">
          <div class="fieldwrap"><label class="lab" for="p-qualifyOn">A referral qualifies when the friend</label><select class="field" id="p-qualifyOn" name="qualifyOn">${Object.entries(QUAL).map(([v, l]) => raw(html`<option value="${v}" ${P.qualifyOn === v ? raw('selected') : ''}>${l}</option>`))}</select></div>
          <div class="fieldwrap"><label class="lab" for="p-rewardType">Reward type</label><select class="field" id="p-rewardType" name="rewardType"><option value="points" selected>Points</option></select><p class="hint">Premium days and visibility boosts need those features first.</p></div>
          ${raw(num('rewardAmount', 'Points per qualified referral', P.rewardAmount, '', 'min="1" max="100000"'))}
          ${raw(num('maxRewardsPerUser', 'Most rewards per member', P.maxRewardsPerUser, '', 'min="1"'))}
          ${raw(num('rewardExpiresDays', 'Rewards expire after (days)', P.rewardExpiresDays, '0 = never', 'min="0" max="3650"'))}
          <div class="fieldwrap"><label class="lab" for="p-campaign">Campaign name</label><input class="field" id="p-campaign" name="campaign" maxlength="80" value="${P.campaign || ''}"></div>
          <div class="fieldwrap"><label class="lab" for="p-startsAt">Starts (friends who join from)</label><input class="field" id="p-startsAt" name="startsAt" type="date" value="${P.startsAt || ''}"></div>
          <div class="fieldwrap"><label class="lab" for="p-endsAt">Ends (friends who join until)</label><input class="field" id="p-endsAt" name="endsAt" type="date" value="${P.endsAt || ''}"></div>
        </div>
        <div class="fieldwrap"><label class="lab" for="p-rewardNote">What the reward means (members see this)</label><input class="field" id="p-rewardNote" name="rewardNote" maxlength="300" value="${P.rewardNote || ''}" placeholder="e.g. Points are a thank-you for growing SkiledJob."></div>
        <h3>Fraud prevention</h3>
        <div class="grid3">${raw(num('invitesPerDay', 'Email invitations per member per day', P.invitesPerDay, '', 'min="1" max="100"'))}${raw(num('maxReferralsPerDay', 'Flag a member with more sign-ups a day than', P.maxReferralsPerDay, '', 'min="1"'))}
          <div class="fieldwrap"><label class="check"><input type="checkbox" name="flagSameNetwork" ${P.flagSameNetwork ? raw('checked') : ''}> Flag sign-ups from the referrer's own network</label><p class="hint">Flagged referrals wait for a person. They are never rejected automatically.</p></div></div>
        <button class="btn main">Save program</button></form>`;
      CJB.onSubmit($('#rp'), async f => {
        const e = f.elements, n = k => Number(e[k].value);
        await api.put('/api/admin/referrals/program', {
          enabled: e.enabled.checked, qualifyOn: e.qualifyOn.value, rewardType: e.rewardType.value, rewardAmount: n('rewardAmount'), maxRewardsPerUser: n('maxRewardsPerUser'),
          rewardExpiresDays: n('rewardExpiresDays'), campaign: e.campaign.value.trim() || undefined, startsAt: e.startsAt.value || null, endsAt: e.endsAt.value || null,
          rewardNote: e.rewardNote.value.trim() || undefined, invitesPerDay: n('invitesPerDay'), maxReferralsPerDay: n('maxReferralsPerDay'), flagSameNetwork: e.flagSameNetwork.checked,
        });
        toast('Program saved.');
        route();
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
      const { results, permissionInfo: info } = await api.get('/api/admin/admins');
      const LEVEL = { view: 'view only', edit: 'view and change' };
      const permText = a => info.filter(p => a.permissions.includes(p.key)).map(p => `${p.label} (${p.edit ? LEVEL[a.access?.[p.key] || 'edit'] : 'view'})`).join(', ');
      main.innerHTML = h2('Administrators', '<button type="button" class="btn main sm" id="new-admin">Add administrator</button>') +
        table(['Name', 'Email', 'Role', 'Permissions', 'Two-step', 'Last sign-in', 'Status', ''], results.map(a => html`<tr><td>${name(a)}</td><td>${a.email}</td><td>${a.role === 'super_admin' ? 'Super Admin' : 'Admin'}</td>
          <td class="small">${a.role === 'super_admin' ? 'All' : permText(a) || 'None'}</td><td>${a.mfa_enabled_at ? 'On' : 'Off'}</td><td>${a.last_login_at ? dateTime(a.last_login_at) : 'Never'}</td><td>${a.status}</td>
          <td class="ractions">${a.id === admin.id ? raw('<span class="muted">You</span>') : raw(html`${a.role === 'admin' ? raw(html`<button type="button" class="btn line sm" data-perm="${a.id}">Permissions</button>`) : ''}
            <button type="button" class="btn line sm" data-astatus="${a.id}:${a.status === 'active' ? 'suspended' : 'active'}">${a.status === 'active' ? 'Suspend' : 'Reactivate'}</button>
            <button type="button" class="btn line sm" data-mfa="${a.id}">Reset two-step</button>
            <button type="button" class="btn line sm danger-line" data-adel="${a.id}" data-name="${name(a)}">Delete</button>`)}</td></tr>`));
      // Each permission: No access, View only, or View and change (only "View" where there is nothing to change).
      const permChecks = (a = { permissions: [], access: {} }) => html`<div class="perm-list">${info.map(p => {
        const cur = !a.permissions.includes(p.key) ? '' : p.edit ? (a.access?.[p.key] || 'edit') : 'view';
        const opts = [['', 'No access'], ['view', p.edit ? 'View only' : 'View'], ...(p.edit ? [['edit', 'View and change']] : [])];
        return raw(html`<div class="perm-row"><div class="perm-txt"><b>${p.label}</b> <code>${p.key}</code>
          <small>View: ${p.view}.${p.edit ? ` Change: ${p.edit}.` : ' There is nothing to change here.'}</small></div>
          <select class="field" name="perm" data-key="${p.key}" aria-label="${p.label}">${opts.map(([v, l]) => raw(html`<option value="${v}" ${v === cur ? raw('selected') : ''}>${l}</option>`))}</select></div>`);
      })}</div>`;
      const permValues = f => $$('select[name=perm]', f).filter(s => s.value).map(s => ({ permission: s.dataset.key, access: s.value }));
      $('#new-admin').addEventListener('click', () => openDlg(html`<form novalidate><h2>Add administrator</h2><p class="sub">There is no public admin sign-up. They will set up two-step verification the first time they sign in, from an approved network.</p>
        <div class="grid2"><div class="fieldwrap"><label class="lab" for="n-first">First name</label><input class="field" id="n-first" name="firstName"></div><div class="fieldwrap"><label class="lab" for="n-last">Last name</label><input class="field" id="n-last" name="lastName"></div></div>
        <div class="fieldwrap"><label class="lab" for="n-email">Email</label><input class="field" id="n-email" name="email" type="email"></div>
        <div class="fieldwrap"><label class="lab" for="n-pw">Temporary password</label><input class="field" id="n-pw" name="password" type="password" autocomplete="new-password"><p class="hint">At least 10 characters with letters and a number. Share it securely.</p></div>
        <div class="fieldwrap"><label class="lab" for="n-role">Role</label><select class="field" id="n-role" name="role"><option value="admin">Admin</option><option value="super_admin">Super Admin</option></select></div>
        <fieldset class="group" data-field="permissions"><legend>Permissions (Admins only)</legend>${raw(permChecks())}</fieldset>
        <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Create</button></div></form>`,
        async f => { await api.post('/api/admin/admins', { firstName: f.elements.firstName.value.trim(), lastName: f.elements.lastName.value.trim(), email: f.elements.email.value.trim(), password: f.elements.password.value, role: f.elements.role.value, permissions: permValues(f) }); toast('Administrator added.'); route(); }));
      wire({
        '[data-perm]': b => openDlg(html`<form novalidate><h2>Permissions: ${name(results.find(x => x.id === b.dataset.perm))}</h2>${raw(permChecks(results.find(x => x.id === b.dataset.perm)))}<div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Save</button></div></form>`,
          async f => { await api.put(`/api/admin/admins/${b.dataset.perm}/permissions`, { permissions: permValues(f) }); toast('Permissions saved.'); route(); }),
        '[data-astatus]': b => { const [id, status] = b.dataset.astatus.split(':'); reasonDlg(status === 'suspended' ? 'Suspend administrator' : 'Reactivate administrator', 'Reason', async reason => { await api.post(`/api/admin/admins/${id}/status`, { status, reason }); route(); }); },
        '[data-adel]': b => deleteDlg(`Delete administrator ${b.dataset.name}?`,
          'They are signed out at once and can never sign in again. Their permissions and email are removed. Their name stays in the audit log so it still shows who did what. You cannot delete yourself or the last Super Admin.',
          async reason => { await api.post(`/api/admin/admins/${b.dataset.adel}/delete`, { reason, confirm: 'DELETE' }); toast('Administrator deleted.'); route(); }),
        '[data-mfa]': b => { if (confirm('Turn off two-step verification for this admin? They are signed out and can sign in with their password, then turn it on again in Account.')) act(b, async () => { await api.post(`/api/admin/admins/${b.dataset.mfa}/reset-mfa`); toast('Two-step verification reset.'); route(); }); },
      });
    },

    // ---------- Email and alarm templates (permission templates.manage) ----------
    async templates(q) {
      const { results, sound } = await api.get('/api/admin/templates');
      const open = q.get('t');
      const groups = [...new Set(results.map(t => t.group))];
      const fill = (text, vars) => String(text || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k) => vars[k] ?? '');
      const chips = t => Object.keys(t.vars).map(v => html`<button type="button" class="var-chip" data-var="${v}" title="Insert">{{${v}}}</button>`).join('');
      const tplCard = t => {
        const isMail = t.kind === 'email';
        return html`<details class="card tpl-card" data-key="${t.key}" ${t.key === open ? raw('open') : ''}><summary><span class="tpl-name">${t.label}</span>
          <span class="tpl-flags">${t.changed ? raw('<span class="tag t-changed">Changed</span>') : raw('<span class="tag">Default</span>')}
          ${!isMail ? raw(html`<span class="tag ${t.alarm ? 't-on' : ''}">Pop-up ${t.alarm ? 'on' : 'off'}</span><span class="tag ${t.email ? 't-on' : ''}">Email ${t.email ? 'on' : 'off'}</span>`) : ''}</span></summary>
          <form class="tpl-form" novalidate>
            ${isMail ? raw(html`<div class="fieldwrap"><label class="lab">Subject</label><input class="field" name="subject" maxlength="200" value="${t.subject}"></div>
              <div class="fieldwrap"><label class="lab">Email text</label><textarea class="field mono" name="text" rows="8" maxlength="5000">${t.text}</textarea></div>`)
            : raw(html`<div class="fieldwrap"><label class="lab">Title (shown in the pop-up, the bell and as the email subject)</label><input class="field" name="title" maxlength="300" value="${t.title}"></div>
              <div class="fieldwrap"><label class="lab">Text (optional)</label><textarea class="field" name="body" rows="3" maxlength="1000">${t.body}</textarea></div>
              <div class="tpl-switches"><label class="check"><input type="checkbox" name="alarm" ${t.alarm ? raw('checked') : ''}> Pop-up alarm on the site (with sound)</label>
              <label class="check"><input type="checkbox" name="email" ${t.email ? raw('checked') : ''}> Also send it by email</label></div>`)}
            <p class="hint">Fields you can use (click to insert): ${raw(chips(t))}${t.required.length ? raw(html` · Must keep: <b>{{${t.required.join('}}, {{')}}}</b>`) : ''}</p>
            <div class="tpl-preview"><p class="lab">Preview with sample values</p><div class="tpl-prev-box"></div></div>
            <div class="ractions"><button class="btn main sm">Save</button><button type="button" class="btn line sm" data-test>Send a test email to me</button>
              ${t.changed ? raw('<button type="button" class="linkish" data-reset>Reset to the default</button>') : ''}</div>
          </form></details>`;
      };
      main.innerHTML = h2('Email & alarm templates') + html`<p class="muted">The wording of every email and alarm the site sends. Change the text, and turn the pop-up alarm or the email on or off for each kind. Words in {{double braces}} are filled in for each person (for example their name or the job title). Every change is saved in the audit log.</p>
        <div class="card form-card"><label class="check"><input type="checkbox" id="snd" ${sound ? raw('checked') : ''}> Play a short sound with pop-up alarms</label></div>` +
        groups.map(g => html`<h3 class="tpl-group">${g}</h3>${raw(results.filter(t => t.group === g).map(tplCard).join(''))}`).join('');

      $('#snd').addEventListener('change', e => act(e.target, async () => { await api.put('/api/admin/templates-sound', { sound: e.target.checked }); toast(e.target.checked ? 'Alarm sound on.' : 'Alarm sound off.'); }));
      $$('.tpl-card', main).forEach(card => {
        const t = results.find(x => x.key === card.dataset.key), f = $('form', card), prev = $('.tpl-prev-box', card);
        const read = () => t.kind === 'email' ? { subject: f.elements.subject.value, text: f.elements.text.value }
          : { title: f.elements.title.value, body: f.elements.body.value, alarm: f.elements.alarm.checked, email: f.elements.email.checked };
        const draw = () => {
          const v = read();
          prev.innerHTML = t.kind === 'email'
            ? html`<p class="pv-subj">${fill(v.subject, t.vars)}</p><pre class="pv-text">${fill(v.text, t.vars)}</pre>`
            : html`<div class="alarm pv-alarm"><div class="alarm-text"><b>${fill(v.title, t.vars)}</b>${fill(v.body, t.vars) ? raw(html`<span>${fill(v.body, t.vars)}</span>`) : ''}</div></div>`;
        };
        let last = null;
        f.addEventListener('focusin', e => { if (e.target.matches('input.field, textarea')) last = e.target; });
        f.addEventListener('input', draw); f.addEventListener('change', draw); draw();
        $$('[data-var]', f).forEach(b => b.addEventListener('click', () => {
          const el = last || f.querySelector('textarea, input.field'), token = `{{${b.dataset.var}}}`;
          const [a, z] = [el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length];
          el.value = el.value.slice(0, a) + token + el.value.slice(z); el.focus(); el.setSelectionRange(a + token.length, a + token.length); draw();
        }));
        CJB.onSubmit(f, async () => { await api.put(`/api/admin/templates/${t.key}`, read()); toast('Template saved. It is used from now on.'); go('templates', new URLSearchParams({ t: t.key })); route(); });
        $('[data-test]', f).addEventListener('click', e => act(e.target, async () => {
          const r = await api.post(`/api/admin/templates/${t.key}/test`, read());
          toast(r.delivered ? `Test email sent to ${r.to}.` : `Email sending is not set up yet, so the test went to the server log instead of ${r.to}.`);
        }));
        $('[data-reset]', f)?.addEventListener('click', e => { if (confirm('Go back to the built-in text for this template?')) act(e.target, async () => { await api.del(`/api/admin/templates/${t.key}`); toast('Back to the default.'); route(); }); });
      });
    },

    // ---------- Job ad templates: ready-made job posts employers can start from ----------
    async jobads(q) {
      const { results, categories } = await api.get('/api/admin/job-ad-templates');
      const editing = results.find(t => t.id === q.get('edit')) || (q.get('new') ? { kind: 'special', payUnit: 'hour', active: true, skills: [], certifications: [], experienceYears: 0 } : null);
      const opt = (list, v) => list.map(([k, l]) => html`<option value="${k}" ${String(k) === String(v ?? '') ? raw('selected') : ''}>${l}</option>`).join('');
      const catName = s => categories.find(c => c.slug === s)?.name || s;
      const form = t => html`<form class="card form-card" id="jaf" novalidate><h3>${t.id ? 'Edit template' : 'New template'}</h3>
        <div class="grid2"><div class="fieldwrap"><label class="lab" for="ja-name">Template name (employers see this)</label><input class="field" id="ja-name" name="name" maxlength="80" value="${t.name || ''}" placeholder="e.g. Line cook, evenings"></div>
          <div class="fieldwrap"><label class="lab" for="ja-cat">Job category</label><select class="field" id="ja-cat" name="jobCategory"><option value="">Choose a category...</option>${raw(opt([[CARE, 'Care Jobs'], ...categories.filter(c => c.slug !== CARE).map(c => [c.slug, c.name])], t.kind === 'care' ? CARE : t.jobCategory))}</select></div></div>
        <div class="grid2">
          <div class="fieldwrap ja-care"><label class="lab" for="ja-care">Type of care</label><select class="field" id="ja-care" name="careCategory"><option value="">Choose...</option>${raw(opt(Object.entries(CJB.CATEGORY), t.careCategory))}</select></div>
          <div class="fieldwrap"><label class="lab" for="ja-emp">Employment type</label><select class="field" id="ja-emp" name="employmentType"><option value="">Let the employer choose</option>${raw(opt(Object.entries(CJB.EMPLOYMENT), t.employmentType))}</select></div></div>
        <div class="fieldwrap"><label class="lab" for="ja-title">Job title</label><input class="field" id="ja-title" name="title" maxlength="120" value="${t.title || ''}"></div>
        <div class="fieldwrap"><label class="lab" for="ja-desc">Job description</label><textarea class="field" id="ja-desc" name="description" rows="5" maxlength="5000">${t.description || ''}</textarea></div>
        <div class="fieldwrap"><label class="lab" for="ja-resp">Responsibilities (optional)</label><textarea class="field" id="ja-resp" name="responsibilities" rows="3" maxlength="3000">${t.responsibilities || ''}</textarea></div>
        <div class="grid3"><div class="fieldwrap"><label class="lab" for="ja-skills">Skills (commas)</label><input class="field" id="ja-skills" name="skills" value="${(t.skills || []).join(', ')}"></div>
          <div class="fieldwrap"><label class="lab" for="ja-certs">Certifications (commas)</label><input class="field" id="ja-certs" name="certifications" value="${(t.certifications || []).join(', ')}"></div>
          <div class="fieldwrap"><label class="lab" for="ja-exp">Years of experience</label><input class="field" id="ja-exp" name="experienceYears" type="number" min="0" max="40" step="0.5" value="${t.experienceYears ?? 0}"></div></div>
        <div class="grid3"><div class="fieldwrap"><label class="lab" for="ja-pmin">Pay from ($)</label><input class="field" id="ja-pmin" name="payMin" type="number" min="0" step="0.5" value="${t.payMin ?? ''}"></div>
          <div class="fieldwrap"><label class="lab" for="ja-pmax">Pay up to ($)</label><input class="field" id="ja-pmax" name="payMax" type="number" min="0" step="0.5" value="${t.payMax ?? ''}"></div>
          <div class="fieldwrap"><label class="lab" for="ja-unit">Per</label><select class="field" id="ja-unit" name="payUnit">${raw(opt([['hour', 'Hour'], ['year', 'Year']], t.payUnit))}</select></div></div>
        <div class="fieldwrap"><label class="lab" for="ja-ben">Benefits (optional)</label><textarea class="field" id="ja-ben" name="benefits" rows="2" maxlength="2000">${t.benefits || ''}</textarea></div>
        <label class="check"><input type="checkbox" name="active" ${t.active !== false ? raw('checked') : ''}> Offer this template to employers</label>
        <div class="ractions"><button class="btn main">${t.id ? 'Save template' : 'Create template'}</button><a class="btn line" href="#jobads">Cancel</a></div></form>`;
      main.innerHTML = h2('Job ad templates', editing ? '' : '<a class="btn main sm" href="#jobads?new=1">New template</a>') +
        html`<p class="muted">Ready-made job posts. When an employer posts a job, they can pick one of these to fill the form, then change anything before publishing. Nothing is posted automatically.</p>` +
        (editing ? form(editing) : '') +
        (results.length ? html`<div class="cards-list">${results.map(t => raw(html`<article class="item"><div class="rhead"><h3>${t.name}</h3><span class="tag ${t.active !== false ? 't-on' : ''}">${t.active !== false ? 'Offered' : 'Hidden'}</span></div>
          <p class="meta">${t.title} · ${t.kind === 'special' ? catName(t.jobCategory) : CJB.CATEGORY[t.careCategory] || t.careCategory}${t.payMin || t.payMax ? ` · $${t.payMin ?? ''}${t.payMax ? '–' + t.payMax : ''}/${t.payUnit === 'year' ? 'yr' : 'hr'}` : ''}</p>
          <div class="ractions"><a class="btn line sm" href="#jobads?edit=${t.id}">Edit</a><button type="button" class="linkish" data-del="${t.id}">Delete</button></div></article>`))}</div>`
          : editing ? '' : empty('No job ad templates yet. Create the first one.'));
      const f = $('#jaf');
      if (f) {
        // Care Jobs asks for the type of care; every other category is a Special job in that category.
        const sync = () => { $('.ja-care', f).hidden = f.elements.jobCategory.value !== CARE; };
        f.elements.jobCategory.addEventListener('change', sync); sync();
        CJB.onSubmit(f, async () => {
          const v = k => f.elements[k].value.trim(), n = k => (v(k) === '' ? null : Number(v(k)));
          const list = k => v(k).split(',').map(x => x.trim()).filter(Boolean);
          const body = {
            name: v('name'), kind: v('jobCategory') === CARE ? 'care' : 'special', jobCategory: v('jobCategory') && v('jobCategory') !== CARE ? v('jobCategory') : null, careCategory: v('jobCategory') === CARE ? v('careCategory') || null : null,
            employmentType: v('employmentType') || null, title: v('title'), description: v('description'), responsibilities: v('responsibilities') || null,
            benefits: v('benefits') || null, skills: list('skills'), certifications: list('certifications'), experienceYears: n('experienceYears') ?? 0,
            payMin: n('payMin'), payMax: n('payMax'), payUnit: v('payUnit'), active: f.elements.active.checked,
          };
          if (editing.id) await api.put(`/api/admin/job-ad-templates/${editing.id}`, body); else await api.post('/api/admin/job-ad-templates', body);
          toast('Template saved. Employers can use it now.');
          location.hash = 'jobads';
        });
      }
      $$('[data-del]', main).forEach(b => b.addEventListener('click', () => { if (confirm('Delete this template? Jobs already posted from it stay as they are.')) act(b, async () => { await api.del(`/api/admin/job-ad-templates/${b.dataset.del}`); route(); }); }));
    },

    async settings() {
      const [{ results }, hc] = await Promise.all([api.get('/api/admin/settings'), api.get('/api/admin/human-check').catch(() => null)]);
      const LABELS = {
        match_weights_jobs: ['Ranking weights: jobs shown to caregivers', 'How much each factor counts in a job\'s match score (0-100). Weights are relative; they don\'t need to add up to 100.'],
        match_weights_caregivers: ['Ranking weights: caregivers shown to employers', 'Scores only help people decide. They never reject anyone automatically.'],
        map: ['Map and search distance', 'Radius options are in miles, separated by commas.'],
        invitation_limits: ['Invitation limits', 'How many invitations an employer can send in each rolling window, by plan.'],
        jobs: ['Job posting', 'Turn on approval to review every new job before it goes live.'],
        pricing: ['Pricing', 'Leave the monthly price empty if paid plans are not on sale yet.'],
      };
      main.innerHTML = h2('Platform settings') + (hc ? humanCheckPanel(hc) : '') + html`<p class="muted">Stored in the Website project.</p>` + results.filter(s => LABELS[s.key]).map(s => html`<form class="card form-card" data-key="${s.key}" novalidate><h3>${LABELS[s.key][0]}</h3><p class="hint">${LABELS[s.key][1]}</p>
        <div class="grid3">${raw(Object.entries(s.value).map(([k, v]) => input(s.key, k, v)).join(''))}</div><p class="hint">Last changed ${dateTime(s.updated_at)}</p><button class="btn main">Save</button></form>`).join('');
      if (hc) CJB.onSubmit($('#hc-f'), async f => {
        const sk = f.elements.secretKey.value.trim();
        await api.put('/api/admin/human-check', { enabled: f.elements.enabled.checked, gateSite: f.elements.gateSite.checked, siteKey: f.elements.siteKey.value.trim(), ...(sk ? { secretKey: sk } : {}) });
        toast('Human check settings saved.'); route();
      });
      $$('form[data-key]', main).forEach(f => CJB.onSubmit(f, async () => {
        await api.put(`/api/admin/settings/${f.dataset.key}`, readForm(f));
        toast('Setting saved. It applies within a few seconds.');
      }));
      // Jobs at SkiledJob: the company's own employer account, whose open jobs the company page lists.
      const cj = (await api.get('/api/admin/company-jobs').catch(() => ({ value: {} }))).value || {};
      const cjState = v => (v.employer_id ? 'Linked: the company page shows this account\'s open jobs.' : 'Not linked: the company page says there are no open roles.');
      main.insertAdjacentHTML('beforeend', html`<form class="card form-card" id="cjf" novalidate><h3>Company jobs account</h3>
        <p class="hint">The SkiledJob employer account. Jobs it posts (and that are open) appear under "Jobs at SkiledJob" on the company page (com.skiledjob.com and /company). Create that account on the site first, then enter its email here. Leave empty to show no jobs.</p>
        <div class="fieldwrap"><label class="lab" for="cj-email">Employer account email</label><input class="field" id="cj-email" name="email" type="email" maxlength="254" value="${cj.email || ''}" placeholder="jobs@skiledjob.com"></div>
        <p class="hint" id="cj-state">${cjState(cj)}</p>
        <button class="btn main">Save</button></form>`);
      CJB.onSubmit($('#cjf'), async f => {
        const { value } = await api.put('/api/admin/company-jobs', { email: f.elements.email.value.trim() });
        $('#cj-state').textContent = cjState(value);
        toast(value.employer_id ? 'Company jobs account saved.' : 'Company jobs account removed.');
      });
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
        <h3>Sign-in location alerts</h3><p class="muted small">Sign-in places are approximate (city level). Travel, VPNs and mobile networks often show another place, so these only open an alert to review and never block anyone. The member is not told.</p>
        <div class="grid3">${raw([['location_mismatch_min', 'Sign-ins from outside the member\'s own state (30 days)'], ['location_states_30d', 'Different states or countries (30 days)'], ['location_cities_7d', 'Different cities (7 days)']].map(([k, l]) => html`<div class="fieldwrap"><label class="lab" for="m-${k}">${l}</label><input class="field" id="m-${k}" name="${k}" type="number" min="1" value="${value[k]}"></div>`).join(''))}</div>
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
      const [{ results }, settings] = await Promise.all([api.get('/api/admin/announcements'), api.get('/api/admin/settings')]);
      const io = settings.results.find(x => x.key === 'intro_offer')?.value || null;
      const AUD = { all: 'Everyone', caregiver: 'Job seekers', employer: 'Employers' };
      const form = (a = {}) => html`<form novalidate><h2>${a.id ? 'Edit announcement' : 'New announcement'}</h2>
        <div class="fieldwrap"><label class="lab" for="an-title">Title</label><input class="field" id="an-title" name="title" maxlength="150" value="${a.title || ''}"></div>
        <div class="fieldwrap"><label class="lab" for="an-body">Text</label><textarea class="field" id="an-body" name="body" rows="3" maxlength="2000">${a.body || ''}</textarea></div>
        <div class="grid2"><div class="fieldwrap"><label class="lab" for="an-link">Link (optional)</label><input class="field" id="an-link" name="link" value="${a.link || ''}"></div>
        <div class="fieldwrap"><label class="lab" for="an-aud">Shown to</label><select class="field" id="an-aud" name="audience">${Object.entries(AUD).map(([v, l]) => raw(html`<option value="${v}" ${a.audience === v ? raw('selected') : ''}>${l}</option>`))}</select></div></div>
        <div class="grid2"><div class="fieldwrap"><label class="lab" for="an-end">Ends (optional)</label><input class="field" id="an-end" name="endsAt" type="date" value="${a.ends_at ? a.ends_at.slice(0, 10) : ''}"></div>
        <label class="check"><input type="checkbox" name="published" ${a.published ? raw('checked') : ''}> Published (shown on the site now)</label></div>
        <p class="hint">A link can be a full address (https://...) or a page on SkiledJob such as /pricing.</p>
        <div class="dlg-actions"><button type="button" class="btn line" data-close>Cancel</button><button class="btn main">Save</button></div></form>`;
      const save = id => async f => {
        const body = { title: f.elements.title.value.trim(), body: f.elements.body.value.trim() || null, link: f.elements.link.value.trim() || null, audience: f.elements.audience.value,
          endsAt: f.elements.endsAt.value ? new Date(f.elements.endsAt.value + 'T23:59:59').toISOString() : null, published: f.elements.published.checked };
        if (id) await api.put(`/api/admin/announcements/${id}`, body); else await api.post('/api/admin/announcements', body);
        toast('Announcement saved.'); route();
      };
      main.innerHTML = h2('Announcements', '<button type="button" class="btn main sm" id="new-ann">New announcement</button>') + html`<p class="muted">A published announcement appears as a card in the bottom-left corner of every page of skiledjob.com, for the group you choose: everyone (visitors too), job seekers or employers. People can close it; after you edit it, it shows again.</p>` +
        (io ? html`<div class="card form-card" id="ann-intro"><h3>Free introductory period banner</h3>
          <p class="pay-status ${io.enabled ? 'on' : 'off'}"><b>Status:</b> ${io.enabled ? `Shown in every job seeker and employer dashboard and on the pricing page: "Everything on SkiledJob is free until ${io.free_until}"` : 'Hidden'}</p>
          <div class="dlg-actions"><a class="btn line sm" href="#subscriptions">Change the date or text</a><button type="button" class="btn main sm" id="ann-intro-toggle">${io.enabled ? 'Hide this banner' : 'Show this banner'}</button></div></div>` : '') +
        table(['Title', 'Shown to', 'Published', 'Ends', ''], results.map(a => html`<tr><td>${a.title}</td><td>${AUD[a.audience] || a.audience}</td><td>${a.published ? 'Yes' : 'No'}</td><td>${a.ends_at ? date(a.ends_at) : ''}</td>
          <td class="ractions"><button type="button" class="btn line sm" data-edit="${a.id}">Edit</button><button type="button" class="btn line sm" data-delann="${a.id}">Delete</button></td></tr>`));
      $('#new-ann').addEventListener('click', () => openDlg(form(), save()));
      $('#ann-intro-toggle')?.addEventListener('click', e => act(e.currentTarget, async () => {
        await api.put('/api/admin/settings/intro_offer', { enabled: !io.enabled, free_until: io.free_until, notice_days: io.notice_days ?? 30, future_employer_monthly_usd: io.future_employer_monthly_usd ?? null, future_plan_note: io.future_plan_note || '' });
        toast(io.enabled ? 'The free period banner is hidden.' : 'The free period banner is shown again.'); route();
      }));
      wire({
        '[data-edit]': b => { const a = results.find(x => String(x.id) === b.dataset.edit); openDlg(form(a), save(a.id)); },
        '[data-delann]': b => { if (confirm('Delete this announcement?')) act(b, async () => { await api.del(`/api/admin/announcements/${b.dataset.delann}`); route(); }); },
      });
    },

    async subscriptions() {
      const [{ results }, settings, pay] = await Promise.all([api.get('/api/admin/subscriptions'), api.get('/api/admin/settings'),
        admin?.role === 'super_admin' ? api.get('/api/admin/payments').catch(() => null) : null]);
      const io = settings.results.find(x => x.key === 'intro_offer')?.value || { enabled: true, free_until: '', notice_days: 30, future_employer_monthly_usd: null, future_plan_note: '' };
      main.innerHTML = h2('Subscriptions', '<button type="button" class="btn main sm" id="new-sub">Set an employer\'s plan</button>') +
        (pay ? paymentsPanel(pay) : '') +
        html`<form class="card form-card" id="intro-f" novalidate><h3>Free introductory period</h3>
          <p class="hint">Shown on the pricing page and in every account. It is a message only: it switches nothing on or off (card payments have their own switch above), nobody is charged automatically, and core job seeker features stay free. Employers must agree before any paid plan starts.</p>
          <label class="check"><input type="checkbox" name="enabled" ${io.enabled ? raw('checked') : ''}> Show the free period</label>
          <div class="grid3"><div class="fieldwrap"><label class="lab" for="io-until">Free until</label><input class="field" id="io-until" name="free_until" type="date" value="${io.free_until}" required></div>
            <div class="fieldwrap"><label class="lab" for="io-notice">Days of notice before any change</label><input class="field" id="io-notice" name="notice_days" type="number" min="14" max="180" value="${io.notice_days}"></div>
            <div class="fieldwrap"><label class="lab" for="io-price">Planned employer price per month (USD, empty = not decided)</label><input class="field" id="io-price" name="future_employer_monthly_usd" type="number" min="0" step="0.01" value="${io.future_employer_monthly_usd ?? ''}"></div></div>
          <div class="fieldwrap"><label class="lab" for="io-note">What happens after the free period (shown to members)</label><textarea class="field" id="io-note" name="future_plan_note" rows="2" maxlength="400">${io.future_plan_note}</textarea></div>
          <button class="btn main">Save</button></form>` +
        html`<p class="muted">Employer plans: activate or end them by hand here (card payments above are only for job seekers' unlimited searches).</p>` +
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
      if (pay) wirePayments(pay);
      CJB.onSubmit($('#intro-f'), async f => {
        const price = f.elements.future_employer_monthly_usd.value;
        await api.put('/api/admin/settings/intro_offer', { enabled: f.elements.enabled.checked, free_until: f.elements.free_until.value, notice_days: Number(f.elements.notice_days.value) || 30,
          future_employer_monthly_usd: price === '' ? null : Number(price), future_plan_note: f.elements.future_plan_note.value.trim() });
        toast('Saved. Members see it within a few seconds.');
      });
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

  Object.assign(VIEWS, NEW_VIEWS);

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
  /** The member's full profile in the account window: photo, contact details, location, resume and files, and what
   *  they wrote. Files open through the Admin API, and each opening is recorded in the audit log. */
  function profileBlock(a, m, p) {
    if (!m) return '';
    const fileUrl = fid => `/api/admin/accounts/${a.id}/files/${fid}`;
    const list = v => (v && v.length ? v.join(', ') : '');
    const row = (label, value) => value || value === 0 ? html`<div><dt>${label}</dt><dd>${value}</dd></div>` : '';
    const rowRaw = (label, value) => value ? html`<div><dt>${label}</dt><dd>${raw(value)}</dd></div>` : '';
    const KB = n => n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
    const CONTACT = { email: 'Email', phone: 'Phone', both: 'Email or phone' };
    const contact = html`<h3>Contact details</h3><dl class="facts-list">
      ${raw(rowRaw('Email', html`<a href="mailto:${m.email}">${m.email}</a>`))}
      ${raw(rowRaw('Phone', m.phone ? html`<a href="tel:${m.phone}">${m.phone}</a>` : ''))}
      ${raw(row('Prefers', CONTACT[m.preferred_contact] || m.preferred_contact))}
      ${raw(row('Best time to contact', m.best_time_to_contact))}
      ${raw(row('Other contact details', m.additional_contact))}
      ${p?.kind === 'employer' ? raw(row('Business phone', p.phone) + row('Business email', p.email)) : ''}
      ${raw(row('Location', p?.location ? `${p.location.city}, ${p.location.state} ${p.location.zip}` : ''))}</dl>`;
    if (!p) return contact + '<p class="note">The profile could not be loaded.</p>';
    if (p.missing) return contact + '<p class="muted">No profile filled in yet.</p>';
    const photo = p.photoFileId ? html`<img class="acct-photo" src="${fileUrl(p.photoFileId)}" alt="${p.kind === 'employer' ? 'Logo' : 'Profile photo'}" width="96" height="96">` : '';
    const files = p.files.length ? table(['File', 'Type', 'Size', 'Added', ''], p.files.map(f => html`<tr><td>${f.name}</td><td>${f.kind}</td><td>${KB(f.size)}</td><td>${date(f.createdAt)}</td>
      <td><a class="btn line sm" href="${fileUrl(f.id)}" target="_blank" rel="noopener">${f.mime.startsWith('image/') ? 'View' : 'Download'}</a></td></tr>`)) : '<p class="muted">No files uploaded.</p>';
    if (p.kind === 'employer') {
      return html`<h3>Profile</h3><div class="acct-prof">${raw(photo)}<dl class="facts-list">
        ${raw(row('Organization', p.orgName))}${raw(row('Contact person', p.contactPerson))}${raw(row('Type', p.orgType))}
        ${raw(rowRaw('Website', p.website ? html`<a href="${p.website}" target="_blank" rel="noopener noreferrer">${p.website}</a>` : ''))}
        ${raw(row('Verification', p.verificationStatus))}${raw(row('About', p.description))}</dl></div>` + contact + html`<h3>Files</h3>${raw(files)}`;
    }
    const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
    const avail = DAYS.filter(dy => p.availability?.[dy]?.length).map(dy => `${dy[0].toUpperCase()}${dy.slice(1)}: ${p.availability[dy].join(', ')}`).join(' · ');
    const pay = p.rateMin || p.rateMax ? `$${p.rateMin ?? '?'} to $${p.rateMax ?? '?'} an hour` : '';
    return html`<h3>Profile</h3><div class="acct-prof">${raw(photo)}<dl class="facts-list">
      ${raw(row('Headline', p.headline))}${raw(row('About', p.intro))}
      ${raw(row('Experience', `${p.experienceYears} years${p.experienceText ? `: ${p.experienceText}` : ''}`))}
      ${raw(row('Job types', list(p.jobCategories)))}${raw(row('Care types', list(p.careCategories)))}
      ${raw(row('Skills', list(p.skills)))}${raw(row('Certifications', list(p.certifications)))}
      ${raw(row('Education', p.education))}${raw(row('Languages', list(p.languages)))}
      ${raw(row('Available', avail))}${raw(row('Can start', p.availableFrom ? date(p.availableFrom) : ''))}${raw(row('Hours a week', p.hoursPerWeek))}
      ${raw(row('Job kinds', list(p.employmentTypes)))}${raw(row('Pay expected', pay))}
      ${raw(row('Transportation', p.hasTransportation ? `Yes, up to ${p.maxTravelMiles} miles` : `No · up to ${p.maxTravelMiles} miles`))}
      ${raw(row('Profile shown to employers', p.isVisible ? 'Yes' : 'No (hidden)'))}
      ${raw(rowRaw('Resume link', p.resumeUrl ? html`<a href="${p.resumeUrl}" target="_blank" rel="noopener noreferrer">${p.resumeUrl}</a> ${p.resumePublic ? '(shown on profile)' : '(private)'}` : ''))}</dl></div>`
      + contact + html`<h3>Resume and files</h3>${raw(files)}
      <h3>Work history</h3>${raw(table(['Employer', 'Role', 'From', 'To', 'What they did'], p.employment.map(x => html`<tr><td>${x.employer_name}</td><td>${x.role}</td><td>${x.start_date ? date(x.start_date) : ''}</td><td>${x.end_date ? date(x.end_date) : 'Now'}</td><td class="small">${x.description || ''}</td></tr>`)))}
      <h3>References</h3>${raw(table(['Name', 'How they know them', 'Phone', 'Email'], p.references.map(x => html`<tr><td>${x.name}</td><td>${x.relationship || ''}</td><td>${x.phone || ''}</td><td>${x.email || ''}</td></tr>`)))}`;
  }

  // ----- Human check (Cloudflare Turnstile), Super Admins only. Off until switched on. The secret key is write-only. -----
  function humanCheckPanel(c) {
    return html`<form class="card form-card" id="hc-f" novalidate><h3>Human check (Cloudflare Turnstile)</h3>
      <p class="pay-status ${c.active ? 'on' : 'off'}"><b>Status:</b> ${c.active ? (c.gateSite ? 'On: every visitor passes the check before the site opens, and again at sign-up, log in (members and Admin) and forgot password' : 'On: sign-up, log in (members and Admin) and forgot password ask people to pass the check') : 'Off'}</p>
      <p class="hint">Free from Cloudflare. In the Cloudflare dashboard open Turnstile, add a widget for skiledjob.com and admin.skiledjob.com (mode: Managed), then paste its two keys here. Most people only see a small box that ticks itself.</p>
      <label class="check"><input type="checkbox" name="enabled" ${c.enabled ? raw('checked') : ''}> Human check on</label>
      <label class="check"><input type="checkbox" name="gateSite" ${c.gateSite ? raw('checked') : ''}> Check every visitor before the site opens</label>
      <p class="hint">Every visitor passes the check once before any page of skiledjob.com opens (again after 12 hours). Needs the human check on. Search engines can't pass it, so pages drop out of Google while this is on. The browser extension, job collector and Admin are not affected.</p>
      <div class="grid2"><div class="fieldwrap"><label class="lab" for="hc-site">Site key</label><input class="field" id="hc-site" name="siteKey" autocomplete="off" data-1p-ignore data-lpignore="true" data-bwignore spellcheck="false" value="${c.siteKey || ''}" placeholder="0x..."></div>
        <div class="fieldwrap"><label class="lab" for="hc-secret">Secret key</label><input class="field" id="hc-secret" name="secretKey" type="password" autocomplete="new-password" data-1p-ignore data-lpignore="true" data-bwignore placeholder="${c.secretKeySet ? `Saved (ends in ${c.secretKeyLast4}). Leave empty to keep it.` : '0x...'}"></div></div>
      <p class="hint">Before switching it on, open the Admin login in a private window to make sure the box appears, so you don't lock yourself out.</p>
      <button class="btn main">Save human check settings</button></form>`;
  }

  // ----- Card payments (Stripe), Super Admins only. Off until switched on. Keys are write-only: never shown again. -----
  function paymentsPanel({ config: c, payments }) {
    const status = c.live ? `On (${c.mode === 'test' ? 'Stripe test mode: no real money' : 'Stripe live mode: real card payments'})` : 'Off: SkiledJob is free, with no search limit';
    return html`<form class="card form-card pay-card" id="pay-f" novalidate><h3>Card payments (Stripe)</h3>
      <p class="pay-status ${c.live ? 'on' : 'off'}"><b>Status:</b> ${status}</p>
      <p class="hint">When this is on, job seekers get 1 free job search a day and can pay once by card for unlimited searches for the number of days below. It does not renew automatically. People type their card on Stripe's own page: SkiledJob never sees or stores card numbers. While it is off, searching is free and unlimited.</p>
      ${c.freePeriodActive ? raw(html`<p class="note"><b>Free period:</b> the site tells members everything is free until ${c.freeUntil}. If you switch payments on before then, change or end the free period below so the message stays true.</p>`) : ''}
      <label class="check"><input type="checkbox" name="enabled" ${c.enabled ? raw('checked') : ''}> Payment section on</label>
      <div class="grid3"><div class="fieldwrap"><label class="lab" for="pay-price">Price (USD)</label><input class="field" id="pay-price" name="priceUsd" type="number" min="0.5" step="0.01" value="${c.priceCents == null ? '' : (c.priceCents / 100).toFixed(2)}"></div>
        <div class="fieldwrap"><label class="lab" for="pay-days">Unlimited searches for (days)</label><input class="field" id="pay-days" name="days" type="number" min="1" max="365" value="${c.days}"></div></div>
      <div class="grid2"><div class="fieldwrap"><label class="lab" for="pay-sk">Stripe secret key</label><input class="field" id="pay-sk" name="secretKey" type="password" autocomplete="new-password" data-1p-ignore data-lpignore="true" data-bwignore placeholder="${c.secretKeySet ? `Saved (ends in ${c.secretKeyLast4}, ${c.mode} mode). Leave empty to keep it.` : 'sk_live_... or sk_test_...'}"><small class="hint">From Stripe: Developers, API keys. A restricted key (rk_...) with Checkout Sessions write access also works.</small></div>
        <div class="fieldwrap"><label class="lab" for="pay-wh">Webhook signing secret</label><input class="field" id="pay-wh" name="webhookSecret" type="password" autocomplete="new-password" data-1p-ignore data-lpignore="true" data-bwignore placeholder="${c.webhookSecretSet ? 'Saved. Leave empty to keep it.' : 'whsec_...'}"><small class="hint">In Stripe, add a webhook to <code>${c.webhookUrl}</code> for checkout.session.completed, checkout.session.async_payment_succeeded and charge.refunded, then paste its signing secret.</small></div></div>
      <div class="dlg-actions"><button type="button" class="btn line" id="pay-test" ${c.secretKeySet ? '' : raw('disabled')}>Test the Stripe key</button><button class="btn main">Save payment settings</button></div>
      <h4>Latest payments</h4>
      ${payments.length ? raw(table(['Job seeker', 'Email', 'Status', 'Amount', 'Paid', 'Unlimited until'], payments.map(p => html`<tr><td>${p.first_name} ${p.last_name}</td><td>${p.email}</td><td>${p.status}</td><td>$${(p.amount_cents / 100).toFixed(2)}</td><td>${p.paid_at ? dateTime(p.paid_at) : '—'}</td><td>${p.unlocked_until ? dateTime(p.unlocked_until) : '—'}</td></tr>`))) : raw('<p class="muted">No payments yet.</p>')}
    </form>`;
  }
  function wirePayments() {
    CJB.onSubmit($('#pay-f'), async f => {
      const price = f.elements.priceUsd.value, sk = f.elements.secretKey.value.trim(), wh = f.elements.webhookSecret.value.trim();
      if (f.elements.enabled.checked && !confirm('Switch card payments on? Job seekers will get 1 free job search a day, and can pay for unlimited searches.')) return;
      await api.put('/api/admin/payments', { enabled: f.elements.enabled.checked, priceUsd: price === '' ? null : Number(price), days: Number(f.elements.days.value) || 30,
        ...(sk ? { secretKey: sk } : {}), ...(wh ? { webhookSecret: wh } : {}) });
      toast('Payment settings saved.'); route();
    });
    $('#pay-test').addEventListener('click', e => act(e.currentTarget, async () => {
      const r = await api.post('/api/admin/payments/test', {});
      toast(`Stripe accepted the key (${r.mode} mode).`);
    }));
  }

  async function accountDlg(id) {
    if (!can('users.manage')) { toast('You need the "users.manage" permission to open accounts.'); return; }
    let d;
    try { d = await api.get(`/api/admin/accounts/${id}`); } catch (err) { toast(err.message); return; }
    const a = d.account, m = d.member;
    const who = m ? `${m.first_name} ${m.last_name}` : 'Member details unavailable';
    const available = Object.keys(ACTIONS).filter(k => !(k === 'restore' && a.status === 'active') && !(k === 'suspend' && a.status === 'suspended') && !(k === 'ban' && a.status === 'banned'));
    dlg.innerHTML = html`<div class="dlg-wide"><h2>${who}</h2>
      <p class="sub">${a.role} · account <code>${a.id}</code>${m ? ` · ${m.email} · ${m.phone || 'no phone'}` : ''}${a.is_sample ? ' · sample data' : ''}${a.is_ghost ? ' · ghost account' : ''}</p>${a.trust_status === 'safe' ? raw(html`<p class="note ok-note"><b>Safe:</b> ${a.trust_reason || 'Marked safe.'}${a.trust_at ? ` (${dateTime(a.trust_at)})` : ''}</p>`) : ''}${d.ghostEvents?.length ? raw(html`<p class="note"><b>With ghost accounts:</b> ${GHOST_KINDS_SUMMARY(d.ghostEvents)}. <a href="#ghosts?id=${d.ghostEvents[0].ghost_id}" data-close>Open the ghost account</a></p>`) : ''}
      ${d.projectReachable ? '' : raw(html`<p class="note">The ${a.role === 'caregiver' ? 'Job Seeker' : 'Employer'} project could not be reached, so only registry data is shown.</p>`)}
      <dl class="facts-list"><div><dt>Status</dt><dd>${a.status}${a.status_reason ? ` (${a.status_reason})` : ''}${a.verification_required ? ' · re-verification required' : ''}</dd></div>
      <div><dt>Risk score</dt><dd>${raw(riskBadge(a.risk_score))} ${a.risk_updated_at ? raw(html`<small class="muted">updated ${dateTime(a.risk_updated_at)}</small>`) : ''}</dd></div>
      <div><dt>Registered</dt><dd>${dateTime(a.created_at)} from <code>${a.registration_ip || 'unknown'}</code></dd></div>
      <div><dt>Last sign-in</dt><dd>${a.last_login_at ? raw(html`${dateTime(a.last_login_at)} from <code>${a.last_login_ip || ''}</code>`) : 'Never'}</dd></div>
      ${m ? raw(html`<div><dt>Verified</dt><dd>Email: ${m.email_verified_at ? 'yes' : 'no'}, phone: ${m.phone_verified_at ? 'yes' : 'no'}</dd></div>
      ${a.role === 'caregiver' ? raw(html`<div><dt>Actively looking</dt><dd>${m.actively_looking == null ? 'Not asked' : m.actively_looking ? 'Yes' : 'No'}</dd></div>${m.actively_looking ? raw(html`<div><dt>Out of work 2 months</dt><dd>${m.unemployed_2_months == null ? 'Not answered' : m.unemployed_2_months ? 'Yes' : 'No'}</dd></div>`) : ''}`) : ''}
      <div><dt>Heard about us</dt><dd>${HEARD_LABEL[m.heard_from] || 'Not asked'}${m.heard_from_other ? `: ${m.heard_from_other}` : ''}</dd></div>
      ${m.referred_by_code || m.referred_by_name ? raw(html`<div><dt>Referred by</dt><dd>${[m.referred_by_code && `Code ${m.referred_by_code}`, m.referred_by_name, m.referred_by_location].filter(Boolean).join(' · ')}</dd></div>`) : ''}
      <div><dt>Active sessions</dt><dd>${d.sessions.length}${m.locked_until && new Date(m.locked_until) > new Date() ? ' · sign-in locked' : ''}</dd></div>`) : ''}</dl>
      ${raw(profileBlock(a, m, d.profile))}
      <p>${a.role === 'caregiver' ? raw(html`<a href="${site(`/caregiver.html?id=${a.id}`)}" target="_blank" rel="noopener">Open public profile</a>`) : ''}</p>
      ${canEdit('users.manage') || canEdit('fraud.review') ? raw(html`<div class="ractions">${canEdit('users.manage') ? available.map(k => raw(html`<button type="button" class="btn ${k === 'restore' ? 'main' : 'line'} sm" data-action="${k}">${ACTIONS[k][0]}</button>`)) : ''}
        ${canEdit('fraud.review') ? raw('<button type="button" class="btn line sm" id="a-analyze">Recompute risk</button>') : ''}
        ${canEdit('users.manage') ? raw(html`<button type="button" class="btn line sm danger-line" id="a-delete">${a.state === 'deleting' ? 'Finish deleting' : 'Delete account'}</button>`) : ''}</div>`) : raw('<p class="ro-note">View only: you can look at this account but not change it.</p>')}
      ${a.state === 'deleting' ? raw('<p class="note">A deletion of this account started but did not finish in every project. The account is blocked. Press Finish deleting to complete it.</p>') : ''}

      <h3>Fraud alerts</h3>${raw(table(['Raised', 'Type', 'Severity', 'Status', 'Signals'], d.alerts.map(x => html`<tr><td>${dateTime(x.created_at)}</td><td>${alertKind(x.kind)}</td><td>${raw(sevBadge(x.severity))}</td><td>${x.status}</td><td class="small">${(x.details.fired || []).join(', ')}</td></tr>`)))}
      <h3>IP history</h3><p class="hint">Location is approximate. VPN and shared-address flags are signals to weigh, not proof.</p>
      ${raw(table(['When', 'Event', 'IP', 'Flags', 'Approx. location', 'Accounts on this IP'], d.ipHistory.map(x => html`<tr><td>${dateTime(x.created_at)}</td><td>${x.event}</td><td><code>${x.ip || ''}</code></td><td>${ipFlags(x)}</td><td>${place(x)}</td><td>${x.accounts_on_ip > 1 ? x.accounts_on_ip : ''}</td></tr>`)))}
      <h3>Risk score history</h3>${raw(table(['When', 'Score', 'Signals'], d.riskHistory.map(x => html`<tr><td>${dateTime(x.computed_at)}</td><td>${x.score}</td><td class="small">${(x.signals.fired || []).join(', ') || 'none'}</td></tr>`)))}
      <h3>Notes</h3>${raw(table(['When', 'By', 'Note'], d.notes.map(n => html`<tr><td>${dateTime(n.created_at)}</td><td>${n.by || ''}</td><td>${n.body}</td></tr>`)))}
      ${canEdit('users.manage') ? raw('<form id="a-note" novalidate><label class="lab" for="a-note-body">Add a note (staff only)</label><textarea class="field" id="a-note-body" name="body" rows="2" maxlength="4000"></textarea><button class="btn line sm">Add note</button></form>') : ''}
      <h3>Admin actions</h3>${raw(table(['When', 'Action', 'By', 'Reason', 'Result'], d.actions.map(x => html`<tr><td>${dateTime(x.created_at)}</td><td>${x.action.replaceAll('_', ' ')}</td><td>${x.by || ''}</td><td>${x.reason}</td><td>${x.result}${x.error ? ` (${x.error})` : ''}</td></tr>`)))}
      <h3>Reports against this account</h3>${raw(table(['When', 'Type', 'Reason', 'Status', 'Details'], d.reports.map(r => html`<tr><td>${date(r.created_at)}</td><td>${r.target_type}</td><td>${r.reason}</td><td>${r.status}</td><td>${r.details || r.message_excerpt || ''}</td></tr>`)))}
      ${d.jobs.length ? raw(html`<h3>Jobs</h3>${raw(table(['Title', 'Status', 'Created'], d.jobs.map(j => html`<tr><td>${j.title}</td><td>${STATUS[j.status]}</td><td>${date(j.created_at)}</td></tr>`)))}`) : ''}
      ${d.applications.length ? raw(html`<h3>Applications</h3>${raw(table(['Job', 'Status', 'Applied'], d.applications.map(x => html`<tr><td>${x.title}</td><td>${STATUS[x.status]}</td><td>${date(x.created_at)}</td></tr>`)))}`) : ''}
      <h3>Recent security events</h3>${raw(table(['When', 'Type', 'IP'], d.securityEvents.map(e => html`<tr><td>${dateTime(e.created_at)}</td><td>${e.kind}</td><td>${e.ip || ''}</td></tr>`)))}
      <div class="dlg-actions"><button type="button" class="btn line" data-close>Close</button></div></div>`;
    if (!dlg.open) dlg.showModal();
    $$('[data-close]', dlg).forEach(b => (b.onclick = () => dlg.close()));
    $('#a-delete', dlg)?.addEventListener('click', () => deleteDlg(`Delete ${who}?`,
      `This permanently deletes the ${a.role === 'employer' ? 'employer account, its jobs and the applications to them' : 'job seeker account, its profile, resume and applications'}, their messages and saved items, in every project. It cannot be undone. The audit log and admin action records are kept, without their email or phone.`,
      async reason => {
        await api.post(`/api/admin/accounts/${a.id}/delete`, { reason, confirm: 'DELETE' });
        toast('Account deleted.');
        if (location.hash.startsWith('#accounts') || location.hash.startsWith('#fraud')) route();
      }));
    $('#a-analyze', dlg)?.addEventListener('click', e => act(e.currentTarget, async () => { const r = await api.post(`/api/admin/accounts/${a.id}/analyze`); toast(`Risk score: ${r.score}`); accountDlg(a.id); }));
    if ($('#a-note', dlg)) CJB.onSubmit($('#a-note', dlg), async f => { await api.post(`/api/admin/accounts/${a.id}/notes`, { body: f.elements.body.value.trim() }); accountDlg(a.id); });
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
