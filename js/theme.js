// Theme handling: dark (default, like the app) / light / system.

const KEY = '90d.theme';
const media = window.matchMedia('(prefers-color-scheme: dark)');

export function themeMode() {
  const value = localStorage.getItem(KEY);
  return value === 'light' || value === 'dark' || value === 'system' ? value : 'dark';
}

export function resolvedTheme(mode = themeMode()) {
  if (mode === 'system') return media.matches ? 'dark' : 'light';
  return mode;
}

export function applyTheme(mode = themeMode()) {
  document.documentElement.setAttribute('data-theme', resolvedTheme(mode));
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', resolvedTheme(mode) === 'dark' ? '#0F172A' : '#FCFDF7');
}

export function setThemeMode(mode) {
  localStorage.setItem(KEY, mode);
  applyTheme(mode);
}

media.addEventListener('change', () => {
  if (themeMode() === 'system') applyTheme('system');
});
