// Guides page, "Job categories": each "See … jobs" link first opens the same window as a category card on the home
// page (photo, what the work is, common jobs, what employers look for) with a button to the live job search.
// The text comes from js/category-about.js, the name and search link from the card itself. Ctrl/middle click still
// opens the search directly (the link stays a normal link), and so does a category with no description.
(() => {
  const { $, html, raw } = CJB;
  const ABOUT = window.CJB_CATEGORY_ABOUT || {};
  /** The home page category photos (the same files js/categories.js uses for the cards). */
  const PHOTO = {
    'transportation-delivery': 'drive-taxi.webp', care: 'cat-care.webp',
    'restaurant-food-service': 'cat-restaurant.webp', 'cleaning-janitorial': 'cat-cleaning.webp',
    'warehouse-distribution': 'cat-warehouse.webp', 'retail-grocery': 'cat-retail.webp', 'hotel-hospitality': 'cat-hotel.webp',
    'general-labor-construction': 'cat-construction.webp', 'healthcare-support': 'cat-healthcare.webp',
    'childcare-education': 'cat-education.webp', 'agriculture-outdoor': 'cat-outdoor.webp', 'personal-community-services': 'cat-personal.webp',
    'manufacturing-production': 'cat-manufacturing.webp', 'security-building-services': 'cat-security.webp', 'office-administrative': 'cat-office.webp',
    'automotive-car-services': 'cat-automotive.webp', 'waste-recycling': 'cat-waste.webp',
    'professional-business-services': 'cat-professional.webp', 'recruitment-talent-acquisition': 'cat-recruitment.webp',
  };
  const box = $('.gcats'); if (!box) return;
  let dlg = null, from = null;

  function open(card, link) {
    const slug = card.id.replace(/^cat-/, ''), a = ABOUT[slug];
    if (!a) return false;
    const name = card.querySelector('h3')?.textContent.trim() || '';
    if (!dlg) {
      dlg = document.createElement('dialog'); dlg.id = 'jc-about'; dlg.className = 'dlg jc-about'; dlg.setAttribute('aria-labelledby', 'jc-about-h');
      document.body.append(dlg);
      dlg.addEventListener('click', e => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });
      dlg.addEventListener('close', () => from?.focus({ preventScroll: true }));
    }
    const photo = PHOTO[slug];
    dlg.innerHTML = html`<div class="jc-about-in">
      ${photo ? raw(html`<img class="jc-about-img" src="images/${photo}" alt="" decoding="async">`) : ''}
      <div class="jc-about-body">
        <h2 id="jc-about-h">${name}</h2>
        <p>${a.text}</p>
        <h3>Common jobs</h3><ul class="jc-about-tags">${a.jobs.map(j => raw(html`<li>${j}</li>`))}</ul>
        <h3>What employers often look for</h3><ul class="jc-about-list">${a.skills.map(s => raw(html`<li>${s}</li>`))}</ul>
        <p class="hint">Pay, schedule and requirements are different for every job. Check each job listing for the details.</p>
        <div class="dlg-actions"><button type="button" class="btn line" data-close>Close</button><a class="btn main" href="${link.getAttribute('href')}">See open ${name} jobs</a></div>
      </div></div>`;
    from = link;
    dlg.showModal();
    return true;
  }

  // Easy to scan: each card shows a short summary and its first common jobs as tags (styles.css .gcats.tidy); the
  // whole card opens the full description. Without this script the cards show their full text, as written in the page.
  const cards = [...box.querySelectorAll('.gcat')];
  for (const card of cards) {
    const a = ABOUT[card.id.replace(/^cat-/, '')], link = card.querySelector('a.gcat-go');
    if (!a || !link) continue;
    const name = card.querySelector('h3')?.textContent.trim() || '';
    const more = a.jobs.length - 3;
    card.querySelector('h3').insertAdjacentHTML('afterend', html`<p class="gcat-count">${a.jobs.length} common jobs</p>`);
    link.insertAdjacentHTML('beforebegin', html`<ul class="gcat-chips" aria-label="Common jobs">${a.jobs.slice(0, 3).map(j => raw(html`<li>${j}</li>`))}${more > 0 ? raw(html`<li class="more">+${more} more</li>`) : ''}</ul>`);
    link.innerHTML = html`Read more<span class="sr-only"> about ${name}</span> <span aria-hidden="true">→</span>`;
    card.dataset.find = [name, a.text, ...a.jobs, ...a.skills].join(' ').toLowerCase();
  }
  box.classList.add('tidy');

  // "Find a kind of work": narrows the cards as you type (a job title, a skill or a word from the description).
  box.insertAdjacentHTML('beforebegin', html`<div class="gcat-find"><label for="gcat-q">Find a kind of work</label>
    <input id="gcat-q" type="search" placeholder="Try cook, driver, nurse or forklift" autocomplete="off" aria-describedby="gcat-n">
    <span class="gcat-n" id="gcat-n" aria-live="polite">${cards.length} kinds of work</span></div>`);
  box.insertAdjacentHTML('afterend', '<p class="gcat-none" hidden>No kind of work matches. Try another word, or <a href="/search?type=jobs&amp;special=1">search all jobs</a>.</p>');
  const q = $('#gcat-q'), n = $('#gcat-n'), none = box.nextElementSibling;
  q.addEventListener('input', () => {
    const words = q.value.toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    for (const c of cards) { const ok = words.every(w => (c.dataset.find || c.textContent.toLowerCase()).includes(w)); c.hidden = !ok; shown += ok; }
    n.textContent = words.length ? `${shown} of ${cards.length} kinds of work` : `${cards.length} kinds of work`;
    none.hidden = shown > 0;
  });

  box.addEventListener('click', e => {
    const card = e.target.closest('.gcat'); if (!card) return;
    const link = card.querySelector('a.gcat-go'); if (!link) return;
    if (e.target.closest('a') && (e.ctrlKey || e.metaKey || e.shiftKey || e.button)) return;   // new tab: the search itself
    if (!e.target.closest('a') && getSelection().toString()) return;                            // selecting text, not opening
    if (open(card, link)) e.preventDefault();
  });
})();
