// Home page: "Find work by category" (the admin-configured job categories: an icon, the name and the number of open
// jobs) and "Job types" (shown once a visitor asks for a category's job types). The Motivation page: the job clock.
// Both come from /api/job-categories, so a renamed or disabled category updates here too.
(() => {
  const { $, api, html, raw } = CJB;
  const grid = $('#job-cats'), drive = $('#drive-types');
  if (!grid && !$('#hero-gear')) return;

  /** Photo for each category; categories without one get an icon tile. */
  const PHOTO = {
    'restaurant-food-service': 'cat-restaurant.webp', 'cleaning-janitorial': 'cat-cleaning.webp',
    'warehouse-distribution': 'cat-warehouse.webp', 'retail-grocery': 'cat-retail.webp', 'hotel-hospitality': 'cat-hotel.webp',
    'general-labor-construction': 'cat-construction.webp', 'healthcare-support': 'cat-healthcare.webp',
    'childcare-education': 'cat-education.webp', 'agriculture-outdoor': 'cat-outdoor.webp', 'personal-community-services': 'cat-personal.webp',
    'manufacturing-production': 'cat-manufacturing.webp', 'security-building-services': 'cat-security.webp', 'office-administrative': 'cat-office.webp',
    'automotive-car-services': 'cat-automotive.webp', 'waste-recycling': 'cat-waste.webp',
  };
  const DRIVE = ['drive-taxi.webp', 'drive-van.webp', 'drive-shuttle.webp'];
  const ICON = {
    'manufacturing-production': '<path d="M3 21V10l6 4V10l6 4V6h6v15z"/><path d="M7 17h2M12 17h2M17 17h2"/>',
    'security-building-services': '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="m9 12 2 2 4-4"/>',
    'office-administrative': '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M3 13h18"/>',
    'automotive-car-services': '<path d="M5 16V12l2-5h10l2 5v4"/><path d="M3 16h18v3H3z"/><circle cx="7.5" cy="19" r="1.5"/><circle cx="16.5" cy="19" r="1.5"/>',
    'waste-recycling': '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/><path d="M10 11v6M14 11v6"/>',
    other: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5h6v2"/>',
  };
  const jobsUrl = (cat, q) => `/search?type=jobs&special=1&jobCategory=${encodeURIComponent(cat)}${q ? `&q=${encodeURIComponent(q)}` : ''}`;

  /** Clicking a category card first explains the job type, with a button to the live search. Ctrl/middle click still
   *  opens the search directly (the card stays a normal link). */
  function aboutDialog(results) {
    const ABOUT = window.CJB_CATEGORY_ABOUT || {};
    let dlg = $('#jc-about');
    if (!dlg) { dlg = document.createElement('dialog'); dlg.id = 'jc-about'; dlg.className = 'dlg jc-about'; dlg.setAttribute('aria-labelledby', 'jc-about-h'); document.body.append(dlg); }
    dlg.addEventListener('click', e => {
      const t = e.target.closest('[data-types]');
      if (t) { dlg.close(); document.dispatchEvent(new CustomEvent('cjb:job-types', { detail: t.dataset.types })); return; }
      if (e.target === dlg || e.target.closest('[data-close]')) dlg.close();
    });
    const open = slug => {
      const c = results.find(x => x.slug === slug), a = ABOUT[slug];
      if (!c || !a) return false;
      const photo = c.slug === 'transportation-delivery' ? DRIVE[1] : PHOTO[c.slug];
      dlg.innerHTML = html`<div class="jc-about-in">
        ${photo ? raw(html`<img class="jc-about-img" src="images/${photo}" alt="" decoding="async">`) : ''}
        <div class="jc-about-body">
          <h2 id="jc-about-h">${c.name}</h2>
          <p>${a.text}</p>
          <h3>Common jobs</h3><ul class="jc-about-tags">${a.jobs.map(j => raw(html`<li>${j}</li>`))}</ul>
          <h3>What employers often look for</h3><ul class="jc-about-list">${a.skills.map(s => raw(html`<li>${s}</li>`))}</ul>
          <p class="hint">Pay, schedule and requirements are different for every job. Check each job listing for the details.</p>
          <div class="dlg-actions"><button type="button" class="btn line" data-close>Close</button>${c.jobTypes?.length && drive ? raw(html`<button type="button" class="btn line" data-types="${c.slug}">Show job types</button>`) : ''}<a class="btn main" href="${jobsUrl(c.slug)}">See open ${c.name} jobs</a></div>
        </div></div>`;
      dlg.showModal();
      return true;
    };
    grid?.addEventListener('click', e => {
      const card = e.target.closest('a[data-cat]');
      if (!card || e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;
      if (open(card.dataset.cat)) e.preventDefault();
    });
    return open;
  }

  /** Line icon for each job type (24 x 24, drawn with strokes). */
  const MARK = {
    'restaurant-food-service': '<path d="M7 3v7a2 2 0 0 0 2 2v9M5 3v5M9 3v5M17 3c-2.5 2-2.5 7 0 9v9"/>',
    'cleaning-janitorial': '<path d="M15 3l-5 9M5 12h9l2 9H3z"/><path d="M8 16v5M12 16v5"/>',
    'warehouse-distribution': '<path d="M3 8l9-5 9 5v8l-9 5-9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>',
    'retail-grocery': '<path d="M3 4h2l2.5 11h10L20 7H6.2"/><circle cx="9" cy="19.5" r="1.3"/><circle cx="17" cy="19.5" r="1.3"/>',
    'hotel-hospitality': '<path d="M3 18V7M3 14h18v4M21 14v-1a3 3 0 0 0-3-3h-7v4"/><circle cx="7" cy="11" r="1.6"/>',
    'general-labor-construction': '<path d="M4 16a8 8 0 0 1 16 0"/><path d="M2 16h20v3H2zM10 8V5h4v3"/>',
    'manufacturing-production': '<path d="M3 21V10l6 4V10l6 4V6h6v15z"/><path d="M7 17h2M12 17h2M17 17h2"/>',
    'transportation-delivery': '<path d="M2 6h11v10H2zM13 9h4l4 4v3h-8"/><circle cx="6" cy="18" r="1.6"/><circle cx="17" cy="18" r="1.6"/>',
    'healthcare-support': '<path d="M12 21s-7-4.5-9-9a5 5 0 0 1 9-3 5 5 0 0 1 9 3c-2 4.5-9 9-9 9z"/><path d="M12 9v6M9 12h6"/>',
    'childcare-education': '<path d="M4 5h6a2 2 0 0 1 2 2v13a2 2 0 0 0-2-2H4zM20 5h-6a2 2 0 0 0-2 2v13a2 2 0 0 1 2-2h6z"/>',
    'security-building-services': '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="m9 12 2 2 4-4"/>',
    'office-administrative': '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M3 13h18"/>',
    'automotive-car-services': '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/>',
    'agriculture-outdoor': '<path d="M12 21v-8M12 13c-4 0-7-3-7-8 5 0 7 3 7 8zM12 13c4 0 7-3 7-8-5 0-7 3-7 8z"/>',
    'personal-community-services': '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><path d="M8 7.5 20 18M8 16.5 20 6"/>',
    'waste-recycling': '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/><path d="M10 11v6M14 11v6"/>',
  };

  /** Outline of a toothed wheel: n teeth between radius r (valleys) and R (tips), centred on 0,0. */
  function gearPath(n, r, R) {
    const pts = [], step = (Math.PI * 2) / n;
    for (let i = 0; i < n; i++) {
      const a = i * step;
      [[a - step * 0.5, r], [a - step * 0.28, r], [a - step * 0.18, R], [a + step * 0.18, R], [a + step * 0.28, r]]
        .forEach(([t, rad]) => pts.push(`${(Math.cos(t) * rad).toFixed(2)},${(Math.sin(t) * rad).toFixed(2)}`));
    }
    return `M${pts.join('L')}Z`;
  }

  /** Home hero: the job clock. A dial without numbers; the 16 job marks sit around it where the numbers would be,
   *  and the hands show the visitor's own local time. Pointing at a mark names it in the middle; clicking opens
   *  its jobs. */
  function heroGear(results, open) {
    const box = $('#hero-gear'); if (!box) return;
    const list = results.filter(c => MARK[c.slug]);
    if (!list.length) return;
    const n = list.length, esc = CJB.esc || (x => x);
    // A clock with no numbers: a nude dial with minute marks, the job icons around it where the numbers would be,
    // and hands that show the real time. The logo sits in the black centre.
    const f = v => v.toFixed(2);
    const R = 15, at = (a, r) => `${f(Math.cos(a) * r)},${f(Math.sin(a) * r)}`;
    const ticks = Array.from({ length: 60 }, (_, k) => {
      const a = k * Math.PI / 30, r1 = k % 5 ? 91 : 87, c = Math.cos(a), s2 = Math.sin(a);
      return `<line class="${k % 5 ? 'clk-tick' : 'clk-tick big'}" x1="${f(c * r1)}" y1="${f(s2 * r1)}" x2="${f(c * 95)}" y2="${f(s2 * 95)}"/>`;
    }).join('');
    // Clockwork you can see, laid out like a real watch movement: a centre wheel under the logo, wheels of different
    // sizes with spokes layered over it, an escape wheel that ticks, a balance wheel that swings back and forth with
    // its hairspring, ruby jewels on the pivots, a steel bridge and blued screws. Everything is clipped to the opening.
    const P = (a, r) => `${f(Math.cos(a) * r)},${f(Math.sin(a) * r)}`;
    const windows = (k, rh, ri, sw) => Array.from({ length: k }, (_, i) => {
      const a0 = i * 2 * Math.PI / k, a1 = (i + 1) * 2 * Math.PI / k, di = sw / rh, dO = sw / ri;
      return `M${P(a0 + di, rh)}L${P(a0 + dO, ri)}A${ri} ${ri} 0 0 1 ${P(a1 - dO, ri)}L${P(a1 - di, rh)}A${rh} ${rh} 0 0 0 ${P(a0 + di, rh)}Z`;
    }).join('');
    const escPath = (n, r, R) => {
      const st = 2 * Math.PI / n, pts = [];
      for (let i = 0; i < n; i++) { const a = i * st; [[a, r], [a + st * .5, R], [a + st * .64, R * .95], [a + st * .82, r]].forEach(([t, q]) => pts.push(P(t, q))); }
      return `M${pts.join('L')}Z`;
    };
    const jewel = (x, y, r = 2.2) => `<circle class="clk-jewel" cx="${f(x)}" cy="${f(y)}" r="${r}"/><circle class="clk-jewel-hi" cx="${f(x - r * .3)}" cy="${f(y - r * .3)}" r="${f(r * .35)}"/>`;
    const screw = (x, y, rot) => `<g transform="translate(${f(x)} ${f(y)}) rotate(${rot})"><circle class="clk-screw" r="3"/><line class="clk-screw-slot" x1="-2.2" x2="2.2"/></g>`;
    // A wheel: n teeth (tips at R, valleys at R-d), a rim, k spokes, a pinion in the middle and a jewel on the pivot.
    const wheel = (x, y, n, R, k, cls, spin) => {
      const d = Math.max(1.6, R * .08), ri = R - d - Math.max(2, R * .1), rh = Math.max(3, R * .2);
      return `<g transform="translate(${f(x)} ${f(y)})"><g class="clk-gear ${cls}" style="animation:${spin}">
        <path fill-rule="evenodd" d="${gearPath(n, R - d, R)}${windows(k, rh, ri, Math.max(1.1, R * .05))}"/>
        <path class="clk-pinion" d="${gearPath(Math.max(7, Math.round(n / 7)), rh * .75, rh * 1.05)}"/></g>${jewel(0, 0, Math.max(1.6, R * .09))}</g>`;
    };
    const works = `<defs><clipPath id="clk-clip"><circle r="61"/></clipPath></defs><circle class="clk-open" r="61"/>
      <g clip-path="url(#clk-clip)"><g class="clk-works">
        <circle class="clk-plate-ring" r="55"/>
        ${wheel(0, 0, 64, 44, 4, 'brass', 'gear-spin 240s linear infinite')}
        ${wheel(-35, -28, 42, 24, 5, 'gold', 'gear-spin 60s linear infinite reverse')}
        ${wheel(37, -30, 30, 18, 4, 'brass', 'gear-spin 22s linear infinite')}
        ${wheel(2, -50, 22, 11, 3, 'steel', 'gear-spin 9s linear infinite reverse')}
        ${wheel(-17, -52, 14, 7, 3, 'brass', 'gear-spin 5s linear infinite')}
        ${wheel(-54, 4, 20, 10, 3, 'gold', 'gear-spin 7s linear infinite')}
        ${wheel(4, 49, 36, 16, 5, 'gold', 'gear-spin 30s linear infinite reverse')}
        ${wheel(22, 53, 16, 8, 3, 'steel', 'gear-spin 6s linear infinite')}
        ${wheel(55, 0, 18, 8.5, 3, 'brass', 'gear-spin 8s linear infinite reverse')}
        <g transform="translate(36 32)"><g class="clk-gear steel" style="animation:gear-spin 15s steps(15) infinite"><path fill-rule="evenodd" d="${escPath(15, 10.5, 15)}${windows(3, 3, 8.5, 1)}"/></g>${jewel(0, 0, 1.6)}</g>
        <path class="clk-bridge" d="M60 4 C 48 8, 40 20, 38 30 L 33 36 C 30 40, 36 44, 40 40 L 46 30 C 50 22, 56 16, 61 14 Z"/>
        ${screw(55, 10, 20)}${jewel(36, 32, 1.8)}
        <g transform="translate(-34 33)"><g class="clk-balance"><circle class="clk-bal-ring" r="17"/><path class="clk-bal-spoke" d="M-17 0H17M0 -17V17"/>
          ${[0, 1, 2, 3].map(i => `<circle class="clk-bal-screw" cx="${f(Math.cos(i * Math.PI / 2 + .4) * 17)}" cy="${f(Math.sin(i * Math.PI / 2 + .4) * 17)}" r="1.5"/>`).join('')}
          <polyline class="clk-spring" points="${Array.from({ length: 90 }, (_, i) => { const t = i * .28, r = 1.6 + t * .55; return P(t, r); }).join(' ')}"/></g>
          <path class="clk-bridge" d="M-24 24 L -4 -2 C 0 -6, 6 -2, 3 3 L -14 26 Z"/>${screw(-19, 24, 70)}${jewel(0, 0, 2.6)}</g>
        ${screw(-57, -20, 35)}${screw(22, -56, 120)}${screw(54, -18, 80)}
      </g></g>`;
    const hand = (cls, len, tail) => `<g class="clk-hand ${cls}"><line x1="0" y1="${tail}" x2="0" y2="${-len}"/></g>`;
    const RI = 75, size = 29;                         // icon ring radius and icon box size, in the 200-unit dial
    box.classList.add('clock');
    box.innerHTML = `<svg class="clk-face" viewBox="-100 -100 200 200" aria-hidden="true"><defs>
        <radialGradient id="gear-orange"><stop offset="0" stop-color="#F3C46B"/><stop offset="1" stop-color="#BF7228"/></radialGradient><radialGradient id="wheel-sakura"><stop offset="0" stop-color="#FFE3EC"/><stop offset="1" stop-color="#F49BBB"/></radialGradient><radialGradient id="wheel-daisy"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#E4E6EE"/></radialGradient><radialGradient id="wheel-gear"><stop offset="0" stop-color="#D9C4FA"/><stop offset="1" stop-color="#8E62DA"/></radialGradient><radialGradient id="clk-nude" cx="40%" cy="35%"><stop offset="0" stop-color="#2A4A35"/><stop offset=".65" stop-color="#173022"/><stop offset="1" stop-color="#0E1D14"/></radialGradient></defs>
        <circle class="clk-dial" r="98"/><circle class="clk-rim" r="98"/><circle class="clk-inner" r="62"/>${ticks}${works}
        ${hand('clk-h', 52, 10)}${hand('clk-m', 66, 12)}${hand('clk-s', 72, 16)}<circle class="clk-pin" r="3"/></svg>
      ${list.map((c, i) => {
        const th = (Math.PI * 2 / n) * i - Math.PI / 2;
        const x = 50 + (Math.cos(th) * RI) / 2, y = 50 + (Math.sin(th) * RI) / 2;
        return `<a class="gear-mark" href="${jobsUrl(c.slug)}" data-cat="${c.slug}" aria-label="${esc(c.name)}"
          style="left:${x.toFixed(3)}%;top:${y.toFixed(3)}%;width:${size / 2}%;height:${size / 2}%">
          <span><svg viewBox="0 0 24 24" aria-hidden="true">${MARK[c.slug]}</svg></span></a>`;
      }).join('')}
      <div class="gear-hub"><img class="mark-road" src="images/logo-road.webp?v=1" alt="SkiledJob" width="64" height="40"><span class="gear-name" aria-live="polite"></span></div>`;
    // The hands follow the real time; the second hand ticks once a second.
    const hands = { h: $('.clk-h', box), m: $('.clk-m', box), s: $('.clk-s', box) };
    const tick = () => {
      const d = new Date(), s3 = d.getSeconds(), m3 = d.getMinutes() + s3 / 60, h3 = (d.getHours() % 12) + m3 / 60;
      hands.h.style.transform = `rotate(${h3 * 30}deg)`;
      hands.m.style.transform = `rotate(${m3 * 6}deg)`;
      hands.s.style.transform = `rotate(${s3 * 6}deg)`;
    };
    tick(); setInterval(tick, 1000);
    const label = $('.gear-name', box);
    const name = slug => results.find(c => c.slug === slug)?.name || '';
    // The name must stay inside the white circle: long names ("Security & Building Services") get smaller text.
    const hub = $('.gear-hub', box), logo = $('img', hub);
    const fits = () => {
      const r = hub.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2, rad = r.width / 2 - 8;
      const inside = (x, y) => Math.hypot(x - cx, y - cy) <= rad;
      for (const el of [label, logo]) {
        const b = el.getBoundingClientRect();
        if (![[b.left, b.top], [b.right, b.top], [b.left, b.bottom], [b.right, b.bottom]].every(([x, y]) => inside(x, y))) return false;
      }
      return label.scrollWidth <= label.clientWidth + 1;
    };
    const fit = () => {
      label.style.fontSize = '';
      let px = parseFloat(getComputedStyle(label).fontSize);
      for (let i = 0; i < 40 && px > 9 && !fits(); i++) label.style.fontSize = (px -= 0.5) + 'px';
    };
    const show = el => { label.textContent = el ? name(el.dataset.cat) : ''; box.classList.toggle('named', !!el); if (el) fit(); };
    box.addEventListener('pointerover', e => show(e.target.closest('.gear-mark')));
    box.addEventListener('pointerleave', () => show(null));
    box.addEventListener('focusin', e => show(e.target.closest('.gear-mark')));
    box.addEventListener('focusout', () => show(null));
    box.addEventListener('click', e => {
      const el = e.target.closest('.gear-mark');
      if (!el || e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;
      if (open && open(el.dataset.cat)) e.preventDefault();
    });
    box.hidden = false;
  }

  const counts = grid ? api.shared('/api/public/home').then(d => new Map(d.categories.map(c => [c.slug, c.openJobs]))).catch(() => null) : Promise.resolve(null);
  Promise.all([api.shared('/api/job-categories'), counts]).then(([{ results }, openCounts]) => {
    // One tile per category: icon, name and how many jobs are open now (left out if the number could not be loaded).
    if (grid) grid.innerHTML = results.map(c => {
      const n = openCounts ? openCounts.get(c.slug) || 0 : null;
      return html`<li><a class="ctile" href="${jobsUrl(c.slug)}" data-cat="${c.slug}"><span class="ctile-ico"><svg viewBox="0 0 24 24" aria-hidden="true">${raw(MARK[c.slug] || ICON.other)}</svg></span><b>${c.name}</b>${n == null ? '' : raw(html`<small>${n ? `${n.toLocaleString('en-US')} open ${n === 1 ? 'job' : 'jobs'}` : 'No open jobs yet'}</small>`)}</a></li>`;
    }).join('');
    const open = aboutDialog(results);
    heroGear(results, open);
    // "Job types": one button per category; the chosen one shows its job types (driving first, as before).
    const typed = results.filter(c => c.jobTypes.length);
    if (!drive || !grid || !typed.length) return;
    const ALT = { 'drive-taxi.webp': 'Smiling taxi driver beside a yellow cab', 'drive-van.webp': 'Delivery driver loading packages into a van', 'drive-shuttle.webp': 'Shuttle bus on a tree-lined road' };
    const pick = slug => {
      const c = typed.find(x => x.slug === slug) || typed[0];
      $('#jt-tabs').querySelectorAll('button').forEach(b => { const on = b.dataset.cat === c.slug; b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; });
      const pics = c.slug === 'transportation-delivery' ? DRIVE : PHOTO[c.slug] ? [PHOTO[c.slug]] : [];
      $('#drive-photos').innerHTML = pics.map(p => html`<img src="images/${p}" alt="${ALT[p] || c.name}" width="154" height="120" loading="lazy" decoding="async">`).join('');
      $('#drive-photos').hidden = !pics.length;
      $('#drive-list').innerHTML = c.jobTypes.map(j => html`<li><a href="${jobsUrl(c.slug, j.search)}"><b>${j.title}</b><span>${j.work}</span></a></li>`).join('');
      $('#drive-all').href = jobsUrl(c.slug);
      $('#drive-all').textContent = `See all ${c.name} jobs`;
    };
    $('#jt-tabs').innerHTML = typed.map(c => html`<button type="button" role="tab" data-cat="${c.slug}">${c.name}</button>`).join('');
    $('#jt-tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) pick(b.dataset.cat); });
    $('#jt-tabs').addEventListener('keydown', e => {
      const fwd = e.key === 'ArrowRight' || e.key === 'ArrowDown', back = e.key === 'ArrowLeft' || e.key === 'ArrowUp';
      if (!fwd && !back) return;
      const bs = [...$('#jt-tabs').querySelectorAll('button')], i = bs.indexOf(document.activeElement);
      const n = bs[(i + (fwd ? 1 : -1) + bs.length) % bs.length]; n.focus(); pick(n.dataset.cat); e.preventDefault();
    });
    // The job types list stays hidden until someone asks for a category's job types (the button in its dialog).
    document.addEventListener('cjb:job-types', e => {
      pick(e.detail); drive.hidden = false;
      drive.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
      $('#jt-tabs button[aria-selected="true"]')?.focus({ preventScroll: true });
    });
  }).catch(() => { if (grid) grid.closest('section').hidden = true; });
})();
