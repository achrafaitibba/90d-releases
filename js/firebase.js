// Firebase bootstrap: Google sign-in, the bidirectional snapshot sync and the
// versioned backup layer (docs/SYNC_V2.md "Backups").
//
// Sync V2: both the web client and the Android app read and write
// `users/{uid}/sync/main` and `users/{uid}/sync/management` inside a Firestore
// transaction using a three-way merge (base, local, remote). Web writes land
// immediately; the phone pulls them on app open / resume / periodic sync.
//
// Backups are additive. Every content-changing write first stores the previous
// remote snapshot in `users/{uid}/backups_hobbies|backups_management/{versionId}`
// and updates the retention manifest `users/{uid}/backup_meta/manifest` inside
// the same transaction, so the backup and the write are atomic. The live
// document format and the merge rules are unchanged.
//
// NOTE: `users/{uid}/backup_meta` (as named in the design doc) is a collection
// path in Firestore — a manifest needs a document path, so the agreed manifest
// document is `users/{uid}/backup_meta/manifest` (shared with Android).
//
// Rollout fallback: if the deployed Firestore rules do not allow the backup
// paths yet (PERMISSION_DENIED), the client probes `backup_meta` once and then
// keeps syncing through the legacy path — the transaction never reads/writes
// backup documents, the safety guard still runs, and Settings shows a
// non-blocking warning until the rules are published.

import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import {
  initializeAuth, browserLocalPersistence, indexedDBLocalPersistence, browserPopupRedirectResolver,
  onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  getRedirectResult, signOut,
} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import {
  getFirestore, doc, onSnapshot, getDoc, getDocs, collection, setDoc, deleteDoc, runTransaction, writeBatch,
} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';

import { DEMO, firebaseConfig, SNAPSHOT_SCHEMA } from './config.js';
import { store } from './store.js';
import { isAccountChangedError, makeAccountChangedError, publishDecision } from './auth-guard.js';
import {
  DOMAINS, snapshotBytes,
  BACKUP_DOC_MAX_BYTES, BACKUP_REASONS, backupCollectionName, backupHash,
  domainRecordCount, guardBlockMessage, normaliseBackupManifest,
  planBackupDeletion, planBackupWrite, planMergeWrite, readDomainManifest,
  validateBackupForRestore, withDomainManifest,
} from './snapshot.js';
import {
  base64Clean, demoDeleteAttachment, demoFetchAttachment, demoListAttachments, demoUploadAttachment,
  safeAttachmentName, safeMime,
} from './attachments.js';

// Manifest document path (see the note above; shared with Android).
const BACKUP_META_COLLECTION = 'backup_meta';
const BACKUP_META_DOC_ID = 'manifest';

export const BACKUP_RULES_MESSAGE = 'Cloud backups need the updated Firestore rules. Publish firestore.rules (backup_meta and backups_* paths), then try again.';
const BACKUP_RULES_ERROR_CODE = 'backup-rules-missing';

const MAIN_DOC_MAX_BYTES = 900 * 1024;
const CLEANUP_BATCH_SIZE = 400;
// A user action (import/clear) marks the next write as an explicit destructive
// write; the bypass is one-shot and only valid for a couple of minutes (the UI
// flushes the write immediately).
const WRITE_OVERRIDE_TTL_MS = 2 * 60 * 1000;

let app = null;
let auth = null;
let firestore = null;
let unsubMain = null;
let unsubManagement = null;

/** domain -> { reason, forceBackup, until } for explicit destructive writes. */
const writeOverrides = new Map();

export function initFirebase() {
  // Auth is initialised exactly once with a single persistence order (V16 §4):
  // localStorage first, so the SDK's cross-tab listener watches the same backend
  // that sign-in/sign-out write (instant, accurate `currentAuthUid()` in every
  // tab; no per-load IndexedDB↔localStorage migration). IndexedDB is the
  // fallback when localStorage is unavailable (its ~800 ms poll then syncs
  // cross-tab). `initializeAuth` must never run twice for the same app: the
  // sign-in button and the backup tests call `initFirebase()` again only to
  // reset the backup-probe caches below.
  if (!app) {
    app = initializeApp(firebaseConfig);
    auth = initializeAuth(app, {
      persistence: [browserLocalPersistence, indexedDBLocalPersistence],
      popupRedirectResolver: browserPopupRedirectResolver,
    });
    firestore = getFirestore(app);
  }
  backupAccessAvailable = false;
  backupAccessUid = '';
  backupAccessProbe = null;
  return { app, auth, firestore };
}

