// App bootstrap: auth gate, Firestore wiring, routing and the render loop.

import { h } from './dom.js';
import { DEMO, isFirebaseConfigured } from './config.js';
import { applyTheme } from './theme.js';
import { initShell, renderApp } from './shell.js';
import { startRouter, route, currentRoute } from './router.js';
import { store, flushPublish, resetLocalState } from './store.js';
import { DOMAINS, parseSnapshot } from './snapshot.js';
import buildDemoSnapshot from './demo.js';
import { seedDemoAttachments } from './attachments.js';
import {
  initFirebase, watch, mergeWriteHobbies, mergeWriteManagement, readHobbies, readManagement,
  completeRedirectSignIn, signOutUser, friendlyAuthError, listAttachmentDocs, currentAuthUid,
} from './firebase.js';
import { loadingScreen, signInScreen, errorScreen } from './screens/signin.js';
import { todayScreen } from './screens/today.js';
import { hobbiesScreen } from './screens/hobbies.js';
import { detailScreen } from './screens/detail.js';
import { calendarScreen } from './screens/calendar.js';
import { dayScreen } from './screens/day.js';
import { settingsScreen } from './screens/settings.js';
import { tomorrowScreen } from './screens/tomorrow.js';
import { hobbyFormScreen } from './screens/hobby-form.js';
import { projectsScreen } from './screens/projects.js';
import { projectBoardScreen } from './screens/project-board.js';
import { notesScreen } from './screens/notes.js';
import { noteEditorScreen } from './screens/note-editor.js';

const root = document.getElementById('app');
let fatalError = null;
let authError = null;

function screenFor() {
  const current = currentRoute();
  if (!current?.handler) return { node: h('div', { class: 'card' }, 'Page not found'), wide: false };
  // Handlers receive the query string too (the ticket permalink uses ?ticket=).
  return current.handler(current.params, current.query || {});
}

function registerRoutes() {
  route('/today', () => todayScreen());
  route('/hobbies', () => hobbiesScreen());
  route('/hobby/:id', (params) => detailScreen(params.id));
  route('/calendar', () => calendarScreen());
  route('/day/:key', (params) => dayScreen(params.key));
  route('/tomorrow', () => tomorrowScreen());
  route('/new-hobby', () => hobbyFormScreen(null));
  route('/hobby/:id/edit', (params) => hobbyFormScreen(params.id));
  route('/projects', () => projectsScreen());
  route('/projects/:id', (params, query) => projectBoardScreen(params.id, query));
  route('/notes', () => notesScreen());
  route('/notes/:id', (params) => noteEditorScreen(params.id));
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
  seedDemoAttachments(); // in-memory bytes for the demo ticket's attachments
  store.db = parseSnapshot(buildDemoSnapshot());
  store.remoteState = 'ready';
  store.lastRemoteAt = Date.now();
  store.mode = 'demo';
  store.emit();
}

function applyRemote(data) {
  store.setRemote(data);
}

// Cross-tab auth isolation: signing out or switching accounts in one browser
// tab must never let another tab keep editing and publishing the previous
// account's data. Every auth transition broadcasts a marker; other tabs with a
// different signed-in account discard their pending local state and reload.
const AUTH_STORAGE_KEY = '90d:auth-changed';

function broadcastAuthChange(uid) {
  try {
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ uid: uid || null, at: Date.now() }));
  } catch { /* private mode / storage unavailable: the per-tab guards still apply */ }
}

function watchCrossTabAuth() {
  window.addEventListener('storage', (event) => {
    if (event.key !== AUTH_STORAGE_KEY) return;
    let nextUid = null;
    try { nextUid = JSON.parse(event.newValue || '{}').uid || null; } catch { nextUid = null; }
    if (nextUid === (store.user?.uid || null)) return;
    // Never publish the previous account's edits: drop them and reload clean.
    resetLocalState();
    store.user = null;
    location.reload();
  });
}

