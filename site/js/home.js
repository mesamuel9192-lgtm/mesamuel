// Home page: live figures and the newest jobs posted here by businesses (GET /api/public/home). Hidden if it fails.
(async () => {
  const { html, raw } = CJB;
  const box = document.getElementById('live-home');
  if (!box) return;
  let d;
  try { d = await (await fetch('/api/public/home', { credentials: 'same-origin' })).json(); } catch { return; }
  if (!d?.totals) return;
  const n = x => Number(x || 0).toLocaleString('en-US');
  const money = v => `$${Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  const pay = p => (!p ? 'Pay: ask the employer' : `${p.min != null ? money(p.min) : ''}${p.min != null && p.max != null && p.max !== p.min ? '–' : ''}${p.max != null && p.max !== p.min ? money(p.max) : ''}/${p.unit === 'year' ? 'yr' : 'hr'}`);
  const ago = t => { const h = Math.round((Date.now() - new Date(t)) / 3600000); return h < 1 ? 'Just posted' : h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`; };
  box.innerHTML = html`<div class="wrap">
    <div class="lh-stats">
      <div><b>${n(d.totals.openJobs)}</b><span>Open jobs right now</span></div>
      <div><b>${n(d.totals.cities)}</b><span>Cities with open jobs</span></div>
      <div><b>${n(d.totals.businesses)}</b><span>${d.totals.businesses === 1 ? 'Business hiring' : 'Businesses hiring'} on SkiledJob</span></div>
      <div><b>Free</b><span>To search, apply and post jobs</span></div>
    </div>
    ${d.latest.length ? raw(html`<div class="lh-head"><div><p class="eyebrow">Posted on SkiledJob</p><h2>Latest jobs</h2></div><a class="btn line" href="/search?type=jobs&amp;special=1&amp;source=employer">See all jobs</a></div>
      <div class="lh-jobs">${d.latest.map(j => raw(html`<a class="lh-job" href="/job?id=${j.id}"><span class="lh-logo" aria-hidden="true">${(j.employer || '?').trim()[0].toUpperCase()}</span>
        <span class="lh-body"><b>${j.title}</b><small>${j.employer} · ${j.city ? `${j.city}, ${j.state}` : ''}</small><span class="lh-meta"><span class="kind-badge easy">⚡ Easy Apply</span>${j.category ? raw(html`<span class="lh-cat">${j.category}</span>`) : ''}</span></span>
        <span class="lh-right"><b>${pay(j.pay)}</b><small>${ago(j.postedAt)}</small></span></a>`))}</div>`) : ''}
    ${d.categories.length ? raw(html`<div class="lh-head"><div><p class="eyebrow">Open now</p><h2>Jobs by category</h2></div></div>
      <div class="lh-cats">${d.categories.map(c => raw(html`<a href="/search?type=jobs&amp;special=1&amp;jobCategory=${c.slug}"><span>${c.name}</span><b>${n(c.openJobs)}</b></a>`))}</div>`) : ''}
    ${d.employers.length >= 3 ? raw(html`<div class="lh-head"><div><p class="eyebrow">Hiring here</p><h2>Businesses hiring on SkiledJob</h2></div><a class="btn line" href="/register">Post a job free</a></div>
      <div class="lh-emps">${d.employers.map(e => raw(html`<div class="lh-emp"><span class="lh-logo" aria-hidden="true">${e.name.trim()[0].toUpperCase()}</span><span><b>${e.name}${e.verified ? raw(' <span class="tick">Verified</span>') : ''}</b><small>${e.openJobs} open ${e.openJobs === 1 ? 'job' : 'jobs'}${e.city ? ` · ${e.city}, ${e.state}` : ''}</small></span></div>`))}</div>`) : ''}
    <div class="lh-cand"><div><h2>Hiring? Find candidates near you</h2><p>Post a job for free, see matching job seekers on a map, invite them to apply and set up interviews from your dashboard.</p></div>
      <div class="lh-cand-actions"><a class="btn sun" href="/signup?role=employer">Post a job free</a><a class="btn line" href="/search?type=caregivers">Find candidates</a></div></div>
  </div>`;
  box.hidden = false;
})();