export { ACCOUNT_CHANGED_CODE, ACCOUNT_CHANGED_MESSAGE, isAccountChangedError } from './auth-guard.js';

export function friendlyAuthError(err) {
  const code = err?.code || '';
  switch (code) {
    case 'auth/unauthorized-domain':
      return 'This domain is not authorised for sign-in. Add 90d.achrafaitibba.com in Firebase Console → Authentication → Settings → Authorized domains.';
    case 'auth/popup-blocked':
      return 'Your browser blocked the sign-in popup. Allow popups for this site and try again.';
    case 'auth/popup-closed-by-user':
      return 'Sign-in was cancelled.';
    case 'auth/cancelled-popup-request':
      return null;
    case 'auth/operation-not-allowed':
      return 'Google sign-in is not enabled for this Firebase project (Authentication → Sign-in method → Google).';
    case 'auth/network-request-failed':
      return 'Network error while signing in. Check your connection and try again.';
    default:
      return err?.message || 'Sign-in failed.';
  }
}

export async function signIn() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    await signInWithPopup(auth, provider);
  } catch (err) {
    if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment'].includes(err?.code)) {
      await signInWithRedirect(auth, provider);
      return;
    }
    throw err;
  }
}

export async function completeRedirectSignIn() {
  try {
    await getRedirectResult(auth);
  } catch (err) {
    throw err;
  }
}

export async function signOutUser() {
  await signOut(auth);
}

/**
 * V14.4: the **actual** signed-in uid at publish time. The store's cached
 * `store.user` can lag behind a sign-out/sign-in that happened in another tab;
 * no write may ever go out for a uid different from the data being written.
 */
export function currentAuthUid() {
  return auth?.currentUser?.uid || null;
}

/**
 * V16 R4: the account a *direct* read/write may target from this tab. The live
 * auth uid is usable only while the loaded data (`store.dataUid`) and the cached
 * user (`store.user`) belong to it; demo mode has no auth and uses `'demo'`.
 * Returns null when signed out, switched or frozen — callers must refuse (show
 * the `account-changed` message) instead of writing under a stale uid.
 */
export function activeWriteUid() {
  // Demo mode has no auth: direct attachment helpers use the in-memory 'demo'
  // map. (A `?demo=1` page is never live; the extra mode check keeps the Node/
  // browser fakes that simulate live state on a demo page working.)
  if (DEMO && store.mode !== 'live') return 'demo';
  const authUid = currentAuthUid();
  const decision = publishDecision({
    mode: store.mode,
    dataUid: store.dataUid || null,
    storeUid: store.user?.uid || null,
    authUid,
  });
  return decision.allowed ? authUid : null;
}

/** True when `uid` is the account this tab may currently act as. */
export function canWriteAs(uid) {
  return Boolean(uid) && activeWriteUid() === uid;
}

/**
 * V16 R4 last line of defence: every mutating Firestore helper calls this
 * before touching the network. Throws `account-changed` when the tab is no
 * longer authenticated as `uid` (signed out or switched in another tab), so a
 * stale tab can never persist the previous account's data.
 */
export function assertActiveUid(uid) {
  const current = currentAuthUid();
  if (!current || !uid || current !== uid) throw makeAccountChangedError();
  return uid;
}

