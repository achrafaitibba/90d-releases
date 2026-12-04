// App shell: left rail (desktop) / bottom nav (mobile), theme, account and the
// re-render loop that keeps focus and scroll position while state changes.

import { h, toast } from './dom.js';
import { icon } from './icons.js';
import { navigate } from './router.js';
import { store } from './store.js';
import { relativeTime } from './dates.js';

const NAV = [
  { route: '/today', label: 'Today', icon: 'home' },
  { route: '/hobbies', label: 'Hobbies', icon: 'list' },
  { route: '/calendar', label: 'Calendar', icon: 'calendar' },
  { route: '/settings', label: 'Settings', icon: 'settings' },
];

let root = null;
let getScreen = null;
let activeRoute = '/today';

export function initShell(container, screenFactory) {
  root = container;
  getScreen = screenFactory;
}

export function activeNav() {
  return activeRoute;
}

export function syncStatus() {
  if (store.mode === 'demo') return { label: 'Demo data', cls: '', title: 'Demo mode — changes are not saved' };
  if (store.mode !== 'live') return { label: 'Not signed in', cls: '' };
  if (store.publishError) return { label: 'Save failed', cls: 'error', title: store.publishError };
  if (store.publishing) return { label: 'Saving…', cls: 'pending', title: 'Uploading your changes' };
  if (store.pendingExists) return { label: 'Waiting for your phone', cls: 'queued', title: 'Saved to the cloud queue. Your phone merges it on its next sync — open the app to sync.' };
  if (store.lastRemoteAt) return { label: `Synced ${relativeTime(store.lastRemoteAt)}`, cls: 'ok', title: 'Up to date with the last phone sync' };
  return { label: 'No synced data yet', cls: '' };
}

function syncPillEl() {
  const status = syncStatus();
  return h('span', { class: `sync-pill ${status.cls}`, title: status.title || '' },
    h('span', { class: 'sync-dot' }),
    status.label);
}

function navItem(item) {
  const active = activeRoute === item.route;
  return h('a', {
    class: `rail-item ${active ? 'active' : ''}`,
    href: `#${item.route}`,
    'aria-current': active ? 'page' : null,
    onclick: (e) => { e.preventDefault(); navigate(item.route); },
  }, icon(item.icon, 20), h('span', { text: item.label }));
}

function mobileNavItem(item) {
  const active = activeRoute === item.route;
  return h('a', {
    class: `mobile-nav-item ${active ? 'active' : ''}`,
    href: `#${item.route}`,
    'aria-current': active ? 'page' : null,
    onclick: (e) => { e.preventDefault(); navigate(item.route); },
  }, icon(item.icon, 21), h('span', { text: item.label }));
}

function avatar(user) {
  if (user?.photoURL) {
    return h('span', { class: 'rail-avatar' }, h('img', { src: user.photoURL, alt: '', referrerpolicy: 'no-referrer' }));
  }
  const label = (user?.displayName || user?.email || '?').trim().charAt(0).toUpperCase();
  return h('span', { class: 'rail-avatar', text: label });
}

function railFoot() {
  if (store.mode === 'demo') {
    return h('div', { class: 'rail-foot' },
      h('div', { class: 'rail-account' },
        h('span', { class: 'rail-avatar', text: '★' }),
        h('div', { class: 'rail-account-main' },
          h('div', { class: 'rail-account-name', text: 'Demo mode' }),
          h('div', { class: 'rail-account-mail', text: 'nothing is saved' }))),
      h('div', { class: 'rail-hint', text: 'Sign in with Google to see your real synced data.' }),
    );
  }
  const user = store.user;
  return h('div', { class: 'rail-foot' },
    h('div', { class: 'rail-account' },
      avatar(user),
      h('div', { class: 'rail-account-main' },
        h('div', { class: 'rail-account-name', text: user?.displayName || 'Signed in' }),
        h('div', { class: 'rail-account-mail', text: user?.email || '' })),
      h('button', {
        class: 'icon-btn',
        style: { width: '30px', height: '30px', borderRadius: '9px', border: 'none', background: 'transparent' },
        title: 'Sign out',
        'aria-label': 'Sign out',
        onclick: () => store.signOut(),
        html: icon('logout', 16).outerHTML,
      })),
    h('div', { class: 'rail-hint', text: 'Changes are queued and merged by your phone on its next sync.' }),
  );
}

