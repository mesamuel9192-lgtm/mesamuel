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
// A quiet network of dots and lines behind the company site (the "tech" look). Off for people who ask for less motion.
(() => {
  if (!document.body.classList.contains('co-site') || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const c = document.createElement('canvas');
  c.className = 'co-net'; c.setAttribute('aria-hidden', 'true');
  document.body.prepend(c);
  const ctx = c.getContext('2d');
  let w, h, dpr, pts = [], raf = 0;
  const size = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = c.width = innerWidth * dpr; h = c.height = innerHeight * dpr;
    const n = Math.round(Math.min(70, Math.max(24, (innerWidth * innerHeight) / 26000)));
    pts = Array.from({ length: n }, () => ({ x: Math.random() * w, y: Math.random() * h, vx: (Math.random() - .5) * .25 * dpr, vy: (Math.random() - .5) * .25 * dpr }));
  };
  const LINK = 150;
  const draw = () => {
    ctx.clearRect(0, 0, w, h);
    const max = LINK * dpr;
    for (const p of pts) {
      p.x += p.vx; p.y += p.vy;
      if (p.x < 0 || p.x > w) p.vx *= -1;
      if (p.y < 0 || p.y > h) p.vy *= -1;
    }
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const a = pts[i], b = pts[j], d = Math.hypot(a.x - b.x, a.y - b.y);
        if (d < max) { ctx.strokeStyle = `rgba(30,91,216,${(1 - d / max) * .28})`; ctx.lineWidth = dpr * .8; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
      }
    }
    ctx.fillStyle = 'rgba(30,91,216,.55)';
    for (const p of pts) { ctx.beginPath(); ctx.arc(p.x, p.y, 1.6 * dpr, 0, Math.PI * 2); ctx.fill(); }
    raf = requestAnimationFrame(draw);
  };
  size(); draw();
  addEventListener('resize', () => { cancelAnimationFrame(raf); size(); draw(); });
  document.addEventListener('visibilitychange', () => { cancelAnimationFrame(raf); if (!document.hidden) draw(); });
})();