export function watch({ onUser, onHobbySnapshot, onManagementSnapshot, onError }) {
  onAuthStateChanged(auth, (user) => {
    if (unsubMain) { unsubMain(); unsubMain = null; }
    if (unsubManagement) { unsubManagement(); unsubManagement = null; }
    onUser(user);
    if (!user) return;
    const handleError = (err) => {
      onError(err?.code === 'permission-denied'
        ? 'Firestore denied access to your data. Check that Firestore rules allow users/{uid}/sync/{doc} for the signed-in user.'
        : `Could not read synced data: ${err?.message || err}`);
    };
    unsubMain = onSnapshot(
      doc(firestore, 'users', user.uid, 'sync', 'main'),
      (snap) => onHobbySnapshot(snap.exists() ? (snap.data() || null) : null, user.uid),
      handleError,
    );
    unsubManagement = onSnapshot(
      doc(firestore, 'users', user.uid, 'sync', 'management'),
      (snap) => onManagementSnapshot(snap.exists() ? (snap.data() || null) : null, user.uid),
      handleError,
    );
  });
}

// ------------------------------------------------------------------ refs

function mainDocRef(uid, docName) {
  return doc(firestore, 'users', uid, 'sync', docName);
}

function backupMetaRef(uid) {
  return doc(firestore, 'users', uid, BACKUP_META_COLLECTION, BACKUP_META_DOC_ID);
}

function backupDocRef(uid, domain, versionId) {
  return doc(firestore, 'users', uid, backupCollectionName(domain), versionId);
}

function docNameForDomain(domain) {
  return domain === DOMAINS.MANAGEMENT ? 'management' : 'main';
}

// ----------------------------------------------------------------- errors

export function isSyncGuardError(err) {
  return Boolean(err && err.code === 'sync-guard');
}

export function isBackupTooLargeError(err) {
  return Boolean(err && err.code === 'backup-too-large');
}

function makeSyncGuardError(guard, { backupsAvailable = true } = {}) {
  const err = new Error(guardBlockMessage(guard, { backupsAvailable }));
  err.name = 'SyncGuardError';
  err.code = 'sync-guard';
  err.guard = guard;
  return err;
}

function isPermissionDeniedError(err) {
  const code = err?.code || '';
  return code === 'permission-denied'
    || code === 'firestore/permission-denied'
    || /missing or insufficient permissions|permission.denied/i.test(err?.message || '');
}

/** Friendly "rules not deployed yet" error used by the backup APIs. */
export function isBackupRulesError(err) {
  return Boolean(err && err.code === BACKUP_RULES_ERROR_CODE);
}

function makeBackupRulesError(cause) {
  const err = new Error(BACKUP_RULES_MESSAGE);
  err.name = 'BackupRulesMissingError';
  err.code = BACKUP_RULES_ERROR_CODE;
  err.cause = cause;
  return err;
}

/** Run a backup API call, translating PERMISSION_DENIED into the rules message. */
async function withBackupRulesError(fn) {
  try {
    return await fn();
  } catch (err) {
    if (isPermissionDeniedError(err)) throw makeBackupRulesError(err);
    throw err;
  }
}

// Backup-access probe: positive result cached per session; a PERMISSION_DENIED
// is deliberately NOT cached so the next sync retries (rules may be deployed).
let backupAccessAvailable = false;
let backupAccessUid = '';
let backupAccessProbe = null;

/**
 * Probe whether the deployed Firestore rules allow the backup paths (one
 * read of `backup_meta/manifest`). Returns true when available, false on
 * PERMISSION_DENIED. Other errors are rethrown so a transient network problem
 * is never mistaken for "rules missing".
 */
export async function probeBackupAccess(uid) {
  if (!uid) return false;
  if (backupAccessUid !== uid) {
    backupAccessUid = uid;
    backupAccessAvailable = false;
    backupAccessProbe = null;
  }
  if (backupAccessAvailable) return true;
  if (backupAccessProbe) return backupAccessProbe;
  backupAccessProbe = (async () => {
    try {
      await getDoc(backupMetaRef(uid));
      backupAccessAvailable = true;
      return true;
    } catch (err) {
      if (isPermissionDeniedError(err)) return false; // retried by the next sync
      throw err;
    } finally {
      backupAccessProbe = null;
    }
  })();
  return backupAccessProbe;
}

