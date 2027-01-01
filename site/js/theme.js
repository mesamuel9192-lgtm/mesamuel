// Light or dark look. Loaded in <head> without defer, so the page is drawn in the right colours from the start.
// Light is the default for everyone. A signed-in user can choose Dark (or "use my device setting") in Account
// settings; that choice is kept on this device and cleared when they log out, so the next person gets light again.
// A page can keep one look whatever the setting: <html data-lock-mode="light">.
// The dark colours live in styles-dark.css (same version as styles.css), added right after styles.css only when the look
// is dark, so light-mode visitors don't download them. blocking=render keeps the page from being drawn light first.
(() => {
  const KEY = 'sj_mode';
  const mq = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
  const saved = () => { try { const v = localStorage.getItem(KEY); return v === 'dark' || v === 'system' ? v : 'light'; } catch { return 'light'; } };
  const darkCss = () => {
    if (document.getElementById('sj-dark-css')) return;
    // On the live site the page carries its own first styles and styles.css comes later (scripts/critical-css.mjs).
    const base = document.querySelector('style[data-full], link[rel=stylesheet][href*="styles.css"]');
    if (!base) { document.addEventListener('DOMContentLoaded', darkCss, { once: true }); return; }
    const l = document.createElement('link');
    l.rel = 'stylesheet'; l.id = 'sj-dark-css'; l.setAttribute('blocking', 'render');
    l.href = (base.dataset.full || base.getAttribute('href')).replace('styles.css', 'styles-dark.css');
    base.after(l);
  };
  const apply = () => {
    const s = saved(), lock = document.documentElement.dataset.lockMode;
    const mode = lock === 'light' || lock === 'dark' ? lock : s === 'system' ? (mq && mq.matches ? 'dark' : 'light') : s;
    document.documentElement.dataset.mode = mode;
    if (mode === 'dark') darkCss();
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
