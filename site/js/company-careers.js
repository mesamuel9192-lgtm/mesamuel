// Company site Careers page: one job's details and its "Apply for this job" form (careers?job=<id>).
// People apply here without a SkiledJob account. The form goes to POST /api/company/careers/apply and the SkiledJob team
// reads it in Admin → Applications at SkiledJob. "Autofill from resume" reads the PDF on the server and only fills in
// what the resume clearly says; nothing is saved until the person sends the form.
(() => {
  const id = new URLSearchParams(location.search).get('job');
  const view = document.getElementById('co-jobview');
  if (!id || !view) return;
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const MAX = 4 * 1024 * 1024;
  const TYPE = { full_time: 'Full-time', part_time: 'Part-time', occasional: 'Occasional', live_in: 'Live-in', temporary: 'Temporary' };
  const WHERE = { remote: 'Remote', hybrid: 'Hybrid', onsite: 'On site' };
  const money = n => '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: Number(n) % 1 ? 2 : 0 });
  const pay = p => {
    if (!p || (p.min == null && p.max == null)) return '';
    const range = p.min != null && p.max != null && p.min !== p.max ? `${money(p.min)}–${money(p.max)}` : money(p.min ?? p.max);
    return range + ({ hour: ' an hour', year: ' a year' }[p.unit] || '');
  };

  // The description as the team wrote it: blank lines split sections; a short first line without a full stop is a
  // section heading, and the lines under it are a list.
  const looksLikeHeading = l => l.length <= 60 && !/[.:;,]$/.test(l);
  const describe = text => String(text || '').split(/\n\s*\n/).map(b => b.split('\n').map(l => l.trim()).filter(Boolean)).filter(b => b.length).map(lines => {
    if (lines.length === 1) return looksLikeHeading(lines[0]) && lines[0].split(' ').length <= 6 ? `<h3>${esc(lines[0])}</h3>` : `<p>${esc(lines[0])}</p>`;
    const [first, ...rest] = lines;
    if (looksLikeHeading(first)) return `<h3>${esc(first)}</h3><ul>${rest.map(l => `<li>${esc(l.replace(/^[•\-*]\s*/, ''))}</li>`).join('')}</ul>`;
    return lines.map(l => `<p>${esc(l)}</p>`).join('');
  }).join('');

  document.getElementById('jobs').hidden = true;
  document.getElementById('co-hero')?.setAttribute('hidden', '');
  view.hidden = false;
  fetch(`/api/company/jobs/${encodeURIComponent(id)}`, { headers: { Accept: 'application/json' } })
    .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then(({ job: j }) => render(j))
    .catch(e => {
      view.innerHTML = `<div class="wrap"><a class="co-back" href="careers#jobs">‹ All open jobs</a><div class="co-empty"><p><b>${e.message === '404' ? 'This job is no longer open.' : 'This job could not be loaded right now.'}</b> `
        + 'See our other open roles, or tell us about yourself on the Contact page.</p></div></div>';
    });

  function render(j) {
    document.title = `${j.title} | Careers at SkiledJob`;
    const bits = [j.location ? `${j.location.city}, ${j.location.state}` : '', WHERE[j.workArrangement] || '', TYPE[j.employmentType] || '', pay(j.pay)].filter(Boolean);
    view.innerHTML = `<div class="wrap co-jv">
      <a class="co-back" href="careers#jobs">‹ All open jobs</a>
      <header class="co-jv-head"><p class="ab-eyebrow">Jobs at SkiledJob</p><h2>${esc(j.title)}</h2><p class="co-jv-meta">${bits.map(esc).join(' · ')}</p>
        <a class="btn main" href="#apply">Apply for this job</a></header>
      <article class="co-jd">${describe(j.description)}</article>
      <form class="co-form co-apply" id="apply" novalidate>
        <h2>Apply for this job</h2>
        <div class="co-auto"><div><b>Autofill from resume</b><p>Upload your resume here to fill in the fields below. Check them before you send.</p></div>
          <label class="btn line co-auto-btn">Upload file<input type="file" accept="application/pdf,.pdf" id="ap-auto" hidden></label></div>
        <p class="co-auto-msg" id="ap-auto-msg" role="status" hidden></p>
        <div class="co-row"><div class="co-f"><label for="ap-first">First name <span class="co-req" aria-hidden="true">*</span></label><input id="ap-first" name="firstName" autocomplete="given-name" maxlength="60" required></div>
          <div class="co-f"><label for="ap-last">Last name <span class="co-req" aria-hidden="true">*</span></label><input id="ap-last" name="lastName" autocomplete="family-name" maxlength="60" required></div></div>
        <div class="co-f"><label for="ap-email">Email <span class="co-req" aria-hidden="true">*</span></label><input id="ap-email" name="email" type="email" autocomplete="email" maxlength="254" required></div>
        <div class="co-f"><label for="ap-file">Resume <span class="co-opt">Optional</span></label>
          <label class="co-drop" id="ap-drop"><input type="file" id="ap-file" accept="application/pdf,.pdf" class="co-drop-in">
            <span class="co-drop-t" id="ap-drop-t"><b>Drag and drop</b> or click to upload</span><span class="co-hint">PDF, 4 MB maximum</span></label></div>
        <div class="co-f"><label for="ap-li">LinkedIn profile URL <span class="co-opt">Optional</span></label><input id="ap-li" name="linkedinUrl" type="url" inputmode="url" placeholder="https://www.linkedin.com/in/your-profile" maxlength="300"></div>
        <div class="co-f"><label for="ap-phone">Phone number <span class="co-opt">Optional</span></label><input id="ap-phone" name="phone" type="tel" autocomplete="tel" maxlength="40"></div>
        <div class="co-hp" aria-hidden="true"><label for="ap-web">Website</label><input id="ap-web" name="website" tabindex="-1" autocomplete="off"></div>
        <p class="co-err" role="alert" hidden></p>
        <button class="btn main co-send">Submit application</button>
        <p class="co-fine">We use your details only to consider you for this job. See our <a href="https://skiledjob.com/privacy">Privacy policy</a>.</p>
      </form>
      <div class="co-done" id="ap-done" tabindex="-1" hidden><h2>Thank you for applying</h2><p>We received your application for <b>${esc(j.title)}</b>. Our team reads every application and will email you if there is a fit.</p><p><a class="btn line" href="careers#jobs">See other open jobs</a></p></div>
    </div>`;
    wire(j);
  }

  function wire(j) {
    const form = document.getElementById('apply');
    const f = form.elements;
    const err = form.querySelector('.co-err');
    const fileIn = document.getElementById('ap-file'), drop = document.getElementById('ap-drop'), dropT = document.getElementById('ap-drop-t');
    let resume = null;
    const showErr = (msg, field) => {
      err.textContent = msg; err.hidden = false;
      form.querySelectorAll('[aria-invalid]').forEach(x => x.removeAttribute('aria-invalid'));
      if (field) { field.setAttribute('aria-invalid', 'true'); field.focus(); } else err.scrollIntoView({ block: 'center' });
    };
    const isPdf = file => /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
    const setResume = file => {
      err.hidden = true;
      if (!file) return;
      if (!isPdf(file)) return showErr('Upload your resume as a PDF.');
      if (file.size > MAX) return showErr('Your resume must be 4 MB or smaller.');
      resume = file;
      dropT.innerHTML = `<b>${esc(file.name)}</b> <button type="button" class="co-drop-x">Remove</button>`;
      drop.classList.add('has');
    };
    fileIn.addEventListener('change', () => setResume(fileIn.files[0]));
    drop.addEventListener('click', e => {
      if (e.target.closest('.co-drop-x')) { e.preventDefault(); resume = null; fileIn.value = ''; drop.classList.remove('has'); dropT.innerHTML = '<b>Drag and drop</b> or click to upload'; }
    });
    ['dragenter', 'dragover'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove('over'); }));
    drop.addEventListener('drop', e => setResume(e.dataTransfer.files[0]));

    // Autofill: fills only empty fields, and keeps the file as the resume when none is chosen yet.
    const auto = document.getElementById('ap-auto'), msg = document.getElementById('ap-auto-msg');
    auto.addEventListener('change', async () => {
      const file = auto.files[0];
      auto.value = '';
      if (!file) return;
      if (!isPdf(file)) return showErr('Upload your resume as a PDF.');
      if (file.size > MAX) return showErr('Your resume must be 4 MB or smaller.');
      msg.hidden = false; msg.textContent = 'Reading your resume…';
      const body = new FormData(); body.append('resume', file);
      try {
        const r = await fetch('/api/company/careers/resume-read', { method: 'POST', body, headers: { Accept: 'application/json' } });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error((typeof d.error === 'string' ? d.error : d.error?.message) || 'We could not read this resume.');
        if (!resume) setResume(file);
        const names = { firstName: 'first name', lastName: 'last name', email: 'email', phone: 'phone number', linkedinUrl: 'LinkedIn profile' };
        const filled = Object.keys(names).filter(k => d.found?.[k] && !f[k].value.trim() && ((f[k].value = d.found[k]), true));
        msg.textContent = !d.readable ? 'We could not read text in this PDF (it may be a scanned picture). It is attached as your resume; please fill in the fields yourself.'
          : filled.length ? `Filled in your ${filled.map(k => names[k]).join(', ')}. Please check them.` : 'We attached your resume but found nothing new to fill in. Please fill in the fields yourself.';
      } catch (x) { msg.textContent = x.message; }
    });

    form.addEventListener('submit', async e => {
      e.preventDefault();
      err.hidden = true;
      const val = n => f[n].value.trim();
      if (!val('firstName')) return showErr('Enter your first name.', f.firstName);
      if (!val('lastName')) return showErr('Enter your last name.', f.lastName);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val('email'))) return showErr('Enter an email address, like name@example.com.', f.email);
      if (val('linkedinUrl')) {
        let li = null; try { li = new URL(val('linkedinUrl')); } catch { /* below */ }
        if (!li || li.protocol !== 'https:' || !/(^|\.)linkedin\.com$/i.test(li.hostname) || li.pathname.length < 2) return showErr('Enter your LinkedIn profile address, like https://www.linkedin.com/in/your-profile.', f.linkedinUrl);
      }
      const body = new FormData();
      body.append('jobId', j.id);
      for (const n of ['firstName', 'lastName', 'email', 'linkedinUrl', 'phone']) body.append(n, val(n));
      body.append('website', f.website.value);
      if (resume) body.append('resume', resume);
      const btn = form.querySelector('.co-send');
      btn.disabled = true; btn.textContent = 'Sending…';
      try {
        const r = await fetch('/api/company/careers/apply', { method: 'POST', body, headers: { Accept: 'application/json' } });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) {
          const [name, m] = Object.entries(d.fields && typeof d.fields === 'object' ? d.fields : {}).find(([, v]) => typeof v === 'string') || [];
          if (m) return showErr(m, f[name] instanceof Element ? f[name] : null);
          throw new Error((typeof d.error === 'string' ? d.error : d.error?.message) || "Your application couldn't be sent. Please try again.");
        }
        form.hidden = true;
        const done = document.getElementById('ap-done');
        done.hidden = false; done.focus();
      } catch (x) {
        showErr(x.message);
      } finally {
        btn.disabled = false; btn.textContent = 'Submit application';
      }
    });
  }
})();
