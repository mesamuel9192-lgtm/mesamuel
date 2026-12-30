// Light or dark look. Loaded in <head> without defer, so the page is drawn in the right colours from the start.
// Light is the default for everyone. A signed-in user can choose Dark (or "use my device setting") in Account
// settings; that choice is kept on this device and cleared when they log out, so the next person gets light again.
// A page can keep one look whatever the setting: <html data-lock-mode="light">.
(() => {
  const KEY = 'sj_mode';
  const mq = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
  const saved = () => { try { const v = localStorage.getItem(KEY); return v === 'dark' || v === 'system' ? v : 'light'; } catch { return 'light'; } };
  const apply = () => {
    const s = saved(), lock = document.documentElement.dataset.lockMode;
    const mode = lock === 'light' || lock === 'dark' ? lock : s === 'system' ? (mq && mq.matches ? 'dark' : 'light') : s;
    document.documentElement.dataset.mode = mode;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = mode === 'dark' ? '#0F172A' : '#ffffff';
  };
  apply();
  if (mq) (mq.addEventListener ? mq.addEventListener('change', apply) : mq.addListener(apply));
  addEventListener('storage', e => { if (e.key === KEY) apply(); });
  window.SJTheme = {
    get: saved,
    set(v) { try { if (v === 'dark' || v === 'system') localStorage.setItem(KEY, v); else localStorage.removeItem(KEY); } catch { /* private mode */ } apply(); },
    clear() { this.set('light'); },
  };
})();
