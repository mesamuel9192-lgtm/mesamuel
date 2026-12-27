// "Stop these emails" link from an alert email: turns off emails for that one alert after a button press
// (a press, not just opening the link, so mail scanners that open links can't change anything).
(() => {
  const { $, api } = CJB;
  const p = new URLSearchParams(location.search), kind = p.get('k'), token = p.get('t') || '';
  const msg = $('#stop-msg'), btn = $('#stop-btn');
  if (!['job', 'candidate'].includes(kind) || !/^[0-9a-f]{32}$/.test(token)) {
    btn.hidden = true; msg.hidden = false; msg.textContent = 'This link is not complete. Open it again from the email, or manage your alerts in your dashboard.';
    return;
  }
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      const r = await api.post('/api/alerts/stop', { kind, token });
      btn.hidden = true;
      msg.hidden = false; msg.textContent = `Done. We won't email you about "${r.label}" near ${r.place} any more.`;
    } catch (err) { btn.disabled = false; msg.hidden = false; msg.textContent = err.message; }
  });
})();
