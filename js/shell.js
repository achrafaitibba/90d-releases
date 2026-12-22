// App shell: left rail (desktop) / bottom nav (mobile), theme, account and the
// re-render loop that keeps focus and scroll position while state changes.

import { h, toast, withDomSwap } from './dom.js';
import { icon } from './icons.js';
import { navigate } from './router.js';
import { store } from './store.js';
import { DOMAINS } from './snapshot.js';
import { relativeTime } from './dates.js';
import { ACCOUNT_CHANGED_MESSAGE, AUTH_NOTICE_TEXT } from './auth-guard.js';

const NAV = [
  { route: '/today', label: 'Today', icon: 'home' },
  { route: '/hobbies', label: 'Hobbies', icon: 'list' },
  { route: '/calendar', label: 'Calendar', icon: 'calendar' },
  { route: '/settings', label: 'Settings', icon: 'settings' },
];

// Project-management area: separated from the hobby tracker in the rail.
const WORK_NAV = [
  { route: '/projects', label: 'Projects', icon: 'kanban' },
  { route: '/notes', label: 'Notes', icon: 'note' },
];

// Mobile keeps five destinations; Notes is reachable from the Projects screen.
const MOBILE_NAV = [
  { route: '/today', label: 'Today', icon: 'home' },
  { route: '/hobbies', label: 'Hobbies', icon: 'list' },
  { route: '/calendar', label: 'Calendar', icon: 'calendar' },
  { route: '/projects', label: 'Projects', icon: 'kanban' },
  { route: '/settings', label: 'Settings', icon: 'settings' },
];

// ---------------------------------------------------- collapsible navigation
// The preference lives in localStorage and is applied to <html> as a class, so
// the shell can re-render freely without losing it. shell.js is imported before
// boot() renders the first screen, so the class lands before first paint.

const NAV_PREF_KEY = '90d.navHidden';

function readNavPref() {
  try { return localStorage.getItem(NAV_PREF_KEY) === '1'; } catch { return false; }
}

let navHidden = readNavPref();
applyNavClass();

function applyNavClass() {
  document.documentElement.classList.toggle('nav-hidden', navHidden);
}

function updateNavToggle(button) {
  button.setAttribute('aria-pressed', String(!navHidden));
  button.title = `${navHidden ? 'Show' : 'Hide'} navigation (\\)`;
  button.replaceChildren(icon(navHidden ? 'chevronRight' : 'chevronLeft', 15));
}

function setNavHidden(hidden) {
  navHidden = Boolean(hidden);
  applyNavClass();
  try { localStorage.setItem(NAV_PREF_KEY, navHidden ? '1' : '0'); } catch { /* ignore */ }
  const button = document.querySelector('.nav-toggle');
  if (button) updateNavToggle(button);
}

function toggleNav() {
  setNavHidden(!navHidden);
}

function navToggleButton() {
  const button = h('button', {
    class: 'nav-toggle',
    type: 'button',
    'aria-label': 'Toggle navigation',
    onclick: toggleNav,
  });
  updateNavToggle(button);
  return button;
}

function onNavShortcut(e) {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key !== '\\' && e.key !== '|') return;
  const el = document.activeElement;
  if (el?.matches?.('input, textarea, select, [contenteditable="true"]')) return;
  if (document.querySelector('.dialog-overlay')) return;
  e.preventDefault();
  toggleNav();
}

function isActive(route) {
  return activeRoute === route || (route !== '/' && activeRoute.startsWith(`${route}/`));
}

let root = null;
let getScreen = null;
let activeRoute = '/today';

export function initShell(container, screenFactory) {
  root = container;
  getScreen = screenFactory;
  document.addEventListener('keydown', onNavShortcut);
}

export function activeNav() {
  return activeRoute;
}

function domainStates() {
  return [store.domains.hobbies, store.domains.management];
}

export function syncStatus() {
  if (store.mode === 'demo') return { label: 'Demo data', cls: '', title: 'Demo mode — changes are not saved' };
  if (store.mode !== 'live') return { label: 'Not signed in', cls: '' };
  const states = domainStates();
  const anyDirty = states.some((s) => s.dirty);
  const anyPublishing = states.some((s) => s.publishing);
  const failed = states.map((s) => s.publishError).find(Boolean);
  if (!store.online && anyDirty) return { label: 'Offline · will retry', cls: 'queued', title: 'You are offline. Edits stay here and are written when the connection returns.' };
  if (failed) return { label: 'Save failed', cls: 'error', title: failed };
  if (anyPublishing) return { label: 'Saving…', cls: 'pending', title: 'Writing your changes to the cloud' };
  if (anyDirty) return { label: 'Unsaved changes', cls: 'pending', title: 'Saving shortly' };
  const last = Math.max(...states.map((s) => s.lastRemoteAt || 0));
  if (last) return { label: `Synced ${relativeTime(last)}`, cls: 'ok', title: 'Up to date with the cloud snapshots' };
  return { label: 'Connecting…', cls: '' };
}

