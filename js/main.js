// App bootstrap: auth gate, Firestore wiring, routing and the render loop.

import { h } from './dom.js';
import { DEMO, isFirebaseConfigured } from './config.js';
import { applyTheme } from './theme.js';
import { initShell, renderApp } from './shell.js';
import { startRouter, route, currentRoute } from './router.js';
import { store, flushPublish } from './store.js';
import { parseSnapshot } from './snapshot.js';
import buildDemoSnapshot from './demo.js';
import {
  initFirebase, watch, publishPending, readMain, completeRedirectSignIn, signOutUser,
  friendlyAuthError,
} from './firebase.js';
import { loadingScreen, signInScreen, errorScreen } from './screens/signin.js';
import { todayScreen } from './screens/today.js';
import { hobbiesScreen } from './screens/hobbies.js';
import { detailScreen } from './screens/detail.js';
import { calendarScreen } from './screens/calendar.js';
import { dayScreen } from './screens/day.js';
import { settingsScreen } from './screens/settings.js';

const root = document.getElementById('app');
let fatalError = null;
let authError = null;

function screenFor() {
  const current = currentRoute();
  if (!current?.handler) return { node: h('div', { class: 'card' }, 'Page not found'), wide: false };
  return current.handler(current.params);
}

function registerRoutes() {
  route('/today', () => todayScreen());
  route('/hobbies', () => hobbiesScreen());
  route('/hobby/:id', (params) => detailScreen(params.id));
  route('/calendar', () => calendarScreen());
  route('/day/:key', (params) => dayScreen(params.key));
  route('/settings', () => settingsScreen());
  route('/', () => todayScreen());
}

let renderQueued = false;
function render() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    renderNow();
  });
}

function renderNow() {
  if (fatalError) {
    root.replaceChildren(errorScreen(fatalError));
    return;
  }
  if (store.mode === 'demo') {
    renderApp(currentRoute()?.name || '/today');
    return;
  }
  if (store.mode === 'live') {
    if (store.remoteState === 'loading') {
      root.replaceChildren(loadingScreen('Reading your synced data…'));
      return;
    }
    renderApp(currentRoute()?.name || '/today');
    return;
  }
  if (store.mode === 'boot') {
    root.replaceChildren(loadingScreen('Starting…'));
    return;
  }
  root.replaceChildren(signInScreen({ error: authError }));
}

function loadDemo() {
  store.db = parseSnapshot(buildDemoSnapshot());
  store.remoteState = 'ready';
  store.remoteUpdatedAt = Date.now();
  store.lastRemoteAt = Date.now();
  store.mode = 'demo';
  store.emit();
}

function applyRemote(data) {
  if (!data) {
    store.remoteState = 'empty';
    store.remoteError = null;
    store.emit();
    return;
  }
  const remoteUpdatedAt = Number(data.updatedAt) || 0;
  const authoritative = remoteUpdatedAt > store.lastPublishAt && !store.pendingExists;
  store.setRemote(data, { authoritative });
}

function startLive() {
  store.mode = 'live';
  store.remoteState = 'loading';
  store.emit();

  initFirebase();

  store.onSignOut = async () => {
    try {
      await signOutUser();
    } catch (err) {
      authError = friendlyAuthError(err);
      render();
    }
  };
  store.onPublish = async (snapshot) => {
    const uid = store.user?.uid;
    if (!uid) throw new Error('Not signed in');
    await publishPending(uid, snapshot);
  };
  store.refreshRemote = async () => {
    const uid = store.user?.uid;
    if (!uid) return;
    const data = await readMain(uid);
    if (data) applyRemote(data);
  };

  watch({
    onUser(user) {
      if (user) {
        store.setUser({
          uid: user.uid,
          displayName: user.displayName,
          email: user.email,
          photoURL: user.photoURL,
        });
        store.mode = 'live';
        store.remoteState = 'loading';
        store.emit();
      } else {
        store.user = null;
        store.mode = 'auth';
        store.emit();
      }
    },
    onSnapshotData(data) {
      if (!store.user) return;
      applyRemote(data);
    },
    onPending(exists) {
      store.pendingExists = exists;
      store.emit();
    },
    onError(message) {
      store.remoteState = 'error';
      store.remoteError = message;
      fatalError = null;
      store.emit();
    },
  });

  completeRedirectSignIn().catch((err) => {
    authError = friendlyAuthError(err);
    store.emit();
  });
}

function boot() {
  applyTheme();
  registerRoutes();
  initShell(root, screenFor);
  startRouter(() => render());
  window.addEventListener('90d:refresh', render);
  store.subscribe(render);

  // Best effort: queue unsaved edits when the tab is backgrounded or closed.
  window.addEventListener('pagehide', flushPublish);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushPublish();
  });

  if (DEMO) {
    if (!isFirebaseConfigured) fatalError = 'Firebase config is missing.';
    loadDemo();
    return;
  }
  if (!isFirebaseConfigured) {
    fatalError = 'Firebase web config is missing (web/js/config.js).';
    render();
    return;
  }
  startLive();
  render();

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

boot();
