// Admin appearance: dark is the default; Light when the admin chose it in Account settings (saved on this device).
// Loaded in <head> before the styles, so the page is drawn in the right look straight away (no flash).
(function () {
  var KEY = 'adm-theme';
  function apply(v) { document.documentElement.classList.toggle('adm-light', v === 'light'); }
  try { apply(localStorage.getItem(KEY)); } catch (e) { /* storage blocked: dark */ }
  window.AdmTheme = {
    get: function () { try { return localStorage.getItem(KEY) === 'light' ? 'light' : 'dark'; } catch (e) { return 'dark'; } },
    set: function (v) { v = v === 'light' ? 'light' : 'dark'; try { if (v === 'light') localStorage.setItem(KEY, 'light'); else localStorage.removeItem(KEY); } catch (e) { /* not saved */ } apply(v); },
  };
})();