export function domainStatus(domain) {
  if (store.mode === 'demo') return { label: 'Demo data', cls: '', title: 'Demo mode — changes are not saved' };
  const state = store.domains[domain];
  if (store.mode !== 'live') return { label: 'Not signed in', cls: '' };
  if (!store.online && state.dirty) return { label: 'Offline · will retry', cls: 'queued', title: 'Edits stay here and are written when the connection returns.' };
  if (state.publishError) return { label: 'Save failed', cls: 'error', title: state.publishError };
  if (state.publishing) return { label: 'Saving…', cls: 'pending', title: 'Writing your changes to the cloud' };
  if (state.dirty) return { label: 'Unsaved changes', cls: 'pending', title: 'Saving shortly' };
  if (state.lastRemoteAt) return { label: `Synced ${relativeTime(state.lastRemoteAt)}`, cls: 'ok', title: 'Up to date with the cloud snapshot' };
  return { label: 'Connecting…', cls: '' };
}

export function domainPill(domain) {
  const status = domainStatus(domain);
  return h('span', { class: `sync-pill ${status.cls}`, title: status.title || '' },
    h('span', { class: 'sync-dot' }),
    status.label);
}

function syncPillEl() {
  const status = syncStatus();
  return h('span', { class: `sync-pill ${status.cls}`, title: status.title || '' },
    h('span', { class: 'sync-dot' }),
    status.label);
}

function navItem(item) {
  const active = isActive(item.route);
  return h('a', {
    class: `rail-item ${active ? 'active' : ''}`,
    href: `#${item.route}`,
    'aria-current': active ? 'page' : null,
    onclick: (e) => { e.preventDefault(); navigate(item.route); },
  }, icon(item.icon, 20), h('span', { text: item.label }));
}

function mobileNavItem(item) {
  const active = isActive(item.route);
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

// V17 §3: capture the user's in-progress text + caret so a whole-shell swap
// (store emit / sync render) never drops or mixes what they are typing.
// Non-text controls (checkbox/radio/button/range/color/file/…) keep focus
// only; their rendered state comes from the store.
const NON_TEXT_INPUT_TYPES = new Set([
  'checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color', 'hidden', 'image',
]);

function isTextLikeControl(el) {
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) {
    return !NON_TEXT_INPUT_TYPES.has(String(el.type || 'text').toLowerCase());
  }
  return false;
}

function captureFocus() {
  const el = document.activeElement;
  if (!el || !(el instanceof HTMLElement)) return null;
  const key = el.dataset?.focus;
  if (!key) return null;
  const info = { key, start: null, end: null, value: null };
  if (isTextLikeControl(el)) {
    // Preserve the user's in-progress edit over the store value used to build
    // the replacement input.
    info.value = el.value;
    try { info.start = el.selectionStart; info.end = el.selectionEnd; } catch { /* type has no caret */ }
  }
  return info;
}

function restoreFocus(info, scope) {
  if (!info) return;
  const el = scope.querySelector(`[data-focus="${CSS.escape(info.key)}"]`);
  if (!el) return;
  if (info.value != null && isTextLikeControl(el)) el.value = info.value;
  el.focus({ preventScroll: true });
  if (info.start != null && isTextLikeControl(el)) {
    try {
      const max = el.value.length;
      const start = Math.min(Math.max(0, info.start), max);
      const end = Math.min(Math.max(start, info.end ?? start), max);
      el.setSelectionRange(start, end);
    } catch { /* ignore */ }
  }
}

// V18 §2: the whole-shell swap also recreates scrollable regions inside the
// screen (the project board's horizontal `.board` and per-column
// `.board-tickets`), which resets their scroll offsets on every store emit
// (ticket move, sync, publish). Anything opting in with `data-scroll-key` gets
// its scrollTop/scrollLeft carried across the swap, just like window scroll and
// focus: capture from the outgoing tree before building, restore onto the
// matching element of the new tree after replacing. Assigning past the new max
// lets the browser clamp naturally when the content shrank.
function captureInnerScroll(scope) {
  const entries = [];
  if (!scope) return entries;
  const seen = new Set();
  for (const el of scope.querySelectorAll('[data-scroll-key]')) {
    const key = el.dataset.scrollKey;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    entries.push({ key, top: el.scrollTop, left: el.scrollLeft });
  }
  return entries;
}

function restoreInnerScroll(entries, scope) {
  for (const { key, top, left } of entries) {
    const el = scope.querySelector(`[data-scroll-key="${CSS.escape(key)}"]`);
    if (!el) continue;
    el.scrollTop = top;
    el.scrollLeft = left;
  }
}

