// Runs in <head> before first paint; must stay a classic (non-module) script.
(function () {
  try {
    var mode = localStorage.getItem('90d.theme') || 'dark';
    var dark = mode === 'dark' || (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#0F172A' : '#FCFDF7');
  } catch (e) {}
})();