/** Non-blocking status for Settings: { available: true|false|null, message }. */
export async function checkBackupAccess(uid) {
  try {
    const available = await probeBackupAccess(uid);
    return available
      ? { available: true, message: '' }
      : { available: false, message: BACKUP_RULES_MESSAGE };
  } catch (err) {
    return { available: null, message: `Could not check cloud backup access: ${err?.message || err}` };
  }
}

function makeBackupTooLargeError(bytes) {
  const err = new Error(
    `Backup snapshot is ~${Math.round(bytes / 1024)} KB, over the ${Math.round(BACKUP_DOC_MAX_BYTES / 1024)} KB safety budget. `
    + 'The sync was aborted and nothing was changed — prune old data before syncing again.',
  );
  err.name = 'BackupTooLargeError';
  err.code = 'backup-too-large';
  err.bytes = bytes;
  return err;
}

function makeSnapshotTooLargeError(bytes) {
  const err = new Error(`Snapshot is ~${Math.round(bytes / 1024)} KB, close to Firestore's 1 MiB document limit. Prune old data or move to per-record documents.`);
  err.name = 'SnapshotTooLargeError';
  err.code = 'snapshot-too-large';
  err.bytes = bytes;
  return err;
}

// ------------------------------------------------- explicit write bypass

/**
 * Mark the next write of `domain` as an explicit destructive action (import,
 * clear, restore-to-local). The sync transaction then skips the safety guard
 * and, when `forceBackup`, forces a backup of the previous remote with `reason`.
 * Strictly one-shot: the next transaction consumes it (the Settings UI flushes
 * the pending write immediately so an ordinary edit cannot use it).
 */
export function bypassNextWrite(domain, { reason = BACKUP_REASONS.PRE_IMPORT, forceBackup = true } = {}) {
  writeOverrides.set(domain, {
    reason,
    forceBackup: Boolean(forceBackup),
    until: Date.now() + WRITE_OVERRIDE_TTL_MS,
  });
}

/** True when a one-shot destructive-write bypass is pending for `domain`. */
export function hasWriteOverride(domain) {
  const override = writeOverrides.get(domain);
  if (!override) return false;
  if (Date.now() > override.until) { writeOverrides.delete(domain); return false; }
  return true;
}

function takeWriteOverride(domain) {
  const override = writeOverrides.get(domain);
  if (!override) return null;
  writeOverrides.delete(domain);
  if (Date.now() > override.until) return null;
  return override;
}

// ------------------------------------------------------- post-commit cleanup

/** Delete pruned backup documents after the transaction; failures only log. */
async function cleanupBackupDocs(uid, domain, prunedIds) {
  if (!Array.isArray(prunedIds) || prunedIds.length === 0) return;
  try {
    for (let i = 0; i < prunedIds.length; i += CLEANUP_BATCH_SIZE) {
      // Account changed while the commit was in flight: leave the old account's
      // pruned documents for its next write rather than deleting under a new auth.
      if (currentAuthUid() !== uid) {
        console.warn(`Backup cleanup for ${domain} skipped: account changed in another tab.`);
        return;
      }
      const batch = writeBatch(firestore);
      for (const id of prunedIds.slice(i, i + CLEANUP_BATCH_SIZE)) {
        batch.delete(backupDocRef(uid, domain, id));
      }
      await batch.commit();
    }
  } catch (err) {
    // Cleanup must never fail a sync; the manifest already stopped referencing
    // these documents and they are simply retried on a later transaction.
    console.warn(`Backup cleanup for ${domain} failed (ignored): ${err?.message || err}`);
  }
}

// --------------------------------------------------------------- sync write

function fatalToError(fatal) {
  if (fatal?.code === 'backup-too-large') return makeBackupTooLargeError(fatal.bytes);
  return makeSnapshotTooLargeError(fatal?.bytes);
}

/**
 * One merge/write transaction. `backupsEnabled = false` is the rules-missing
 * rollout fallback: the transaction reads only the live document (no
 * backup_meta read and no backup_* writes) while the safety guard still runs.
 */
