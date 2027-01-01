// Welcome guide: a step-by-step tour for new accounts. It walks through filling in the profile, field by field, then
// shows how to search on the map. Each step points at a real part of the dashboard (the rest of the page is dimmed
// but still usable, so people can fill in each field as the guide points at it). It starts by itself once, in the
// first 14 days after sign-up; "Exit" or the last step ends it, and "Show the guide" in the menu starts it again.
// What has been seen is kept in this browser only (no account data is sent anywhere).
//
// A step is { title, text } plus where it points:
//   nav: 'profile'         a menu item
//   go: 'profile'          first open that dashboard section (#profile), then point at
//   sel: '.photo-row'      an element in it, or
//   legend: 'Location'     the form section (fieldset) with that heading
(() => {
  const STEPS = {
    caregiver: [
      { nav: 'profile', title: 'Start with your profile', text: 'Employers find you through your profile, and we use it to show jobs close to home. Press <b>Next</b> and we will fill it in together.' },
      { go: 'profile', sel: '.photo-row', title: 'Add a profile photo', text: 'Press <b>Choose file</b> and pick a clear, friendly photo of yourself. JPG, PNG or WebP, up to 8 MB.' },
      { go: 'profile', sel: '#f-headline', title: 'Write a headline', text: 'One line about you, for example <b>Reliable cook with 3 years of experience</b>. Employers see it first.' },
      { go: 'profile', sel: '#f-intro', title: 'Introduce yourself', text: 'A few sentences: what work you do, what you are good at and what you are looking for.' },
      { go: 'profile', legend: 'Location', title: 'Set your location', text: 'Enter your <b>ZIP code</b> and how far you will travel. Distances and the map use it. Others only see your city, never your address.' },
      { go: 'profile', legend: 'Special jobs you are looking for', title: 'Choose the jobs you want', text: 'Tick the kinds of work you want. Your job list and job alerts follow these choices.' },
      { go: 'profile', legend: 'Experience and skills', title: 'Add your experience and skills', text: 'Years of experience, skills, certifications and languages help employers see that you fit.' },
      { go: 'profile', legend: 'Availability and start date', title: 'Say when you can work', text: 'Pick the days and times you can work and your earliest start date.' },
      { go: 'profile', legend: 'References', title: 'Add references', text: 'A past boss or coworker who can vouch for you. Employers can search for people with references. Their details only go to employers you apply to.' },
      { go: 'profile', sel: '.sticky-save', title: 'Save your profile', text: 'Press <b>Save profile</b> when you are done. You can come back and change it at any time.' },
      { go: 'home', sel: '.jb-search', title: 'Search for jobs', text: 'Type a job or keyword, pick a category, how far you will travel and the pay, then press <b>Search</b>.' },
      { go: 'home', sel: '#dmap', title: 'Find jobs on the map', text: 'Each pin is a job; the flag is your location. A round number is a group of jobs: press it to zoom in. Press a pin to see the job. Hold <b>Ctrl</b> and scroll (or use + and −) to zoom. Pins show the area, never an exact address.' },
      { go: 'home', sel: '.rec-list', title: 'Open a job and apply', text: 'The same jobs are listed here, nearest first. Open one to read it, save it or apply.' },
      { nav: 'applications', title: 'Keep track of your applications', text: '<b>My applications</b> shows every job you applied to here and where each one stands. Replies from employers come to <b>Messages</b>.' },
    ],
    employer: [
      { nav: 'profile', title: 'Start with your employer profile', text: 'Job seekers see who is hiring through your profile. Press <b>Next</b> and we will fill it in together.' },
      { go: 'profile', sel: '.photo-row', title: 'Add your logo or photo', text: 'Press <b>Choose file</b> and pick your logo or a photo of your business.' },
      { go: 'profile', sel: '#f-orgName', title: 'Your business name', text: 'Write the name job seekers will know you by. Families can leave it empty.' },
      { go: 'profile', sel: '#f-description', title: 'Tell people about you', text: 'A few sentences about your business and what it is like to work there.' },
      { go: 'profile', legend: 'Location', title: 'Where you hire', text: 'Enter your <b>ZIP code</b>. Job seekers near it can find you, and the candidates map starts there.' },
      { go: 'profile', legend: 'Special jobs you post', title: 'Choose the jobs you post', text: 'Tick the kinds of work you hire for, so we can recommend the right people.' },
      { go: 'profile', sel: '.sticky-save', title: 'Save your profile', text: 'Press <b>Save profile</b> when you are done. You can change it at any time.' },
      { nav: 'post', title: 'Post your first job', text: '<b>Post a job</b> takes a few minutes: what the job is, where it is and what it pays. Posting is free.' },
      { go: 'map', sel: '#mf', title: 'Search for candidates', text: 'Enter the ZIP code of your job and a distance. Add skills or a start date if you like, then press <b>Search</b>.' },
      { go: 'map', sel: '#dmap', title: 'See candidates on the map', text: 'Each pin is a job seeker near your job; the flag is the ZIP code you searched. Press a pin to see who it is. Pins show an approximate area, never a home address.' },
      { go: 'map', sel: '#mlist', title: 'Invite people who fit', text: 'The same people are listed here, nearest first. Open a profile to message them or invite them to apply.' },
      { nav: 'applications', title: 'See who applied', text: 'Everyone who applies to your jobs is in <b>Applications</b>. Chats with job seekers are in <b>Messages</b>.' },
    ],
  };
  const NEW_DAYS = 14;
  const key = id => `sj_tour_done_${id}`;
  const section = () => location.hash.slice(1).split('?')[0];
  let ui = null;

  function end(user) {
    try { localStorage.setItem(key(user.id), '1'); } catch { /* private mode: the guide may show again */ }
    if (!ui) return;
    ui.stop = true;
    removeEventListener('resize', ui.place); removeEventListener('scroll', ui.place, true);
    removeEventListener('hashchange', ui.onHash);
    document.removeEventListener('keydown', ui.keys);
    ui.hole.remove(); ui.card.remove();
    window.SJCenterNav?.();   // the guide scrolled the phone menu row; bring the current page's item back to the middle
    ui = null;
  }

  /** The element a step points at, or null while it is not on the page (yet). */
  function find(step, nav) {
    if (step.nav) { const a = nav.querySelector(`[data-s="${step.nav}"]`); window.SJOpenNavGroup?.(a); return a; }
    if (step.legend) {
      const lg = [...document.querySelectorAll('#dash-main fieldset > legend')].find(l => l.textContent.trim().startsWith(step.legend));
      return lg?.parentElement || null;
    }
    const el = document.querySelector(`#dash-main ${step.sel}`);
    return el?.closest('.fieldwrap') || el;
  }
  /** Wait (up to 6 s) for a section to finish drawing after it was opened. */
  function waitFor(step, nav) {
    return new Promise(resolve => {
      const t0 = Date.now();
      (function poll() {
        const el = find(step, nav);
        if (el && el.getBoundingClientRect().height > 0) return resolve(el);
        if (Date.now() - t0 > 6000) return resolve(null);
        setTimeout(poll, 120);
      })();
    });
  }

  function start(user, nav) {
    if (ui) return;
    const steps = (STEPS[user.role] || []).filter(s => !s.nav || nav.querySelector(`[data-s="${s.nav}"]`));
    if (!steps.length) return;
    const hole = document.createElement('div'); hole.className = 'tour-hole'; hole.setAttribute('aria-hidden', 'true');
    const card = document.createElement('div');
    card.className = 'tour-card'; card.setAttribute('role', 'dialog'); card.setAttribute('aria-labelledby', 'tour-h'); card.setAttribute('aria-describedby', 'tour-p');
    card.innerHTML = `<div class="tour-top"><svg class="tour-ico" viewBox="0 0 32 32" aria-hidden="true"><path d="M16 4C9.4 4 4 8.9 4 15c0 3.4 1.7 6.4 4.4 8.4L7.5 28l5-2.6c1.1.3 2.3.5 3.5.5 6.6 0 12-4.9 12-11S22.6 4 16 4z"/><circle cx="12" cy="14" r="1.6"/><circle cx="20" cy="14" r="1.6"/></svg><span class="tour-n" aria-live="polite"></span></div>
      <h2 id="tour-h" class="tour-h"></h2><p id="tour-p" class="tour-p"></p>
      <div class="tour-act"><button type="button" class="tour-exit">Exit</button><span><button type="button" class="tour-back">Back</button><button type="button" class="tour-next">Next</button></span></div>`;
    document.body.append(hole, card);
    let i = 0, target = null, opening = false, seq = 0;

    const place = () => {
      if (!ui || !target) return;
      const vw = innerWidth, vh = innerHeight, pad = 6, gap = 16;
      const r = target.getBoundingClientRect();
      // The highlight stays inside the window, even for a tall form section.
      const top = Math.max(4, r.top - pad), bottom = Math.min(vh - 4, r.bottom + pad);
      const left = Math.max(4, r.left - pad), right = Math.min(vw - 4, r.right + pad);
      Object.assign(hole.style, { top: `${top}px`, left: `${left}px`, width: `${Math.max(0, right - left)}px`, height: `${Math.max(0, bottom - top)}px` });
      const cw = card.offsetWidth, ch = card.offsetHeight;
      let x, y;
      if (r.height > vh * 0.45 || r.width > vw * 0.7) {           // big targets: the card waits in a corner
        x = vw - cw - 16; y = vh - ch - 16; card.dataset.side = 'corner';
      } else if (r.right + gap + cw <= vw - 8) { x = r.right + gap; y = r.top + r.height / 2 - ch / 2; card.dataset.side = 'right'; }
      else if (r.bottom + gap + ch <= vh - 8) { x = r.left + r.width / 2 - cw / 2; y = r.bottom + gap; card.dataset.side = 'below'; }
      else { x = r.left + r.width / 2 - cw / 2; y = r.top - gap - ch; card.dataset.side = 'above'; }
      card.style.left = `${Math.max(8, Math.min(x, vw - cw - 8))}px`;
      card.style.top = `${Math.max(8, Math.min(y, vh - ch - 8))}px`;
    };

    const show = async n => {
      const my = ++seq;
      i = n;
      const step = steps[i];
      card.querySelector('.tour-n').textContent = `${i + 1}/${steps.length}`;
      card.querySelector('.tour-h').textContent = step.title;
      card.querySelector('.tour-p').innerHTML = step.text;   // fixed text from STEPS above, never member data
      card.querySelector('.tour-back').hidden = i === 0;
      card.querySelector('.tour-next').textContent = i === steps.length - 1 ? 'Done' : 'Next';
      if (step.go && section() !== step.go) { opening = true; location.hash = step.go; }
      hole.hidden = true;
      const el = await waitFor(step, nav);
      opening = false;
      if (!ui || my !== seq) return;                          // the guide ended, or another step started meanwhile
      if (!el) return show(i < steps.length - 1 ? i + 1 : i); // this part is not on the page: go on
      target = el; hole.hidden = false;
      target.scrollIntoView({ block: step.nav ? 'nearest' : 'center', inline: 'center' });
      requestAnimationFrame(place); setTimeout(place, 350);
      card.querySelector('.tour-next').focus({ preventScroll: true });
    };
    const keys = e => {
      if (e.key === 'Escape') end(user);
      else if (e.target.closest?.('.tour-card') && e.key === 'ArrowRight' && i < steps.length - 1) show(i + 1);
      else if (e.target.closest?.('.tour-card') && e.key === 'ArrowLeft' && i > 0) show(i - 1);
    };
    // The member opened another section themselves: the guide steps aside.
    const onHash = () => { if (!opening && steps[i].go && section() !== steps[i].go) end(user); };
    ui = { hole, card, place, keys, onHash };
    card.querySelector('.tour-exit').addEventListener('click', () => end(user));
    card.querySelector('.tour-back').addEventListener('click', () => show(i - 1));
    card.querySelector('.tour-next').addEventListener('click', () => (i === steps.length - 1 ? end(user) : show(i + 1)));
    addEventListener('resize', place); addEventListener('scroll', place, true);
    addEventListener('hashchange', onHash);
    document.addEventListener('keydown', keys);
    show(0);
  }

  /** Called by the dashboard once the menu is drawn. */
  function maybeStart(user, nav) {
    if (!nav.querySelector('#tour-again')) {
      nav.querySelector('#logout-btn')?.insertAdjacentHTML('beforebegin', '<button type="button" class="linkish" id="tour-again">Show the guide</button>');
      nav.querySelector('#tour-again')?.addEventListener('click', () => start(user, nav));
    }
    let done = false;
    try { done = localStorage.getItem(key(user.id)) === '1'; } catch { done = true; }
    const age = user.createdAt ? (Date.now() - new Date(user.createdAt)) / 86400000 : Infinity;
    if (!done && age <= NEW_DAYS) setTimeout(() => start(user, nav), 600);
  }

  window.SJTour = { maybeStart, start };
})();
