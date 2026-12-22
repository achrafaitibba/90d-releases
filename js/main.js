// App bootstrap: auth gate, Firestore wiring, routing and the render loop.

import { h } from './dom.js';
import { DEMO, isFirebaseConfigured } from './config.js';
import { applyTheme } from './theme.js';
import { initShell, renderApp } from './shell.js';
import { startRouter, route, currentRoute } from './router.js';
import { store, flushPublish, resetLocalState, backfillCompletionSnapshots } from './store.js';
import { DOMAINS, parseSnapshot } from './snapshot.js';
import buildDemoSnapshot from './demo.js';
import { seedDemoAttachments } from './attachments.js';
import {
  initFirebase, watch, mergeWriteHobbies, mergeWriteManagement, readHobbies, readManagement,
  completeRedirectSignIn, signOutUser, friendlyAuthError, listAttachmentDocs, currentAuthUid,
} from './firebase.js';
import {
  authTransition, publishDecision, makeAccountChangedError, parseAuthMarker,
} from './auth-guard.js';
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
// One-shot cross-tab auth notice ({kind:'signedOutRemotely'|'changedAccount', ...}).
// Mirrored onto `store.authNotice` for shell.js; consumed by the sign-in screen.
let authNotice = null;
// Per-tab identity for `90d:auth-changed` markers and the moment this page
// booted: markers written before it are stale and ignored (never read on boot).
const AUTH_STORAGE_KEY = '90d:auth-changed';
const TAB_ID = `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const TAB_BOOT_AT = Date.now();
// R6: bounded one-shot fallback reload when the SDK hasn't reconciled the
// tab's auth with a marker after this long.
const AUTH_FALLBACK_RELOAD_MS = 1500;
// A sign-in/sign-out started from this tab is not "in another tab": `selfSignInAt`
// / `selfSignOutAt` mark the local action and are cleared by the matching auth
// transition (or its failure). The TTL is only a safety net for a stuck action.
const SELF_ACTION_TTL_MS = 2 * 60 * 1000;
// V14.1 attachment self-heal runs at most once per signed-in account load.
let attachmentRepairTried = false;
// Set when this tab initiates sign-out via the rail/Settings button, so the
// resulting onAuthStateChanged(null) is not labelled "signed out in another tab".
let selfSignOutAt = 0;
// The last cross-tab marker that triggered a freeze; a matching
// onAuthStateChanged transition is remote-driven and is not echoed back.
let pendingRemoteMarker = null;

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
  root.replaceChildren(signInScreen({ error: authError, notice: authNotice }));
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

// Cross-tab auth isolation (V16 §4.2 R6): Firebase's persisted session is the
// single browser-wide source of truth; `90d:auth-changed` is only a hint.
// Markers are broadcast on real auth transitions (explicit sign-in, sign-out,
// account switch) — never on a fresh tab restoring the session or a signed-out
// boot. A tab that sees a mismatching marker freezes/discards its pending edits
// immediately and lets `onAuthStateChanged` reconcile; only if the SDK still
// disagrees after a bounded wait does it reload (once) as a fallback.

function publishAuthNotice(notice) {
  authNotice = notice || null;
  store.authNotice = authNotice;
}

function broadcastAuthChange(uid, reason) {
  const payload = { uid: uid || null, at: Date.now(), tabId: TAB_ID, reason };
  try {
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(payload));
  } catch { /* private mode / storage unavailable: the SDK sync + write guards still apply */ }
}

function watchCrossTabAuth({ onMismatch }) {
  let fallbackTimer = null;
  let fallbackReloaded = false;
  const cancelFallback = () => {
    clearTimeout(fallbackTimer);
    fallbackTimer = null;
  };
  window.addEventListener('storage', (event) => {
    if (event.key !== AUTH_STORAGE_KEY) return;
    const marker = parseAuthMarker(event.newValue);
    if (!marker || marker.tabId === TAB_ID) return;
    // A marker written before this tab existed is stale: this tab's own auth
    // restore already reflects the current persisted session.
    if (marker.at < TAB_BOOT_AT) return;
    // A newer hint supersedes any pending fallback from an older one.
    cancelFallback();
    const authUid = currentAuthUid();
    const dataUid = store.dataUid || null;
    const storeUid = store.user?.uid || null;
    // Matching hint (uid, or signed-out null everywhere): nothing to do.
    if (marker.uid === authUid && marker.uid === dataUid && marker.uid === storeUid) return;
    // Hint only: freeze/discard pending edits now; onAuthStateChanged reconciles.
    pendingRemoteMarker = marker;
    onMismatch(marker);
    // Bounded one-shot fallback: reload only if the actual auth uid still
    // disagrees with the marker once the SDK has had time to sync.
    if (fallbackReloaded) return;
    fallbackTimer = setTimeout(() => {
      fallbackTimer = null;
      if (currentAuthUid() === (marker.uid || null)) return; // SDK reconciled
      fallbackReloaded = true;
      location.reload();
    }, AUTH_FALLBACK_RELOAD_MS);
  });
  return { cancelFallback };
}

// V16 R4: one decision function for everything that reads/writes on behalf of
// the loaded account (publish callbacks, refresh/pull, attachment repair).
function currentPublishDecision() {
  return publishDecision({
    mode: store.mode,
    dataUid: store.dataUid || null,
    storeUid: store.user?.uid || null,
    authUid: currentAuthUid(),
  });
}

// A direct read/write for `uid` is only allowed while the tab is live, not
// frozen by a cross-tab auth hint, and auth + loaded-data + cached-user agree.
function canActAsCurrent(uid) {
  if (!uid || store.sessionConflict) return false;
  if (!currentPublishDecision().allowed) return false;
  return currentAuthUid() === uid && store.dataUid === uid && store.user?.uid === uid;
}

// Publish callbacks: refuse with the clear `account-changed` error instead of
// letting a stale tab write the previous account's data (R4).
function assertPublishAllowed() {
  if (store.mode !== 'live') throw new Error('Not signed in');
  const decision = currentPublishDecision();
  if (store.sessionConflict || !decision.allowed) {
    if (decision.reason === 'signed-out' && !store.dataUid && !store.sessionConflict) {
      throw new Error('Not signed in');
    }
    throw makeAccountChangedError();
  }
  return currentAuthUid();
}

function startLive() {
  store.mode = 'live';
  store.remoteState = 'loading';
  store.emit();

  initFirebase();
  // V16 R4: the store's publish timer checks the *actual* Firebase auth uid via
  // this hook (web-core owns the refusal in publishNow; main.js owns the value).
  store.authUid = () => currentAuthUid();
  store.sessionConflict = null;
  store.authNotice = authNotice;

  let hobbyFirst;
  let managementFirst;
  let migrated = false;
  const resetLiveState = () => {
    resetLocalState();
    hobbyFirst = undefined;
    managementFirst = undefined;
    migrated = false;
    attachmentRepairTried = false;
  };

  const authHints = watchCrossTabAuth({
    // R6 hint only: freeze/discard pending edits and loaded data immediately;
    // onAuthStateChanged (driven by Firebase's own persistence sync) decides
    // whether the tab signs out or switches account. Never reload from here.
    onMismatch(marker) {
      resetLiveState();
      store.sessionConflict = { uid: marker.uid || null, at: marker.at, reason: marker.reason };
      store.emit();
    },
  });

  store.onSignOut = async () => {
    selfSignOutAt = Date.now();
    try {
      await signOutUser();
    } catch (err) {
      selfSignOutAt = 0;
      authError = friendlyAuthError(err);
      render();
    }
  };
  store.onPublishHobbies = async (base, local) => mergeWriteHobbies(assertPublishAllowed(), base, local);
  store.onPublishManagement = async (base, local) => mergeWriteManagement(assertPublishAllowed(), base, local);
  store.refreshHobbies = async () => {
    const uid = currentAuthUid();
    if (!uid || !canActAsCurrent(uid)) return false;
    const data = await readHobbies(uid);
    if (!data || !canActAsCurrent(uid)) return false;
    store.setRemote(DOMAINS.HOBBY, data);
    // V17 §2.1 #7: live remote snapshots freeze legacy completed reviews once
    // (idempotent; no-op when everything already has a snapshot).
    backfillCompletionSnapshots();
    return true;
  };
  store.refreshManagement = async () => {
    const uid = currentAuthUid();
    if (!uid || !canActAsCurrent(uid)) return false;
    const data = await readManagement(uid);
    if (!data || !canActAsCurrent(uid)) return false;
    store.setRemote(DOMAINS.MANAGEMENT, data);
    return true;
  };
  store.pullHobbies = async () => {
    const uid = currentAuthUid();
    if (!uid || !canActAsCurrent(uid)) return false;
    const data = await readHobbies(uid);
    if (!data || !canActAsCurrent(uid)) return false;
    const adopted = store.pullOnly(DOMAINS.HOBBY, data);
    if (adopted) backfillCompletionSnapshots();
    return adopted;
  };
  store.pullManagement = async () => {
    const uid = currentAuthUid();
    if (!uid || !canActAsCurrent(uid)) return false;
    const data = await readManagement(uid);
    if (!data || !canActAsCurrent(uid)) return false;
    return store.pullOnly(DOMAINS.MANAGEMENT, data);
  };

  // Migration from the old combined snapshot (schema 10): the first time we see
  // a management doc missing while `main` still contains project arrays, seed the
  // management domain from them and rewrite `main` hobby-only.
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
      const previousUid = store.user?.uid || null;
      const nextUid = user?.uid || null;
      // R3/R6: decide what this transition means before mutating any state.
      const transition = authTransition({ prevUid: previousUid, nextUid, mode: store.mode });
      const hadConflict = Boolean(store.sessionConflict);
      // Any real auth event resolves a cross-tab freeze: onAuthStateChanged is
      // the authority; the marker was only a hint.
      store.sessionConflict = null;
      const remoteDriven = Boolean(pendingRemoteMarker) && pendingRemoteMarker.uid === nextUid;
      pendingRemoteMarker = null;
      // The SDK reconciled the hint: any pending fallback reload is obsolete.
      if (remoteDriven) authHints.cancelFallback();
      if (user) {
        // A different account means the in-memory data belongs to someone else:
        // discard it before the new account's snapshots are adopted (R5).
        const changedAccount = store.dataUid !== user.uid;
        if (transition.reset || changedAccount || hadConflict) resetLiveState();
        store.dataUid = user.uid;
        store.mode = 'live';
        store.remoteState = 'loading';
        authError = null;
        // One-shot notice for account switches / remote sign-ins. A sign-in
        // started on this tab's own sign-in screen shows no remote notice.
        const selfSignIn = Boolean(store.selfSignInAt) && Date.now() - store.selfSignInAt < SELF_ACTION_TTL_MS;
        delete store.selfSignInAt;
        let notice = null;
        if (transition.reason === 'switch') {
          notice = { kind: 'changedAccount', uid: user.uid, name: user.displayName || user.email || '' };
        } else if (transition.reason === 'signin' && !selfSignIn) {
          notice = { kind: 'changedAccount', uid: user.uid, name: user.displayName || user.email || '' };
        }
        publishAuthNotice(notice);
        store.setUser({
          uid: user.uid,
          displayName: user.displayName,
          email: user.email,
          photoURL: user.photoURL,
        });
        store.emit();
        // R6: broadcast only real transitions; a remote-driven transition is
        // already known to the other tabs (no marker echo / reload storm).
        if (transition.broadcast && !remoteDriven) broadcastAuthChange(user.uid, transition.reason);
        selfSignOutAt = 0;
      } else {
        // Real sign-out, signed-out boot, or the pre-result null of a redirect
        // sign-in (the last two are not transitions and never broadcast).
        if (transition.reset || store.dataUid !== null || hadConflict) resetLiveState();
        const selfInitiated = Boolean(selfSignOutAt) && Date.now() - selfSignOutAt < SELF_ACTION_TTL_MS;
        selfSignOutAt = 0;
        const remoteSignOut = transition.reason === 'signout' && !selfInitiated;
        delete store.selfSignInAt;
        store.user = null;
        store.mode = 'auth';
        authError = null;
        publishAuthNotice(remoteSignOut ? { kind: 'signedOutRemotely' } : null);
        store.emit();
        if (transition.broadcast && !remoteDriven) broadcastAuthChange(null, transition.reason);
      }
    },
    onHobbySnapshot(data, uid) {
      if (!store.user || uid !== store.user.uid || store.dataUid !== uid) return;
      if (currentAuthUid() !== uid) return;
      hobbyFirst = data;
      store.setRemote(DOMAINS.HOBBY, data);
      // V17 §2.1 #7: backfill legacy completed reviews on every live snapshot
      // (no-op unless one is missing its frozen percentage); demo never lands
      // here because loadDemo() seeds the DB directly.
      backfillCompletionSnapshots();
      maybeMigrate();
    },
    onManagementSnapshot(data, uid) {
      if (!store.user || uid !== store.user.uid || store.dataUid !== uid) return;
      if (currentAuthUid() !== uid) return;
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

// V14.1 self-heal: one repair pass per signed-in account load. Ticket metadata
// can be stripped by an older client that does not know the `attachments`
// field; the attachment documents still exist, so re-attach them and publish
// the fix. V16: only while auth + dataUid + user still agree (before and after
// the read), so a stale tab never repairs the wrong account.
async function maybeRepairAttachments() {
  if (attachmentRepairTried || store.mode !== 'live' || !store.user) return;
  const uid = currentAuthUid();
  if (!uid || !canActAsCurrent(uid)) return;
  attachmentRepairTried = true;
  try {
    const records = await listAttachmentDocs(uid);
    if (!records.length || !canActAsCurrent(uid)) return;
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
