// Sign-up, verification, login and password reset pages.
(() => {
  const { $, api, onSubmit, setMe, me, html, raw, toast, busy, ApiError } = CJB;
  const params = new URLSearchParams(location.search);
  const safeNext = n => (n && /^[a-z0-9_-]+\.html([?#][\w\-=&#.%]*)?$/i.test(n) ? n : null);

  // ---------- Sign up ----------
  const signup = $('#signup-form');
  if (signup) {
    // Answers from the "find care" / "find jobs" questions, if the visitor came from there.
    let onboarding = {};
    try { onboarding = JSON.parse(sessionStorage.getItem('cjb_onboarding') || '{}'); } catch { /* none */ }
    const role = params.get('role') || onboarding.role;
    // The role is chosen in the join steps (register.html); without it, go back there.
    if (!['caregiver', 'employer'].includes(role)) { location.replace('register.html'); return; }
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
        ? "After you verify your email and phone, you'll post your dishwasher shifts."
        : "After you verify your email and phone, you'll add your times, ZIP code and start date to get matched with dishwashing jobs.";
    }
    if (onboarding.zip || onboarding.careType) {
      $('#onboarding-note').textContent = `We'll use your answers${onboarding.zip ? ` (ZIP ${onboarding.zip})` : ''} to set up your account.`;
    }
    // Job types: what a job seeker is looking for, or what an employer will post. At least one is required.
    $('#job-types-legend').textContent = role === 'employer' ? 'What jobs do you need to fill?' : 'Which jobs are you looking for?';
    const heard = $('#heardFrom'), heardOther = $('#heard-other');
    heard.addEventListener('change', () => { heardOther.hidden = heard.value !== 'other'; });
    const chip = (name, value, label, on) => html`<label class="pick-chip"><input type="checkbox" name="${name}" value="${value}" ${on ? raw('checked') : ''}><span>${label}</span></label>`;
    api.get('/api/job-categories').catch(() => ({ results: [] })).then(({ results = [] }) => {
      const pre = onboarding.careType;
      $('#job-types-body').innerHTML = html`<p class="jt-head">Care Jobs</p><div class="jt-group">${Object.entries(CJB.CATEGORY).filter(([k]) => k !== 'dishwashing')
        .map(([k, l]) => raw(chip('careTypes', k, l, pre === k)))}</div>
        <p class="jt-head">Special Jobs</p><div class="jt-group">${results.map(c => raw(chip('jobCategories', c.slug, c.name, pre === 'dishwashing' && c.slug === 'restaurant-food-service')))}</div>`;
    });
    onSubmit(signup, async f => {
      const v = Object.fromEntries(new FormData(f));
      const res = await api.post('/api/auth/register', {
        // Use the role chosen in the join steps, not the hidden field: browsers can restore that field to an empty value.
        role, firstName: v.firstName, lastName: v.lastName, email: v.email, phone: v.phone, password: v.password,
        preferredContact: v.preferredContact, bestTimeToContact: v.bestTimeToContact || undefined, additionalContact: v.additionalContact || undefined,
        heardFrom: v.heardFrom || undefined, heardFromOther: v.heardFrom === 'other' ? (v.heardFromOther || undefined) : undefined,
        onboarding: { careType: onboarding.careType || undefined, zip: onboarding.zip || undefined, ...(dish && role === 'employer' ? { orgType: 'business' } : {}),
          careTypes: [...f.querySelectorAll('input[name=careTypes]:checked')].map(x => x.value),
          jobCategories: [...f.querySelectorAll('input[name=jobCategories]:checked')].map(x => x.value) },
      });
      setMe(res.user);
      sessionStorage.removeItem('cjb_onboarding');
      location.href = dish ? 'verify.html?new=1&go=dish' : 'verify.html?new=1';
    });
  }

  // ---------- Verify email and phone ----------
  const verify = $('#verify');
  if (verify) (async () => {
    const u = await CJB.requireUser();
    const render = user => {
      $('#email-target').textContent = user.email;
      $('#phone-target').textContent = user.phone;
      $('#email-box').classList.toggle('done', user.emailVerified);
      $('#phone-box').classList.toggle('done', user.phoneVerified);
      $('#email-form').hidden = user.emailVerified;
      $('#phone-form').hidden = user.phoneVerified;
      $('#email-ok').hidden = !user.emailVerified;
      $('#phone-ok').hidden = !user.phoneVerified;
      $('#verify-done').hidden = !(user.emailVerified && user.phoneVerified);
    };
    render(u);
    for (const kind of ['email', 'phone']) {
      onSubmit($(`#${kind}-form`), async f => {
        const res = await api.post(`/api/auth/verify/${kind}`, { code: f.elements.code.value.trim() });
        setMe(res.user); render(res.user);
        toast(kind === 'email' ? 'Email verified.' : 'Phone number verified.');
        if (res.user.emailVerified && res.user.phoneVerified) $('#verify-done a').focus();
      });
      $(`#${kind}-resend`).addEventListener('click', e => busy(e.currentTarget, async () => {
        try { await api.post(`/api/auth/verify/${kind}/send`); toast('A new code is on its way.'); } catch (err) { toast(err.message); }
      }, 'Sending...'));
    }
    const go = params.get('go') === 'dish' ? 'dashboard.html#dish' : null;
    $('#verify-done a').href = go || (params.get('new') ? 'dashboard.html#profile' : 'dashboard.html');
    if (go) document.querySelectorAll('a[href="dashboard.html"]').forEach(a => (a.href = go));
  })();

  // ---------- Log in ----------
  const login = $('#login-form');
  if (login) {
    me().then(u => { if (u) location.replace(safeNext(params.get('next')) || 'dashboard.html'); });
    onSubmit(login, async f => {
      const res = await api.post('/api/auth/login', { email: f.elements.email.value, password: f.elements.password.value });
      setMe(res.user);
      location.href = safeNext(params.get('next')) || 'dashboard.html';
    });
  }

  // ---------- Password reset ----------
  const forgot = $('#forgot-form'), reset = $('#reset-form');
  if (forgot) {
    onSubmit(forgot, async f => {
      await api.post('/api/auth/password/forgot', { email: f.elements.email.value });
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
