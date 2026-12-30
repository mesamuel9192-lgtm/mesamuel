// Light or dark look. Loaded in <head> without defer, so the page is drawn in the right colours from the start.
// The default follows the Windows (or phone) setting. A signed-in user can choose Light or Dark in Account settings;
// that choice is kept on this device and cleared when they log out, so the next person gets the default again.
// A page can keep one look whatever the setting: <html data-lock-mode="light"> (the company home page is always light).
(() => {
  const KEY = 'sj_mode';
  const mq = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
  const saved = () => { try { const v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : 'system'; } catch { return 'system'; } };
  const apply = () => {
    const s = saved(), lock = document.documentElement.dataset.lockMode;
    const mode = lock === 'light' || lock === 'dark' ? lock : s === 'system' ? (mq && mq.matches ? 'dark' : 'light') : s;
    document.documentElement.dataset.mode = mode;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = mode === 'dark' ? '#0D1322' : '#ffffff';
  };
  apply();
  if (mq) (mq.addEventListener ? mq.addEventListener('change', apply) : mq.addListener(apply));
  addEventListener('storage', e => { if (e.key === KEY) apply(); });
  window.SJTheme = {
    get: saved,
    set(v) { try { if (v === 'light' || v === 'dark') localStorage.setItem(KEY, v); else localStorage.removeItem(KEY); } catch { /* private mode */ } apply(); },
    clear() { this.set('system'); },
  };
})();
