// The logo loader shown while a company page opens: hidden once the page has loaded (CSS hides it after 6 s anyway).
(() => {
  const boot = document.querySelector('.sj-boot');
  if (!boot) return;
  const hide = () => { boot.classList.add('done'); setTimeout(() => boot.remove(), 400); };
  if (document.readyState === 'complete') hide(); else window.addEventListener('load', hide, { once: true });
})();

// Company page: "Jobs at SkiledJob", the open jobs of the company's own employer account (chosen in Admin → Settings).
(() => {
  const box = document.getElementById('co-jobs');
  if (!box) return;
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const money = n => '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: Number(n) % 1 ? 2 : 0 });
  const UNIT = { hour: '/hour', day: '/day', week: '/week', month: '/month', year: '/year' };
  const pay = p => {
    if (!p || (p.min == null && p.max == null)) return '';
    const range = p.min != null && p.max != null && p.min !== p.max ? `${money(p.min)}–${money(p.max)}` : money(p.min ?? p.max);
    return range + (UNIT[p.unit] || '');
  };
  const TYPE = { full_time: 'Full-time', part_time: 'Part-time', occasional: 'Occasional', live_in: 'Live-in', temporary: 'Temporary' };
  const empty = '<div class="co-empty"><p><b>We have no open roles right now.</b> New jobs on our team will appear here as soon as we post them.</p></div>';
  fetch('/api/company/jobs', { headers: { Accept: 'application/json' } })
    .then(r => (r.ok ? r.json() : Promise.reject(new Error(r.status))))
    .then(({ jobs }) => {
      if (!jobs?.length) { box.innerHTML = empty; return; }
      box.innerHTML = '<ul class="co-job-list">' + jobs.map(j => {
        const where = j.workArrangement === 'remote' ? 'Remote' : [j.location ? `${j.location.city}, ${j.location.state}` : '', j.workArrangement === 'hybrid' ? 'Hybrid' : ''].filter(Boolean).join(' (') + (j.workArrangement === 'hybrid' && j.location ? ')' : '');
        const bits = [where, TYPE[j.employmentType] || '', pay(j.pay)].filter(Boolean);
        return `<li><a class="co-job" href="careers?job=${encodeURIComponent(j.id)}"><span class="co-job-t">${esc(j.title)}</span>`
          + `<span class="co-job-m">${bits.map(esc).join(' · ')}</span><span class="co-job-go" aria-hidden="true">View job ›</span></a></li>`;
      }).join('') + '</ul>';
    })
    .catch(() => { box.innerHTML = '<p class="muted">Open jobs could not be loaded right now. Please try again later.</p>'; });
})();
{ const y = document.getElementById('co-year'); if (y) y.textContent = String(new Date().getFullYear()); }

// Company home: live numbers from the job board (the same figures as skiledjob.com). Hidden if they cannot be loaded.
(() => {
  const box = document.getElementById('co-stats');
  if (!box) return;
  fetch('/api/public/home', { headers: { accept: 'application/json' } }).then(r => (r.ok ? r.json() : null)).then(d => {
    if (!d || !d.totals) return;
    const v = { openJobs: d.totals.openJobs, cities: d.totals.cities, categories: Array.isArray(d.categories) ? d.categories.length : null };
    let shown = 0;
    box.querySelectorAll('[data-stat]').forEach(el => {
      const n = v[el.dataset.stat];
      if (typeof n === 'number' && n > 0) { el.textContent = n.toLocaleString('en-US'); shown++; } else el.parentElement.hidden = true;
    });
    if (shown) box.hidden = false;
  }).catch(() => {});
})();
