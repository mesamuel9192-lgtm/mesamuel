// Dishwasher / dishwashing jobs page: open jobs near the visitor on a map, plus the ways in for job seekers
// and restaurants. The area comes from the visitor's ZIP, or a guess from their internet connection (never stored).
(async () => {
  const { $, api, html, raw, esc, pay, miles, date, makeMap, me, toast } = CJB;
  if (!(await CJB.memberGate('jobs'))) return;   // members only
  const form = $('#dw-form'), list = $('#dw-list'), count = $('#dw-count');
  const map = makeMap($('#dw-map'), { legend: false });
  const short = s => {
    if (s?.days) return CJB.availabilityText(s);
    const days = [['mon', 'Mon'], ['tue', 'Tue'], ['wed', 'Wed'], ['thu', 'Thu'], ['fri', 'Fri'], ['sat', 'Sat'], ['sun', 'Sun']];
    const on = days.filter(([k]) => s?.[k]?.length);
    if (!on.length) return 'Flexible shifts';
    const shifts = [...new Set(on.flatMap(([k]) => s[k]))];
    return `${on.map(([, l]) => l).join(', ')} · ${shifts.join('/')}`;
  };

  async function load(q) {
    count.textContent = 'Looking for dishwashing jobs...';
    try {
      // With a ZIP the external listings come in their own list below, so this list keeps to direct employer jobs.
      const p = new URLSearchParams({ ...q, category: 'dishwashing', pageSize: 20, ...(q.zip ? { source: 'employer' } : {}) });
      const [r, pts, web] = await Promise.all([api.get(`/api/jobs/nearby?${p}`), api.get(`/api/jobs/map?${p}`),
        q.zip ? api.get(`/api/external-jobs?${new URLSearchParams({ zip: q.zip, radius: q.radius })}`).catch(() => null) : null]);
      const nWeb = web?.results.length || 0;
      count.textContent = `${r.total} dishwashing ${r.total === 1 ? 'job' : 'jobs'} posted here${web?.configured ? ` and ${nWeb} from other job sites` : ''} within ${r.radius} miles of ${r.origin.label}`;
      list.innerHTML = r.results.length ? r.results.map(j => html`<article class="item dw-job" id="r-${j.id}">
          <div class="rhead"><h3><a href="/job?id=${j.id}">${j.title}</a></h3><span class="pay-tag">${pay(j.pay)}</span></div>
          <p class="meta"><a href="/job?id=${j.id}#employer">${j.employer.name}</a> · ${j.location ? `${j.location.city}, ${j.location.state}` : ''}${j.distanceMiles != null ? ` · ${miles(j.distanceMiles)}` : ''}</p>
          <p class="meta">${short(j.schedule)}${j.startDate ? ` · Starts ${date(j.startDate)}` : ''}</p>
          <a class="btn line sm" href="/job?id=${j.id}">View job</a> <a class="btn line sm" href="/job?id=${j.id}#employer">Restaurant info &amp; contact</a></article>`).join('')
        : html`<div class="empty"><p><b>No dishwashing jobs posted near here yet.</b></p><p>Restaurants can post one in a few minutes. Job seekers: set up your profile and we'll notify you when one fits.</p></div>`;
      list.insertAdjacentHTML('beforeend', CJB.webList(web));
      const webPts = (web?.results || []).map(CJB.webPoint);
      const popup = x => x.w ? CJB.webPopup(x.w) : `<div class="pop"><b>${esc(x.title)}</b><br>${esc(x.employer)}<br>${esc(pay(x.pay))}${x.distanceMiles != null ? ` · ${esc(miles(x.distanceMiles))}` : ''}<br><a href="/job?id=${esc(x.id)}">View job</a></div>`;
      const click = x => $(`#r-${CSS.escape(x.id)}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      const draw = (places = []) => map.show(r.origin, r.radius, [...pts.points, ...webPts, ...places.map(CJB.placePoint)], x => (x.place ? CJB.placePopup(x.place) : popup(x)), click);
      draw();
      // Restaurants nearby (Overture Maps open data): not job openings, places to ask about dishwasher work.
      $('#places')?.remove();
      list.insertAdjacentHTML('afterend', CJB.placesSection());
      CJB.watchRestaurants(q.zip, q.radius, draw);
    } catch (err) { count.textContent = err.message; }
  }

  form.addEventListener('submit', e => {
    e.preventDefault();
    const zip = form.elements.zip.value.trim();
    if (!/^\d{5}$/.test(zip)) { toast('Enter a 5-digit ZIP code.'); return; }
    load({ zip, radius: form.elements.radius.value });
  });

  // Start from the visitor's approximate area, if the host can tell it; otherwise wait for a ZIP code.
  const askedZip = new URLSearchParams(location.search).get('zip');
  if (askedZip && /^\d{5}$/.test(askedZip)) { form.elements.zip.value = askedZip; load({ zip: askedZip, radius: form.elements.radius.value }); }
  else fetch('/api/geo/ip', { credentials: 'same-origin' }).then(r => r.json()).catch(() => ({})).then(g => {
    if (g?.found) { form.elements.zip.value = g.zip; $('#dw-ip').textContent = `Showing ${g.city}, ${g.state}, your approximate area from your internet connection. Not right? Enter your ZIP code.`; load({ zip: g.zip, radius: form.elements.radius.value }); }
    else { count.textContent = 'Enter your ZIP code to see dishwashing jobs near you.'; map.show(null, 25, [], () => ''); }
  });

  // Signed-in people go straight to their dishwashing section.
  me().then(u => {
    if (!u) return;
    if (u.role === 'caregiver') { $('#dw-seeker-cta').href = '/dashboard#dish'; $('#dw-seeker-cta').textContent = 'See my dishwashing matches'; }
    if (u.role === 'employer') { $('#dw-hire-cta').href = '/dashboard#dish'; $('#dw-hire-cta').textContent = 'Post a dishwasher job'; }
  });
})();
