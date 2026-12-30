// Look of the site: always light (job board, company site and member accounts), whatever the Windows or phone
// setting. Loaded in <head> without defer, so the page is drawn in the right colours from the start.
// The dark-mode styles stay in styles.css (html[data-mode=dark]) but are not used. SJTheme is kept so older code
// that calls it keeps working; it always returns and applies light. A choice saved before is removed.
(() => {
  try { localStorage.removeItem('sj_mode'); } catch { /* private mode */ }
  const apply = () => {
    document.documentElement.dataset.mode = 'light';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = '#ffffff';
  };
  apply();
  window.SJTheme = { get: () => 'light', set: apply, clear: apply };
})();
