/* Motion for every page of the site.
 * - Headings, text, cards, photos and list items fade in (0.3 s) just before they scroll into view. Content loaded
 *   later is picked up too. Cards inside sideways rows (job categories) and job-type chips are never faded, so they
 *   cannot stay invisible.
 * - Added by script only: without it, everything is simply visible.
 * - Account pages (dashboards) only get a soft page entrance, so lists that redraw often do not flicker.
 * - Nothing moves for visitors who ask their device for less motion. */
(() => {
  const html = document.documentElement;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  html.classList.add('motion');
  if (document.body?.classList.contains('acct') || !('IntersectionObserver' in window)) return;

  const SEL = [
    'main h1', 'main h2', 'main .eyebrow', 'main .kicker', 'main .lede', 'main .sec-lede', 'main .join-sub',
    '.ft', '.read', '.cat', '.side-card', '.acct-opt', '.card', '.ab-card', '.ab-val', '.rcard', '.tile', '.biz',
    '.job .box', '.trust-text', '.wk-text', '.drive-head', '.reads-head > a',
    '.steps li', '.ab-steps li', '.ab-list li', '.trust-list li', '.ticks li',
    '.wk-photos img', '.ab-photo', '.section-img', '.pagehead-photo', '.ab-hero-photo',
    '.faq details', '.photo-strip > *', '.doc > section', '.doc h2', '.toc', 'footer .foot > div', 'footer .foot-cols > div',
  ].join(',');
  const SKIP = '.top, dialog, [hidden], .hero-bg, .gear, .drop, .hero2';

  const io = new IntersectionObserver(entries => entries.forEach(e => {
    if (!e.isIntersecting) return;
    e.target.classList.add('in');
    io.unobserve(e.target);
  }), { rootMargin: '0px 0px 12% 0px', threshold: 0 });

  const mark = el => {
    if (el.classList.contains('rv') || el.closest(SKIP)) return;
    // a parent that is already being revealed carries its children with it
    if (el.parentElement?.closest('.rv:not(.in)')) return;
    el.classList.add('rv');
    io.observe(el);
  };
  const scan = root => {
    if (root.matches?.(SEL)) mark(root);
    root.querySelectorAll?.(SEL).forEach(mark);
  };
  const start = () => {
    scan(document);
    new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => { if (n.nodeType === 1) scan(n); })))
      .observe(document.querySelector('main') || document.body, { childList: true, subtree: true });
  };
  // Printing, or saving the page, shows everything.
  addEventListener('beforeprint', () => document.querySelectorAll('.rv').forEach(el => el.classList.add('in')));
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', start) : start();
})();
