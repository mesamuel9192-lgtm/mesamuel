// Home page: "Find work by category" (the admin-configured job categories, with photos) and "Driving job types".
// Both come from /api/job-categories, so a renamed or disabled category updates here too.
(() => {
  const { $, api, html, raw } = CJB;
  const grid = $('#job-cats'), drive = $('#drive-types');
  if (!grid && !drive && !$('#hero-gear')) return;   // the home page, the Job categories page, or the job clock on the Motivation page

  /** Photo for each category; categories without one get an icon tile. */
  const PHOTO = {
    'transportation-delivery': 'drive-taxi.webp',
    care: 'cat-care.webp',
    'restaurant-food-service': 'cat-restaurant.webp', 'cleaning-janitorial': 'cat-cleaning.webp',
    'warehouse-distribution': 'cat-warehouse.webp', 'retail-grocery': 'cat-retail.webp', 'hotel-hospitality': 'cat-hotel.webp',
    'general-labor-construction': 'cat-construction.webp', 'healthcare-support': 'cat-healthcare.webp',
    'childcare-education': 'cat-education.webp', 'agriculture-outdoor': 'cat-outdoor.webp', 'personal-community-services': 'cat-personal.webp',
    'manufacturing-production': 'cat-manufacturing.webp', 'security-building-services': 'cat-security.webp', 'office-administrative': 'cat-office.webp',
    'automotive-car-services': 'cat-automotive.webp', 'waste-recycling': 'cat-waste.webp',
    'professional-business-services': 'cat-professional.webp', 'recruitment-talent-acquisition': 'cat-recruitment.webp',
  };
  /** Short silent clip for each category (free Pexels videos, see images/CREDITS.md). It plays over the photo while the
   *  pointer is on the card and is only downloaded then. */
  const VIDEO = {
    care: 'cat-care.mp4', 'restaurant-food-service': 'cat-restaurant.mp4', 'cleaning-janitorial': 'cat-cleaning.mp4', 'warehouse-distribution': 'cat-warehouse.mp4',
    'retail-grocery': 'cat-retail.mp4', 'hotel-hospitality': 'cat-hotel.mp4', 'general-labor-construction': 'cat-construction.mp4',
    'healthcare-support': 'cat-healthcare.mp4', 'childcare-education': 'cat-education.mp4', 'agriculture-outdoor': 'cat-outdoor.mp4?v=2',
    'personal-community-services': 'cat-personal.mp4', 'manufacturing-production': 'cat-manufacturing.mp4',
    'security-building-services': 'cat-security.mp4?v=2', 'office-administrative': 'cat-office.mp4?v=2', 'automotive-car-services': 'cat-automotive.mp4',
    'waste-recycling': 'cat-waste.mp4', 'transportation-delivery': 'cat-delivery.mp4', 'professional-business-services': 'cat-professional.mp4', 'recruitment-talent-acquisition': 'cat-recruitment.mp4',
  };
  const ICON = {
    'manufacturing-production': '<path d="M3 21V10l6 4V10l6 4V6h6v15z"/><path d="M7 17h2M12 17h2M17 17h2"/>',
    'security-building-services': '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="m9 12 2 2 4-4"/>',
    'office-administrative': '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M3 13h18"/>',
    'automotive-car-services': '<path d="M5 16V12l2-5h10l2 5v4"/><path d="M3 16h18v3H3z"/><circle cx="7.5" cy="19" r="1.5"/><circle cx="16.5" cy="19" r="1.5"/>',
    'waste-recycling': '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/><path d="M10 11v6M14 11v6"/>',
    'professional-business-services': '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5h6v2M8 12h8M8 16h5"/>',
    'recruitment-talent-acquisition': '<circle cx="10" cy="8" r="3"/><path d="M4.5 18a5.5 5.5 0 0 1 11 0"/><circle cx="17" cy="15" r="3"/><path d="m19.2 17.2 2.3 2.3"/>',
    other: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5h6v2"/>',
  };
  const ARROW = '<svg viewBox="0 0 9 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 1.5L7.5 8L1.5 14.5"/></svg>';
  const jobsUrl = (cat, q) => cat === 'care'
    ? `/search?type=jobs&care=1${q ? `&careJobType=${encodeURIComponent(q)}` : ''}`   // Care Jobs: q is a care job type slug
    : `/search?type=jobs&special=1&jobCategory=${encodeURIComponent(cat)}${q ? `&q=${encodeURIComponent(q)}` : ''}`;
  /** What each care job type is (the types themselves come from /api/care-job-types). */
  const CARE_WORK = {
    caregiver: 'Help at home with daily living', 'home-health-aide': 'Health and personal care at home',
    cna: 'Certified nursing assistant', 'personal-care-assistant': 'Bathing, dressing, meals and errands',
    'direct-support-professional': 'Support for people with disabilities', 'nursing-assistant': 'Patient care with a nursing team',
    housekeeper: 'Cleaning and home upkeep', 'companion-caregiver': 'Company, outings and light help',
  };

  const clip = c => VIDEO[c.slug] ? `<video class="jc-video" muted loop playsinline preload="none" aria-hidden="true" tabindex="-1" data-src="media/cat/${VIDEO[c.slug]}"></video>` : '';
  // The photos are decorative here: the category name is the card's text. Width and height keep the page from jumping.
  const media = c => {
    if (PHOTO[c.slug]) return `<span class="jc-media"><img src="images/${PHOTO[c.slug]}" alt="" width="400" height="250" decoding="async" loading="lazy">${clip(c)}</span>`;
    return `<span class="jc-media jc-icon"><svg viewBox="0 0 24 24" aria-hidden="true">${ICON[c.slug] || ICON.other}</svg></span>`;
  };

  /** Desktop: one row that slides by itself (see below) and also moves when the visitor presses an arrow, swipes, scrolls or drags it.
   *  It never ends: a copy of the cards follows the last one (Waste Management is followed by Care Jobs again), and when
   *  the row reaches the copy it jumps back by one set without animation, so both arrows always work. Phones (under 768 px) get a 2-column grid of
   *  6 categories instead (styles.css) and a button that shows all of them. */
  function slider(total) {
    const box = grid.closest('.jc-slider'); if (!box) return;
    const prev = $('.jc-nav.prev', box), next = $('.jc-nav.next', box);
    const reduce = matchMedia('(prefers-reduced-motion: reduce)');
    const how = () => (reduce.matches ? 'auto' : 'smooth');
    const step = () => grid.clientWidth * 0.9;
    // The copy: hidden from screen readers and the Tab key (the real cards are already there), hidden on phones (styles.css).
    const real = [...grid.querySelectorAll(':scope > .jc')];
    for (const c of real) {
      const k = c.cloneNode(true);
      k.classList.add('jc-clone'); k.setAttribute('aria-hidden', 'true'); k.tabIndex = -1;
      k.querySelectorAll('a,button,video').forEach(x => x.setAttribute('tabindex', '-1'));
      grid.append(k);
    }
    const first = grid.querySelector('.jc-clone');
    const setW = () => (first ? first.offsetLeft - real[0].offsetLeft : 0);
    const jump = left => { grid.style.scrollSnapType = 'none'; grid.scrollLeft = left; void grid.offsetWidth; grid.style.scrollSnapType = ''; };
    const wrap = () => {
      const w = setW(); if (!w || drag) return;
      if (grid.scrollLeft >= w - 2) jump(grid.scrollLeft - w);
    };
    const update = () => {
      const fits = real.length < 5 || getComputedStyle(grid).overflowX === 'visible';
      box.classList.toggle('fits', fits);
      prev.hidden = next.hidden = fits;
    };
    prev.addEventListener('click', () => {
      const w = setW();
      if (w && grid.scrollLeft < step()) jump(grid.scrollLeft + w);
      grid.scrollBy({ left: -step(), behavior: how() });
    });
    next.addEventListener('click', () => { wrap(); grid.scrollBy({ left: step(), behavior: how() }); });
    let settle = 0;
    grid.addEventListener('scroll', () => { clearTimeout(settle); settle = setTimeout(wrap, 160); }, { passive: true });
    addEventListener('resize', update);
    update();
    // Mouse drag (touch screens swipe natively). A drag of more than a few pixels does not count as a click.
    let drag = null, moved = false;
    grid.addEventListener('pointerdown', e => {
      if (e.pointerType !== 'mouse' || e.button || box.classList.contains('fits') || getComputedStyle(grid).overflowX === 'visible') return;
      drag = { x: e.clientX, left: grid.scrollLeft }; moved = false;
    });
    addEventListener('pointermove', e => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      if (!moved && Math.abs(dx) < 6) return;
      if (!moved) { moved = true; grid.classList.add('dragging'); }
      grid.scrollLeft = drag.left - dx;
    });
    addEventListener('pointerup', () => {
      if (!drag) return;
      drag = null;
      if (moved) {
        // settle on the nearest card again
        const left = grid.scrollLeft; grid.classList.remove('dragging'); grid.scrollLeft = left;
        grid.scrollBy({ left: 0, behavior: how() });
      }
    });
    grid.addEventListener('click', e => { if (moved) { e.preventDefault(); e.stopImmediatePropagation(); moved = false; } }, true);
    grid.addEventListener('dragstart', e => e.preventDefault());
    // Moves by itself: one card every 3.5 s, on and on (see the copy above). It waits while the mouse is over
    // the row, while something in it has keyboard focus, for a few seconds after a touch, while the row is off screen
    // or the tab is hidden, and never runs for visitors who ask for less motion. The button stops it until pressed again.
    const play = $('#jc-play');
    let stopped = false, over = false, focused = false, touchedAt = 0, seen = false;
    const sliding = () => !box.classList.contains('fits') && getComputedStyle(grid).overflowX !== 'visible';
    const can = () => !reduce.matches && !stopped && !over && !focused && !drag && seen && !document.hidden && sliding() && Date.now() - touchedAt > 6000;
    const card = () => {
      const c = grid.querySelector('.jc'); if (!c) return step();
      return c.getBoundingClientRect().width + (parseFloat(getComputedStyle(grid).columnGap) || 0);
    };
    setInterval(() => {
      if (!can()) return;
      // Phones show two cards at a time, so both change together.
      wrap(); grid.scrollBy({ left: card() * (matchMedia('(max-width: 767px)').matches ? 2 : 1), behavior: 'smooth' });
    }, 3500);
    box.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') over = true; });
    box.addEventListener('pointerleave', () => { over = false; });
    box.addEventListener('focusin', () => { focused = true; });
    box.addEventListener('focusout', e => { if (!box.contains(e.relatedTarget)) focused = false; });
    box.addEventListener('touchstart', () => { touchedAt = Date.now(); }, { passive: true });
    new IntersectionObserver(([e]) => { seen = e.isIntersecting; }, { threshold: 0.5 }).observe(box);
    if (play) {
      const show = () => { play.hidden = reduce.matches || !sliding(); };
      show(); addEventListener('resize', show); reduce.addEventListener?.('change', show);
      play.addEventListener('click', () => {
        stopped = !stopped;
        play.classList.toggle('paused', stopped);
        play.setAttribute('aria-label', stopped ? 'Play moving categories' : 'Pause moving categories');
        $('.jc-play-t', play).textContent = stopped ? 'Play' : 'Pause';
        bg();
      });
    }
    // The section's background video: computers only (not phones or Data Saver), loaded when the section comes near,
    // playing only while it is on screen, and stopped with the same Pause button. Less motion: the still photo stays.
    const vid = document.querySelector('.jc-bg-v');
    let near = false;
    const wantVideo = () => vid && !reduce.matches && !navigator.connection?.saveData && matchMedia('(min-width:768px)').matches;
    function bg() {
      if (!vid) return;
      if (wantVideo() && near && !stopped && !document.hidden) {
        if (!vid.dataset.loaded) {
          vid.dataset.loaded = '1';
          for (const [k, type] of [['webm', 'video/webm'], ['mp4', 'video/mp4']]) if (vid.dataset[k]) vid.append(Object.assign(document.createElement('source'), { src: (k === 'mp4' && vid.dataset.mp4Sm && innerWidth * devicePixelRatio <= 1400 ? vid.dataset.mp4Sm : vid.dataset[k]), type }));
          vid.addEventListener('playing', () => vid.classList.add('on'), { once: true });
          vid.load();
        }
        vid.play().catch(() => {});
      } else vid.pause();
    }
    if (vid) {
      new IntersectionObserver(([e]) => { near = e.isIntersecting; bg(); }, { rootMargin: '200px 0px' }).observe(vid.parentElement);
      document.addEventListener('visibilitychange', bg);
      reduce.addEventListener?.('change', bg);
    }
    // Phones: 6 categories, then "See all 18 categories".
    const more = $('#jc-more');
    if (more && total > 6) {
      more.textContent = `See all ${total} categories`;
      more.hidden = false;
      more.addEventListener('click', () => {
        const open = !grid.classList.contains('all');
        grid.classList.toggle('all', open);
        more.setAttribute('aria-expanded', String(open));
        more.textContent = open ? 'Show fewer categories' : `See all ${total} categories`;
        if (!open) grid.closest('section').scrollIntoView({ behavior: how(), block: 'start' });
      });
    }
  }

  /** Pointing at a card plays its clip over the photo (from the start, silent, looping); leaving stops it and the photo
   *  shows again. Touch screens and reduced-motion settings keep the photo. */
  function hoverVideos() {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || !matchMedia('(hover: hover)').matches) return;
    // The clips are large (up to 1.5 MB each), so none loads with the page: that slowed the first visit for everyone.
    // Once the mouse is over the categories, the clips of the cards on screen load ahead, one at a time, so the next card
    // pointed at plays at once; the card pointed at never waits its turn. With Data Saver each loads only on hover.
    const warm = v => { if (!v.src) { v.preload = 'auto'; v.src = v.dataset.src; } };
    const saveData = navigator.connection?.saveData;
    const queue = [];
    let busy = false;
    const loadNext = () => {
      const v = busy ? null : queue.shift();
      if (!v) return;
      if (v.src) return loadNext();
      busy = true;
      const done = () => { if (!busy) return; busy = false; loadNext(); };
      for (const ev of ['canplaythrough', 'suspend', 'error']) v.addEventListener(ev, done, { once: true });
      warm(v);
    };
    const io = !saveData && 'IntersectionObserver' in window
      ? new IntersectionObserver(es => { es.forEach(e => { if (e.isIntersecting) { queue.push(e.target); io.unobserve(e.target); } }); loadNext(); })
      : null;
    if (io) grid.addEventListener('pointerenter', () => grid.querySelectorAll('.jc-video').forEach(v => io.observe(v)), { once: true });
    grid.querySelectorAll('.jc').forEach(card => {
      const v = card.querySelector('.jc-video'); if (!v) return;
      card.addEventListener('pointerenter', () => {
        warm(v);
        try { v.currentTime = 0; } catch {}
        v.play().then(() => card.classList.add('jc-playing')).catch(() => {});
      });
      card.addEventListener('pointerleave', () => { card.classList.remove('jc-playing'); v.pause(); });
    });
  }

  /** Clicking a category card first explains the job type, with a button to the live search. Ctrl/middle click still
   *  opens the search directly (the card stays a normal link). */
  function aboutDialog(results) {
    const ABOUT = window.CJB_CATEGORY_ABOUT || {};
    let dlg = $('#jc-about');
    if (!dlg) { dlg = document.createElement('dialog'); dlg.id = 'jc-about'; dlg.className = 'dlg jc-about'; dlg.setAttribute('aria-labelledby', 'jc-about-h'); document.body.append(dlg); }
    dlg.addEventListener('click', e => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });
    const open = slug => {
      const c = results.find(x => x.slug === slug), a = ABOUT[slug];
      if (!c || !a) return false;
      const photo = PHOTO[c.slug];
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
      return true;
    };
    grid?.addEventListener('click', e => {
      const card = e.target.closest('a.jc[data-cat]');
      if (!card || e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;
      if (open(card.dataset.cat)) e.preventDefault();
    });
    return open;
  }

  /** Home first screen: a row of job category buttons (icon and short name) over the top of the picture.
   *  [name, category, and three numbers no longer used]. Clicking opens the category's description. */
  const SPOTS = [
    ['Care', 'care', 0, 0, 0],   // Care Jobs (child, senior, adult or pet care, housekeeping, tutoring): one of the categories
    ['Construction & Skilled Trades', 'general-labor-construction', 73, 102, 200],
    ['Warehouse & Distribution', 'warehouse-distribution', 185, 96, 196],
    ['Manufacturing & Industrial', 'manufacturing-production', 295, 86, 186],
    ['Restaurant & Food Service', 'restaurant-food-service', 417, 78, 182],
    ['Cleaning & Janitorial', 'cleaning-janitorial', 535, 70, 174],
    ['Transportation & Delivery', 'transportation-delivery', 653, 64, 168],
    ['Security & Facilities', 'security-building-services', 773, 62, 164],
    ['Healthcare & Medical', 'healthcare-support', 894, 62, 164],
    ['Office & Administrative', 'office-administrative', 1008, 64, 164],
    ['Professional & Business Services', 'professional-business-services', 1130, 66, 164],
    ['Agriculture & Outdoor Work', 'agriculture-outdoor', 1362, 76, 174],
    ['Beauty & Personal Care', 'personal-community-services', 1460, 84, 178],
    ['Waste Management & Recycling', 'waste-recycling', 1558, 88, 188],
    ['Automotive & Car Services', 'automotive-car-services', 1653, 94, 192],
    ['Recruitment & Talent Acquisition', 'recruitment-talent-acquisition', 1754, 102, 198],
  ];
  function heroSpots(results, open) {
    const box = $('#hero-spots'); if (!box) return;
    const live = new Set([...results.map(c => c.slug), 'care']);
    box.innerHTML = SPOTS.filter(s => live.has(s[1])).map(([name, slug]) =>
      html`<button type="button" class="hero-spot" data-cat="${slug}" title="${name}: what the work is like" aria-label="${name}: what the work is like">
        <svg viewBox="0 0 24 24" aria-hidden="true">${raw(MARK[slug] || '')}</svg><span>${name.split(' & ')[0]}</span></button>`).join('');
    box.addEventListener('click', e => {
      const b = e.target.closest('.hero-spot'); if (!b) return;
      if (b.dataset.cat === 'care') { location.href = '/search?type=jobs&care=1'; return; }   // Care Jobs search
      if (!open(b.dataset.cat)) location.href = jobsUrl(b.dataset.cat);
    });
    box.hidden = !box.children.length;
  }

  /** Line icon for each job type (24 x 24, drawn with strokes). */
  const MARK = {
    care: '<path d="M12 20s-6.5-4-8.5-8A4.5 4.5 0 0 1 12 7.5 4.5 4.5 0 0 1 20.5 12c-2 4-8.5 8-8.5 8z"/><path d="M8.5 12.5h2l1-2 1.5 4 1-2h1.5"/>',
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
    'professional-business-services': '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5h6v2M8 12h8M8 16h5"/>',
    'recruitment-talent-acquisition': '<circle cx="10" cy="8" r="3"/><path d="M4.5 18a5.5 5.5 0 0 1 11 0"/><circle cx="17" cy="15" r="3"/><path d="m19.2 17.2 2.3 2.3"/>',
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

  /** Home hero: the job clock. A dial without numbers; the job marks (one per category) sit around it where the numbers would be,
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
        <radialGradient id="gear-orange"><stop offset="0" stop-color="#F3C46B"/><stop offset="1" stop-color="#BF7228"/></radialGradient><radialGradient id="wheel-sakura"><stop offset="0" stop-color="#FFE3EC"/><stop offset="1" stop-color="#F49BBB"/></radialGradient><radialGradient id="wheel-daisy"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#E4E6EE"/></radialGradient><radialGradient id="wheel-gear"><stop offset="0" stop-color="#D9C4FA"/><stop offset="1" stop-color="#8E62DA"/></radialGradient><radialGradient id="clk-nude" cx="40%" cy="35%"><stop offset="0" stop-color="#084F38"/><stop offset=".65" stop-color="#0D3327"/><stop offset="1" stop-color="#082119"/></radialGradient></defs>
        <circle class="clk-dial" r="98"/><circle class="clk-rim" r="98"/><circle class="clk-inner" r="62"/>${ticks}${works}
        ${hand('clk-h', 52, 10)}${hand('clk-m', 66, 12)}${hand('clk-s', 72, 16)}<circle class="clk-pin" r="3"/></svg>
      ${list.map((c, i) => {
        const th = (Math.PI * 2 / n) * i - Math.PI / 2;
        const x = 50 + (Math.cos(th) * RI) / 2, y = 50 + (Math.sin(th) * RI) / 2;
        return `<a class="gear-mark" href="${jobsUrl(c.slug)}" data-cat="${c.slug}" aria-label="${esc(c.name)}"
          style="left:${x.toFixed(3)}%;top:${y.toFixed(3)}%;width:${size / 2}%;height:${size / 2}%">
          <span><svg viewBox="0 0 24 24" aria-hidden="true">${MARK[c.slug]}</svg></span></a>`;
      }).join('')}
      <div class="gear-hub"><img class="mark-road" src="images/logo-road.webp?v=5" alt="SkiledJob" width="64" height="26"><span class="gear-name" aria-live="polite"></span></div>`;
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

  // Care Jobs is one of the job categories: a card and a job types tab of its own, first in the list.
  const careTypes = api.shared('/api/care-job-types').then(r => r.results || []).catch(() => []);
  Promise.all([api.shared('/api/job-categories'), careTypes]).then(([{ results: special }, ct]) => {
    const care = { slug: 'care', name: 'Care Jobs', jobTypes: ct.map(t => ({ title: t.name, search: t.slug, work: CARE_WORK[t.slug] || 'Care work' })) };
    const results = [care, ...special];
    const ABOUT = window.CJB_CATEGORY_ABOUT || {};
    // Hovering (or keyboard focus) shows the first sentence of the description over the photo.
    const blurb = c => { const t = ABOUT[c.slug]?.text; return t ? html`<span class="jc-blurb" aria-hidden="true"><span>${t.split(/(?<=\.)\s/)[0]}</span><em>Click to read more</em></span>` : ''; };
    if (grid) {
      grid.innerHTML = results.map(c => html`<a class="jc" href="${jobsUrl(c.slug)}" data-cat="${c.slug}">${raw(media(c).replace(/<\/span>$/, blurb(c) + '</span>'))}<b>${c.name}${raw(ARROW)}</b>${c.jobTypes.length ? raw(html`<small>${c.jobTypes.length} job types</small>`) : ''}</a>`).join('');
      slider(results.length);
      hoverVideos();
    }
    const about = aboutDialog(results);   // every card, Care Jobs included, opens its short description
    heroGear(special, about);
    heroSpots(special, about);
    // "Job types": one button per category; the chosen one shows its job types (driving first, as before).
    const typed = results.filter(c => c.jobTypes.length);
    if (!drive || !typed.length) return;
    if (!grid) driveVideo(drive);   // the Job categories page: no category cards, so its background video starts here
    /** Job types' own photos (free Burst photos, see images/CREDITS.md), used nowhere else on the site. */
    const JT_PHOTO = {
      care: ['jt-care.webp?v=3', 'A nurse tucking a blanket around an older woman in bed'],
      'restaurant-food-service': ['jt-restaurant-food-service.webp?v=1', 'Barista talking with a customer at a cafe counter'],
      'cleaning-janitorial': ['jt-cleaning-janitorial.webp?v=1', 'Cleaner carrying a bucket of cleaning supplies'],
      'warehouse-distribution': ['jt-warehouse-distribution.webp?v=1', 'Worker packing an order into a shipping box'],
      'retail-grocery': ['jt-retail-grocery.webp?v=1', 'Store worker turning the sign to open in the morning'],
      'hotel-hospitality': ['jt-hotel-hospitality.webp?v=1', 'Room service meal being served on a hotel bed'],
      'general-labor-construction': ['jt-general-labor-construction.webp?v=1', 'Construction worker in a hard hat reading plans on site'],
      'manufacturing-production': ['jt-manufacturing-production.webp?v=1', 'Worker shaping wood with a hand tool at a workbench'],
      'transportation-delivery': ['jt-transportation-delivery.webp?v=1', 'Courier handing over a package for a signature'],
      'healthcare-support': ['jt-healthcare-support.webp?v=1', 'Nurse pushing a patient in a wheelchair'],
      'childcare-education': ['jt-childcare-education.webp?v=1', 'Children playing with colorful building blocks'],
      'security-building-services': ['jt-security-building-services.webp?v=1', 'Maintenance worker in a tool apron'],
      'office-administrative': ['jt-office-administrative.webp?v=1', 'Office worker typing on a laptop at a desk'],
      'professional-business-services': ['jt-professional-business-services.webp?v=1', 'Team meeting around a table in a modern office'],
      'recruitment-talent-acquisition': ['jt-recruitment-talent-acquisition.webp?v=1', 'Recruiter reading a resume on a clipboard'],
      'automotive-car-services': ['jt-automotive-car-services.webp?v=1', 'Hands on a motorcycle handlebar'],
      'agriculture-outdoor': ['jt-agriculture-outdoor.webp?v=1', 'Gardener watering plants with a green watering can'],
      'personal-community-services': ['jt-personal-community-services.webp?v=1', "Hair stylist drying a client's hair at a salon"],
      'waste-recycling': ['jt-waste-recycling-bottles.webp', 'Rows of clean empty plastic bottles on a blue background'],
    };
    const SHOWN = 8;   // job types shown before "Show all"
    const list = $('#drive-list');
    /** Phones: the chosen category stays in view in the sideways chip row. */
    const inView = () => {
      const tabs = $('#jt-tabs'), on = tabs.querySelector('[aria-selected="true"]');
      if (on && tabs.scrollWidth > tabs.clientWidth) tabs.scrollLeft = on.offsetLeft - tabs.offsetLeft - 16;
    };
    /** Previous / next buttons under the job types (they go round: after the last kind of work comes the first), and a
     *  short slide-in of the photo, text and job types each time the kind of work changes. Less motion: no slide. */
    const pager = $('#jt-pager'), main = drive.querySelector('.jt-main');
    const CHEV = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>';
    let now = -1;
    const pick = (slug, dir) => {
      const c = typed.find(x => x.slug === slug) || typed[0];
      const at = typed.indexOf(c);
      if (dir === undefined && now >= 0) dir = at > now ? 1 : at < now ? -1 : 0;
      const animate = now >= 0 && at !== now;
      now = at;
      $('#jt-tabs').querySelectorAll('button').forEach(b => { const on = b.dataset.cat === c.slug; b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; });
      // One photo of its own, and the whole description with the skills that help.
      const ph = JT_PHOTO[c.slug];
      const info = (window.CJB_CATEGORY_ABOUT || {})[c.slug];
      $('#drive-photos').innerHTML = (ph ? html`<img src="images/${ph[0]}" alt="${ph[1]}" width="1000" height="600" loading="lazy" decoding="async">` : '')
        + (info?.text ? html`<div class="jt-about"><p>${info.text}</p>${info.skills?.length ? raw(html`<p class="jt-skills-h">Skills that help</p><ul class="jt-skills">${info.skills.map(s => raw(html`<li>${s}</li>`))}</ul>`) : ''}</div>` : '');
      $('#drive-photos').hidden = !ph && !info?.text;
      list.classList.remove('open');
      list.innerHTML = c.jobTypes.map((j, i) => html`<li${i >= SHOWN ? raw(' class="jt-extra"') : ''}><a href="${jobsUrl(c.slug, j.search)}"><b>${j.title}</b><span>${j.work}</span></a></li>`).join('')
        + (c.jobTypes.length > SHOWN ? html`<li class="jt-more-li"><button type="button" class="jt-more" aria-expanded="false">Show all ${c.jobTypes.length}</button></li>` : '');
      list.querySelectorAll('li').forEach((li, i) => li.style.setProperty('--i', Math.min(i, SHOWN)));
      if (pager) {
        const p = typed[(at - 1 + typed.length) % typed.length], n = typed[(at + 1) % typed.length];
        pager.innerHTML = html`<button type="button" class="jt-step prev" data-cat="${p.slug}" data-dir="-1">${raw(CHEV)}<span><small>Previous</small><b>${p.name}</b></span></button>`
          + html`<span class="jt-count" aria-live="polite">${at + 1} of ${typed.length}</span>`
          + html`<button type="button" class="jt-step next" data-cat="${n.slug}" data-dir="1"><span><small>Next</small><b>${n.name}</b></span>${raw(CHEV)}</button>`;
      }
      if (animate && main) {
        main.style.setProperty('--jt-dx', dir < 0 ? '-28px' : '28px');
        main.classList.remove('jt-anim'); void main.offsetWidth; main.classList.add('jt-anim');
      }
      inView();
      $('#drive-all').href = jobsUrl(c.slug);
      $('#drive-all').textContent = c.slug === 'care' ? 'See all Care Jobs' : `See all ${c.name} jobs`;
    };
    list.addEventListener('click', e => {
      const b = e.target.closest('.jt-more'); if (!b) return;
      list.classList.add('open');
      const first = list.querySelector('.jt-extra a');
      b.closest('li').remove();
      first?.focus({ preventScroll: true });
    });
    pager?.addEventListener('click', e => {
      const b = e.target.closest('.jt-step'); if (!b) return;
      pick(b.dataset.cat, +b.dataset.dir);
      const top = drive.querySelector('.jt-body').getBoundingClientRect().top;
      if (top < 0) drive.querySelector('.jt-body').scrollIntoView({ block: 'start' });
    });
    $('#jt-tabs').innerHTML = typed.map(c => html`<button type="button" role="tab" data-cat="${c.slug}">${c.name}</button>`).join('');
    $('#jt-tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) pick(b.dataset.cat); });
    $('#jt-tabs').addEventListener('keydown', e => {
      const fwd = e.key === 'ArrowRight' || e.key === 'ArrowDown', back = e.key === 'ArrowLeft' || e.key === 'ArrowUp';
      if (!fwd && !back) return;
      const bs = [...$('#jt-tabs').querySelectorAll('button')], i = bs.indexOf(document.activeElement);
      const n = bs[(i + (fwd ? 1 : -1) + bs.length) % bs.length]; n.focus(); pick(n.dataset.cat); e.preventDefault();
    });
    // A link can open one kind of work: /job-categories?cat=retail-grocery
    const asked = new URLSearchParams(location.search).get('cat');
    pick(typed.some(c => c.slug === asked) ? asked : grid ? 'transportation-delivery' : typed[0].slug);
    drive.hidden = false;
    inView();
  }).catch(() => { if (grid) grid.closest('section').hidden = true; });

  /** The Job types background video on the Job categories page (on the home page the category slider starts it):
   *  computers only (not phones or Data Saver), loaded when the section is on screen, paused while it is off screen or the
   *  tab is hidden. Less motion: the still picture stays. */
  function driveVideo(sec) {
    const vid = sec.querySelector('.jc-bg-v'); if (!vid) return;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)');
    let near = false;
    const want = () => !reduce.matches && !navigator.connection?.saveData && matchMedia('(min-width:768px)').matches;
    const bg = () => {
      if (want() && near && !document.hidden) {
        if (!vid.dataset.loaded) {
          vid.dataset.loaded = '1';
          for (const [k, type] of [['webm', 'video/webm'], ['mp4', 'video/mp4']]) if (vid.dataset[k]) vid.append(Object.assign(document.createElement('source'), { src: (k === 'mp4' && vid.dataset.mp4Sm && innerWidth * devicePixelRatio <= 1400 ? vid.dataset.mp4Sm : vid.dataset[k]), type }));
          vid.addEventListener('playing', () => vid.classList.add('on'), { once: true });
          vid.load();
        }
        vid.play().catch(() => {});
      } else vid.pause();
    };
    new IntersectionObserver(([e]) => { near = e.isIntersecting; bg(); }, { rootMargin: '200px 0px' }).observe(vid.parentElement);
    document.addEventListener('visibilitychange', bg);
    reduce.addEventListener?.('change', bg);
  }
})();