async function runMergeWriteTransaction(uid, docName, domain, base, local, { override, backupsEnabled }) {
  return runTransaction(firestore, async (tx) => {
    assertActiveUid(uid);
    const mainRef = mainDocRef(uid, docName);
    const mainSnap = await tx.get(mainRef);
    let metaRef = null;
    let manifest = {};
    if (backupsEnabled) {
      metaRef = backupMetaRef(uid);
      const metaSnap = await tx.get(metaRef);
      manifest = metaSnap.exists() ? (metaSnap.data() || {}) : {};
    }
    const remote = mainSnap.exists() ? (mainSnap.data() || null) : null;

    const plan = await planMergeWrite({
      domain,
      base,
      local,
      remote,
      remoteExists: mainSnap.exists(),
      manifest,
      now: Date.now(),
      override,
      writer: 'web',
      backupsEnabled,
    });
    if (plan.fatal) throw fatalToError(plan.fatal);
    // Final auth check right before buffering the writes: an account change
    // during the reads/merge must abort the transaction, never commit under the
    // previous account's token.
    assertActiveUid(uid);
    // The backup + manifest are committed atomically with the live write. A
    // guard block deliberately writes them and skips the live document.
    if (plan.backupDoc && metaRef) {
      tx.set(backupDocRef(uid, domain, plan.backupId), plan.backupDoc);
      tx.set(metaRef, plan.nextManifest);
    }
    if (plan.willWrite) tx.set(mainRef, plan.next);
    return { next: plan.next, prunedIds: plan.prunedIds, blocked: plan.blocked, backupsEnabled };
  });
}

/**
 * Resolve whether backups can be used for this write. A transient probe error
 * must not disable backups silently (or break sync): attempt the normal path
 * and let the transaction report any real connectivity problem.
 */
async function resolveBackupsEnabled(uid) {
  try {
    return await probeBackupAccess(uid);
  } catch (err) {
    console.warn(`Backup access probe failed (${err?.message || err}); syncing without a fresh probe.`);
    return true;
  }
}

/**
 * Transactional three-way merge + write for one sync domain, guarded by the
 * safety checks and preceded by a versioned backup of the previous remote.
 * Returns the snapshot that ended up in Firestore; the caller adopts it as its
 * new local copy and base.
 *
 * The policy itself (merge, guard, backup due/retention) lives in the pure
 * `planMergeWrite()` helper in snapshot.js; this function only performs the
 * Firestore reads/writes inside one transaction. If the backup probe says the
 * rules are not deployed yet, the write is retried without any backup access so
 * sync keeps working until the rules are published.
 */
async function mergeWriteDomain(uid, docName, domain, base, local) {
  assertActiveUid(uid);
  const override = takeWriteOverride(domain);
  const backupsEnabled = await resolveBackupsEnabled(uid);
  let outcome;
  if (backupsEnabled) {
    try {
      outcome = await runMergeWriteTransaction(uid, docName, domain, base, local, { override, backupsEnabled: true });
    } catch (err) {
      // Rules may have changed between the probe and the transaction (or the
      // positive cache is stale). Retry once through the legacy path; the main
      // write must never be blocked by a missing backup permission.
      if (!isPermissionDeniedError(err)) throw err;
      outcome = await runMergeWriteTransaction(uid, docName, domain, base, local, { override, backupsEnabled: false });
    }
  } else {
    outcome = await runMergeWriteTransaction(uid, docName, domain, base, local, { override, backupsEnabled: false });
  }

  await cleanupBackupDocs(uid, domain, outcome.prunedIds);
  // A guard block committed its guard_block backup above (when backups are
  // available) and did not touch the live document: surface a clear error.
  if (outcome.blocked) throw makeSyncGuardError(outcome.blocked, { backupsAvailable: outcome.backupsEnabled });
  return outcome.next;
}

/** Hobbies domain → sync/main. */
export function mergeWriteHobbies(uid, base, local) {
  assertActiveUid(uid);
  return mergeWriteDomain(uid, 'main', DOMAINS.HOBBY, base, local);
}

/** Projects/notes domain → sync/management. */
export function mergeWriteManagement(uid, base, local) {
  assertActiveUid(uid);
  return mergeWriteDomain(uid, 'management', DOMAINS.MANAGEMENT, base, local);
}

