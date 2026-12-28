// Welcome guide: a short step-by-step tour of the dashboard for new accounts. Each step points at a real menu item
// (the rest of the page is dimmed) and says what it is for. It starts by itself once, in the first 14 days after
// sign-up; "Exit" or the last step ends it, and "Show the guide" in the menu starts it again at any time.
// What has been seen is kept in this browser only (no account data is sent anywhere).
(() => {
  const STEPS = {
    caregiver: [
      ['profile', 'Finish your profile', 'Open <b>My profile</b> to add your skills, when you can work and your ZIP code. Employers near you can then find you, and we can show jobs close to home.'],
      ['home', 'Find jobs near you', '<b>Special Jobs</b> shows open jobs around your ZIP code. Filter by pay, distance and type of work, then save or apply.'],
      ['applications', 'Keep track of your applications', '<b>My applications</b> lists every job you applied to here and where each one stands.'],
      ['messages', 'Talk with employers', 'Employers can message you or invite you to an interview. Replies show up in <b>Messages</b>.'],
      ['interviews', 'Get ready for interviews', 'Interview invites and their times are in <b>Interviews</b>. Answer, reschedule or add them to your phone\u2019s calendar.'],
    ],
    employer: [
      ['profile', 'Set up your employer profile', 'Open <b>Employer profile</b> to add your business name and location, so job seekers know who is hiring.'],
      ['post', 'Post your first job', '<b>Post a job</b> takes a few minutes. Say what the job is, where it is and what it pays. Posting is free.'],
      ['applications', 'See who applied', 'Everyone who applies to your jobs is listed in <b>Applications</b>. Open one to read it, chat or set up an interview.'],
      ['find', 'Find people near you', '<b>Candidates</b> shows job seekers near your job. You only see what they choose to share.'],
      ['messages', 'Keep the conversation going', 'All your chats with job seekers are in <b>Messages</b>.'],
    ],
  };
  const NEW_DAYS = 14;
  const key = id => `sj_tour_done_${id}`;
  let ui = null;

  function end(user) {
    try { localStorage.setItem(key(user.id), '1'); } catch { /* private mode: the guide may show again */ }
    if (!ui) return;
    removeEventListener('resize', ui.place); removeEventListener('scroll', ui.place, true);
    document.removeEventListener('keydown', ui.keys);
    ui.hole.remove(); ui.card.remove(); ui.prevFocus?.focus?.();
    ui = null;
  }

  function start(user, nav) {
    const steps = (STEPS[user.role] || []).filter(([s]) => nav.querySelector(`[data-s="${s}"]`));
    if (!steps.length || ui) return;
    const hole = document.createElement('div'); hole.className = 'tour-hole'; hole.setAttribute('aria-hidden', 'true');
    const card = document.createElement('div');
    card.className = 'tour-card'; card.setAttribute('role', 'dialog'); card.setAttribute('aria-labelledby', 'tour-h'); card.setAttribute('aria-describedby', 'tour-p');
    card.innerHTML = `<div class="tour-top"><svg class="tour-ico" viewBox="0 0 32 32" aria-hidden="true"><path d="M16 4C9.4 4 4 8.9 4 15c0 3.4 1.7 6.4 4.4 8.4L7.5 28l5-2.6c1.1.3 2.3.5 3.5.5 6.6 0 12-4.9 12-11S22.6 4 16 4z"/><circle cx="12" cy="14" r="1.6"/><circle cx="20" cy="14" r="1.6"/></svg><span class="tour-n" aria-live="polite"></span></div>
      <h2 id="tour-h" class="tour-h"></h2><p id="tour-p" class="tour-p"></p>
      <div class="tour-act"><button type="button" class="tour-exit">Exit</button><span><button type="button" class="tour-back">Back</button><button type="button" class="tour-next">Next</button></span></div>`;
    document.body.append(hole, card);
    let i = 0, target = null;
    const place = () => {
      if (!target) return;
      const r = target.getBoundingClientRect(), pad = 6;
      Object.assign(hole.style, { top: `${r.top - pad}px`, left: `${r.left - pad}px`, width: `${r.width + pad * 2}px`, height: `${r.height + pad * 2}px` });
      const cw = card.offsetWidth, ch = card.offsetHeight, gap = 16, vw = innerWidth, vh = innerHeight;
      let x, y;
      if (r.right + gap + cw <= vw - 8) { x = r.right + gap; y = r.top + r.height / 2 - ch / 2; card.dataset.side = 'right'; }
      else if (r.bottom + gap + ch <= vh - 8) { x = r.left + r.width / 2 - cw / 2; y = r.bottom + gap; card.dataset.side = 'below'; }
      else { x = r.left + r.width / 2 - cw / 2; y = r.top - gap - ch; card.dataset.side = 'above'; }
      card.style.left = `${Math.max(8, Math.min(x, vw - cw - 8))}px`;
      card.style.top = `${Math.max(8, Math.min(y, vh - ch - 8))}px`;
    };
    const show = n => {
      i = n;
      const [s, title, text] = steps[i];
      target = nav.querySelector(`[data-s="${s}"]`);
      target.scrollIntoView({ block: 'nearest', inline: 'center' });
      card.querySelector('.tour-n').textContent = `${i + 1}/${steps.length}`;
      card.querySelector('.tour-h').textContent = title;
      card.querySelector('.tour-p').innerHTML = text;   // fixed text from STEPS above, never member data
      card.querySelector('.tour-back').hidden = i === 0;
      card.querySelector('.tour-next').textContent = i === steps.length - 1 ? 'Done' : 'Next';
      requestAnimationFrame(place);
      card.querySelector('.tour-next').focus();
    };
    const keys = e => {
      if (e.key === 'Escape') end(user);
      else if (e.key === 'ArrowRight' && i < steps.length - 1) show(i + 1);
      else if (e.key === 'ArrowLeft' && i > 0) show(i - 1);
      else if (e.key === 'Tab') { // keep keyboard focus inside the guide while it is open
        const f = [...card.querySelectorAll('button:not([hidden])')];
        const k = f.indexOf(document.activeElement);
        if (e.shiftKey && k <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && k === f.length - 1) { e.preventDefault(); f[0].focus(); }
      }
    };
    ui = { hole, card, place, keys, prevFocus: document.activeElement };
    card.querySelector('.tour-exit').addEventListener('click', () => end(user));
    card.querySelector('.tour-back').addEventListener('click', () => show(i - 1));
    card.querySelector('.tour-next').addEventListener('click', () => (i === steps.length - 1 ? end(user) : show(i + 1)));
    addEventListener('resize', place); addEventListener('scroll', place, true);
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
