// Step-by-step guide for visitors (not signed in): what SkiledJob is, how to look for work, and how to join as a job
// seeker or an employer. It opens from "Step-by-step guide" in the Help menu on any page (script.js loads this file
// then); signed-in members get the dashboard guide (tour.js) instead. On the home page some steps point at the real
// search bar and categories; anywhere else, or when a part is not on the page, the step shows in the middle of the
// window. Nothing is stored or sent: closing it simply closes it. It reuses the dashboard guide's look (.tour-* in styles.css).
(() => {
  const STEPS = [
    { title: 'Welcome to SkiledJob', text: 'SkiledJob is a job board for local, hands-on work: restaurants, warehouses, driving, retail, hotels, cleaning and care. <b>Job seekers</b> find work near home, and <b>employers</b> find people nearby. This short guide shows you around.' },
    { sel: '.hp-search', title: 'Search for jobs', text: 'Type a job title, add your <b>ZIP code</b> (or use your location), then press <b>Find Jobs</b>. Searching, seeing job details and applying are for members: joining is free and takes a minute.' },
    { sel: '#categories', title: 'Explore job categories', text: 'Not sure what to search for? Open a category to see the kinds of work in it and the jobs near you.' },
    { title: 'If you are looking for work', text: 'A free <b>job seeker</b> account lets you build a profile, apply to jobs, save jobs, get job alerts and message employers. Some jobs come from other job sites; for those, the apply button opens the employer\'s own page. Employers see your city, never your home address.' },
    { title: 'If you are hiring', text: 'A free <b>employer</b> account lets you post jobs, see everyone who applied, and find job seekers near your business on a map. Posting a job is free.' },
    { join: true, title: 'Join SkiledJob', text: 'Choose the account that fits you. It only takes a few minutes, and the dashboard guide will help you fill in your profile.' },
  ];
  let ui = null;

  function end() {
    if (!ui) return;
    removeEventListener('resize', ui.place); removeEventListener('scroll', ui.place, true);
    document.removeEventListener('keydown', ui.keys, true);
    ui.hole.remove(); ui.card.remove();
    const back = ui.back; ui = null;
    back?.focus?.({ preventScroll: true });
  }

  /** The element a step points at, if it is on the page and visible. */
  const find = step => {
    const el = step.sel && document.querySelector(step.sel);
    return el && el.getBoundingClientRect().height > 0 ? el : null;
  };

  function start(back) {
    if (ui) return;
    const hole = document.createElement('div'); hole.className = 'tour-hole'; hole.setAttribute('aria-hidden', 'true');
    const card = document.createElement('div');
    card.className = 'tour-card vg-card'; card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'false');
    card.setAttribute('aria-labelledby', 'vg-h'); card.setAttribute('aria-describedby', 'vg-p');
    card.innerHTML = `<div class="tour-top"><svg class="tour-ico" viewBox="0 0 32 32" aria-hidden="true"><path d="M16 4C9.4 4 4 8.9 4 15c0 3.4 1.7 6.4 4.4 8.4L7.5 28l5-2.6c1.1.3 2.3.5 3.5.5 6.6 0 12-4.9 12-11S22.6 4 16 4z"/><circle cx="12" cy="14" r="1.6"/><circle cx="20" cy="14" r="1.6"/></svg><span class="tour-n" aria-live="polite"></span></div>
      <h2 id="vg-h" class="tour-h"></h2><p id="vg-p" class="tour-p"></p>
      <div class="vg-join" hidden>
        <a class="vg-opt" href="/signup?role=caregiver"><b>Join as a job seeker</b><span>Find work near you and apply</span></a>
        <a class="vg-opt" href="/signup?role=employer"><b>Join as an employer</b><span>Post jobs and find people nearby</span></a>
        <p class="vg-in">Already have an account? <a href="/login">Sign in</a></p>
      </div>
      <div class="tour-act"><button type="button" class="tour-exit">Exit</button><span><button type="button" class="tour-back">Back</button><button type="button" class="tour-next">Next</button></span></div>`;
    document.body.append(hole, card);
    let i = 0, target = null;

    const place = () => {
      if (!ui) return;
      const vw = innerWidth, vh = innerHeight, pad = 8, gap = 16;
      const cw = card.offsetWidth, ch = card.offsetHeight;
      if (!target) {                                    // no part of the page to point at: dim it all, card in the middle
        hole.classList.add('vg-none');
        Object.assign(hole.style, { top: `${vh / 2}px`, left: `${vw / 2}px`, width: '0px', height: '0px' });
        card.dataset.side = 'center';
        card.style.left = `${Math.max(8, (vw - cw) / 2)}px`; card.style.top = `${Math.max(8, (vh - ch) / 2)}px`;
        return;
      }
      hole.classList.remove('vg-none');
      const r = target.getBoundingClientRect();
      const top = Math.max(4, r.top - pad), bottom = Math.min(vh - 4, r.bottom + pad);
      const left = Math.max(4, r.left - pad), right = Math.min(vw - 4, r.right + pad);
      Object.assign(hole.style, { top: `${top}px`, left: `${left}px`, width: `${Math.max(0, right - left)}px`, height: `${Math.max(0, bottom - top)}px` });
      let x, y;
      if (r.bottom + gap + ch <= vh - 8) { x = r.left + r.width / 2 - cw / 2; y = r.bottom + gap; card.dataset.side = 'below'; }
      else if (r.top - gap - ch >= 8) { x = r.left + r.width / 2 - cw / 2; y = r.top - gap - ch; card.dataset.side = 'above'; }
      else { x = vw - cw - 16; y = vh - ch - 16; card.dataset.side = 'corner'; }
      card.style.left = `${Math.max(8, Math.min(x, vw - cw - 8))}px`;
      card.style.top = `${Math.max(8, Math.min(y, vh - ch - 8))}px`;
    };

    const show = n => {
      i = n;
      const step = STEPS[i];
      card.querySelector('.tour-n').textContent = `${i + 1}/${STEPS.length}`;
      card.querySelector('.tour-h').textContent = step.title;
      card.querySelector('.tour-p').innerHTML = step.text;   // fixed text from STEPS above
      card.querySelector('.vg-join').hidden = !step.join;
      card.querySelector('.tour-back').hidden = i === 0;
      const next = card.querySelector('.tour-next');
      next.textContent = i === STEPS.length - 1 ? 'Close' : 'Next';
      card.classList.toggle('vg-wide', !!step.join);
      target = find(step);
      if (target) {
        const r = target.getBoundingClientRect();
        if (r.top < 70 || r.bottom > innerHeight - 40) target.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      }
      requestAnimationFrame(place); setTimeout(place, 400);
      (step.join ? card.querySelector('.vg-opt') : next).focus({ preventScroll: true });
    };
    // Escape closes; Tab stays inside the card while it is open.
    const keys = e => {
      if (e.key === 'Escape') { e.stopPropagation(); end(); return; }
      if (e.key === 'Tab') {
        const f = [...card.querySelectorAll('a[href],button')].filter(x => x.offsetParent);
        if (!f.length) return;
        if (!card.contains(document.activeElement)) { e.preventDefault(); f[0].focus(); }
        else if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      } else if (e.target.closest?.('.vg-card') && e.target.tagName === 'BUTTON') {
        if (e.key === 'ArrowRight' && i < STEPS.length - 1) show(i + 1);
        else if (e.key === 'ArrowLeft' && i > 0) show(i - 1);
      }
    };
    ui = { hole, card, place, keys, back };
    card.querySelector('.tour-exit').addEventListener('click', end);
    card.querySelector('.tour-back').addEventListener('click', () => show(i - 1));
    card.querySelector('.tour-next').addEventListener('click', () => (i === STEPS.length - 1 ? end() : show(i + 1)));
    addEventListener('resize', place); addEventListener('scroll', place, true);
    document.addEventListener('keydown', keys, true);
    show(0);
  }

  window.SJVisitGuide = { start };
})();