// --------------------------------------------------------------- backup API

/** Read the retention manifest for one domain (no snapshot downloads). */
export function listBackups(uid, domain) {
  return withBackupRulesError(async () => {
    const snap = await getDoc(backupMetaRef(uid));
    return readDomainManifest(snap.exists() ? (snap.data() || {}) : {}, domain);
  });
}

/** Read both domain manifests at once (Settings → Backups). */
export function listBackupManifests(uid) {
  return withBackupRulesError(async () => {
    const snap = await getDoc(backupMetaRef(uid));
    return normaliseBackupManifest(snap.exists() ? (snap.data() || {}) : {});
  });
}

/** Fetch one backup document (for restore / export); null if it was pruned. */
export function getBackup(uid, domain, versionId) {
  if (!versionId) return Promise.resolve(null);
  return withBackupRulesError(async () => {
    const snap = await getDoc(backupDocRef(uid, domain, versionId));
    return snap.exists() ? (snap.data() || null) : null;
  });
}

/**
 * Manual "Backup now": force a backup of the current remote snapshot. Skips
 * creating a duplicate when the remote hash equals the last backed-up hash.
 * Surfaces the friendly "rules missing" error when backup access is denied.
 */
export function backupNow(uid, domain, reason = BACKUP_REASONS.MANUAL) {
  assertActiveUid(uid);
  return withBackupRulesError(async () => {
    const outcome = await runTransaction(firestore, async (tx) => {
      assertActiveUid(uid);
      const mainRef = mainDocRef(uid, docNameForDomain(domain));
      const metaRef = backupMetaRef(uid);
      const mainSnap = await tx.get(mainRef);
      const metaSnap = await tx.get(metaRef);
      const remote = mainSnap.exists() ? (mainSnap.data() || null) : null;
      if (!remote) throw new Error('Nothing to back up yet — this domain has no synced data.');
      if (domainRecordCount(domain, remote) === 0) throw new Error('Nothing to back up yet — this domain is empty.');
      const manifest = metaSnap.exists() ? (metaSnap.data() || {}) : {};
      const domainManifest = readDomainManifest(manifest, domain);
      const now = Date.now();
      const hash = await backupHash(remote);
      const plan = planBackupWrite({
        domain,
        snapshot: remote,
        domainManifest,
        now,
        force: true,
        reason,
        hash,
        bytes: snapshotBytes(remote),
      });
      if (!plan.create) {
        return { skipped: true, identical: plan.identical, entry: null, prunedIds: [], manifest: domainManifest };
      }
      const backupBytes = snapshotBytes(plan.doc);
      if (backupBytes > BACKUP_DOC_MAX_BYTES) throw makeBackupTooLargeError(backupBytes);
      assertActiveUid(uid);
      tx.set(backupDocRef(uid, domain, plan.entry.id), plan.doc);
      tx.set(metaRef, withDomainManifest(manifest, domain, plan.manifest));
      return { skipped: false, identical: false, entry: plan.entry, prunedIds: plan.prunedIds, manifest: plan.manifest };
    });

    await cleanupBackupDocs(uid, domain, outcome.prunedIds);
    return outcome;
  });
}

/**
 * Restore one backup: force a pre_restore backup of the current remote, then
 * write the selected snapshot back to the live document with a fresh
 * `updatedAt` and update the manifest — all in one transaction. The caller
 * adopts the returned snapshot locally (store.pullOnly) and sets it as base.
 * Surfaces the friendly "rules missing" error when backup access is denied.
 */
