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
        const bits = [j.location ? `${j.location.city}, ${j.location.state}` : (j.remote ? 'Remote' : ''), TYPE[j.employmentType] || '', pay(j.pay)].filter(Boolean);
        return `<li><a class="co-job" href="https://skiledjob.com/job?id=${encodeURIComponent(j.id)}"><span class="co-job-t">${esc(j.title)}</span>`
          + `<span class="co-job-m">${bits.map(esc).join(' · ')}</span><span class="co-job-go" aria-hidden="true">View job ›</span></a></li>`;
      }).join('') + '</ul>';
    })
    .catch(() => { box.innerHTML = '<p class="muted">Open jobs could not be loaded right now. Please try again later.</p>'; });
})();
{ const y = document.getElementById('co-year'); if (y) y.textContent = String(new Date().getFullYear()); }
