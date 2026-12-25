// Home page: "Find work by category" (the admin-configured job categories, with photos) and "Driving job types".
// Both come from /api/job-categories, so a renamed or disabled category updates here too.
(() => {
  const { $, api, html, raw } = CJB;
  const grid = $('#job-cats'), drive = $('#drive-types');
  if (!grid) return;

  /** Photo for each category; categories without one get an icon tile. */
  const PHOTO = {
    'restaurant-food-service': 'cat-restaurant.jpg', 'cleaning-janitorial': 'cat-cleaning.jpg',
    'warehouse-distribution': 'cat-warehouse.jpg', 'retail-grocery': 'cat-retail.jpg', 'hotel-hospitality': 'cat-hotel.jpg',
    'general-labor-construction': 'cat-construction.jpg', 'healthcare-support': 'cat-healthcare.jpg',
    'childcare-education': 'cat-education.jpg', 'agriculture-outdoor': 'cat-outdoor.jpg', 'personal-community-services': 'cat-personal.jpg',
    'manufacturing-production': 'cat-manufacturing.jpg', 'security-building-services': 'cat-security.jpg', 'office-administrative': 'cat-office.jpg',
    'automotive-car-services': 'cat-automotive.jpg', 'waste-recycling': 'cat-waste.jpg',
  };
  const DRIVE = ['drive-taxi.jpg', 'drive-van.jpg', 'drive-shuttle.jpg'];
  const ICON = {
    'manufacturing-production': '<path d="M3 21V10l6 4V10l6 4V6h6v15z"/><path d="M7 17h2M12 17h2M17 17h2"/>',
    'security-building-services': '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="m9 12 2 2 4-4"/>',
    'office-administrative': '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M3 13h18"/>',
    'automotive-car-services': '<path d="M5 16V12l2-5h10l2 5v4"/><path d="M3 16h18v3H3z"/><circle cx="7.5" cy="19" r="1.5"/><circle cx="16.5" cy="19" r="1.5"/>',
    'waste-recycling': '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/><path d="M10 11v6M14 11v6"/>',
    other: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5h6v2"/>',
  };
  const ARROW = '<svg viewBox="0 0 9 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 1.5L7.5 8L1.5 14.5"/></svg>';
  const jobsUrl = (cat, q) => `search.html?type=jobs&special=1&jobCategory=${encodeURIComponent(cat)}${q ? `&q=${encodeURIComponent(q)}` : ''}`;

  const media = c => {
    if (c.slug === 'transportation-delivery') return `<span class="jc-media jc-trio">${DRIVE.map(p => `<img src="images/${p}" alt="" decoding="async" loading="lazy">`).join('')}</span>`;
    if (PHOTO[c.slug]) return `<span class="jc-media"><img src="images/${PHOTO[c.slug]}" alt="" decoding="async" loading="lazy"></span>`;
    return `<span class="jc-media jc-icon"><svg viewBox="0 0 24 24" aria-hidden="true">${ICON[c.slug] || ICON.other}</svg></span>`;
  };

  /** One sliding row: it slides on its own, one card every few seconds, round and round. It pauses while the pointer
   *  or keyboard focus is on it, and for a few seconds after someone scrolls or presses an arrow, then carries on. */
  function slider() {
    const box = grid.closest('.jc-slider'); if (!box) return;
    const prev = $('.jc-nav.prev', box), next = $('.jc-nav.next', box);
    const step = () => grid.clientWidth * 0.9;
    const atEnd = () => grid.scrollLeft + grid.clientWidth >= grid.scrollWidth - 4;
    const update = () => { prev.disabled = grid.scrollLeft <= 4; next.disabled = false; box.classList.toggle('fits', grid.scrollWidth <= grid.clientWidth + 4); };
    let resumeAt = 0;
    const touched = () => { resumeAt = Date.now() + 6000; };
    prev.addEventListener('click', () => { touched(); grid.scrollBy({ left: -step(), behavior: 'smooth' }); });
    next.addEventListener('click', () => { touched(); atEnd() ? grid.scrollTo({ left: 0, behavior: 'smooth' }) : grid.scrollBy({ left: step(), behavior: 'smooth' }); });
    ['pointerdown', 'wheel', 'touchstart', 'keydown'].forEach(e => grid.addEventListener(e, touched, { passive: true }));
    grid.addEventListener('scroll', update, { passive: true });
    addEventListener('resize', update);
    update();
    const reduce = matchMedia('(prefers-reduced-motion: reduce)');
    setInterval(() => {
      if (reduce.matches || document.hidden || Date.now() < resumeAt || box.matches(':hover') || box.contains(document.activeElement)) return;
      const card = grid.firstElementChild; if (!card || box.classList.contains('fits')) return;
      grid.scrollTo({ left: atEnd() ? 0 : grid.scrollLeft + card.getBoundingClientRect().width + 16, behavior: 'smooth' });
    }, 3000);
  }

  /** Clicking a category card first explains the job type, with a button to the live search. Ctrl/middle click still
   *  opens the search directly (the card stays a normal link). */
  function aboutDialog(results) {
    const ABOUT = window.CJB_CATEGORY_ABOUT || {};
    let dlg = $('#jc-about');
    if (!dlg) { dlg = document.createElement('dialog'); dlg.id = 'jc-about'; dlg.className = 'dlg jc-about'; dlg.setAttribute('aria-labelledby', 'jc-about-h'); document.body.append(dlg); }
    dlg.addEventListener('click', e => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });
    grid.addEventListener('click', e => {
      const card = e.target.closest('a.jc[data-cat]');
      if (!card || e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;
      const c = results.find(x => x.slug === card.dataset.cat), a = ABOUT[card.dataset.cat];
      if (!c || !a) return;
      e.preventDefault();
      const photo = c.slug === 'transportation-delivery' ? DRIVE[1] : PHOTO[c.slug];
      dlg.innerHTML = html`<div class="jc-about-in">
        ${photo ? raw(html`<img class="jc-about-img" src="images/${photo}" alt="" decoding="async">`) : ''}
        <div class="jc-about-body">
          <h2 id="jc-about-h">${c.name}</h2>
          <p>${a.text}</p>
          <h3>Common jobs</h3><ul class="jc-about-tags">${a.jobs.map(j => raw(html`<li>${j}</li>`))}</ul>
          <h3>What employers often look for</h3><ul class="jc-about-list">${a.skills.map(s => raw(html`<li>${s}</li>`))}</ul>
          <p class="hint">Pay, schedule and requirements are different for every job. Check each job listing for the details.</p>
          <div class="dlg-actions"><button type="button" class="btn line" data-close>Close</button><a class="btn main" href="${jobsUrl(c.slug)}">See open ${c.name} jobs</a></div>
        </div></div>`;
      dlg.showModal();
    });
  }

  api.get('/api/job-categories').then(({ results }) => {
    const ABOUT = window.CJB_CATEGORY_ABOUT || {};
    // Hovering (or keyboard focus) shows the first sentence of the description over the photo.
    const blurb = c => { const t = ABOUT[c.slug]?.text; return t ? html`<span class="jc-blurb" aria-hidden="true"><span>${t.split(/(?<=\.)\s/)[0]}</span><em>Click to read more</em></span>` : ''; };
    grid.innerHTML = results.map(c => html`<a class="jc" href="${jobsUrl(c.slug)}" data-cat="${c.slug}">${raw(media(c).replace(/<\/span>$/, blurb(c) + '</span>'))}<b>${c.name}${raw(ARROW)}</b>${c.jobTypes.length ? raw(html`<small>${c.jobTypes.length} job types</small>`) : ''}</a>`).join('');
    slider();
    aboutDialog(results);
    const t = results.find(c => c.slug === 'transportation-delivery');
    if (!drive || !t || !t.jobTypes.length) return;
    $('#drive-list').innerHTML = t.jobTypes.map(j => html`<li><a href="${jobsUrl(t.slug, j.search)}"><b>${j.title}</b><span>${j.work}</span></a></li>`).join('');
    $('#drive-all').href = jobsUrl(t.slug);
    drive.hidden = false;
  }).catch(() => { grid.closest('section').hidden = true; });
})();