export function restoreBackup(uid, domain, versionId) {
  assertActiveUid(uid);
  return withBackupRulesError(async () => {
    const backupSnap = await getDoc(backupDocRef(uid, domain, versionId));
    if (!backupSnap.exists()) {
      throw new Error('That backup no longer exists on the server (it may have been pruned). Nothing was changed.');
    }
    const backup = backupSnap.data() || {};
    const problem = validateBackupForRestore(domain, backup);
    if (problem) throw new Error(problem);

    const outcome = await runTransaction(firestore, async (tx) => {
      assertActiveUid(uid);
      const mainRef = mainDocRef(uid, docNameForDomain(domain));
      const metaRef = backupMetaRef(uid);
      const mainSnap = await tx.get(mainRef);
      const metaSnap = await tx.get(metaRef);
      const remote = mainSnap.exists() ? (mainSnap.data() || null) : null;
      const manifest = metaSnap.exists() ? (metaSnap.data() || {}) : {};
      const domainManifest = readDomainManifest(manifest, domain);
      const now = Date.now();

      const restored = { ...backup.snapshot, updatedAt: now, isMain: false };
      restored.schemaVersion = Math.max(Number(restored.schemaVersion) || 0, SNAPSHOT_SCHEMA);
      const restoredBytes = snapshotBytes(restored);
      if (restoredBytes > MAIN_DOC_MAX_BYTES) throw makeSnapshotTooLargeError(restoredBytes);

      let prunedIds = [];
      let preRestore = null;
      if (remote && domainRecordCount(domain, remote) > 0) {
        const remoteHash = await backupHash(remote);
        const plan = planBackupWrite({
          domain,
          snapshot: remote,
          domainManifest,
          now,
          force: true,
          reason: BACKUP_REASONS.PRE_RESTORE,
          hash: remoteHash,
          bytes: snapshotBytes(remote),
        });
        if (plan.create) {
          const backupBytes = snapshotBytes(plan.doc);
          if (backupBytes > BACKUP_DOC_MAX_BYTES) throw makeBackupTooLargeError(backupBytes);
          assertActiveUid(uid);
          tx.set(backupDocRef(uid, domain, plan.entry.id), plan.doc);
          tx.set(metaRef, withDomainManifest(manifest, domain, plan.manifest));
          prunedIds = plan.prunedIds;
          preRestore = plan.entry;
        }
      }

      assertActiveUid(uid);
      tx.set(mainRef, restored);
      return { snapshot: restored, preRestore, prunedIds, backupId: versionId };
    });

    await cleanupBackupDocs(uid, domain, outcome.prunedIds);
    return outcome;
  });
}

/**
 * Delete selected backups of one domain (Settings → Backups, v14). One
 * transaction: read the retention manifest, keep the latest entry no matter
 * what, delete the requested backup documents and rewrite the manifest without
 * them. Returns `{ deleted, skipped, latestId }`. A permission error surfaces
 * the same "rules not deployed" message as the rest of the backup panel.
 */
export function deleteBackups(uid, domain, ids) {
  assertActiveUid(uid);
  return withBackupRulesError(async () => {
    return runTransaction(firestore, async (tx) => {
      assertActiveUid(uid);
      const metaRef = backupMetaRef(uid);
      const metaSnap = await tx.get(metaRef);
      const manifest = metaSnap.exists() ? (metaSnap.data() || {}) : {};
      const plan = planBackupDeletion(readDomainManifest(manifest, domain), ids);
      if (plan.changed) {
        assertActiveUid(uid);
        for (const id of plan.deleteIds) tx.delete(backupDocRef(uid, domain, id));
        tx.set(metaRef, withDomainManifest(manifest, domain, plan.nextManifest));
      }
      return { deleted: plan.deleteIds, skipped: plan.skippedIds, latestId: plan.latestId };
    });
  });
}

// ---------------------------------------------------- attachment documents (v14)
//
// Attachment metadata lives in the sync snapshot (`ticket.attachments`), but the
// bytes live in one Firestore document per attachment at the already-allowed
// path `users/{uid}/sync/att_{id}` (docs/FEATURES_V14.md §1). In demo mode (or
// before initFirebase) the helpers use the in-memory Map from attachments.js so
// `?demo=1` exercises the full editor without a backend.

function attachmentDocRef(uid, id) {
  return doc(firestore, 'users', uid, 'sync', `att_${id}`);
}

function useMemoryAttachments() {
  // DEMO: never touch Firestore, even if the SDK happens to be initialised
  // (firebase-backup-fakes.cjs does initialise it inside a demo page).
  return DEMO || !firestore;
}

