// Hash router. Screens are plain functions returning DOM nodes; the shell calls
// the matched screen on every store change (state is small and rendering is cheap).

const routes = [];
let onRouteChange = null;
let current = { name: 'boot', params: {} };

export function route(pattern, handler) {
  // pattern like '/hobby/:id' → regex
  const keys = [];
  const regex = new RegExp(`^${pattern.replace(/:[A-Za-z]+/g, (m) => {
    keys.push(m.slice(1));
    return '([^/]+)';
  })}$`);
  routes.push({ regex, keys, handler });
}

export function currentRoute() {
  return current;
}

export function navigate(path, { replace = false } = {}) {
  const hash = `#${path}`;
  if (location.hash === hash) {
    resolve();
    return;
  }
  if (replace) history.replaceState(null, '', hash);
  else history.pushState(null, '', hash);
  resolve();
}

export function startRouter(onChange) {
  onRouteChange = onChange;
  window.addEventListener('hashchange', resolve);
  window.addEventListener('popstate', resolve);
  resolve();
}

function resolve() {
  const raw = location.hash.replace(/^#/, '') || '/today';
  const [pathPart, queryPart] = raw.split('?');
  const path = pathPart || '/today';
  const query = Object.fromEntries(new URLSearchParams(queryPart || ''));
  for (const r of routes) {
    const m = path.match(r.regex);
    if (m) {
      const params = {};
      r.keys.forEach((k, i) => {
        try {
          params[k] = decodeURIComponent(m[i + 1]);
        } catch {
          params[k] = m[i + 1]; // malformed %-sequence: keep raw instead of crashing
        }
      });
      current = { name: path, params, query, handler: r.handler };
      if (onRouteChange) onRouteChange(current);
      return;
    }
  }
  current = { name: '/today', params: {}, query: {} };
  if (onRouteChange) onRouteChange(current);
}

export function goBack(fallback = '/today') {
  if (history.length > 1) history.back();
  else navigate(fallback, { replace: true });
}
