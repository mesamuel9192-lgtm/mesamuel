// Easy Apply: apply to a job posted on SkiledJob in a few steps, with the saved profile.
// Steps: 1 Your details (from the profile, plus resume and a note) · 2 Employer questions (if any) · 3 Review · Sent.
// Everything is checked again on the server; this only collects the choices. Use: CJB.easyApply(jobId, { onDone }).
(() => {
  const { $, $$, api, html, raw, esc, toast, busy, showErrors, date } = CJB;
  const STEP_NAMES = ['Your details', 'Questions', 'Review'];
  const KIND_HINT = { work_authorization: 'Work authorization', salary: 'Pay expectation', availability: 'Availability', yes_no: 'Yes or no', choice: 'Choose one', text: 'Your answer' };

  function dialog() {
    let d = $('#ea-dialog');
    if (!d) {
      d = document.createElement('dialog');
      d.id = 'ea-dialog'; d.className = 'dlg ea-dlg'; d.setAttribute('aria-labelledby', 'ea-title');
      document.body.append(d);
    }
    return d;
  }

  const answerText = a => (a == null || a === '' ? '—' : typeof a === 'object' ? `$${Number(a.amount).toLocaleString('en-US')} per ${a.unit}` : a === 'yes' ? 'Yes' : a === 'no' ? 'No' : a);
  CJB.answerText = answerText;

  async function easyApply(jobId, { onDone } = {}) {
    const d = dialog();
    d.innerHTML = '<p class="loading">Loading your profile...</p>';
    d.showModal();
    let job, me, prof;
    try {
      [{ job }, me, { profile: prof }] = await Promise.all([api.get(`/api/jobs/${encodeURIComponent(jobId)}`), CJB.me(), api.get('/api/caregiver/profile')]);
    } catch (err) { d.innerHTML = html`<p class="note">${err.message}</p><div class="dlg-actions"><button type="button" class="btn line" data-x>Close</button></div>`; $('[data-x]', d).onclick = () => d.close(); return; }
    const questions = job.questions || [];
    const steps = questions.length ? [0, 1, 2] : [0, 2];
    const state = { step: 0, resume: '', coverNote: '', answers: {} };
    const resumes = () => (prof.documents || []).filter(x => x.kind === 'resume');
    state.resume = resumes()[0]?.id || (prof.resumeUrl ? 'link' : '');

    const head = () => html`<div class="ea-head"><p class="eyebrow">⚡ Easy Apply</p><h2 id="ea-title">${job.title}</h2><p class="sub">${job.employer?.name || ''}${job.location ? ` · ${job.location.city}, ${job.location.state}` : ''}</p>
      <ol class="ea-steps">${steps.map((s, i) => raw(html`<li class="${s === state.step ? 'on' : steps.indexOf(state.step) > i ? 'done' : ''}">${i + 1}. ${STEP_NAMES[s]}</li>`))}</ol></div>`;
    const loc = prof.location ? `${prof.location.city}, ${prof.location.state} ${prof.location.zip}` : 'No ZIP code yet';
    const detailsList = () => html`<dl class="ea-facts">
      <div><dt>Name</dt><dd>${me.firstName} ${me.lastName}</dd></div><div><dt>Email</dt><dd>${me.email}</dd></div>
      <div><dt>Phone</dt><dd>${me.phone || '—'}</dd></div><div><dt>Location</dt><dd>${loc}</dd></div>
      <div><dt>Experience</dt><dd>${prof.experienceYears ? `${prof.experienceYears} years` : 'Not added'}${prof.employment?.length ? ` · ${prof.employment.length} past jobs` : ''}</dd></div>
      <div><dt>Education</dt><dd>${prof.education || 'Not added'}</dd></div>
      <div class="wide"><dt>Skills</dt><dd>${prof.skills?.length ? prof.skills.join(', ') : 'Not added'}</dd></div></dl>`;
    const resumeLabel = () => (state.resume === 'link' ? 'Your resume link' : state.resume ? (resumes().find(r => r.id === state.resume)?.name || 'Resume') : 'No resume attached');

    function render() {
      let body = '', actions = '';
      if (state.step === 0) {
        body = html`<h3>Your details <small class="muted">from your profile</small></h3>${raw(detailsList())}
          <p class="hint">Something wrong or missing? <a href="/dashboard#profile" target="_blank" rel="noopener">Edit your profile</a> (opens in a new tab), then <button type="button" class="linkish" data-reload>refresh these details</button>.</p>
          <fieldset class="ea-resume"><legend class="lab">Resume to send</legend>
            ${resumes().map(r => raw(html`<label class="check"><input type="radio" name="resume" value="${r.id}" ${state.resume === r.id ? raw('checked') : ''}> ${r.name} <small class="muted">(${date(r.createdAt)})</small></label>`))}
            ${prof.resumeUrl ? raw(html`<label class="check"><input type="radio" name="resume" value="link" ${state.resume === 'link' ? raw('checked') : ''}> My resume link</label>`) : ''}
            <label class="check"><input type="radio" name="resume" value="" ${!state.resume ? raw('checked') : ''}> Don't attach a resume</label>
            <label class="btn line sm ea-upload">Upload a PDF resume<input type="file" accept="application/pdf" hidden data-upload></label>
            <p class="hint">A copy is saved with your application, so the employer gets this exact file.</p></fieldset>
          <label class="lab" for="ea-cover">A short note to the employer <span class="opt">(optional)</span></label>
          <textarea class="field" id="ea-cover" name="coverNote" rows="4" maxlength="3000">${state.coverNote}</textarea>`;
        actions = html`<button type="button" class="btn line" data-x>Cancel</button><button type="button" class="btn main" data-next>Continue</button>`;
      } else if (state.step === 1) {
        body = html`<h3>Questions from the employer</h3><p class="hint">Questions marked * must be answered.</p>${questions.map(q => raw(questionField(q)))}`;
        actions = html`<button type="button" class="btn line" data-back>Back</button><button type="button" class="btn main" data-next>Review</button>`;
      } else {
        body = html`<h3>Review your application</h3>
          <section class="ea-review"><div class="rhead"><h4>Your details</h4><button type="button" class="linkish" data-go="0">Edit</button></div>${raw(detailsList())}
            <p><b>Resume:</b> ${resumeLabel()}</p>${state.coverNote ? raw(html`<p><b>Note:</b> ${state.coverNote}</p>`) : ''}</section>
          ${questions.length ? raw(html`<section class="ea-review"><div class="rhead"><h4>Your answers</h4><button type="button" class="linkish" data-go="1">Edit</button></div>
            <dl class="ea-facts">${questions.map(q => raw(html`<div class="wide"><dt>${q.question}</dt><dd>${answerText(state.answers[q.id])}</dd></div>`))}</dl></section>`) : ''}
          <p class="fine">The employer sees the details above, your answers and your resume. Your street address is never shared.</p>`;
        actions = html`<button type="button" class="btn line" data-back>Back</button><button type="button" class="btn main" data-submit>Submit application</button>`;
      }
      d.innerHTML = html`<form novalidate class="ea-form">${raw(head())}<div class="ea-body">${raw(body)}</div><div class="dlg-actions">${raw(actions)}</div></form>`;
      wire();
    }

    function questionField(q) {
      const id = `q${q.id}`, v = state.answers[q.id];
      const label = html`<label class="lab" for="ea-${id}">${q.question}${q.required ? ' *' : raw(' <span class="opt">(optional)</span>')}</label>`;
      const radios = opts => html`<div class="ea-choices" role="radiogroup" aria-label="${q.question}" id="ea-${id}">${opts.map(([val, l]) => raw(html`<label class="pick-chip"><input type="radio" name="${id}" value="${val}" ${v === val ? raw('checked') : ''}><span>${l}</span></label>`))}</div>`;
      let input;
      if (q.kind === 'yes_no' || q.kind === 'work_authorization') input = radios([['yes', 'Yes'], ['no', 'No']]);
      else if (q.kind === 'choice') input = radios(q.options.map(o => [o, o]));
      else if (q.kind === 'salary') input = html`<div class="ea-salary" id="ea-${id}"><span>$</span><input class="field" type="number" min="1" step="0.5" name="${id}-amount" value="${v?.amount ?? ''}" aria-label="Amount">
          <select class="field" name="${id}-unit" aria-label="Per"><option value="hour" ${v?.unit !== 'year' ? raw('selected') : ''}>per hour</option><option value="year" ${v?.unit === 'year' ? raw('selected') : ''}>per year</option></select></div>`;
      else if (q.kind === 'availability') input = html`<input class="field" id="ea-${id}" name="${id}" maxlength="300" value="${v ?? ''}" placeholder="e.g. Weekdays after 3pm, can start Feb 1">`;
      else input = html`<textarea class="field" id="ea-${id}" name="${id}" rows="3" maxlength="1000">${v ?? ''}</textarea>`;
      return html`<div class="fieldwrap ea-q" data-q="${id}">${raw(label)}<p class="hint">${KIND_HINT[q.kind]}</p>${raw(input)}</div>`;
    }

    function collect() {
      const f = $('form', d);
      if (state.step === 0) {
        state.coverNote = f.elements.coverNote.value.trim();
        state.resume = $('input[name=resume]:checked', f)?.value || '';
      } else if (state.step === 1) {
        for (const q of questions) {
          const id = `q${q.id}`;
          if (q.kind === 'salary') {
            const amount = Number(f.elements[`${id}-amount`].value);
            state.answers[q.id] = amount > 0 ? { amount, unit: f.elements[`${id}-unit`].value } : null;
          } else if (['yes_no', 'work_authorization', 'choice'].includes(q.kind)) state.answers[q.id] = $(`input[name="${id}"]:checked`, f)?.value || null;
          else state.answers[q.id] = f.elements[id].value.trim() || null;
        }
      }
    }
    /** Required questions are checked here too, so the candidate sees the problem before the review step. */
    function checkQuestions() {
      const fields = {};
      for (const q of questions) if (q.required && (state.answers[q.id] == null || state.answers[q.id] === '')) fields[`q${q.id}`] = 'Answer this question.';
      if (Object.keys(fields).length) { showQuestionErrors(fields); return false; }
      return true;
    }
    function showQuestionErrors(fields) {
      $$('.ea-q .err', d).forEach(e => e.remove());
      let first;
      for (const [k, msg] of Object.entries(fields)) {
        const box = $(`[data-q="${k}"]`, d);
        if (!box) continue;
        box.insertAdjacentHTML('beforeend', html`<p class="err" role="alert">${msg}</p>`);
        first ??= box;
      }
      first?.scrollIntoView({ block: 'center' });
    }
    const goTo = s => { state.step = s; render(); $('.ea-body', d).scrollTop = 0; };
    const next = () => { const i = steps.indexOf(state.step); goTo(steps[i + 1]); };
    const back = () => { collect(); const i = steps.indexOf(state.step); goTo(steps[i - 1]); };

    function wire() {
      $('[data-x]', d)?.addEventListener('click', () => d.close());
      $('[data-back]', d)?.addEventListener('click', back);
      $$('[data-go]', d).forEach(b => b.addEventListener('click', () => goTo(Number(b.dataset.go))));
      $('[data-next]', d)?.addEventListener('click', () => { collect(); if (state.step === 1 && !checkQuestions()) return; next(); });
      $('[data-reload]', d)?.addEventListener('click', async () => { collect(); [me, { profile: prof }] = await Promise.all([api.get('/api/auth/me').then(r => r.user), api.get('/api/caregiver/profile')]); render(); toast('Details refreshed.'); });
      $('[data-upload]', d)?.addEventListener('change', async e => {
        const file = e.target.files[0]; if (!file) return;
        collect();
        try {
          const r = await api.upload('/api/caregiver/documents?kind=resume', file);
          prof = (await api.get('/api/caregiver/profile')).profile;
          state.resume = r.document.id; render(); toast('Resume uploaded.');
        } catch (err) { toast(err.message); }
      });
      $('[data-submit]', d)?.addEventListener('click', e => busy(e.currentTarget, async () => {
        try {
          const r = await api.post(`/api/jobs/${encodeURIComponent(jobId)}/apply`, {
            coverNote: state.coverNote || undefined,
            resumeFileId: state.resume && state.resume !== 'link' ? state.resume : undefined,
            useResumeLink: state.resume === 'link' || undefined,
            answers: questions.map(q => ({ questionId: q.id, answer: state.answers[q.id] ?? null })),
          });
          done(r.application);
        } catch (err) {
          if (err.fields && Object.keys(err.fields).some(k => /^q\d+$/.test(k))) { goTo(1); showQuestionErrors(err.fields); }
          else showErrors($('form', d), err);
          toast(err.message);
        }
      }, 'Sending...'));
    }

    function done(app) {
      d.innerHTML = html`<div class="ea-done"><div class="ea-tick" aria-hidden="true">✓</div><h2>Application sent</h2>
        <p>${job.employer?.name || 'The employer'} has your application for <b>${job.title}</b>.</p>
        <p class="ea-ref">Application number <b>${app.reference}</b> · ${date(app.createdAt)}</p>
        <p class="hint">We sent you a confirmation. You'll be told when the employer reviews it or invites you to an interview.</p>
        <div class="dlg-actions"><button type="button" class="btn line" data-x>Close</button><a class="btn main" href="/dashboard#applications?id=${app.id}">Track this application</a></div></div>`;
      $('[data-x]', d).onclick = () => d.close();
      onDone?.(app);
    }
    render();
  }

  CJB.easyApply = easyApply;
})();