/** Create/replace one attachment document. Returns the stored document. */
export async function uploadAttachment(uid, payload = {}) {
  // Demo/unsupported environments use the in-memory Map (no auth, no Firestore).
  if (!useMemoryAttachments()) assertActiveUid(uid);
  const id = Number(payload.id);
  if (!Number.isFinite(id) || id <= 0) throw new Error('Attachment id is missing');
  const record = {
    id,
    ticketId: Number(payload.ticketId) || 0,
    name: safeAttachmentName(payload.name),
    mime: safeMime(payload.mime),
    size: Math.max(0, Math.floor(Number(payload.size) || 0)),
    data: base64Clean(payload.data),
    createdAt: Number(payload.createdAt) || Date.now(),
  };
  if (useMemoryAttachments()) {
    await demoUploadAttachment(uid, record);
    return record;
  }
  await setDoc(attachmentDocRef(uid, id), record);
  return record;
}

/** One attachment document (with `data` base64) or null when missing. */
export async function fetchAttachment(uid, id) {
  const attachmentId = Number(id);
  if (!Number.isFinite(attachmentId) || attachmentId <= 0) return null;
  if (useMemoryAttachments()) return demoFetchAttachment(uid, attachmentId);
  const snap = await getDoc(attachmentDocRef(uid, attachmentId));
  return snap.exists() ? (snap.data() || null) : null;
}

/**
 * V14.1 self-heal: list this account's attachment documents (metadata only).
 * The `/sync/{docId}` rules already allow the owner read access, so a one-shot
 * collection read finds every `att_*` document of the account.
 */
export async function listAttachmentDocs(uid) {
  if (useMemoryAttachments()) return demoListAttachments();
  const snapshot = await getDocs(collection(firestore, 'users', uid, 'sync'));
  const out = [];
  snapshot.forEach((docSnap) => {
    const data = docSnap.data() || {};
    const id = Number(data.id);
    const ticketId = Number(data.ticketId);
    if (!(id > 0) || !(ticketId > 0) || typeof data.data !== 'string') return;
    out.push({
      id,
      ticketId,
      name: safeAttachmentName(data.name),
      mime: safeMime(data.mime),
      size: Math.max(0, Math.floor(Number(data.size) || 0)),
      kind: data.kind === 'IMAGE' ? 'IMAGE' : 'FILE',
    });
  });
  return out;
}

/** Delete one attachment document (idempotent; missing docs are fine). */
export async function deleteAttachment(uid, id) {
  if (!useMemoryAttachments()) assertActiveUid(uid);
  const attachmentId = Number(id);
  if (!Number.isFinite(attachmentId) || attachmentId <= 0) return false;
  if (useMemoryAttachments()) {
    await demoDeleteAttachment(uid, attachmentId);
    return true;
  }
  await deleteDoc(attachmentDocRef(uid, attachmentId));
  return true;
}

/**
 * Best-effort deletion of several attachment documents (ticket/project delete).
 * Transient failures are logged and never block the local deletion; an
 * `account-changed` error is rethrown so the caller can tell the user the
 * files were left on the previous account.
 */
export async function deleteAttachmentDocs(uid, attachments) {
  if (!useMemoryAttachments()) assertActiveUid(uid);
  const results = [];
  for (const attachment of Array.isArray(attachments) ? attachments : []) {
    try {
      await deleteAttachment(uid, attachment?.id ?? attachment);
      results.push(true);
    } catch (err) {
      if (isAccountChangedError(err)) throw err;
      console.warn(`Could not delete attachment ${attachment?.id}: ${err?.message || err}`);
      results.push(false);
    }
  }
  return results;
}

// ------------------------------------------------------------ one-off reads

/** One-off reads (manual refresh / pull only). */
export async function readHobbies(uid) {
  const snap = await getDoc(doc(firestore, 'users', uid, 'sync', 'main'));
  return snap.exists() ? (snap.data() || null) : null;
}

export async function readManagement(uid) {
  const snap = await getDoc(doc(firestore, 'users', uid, 'sync', 'management'));
  return snap.exists() ? (snap.data() || null) : null;
}