function startLive() {
  store.mode = 'live';
  store.remoteState = 'loading';
  store.emit();

  initFirebase();
  watchCrossTabAuth();

  store.onSignOut = async () => {
    try {
      await signOutUser();
    } catch (err) {
      authError = friendlyAuthError(err);
      render();
    }
  };
  store.onPublishHobbies = async (base, local) => {
    const uid = currentAuthUid();
    if (!uid) throw new Error('Not signed in');
    if (uid !== store.dataUid || uid !== store.user?.uid) {
      throw new Error('Your account changed in another tab — reload the page before saving.');
    }
    return mergeWriteHobbies(uid, base, local);
  };
  store.onPublishManagement = async (base, local) => {
    const uid = currentAuthUid();
    if (!uid) throw new Error('Not signed in');
    if (uid !== store.dataUid || uid !== store.user?.uid) {
      throw new Error('Your account changed in another tab — reload the page before saving.');
    }
    return mergeWriteManagement(uid, base, local);
  };
  store.refreshHobbies = async () => {
    const uid = store.user?.uid;
    if (!uid) return false;
    const data = await readHobbies(uid);
    if (!data) return false;
    store.setRemote(DOMAINS.HOBBY, data);
    return true;
  };
  store.refreshManagement = async () => {
    const uid = store.user?.uid;
    if (!uid) return false;
    const data = await readManagement(uid);
    if (!data) return false;
    store.setRemote(DOMAINS.MANAGEMENT, data);
    return true;
  };
  store.pullHobbies = async () => {
    const uid = store.user?.uid;
    if (!uid) return false;
    const data = await readHobbies(uid);
    if (!data) return false;
    return store.pullOnly(DOMAINS.HOBBY, data);
  };
  store.pullManagement = async () => {
    const uid = store.user?.uid;
    if (!uid) return false;
    const data = await readManagement(uid);
    if (!data) return false;
    return store.pullOnly(DOMAINS.MANAGEMENT, data);
  };

  // Migration from the old combined snapshot (schema 10): the first time we see
  // a management doc missing while `main` still contains project arrays, seed the
  // management domain from them and rewrite `main` hobby-only.
  let hobbyFirst;
  let managementFirst;
  let migrated = false;
  const hasLegacyProjects = (data) => Boolean(data) && ['projects', 'tickets', 'notes', 'noteRows']
    .some((key) => Array.isArray(data[key]) && data[key].length > 0);
  const maybeMigrate = () => {
    if (migrated || hobbyFirst === undefined || managementFirst !== null) return;
    if (!hasLegacyProjects(hobbyFirst)) return;
    migrated = true;
    store.seedManagement(hobbyFirst);
    store.markDirty(DOMAINS.HOBBY); // next hobbies write drops the project arrays from main
  };

  watch({
    onUser(user) {
      if (user) {
        // A different account means the in-memory data belongs to someone else:
        // discard it before listening to the new account's snapshots.
        const changedAccount = store.dataUid !== user.uid;
        if (changedAccount) {
          resetLocalState();
          hobbyFirst = undefined;
          managementFirst = undefined;
          migrated = false;
        }
        const previousUid = store.user?.uid || null;
        store.dataUid = user.uid;
        store.setUser({
          uid: user.uid,
          displayName: user.displayName,
          email: user.email,
          photoURL: user.photoURL,
        });
        store.mode = 'live';
        store.remoteState = 'loading';
        store.emit();
        if (previousUid !== user.uid) broadcastAuthChange(user.uid);
      } else {
        resetLocalState();
        store.user = null;
        store.mode = 'auth';
        store.emit();
        broadcastAuthChange(null);
      }
    },
    onHobbySnapshot(data, uid) {
      if (!store.user || uid !== store.user.uid || store.dataUid !== uid) return;
      hobbyFirst = data;
      store.setRemote(DOMAINS.HOBBY, data);
      maybeMigrate();
    },
    onManagementSnapshot(data, uid) {
      if (!store.user || uid !== store.user.uid || store.dataUid !== uid) return;
      managementFirst = data;
      store.setRemote(DOMAINS.MANAGEMENT, data);
      maybeMigrate();
      maybeRepairAttachments();
    },
    onError(message) {
      store.remoteError = message;
      store.domains[DOMAINS.HOBBY].remoteState = 'error';
      store.domains[DOMAINS.MANAGEMENT].remoteState = 'error';
      store.emit();
    },
  });

  completeRedirectSignIn().catch((err) => {
    authError = friendlyAuthError(err);
    store.emit();
  });
}

// V14.1 self-heal: one repair pass per live session. Ticket metadata can be
// stripped by an older client that does not know the `attachments` field; the
// attachment documents still exist, so re-attach them and publish the fix.
let attachmentRepairTried = false;
async function maybeRepairAttachments() {
  if (attachmentRepairTried || store.mode !== 'live' || !store.user) return;
  if (store.dataUid !== store.user.uid) return; // account changed: never touch the new account's data
  attachmentRepairTried = true;
  try {
    const records = await listAttachmentDocs(store.user.uid);
    if (!records.length) return;
    const repaired = store.repairAttachmentsFromRecords(records);
    if (repaired > 0) {
      console.info(`90d: re-attached attachment metadata to ${repaired} ticket(s)`);
    }
  } catch (err) {
    console.warn(`90d: attachment repair skipped: ${err?.message || err}`);
  }
}

function boot() {
  applyTheme();
  registerRoutes();
  initShell(root, screenFor);
  startRouter(() => render());
  window.addEventListener('90d:refresh', render);
  store.subscribe(render);

  // Flush edits when the tab is hidden; retry when connectivity returns.
  window.addEventListener('pagehide', flushPublish);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushPublish();
  });
  window.addEventListener('online', () => store.setOnline(true));
  window.addEventListener('offline', () => store.setOnline(false));

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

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
}

boot();
