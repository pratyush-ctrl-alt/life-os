// Light / dark / follow the phone. The choice is per device (localStorage), applied by setting
// data-theme on <html>. index.html runs the same logic inline before the page paints, so there is no flash.
const KEY = 'life.theme';
const META = { light: '#f7f5f0', dark: '#0c0e0d' };

export function getTheme() {
  try { return localStorage.getItem(KEY) || 'system'; } catch { return 'system'; }
}

export function applyTheme(setting = getTheme()) {
  const dark = setting === 'dark' || (setting === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', dark ? META.dark : META.light));
}

export function setTheme(setting) {
  try { localStorage.setItem(KEY, setting); } catch { /* private window: this session only */ }
  applyTheme(setting);
}

export function watchSystemTheme() {
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => { if (getTheme() === 'system') applyTheme('system'); });
}