function captureFocus() {
  const el = document.activeElement;
  if (!el || !(el instanceof HTMLElement)) return null;
  const key = el.dataset?.focus;
  if (!key) return null;
  const info = { key, start: null, end: null };
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    try { info.start = el.selectionStart; info.end = el.selectionEnd; } catch { /* ignore */ }
  }
  return info;
}

function restoreFocus(info, scope) {
  if (!info) return;
  const el = scope.querySelector(`[data-focus="${CSS.escape(info.key)}"]`);
  if (!el) return;
  el.focus({ preventScroll: true });
  if (info.start != null && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
    try { el.setSelectionRange(info.start, info.end); } catch { /* ignore */ }
  }
}

function appBanner() {
  if (store.mode === 'demo') {
    return h('div', { class: 'banner info' },
      h('span', { text: '★' }),
      h('span', { class: 'grow', text: 'Demo data — sign in with Google to see your real synced data.' }),
      h('a', { class: 'btn btn-outline btn-sm', href: window.location.pathname, text: 'Sign in' }));
  }
  if (store.mode === 'live' && store.remoteState === 'empty') {
    return h('div', { class: 'banner warn' },
      h('span', { text: '☁️' }),
      h('span', { class: 'grow', text: 'No synced data yet. Open the 90d app on your phone → Settings → Cloud sync → Sync now, then refresh this page.' }));
  }
  if (store.mode === 'live' && store.remoteState === 'error') {
    return h('div', { class: 'banner error' },
      h('span', { text: '⚠️' }),
      h('span', { class: 'grow', text: store.remoteError || 'Could not read your synced data.' }));
  }
  if (store.publishError) {
    return h('div', { class: 'banner error' },
      h('span', { text: '⚠️' }),
      h('span', { class: 'grow', text: `Your change could not be queued: ${store.publishError}` }),
      h('button', { class: 'btn btn-danger btn-sm', text: 'Retry', onclick: () => store.publishNow() }));
  }
  return null;
}

export function renderApp(route) {
  activeRoute = route;
  const focus = captureFocus();
  const scroll = window.scrollY;
  const screen = getScreen(route);
  const banner = appBanner();

  const shell = h('div', { class: 'app-shell' },
    h('aside', { class: 'rail' },
      h('a', { class: 'rail-brand', href: '#/today', onclick: (e) => { e.preventDefault(); navigate('/today'); }, style: { textDecoration: 'none', color: 'inherit' } },
        h('span', { class: 'brand-mark', text: '90' }),
        h('span', null,
          h('div', { class: 'rail-brand-name', text: '90d' }),
          h('div', { class: 'rail-brand-sub', text: 'Hobbies tracker' }))),
      h('nav', { class: 'rail-nav', 'aria-label': 'Main' }, NAV.map(navItem)),
      railFoot(),
    ),
    h('main', { class: 'main' },
      h('div', { class: `content ${screen.wide ? 'wide' : ''}` }, banner, screen.node),
    ),
    h('nav', { class: 'mobile-nav', 'aria-label': 'Main' }, NAV.map(mobileNavItem)),
  );

  root.replaceChildren(shell);
  window.scrollTo(0, scroll);
  restoreFocus(focus, shell);
}

export function refreshSyncPill() {
  const el = document.getElementById('sync-pill-slot');
  if (el) el.replaceChildren(syncPillEl());
}

export function syncPillSlot() {
  return h('span', { id: 'sync-pill-slot' }, syncPillEl());
}

export function notify(message, kind = 'info') {
  toast(message, kind);
}

export { NAV };
