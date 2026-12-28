// Caregiver profile: employers can save, invite to a job, and message.
(async () => {
  const { $, api, html, raw, rate, date, CATEGORY, EMPLOYMENT, availabilityView, toast, me, showErrors, busy } = CJB;
  if (!(await CJB.memberGate('caregivers'))) return;   // members only
  const id = new URLSearchParams(location.search).get('id');
  const box = $('#cg');
  const list = xs => (xs?.length ? raw(html`<ul class="tags">${xs.map(x => raw(html`<li>${x}</li>`))}</ul>`) : raw('<p class="muted">None listed</p>'));
  const para = t => (t ? raw(t.split(/\n{2,}/).map(p => html`<p>${p}</p>`).join('')) : '');

  function openDialog(d) { d.showModal(); d.querySelectorAll('[data-close]').forEach(b => (b.onclick = () => d.close())); }
  function dialogForm(d, fn) {
    const form = d.querySelector('form');
    form.addEventListener('submit', async e => {
      e.preventDefault();
      try { await busy(form.querySelector('.btn.main'), () => fn(form)); d.close(); } catch (err) { showErrors(form, err); }
    });
  }

  async function load() {
    let c, user;
    try { [{ caregiver: c }, user] = await Promise.all([api.get(`/api/caregivers/${encodeURIComponent(id || 'x')}`), me()]); }
    catch (err) { $('#c-title').textContent = 'Profile not found'; box.innerHTML = html`<div class="empty"><p>${err.status === 404 ? 'This profile is not available.' : err.message}</p><p><a class="btn main" href="/search?type=caregivers">Find caregivers</a></p></div>`; return; }
    document.title = `${c.name} | SkiledJob`;
    $('#c-title').textContent = c.name;
    $('#c-lede').textContent = [c.headline, c.location && `${c.location.city}, ${c.location.state}`].filter(Boolean).join(' · ');
    const isEmployer = user?.role === 'employer';
    const verified = !!user?.verified;
    // Resume: the server sends it only to employers allowed to see it (applied / invited, or the resume is public).
    const resumeCard = cg => {
      const files = cg.resumeFiles || [];
      if (cg.resumeUrl || files.length) {
        return raw(html`<section class="card resume-card"><h2>Resume</h2>${cg.resumePublic ? raw('<p class="pill-public">Shared publicly with employers</p>') : ''}
          <ul class="resume-links">${cg.resumeUrl ? raw(html`<li><a class="btn line sm" href="${cg.resumeUrl}" target="_blank" rel="noopener noreferrer">Open resume link</a> <small class="muted">(link the candidate shared)</small></li>`) : ''}
          ${files.map(f => raw(html`<li><a class="btn line sm" href="${f.url}">Download ${f.name}</a> <small class="muted">PDF · ${date(f.createdAt)}</small></li>`))}</ul></section>`);
      }
      if (cg.resumePublic && !isEmployer && user?.id !== id) {
        return raw(html`<section class="card resume-card"><h2>Resume</h2><p class="muted">This candidate shares their resume with employers. <a href="${user ? '/signup?role=employer' : '/login?next=' + encodeURIComponent('/caregiver?id=' + id)}">${user ? 'Create an employer account' : 'Log in as an employer'}</a> to see it.</p></section>`);
      }
      return '';
    };

    let actions = '';
    if (!user) actions = html`<a class="btn main" href="/login?next=${encodeURIComponent('/caregiver?id=' + id)}">Log in to contact</a><p class="fine">Looking for care? <a href="/signup?role=employer">Create a free account</a></p>`;
    else if (isEmployer && !verified) actions = html`<p class="note">Verify your email to invite or message caregivers.</p><a class="btn main" href="/verify">Verify now</a>`;
    else if (isEmployer) actions = html`<button type="button" class="btn main" id="invite-btn">Invite to apply</button><button type="button" class="btn line" id="msg-btn">Send a message</button>`;

    const contact = c.contact && (c.contact.email || c.contact.phone)
      ? raw(html`<section class="card"><h2>Contact</h2><dl class="facts-list">${c.contact.email ? raw(html`<div><dt>Email</dt><dd><a href="mailto:${c.contact.email}">${c.contact.email}</a> <span class="tick">Verified</span></dd></div>`) : ''}${c.contact.phone ? raw(html`<div><dt>Phone</dt><dd><a href="tel:${c.contact.phone}">${c.contact.phone}</a> <span class="tick">Verified</span></dd></div>`) : ''}<div><dt>Prefers</dt><dd>${c.contact.preferred}${c.contact.bestTime ? `, ${c.contact.bestTime.toLowerCase()}` : ''}</dd></div></dl></section>`)
      : '';

    box.innerHTML = html`<div class="detail">
      <div class="detail-main">
        <section class="card"><h2>About</h2>${para(c.intro) || raw('<p class="muted">No introduction yet.</p>')}</section>
        <section class="card"><h2>Availability</h2>${c.availability ? raw(availabilityView(c.availability)) : raw('<p class="muted">This caregiver keeps their availability private. Ask them about it.</p>')}
          ${c.availableFrom ? raw(html`<p><b>Can start:</b> ${date(c.availableFrom)}</p>`) : ''}${c.hoursPerWeek ? raw(html`<p><b>Hours per week:</b> up to ${c.hoursPerWeek}</p>`) : ''}</section>
        <section class="card"><h2>Experience</h2><p><b>${c.experienceYears} years</b> of experience</p>${para(c.experienceText)}
          ${c.employment?.length ? raw(html`<h3>Work history</h3><ul class="history">${c.employment.map(e => raw(html`<li><b>${e.role}</b>, ${e.employerName}<br><span class="muted">${e.startDate ? date(e.startDate) : ''}${e.endDate ? ` to ${date(e.endDate)}` : e.startDate ? ' to present' : ''}</span>${e.description ? raw(html`<br>${e.description}`) : ''}</li>`))}</ul>`) : ''}
          ${c.education ? raw(html`<h3>Education</h3><p>${c.education}</p>`) : ''}</section>
        <section class="card"><h2>Skills and certifications</h2><h3>Skills</h3>${list(c.skills)}<h3>Certifications</h3>${list(c.certifications)}<h3>Languages</h3>${list(c.languages)}</section>
        ${c.references ? raw(html`<section class="card"><h2>References</h2>${c.references.length ? raw(html`<ul class="history">${c.references.map(r => raw(html`<li><b>${r.name}</b>${r.relationship ? `, ${r.relationship}` : ''}<br>${[r.phone, r.email].filter(Boolean).join(' · ')}</li>`))}</ul>`) : raw('<p class="muted">No references added.</p>')}
          ${c.documents?.length ? raw(html`<h3>Documents</h3><ul>${c.documents.map(d => raw(html`<li><a href="${d.url}">${d.name}</a></li>`))}</ul>`) : ''}</section>`)
          : c.referenceCount ? raw(html`<section class="card"><h2>References</h2><p><span class="ref-badge"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>${c.referenceCount} ${c.referenceCount === 1 ? 'reference' : 'references'}</span></p><p class="muted">${c.name} added ${c.referenceCount === 1 ? 'a reference' : 'references'}. Their names and contact details are shared once ${c.name} applies to one of your jobs or you invite them to apply. SkiledJob does not check references, so please contact them yourself.</p></section>`) : ''}
        ${resumeCard(c)}
        <section class="card"><h2>Reviews</h2>${c.reviews.length ? raw(c.reviews.map(r => html`<blockquote class="review"><p>${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)}</p>${r.body ? raw(html`<p>${r.body}</p>`) : ''}<footer>${r.by}, ${date(r.createdAt)}</footer></blockquote>`).join('')) : raw('<p class="muted">No reviews yet.</p>')}</section>
      </div>
      <aside class="detail-side card">
        ${c.photoUrl ? raw(html`<img class="avatar big" src="${c.photoUrl}" alt="">`) : raw(html`<span class="avatar ph big" aria-hidden="true">${c.name[0]}</span>`)}
        <p class="big">${rate(c.rate)}</p>
        <dl class="facts-list">
          <div><dt>Care types</dt><dd>${(c.careCategories || []).map(x => CATEGORY[x]).join(', ') || 'Not set'}</dd></div>
          <div><dt>Looking for</dt><dd>${(c.employmentTypes || []).map(x => EMPLOYMENT[x]).join(', ') || 'Any'}</dd></div>
          <div><dt>Transportation</dt><dd>${c.hasTransportation ? 'Has own transportation' : 'Not specified'}</dd></div>
          <div><dt>Verified</dt><dd>${c.verified.email ? 'Email' : 'Not yet'}</dd></div>
        </dl>
        <div class="side-actions">${raw(actions)}</div>
        ${isEmployer ? raw(html`<div class="side-links"><button type="button" class="linkish" id="save-btn" aria-pressed="${!!c.saved}">${c.saved ? 'Saved' : 'Save caregiver'}</button></div>`) : ''}
        ${user && user.id !== c.id ? raw('<button type="button" class="linkish report" id="report-btn">Report this profile</button>') : ''}
      </aside></div>${contact}`;

    $('#msg-btn')?.addEventListener('click', () => openDialog($('#msg-dialog')));
    $('#report-btn')?.addEventListener('click', () => openDialog($('#report-dialog')));
    $('#invite-btn')?.addEventListener('click', async () => {
      const [{ results }, quota] = await Promise.all([api.get('/api/employer/jobs'), api.get('/api/employer/invitations/quota')]);
      const open = results.filter(j => j.status === 'published');
      const sel = $('#inv-job');
      sel.innerHTML = open.length ? open.map(j => html`<option value="${j.id}">${j.title}</option>`).join('') : '<option value="">You have no published jobs</option>';
      $('#quota-note').textContent = `You have ${quota.remaining} of ${quota.limit} invitations left in this ${quota.windowDays}-day period (${quota.plan === 'paid' ? 'paid' : 'free'} plan).`;
      $('#invite-form .btn.main').disabled = !open.length || quota.remaining <= 0;
      openDialog($('#invite-dialog'));
    });
    $('#save-btn')?.addEventListener('click', async e => {
      const b = e.currentTarget, on = b.getAttribute('aria-pressed') !== 'true';
      try { await (on ? api.put(`/api/employer/saved-caregivers/${id}`) : api.del(`/api/employer/saved-caregivers/${id}`)); b.setAttribute('aria-pressed', on); b.textContent = on ? 'Saved' : 'Save caregiver'; }
      catch (err) { toast(err.message); }
    });
  }

  dialogForm($('#invite-dialog'), async f => {
    const r = await api.post('/api/employer/invitations', { caregiverId: id, jobId: f.elements.jobId.value, message: f.elements.message.value.trim() || undefined });
    f.reset(); toast(`Invitation sent. ${r.quota.remaining} left in this period.`);
  });
  dialogForm($('#msg-dialog'), async f => {
    const r = await api.post('/api/conversations', { recipientId: id, body: f.elements.body.value.trim() });
    location.href = `/dashboard#messages?c=${r.conversationId}`;
  });
  dialogForm($('#report-dialog'), async f => {
    await api.post('/api/reports', { targetType: 'user', targetId: id, reason: f.elements.reason.value, details: f.elements.details.value.trim() });
    f.reset(); toast('Thanks. Our team will review this profile.');
  });
  load();
})();
