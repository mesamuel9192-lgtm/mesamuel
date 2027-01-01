// The "Checking that you are human" page (server: services/siteGate.js). Shows Cloudflare Turnstile; when Cloudflare
// gives a token, the server confirms it and sets this browser's pass, then the page the visitor asked for opens.
(() => {
  const box = document.getElementById('hg-box'), msg = document.getElementById('hg-msg');
  const siteKey = document.body.dataset.sitekey;
  const say = t => { msg.textContent = t; };
  let widget = null;

  function pass(token) {
    say('Checking…');
    fetch('/api/human-pass', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) })
      .then(r => r.json().catch(() => ({})).then(b => { if (!r.ok) throw new Error(b.error || 'The check did not pass. Please try again.'); }))
      .then(() => { say('Thank you. Opening SkiledJob…'); location.reload(); })
      .catch(e => { say(e.message || 'Something went wrong. Please try again.'); if (window.turnstile && widget !== null) window.turnstile.reset(widget); });
  }

  window.sjHumanGateReady = () => {
    widget = window.turnstile.render(box, {
      sitekey: siteKey, theme: 'dark', callback: pass,
      'expired-callback': () => say('The check expired. Please complete it again.'),
      'error-callback': () => say('The check could not run. Please reload the page.'),
    });
  };

  const s = document.createElement('script');
  s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=sjHumanGateReady';
  s.async = true;
  s.onerror = () => say('The check could not load. Check your connection, then reload the page.');
  document.head.appendChild(s);
})();