function appBanner() {
  if (store.mode === 'demo') {
    return h('div', { class: 'banner info' },
      h('span', { text: '★' }),
      h('span', { class: 'grow', text: 'Demo data — sign in with Google to see your real synced data.' }),
      h('a', { class: 'btn btn-outline btn-sm', href: window.location.pathname, text: 'Sign in' }));
  }
  // V16 R6: pending cross-tab auth conflict (edits frozen; the SDK should
  // reconcile within moments, otherwise the bounded fallback reloads).
  if (store.mode === 'live' && store.sessionConflict) {
    return h('div', { class: 'banner error auth-conflict', role: 'status' },
      h('span', { text: '🔄' }),
      h('span', { class: 'grow', text: ACCOUNT_CHANGED_MESSAGE }),
      h('button', { class: 'btn btn-outline btn-sm', text: 'Reload', onclick: () => window.location.reload() }));
  }
  // V16 R3: one-shot notice after another tab signed in as a different account.
  const notice = store.authNotice;
  if (store.mode === 'live' && notice?.kind === 'changedAccount') {
    return h('div', { class: 'banner info auth-notice', role: 'status' },
      h('span', { text: '👤' }),
      h('span', { class: 'grow', text: AUTH_NOTICE_TEXT.changedAccount(notice.name || notice.uid || '') }),
      h('button', {
        class: 'btn btn-ghost btn-sm',
        text: 'Dismiss',
        onclick: () => { store.authNotice = null; store.emit(); },
      }));
  }
  const anyDirty = store.domains.hobbies.dirty || store.domains.management.dirty;
  if (store.mode === 'live' && store.domains.hobbies.remoteState === 'empty' && store.domains.management.remoteState === 'empty') {
    return h('div', { class: 'banner warn' },
      h('span', { text: '☁️' }),
      h('span', { class: 'grow', text: 'No synced data yet. Open the 90d app on your phone → Settings → Cloud sync → Sync now, then refresh this page.' }));
  }
  if (store.mode === 'live' && !store.online) {
    return h('div', { class: 'banner warn' },
      h('span', { text: '📡' }),
      h('span', { class: 'grow', text: 'You are offline. Edits stay on this page and sync automatically when the connection returns.' }));
  }
  if (store.mode === 'live' && store.remoteState === 'error') {
    return h('div', { class: 'banner error' },
      h('span', { text: '⚠️' }),
      h('span', { class: 'grow', text: store.remoteError || 'Could not read your synced data.' }));
  }
  const failedDomain = [DOMAINS.HOBBY, DOMAINS.MANAGEMENT].find((d) => store.domains[d].publishError);
  if (failedDomain) {
    return h('div', { class: 'banner error' },
      h('span', { text: '⚠️' }),
      h('span', { class: 'grow', text: `Your change could not be saved: ${store.domains[failedDomain].publishError}` }),
      h('button', { class: 'btn btn-danger btn-sm', text: 'Retry', onclick: () => store.publishNow(failedDomain) }));
  }
  return null;
}

export function renderApp(route) {
  activeRoute = route;
  const focus = captureFocus();
  const scroll = window.scrollY;
  const innerScroll = captureInnerScroll(root);
  const screen = getScreen(route);
  const banner = appBanner();

  const shell = h('div', { class: 'app-shell' },
    h('aside', { class: 'rail' },
      h('div', { class: 'rail-inner' },
        h('a', { class: 'rail-brand', href: '#/today', onclick: (e) => { e.preventDefault(); navigate('/today'); }, style: { textDecoration: 'none', color: 'inherit' } },
          h('span', { class: 'brand-mark', text: '90' }),
          h('span', null,
            h('div', { class: 'rail-brand-name', text: '90d' }),
            h('div', { class: 'rail-brand-sub', text: 'Hobbies tracker' }))),
        h('nav', { class: 'rail-nav', 'aria-label': 'Main' },
          h('button', {
            class: 'rail-item',
            style: { width: '100%', background: 'var(--primary)', color: 'var(--on-primary)', marginBottom: '8px' },
            onclick: () => navigate('/new-hobby'),
          }, icon('plus', 20), h('span', { text: 'New hobby' })),
          NAV.map(navItem),
          h('div', { class: 'rail-divider', role: 'separator' }),
          h('div', { class: 'rail-section-label', text: 'Project management' }),
          WORK_NAV.map(navItem)),
        railFoot())),
    h('main', { class: 'main' },
      h('div', { class: `content ${screen.wide ? 'wide' : ''}` }, banner, screen.node),
    ),
    h('nav', { class: 'mobile-nav', 'aria-label': 'Main' }, MOBILE_NAV.map(mobileNavItem)),
    navToggleButton(),
  );

  // V17 §3: mark the synchronous swap so blur-commit handlers can skip the
  // render-caused blur of the outgoing focused input; restore the user's text
  // and caret onto the new element afterwards.
  withDomSwap(() => {
    root.replaceChildren(shell);
    restoreInnerScroll(innerScroll, shell);
    window.scrollTo(0, scroll);
    restoreFocus(focus, shell);
  });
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
