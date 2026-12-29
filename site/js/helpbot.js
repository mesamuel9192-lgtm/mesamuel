// SkiledJob guide: a "Help" button on every page that opens a small chat box. It is not AI: it finds the best
// matching answer below (written from the Help center and the site's own pages) and links to the right page.
// Nothing typed here is sent anywhere.
(() => {
  if (window.__sjGuide || document.body.classList.contains('co-site')) return;
  window.__sjGuide = true;

  // Each answer: the words that point to it, a title, the steps, and links to real pages.
  const A = [
    { id: 'find', t: 'Find a job near you', k: 'find search look job jobs work near zip location city area nearby browse special',
      s: ['Open Special Jobs, or type a job title in the search box on the home page.', 'Add your ZIP code, or tap the target button to use your location.', 'Narrow the list with the filters: category, distance, full-time or part-time, and how recently the job was posted.'],
      l: [['Search Special Jobs', '/search?type=jobs&special=1']] },
    { id: 'care', t: 'Find caregiving work', k: 'care caregiver caregiving nanny babysitter senior elder child childcare housekeeping pet tutor family families',
      s: ['Open Care Jobs to see caregiving jobs posted by families: child care, senior care, housekeeping, pet care and tutoring.', 'Filter by location and type of care, then open a job to read it and apply.'],
      l: [['Care Jobs', '/search?type=jobs&care=1']] },
    { id: 'ft', t: 'Full-time or part-time jobs', k: 'full time fulltime part parttime hours schedule shift',
      s: ['Use the "Full-time" or "Part-time" buttons under the search box on the home page, or the job type filter on the search page.'],
      l: [['Full-time jobs', '/search?type=jobs&special=1&employmentType=full_time'], ['Part-time jobs', '/search?type=jobs&special=1&employmentType=part_time']] },
    { id: 'noexp', t: 'Jobs that need no experience', k: 'no experience entry level first beginner student without',
      s: ['Tap "No experience needed" under the search box on the home page. It shows jobs whose listing says experience is not required.'],
      l: [['No experience needed', '/search?type=jobs&special=1&experienceLevel=entry']] },
    { id: 'join', t: 'Create an account', k: 'sign up signup join register create account new member start google email code',
      s: ['Choose "Join" at the top of the page, and pick job seeker or employer.', 'Enter your email address and the 6-digit code we send you, or use "Continue with Google".', 'Joining, searching and applying are free.'],
      l: [['Join as a job seeker', '/signup?role=caregiver'], ['Join as an employer', '/signup?role=employer']] },
    { id: 'apply', t: 'Apply for a job', k: 'apply application applying easy submit send resume cv hire',
      s: ['Open the job and choose "Easy Apply" to apply here on SkiledJob with your profile.', 'Jobs collected from other job sites say "Apply on the company site": you finish the application on the employer\'s own site.', 'Follow your applications in your dashboard under "My applications".'],
      l: [['My applications', '/dashboard#applications']] },
    { id: 'external', t: 'What "External Job Listing" means', k: 'external listing other site company site collected source outside link',
      s: ['Some Special Jobs come from authorized job sources. They are marked, and you apply on the employer\'s own site instead of on SkiledJob.'],
      l: [['Help center', '/help']] },
    { id: 'save', t: 'Save a job for later', k: 'save saved later bookmark favorite heart keep list',
      s: ['Open a job and choose "Save job".', 'Find it again in your dashboard under "Saved jobs".'],
      l: [['Saved jobs', '/dashboard#saved']] },
    { id: 'alerts', t: 'Get job alerts', k: 'alert alerts notify notification email new jobs tell me when',
      s: ['In your dashboard, open "Job alerts" and save a search.', 'Choose how often to hear about new jobs: as soon as they are found, at most once an hour, once a day, or once a week.'],
      l: [['Job alerts', '/dashboard#alerts']] },
    { id: 'profile', t: 'Your profile and resume', k: 'profile resume cv upload photo about me skills experience edit details',
      s: ['In your dashboard, open "My profile" to add your details and resume. Employers see it when you apply.'],
      l: [['My profile', '/login?next=%2Fdashboard%23profile']] },
    { id: 'messages', t: 'Messages from employers', k: 'message messages chat inbox reply talk contact employer conversation',
      s: ['Messages are inside "My applications" in your dashboard: open "Open chat" next to an application to read and reply.'],
      l: [['My applications', '/dashboard#applications']] },
    { id: 'calendar', t: 'Interviews and your calendar', k: 'interview interviews calendar google outlook schedule meeting date time ical',
      s: ['Interviews you accept show in your dashboard under "Interviews" and "Calendar".', 'To see your own Google or Outlook events there too, paste your calendar\'s private iCal address in the Calendar page.'],
      l: [['Calendar', '/dashboard#calendar']] },
    { id: 'refer', t: 'Invite friends', k: 'invite friend friends refer referral code share link',
      s: ['In your dashboard, open "Invite friends" to get your invite link and code and see who joined with it.', 'A friend can also enter your code, or your name and location, when they sign up.'],
      l: [['Invite friends', '/login?next=%2Fdashboard%23refer']] },
    { id: 'post', t: 'Post a job (employers and families)', k: 'post job posting hire hiring employer business add listing vacancy recruit family',
      s: ['Create a free employer account.', 'In your dashboard, choose "Post a job" and add the pay, hours and location.', 'Families hiring a caregiver use the same account to post Care Jobs.'],
      l: [['Join as an employer', '/signup?role=employer'], ['Post a job', '/dashboard#post']] },
    { id: 'applicants', t: 'Review the people who apply', k: 'applicant applicants candidates review shortlist manage applications employer invite',
      s: ['In your employer dashboard, open "Applications" to review the people who applied to your jobs.', 'Use "Candidates" and "Recommended candidates" to find people and invite them to apply.'],
      l: [['Applications', '/dashboard#applications']] },
    { id: 'caregivers', t: 'Find caregivers', k: 'find caregivers caregiver search nanny sitter helper hire care',
      s: ['Open "Find caregivers" to search caregivers near you, then open a profile to learn more.'],
      l: [['Find caregivers', '/search?type=caregivers']] },
    { id: 'price', t: 'Does it cost anything?', k: 'cost price pricing free pay money fee charge plan subscription',
      s: ['No. Joining, searching and applying are free for job seekers. Posting jobs and searching for caregivers are free too.'],
      l: [['Plans & pricing', '/pricing']] },
    { id: 'safety', t: 'Stay safe', k: 'safe safety scam fraud fake suspicious report trust',
      s: ['Never pay to apply for a job or share bank details with someone you have not met.', 'Read the Safety center for steps to take before and after you meet someone.'],
      l: [['Safety center', '/safety']] },
    { id: 'login', t: 'I can\'t log in', k: 'log login sign in signin password forgot reset locked cannot access',
      s: ['Check that you are using the email address you joined with.', 'Forgot your password? Reset it from the link below.', 'Still stuck? Use the contact form in the Help center.'],
      l: [['Log in', '/login'], ['Reset password', '/reset'], ['Contact us', '/help#contact']] },
    { id: 'pay', t: 'How much to pay a caregiver', k: 'how much rate rates wage salary calculator caregiver cost hourly',
      s: ['Try the cost of care calculator to see typical rates and what affects them.'],
      l: [['Cost of care calculator', '/calculator']] },
    { id: 'tips', t: 'Stand out when you apply', k: 'tips resume interview questions stand out advice guide prepare',
      s: ['See resume tips and common interview questions in our guides.'],
      l: [['Resume tips', '/guides#resume-tips'], ['Interview questions', '/guides#interview-questions']] },
    { id: 'tour', t: 'Show me around the dashboard', k: 'tour guide walk through show me around how use dashboard start step',
      s: ['The step-by-step guide shows each part of your dashboard, one at a time.'],
      l: [['Start the step-by-step guide', '/dashboard?guide=1']] },
    { id: 'contact', t: 'Talk to a person', k: 'contact human person support help email someone question team',
      s: ['Send us a message with the contact form in the Help center.'],
      l: [['Contact us', '/help#contact']] },
  ];
  const START = ['find', 'join', 'apply', 'post', 'alerts', 'login'];

  const words = s => String(s).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(w => w.length > 1)
    .map(w => w.replace(/(ing|ers|es|ed|s)$/, ''));
  const STOP = new Set(words('the a an to for of and or in on at my me i is it how do does can what where when with your you be this that get'));
  const keys = A.map(a => new Set(words(a.k + ' ' + a.t)));
  const best = q => {
    const ws = words(q).filter(w => !STOP.has(w));
    if (!ws.length) return [];
    return A.map((a, i) => [a, ws.reduce((n, w) => n + (keys[i].has(w) ? 1 : [...keys[i]].some(k => k.length > 3 && (k.startsWith(w) || w.startsWith(k))) ? 0.5 : 0), 0)])
      .filter(x => x[1] > 0).sort((x, y) => y[1] - x[1]).map(x => x[0]);
  };

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const btn = el('button', 'sjg-open'); btn.type = 'button'; btn.setAttribute('aria-expanded', 'false'); btn.setAttribute('aria-controls', 'sjg-box');
  btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5v.2"/><circle cx="12" cy="16.5" r=".6"/></svg><span>Help</span>';
  const box = el('section', 'sjg-box'); box.id = 'sjg-box'; box.hidden = true; box.setAttribute('aria-label', 'SkiledJob guide');
  const head = el('div', 'sjg-head');
  const ttl = el('div'); ttl.append(el('b', '', 'SkiledJob guide'), el('small', '', 'Answers from our help pages'));
  const x = el('button', 'sjg-x'); x.type = 'button'; x.setAttribute('aria-label', 'Close'); x.textContent = '×';
  head.append(ttl, x);
  const log = el('div', 'sjg-log'); log.setAttribute('role', 'log'); log.setAttribute('aria-live', 'polite');
  const form = el('form', 'sjg-form');
  const input = el('input'); input.type = 'text'; input.maxLength = 200; input.placeholder = 'Ask how to do something…'; input.setAttribute('aria-label', 'Your question');
  const send = el('button', 'sjg-send', 'Ask'); send.type = 'submit';
  form.append(input, send);
  box.append(head, log, form);
  document.body.append(btn, box);

  const scroll = () => { log.scrollTop = log.scrollHeight; };
  const chips = ids => { const w = el('div', 'sjg-chips'); for (const id of ids) { const a = A.find(z => z.id === id); const c = el('button', 'sjg-chip', a.t); c.type = 'button'; c.addEventListener('click', () => ask(a.t, a)); w.append(c); } return w; };
  const say = (who, node) => { const m = el('div', `sjg-msg sjg-${who}`); m.append(node); log.append(m); scroll(); };
  const answer = a => {
    const w = el('div');
    w.append(el('b', '', a.t));
    const ol = el(a.s.length > 1 ? 'ol' : 'p');
    if (a.s.length > 1) for (const s of a.s) ol.append(el('li', '', s)); else ol.textContent = a.s[0];
    w.append(ol);
    const ls = el('div', 'sjg-links');
    for (const [label, href] of a.l) { const l = el('a', '', label + ' ›'); l.href = href; ls.append(l); }
    w.append(ls);
    return w;
  };
  function ask(q, pick) {
    say('me', el('span', '', q));
    const found = pick ? [pick] : best(q);
    if (!found.length) {
      const w = el('div'); w.append(el('p', '', 'I couldn\'t find an answer to that. Try one of these, or send us a message.'), chips(['find', 'apply', 'post', 'contact']));
      return say('bot', w);
    }
    const w = answer(found[0]);
    if (!pick && found.length > 1) { w.append(el('p', 'sjg-more', 'Related:')); w.append(chips(found.slice(1, 4).map(a => a.id))); }
    say('bot', w);
  }

  let started = false;
  const open = on => {
    box.hidden = !on; btn.setAttribute('aria-expanded', String(on)); btn.classList.toggle('on', on);
    if (on && !started) { started = true; const w = el('div'); w.append(el('p', '', 'Hi! I can show you how to use SkiledJob. Pick a topic or type a question.'), chips(START)); say('bot', w); }
    if (on) setTimeout(() => input.focus(), 50); else btn.focus();
  };
  btn.addEventListener('click', () => open(box.hidden));
  x.addEventListener('click', () => open(false));
  box.addEventListener('keydown', e => { if (e.key === 'Escape') open(false); });
  form.addEventListener('submit', e => { e.preventDefault(); const q = input.value.trim(); if (!q) return; input.value = ''; ask(q); });
})();
