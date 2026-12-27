// Job details: apply, save, message the employer, report.
(async () => {
  const { $, api, html, raw, esc, pay, miles, date, CATEGORY, EMPLOYMENT, matchPill, weekView, availabilityView, statusBadge, toast, me, showErrors, busy } = CJB;
  if (!(await CJB.memberGate('jobs'))) return;   // members only
  const params = new URLSearchParams(location.search);
  const id = params.get('id');
  const box = $('#job');

  // What the listing itself says about requirements (collected jobs); nothing is shown when it doesn't say.
  const reqChips = r => {
    if (!r) return '';
    const chips = [r.entryLevel && 'Entry level', r.experience === 'none' ? 'No experience needed' : r.experience === 'little' ? 'Little experience needed' : null,
      ['none', 'high_school'].includes(r.education) ? 'No college degree needed' : r.education === 'degree' ? 'College degree required' : null,
      r.skilledTrade && 'Skilled trade'].filter(Boolean);
    return chips.length ? html`<ul class="tags req-tags" aria-label="Requirements the listing states">${chips.map(c => raw(html`<li>${c}</li>`))}</ul>` : '';
  };
  const list = xs => (xs?.length ? raw(html`<ul class="tags">${xs.map(x => raw(html`<li>${x}</li>`))}</ul>`) : raw('<p class="muted">None listed</p>'));
  // Description text (already clean plain text from the server): paragraphs, line breaks and "• " bullet lists.
  // Every piece goes through html`` and is escaped, so nothing in a description is ever run as HTML.
  const para = t => (t ? raw(String(t).split(/\n{2,}/).map(block => {
    const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
    if (!lines.length) return '';
    const bullets = lines.filter(l => /^[•\-*]\s/.test(l));
    if (bullets.length === lines.length) return html`<ul class="desc-list">${raw(lines.map(l => html`<li>${l.replace(/^[•\-*]\s+/, '')}</li>`).join(''))}</ul>`;
    if (bullets.length && !/^[•\-*]\s/.test(lines[0]) && bullets.length === lines.length - 1) {
      return html`<p>${lines[0]}</p><ul class="desc-list">${raw(lines.slice(1).map(l => html`<li>${l.replace(/^[•\-*]\s+/, '')}</li>`).join(''))}</ul>`;
    }
    return html`<p>${raw(lines.map(l => html`${l}`).join('<br>'))}</p>`;
  }).join('')) : '');

  function openDialog(d) {
    d.showModal();
    d.querySelectorAll('[data-close]').forEach(b => (b.onclick = () => d.close()));
  }
  /** Wire a dialog form: run fn on submit, show errors inside the dialog. */
  function dialogForm(d, fn) {
    const form = d.querySelector('form');
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const btn = form.querySelector('.btn.main');
      try { await busy(btn, () => fn(form)); d.close(); } catch (err) { showErrors(form, err); }
    });
  }

  async function load() {
    if (!id) { box.innerHTML = '<p class="empty">Job not found.</p>'; return; }
    let job, user;
    try { [{ job }, user] = await Promise.all([api.get(`/api/jobs/${encodeURIComponent(id)}`), me()]); }
    catch (err) { $('#j-title').textContent = 'Job not found'; box.innerHTML = html`<div class="empty"><p>${err.status === 404 ? 'This job is no longer available.' : err.message}</p><p><a class="btn main" href="/search?type=jobs">Search jobs</a></p></div>`; return; }

    document.title = `${job.title} | SkiledJob`;
    $('#j-kicker').textContent = CJB.catLabel(job);
    // The employer's own picture (the image its job page publishes, or its logo). Without one: the company's initial
    // over a map of the job's area, never a stock photo that could be mistaken for the employer.
    const photo = $('#j-photo');
    const identity = () => {
      const box = document.createElement('div');
      box.className = 'pagehead-photo j-ident';
      box.innerHTML = `${CJB.areaMap(job.mapPoint, { w: 420, h: 280 })}<span class="j-ident-card">${CJB.logoBadge(job.employer.name, job.employer.logoUrl)}<span><b>${esc(job.employer.name)}</b>${job.location ? `<small>${esc(job.location.city)}, ${esc(job.location.state)} ${esc(job.location.zip)} · approximate area</small>` : ''}</span></span>`;
      photo.replaceWith(box);
      CJB.bindLogos(box);
    };
    if (job.imageUrl) {
      Object.assign(photo, { src: job.imageUrl, alt: `${job.employer.name}`, hidden: false });
      photo.classList.add('employer-img');
      photo.addEventListener('error', identity, { once: true });
    } else identity();
    $('#j-title').textContent = job.title;
    $('#j-lede').textContent = `${job.employer.name}${job.location ? ` · ${job.location.city}, ${job.location.state} ${job.location.zip}` : ''}`;

    const isCaregiver = user?.role === 'caregiver';
    const verified = !!user?.verified;
    const app = job.myApplication && job.myApplication.status !== 'withdrawn' ? job.myApplication : null;
    const ext = job.sourceType === 'aggregated' ? job.external : null;
    let action;
    // A job feed listing opens the job's page at the feed's site (the link the feed gives), where the employer's application is.
    if (ext && job.acceptingApplications && (ext.applyOnSource ?? ext.sourceKind === 'Job feed')) action = html`<a class="btn main" href="${ext.applyUrl}" target="_blank" rel="noopener">View and apply on ${ext.source} ↗</a>
      <p class="fine">The listing opens on <b>${ext.applyDomain || ext.source}</b>, with the employer's way to apply. SkiledJob does not receive or track this application.</p>`;
    else if (ext && job.acceptingApplications) action = html`<a class="btn main" href="${ext.applyUrl}" target="_blank" rel="noopener nofollow">Apply on the company site ↗</a>
      <p class="fine">You'll apply on <b>${ext.applyDomain || 'the employer\'s site'}</b>. SkiledJob does not receive or track this application.</p>`;
    else if (!job.acceptingApplications) action = html`<p class="note">This job isn't accepting applications right now.</p>`;
    else if (!job.easyApply && !ext) action = html`<p class="note">This employer takes applications by message.</p>${isCaregiver && verified ? raw('<button type="button" class="btn main" id="msg-apply">Message the employer</button>') : !user ? raw(html`<a class="btn main" href="/login?next=${encodeURIComponent('/job?id=' + id)}">Log in to message</a>`) : ''}`;
    // Easy Apply: after logging in (or signing up), the visitor comes back here and the application opens.
    else if (!user) action = html`<span class="kind-badge easy">⚡ Easy Apply</span><a class="btn main" href="/login?next=${encodeURIComponent('/job?id=' + id + '&apply=1')}">Log in to apply</a><p class="fine">New here? <a href="/signup?role=caregiver&next=${encodeURIComponent('/job?id=' + id + '&apply=1')}">Create a job seeker account</a></p>`;
    else if (!isCaregiver) action = user.id === job.employer.id ? html`<a class="btn main" href="/dashboard#jobs">Manage this job</a>` : '';
    else if (app) action = html`<p>You applied on ${date(app.createdAt)}. Status: ${raw(statusBadge(app.status))}</p><a class="btn line" href="/dashboard#applications">Track your application</a>`;
    else if (!verified) action = html`<p class="note">Verify your email to apply.</p><a class="btn main" href="/verify">Verify now</a>`;
    else action = html`<button type="button" class="btn main ea-btn" id="apply-btn">⚡ Easy Apply</button><p class="fine">Uses your saved profile. You'll review everything before it's sent.</p>`;

    box.innerHTML = html`<div class="detail">
      <div class="detail-main">
        ${job.match ? raw(html`<section class="card matchbox"><div class="rhead"><h2>Your match</h2>${raw(matchPill(job.match))}</div>
          ${job.match.reasons.length ? raw(html`<ul class="good">${job.match.reasons.map(r => raw(html`<li>${r}</li>`))}</ul>`) : ''}
          ${job.match.gaps.length ? raw(html`<ul class="gap">${job.match.gaps.map(r => raw(html`<li>${r}</li>`))}</ul>`) : ''}
          <p class="fine">Based on your profile. <a href="/dashboard#profile">Update your profile</a> to improve matches.</p></section>`) : ''}
        <section class="card"><h2>About the job</h2>${raw(reqChips(job.requirements))}${para(job.description)}
          ${job.responsibilities ? raw(html`<h3>Responsibilities</h3>${para(job.responsibilities)}`) : ''}
          ${job.benefits ? raw(html`<h3>Benefits</h3>${para(job.benefits)}`) : ''}</section>
        ${ext ? raw(html`<section class="card ext-info"><h2>About this listing</h2><p>${raw(CJB.kindBadge(job))} ${ext.sourceKind === 'Job feed'
            ? raw(html`This job is listed by <b>${ext.company}</b> on ${ext.sourceSite ? raw(html`<a href="${ext.sourceSite}" target="_blank" rel="noopener">${ext.source}</a>`) : ext.source}. SkiledJob shows it from the ${ext.source} job feed; you apply through the listing.${raw(ext.credit ? ' ' + CJB.extCredit(ext.credit) : '')}`)
            : raw(html`This job was posted by <b>${ext.company}</b> on their own job board and collected by SkiledJob from ${ext.source} (${ext.sourceKind}).${raw(ext.credit ? ' ' + CJB.extCredit(ext.credit) : '')}`)}</p>
          <dl class="facts-list"><div><dt>Company</dt><dd>${ext.company}</dd></div>${ext.postedAt ? raw(html`<div><dt>Originally posted</dt><dd>${date(ext.postedAt)}</dd></div>`) : ''}
          ${ext.lastVerifiedAt ? raw(html`<div><dt>Last checked</dt><dd>${date(ext.lastVerifiedAt)}</dd></div>`) : ''}<div><dt>Apply at</dt><dd>${ext.applyDomain || ''}</dd></div></dl>
          <p class="fine">Contact the employer and apply through their site. ${ext.originalUrl ? raw(ext.followOriginal ? html`<a href="${ext.originalUrl}" target="_blank" rel="noopener">View this job on ${ext.source} ↗</a>` : html`<a href="${ext.originalUrl}" target="_blank" rel="noopener nofollow">Original listing ↗</a>`) : ''}</p></section>`)
        : raw(html`<section class="card emp-info" id="employer"><h2>${job.careCategory === 'dishwashing' ? 'Restaurant' : 'Employer'} info &amp; contact</h2><p class="muted">Loading...</p></section>`)}
        ${ext && !Object.keys(job.schedule || {}).length ? '' : raw(html`<section class="card"><h2>Schedule</h2>${raw(availabilityView(job.schedule))}${job.scheduleNote ? raw(html`<p>${job.scheduleNote}</p>`) : ''}</section>`)}
        <section class="card"><h2>Requirements</h2><h3>Skills</h3>${list(job.skills)}<h3>Certifications</h3>${list(job.certifications)}${job.preferredSkills?.length ? raw(html`<h3>Preferred</h3>${list(job.preferredSkills)}`) : ''}<p><b>Experience:</b> ${job.experienceYears ? `${job.experienceYears}+ years` : ext ? 'See the listing' : 'Not required'}</p></section>
      </div>
      <aside class="detail-side card">
        <p class="big">${job.pay?.text ? job.pay.text : pay(job.pay)}</p>${raw(CJB.payCredit(job.pay))}
        <dl class="facts-list">
          <div><dt>Type</dt><dd>${CJB.empLabel(job.employmentType)}</dd></div>
          <div><dt>Listing</dt><dd>${raw(CJB.kindBadge(job))}</dd></div>
          <div><dt>Work</dt><dd>${CJB.catLabel(job)}</dd></div>
          ${job.workArrangement ? raw(html`<div><dt>Where</dt><dd>${CJB.WORK_ARRANGEMENT[job.workArrangement]}</dd></div>`) : ''}
          ${job.location?.city ? raw(html`<div><dt>Directions</dt><dd><a href="https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${job.location.city}, ${job.location.state}`)}" target="_blank" rel="noopener">Directions to ${job.location.city}</a></dd></div>`) : ''}
          ${ext ? '' : raw(html`<div><dt>Start date</dt><dd>${job.startDate ? date(job.startDate) : 'Ask the employer'}</dd></div>
          <div><dt>Positions</dt><dd>${job.positions}</dd></div>`)}
          ${job.deadline ? raw(html`<div><dt>Apply by</dt><dd>${date(job.deadline)}</dd></div>`) : ''}
          ${job.distanceMiles != null ? raw(html`<div><dt>Distance</dt><dd>About ${miles(job.distanceMiles)} from you</dd></div>`) : ''}
          <div><dt>Employer</dt><dd>${job.employer.name}${job.employer.verified ? raw(' <span class="tick">Verified</span>') : ''}</dd></div>
        </dl>
        <div class="side-actions">${raw(action)}</div>
        ${isCaregiver ? raw(html`<div class="side-links"><button type="button" class="linkish" id="save-btn" aria-pressed="${job.saved}">${job.saved ? 'Saved' : 'Save job'}</button>
          ${verified && !ext ? raw('<button type="button" class="linkish" id="msg-btn">Message employer</button>') : ''}</div>`) : ''}
        <button type="button" class="btn line sm share-btn" id="share-btn"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/></svg> Share this job</button>
        ${user && user.id !== job.employer.id ? raw('<button type="button" class="linkish report" id="report-btn">Report this job</button>') : ''}
      </aside></div>`;

    // Who the employer is, their open positions, and the contact details this visitor may see (decided by the server).
    if (!ext) api.get(`/api/jobs/${encodeURIComponent(id)}/employer`).then(d => {
      const sec = $('#employer');
      sec.innerHTML = html`<h2>${d.employer.kind === 'restaurant' ? 'Restaurant' : 'Employer'} info &amp; contact</h2><p class="ei-name"><b>${d.employer.name}</b></p>` + CJB.employerInfoHtml(d) +
        (!user ? html`<p class="fine"><a href="/login?next=${encodeURIComponent('/job?id=' + id + '#employer')}">Log in</a> to see the contact details this employer shares.</p>` : '');
      if (location.hash === '#employer') sec.scrollIntoView({ block: 'start' });
    }).catch(() => $('#employer')?.remove());
    const startApply = () => CJB.easyApply(id, { onDone: () => load().then(j => (job = j)) });
    $('#apply-btn')?.addEventListener('click', startApply);
    $('#msg-apply')?.addEventListener('click', () => openDialog($('#msg-dialog')));
    if ($('#apply-btn') && params.get('apply') === '1') { history.replaceState(null, '', `/job?id=${encodeURIComponent(id)}`); startApply(); }
    $('#msg-btn')?.addEventListener('click', () => openDialog($('#msg-dialog')));
    $('#report-btn')?.addEventListener('click', () => openDialog($('#report-dialog')));
    $('#share-btn')?.addEventListener('click', () => shareJob(job, isCaregiver));
    $('#save-btn')?.addEventListener('click', async e => {
      const b = e.currentTarget, on = b.getAttribute('aria-pressed') !== 'true';
      try {
        await (on ? api.put(`/api/caregiver/saved-jobs/${id}`) : api.del(`/api/caregiver/saved-jobs/${id}`));
        b.setAttribute('aria-pressed', on); b.textContent = on ? 'Saved' : 'Save job'; toast(on ? 'Job saved.' : 'Removed from saved jobs.');
      } catch (err) { toast(err.message); }
    });
    return job;
  }

  let job;
  dialogForm($('#msg-dialog'), async f => {
    const r = await api.post('/api/conversations', { recipientId: job.employer.id, jobId: id, body: f.elements.body.value.trim() });
    f.reset(); toast('Message sent.');
    location.href = `/dashboard#messages?c=${r.conversationId}`;
  });
  dialogForm($('#report-dialog'), async f => {
    await api.post('/api/reports', { targetType: 'job', targetId: id, reason: f.elements.reason.value, details: f.elements.details.value.trim() });
    f.reset(); toast('Thanks. Our team will review this job.');
  });
  load().then(j => (job = j));

  /** Share a job with a friend. A job seeker's link carries their referral code, so a friend who joins counts for them. */
  async function shareJob(job, isCaregiver) {
    let url = `${location.origin}/job?id=${encodeURIComponent(job.id)}`;
    if (isCaregiver) { try { const r = await api.get('/api/caregiver/referrals'); url += `&ref=${encodeURIComponent(r.code)}`; } catch { /* share without a code */ } }
    const text = `${job.title}${job.employer?.name ? ` at ${job.employer.name}` : ''}${job.location ? ` in ${job.location.city}, ${job.location.state}` : ''} on SkiledJob`;
    const enc = encodeURIComponent;
    const links = [
      ['WhatsApp', `https://wa.me/?text=${enc(`${text}: ${url}`)}`], ['Text message', `sms:?&body=${enc(`${text}: ${url}`)}`],
      ['Facebook', `https://www.facebook.com/sharer/sharer.php?u=${enc(url)}`], ['LinkedIn', `https://www.linkedin.com/sharing/share-offsite/?url=${enc(url)}`],
      ['Email', `mailto:?subject=${enc(job.title)}&body=${enc(`I saw this job and thought of you:\n\n${text}\n${url}`)}`],
    ];
    let d = document.getElementById('share-dialog');
    if (!d) { d = document.createElement('dialog'); d.id = 'share-dialog'; d.className = 'dlg'; document.body.append(d); }
    d.innerHTML = html`<h2>Share this job</h2><p class="muted">${text}</p>
      <div class="ref-copy"><input class="field" id="share-url" value="${url}" readonly aria-label="Link to this job"><button type="button" class="btn main" id="share-copy">Copy link</button></div>
      ${isCaregiver ? raw('<p class="hint">Your link includes your referral code: a friend who joins with it shows up under Invite friends in your dashboard.</p>') : ''}
      <div class="ref-share">${links.map(([l, u]) => raw(html`<a class="btn line sm" href="${u}" ${/^(sms|mailto):/.test(u) ? '' : raw('target="_blank" rel="noopener"')}>${l}</a>`))}${navigator.share ? raw('<button type="button" class="btn line sm" id="share-more">More…</button>') : ''}</div>
      <div class="dlg-actions"><button type="button" class="btn line" id="share-close">Close</button></div>`;
    d.showModal();
    d.querySelector('#share-close').onclick = () => d.close();
    d.querySelector('#share-copy').onclick = async () => { try { await navigator.clipboard.writeText(url); toast('Link copied.'); } catch { d.querySelector('#share-url').select(); toast('Press Ctrl+C (or Cmd+C) to copy.'); } };
    d.querySelector('#share-more')?.addEventListener('click', () => navigator.share({ title: job.title, text, url }).catch(() => {}));
  }
})();
