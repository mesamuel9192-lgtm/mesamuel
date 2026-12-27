// Pricing page: the free introductory period set by the Super Admin (Admin -> Subscriptions), when it is on.
CJB.introBanner().then(h => { const slot = document.getElementById('intro-slot'); if (slot && h) slot.innerHTML = h; });
