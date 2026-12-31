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

  box.addEventListener('click', e => {
    const link = e.target.closest('a.gcat-go');
    if (!link || e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;
    const card = link.closest('.gcat');
    if (card && open(card, link)) e.preventDefault();
  });
})();
