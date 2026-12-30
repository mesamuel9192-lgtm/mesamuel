// Sign-up, verification, login and password reset pages.
(() => {
  const { $, api, onSubmit, setMe, me, html, raw, toast, busy, ApiError } = CJB;
  const params = new URLSearchParams(location.search);
  const safeNext = n => (n && /^\/[a-z0-9_-]*([?#][\w\-=&#.%]*)?$/i.test(n) ? n : null);

  // ---------- Sign up ----------
  const signup = $('#signup-form');
  if (signup) {
    // Answers from the "find care" / "find jobs" questions, if the visitor came from there.
    let onboarding = {};
    try { onboarding = JSON.parse(sessionStorage.getItem('cjb_onboarding') || '{}'); } catch { /* none */ }
    const role = params.get('role') || onboarding.role;
    // The role is chosen in the join steps (/register); without it, go back there.
    if (!['caregiver', 'employer'].includes(role)) { location.replace('/register'); return; }
    // Came from a job's Easy Apply button: go back to that job once the account exists.
    if (safeNext(params.get('next'))) sessionStorage.setItem('cjb_after_signup', safeNext(params.get('next')));
    signup.elements.role.value = role;
    // The side photo matches the account being made.
    const side = $('.auth-photo img');
    if (side) side.src = params.get('type') === 'dishwashing' ? (role === 'employer' ? 'images/employer-kitchen.jpg' : 'images/kitchen-sink.jpg')
      : role === 'employer' ? 'images/employer-owner.jpg' : 'images/seeker-smile.jpg';
    if (!params.get('type')) $('h1').textContent = role === 'employer' ? 'Create your employer account' : 'Create your job seeker account';
    // Dishwasher accounts: a job seeker looking for dishwashing work, or a restaurant hiring dishwashers.
    const dish = params.get('type') === 'dishwashing';
    if (dish) {
      onboarding.careType = 'dishwashing';
      $('h1').textContent = role === 'employer' ? 'Create your restaurant account' : 'Create your dishwasher account';
      $('#onboarding-note').textContent = role === 'employer'
        ? "After you verify your email, you'll post your dishwasher shifts."
        : "After you verify your email, you'll add your times, ZIP code and start date to get matched with dishwashing jobs.";
    }
    if (onboarding.zip || onboarding.careType) {
      $('#onboarding-note').textContent = `We'll use your answers${onboarding.zip ? ` (ZIP ${onboarding.zip})` : ''} to set up your account.`;
    }
    if (role === 'caregiver' && CJB.refCode()) {
      const note = $('#onboarding-note');
      note.textContent = `${note.textContent ? `${note.textContent} ` : ''}You're joining with a friend's invitation.`.trim();
    }
    // Job types: what a job seeker is looking for, or what an employer will post. At least one is required.
    $('#job-types-legend').textContent = role === 'employer' ? 'What jobs do you need to fill?' : 'Which jobs are you looking for?';
    const heard = $('#heardFrom'), heardOther = $('#heard-other');
    const heardFriend = $('#heard-friend');
    if (CJB.refCode()) $('#ref').value = CJB.refCode();   // joined with a friend's invitation link
    heard.addEventListener('change', () => { heardOther.hidden = heard.value !== 'other'; heardFriend.hidden = heard.value !== 'friend'; });
    const chip = (name, value, label, on) => html`<label class="pick-chip"><input type="checkbox" name="${name}" value="${value}" ${on ? raw('checked') : ''}><span>${label}</span></label>`;
    api.get('/api/job-categories').catch(() => ({ results: [] })).then(({ results = [] }) => {
      const pre = onboarding.careType;
      // One list of job categories, with Care as one of them. Care opens an optional row of care types; with none
      // picked, every care type counts.
      const careOn = !!pre && pre !== 'dishwashing';
      $('#job-types-body').innerHTML = html`<div class="jt-group">${raw(chip('careAll', '1', 'Care (child, senior, adult or pet care, housekeeping, tutoring)', careOn))}${results.map(c => raw(chip('jobCategories', c.slug, c.name, (pre === 'dishwashing' && c.slug === 'restaurant-food-service') || params.get('cat') === c.slug)))}</div>
        <div class="jt-care" id="jt-care" ${careOn ? '' : raw('hidden')}><p class="jt-head">Which care work?</p><p class="hint">Optional. If you pick none, all care work counts.</p><div class="jt-group">${Object.entries(CJB.CATEGORY).filter(([k]) => k !== 'dishwashing')
        .map(([k, l]) => raw(chip('careTypes', k, l, pre === k)))}</div></div>`;
      const careAll = $('input[name=careAll]', signup), careBox = $('#jt-care');
      careAll.addEventListener('change', () => { careBox.hidden = !careAll.checked; if (!careAll.checked) careBox.querySelectorAll('input').forEach(i => { i.checked = false; }); });
    });
    // References (job seekers only, optional): up to 5 here, more later in the profile.
    const refBox = $('#refs'), refList = $('#ref-list'), refAdd = $('#ref-add');
    let refN = 0;
    const addRef = () => {
      const n = ++refN;
      refList.insertAdjacentHTML('beforeend', html`<div class="repeat ref-row"><p class="ref-no">Reference ${refList.children.length + 1}</p>
        <label for="r-name-${n}">Name</label><input class="field" id="r-name-${n}" name="r_name" maxlength="120" autocomplete="off">
        <p class="hint">An email address or a phone number is enough.</p>
        <div class="grid2"><div><label for="r-phone-${n}">Phone</label><input class="field" id="r-phone-${n}" name="r_phone" type="tel" autocomplete="off"></div>
        <div><label for="r-email-${n}">Email</label><input class="field" id="r-email-${n}" name="r_email" type="email" autocomplete="off"></div></div>
        <button type="button" class="linkish rm">Remove this reference</button></div>`);
      const row = refList.lastElementChild;
      $('.rm', row).addEventListener('click', () => {
        row.remove();
        [...refList.children].forEach((r, i) => { $('.ref-no', r).textContent = `Reference ${i + 1}`; });
        refAdd.hidden = false;
        if (!refList.children.length) addRef();
      });
      refAdd.hidden = refList.children.length >= 5;
    };
    // Job seekers: actively looking? If yes, out of work for the last 2 months? (private; Admin only)
    const jobSearch = $('#job-search'), unemployedQ = $('#unemployed-q');
    if (role === 'caregiver' && jobSearch) {
      jobSearch.hidden = false;
      signup.addEventListener('change', e => {
        const help = $('#free-help');
        // Out of work for 2 months: show the free help offer and the Contact us button.
        if (e.target.name === 'unemployed2Months') { if (help) help.hidden = e.target.value !== 'yes'; return; }
        if (e.target.name !== 'activelyLooking') return;
        unemployedQ.hidden = e.target.value !== 'yes';
        if (unemployedQ.hidden) { for (const x of signup.querySelectorAll('input[name=unemployed2Months]')) x.checked = false; if (help) help.hidden = true; }
      });
    }
    if (role === 'caregiver' && refBox) { refBox.hidden = false; addRef(); refAdd.addEventListener('click', () => { addRef(); $('input', refList.lastElementChild).focus(); }); }
    const references = () => role !== 'caregiver' ? undefined : [...refList.children].map(r => ({
      name: $('[name=r_name]', r).value.trim(),
      phone: $('[name=r_phone]', r).value.trim() || null, email: $('[name=r_email]', r).value.trim() || null,
    })).filter(x => x.name || x.phone || x.email);
    // Sign up with Google: the email (already verified by Google) and name are filled in; no password is needed.
    let viaGoogle = false;
    const gSlot = $('#g-slot'), gNote = $('#g-note');
    if (params.get('google') === '1') {
      api.get('/api/auth/google/pending').catch(() => ({ google: null })).then(({ google: g }) => {
        if (!g) { gNote.textContent = 'Your Google sign-up expired. Press "Continue with Google" again, or fill in the form.'; gNote.hidden = false; CJB.googleSlot(gSlot, `/api/auth/google/start?role=${role}`); return; }
        viaGoogle = true;
        const el = signup.elements;
        if (g.firstName && !el.firstName.value) el.firstName.value = g.firstName;
        if (g.lastName && !el.lastName.value) el.lastName.value = g.lastName;
        el.email.value = g.email; el.email.readOnly = true;
        for (const x of [el.password, $('label[for=password]'), $('#pw-hint')]) if (x) x.hidden = true;
        gNote.textContent = `Signing up with Google as ${g.email}. Your email is already verified, and you won't need a password.`;
        gNote.hidden = false;
      });
    } else {
      CJB.googleSlot(gSlot, `/api/auth/google/start?role=${role}`);
    }
    const signupHuman = CJB.humanCheck(signup);
    onSubmit(signup, async f => {
      const h = await signupHuman;
      const v = Object.fromEntries(new FormData(f));
      const refs = references();
      if (refs?.some(x => !x.name)) throw new ApiError(400, 'Enter a name for each reference, or remove the empty one.');
      const res = await api.post('/api/auth/register', {
        humanToken: h.token(),
        // Use the role chosen in the join steps, not the hidden field: browsers can restore that field to an empty value.
        role, firstName: v.firstName, lastName: v.lastName, email: v.email, phone: v.phone, password: viaGoogle ? undefined : v.password, google: viaGoogle || undefined,
        preferredContact: v.preferredContact, bestTimeToContact: v.bestTimeToContact || undefined, additionalContact: v.additionalContact || undefined,
        heardFrom: v.heardFrom || undefined, heardFromOther: v.heardFrom === 'other' ? (v.heardFromOther || undefined) : undefined,
        acceptedTerms: f.elements.acceptedTerms?.checked === true,
        ref: v.heardFrom === 'friend' ? (v.ref?.trim() || undefined) : (role === 'caregiver' ? (CJB.refCode() || undefined) : undefined),
        referrerName: v.heardFrom === 'friend' ? (v.referrerName?.trim() || undefined) : undefined,
        referrerLocation: v.heardFrom === 'friend' ? (v.referrerLocation?.trim() || undefined) : undefined,
        references: refs?.length ? refs : undefined,
        // Job seekers: the two Yes/No questions (private; Admin only). The second is asked only after Yes.
        activelyLooking: role !== 'caregiver' || !v.activelyLooking ? undefined : v.activelyLooking === 'yes',
        unemployed2Months: role !== 'caregiver' || v.activelyLooking !== 'yes' || !v.unemployed2Months ? undefined : v.unemployed2Months === 'yes',
        onboarding: { careType: onboarding.careType && (onboarding.careType === 'dishwashing' || f.querySelector('input[name=careAll]')?.checked) ? onboarding.careType : undefined, zip: onboarding.zip || undefined, ...(dish && role === 'employer' ? { orgType: 'business' } : {}),
          // Care ticked: the care types picked, or all of them when none is picked.
          careTypes: !f.querySelector('input[name=careAll]')?.checked ? [] : (() => { const picked = [...f.querySelectorAll('input[name=careTypes]:checked')].map(x => x.value); return picked.length ? picked : Object.keys(CJB.CATEGORY).filter(k => k !== 'dishwashing'); })(),
          jobCategories: [...f.querySelectorAll('input[name=jobCategories]:checked')].map(x => x.value) },
      }).catch(e => { h.reset(); throw e; });
      // No account yet: it is created only after the codes are entered.
      if (res.user) { setMe(res.user); sessionStorage.removeItem('cjb_onboarding'); location.href = dish ? '/verify?new=1&go=dish' : '/verify?new=1'; return; }
      location.href = dish ? '/verify?signup=1&go=dish' : '/verify?signup=1';
    });
  }

  // ---------- Verify email ----------
  const verify = $('#verify');
  if (verify && params.get('signup')) (async () => {
    // Sign-up waiting for its codes. The account is created when both codes are right.
    const go = params.get('go') === 'dish' ? '/dashboard#home' : (safeNext(sessionStorage.getItem('cjb_after_signup')) || '/dashboard#profile');
    $('h1').textContent = 'Enter your code to create your account';
    $('#verify .sub').textContent = 'Your account is created only after you enter the code from the QR code we emailed you: scan it with your phone\'s camera to see the 6-digit code. Codes work for 30 minutes. After 5 wrong codes the sign-up is cancelled, and an email with too many requests is blocked for 24 hours.';
    document.querySelectorAll('a[href="/dashboard"]').forEach(a => { if (a.closest('.fine')) a.closest('.fine').hidden = true; else { a.href = '/login'; a.textContent = 'Log in'; } });
    const startAgain = msg => {
      $('#email-box').hidden = true;
      $('#verify-done').hidden = false;
      $('#verify-done').innerHTML = html`<p class="err form-error">${msg}</p><a class="btn main" href="/register">Start again</a>`;
    };
    const render = p => {
      $('#email-target').textContent = p.email;
      for (const kind of ['email']) {
        const done = kind === 'email' ? p.emailVerified : p.phoneVerified;
        $(`#${kind}-box`).classList.toggle('done', done);
        $(`#${kind}-form`).hidden = done;
        $(`#${kind}-ok`).hidden = !done;
      }
    };
    let pending;
    try { ({ pending } = await api.get('/api/auth/register/pending')); } catch { pending = null; }
    if (!pending) return startAgain('This sign-up has expired or was cancelled. No account was made.');
    render(pending);
    for (const kind of ['email']) {
      const form = $(`#${kind}-form`);
      onSubmit(form, async f => {
        try {
          const res = await api.post('/api/auth/register/verify', { kind, code: f.elements.code.value.trim() });
          if (res.user) {
            setMe(res.user); sessionStorage.removeItem('cjb_onboarding'); sessionStorage.removeItem('cjb_after_signup');
            toast('Your account is ready.');
            location.href = go;
            return;
          }
          render(res.pending); f.reset();
          toast(kind === 'email' ? 'Email confirmed.' : 'Phone number confirmed.');
        } catch (err) {
          if (err instanceof ApiError && (err.status === 410 || err.body?.cancelled)) return startAgain(err.message);
          throw err;
        }
      });
      $(`#${kind}-resend`).addEventListener('click', e => busy(e.currentTarget, async () => {
        try { await api.post('/api/auth/register/resend', { kind }); toast('A new code is on its way.'); }
        catch (err) { if (err instanceof ApiError && err.status === 410) startAgain(err.message); else toast(err.message); }
      }, 'Sending...'));
    }
  })();
  else if (verify) (async () => {
    const u = await CJB.requireUser();
    const render = user => {
      $('#email-target').textContent = user.email;
      $('#email-box').classList.toggle('done', user.emailVerified);
      $('#email-form').hidden = user.emailVerified;
      $('#email-ok').hidden = !user.emailVerified;
      $('#verify-done').hidden = !user.verified;
    };
    render(u);
    for (const kind of ['email']) {
      onSubmit($(`#${kind}-form`), async f => {
        const res = await api.post(`/api/auth/verify/${kind}`, { code: f.elements.code.value.trim() });
        setMe(res.user); render(res.user);
        toast(kind === 'email' ? 'Email verified.' : 'Phone number verified.');
        if (res.user.verified) $('#verify-done a').focus();
      });
      $(`#${kind}-resend`).addEventListener('click', e => busy(e.currentTarget, async () => {
        try { await api.post(`/api/auth/verify/${kind}/send`); toast('A new code is on its way.'); } catch (err) { toast(err.message); }
      }, 'Sending...'));
    }
    const go = params.get('go') === 'dish' ? '/dashboard#home' : null;
    $('#verify-done a').href = go || (params.get('new') ? '/dashboard#profile' : '/dashboard');
    if (go) document.querySelectorAll('a[href="/dashboard"]').forEach(a => (a.href = go));
  })();

  // ---------- Log in ----------
  const login = $('#login-form');
  if (login) {
    me().then(u => { if (u) location.replace(safeNext(params.get('next')) || '/dashboard'); });
    // Sign in with Google (only shown when it is turned on). Google's answer comes back with an error message if it failed.
    CJB.googleSlot($('#g-slot'), `/api/auth/google/start${safeNext(params.get('next')) ? `?next=${encodeURIComponent(safeNext(params.get('next')))}` : ''}`);
    if (params.get('google_error')) CJB.showErrors(login, new ApiError(400, params.get('google_error').slice(0, 200)));
    const loginHuman = CJB.humanCheck(login);   // Cloudflare check, when a Super Admin has switched it on
    onSubmit(login, async f => {
      const h = await loginHuman;
      const res = await api.post('/api/auth/login', { email: f.elements.email.value, password: f.elements.password.value, humanToken: h.token() }).catch(e => { h.reset(); throw e; });
      setMe(res.user);
      location.href = safeNext(params.get('next')) || '/dashboard';
    });
  }

  // ---------- Password reset ----------
  const forgot = $('#forgot-form'), reset = $('#reset-form');
  if (forgot) {
    const forgotHuman = CJB.humanCheck(forgot);
    onSubmit(forgot, async f => {
      const h = await forgotHuman;
      await api.post('/api/auth/password/forgot', { email: f.elements.email.value, humanToken: h.token() }).catch(e => { h.reset(); throw e; });
      reset.elements.email.value = f.elements.email.value;
      forgot.hidden = true; reset.hidden = false;
      $('#reset-intro').textContent = `If an account uses ${f.elements.email.value}, we've emailed it a 6-digit code.`;
      reset.elements.code.focus();
    });
    onSubmit(reset, async f => {
      await api.post('/api/auth/password/reset', { email: f.elements.email.value, code: f.elements.code.value.trim(), password: f.elements.password.value });
      reset.hidden = true;
      $('#reset-done').hidden = false;
    });
  }
})();
