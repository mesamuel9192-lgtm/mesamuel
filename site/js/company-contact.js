// Company site Contact page: fills the country, citizenship and time zone lists, checks the form, and sends it to
// POST /api/company/contact (saved for the SkiledJob team in Admin → Company messages).
(() => {
  const form = document.getElementById('co-form');
  if (!form) return;
  const $ = s => form.querySelector(s);

  // Countries and regions (ISO 3166-1), named in English by the browser.
  const CODES = ('AF AX AL DZ AS AD AO AI AQ AG AR AM AW AU AT AZ BS BH BD BB BY BE BZ BJ BM BT BO BQ BA BW BR IO VG BN BG BF BI CV KH CM CA KY CF TD CL CN CX CC CO KM CG CD CK CR CI HR CU CW CY CZ DK DJ DM DO EC EG SV GQ ER EE SZ ET FK FO FJ FI FR GF PF GA GM GE DE GH GI GR GL GD GP GU GT GG GN GW GY HT HN HK HU IS IN ID IR IQ IE IM IL IT JM JP JE JO KZ KE KI XK KW KG LA LV LB LS LR LY LI LT LU MO MG MW MY MV ML MT MH MQ MR MU YT MX FM MD MC MN ME MS MA MZ MM NA NR NP NL NC NZ NI NE NG NU NF KP MK MP NO OM PK PW PS PA PG PY PE PH PN PL PT PR QA RE RO RU RW WS SM ST SA SN RS SC SL SG SX SK SI SB SO ZA GS KR SS ES LK BL SH KN LC MF PM VC SD SR SJ SE CH SY TW TJ TZ TH TL TG TK TO TT TN TR TM TC TV UG UA AE GB US UM VI UY UZ VU VA VE VN WF EH YE ZM ZW').split(' ');
  let names;
  try {
    const dn = new Intl.DisplayNames(['en'], { type: 'region' });
    names = CODES.map(c => dn.of(c)).filter(Boolean);
  } catch { names = CODES; }
  names = [...new Set(names)].sort((a, b) => a.localeCompare(b));
  const esc = v => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  document.getElementById('cf-countries').innerHTML = names.map(n => `<option value="${esc(n)}">`).join('');
  $('#cf-cit').insertAdjacentHTML('beforeend', names.map(n => `<option>${esc(n)}</option>`).join(''));

  // Time zones, starting with the visitor's own.
  let zones = [];
  try { zones = Intl.supportedValuesOf('timeZone'); } catch { zones = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'UTC']; }
  const mine = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return ''; } })();
  if (mine && !zones.includes(mine)) zones.unshift(mine);
  $('#cf-tz').innerHTML = '<option value="">Choose your time zone</option>' + zones.map(z => `<option${z === mine ? ' selected' : ''}>${esc(z)}</option>`).join('');

  const err = $('.co-err');
  const showErr = (msg, field) => {
    err.textContent = msg; err.hidden = false;
    form.querySelectorAll('[aria-invalid]').forEach(f => f.removeAttribute('aria-invalid'));
    if (field) { field.setAttribute('aria-invalid', 'true'); field.focus(); }
  };

  form.addEventListener('submit', async e => {
    e.preventDefault();
    err.hidden = true;
    const f = form.elements;
    const val = n => f[n].value.trim();
    // Same checks as the server, so people see what to fix at once.
    if (val('fullName').length < 2) return showErr('Enter your full name.', f.fullName);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val('email'))) return showErr('Enter an email address, like name@example.com.', f.email);
    if (!names.includes(val('country'))) return showErr('Choose your country or region from the list.', f.country);
    if (!val('citizenship')) return showErr('Choose your citizenship.', f.citizenship);
    let li = null; try { li = new URL(val('linkedinUrl')); } catch { /* checked below */ }
    if (!li || li.protocol !== 'https:' || !/(^|\.)linkedin\.com$/i.test(li.hostname) || li.pathname.length < 2) return showErr('Enter your LinkedIn profile address, like https://www.linkedin.com/in/your-profile.', f.linkedinUrl);
    if (!val('timeZone')) return showErr('Choose your time zone.', f.timeZone);
    if (val('about').length < 20) return showErr('Tell us a little more about yourself (at least 20 characters).', f.about);
    if (val('approach').length < 20) return showErr('Tell us a little more about how you would work with us (at least 20 characters).', f.approach);
    if (!f.agreed.checked) return showErr('Please confirm that you have read our principles.', f.agreed);

    const btn = $('.co-send');
    btn.disabled = true; btn.textContent = 'Sending…';
    try {
      const res = await fetch('/api/company/contact', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          fullName: val('fullName'), email: val('email'), country: val('country'), citizenship: val('citizenship'),
          linkedinUrl: val('linkedinUrl'), timeZone: val('timeZone'), bestTime: val('bestTime'),
          about: val('about'), approach: val('approach'), agreed: true, website: f.website.value,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        // The server names the field that is wrong ({ fields: { linkedinUrl: '…' } }): show that reason on that field.
        const [name, msg] = Object.entries(body.fields && typeof body.fields === 'object' ? body.fields : {}).find(([, m]) => typeof m === 'string') || [];
        if (msg) return showErr(msg, f[name] instanceof Element ? f[name] : null);
        throw new Error((typeof body.error === 'string' && body.error) || "Your message couldn't be sent. Please try again.");
      }
      form.hidden = true;
      const done = document.getElementById('co-done');
      done.hidden = false; done.focus();
    } catch (x) {
      showErr(x.message);
    } finally {
      btn.disabled = false; btn.textContent = 'Send message';
    }
  });
})();
