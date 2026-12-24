// Client-side store: the in-memory database, auth/mode, sync status and every
// mutation the web client can perform.
//
// Sync V2 (docs/SYNC_V2.md): edits mutate the local database and schedule a
// Firestore transaction that three-way merges (base, local, remote) and writes
// the canonical snapshot immediately. The phone pulls the same document on app
// open / resume / every 15 minutes and merges with its own base, so the phone
// wins conflicts but neither side ever waits for the other to "publish".

import {
  DOMAINS, EMPTY_WIRE, emptyDb, mergeThreeWay, parseSnapshot, reindex,
  serializeHobbySnapshot, serializeManagementSnapshot,
  BACKUP_REASONS, backupHash, createBackupVersionId, domainRecordCount,
  planLocalBackupDeletion, selectRetainedLocalBackups, snapshotBytes,
  inheritTicketAttachments,
  TARGET_ITEM_NAME_MAX, normaliseTargetItems,
  normaliseTicketNumbers, sanitiseHobbyStartDate, sanitiseTicketPrefix,
  normaliseDayBefore,
} from './snapshot.js';
import { attachmentsToWire } from './attachments.js';
import { todayKey } from './dates.js';
import {
  TYPES, clampHobbyWeight, achievementStats, achievementPercent, backfillCompletedPcts,
  validCompletedPct,
} from './logic.js';
import { hijriAdjustmentsToWire, parseHijriAdjustments } from './hijri.js';

const listeners = new Set();
const DOMAIN_LIST = [DOMAINS.HOBBY, DOMAINS.MANAGEMENT];

// V16 §4.2/§4.3: a publish is refused when the browser-wide Firebase session no
// longer belongs to the account that owns the pending edits. The error is
// surfaced (never swallowed) so the user reloads instead of losing/leaking data.
export const ACCOUNT_CHANGED_MESSAGE = 'Your account changed in another tab — reload the page before saving.';
const DOMAIN_STATE = () => ({
  base: null,          // last snapshot both sides agreed on (wire)
  dirty: false,
  publishing: false,
  publishError: null,
  syncError: null,
  lastRemoteAt: 0,
  lastPublishedAt: 0,
  loaded: false,
  remoteState: 'none', // none | loading | ready | empty | error
  editSeq: 0,
  // Explicit destructive action (import/clear/restore-to-local) waiting for the
  // next publish; the sync transaction skips the safety guard for it once.
  destructive: null,
});

// ---------------------------------------------------------- local backups
// Best-effort IndexedDB copies of the local wire snapshot, saved before a
// remote snapshot is adopted or local data is replaced (import/clear). They
// are a last-resort undo that works offline, independent from Firestore.
// Retention: 20 most recent + newest per UTC day for 14 days, with a size cap.

const LOCAL_BACKUP_DB = '90d-backups';
const LOCAL_BACKUP_STORE = 'snapshots';
const LOCAL_BACKUP_DB_VERSION = 1;

let localBackupDbPromise = null;
let localBackupFailure = null;
const localBackupChains = {
  [DOMAINS.HOBBY]: Promise.resolve(),
  [DOMAINS.MANAGEMENT]: Promise.resolve(),
};
// Last persisted content hash per domain (session memory) to avoid duplicates.
const lastLocalBackupHash = {
  [DOMAINS.HOBBY]: null,
  [DOMAINS.MANAGEMENT]: null,
};

function localBackupUid() {
  return store.user?.uid || '';
}

/** { available, reason } for the Settings UI: IndexedDB can be unavailable. */
export function localBackupsStatus() {
  if (typeof indexedDB === 'undefined') {
    return { available: false, reason: 'Local backups need IndexedDB, which this browser context does not expose.' };
  }
  if (localBackupFailure) return { available: false, reason: localBackupFailure };
  return { available: true, reason: '' };
}

function noteLocalBackupFailure(err) {
  localBackupFailure = err?.message || String(err);
  // Node tests import this module without a DOM; stay silent there.
  if (typeof window !== 'undefined') console.warn(`Local backups unavailable: ${localBackupFailure}`);
}

function openLocalBackupDb() {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is not available in this browser context.'));
  }
  if (!localBackupDbPromise) {
    localBackupDbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(LOCAL_BACKUP_DB, LOCAL_BACKUP_DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(LOCAL_BACKUP_STORE)) {
          db.createObjectStore(LOCAL_BACKUP_STORE, { keyPath: 'id' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Could not open the local backups database.'));
      request.onblocked = () => reject(new Error('The local backups database is blocked by another tab.'));
    }).catch((err) => {
      localBackupDbPromise = null;
      noteLocalBackupFailure(err);
      throw err;
    });
  }
  return localBackupDbPromise;
}

function idbRequest(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB request failed.'));
  });
}

async function readAllLocalBackupRecords() {
  const db = await openLocalBackupDb();
  const tx = db.transaction(LOCAL_BACKUP_STORE, 'readonly');
  return idbRequest(tx.objectStore(LOCAL_BACKUP_STORE).getAll());
}

async function putLocalBackupRecord(record) {
  const db = await openLocalBackupDb();
  const tx = db.transaction(LOCAL_BACKUP_STORE, 'readwrite');
  tx.objectStore(LOCAL_BACKUP_STORE).put(record);
  await new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Could not save the local backup.'));
    tx.onabort = () => reject(tx.error || new Error('Could not save the local backup.'));
  });
}

async function deleteLocalBackupRecords(ids) {
  if (!Array.isArray(ids) || ids.length === 0) return;
  const db = await openLocalBackupDb();
  const tx = db.transaction(LOCAL_BACKUP_STORE, 'readwrite');
  const store = tx.objectStore(LOCAL_BACKUP_STORE);
  for (const id of ids) store.delete(id);
  await new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Could not prune local backups.'));
    tx.onabort = () => reject(tx.error || new Error('Could not prune local backups.'));
  });
}

function localRecordVisible(record, domain, uid) {
  if (!record || record.domain !== domain) return false;
  if (uid && record.uid !== uid) return false; // keep accounts apart on shared devices
  return true;
}

function sortedByCreatedAt(records) {
  return [...records].sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0)
    || (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0));
}

/**
 * Local backups for one domain (or all domains when domain is null), newest
 * first. Returns [] when IndexedDB is unavailable — never throws.
 */
export async function listLocalBackups(domain = null) {
  if (typeof indexedDB === 'undefined') return [];
  try {
    const uid = localBackupUid();
    const records = await readAllLocalBackupRecords();
    const visible = records.filter((record) => {
      if (uid && record?.uid !== uid) return false;
      return domain ? record?.domain === domain : true;
    });
    return sortedByCreatedAt(visible);
  } catch (err) {
    noteLocalBackupFailure(err);
    return [];
  }
}

/** One local backup including its exact wire snapshot. */
export async function getLocalBackup(id) {
  if (!id || typeof indexedDB === 'undefined') return null;
  try {
    const uid = localBackupUid();
    const records = await readAllLocalBackupRecords();
    return records.find((record) => record?.id === id && (!uid || record.uid === uid)) || null;
  } catch (err) {
    noteLocalBackupFailure(err);
    return null;
  }
}

/**
 * Delete several local (IndexedDB) backups of one domain. The newest record is
 * always kept (contract, docs/FEATURES_V14.md §4); unknown ids are reported as
 * skipped. Returns `{ deleted, skipped, latestId }`; never throws (IndexedDB
 * unavailable -> everything skipped).
 */
export async function deleteLocalBackups(domain, ids) {
  const requested = Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && id) : [];
  if (typeof indexedDB === 'undefined' || !requested.length) {
    return { deleted: [], skipped: requested, latestId: null };
  }
  try {
    const uid = localBackupUid();
    const visible = (await readAllLocalBackupRecords())
      .filter((record) => localRecordVisible(record, domain, uid));
    const plan = planLocalBackupDeletion(visible, requested);
    if (plan.deleteIds.length) await deleteLocalBackupRecords(plan.deleteIds);
    return { deleted: plan.deleteIds, skipped: plan.skippedIds, latestId: plan.latestId };
  } catch (err) {
    noteLocalBackupFailure(err);
    return { deleted: [], skipped: requested, latestId: null };
  }
}

async function latestLocalBackupHash(domain, uid) {
  try {
    const records = (await readAllLocalBackupRecords()).filter((record) => localRecordVisible(record, domain, uid));
    if (!records.length) return null;
    return sortedByCreatedAt(records)[0].hash || null;
  } catch (err) {
    noteLocalBackupFailure(err);
    return null;
  }
}

async function persistLocalBackup(domain, wire, reason, compareWire) {
  try {
    if (typeof indexedDB === 'undefined') {
      noteLocalBackupFailure(new Error('IndexedDB is not available in this browser context.'));
      return null;
    }
    if (!domainRecordCount(domain, wire)) return null;
    const [hash, compareHash] = await Promise.all([
      backupHash(wire),
      compareWire && domainRecordCount(domain, compareWire) ? backupHash(compareWire) : Promise.resolve(null),
    ]);
    if (hash && compareHash && hash === compareHash) return null;
    const uid = localBackupUid();
    if (lastLocalBackupHash[domain] == null) lastLocalBackupHash[domain] = await latestLocalBackupHash(domain, uid);
    if (hash && hash === lastLocalBackupHash[domain]) return null;
    const record = {
      id: `${domain}_${createBackupVersionId()}`,
      domain,
      uid,
      createdAt: Date.now(),
      reason,
      bytes: snapshotBytes(wire),
      hash,
      schemaVersion: Number(wire.schemaVersion) || 0,
      wire,
    };
    await putLocalBackupRecord(record);
    lastLocalBackupHash[domain] = hash;
    const all = (await readAllLocalBackupRecords()).filter((entry) => localRecordVisible(entry, domain, uid));
    const { prunedIds } = selectRetainedLocalBackups(all, Date.now());
    await deleteLocalBackupRecords(prunedIds);
    return record;
  } catch (err) {
    noteLocalBackupFailure(err);
    return null;
  }
}

/** Queue a best-effort local backup without blocking the caller. */
function queueLocalBackup(domain, wire, reason, compareWire = null) {
  if (!wire) return;
  const chain = localBackupChains[domain] || Promise.resolve();
  localBackupChains[domain] = chain
    .then(() => persistLocalBackup(domain, wire, reason, compareWire))
    .catch((err) => { noteLocalBackupFailure(err); return null; });
}

/** Capture the current local wire snapshot and queue a local backup of it. */
function saveLocalBackupBeforeChange(domain, reason, compareWire = null) {
  try {
    if (typeof indexedDB === 'undefined') {
      if (typeof window !== 'undefined') noteLocalBackupFailure(new Error('IndexedDB is not available in this browser context.'));
      return;
    }
    const wire = store.localSnapshot(domain);
    if (!wire || !domainRecordCount(domain, wire)) return;
    queueLocalBackup(domain, wire, reason, compareWire);
  } catch (err) {
    noteLocalBackupFailure(err);
  }
}

/**
 * Mark the next publish of `domain` as an explicit destructive action (import,
 * clear or restoring a local backup). The sync transaction then skips the
 * safety guard once and can force a pre_import backup of the previous remote.
 */
export function beginDestructiveWrite(domain, { reason = BACKUP_REASONS.PRE_IMPORT, forceBackup = true } = {}) {
  const state = store.domains[domain];
  if (!state) return;
  state.destructive = { reason, forceBackup: Boolean(forceBackup), at: Date.now() };
  store.emit();
}

export function cancelDestructiveWrite(domain) {
  const state = store.domains[domain];
  if (!state || !state.destructive) return;
  state.destructive = null;
  store.emit();
}

/** Copy one domain's parsed data from src into dst, leaving the other domain untouched. */
function copyDomain(dst, src, domain) {
  if (domain === DOMAINS.HOBBY) {
    dst.hobbies = src.hobbies;
    dst.subtasks = src.subtasks;
    dst.logs = src.logs;
    dst.reviews = src.reviews;
    dst.todos = src.todos;
    dst.comments = src.comments;
    dst.libraryTasks = src.libraryTasks;
    dst.selections = src.selections;
    dst.overrides = src.overrides;
    dst.cancellations = src.cancellations;
    dst.targets = src.targets;
    dst.challengeStart = src.challengeStart;
    dst.challengeStartUpdatedAt = src.challengeStartUpdatedAt;
    dst.quote = src.quote;
    dst.quoteUpdatedAt = src.quoteUpdatedAt;
    dst.hijriAdjustments = src.hijriAdjustments;
    dst.hijriAdjustmentsUpdatedAt = src.hijriAdjustmentsUpdatedAt;
  } else {
    dst.projects = src.projects;
    dst.tickets = src.tickets;
    dst.notes = src.notes;
    dst.noteRows = src.noteRows;
    dst.labels = src.labels;
    dst.statusTemplates = src.statusTemplates;
  }
}

/** Legacy/blank management rows must never surface: drop empty rows and their tickets. */
function sanitiseManagement(db) {
  const blankRowIds = new Set(db.noteRows.filter((r) => !(r.text || '').trim()).map((r) => r.id));
  if (blankRowIds.size) {
    db.noteRows = db.noteRows.filter((r) => !blankRowIds.has(r.id));
    db.tickets = db.tickets.filter((t) => !(t.noteRowId && blankRowIds.has(t.noteRowId)));
  }
  db.tickets = db.tickets.filter((t) => (t.title || '').trim().length > 0);
  // labelIds are sorted/unique/filtered to existing labels on the way in too.
  const labelIds = new Set(db.labels.map((l) => l.id));
  const clean = (ids) => (Array.isArray(ids) ? [...new Set(ids.map(Number).filter((id) => labelIds.has(id)))]
    .sort((a, b) => a - b) : []);
  for (const ticket of db.tickets) ticket.labelIds = clean(ticket.labelIds);
  for (const row of db.noteRows) row.labelIds = clean(row.labelIds);
  // v13: a project's done status must always be one of its own statuses.
  for (const project of db.projects) {
    if (project.doneStatusId != null && !project.statuses.some((s) => s.id === project.doneStatusId)) {
      project.doneStatusId = null;
    }
    // v15: the synced ticket prefix is always sanitised/trimmed.
    project.ticketPrefix = sanitiseTicketPrefix(project.ticketPrefix);
  }
}

export const store = {
  db: emptyDb(),
  mode: 'boot', // boot | demo | live | auth | error
  user: null,
  /** uid whose data is currently loaded locally; writes are only allowed for it. */
  dataUid: null,
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  domains: {
    [DOMAINS.HOBBY]: DOMAIN_STATE(),
    [DOMAINS.MANAGEMENT]: DOMAIN_STATE(),
  },
  remoteState: 'none',
  remoteError: null,
  onPublishHobbies: null,   // (base, local) => Promise<merged>
  onPublishManagement: null,
  onSignOut: null,
  // V16 §4.3: function slot set by main.js (`() => currentAuthUid()`); null =
  // no cross-tab auth guard wired (demo/unit tests keep their old behavior).
  authUid: null,
  refreshHobbies: null,
  refreshManagement: null,
  idCounter: 0,

  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  emit() {
    for (const fn of listeners) fn(store);
  },

  setUser(user) {
    store.user = user;
    store.emit();
  },

  /** Cross-tab/auth-race guard: false after the signed-in account changed. */
  canPublishAs(uid) {
    return Boolean(uid) && store.dataUid === uid;
  },

  /** Adopt a remote snapshot for one domain. */
  setRemote(domain, remoteData) {
    // Safety net: keep the current local data locally before adopting remote.
    if (remoteData) saveLocalBackupBeforeChange(domain, 'pre_adopt', remoteData);
    const state = store.domains[domain];
    state.loaded = true;
    if (!remoteData) {
      state.remoteState = 'empty';
      if (!store.domains.hobbies.loaded || store.domains.hobbies.remoteState === 'empty') {
        if (domain === DOMAINS.HOBBY) store.remoteState = 'empty';
      }
      store.emit();
      return;
    }
    let remote = { ...EMPTY_WIRE, ...remoteData };
    // V14.1: a pre-v14 remote writer omits the ticket `attachments` field; keep
    // the lists this device already knows instead of dropping them.
    if (domain === DOMAINS.MANAGEMENT) remote = inheritTicketAttachments(remote, store.localSnapshot(DOMAINS.MANAGEMENT));
    state.remoteState = 'ready';
    state.lastRemoteAt = Date.now();
    if (domain === DOMAINS.HOBBY) store.remoteState = 'ready';
    const parsedRemote = parseSnapshot(remote);
    if (domain === DOMAINS.MANAGEMENT) sanitiseManagement(parsedRemote);

    if (!state.base) {
      state.base = remote;
      copyDomain(store.db, parsedRemote, domain);
    } else if (!state.dirty && !state.publishing) {
      state.base = remote;
      copyDomain(store.db, parsedRemote, domain);
    } else {
      // Show remote changes while keeping the user's pending edits visible.
      const local = store.localSnapshot(domain);
      const preview = mergeThreeWay(state.base, local, remote, true, domain);
      copyDomain(store.db, parseSnapshot(preview), domain);
    }
    reindex(store.db);
    store.emit();
  },

  /** Pull-only: adopt the cloud copy for one domain (Settings → Restore). */
  pullOnly(domain, remoteData) {
    const state = store.domains[domain];
    if (!remoteData) return false;
    saveLocalBackupBeforeChange(domain, 'pre_adopt', remoteData);
    const remote = { ...EMPTY_WIRE, ...remoteData };
    const parsed = parseSnapshot(remote);
    if (domain === DOMAINS.MANAGEMENT) sanitiseManagement(parsed);
    state.base = remote;
    state.dirty = false;
    state.destructive = null; // an explicit adopt cancels any pending bypass
    state.remoteState = 'ready';
    state.lastRemoteAt = Date.now();
    copyDomain(store.db, parsed, domain);
    reindex(store.db);
    store.emit();
    return true;
  },

  /** Seed management from a legacy combined main snapshot (migration). */
  seedManagement(remoteData) {
    const state = store.domains[DOMAINS.MANAGEMENT];
    if (!remoteData) return false;
    const remote = { ...EMPTY_WIRE, ...remoteData };
    const parsed = parseSnapshot(remote);
    sanitiseManagement(parsed);
    state.base = remote;
    state.loaded = true;
    // Keep any local management data too.
    const merged = mergeThreeWay(remote, store.localSnapshot(DOMAINS.MANAGEMENT), remote, true, DOMAINS.MANAGEMENT);
    copyDomain(store.db, parseSnapshot(merged), DOMAINS.MANAGEMENT);
    reindex(store.db);
    state.remoteState = 'ready';
    state.lastRemoteAt = Date.now();
    state.dirty = true;
    state.editSeq += 1;
    schedulePublish(DOMAINS.MANAGEMENT);
    return true;
  },

  localSnapshot(domain) {
    return domain === DOMAINS.MANAGEMENT
      ? serializeManagementSnapshot(store.db)
      : serializeHobbySnapshot(store.db);
  },

  /** Called after a successful transaction commit for one domain. */
  applyPublished(domain, merged, seqAtStart) {
    const state = store.domains[domain];
    state.base = merged;
    state.lastPublishedAt = Date.now();
    state.syncError = null;
    state.destructive = null;
    if (state.editSeq === seqAtStart) {
      state.dirty = false;
      const parsed = parseSnapshot(merged);
      if (domain === DOMAINS.MANAGEMENT) sanitiseManagement(parsed);
      copyDomain(store.db, parsed, domain);
      reindex(store.db);
    } else {
      state.dirty = true;
    }
    store.emit();
    if (state.dirty) schedulePublish(domain);
  },

  /**
   * V14.1 self-heal: re-attach attachment metadata from Firestore `att_*`
   * documents to tickets whose metadata was lost (e.g. overwritten by an older
   * client). Repaired tickets get a fresh `updatedAt` so the next publish wins
   * and repairs the cloud copy for every device.
   * Returns the number of tickets repaired.
   */
  repairAttachmentsFromRecords(records) {
    const byTicket = new Map();
    for (const record of Array.isArray(records) ? records : []) {
      const ticketId = Number(record?.ticketId);
      const id = Number(record?.id);
      if (!(ticketId > 0) || !(id > 0)) continue;
      if (!byTicket.has(ticketId)) byTicket.set(ticketId, []);
      byTicket.get(ticketId).push({
        id,
        name: record.name || 'attachment',
        mime: record.mime || 'application/octet-stream',
        size: Math.max(0, Number(record.size) || 0),
        kind: record.kind === 'IMAGE' ? 'IMAGE' : 'FILE',
      });
    }
    let repaired = 0;
    if (byTicket.size) {
      mutateManagement((db) => {
        const at = timestamp();
        for (const ticket of db.tickets) {
          const candidates = byTicket.get(ticket.id);
          if (!candidates || !candidates.length) continue;
          const known = new Set((ticket.attachments || []).map((a) => Number(a.id)));
          const missing = candidates.filter((a) => !known.has(a.id));
          if (!missing.length) continue;
          ticket.attachments = attachmentsToWire([...(ticket.attachments || []), ...missing]);
          ticket.updatedAt = at;
          repaired += 1;
        }
      });
    }
    return repaired;
  },

  markDirty(domain = DOMAINS.HOBBY) {
    const state = store.domains[domain];
    state.dirty = true;
    state.editSeq += 1;
    store.emit();
    schedulePublish(domain);
  },

  setOnline(online) {
    store.online = online;
    store.emit();
    if (online) {
      for (const domain of DOMAIN_LIST) {
        if (store.domains[domain].dirty) schedulePublish(domain);
      }
    }
  },

  setSyncError(domain, message) {
    store.domains[domain].syncError = message;
    store.emit();
  },

  async publishNow(domain = DOMAINS.HOBBY) {
    const state = store.domains[domain];
    if (store.mode !== 'live') return;
    const publishUid = store.user?.uid || '';
    // Never publish edits that belong to a previous account (sign-out/sign-in in
    // another tab): the local data is reset on account change, and this guard
    // catches a publish timer that fires before the reset.
    if (!publishUid || !store.canPublishAs(publishUid)) {
      state.dirty = false;
      state.publishError = null;
      store.emit();
      return;
    }
    // V16 §4.3: the persisted Firebase session is the browser-wide source of
    // truth. If another tab signed out or switched accounts, refuse the write,
    // keep the pending edits (dirty) and surface the clear error — do not wipe
    // the state silently and do not schedule a retry loop.
    if (typeof store.authUid === 'function') {
      let liveAuthUid = null;
      try {
        liveAuthUid = store.authUid();
      } catch {
        liveAuthUid = null;
      }
      if (liveAuthUid !== publishUid) {
        clearTimeout(publishTimers[domain]);
        publishTimers[domain] = null;
        state.publishError = ACCOUNT_CHANGED_MESSAGE;
        store.emit();
        return;
      }
    }
    const publisher = domain === DOMAINS.MANAGEMENT ? store.onPublishManagement : store.onPublishHobbies;
    if (!publisher || state.publishing) return;
    if (!state.dirty) return;
    clearTimeout(publishTimers[domain]);
    publishTimers[domain] = null;
    const seq = state.editSeq;
    const base = state.base || EMPTY_WIRE;
    const local = store.localSnapshot(domain);
    state.publishing = true;
    state.publishError = null;
    store.emit();
    // Arm an explicit destructive write (import/clear/local restore) right
    // before the transaction so its one-shot guard bypass is consumed now and
    // re-armed on retry if this attempt fails for a transient reason.
    if (state.destructive) {
      try {
        await armDestructiveWrite(domain, state.destructive);
      } catch (err) {
        console.warn(`Could not arm destructive-write bypass: ${err?.message || err}`);
      }
    }
    try {
      const merged = await publisher(base, local);
      store.applyPublished(domain, merged, seq);
    } catch (err) {
      state.publishError = err?.message || String(err);
      state.syncError = store.online ? state.publishError : 'offline';
    } finally {
      state.publishing = false;
      store.emit();
    }
  },

  signOut() {
    if (store.onSignOut) store.onSignOut();
  },
};

const publishTimers = {
  [DOMAINS.HOBBY]: null,
  [DOMAINS.MANAGEMENT]: null,
};

function schedulePublish(domain) {
  clearTimeout(publishTimers[domain]);
  publishTimers[domain] = setTimeout(() => {
    publishTimers[domain] = null;
    store.publishNow(domain);
  }, 500);
}

/**
 * Arm the Firestore-side one-shot destructive-write bypass for a domain.
 * Loaded lazily so store.js stays dependency-free (and Node-testable): only
 * explicit user actions and live publishing ever take this path.
 */
async function armDestructiveWrite(domain, intent) {
  if (typeof indexedDB === 'undefined' && typeof window === 'undefined') return; // Node tests
  const mod = await import('./firebase.js');
  if (typeof mod.bypassNextWrite === 'function') {
    mod.bypassNextWrite(domain, { reason: intent.reason, forceBackup: intent.forceBackup });
  }
}

export async function flushPublish() {
  const jobs = [];
  for (const domain of DOMAIN_LIST) {
    clearTimeout(publishTimers[domain]);
    publishTimers[domain] = null;
    jobs.push(store.publishNow(domain));
  }
  await Promise.allSettled(jobs);
}

/** Reset account-scoped state (sign-out / account switch). */
export function resetLocalState() {
  // V16 §4.3: pending publish timers must never fire for the next account.
  for (const domain of DOMAIN_LIST) {
    clearTimeout(publishTimers[domain]);
    publishTimers[domain] = null;
  }
  store.db = emptyDb();
  store.dataUid = null;
  for (const domain of DOMAIN_LIST) store.domains[domain] = DOMAIN_STATE();
  store.remoteState = 'none';
  store.remoteError = null;
  lastLocalBackupHash[DOMAINS.HOBBY] = null;
  lastLocalBackupHash[DOMAINS.MANAGEMENT] = null;
}

// ---------------------------------------------------------------- mutations

export function nextId() {
  store.idCounter = (store.idCounter + 1) % 1000;
  return Date.now() * 1000 + store.idCounter;
}

function mutate(fn, domain = DOMAINS.HOBBY) {
  fn(store.db);
  // v15: every management mutation may create/move tickets — keep the
  // deterministic display numbers (idempotent, cheap).
  if (domain === DOMAINS.MANAGEMENT) normaliseTicketNumbers(store.db);
  reindex(store.db);
  store.markDirty(domain);
}

// ------------------------------------------------------------------- hobbies

export function blankHobbyDraft(overrides = {}) {
  return {
    name: '',
    icon: '🏋️',
    colorHex: '#10B981',
    type: TYPES.CHECK_IN,
    // Achievement importance (1 light .. 5 essential); same wire field as Android.
    weight: 1,
    measurements: [{ unit: 'MINUTES', customUnit: null, target: null }],
    days: [1, 2, 3, 4, 5],
    specificDates: [],
    specificRepeat: 'OFF',
    // v15 §5: a new hobby counts from today unless the form picks another day.
    startDate: todayKey(),
    reminderMinutes: null,
    endTimeMinutes: null,
    preReminderMinutes: 10,
    // v16 §2.1: day-before reminder — off by default; enabling in the UI
    // defaults to 1 day before at 20:00 (DAY_BEFORE_DEFAULT_DAYS / _TIME).
    dayBeforeDays: 0,
    dayBeforeTimeMinutes: null,
    alarmEnabled: true,
    allowMultipleSessions: false,
    alsoOccasional: false,
    showCalendarStreak: false,
    showChallengeStreak: true,
    showCounter: true,
    cancellable: false,
    // v16 §3.1: subtask drafts carry an optional alarm time. Preferred shape:
    // `subtasks: [{ name, alarmTimeMinutes }]`; the legacy parallel
    // `subtaskNames` + `subtaskAlarmTimes` (or plain `subtaskNames`) still works.
    subtasks: [],
    subtaskNames: [],
    subtaskAlarmTimes: [],
    ...overrides,
  };
}

/** Draft clock minute (number, numeric string or 'HH:MM') -> 0..1439 | null. */
function draftMinute(value) {
  if (value == null || value === '' || typeof value === 'boolean') return null;
  if (typeof value === 'string') {
    const hm = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
    if (hm) {
      const minutes = (Number(hm[1]) * 60) + Number(hm[2]);
      return minutes >= 0 && minutes < 1440 ? minutes : null;
    }
  }
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n < 1440 ? Math.trunc(n) : null;
}

/**
 * v16 §3.1: normalise the draft's subtasks into `{name, alarmTimeMinutes,
 * timeSpecified}` rows. `timeSpecified` distinguishes "the form sent a time
 * (possibly empty = clear)" from "the caller knows nothing about times" (old
 * forms) so a save never wipes stored alarm times by accident.
 * Accepts `subtasks: [{name, alarmTimeMinutes}]`, `subtaskNames` (strings or
 * objects) and the legacy parallel `subtaskAlarmTimes`.
 */
function normaliseSubtaskDrafts(draft) {
  let rows = [];
  if (Array.isArray(draft.subtasks) && draft.subtasks.length) {
    rows = draft.subtasks.map((item) => (item && typeof item === 'object'
      ? {
        name: String(item.name ?? ''),
        timeSpecified: Object.prototype.hasOwnProperty.call(item, 'alarmTimeMinutes'),
        alarmTimeMinutes: item.alarmTimeMinutes,
      }
      : { name: String(item ?? ''), timeSpecified: false, alarmTimeMinutes: null }));
  } else if (Array.isArray(draft.subtaskNames)) {
    const parallelTimes = Array.isArray(draft.subtaskAlarmTimes) && draft.subtaskAlarmTimes.length
      ? draft.subtaskAlarmTimes : null;
    rows = draft.subtaskNames.map((item, index) => {
      if (item && typeof item === 'object') {
        return {
          name: String(item.name ?? ''),
          timeSpecified: Object.prototype.hasOwnProperty.call(item, 'alarmTimeMinutes'),
          alarmTimeMinutes: item.alarmTimeMinutes,
        };
      }
      return {
        name: String(item ?? ''),
        timeSpecified: parallelTimes != null,
        alarmTimeMinutes: parallelTimes ? parallelTimes[index] : null,
      };
    });
  }
  return rows
    .map((row) => ({ ...row, name: row.name.trim() }))
    .filter((row) => row.name)
    .map((row) => ({
      name: row.name,
      timeSpecified: row.timeSpecified,
      alarmTimeMinutes: row.timeSpecified ? draftMinute(row.alarmTimeMinutes) : null,
    }));
}

/** Apply the same normalisation rules as the Android create/edit screen. */
function normaliseHobbyDraft(draft) {
  const type = draft.type;
  const isSubtasks = type === TYPES.SUBTASKS;
  const wantsSubtasks = isSubtasks || type === TYPES.COMMON_TASKS;
  const draftSubtasks = wantsSubtasks ? normaliseSubtaskDrafts(draft) : [];
  const dayBefore = normaliseDayBefore(draft.dayBeforeDays, draft.dayBeforeTimeMinutes);
  // v16 §3.1: SUBTASKS alarms are per-subtask; the hobby-level single reminder
  // is cleared on every save so removing all subtask times can never resurrect
  // a stale reminder. COMMON_TASKS keeps its single reminder.
  const reminderMinutes = isSubtasks || draft.reminderMinutes == null
    ? null
    : Number(draft.reminderMinutes);
  return {
    name: (draft.name || '').trim(),
    icon: (draft.icon || '🏋️').trim() || '🏋️',
    colorHex: draft.colorHex || '#10B981',
    type,
    weight: clampHobbyWeight(draft.weight),
    measurements: type === TYPES.QUANTITY
      ? (draft.measurements || []).filter((m) => m && m.unit).map((m) => ({
        unit: m.unit,
        customUnit: m.unit === 'CUSTOM' ? (m.customUnit || '').trim() || null : null,
        target: m.target == null || Number.isNaN(Number(m.target)) ? null : Number(m.target),
      }))
      : [{ unit: 'MINUTES', customUnit: null, target: null }],
    days: type === TYPES.OCCASIONAL ? [] : [...(draft.days || [])].sort((a, b) => a - b),
    specificDates: [...(draft.specificDates || [])].sort(),
    specificRepeat: draft.specificDates?.length ? (draft.specificRepeat || 'OFF') : 'OFF',
    // v15 §5: invalid/legacy values migrate to the documented default.
    startDate: sanitiseHobbyStartDate(draft.startDate),
    reminderMinutes,
    endTimeMinutes: reminderMinutes != null && draft.endTimeMinutes != null ? Number(draft.endTimeMinutes) : null,
    preReminderMinutes: Math.min(1440, Math.max(0, Number(draft.preReminderMinutes) || 0)),
    // v16 §2.1: both fields off together when either is missing/invalid.
    dayBeforeDays: dayBefore.dayBeforeDays,
    dayBeforeTimeMinutes: dayBefore.dayBeforeTimeMinutes,
    alarmEnabled: Boolean(draft.alarmEnabled),
    allowMultipleSessions: Boolean(draft.allowMultipleSessions)
      && type !== TYPES.SUBTASKS && type !== TYPES.COMMON_TASKS,
    alsoOccasional: type === TYPES.COMMON_TASKS ? Boolean(draft.alsoOccasional) : false,
    showCalendarStreak: Boolean(draft.showCalendarStreak),
    showChallengeStreak: type === TYPES.OCCASIONAL ? Boolean(draft.showChallengeStreak) : true,
    showCounter: Boolean(draft.showCounter),
    cancellable: Boolean(draft.cancellable),
    // Draft-only fields (never written onto the hobby record itself).
    subtasks: draftSubtasks,
    subtaskNames: draftSubtasks.map((row) => row.name),
    subtaskAlarmTimes: draftSubtasks.map((row) => row.alarmTimeMinutes),
  };
}

export function saveHobby(id, draft) {
  const existingHobby = id == null ? null : store.db.hobbiesById.get(Number(id));
  // v15 §5: an edit that does not carry a start date keeps the stored one.
  const startDate = draft?.startDate == null && existingHobby
    ? existingHobby.startDate
    : draft?.startDate;
  // v16 §2.1: old forms that don't know about day-before keep the stored value.
  const dayBeforeOmitted = draft?.dayBeforeDays === undefined && draft?.dayBeforeTimeMinutes === undefined;
  const dayBeforeDays = dayBeforeOmitted && existingHobby ? existingHobby.dayBeforeDays : draft?.dayBeforeDays;
  const dayBeforeTimeMinutes = dayBeforeOmitted && existingHobby
    ? existingHobby.dayBeforeTimeMinutes
    : draft?.dayBeforeTimeMinutes;
  const clean = normaliseHobbyDraft({
    ...draft, startDate, dayBeforeDays, dayBeforeTimeMinutes,
  });
  if (!clean.name) return null;
  // Draft-only fields are reconciled into `subtasks` below; never store them on
  // the hobby record itself.
  const {
    subtasks: draftSubtasks, subtaskNames: _subtaskNames, subtaskAlarmTimes: _subtaskAlarmTimes,
    ...hobbyFields
  } = clean;
  let savedId = id == null ? null : Number(id);
  mutate((db) => {
    if (savedId == null) {
      savedId = nextId();
      db.hobbies.push({
        ...hobbyFields,
        id: savedId,
        sortOrder: (db.hobbies.reduce((max, h) => Math.max(max, h.sortOrder), -1)) + 1,
        createdAt: Date.now(),
      });
    } else {
      const hobby = db.hobbiesById.get(savedId);
      if (!hobby) return;
      Object.assign(hobby, hobbyFields);
    }
    // Reconcile subtasks (v16: ids/logs and alarm times survive reorder/rename):
    //  1. same trimmed name (case-insensitive) keeps its id;
    //  2. a renamed row at the same position keeps its id;
    //  3. a genuinely new row gets a new id;
    //  4. unmatched old rows are removed (their logs become orphaned as before).
    // Mirrors Android `SubtaskReconcile` + `SubtaskReconcile` times.
    const existing = db.subtasks
      .filter((s) => s.hobbyId === savedId)
      .sort((a, b) => ((Number(a.position) || 0) - (Number(b.position) || 0)) || (a.id - b.id));
    const used = new Set();
    const plan = draftSubtasks.map((row) => ({ ...row, existingId: null }));
    plan.forEach((row) => {
      const match = existing.find((s) => !used.has(s.id)
        && s.name.trim().toLowerCase() === row.name.toLowerCase());
      if (match) {
        used.add(match.id);
        row.existingId = match.id;
      }
    });
    plan.forEach((row, position) => {
      if (row.existingId != null) return;
      const candidate = existing.find((s) => !used.has(s.id) && Number(s.position) === position);
      if (candidate) {
        used.add(candidate.id);
        row.existingId = candidate.id;
      }
    });
    const keep = new Set();
    plan.forEach((row, position) => {
      const found = row.existingId != null ? existing.find((s) => s.id === row.existingId) : null;
      if (found) {
        found.name = row.name;
        found.position = position;
        // v16 §3.1: only SUBTASKS keep alarm times; a draft that carries no
        // time info (old forms) leaves the stored alarm untouched.
        if (clean.type !== TYPES.SUBTASKS) found.alarmTimeMinutes = null;
        else if (row.timeSpecified) found.alarmTimeMinutes = row.alarmTimeMinutes;
        keep.add(found.id);
      } else {
        const created = {
          id: nextId(),
          hobbyId: savedId,
          name: row.name,
          position,
          alarmTimeMinutes: clean.type === TYPES.SUBTASKS ? (row.timeSpecified ? row.alarmTimeMinutes : null) : null,
        };
        db.subtasks.push(created);
        keep.add(created.id);
      }
    });
    db.subtasks = db.subtasks.filter((s) => s.hobbyId !== savedId || keep.has(s.id));
  });
  return savedId;
}

export function deleteHobby(id) {
  const hobbyId = Number(id);
  mutate((db) => {
    db.hobbies = db.hobbies.filter((h) => h.id !== hobbyId);
    db.subtasks = db.subtasks.filter((s) => s.hobbyId !== hobbyId);
    db.logs = db.logs.filter((l) => l.hobbyId !== hobbyId);
    for (const key of [...db.comments.keys()]) {
      if (Number(key.split('|')[0]) === hobbyId) db.comments.delete(key);
    }
    for (const key of [...db.selections.keys()]) {
      if (Number(key.split('|')[0]) === hobbyId) db.selections.delete(key);
    }
    for (const key of [...db.overrides.keys()]) {
      if (Number(key.split('|')[0]) === hobbyId) db.overrides.delete(key);
    }
    for (const key of [...db.cancellations.keys()]) {
      if (Number(key.split('|')[0]) === hobbyId) db.cancellations.delete(key);
    }
  });
}

export function reorderHobbies(ids) {
  mutate((db) => {
    ids.forEach((id, index) => {
      const hobby = db.hobbiesById.get(Number(id));
      if (hobby) hobby.sortOrder = index;
    });
    db.hobbies.sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  });
}

// --------------------------------------------------------------------- todos

export function saveTodo(todo) {
  const id = todo.id == null ? nextId() : Number(todo.id);
  mutate((db) => {
    const existing = db.todos.find((t) => t.id === id) || null;
    // v16 §2.1: day-before reminder; undefined patch values keep what is stored.
    const dayBefore = normaliseDayBefore(
      todo.dayBeforeDays !== undefined ? todo.dayBeforeDays : (existing?.dayBeforeDays ?? 0),
      todo.dayBeforeTimeMinutes !== undefined ? todo.dayBeforeTimeMinutes : (existing?.dayBeforeTimeMinutes ?? null),
    );
    const record = {
      id,
      date: todo.date || todayKey(),
      title: (todo.title || '').trim(),
      hobbyId: todo.hobbyId == null ? null : Number(todo.hobbyId),
      timeMinutes: todo.timeMinutes == null ? null : Number(todo.timeMinutes),
      endTimeMinutes: todo.timeMinutes != null && todo.endTimeMinutes != null ? Number(todo.endTimeMinutes) : null,
      preReminderMinutes: Math.min(1440, Math.max(0, Number(todo.preReminderMinutes) || 10)),
      done: Boolean(todo.done),
      // v13: comment + cancel state. Undefined patch values keep what is stored.
      comment: todo.comment !== undefined ? String(todo.comment || '') : (existing?.comment || ''),
      canceled: todo.canceled !== undefined ? Boolean(todo.canceled) : Boolean(existing?.canceled),
      cancelComment: todo.cancelComment !== undefined
        ? String(todo.cancelComment || '')
        : (existing?.cancelComment || ''),
      dayBeforeDays: dayBefore.dayBeforeDays,
      dayBeforeTimeMinutes: dayBefore.dayBeforeTimeMinutes,
    };
    if (!record.title) return;
    const index = db.todos.findIndex((t) => t.id === id);
    if (index >= 0) db.todos[index] = record;
    else db.todos.push(record);
  });
  return id;
}

export function deleteTodo(id) {
  mutate((db) => {
    db.todos = db.todos.filter((t) => t.id !== Number(id));
  });
}

export function toggleTodo(id, done) {
  mutate((db) => {
    const todo = db.todos.find((t) => t.id === Number(id));
    if (todo) todo.done = Boolean(done);
  });
}

/** v13: edit a custom task's comment (no extra timestamp on the wire). */
export function setTodoComment(id, comment) {
  mutate((db) => {
    const todo = db.todos.find((t) => t.id === Number(id));
    if (todo) todo.comment = String(comment || '');
  });
}

/**
 * v13: mark a custom task canceled (or undo). Canceled tasks stay in place so
 * Undo works, but are excluded from every statistic.
 */
export function setTodoCanceled(id, canceled, comment = '') {
  mutate((db) => {
    const todo = db.todos.find((t) => t.id === Number(id));
    if (!todo) return;
    todo.canceled = Boolean(canceled);
    todo.cancelComment = canceled ? String(comment || '').trim() : '';
  });
}

/**
 * v13: cancel a custom task and copy it into the task library for reuse. The
 * canceled todo stays (so Undo is possible); a second call is a no-op so the
 * library never accumulates duplicates.
 */
export function cancelTodoToLibrary(id, comment = '') {
  const todo = store.db.todos.find((t) => t.id === Number(id));
  if (!todo || todo.canceled) return false;
  let copied = false;
  mutate((db) => {
    const live = db.todos.find((t) => t.id === Number(id));
    if (!live || live.canceled) return;
    live.canceled = true;
    live.cancelComment = String(comment || '').trim();
    db.libraryTasks.push({
      id: nextId(),
      title: live.title,
      timeMinutes: live.timeMinutes,
      endTimeMinutes: live.endTimeMinutes,
      preReminderMinutes: live.preReminderMinutes,
      details: live.comment || '',
      createdAt: Date.now(),
    });
    copied = true;
  });
  return copied;
}

// ------------------------------------------------- v13 hobby cancellations

/** Cancel one hobby occurrence for a date (comment is optional). */
export function cancelHobbyOccurrence(hobbyId, date, comment = '') {
  const key = `${Number(hobbyId)}|${date}`;
  const now = Date.now();
  mutate((db) => {
    const existing = db.cancellations.get(key);
    db.cancellations.set(key, {
      hobbyId: Number(hobbyId),
      date: String(date),
      comment: String(comment || '').trim(),
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    });
  });
}

/** Undo a hobby cancellation (the occurrence counts again). */
export function uncancelHobbyOccurrence(hobbyId, date) {
  mutate((db) => {
    db.cancellations.delete(`${Number(hobbyId)}|${date}`);
  });
}

// ---------------------------------------------------------------- targets
// Numeric goals live in the hobbies domain (see docs/FEATURES_V13.md §6).
// Validation is shared with the editor: non-blank name (<= 60), finite numbers,
// direction UP/DOWN, unit trimmed to 12 characters.

export const TARGET_NAME_MAX = 60;
export const TARGET_UNIT_MAX = 12;
export const TARGET_DEFAULT_ICON = '🎯';

function finiteNumber(value, fallback) {
  if (value == null || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * v15 §7: target goals are nullable. `null`/''/`0`/negative mean "no numeric
 * goal"; a non-numeric value is invalid (the draft is rejected).
 */
function parseTargetGoalDraft(value) {
  if (value == null || value === '') return { ok: true, value: null };
  const n = Number(value);
  if (!Number.isFinite(n)) return { ok: false, value: null };
  return { ok: true, value: n > 0 ? n : null };
}

/**
 * `value` invariant for itemised targets (Android `Targets.itemsValue`):
 * `baseline + Σ items.amount`. V19 §4: item amounts are finite non-zero signed
 * numbers, so negative entries subtract and the value may drop below the
 * baseline (even below zero).
 */
function targetItemsValue(baseline, items) {
  return (Number(baseline) || 0)
    + normaliseTargetItems(items).reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
}

function normaliseTargetDraft(draft = {}) {
  const name = String(draft.name ?? '').trim();
  if (!name || name.length > TARGET_NAME_MAX) return null;
  const goal = parseTargetGoalDraft(draft.target);
  if (!goal.ok) return null;
  const value = finiteNumber(draft.value, 0);
  const baseline = finiteNumber(draft.baseline, 0);
  if (value == null || baseline == null) return null;
  const icon = String(draft.icon ?? '').trim();
  return {
    name,
    icon: (icon || TARGET_DEFAULT_ICON).slice(0, 8),
    unit: String(draft.unit ?? '').trim().slice(0, TARGET_UNIT_MAX),
    target: goal.value,
    value,
    baseline,
    direction: String(draft.direction || 'UP').toUpperCase() === 'DOWN' ? 'DOWN' : 'UP',
    itemMode: Boolean(draft.itemMode),
    items: normaliseTargetItems(draft.items),
  };
}

/** Create a target; returns its id or -1 when the draft is invalid. */
export function createTarget(draft = {}) {
  // V13 fix: a new target starts with its current value equal to the initial
  // value, so the progress bar starts at 0% (the goal is an absolute value such
  // as 80 kg, never 0) instead of the target being instantly "done" at 0%.
  const initialItems = draft.itemMode ? normaliseTargetItems(draft.items) : [];
  const startValue = initialItems.length
    ? targetItemsValue(draft.baseline, initialItems)
    : (draft.baseline ?? 0);
  const withStartValue = {
    ...draft,
    value: draft.value == null || draft.value === '' ? startValue : draft.value,
  };
  const clean = normaliseTargetDraft(withStartValue);
  if (!clean) return -1;
  let createdId = -1;
  mutate((db) => {
    const at = timestamp();
    const target = {
      ...clean,
      id: nextId(),
      sortOrder: db.targets.reduce((max, t) => Math.max(max, Number(t.sortOrder) || 0), -1) + 1,
      createdAt: at,
      updatedAt: at,
    };
    db.targets.push(target);
    createdId = target.id;
  });
  return createdId;
}

/** Patch name/icon/unit/target/value/baseline/direction; false when invalid. */
export function updateTarget(id, patch = {}) {
  const target = store.db.targetsById.get(Number(id));
  if (!target) return false;
  const merged = { ...target, ...patch };
  const clean = normaliseTargetDraft(merged);
  if (!clean) return false;
  mutate((db) => {
    const live = db.targetsById.get(Number(id));
    if (!live) return;
    Object.assign(live, clean, { updatedAt: timestamp() });
    // v15 §7 / Android `AppRepository.updateTarget`: with itemMode on and
    // entries present, `value` is always baseline + Σ items.
    if (live.itemMode && (live.items || []).length) {
      live.value = targetItemsValue(live.baseline, live.items);
    }
  });
  return true;
}

/** Set only the current value; false for a non-finite value. */
export function setTargetValue(id, value) {
  const n = finiteNumber(value, null);
  if (n == null) return false;
  const target = store.db.targetsById.get(Number(id));
  if (!target) return false;
  if (target.value === n) return true; // Android parity: no redundant write
  mutate((db) => {
    const live = db.targetsById.get(Number(id));
    if (!live) return;
    live.value = n;
    live.updatedAt = timestamp();
  });
  return true;
}

/**
 * v15 §7 / V19 §4: append one itemised entry (name trimmed, <= 80 chars;
 * amount a finite **non-zero** signed number — negative subtracts). Turns
 * itemMode on, recomputes `value = baseline + Σ items.amount` and bumps
 * `updatedAt` for LWW. Returns the new item id, or -1 when the
 * target/name/amount is invalid. Mirrors Android `AppRepository.addTargetItem`.
 */
export function addTargetItem(targetId, { name, amount } = {}) {
  const id = Number(targetId);
  const target = store.db.targetsById.get(id);
  if (!target) return -1;
  const itemName = String(name ?? '').trim();
  const itemAmount = Number(amount);
  // Same validation as Android `AppRepository.addTargetItem`: non-blank name of
  // at most 80 chars (rejected, not truncated) and a finite non-zero amount.
  // V19 §4: zero stays invalid; negative amounts subtract.
  if (!itemName || itemName.length > TARGET_ITEM_NAME_MAX) return -1;
  if (!Number.isFinite(itemAmount) || itemAmount === 0) return -1;
  let itemId = -1;
  mutate((db) => {
    const live = db.targetsById.get(id);
    if (!live) return;
    itemId = nextId();
    const items = normaliseTargetItems([
      ...(live.items || []),
      { id: itemId, name: itemName, amount: itemAmount, at: Date.now() },
    ]);
    live.items = items;
    // Android `Targets.withAddedItem`: adding an item turns itemised mode on.
    live.itemMode = true;
    live.value = targetItemsValue(live.baseline, items);
    live.updatedAt = timestamp();
  });
  return itemId;
}

/**
 * v15 §7: remove one itemised entry and recompute `value` (baseline + Σ).
 * Returns false when the target or item is unknown.
 */
export function removeTargetItem(targetId, itemId) {
  const id = Number(targetId);
  const item = Number(itemId);
  const target = store.db.targetsById.get(id);
  if (!target || !(target.items || []).some((entry) => entry.id === item)) return false;
  mutate((db) => {
    const live = db.targetsById.get(id);
    if (!live) return;
    live.items = (live.items || []).filter((entry) => entry.id !== item);
    live.value = targetItemsValue(live.baseline, live.items);
    live.updatedAt = timestamp();
  });
  return true;
}

/**
 * V15.2 §7 / V19 §4: edit one itemised entry (name trimmed, <= 80 chars;
 * amount a finite **non-zero** signed number — negative subtracts), keeping
 * its id and `at` (so the (at, id) order is stable), turning itemMode on,
 * recomputing `value = baseline + Σ items.amount` and bumping `updatedAt` for
 * LWW. Returns false when the target/item is unknown or the input is invalid.
 * Mirrors Android `AppRepository.updateTargetItem`.
 */
export function updateTargetItem(targetId, itemId, { name, amount } = {}) {
  const id = Number(targetId);
  const item = Number(itemId);
  const target = store.db.targetsById.get(id);
  if (!target || !(target.items || []).some((entry) => entry.id === item)) return false;
  const itemName = String(name ?? '').trim();
  const itemAmount = Number(amount);
  if (!itemName || itemName.length > TARGET_ITEM_NAME_MAX) return false;
  // V19 §4: zero stays invalid; negative amounts subtract.
  if (!Number.isFinite(itemAmount) || itemAmount === 0) return false;
  mutate((db) => {
    const live = db.targetsById.get(id);
    if (!live) return;
    const items = normaliseTargetItems((live.items || []).map((entry) => (entry.id === item
      ? { ...entry, name: itemName, amount: itemAmount }
      : entry)));
    live.items = items;
    live.itemMode = true;
    live.value = targetItemsValue(live.baseline, items);
    live.updatedAt = timestamp();
  });
  return true;
}

/** Reset the current value back to the baseline (starting value). */
export function resetTarget(id) {
  const target = store.db.targetsById.get(Number(id));
  if (!target) return false;
  if (target.value === target.baseline) return true; // nothing to reset
  mutate((db) => {
    const live = db.targetsById.get(Number(id));
    if (!live) return;
    live.value = live.baseline;
    live.updatedAt = timestamp();
  });
  return true;
}

export function deleteTarget(id) {
  mutate((db) => {
    db.targets = db.targets.filter((t) => t.id !== Number(id));
  });
}

/** Targets in display order (`sortOrder` then id). */
export function targetsSorted() {
  return [...store.db.targets].sort((a, b) => ((Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0))
    || (a.id - b.id));
}

// -------------------------------------------------------------- task library

export function saveLibraryTask(task) {
  const id = task.id == null ? nextId() : Number(task.id);
  mutate((db) => {
    const record = {
      id,
      title: (task.title || '').trim(),
      timeMinutes: task.timeMinutes == null ? null : Number(task.timeMinutes),
      endTimeMinutes: task.timeMinutes != null && task.endTimeMinutes != null ? Number(task.endTimeMinutes) : null,
      preReminderMinutes: Math.min(1440, Math.max(0, Number(task.preReminderMinutes) || 10)),
      details: (task.details || '').trim(),
      createdAt: task.createdAt || Date.now(),
    };
    if (!record.title) return;
    const index = db.libraryTasks.findIndex((t) => t.id === id);
    if (index >= 0) db.libraryTasks[index] = record;
    else db.libraryTasks.push(record);
  });
  return id;
}

export function deleteLibraryTask(id) {
  mutate((db) => {
    db.libraryTasks = db.libraryTasks.filter((t) => t.id !== Number(id));
  });
}

// -------------------------------------------------------- common-task picks

export function setCommonSelection(hobbyId, date, subtaskIds) {
  mutate((db) => {
    const key = `${Number(hobbyId)}|${date}`;
    if (!subtaskIds.length) db.selections.delete(key);
    else db.selections.set(key, new Set(subtaskIds.map(Number)));
  });
}

// ------------------------------------------------------------- day overrides

export function setDayOverride(hobbyId, date, { startMinutes, endTimeMinutes, preReminderMinutes }) {
  mutate((db) => {
    const key = `${Number(hobbyId)}|${date}`;
    if (startMinutes == null && endTimeMinutes == null) {
      db.overrides.delete(key);
    } else {
      db.overrides.set(key, {
        hobbyId: Number(hobbyId),
        date,
        startMinutes: startMinutes == null ? null : Number(startMinutes),
        endTimeMinutes: endTimeMinutes == null ? null : Number(endTimeMinutes),
        preReminderMinutes: Math.min(1440, Math.max(0, Number(preReminderMinutes) || 10)),
      });
    }
  });
}

export function clearDayOverride(hobbyId, date) {
  mutate((db) => {
    db.overrides.delete(`${Number(hobbyId)}|${date}`);
  });
}

// ------------------------------------------------------------------- logging

function primaryLog(db, hobbyId, key) {
  return (db.logsByDay.get(`${hobbyId}|${key}`) || []).find((l) => l.subtaskId == null) || null;
}

function latestSession(db, hobbyId, key) {
  const sessions = (db.logsByDay.get(`${hobbyId}|${key}`) || []).filter((l) => l.subtaskId == null);
  if (!sessions.length) return null;
  return sessions.sort((a, b) => b.loggedAt - a.loggedAt)[0];
}

function upsertPrimary(db, hobbyId, key, patch) {
  let log = latestSession(db, hobbyId, key);
  const now = Date.now();
  if (!log) {
    log = {
      id: nextId(),
      hobbyId,
      date: key,
      subtaskId: null,
      done: false,
      amounts: {},
      amount: null,
      comment: null,
      loggedAt: now,
    };
    db.logs.push(log);
  } else {
    log.loggedAt = now;
  }
  Object.assign(log, patch);
  log.amount = Object.values(log.amounts || {})[0] ?? null;
  return log;
}

export function setCheckIn(hobbyId, key, done) {
  mutate((db) => {
    upsertPrimary(db, hobbyId, key, { done });
  });
}

export function toggleCheck(hobbyId, key) {
  const hobby = store.db.hobbiesById.get(Number(hobbyId));
  if (!hobby) return;
  const log = primaryLog(store.db, hobby.id, key);
  const done = Boolean(log?.done);
  if (hobby.type === TYPES.QUANTITY) {
    if (done) {
      setCheckIn(hobby.id, key, false);
      return;
    }
    const amounts = { ...(log?.amounts || {}) };
    for (const m of hobby.measurements) amounts[m.unit] = m.target ?? 0;
    mutate((db) => {
      const updated = upsertPrimary(db, hobby.id, key, { done: true, amounts });
      updated.amount = Object.values(amounts)[0] ?? null;
    });
    return;
  }
  setCheckIn(hobby.id, key, !done);
}

export function adjustAmount(hobbyId, key, measurement, delta) {
  const hobby = store.db.hobbiesById.get(Number(hobbyId));
  if (!hobby) return;
  const log = latestSession(store.db, hobby.id, key);
  const current = Number(log?.amounts?.[measurement.unit] || 0);
  const next = Math.max(0, Math.round((current + delta) * 100) / 100);
  mutate((db) => {
    const amounts = { ...(log?.amounts || {}), [measurement.unit]: next };
    const anyValue = Object.values(amounts).some((v) => v > 0);
    const updated = upsertPrimary(db, hobby.id, key, { done: anyValue, amounts });
    updated.amount = Object.values(amounts)[0] ?? null;
  });
}

export function setAmountValue(hobbyId, key, measurement, value) {
  const hobby = store.db.hobbiesById.get(Number(hobbyId));
  if (!hobby) return;
  const log = latestSession(store.db, hobby.id, key);
  const next = Math.max(0, Number(value) || 0);
  mutate((db) => {
    const amounts = { ...(log?.amounts || {}), [measurement.unit]: next };
    const anyValue = Object.values(amounts).some((v) => v > 0);
    const updated = upsertPrimary(db, hobby.id, key, { done: anyValue, amounts });
    updated.amount = Object.values(amounts)[0] ?? null;
  });
}

export function toggleSubtask(hobbyId, subtaskId, key) {
  mutate((db) => {
    const entries = db.logsByDay.get(`${Number(hobbyId)}|${key}`) || [];
    const existing = entries.find((l) => l.subtaskId === Number(subtaskId));
    const now = Date.now();
    if (existing) {
      existing.done = !existing.done;
      existing.loggedAt = now;
    } else {
      db.logs.push({
        id: nextId(),
        hobbyId: Number(hobbyId),
        date: key,
        subtaskId: Number(subtaskId),
        done: true,
        amounts: {},
        amount: null,
        comment: null,
        loggedAt: now,
      });
    }
  });
}

/** Add an extra session for hobbies that allow more than one per day. */
export function addSession(hobbyId, key) {
  mutate((db) => {
    db.logs.push({
      id: nextId(),
      hobbyId: Number(hobbyId),
      date: key,
      subtaskId: null,
      done: true,
      amounts: {},
      amount: null,
      comment: null,
      loggedAt: Date.now(),
    });
  });
}

/** Remove a specific session (the extra sessions stepper's "−"). */
export function removeSession(logId) {
  const id = Number(logId);
  mutate((db) => {
    db.logs = db.logs.filter((l) => l.id !== id);
  });
}

/** Undo the most recent logged session (occasional / single-session hobbies). */
export function unlogSession(hobbyId, key) {
  const log = latestSession(store.db, Number(hobbyId), key);
  if (!log) return;
  mutate((db) => {
    const row = db.logs.find((l) => l.id === log.id);
    if (row) {
      row.done = false;
      row.loggedAt = Date.now();
    }
  });
}

export function setHobbyComment(hobbyId, key, comment) {
  mutate((db) => {
    db.comments.set(`${Number(hobbyId)}|${key}`, {
      hobbyId: Number(hobbyId),
      date: key,
      comment,
      updatedAt: Date.now(),
    });
  });
}

function ensureReview(db, key) {
  let review = db.reviews.get(key);
  if (!review) {
    review = { date: key, rating: 0, summary: '', completed: false, completedPct: null, updatedAt: 0 };
    db.reviews.set(key, review);
  }
  return review;
}

export function setRating(key, rating) {
  mutate((db) => {
    const review = ensureReview(db, key);
    review.rating = Number(rating);
    review.updatedAt = Date.now();
  });
}

/**
 * v17 §2.1: toggling "Day completed" also owns the frozen completion snapshot.
 * - ON: store `completedPct = round1(live achievement pct)` (even 0 for an empty
 *   day) in the same review mutation, computed before the flag changes; later
 *   hobby/task edits never rewrite it.
 * - OFF: clear `completedPct` to null; re-checking captures the then-current
 *   live value.
 * Rating/day-note edits go through setRating/setDaySummary and never touch the
 * snapshot.
 */
export function setCompleted(key, completed) {
  const on = Boolean(completed);
  mutate((db) => {
    const review = ensureReview(db, key);
    if (on) {
      const live = achievementStats(db, key);
      review.completed = true;
      review.completedPct = achievementPercent(live.earned, live.total);
    } else {
      review.completed = false;
      review.completedPct = null;
    }
    review.updatedAt = Date.now();
  });
}

/**
 * v17 §2.1 #7: freeze legacy completed reviews (completed, no valid
 * `completedPct` snapshot) at the current live achievement percentage. Runs the
 * pure `backfillCompletedPcts` planner inside `mutate` only when there is
 * something to fill (otherwise it is a true no-op: no emit, no publish, no
 * dirty flag), bumps each filled review's `updatedAt`, and lets `markDirty`
 * schedule the publish that shares the snapshots with the other client.
 * Callers decide when it is safe to run: live remote snapshots, refresh/pull
 * paths and explicit Settings restores/imports (main.js / settings.js). The
 * in-memory demo seed (`?demo=1`) is loaded directly and never backfilled.
 */
export function backfillCompletionSnapshots() {
  const pending = [];
  for (const review of store.db.reviews.values()) {
    if (review?.completed && review.date && validCompletedPct(review.completedPct) == null) pending.push(review.date);
  }
  if (!pending.length) return 0;
  let count = 0;
  mutate((db) => {
    count = backfillCompletedPcts(db);
    if (count > 0) {
      const at = Date.now();
      for (const date of pending) {
        const review = db.reviews.get(date);
        if (review) review.updatedAt = at;
      }
    }
  });
  return count;
}

export function setDaySummary(key, summary) {
  mutate((db) => {
    const review = ensureReview(db, key);
    review.summary = summary;
    review.updatedAt = Date.now();
  });
}

// ------------------------------------------------------------ account scoped

export function setQuote(quote) {
  mutate((db) => {
    db.quote = String(quote || '').slice(0, 200);
    db.quoteUpdatedAt = Date.now();
  });
}

export function setChallengeStart(dateKey) {
  mutate((db) => {
    db.challengeStart = dateKey || null;
    db.challengeStartUpdatedAt = Date.now();
  });
}

/**
 * v15 §1.4/§1.6 (V15.2 first-day model): replace the whole Hijri adjustment
 * map ("YYYY-MM" -> Gregorian day-1 key; JSON string, plain object or Map,
 * legacy 29/30 month lengths are converted on parse). Stored canonical (sorted
 * keys, '' when empty) and synced with a fresh timestamp so the newest map
 * wins the scalar merge. Setting an empty map is a real reset.
 */
export function setHijriAdjustments(raw) {
  const canonical = hijriAdjustmentsToWire(raw);
  mutate((db) => {
    db.hijriAdjustments = canonical;
    db.hijriAdjustmentsUpdatedAt = Date.now();
  });
}

/** Parsed Hijri first-day overrides: `Map<'YYYY-MM', 'YYYY-MM-DD'>` (empty when unset). */
export function hijriAdjustments() {
  return parseHijriAdjustments(store.db.hijriAdjustments);
}

/** Keep hobbies, clear logs / streaks / ratings / comments (phone parity). */
export function resetTracking() {
  saveLocalBackupBeforeChange(DOMAINS.HOBBY, 'pre_clear');
  mutate((db) => {
    db.logs = [];
    db.reviews.clear();
    db.comments.clear();
    // v13: cancellations are per-day tracking records (Android parity).
    db.cancellations.clear();
  });
}

/** Delete every hobby and all data (phone parity). */
export function clearAllData() {
  saveLocalBackupBeforeChange(DOMAINS.HOBBY, 'pre_clear');
  mutate((db) => {
    db.hobbies = [];
    db.subtasks = [];
    db.logs = [];
    db.reviews.clear();
    db.comments.clear();
    db.todos = [];
    db.libraryTasks = [];
    db.selections.clear();
    db.overrides.clear();
    db.cancellations.clear();
    db.targets = [];
  });
}

/** Replace local data with an imported JSON snapshot (phone parity). */
export function importSnapshotData(data) {
  saveLocalBackupBeforeChange(DOMAINS.HOBBY, 'pre_import');
  saveLocalBackupBeforeChange(DOMAINS.MANAGEMENT, 'pre_import');
  const db = parseSnapshot(data);
  mutate(() => {
    store.db = db;
  });
}

export function currentToday() {
  return todayKey();
}


// ------------------------------------------------------- v12 shared helpers
// Priority clamp, label validation and the label palette are shared with the
// Android AppRepository (docs/PROJECTS_V2.md, business rules 12-13).

export const LABEL_COLORS = ['#2563EB', '#16A34A', '#F59E0B', '#DC2626', '#8B5CF6', '#0D9488', '#DB2777', '#111827'];

const LABEL_NAME_RE = /^[A-Za-z0-9-]+$/;
const FALLBACK_LABEL_COLOR = '#2563EB';

/** Integer priority clamped to 0..3 (0 = none, 3 = highest). */
export function clampPriority(value) {
  return Math.min(3, Math.max(0, Math.round(Number(value) || 0)));
}

/** Validated label name (trimmed, 1-24 chars, letters/digits/- only) or null. */
function normaliseLabelName(name) {
  const trimmed = String(name ?? '').trim();
  if (trimmed.length < 1 || trimmed.length > 24) return null;
  if (!LABEL_NAME_RE.test(trimmed)) return null;
  return trimmed;
}

/** Palette colour or the fallback blue. */
function normaliseLabelColor(color) {
  const value = String(color ?? '').trim();
  return LABEL_COLORS.includes(value) ? value : FALLBACK_LABEL_COLOR;
}

/** Unique, ascending label ids that exist in the registry. */
function sanitiseLabelIds(db, ids) {
  const out = new Set();
  for (const raw of Array.isArray(ids) ? ids : []) {
    const id = Number(raw);
    if (db.labelsById.has(id)) out.add(id);
  }
  return [...out].sort((a, b) => a - b);
}

function nextNoteSortOrder(db) {
  return db.notes.reduce((max, note) => Math.max(max, Number(note.sortOrder) || 0), -1) + 1;
}

/** Return the project's note, creating it (and project.noteId) when missing. */
function ensureProjectNote(db, project, at) {
  if (project.noteId) {
    const existing = db.notesById.get(project.noteId);
    if (existing) return existing;
  }
  const note = {
    id: nextId(),
    title: project.name,
    projectId: project.id,
    sortOrder: nextNoteSortOrder(db),
    createdAt: at,
    updatedAt: at,
  };
  db.notes.push(note);
  project.noteId = note.id;
  project.updatedAt = at;
  return note;
}

/** Remove the given ids from every ticket and note row (label deletion). */
function stripLabelIds(db, removedIds, at) {
  const gone = new Set(removedIds.map(Number));
  const touchedNotes = new Set();
  for (const ticket of db.tickets) {
    if (!Array.isArray(ticket.labelIds) || !ticket.labelIds.some((id) => gone.has(id))) continue;
    ticket.labelIds = ticket.labelIds.filter((id) => !gone.has(id));
    ticket.updatedAt = at;
    const row = ticket.noteRowId ? db.noteRows.find((r) => r.id === ticket.noteRowId) : null;
    if (row) {
      row.labelIds = (row.labelIds || []).filter((id) => !gone.has(id));
      row.updatedAt = at;
      touchedNotes.add(row.noteId);
    }
  }
  for (const row of db.noteRows) {
    if (!Array.isArray(row.labelIds) || !row.labelIds.some((id) => gone.has(id))) continue;
    row.labelIds = row.labelIds.filter((id) => !gone.has(id));
    row.updatedAt = at;
    touchedNotes.add(row.noteId);
  }
  for (const noteId of touchedNotes) {
    const note = db.notesById.get(noteId);
    if (note) note.updatedAt = at;
  }
}

// ---------------------------------------------------------------- projects
// Business rules for the project/ticket/note feature are documented in
// docs/PROJECTS_V2.md; keep them in sync with the Android AppRepository.

const DEFAULT_STATUS_NAMES = ['Todo', 'In progress', 'Dev', 'Prod'];

function mutateManagement(fn) {
  mutate(fn, DOMAINS.MANAGEMENT);
}

function timestamp() {
  return Date.now();
}

export function defaultStatuses() {
  return DEFAULT_STATUS_NAMES.map((name) => ({ id: nextId(), name }));
}

/** Status ids must belong to the project; fall back to the default status. */
function validStatusId(project, statusId) {
  if (project.statuses.some((s) => s.id === Number(statusId))) return Number(statusId);
  return project.defaultStatusId ?? project.statuses[0]?.id ?? 0;
}

function nextOrderForStatus(db, projectId, statusId) {
  const tickets = db.tickets.filter((t) => t.projectId === projectId && t.statusId === statusId);
  return tickets.reduce((max, t) => Math.max(max, t.order), -1) + 1;
}

/** Next display number for a new ticket in a project (never reuses numbers). */
function nextTicketNumberFor(db, projectId) {
  return db.tickets
    .filter((t) => t.projectId === Number(projectId))
    .reduce((max, t) => Math.max(max, Number(t.number) || 0), 0) + 1;
}

/**
 * v15 §2.1 display label: `PREFIX-12`, `#12`, or `#—` for an unassigned
 * (transient, `number == 0`) ticket.
 */
export function ticketLabel(project, ticket) {
  const number = Math.max(0, Math.round(Number(ticket?.number) || 0));
  if (number <= 0) return '#—';
  const prefix = sanitiseTicketPrefix(project?.ticketPrefix);
  return prefix ? `${prefix}-${number}` : `#${number}`;
}

function nextRowOrder(db, noteId) {
  const rows = db.noteRows.filter((r) => r.noteId === noteId);
  return rows.reduce((max, r) => Math.max(max, r.order), -1) + 1;
}

function appendNoteRowForTicket(db, project, ticket) {
  if (!project?.noteId) return;
  const note = db.notesById.get(project.noteId);
  if (!note) return;
  const at = timestamp();
  const row = {
    id: nextId(),
    noteId: note.id,
    text: ticket.title,
    details: ticket.description || '',
    done: ticket.done,
    order: nextRowOrder(db, note.id),
    ticketId: ticket.id,
    priority: clampPriority(ticket.priority),
    labelIds: [...(ticket.labelIds || [])],
    createdAt: ticket.createdAt || at,
    updatedAt: at,
  };
  db.noteRows.push(row);
  ticket.noteRowId = row.id;
  note.updatedAt = at;
}

export function createProject(draft = {}) {
  let createdId = null;
  mutateManagement((db) => {
    const at = timestamp();
    const name = (draft.name || '').trim();
    if (!name) return;
    const statuses = (draft.statuses && draft.statuses.length ? draft.statuses : defaultStatuses())
      .map((s) => ({ id: Number(s.id) || nextId(), name: (s.name || 'Status').trim() || 'Status' }));
    const noteId = nextId();
    const project = {
      id: nextId(),
      name,
      description: (draft.description || '').trim(),
      color: draft.color || '#16A34A',
      statuses,
      defaultStatusId: statuses.some((s) => s.id === Number(draft.defaultStatusId))
        ? Number(draft.defaultStatusId)
        : statuses[0].id,
      doneStatusId: statuses.some((s) => s.id === Number(draft.doneStatusId))
        ? Number(draft.doneStatusId)
        : null,
      noteId,
      archived: false,
      pinned: Boolean(draft.pinned),
      ticketPrefix: sanitiseTicketPrefix(draft.ticketPrefix),
      createdAt: at,
      updatedAt: at,
    };
    db.projects.push(project);
    db.notes.push({
      id: noteId,
      title: name,
      projectId: project.id,
      sortOrder: nextNoteSortOrder(db),
      createdAt: at,
      updatedAt: at,
    });
    createdId = project.id;
  });
  return createdId;
}

export function updateProject(id, patch = {}) {
  const projectId = Number(id);
  mutateManagement((db) => {
    const project = db.projectsById.get(projectId);
    if (!project) return;
    const at = timestamp();
    let renamedTo = null;
    if (patch.name != null) {
      const name = String(patch.name).trim();
      if (name) {
        renamedTo = name;
        project.name = name;
      }
    }
    if (patch.description != null) project.description = String(patch.description).trim();
    if (patch.color) project.color = patch.color;
    if (patch.ticketPrefix != null) project.ticketPrefix = sanitiseTicketPrefix(patch.ticketPrefix);
    if (patch.archived != null) project.archived = Boolean(patch.archived);
    if (patch.pinned != null) project.pinned = Boolean(patch.pinned);
    if (Array.isArray(patch.statuses) && patch.statuses.length) {
      const oldIds = new Set(project.statuses.map((s) => s.id));
      project.statuses = patch.statuses.map((s) => ({
        id: Number(s.id) || nextId(),
        name: (s.name || 'Status').trim() || 'Status',
      }));
      const newIds = new Set(project.statuses.map((s) => s.id));
      const fallback = patch.defaultStatusId && newIds.has(Number(patch.defaultStatusId))
        ? Number(patch.defaultStatusId)
        : project.statuses[0].id;
      if (!newIds.has(project.defaultStatusId)) project.defaultStatusId = fallback;
      // v13: deleting the done status clears it (same rule as the default one).
      if (project.doneStatusId != null && !newIds.has(project.doneStatusId)) project.doneStatusId = null;
      // Tickets whose status disappeared move to the default status.
      for (const ticket of db.tickets) {
        if (ticket.projectId !== project.id) continue;
        if (!newIds.has(ticket.statusId)) {
          ticket.statusId = project.defaultStatusId;
          ticket.order = nextOrderForStatus(db, project.id, ticket.statusId);
          ticket.updatedAt = at;
        }
      }
      if (patch.defaultStatusId && newIds.has(Number(patch.defaultStatusId))) {
        project.defaultStatusId = Number(patch.defaultStatusId);
      }
      if (patch.doneStatusId !== undefined) {
        if (patch.doneStatusId == null) project.doneStatusId = null;
        else if (newIds.has(Number(patch.doneStatusId))) project.doneStatusId = Number(patch.doneStatusId);
      }
      void oldIds;
    } else if (patch.defaultStatusId != null) {
      const wanted = Number(patch.defaultStatusId);
      if (project.statuses.some((s) => s.id === wanted)) project.defaultStatusId = wanted;
    }
    if (patch.doneStatusId !== undefined) {
      if (patch.doneStatusId == null) project.doneStatusId = null;
      else if (project.statuses.some((s) => s.id === Number(patch.doneStatusId))) {
        project.doneStatusId = Number(patch.doneStatusId);
      }
    }
    project.updatedAt = at;
    if (renamedTo && project.noteId) {
      const note = db.notesById.get(project.noteId);
      if (note) {
        note.title = renamedTo;
        note.updatedAt = at;
      }
    }
  });
}

export function deleteProject(id) {
  const projectId = Number(id);
  mutateManagement((db) => {
    const project = db.projectsById.get(projectId);
    if (!project) return;
    db.tickets = db.tickets.filter((t) => t.projectId !== projectId);
    if (project.noteId) {
      db.noteRows = db.noteRows.filter((r) => r.noteId !== project.noteId);
      db.notes = db.notes.filter((n) => n.id !== project.noteId);
    }
    db.projects = db.projects.filter((p) => p.id !== projectId);
  });
}

// ------------------------------------------------------------------ tickets

export function createTicket(projectId, draft = {}) {
  let createdId = null;
  mutateManagement((db) => {
    const project = db.projectsById.get(Number(projectId));
    const title = (draft.title || '').trim();
    if (!project || !title) return;
    const at = timestamp();
    const statusId = validStatusId(project, draft.statusId);
    // v14: callers may pre-allocate the id (the attachments editor uploads the
    // bytes before the ticket record is written).
    const wantedId = Number(draft.id);
    const ticket = {
      id: Number.isFinite(wantedId) && wantedId > 0 ? wantedId : nextId(),
      projectId: project.id,
      title,
      description: (draft.description || '').trim(),
      statusId,
      order: nextOrderForStatus(db, project.id, statusId),
      // v13: a ticket created in the done status is done unless `done` is explicit.
      done: draft.done != null ? Boolean(draft.done) : statusId === project.doneStatusId,
      noteRowId: null,
      priority: clampPriority(draft.priority),
      labelIds: sanitiseLabelIds(db, draft.labelIds),
      // v14: metadata only (bytes live in Firestore att_* docs, never here).
      attachments: attachmentsToWire(draft.attachments),
      // v15 §2.2: display identity inside the project, max + 1.
      number: nextTicketNumberFor(db, project.id),
      createdAt: at,
      updatedAt: at,
    };
    db.tickets.push(ticket);
    appendNoteRowForTicket(db, project, ticket);
    createdId = ticket.id;
  });
  return createdId;
}

export function updateTicket(id, patch = {}) {
  const ticketId = Number(id);
  mutateManagement((db) => {
    const ticket = db.tickets.find((t) => t.id === ticketId);
    if (!ticket) return;
    const project = db.projectsById.get(ticket.projectId);
    const at = timestamp();
    let changed = false;
    if (patch.title != null) {
      const title = String(patch.title).trim();
      if (title) { ticket.title = title; changed = true; }
    }
    if (patch.description != null) { ticket.description = String(patch.description).trim(); changed = true; }
    // v13: `done` is a patch, not an unconditional write — the editors always
    // submit the form value, so a value equal to the stored flag is not an
    // explicit change. This lets a status move into the done column auto-complete
    // the ticket while a real user toggle always wins (Android parity).
    const donePatch = patch.done == null ? null : Boolean(patch.done);
    const explicitDone = donePatch != null && donePatch !== ticket.done;
    if (explicitDone) { ticket.done = donePatch; changed = true; }
    if (patch.priority != null) {
      const priority = clampPriority(patch.priority);
      if (priority !== ticket.priority) { ticket.priority = priority; changed = true; }
    }
    if (patch.labelIds != null) {
      const labelIds = sanitiseLabelIds(db, patch.labelIds);
      if (labelIds.join(',') !== (ticket.labelIds || []).join(',')) {
        ticket.labelIds = labelIds;
        changed = true;
      }
    }
    // v14: attachment metadata (bytes are uploaded/deleted by the editor).
    if (patch.attachments != null) {
      const attachments = attachmentsToWire(patch.attachments);
      if (JSON.stringify(attachments) !== JSON.stringify(attachmentsToWire(ticket.attachments))) {
        ticket.attachments = attachments;
        changed = true;
      }
    }
    // createdAt is only ever set by an explicit edit (> 0).
    if (patch.createdAt != null) {
      const createdAt = Number(patch.createdAt);
      if (Number.isFinite(createdAt) && createdAt > 0) {
        ticket.createdAt = createdAt;
        changed = true;
      }
    }
    if (patch.statusId != null && project) {
      const statusId = validStatusId(project, patch.statusId);
      if (statusId !== ticket.statusId) {
        const previousStatusId = ticket.statusId;
        ticket.statusId = statusId;
        ticket.order = nextOrderForStatus(db, project.id, statusId);
        // v13: moving into the project's done status auto-checks `done`, unless
        // the caller explicitly flipped the flag in the same edit.
        if (!explicitDone && statusId !== previousStatusId && statusId === project.doneStatusId) {
          ticket.done = true;
        }
        changed = true;
      }
    }
    if (patch.order != null) { ticket.order = Number(patch.order); changed = true; }
    if (!changed) return;
    ticket.updatedAt = at;
    const row = ticket.noteRowId ? db.noteRows.find((r) => r.id === ticket.noteRowId) : null;
    if (row) {
      row.text = ticket.title;
      row.details = ticket.description || '';
      row.done = ticket.done;
      row.priority = clampPriority(ticket.priority);
      row.labelIds = [...(ticket.labelIds || [])];
      row.createdAt = ticket.createdAt;
      row.updatedAt = at;
    }
  });
}

export function moveTicket(id, statusId) {
  updateTicket(id, { statusId });
}

/** v13: explicit done checkbox (stays independent from the status column). */
export function setTicketDone(id, done) {
  updateTicket(id, { done: Boolean(done) });
}

/** One column's tickets in board order (stable: order, then id). */
function orderedTicketsFor(db, projectId, statusId) {
  return db.tickets
    .filter((t) => t.projectId === projectId && t.statusId === statusId)
    .sort((a, b) => (a.order - b.order) || (a.id - b.id));
}

/** The column's tickets after `ticket` is placed before `beforeTicketId` (null = end). */
function insertIntoColumn(db, ticket, targetStatusId, beforeTicketId) {
  const column = orderedTicketsFor(db, ticket.projectId, targetStatusId);
  const siblings = column.filter((t) => t.id !== ticket.id);
  const wanted = beforeTicketId == null
    ? siblings.length
    : siblings.findIndex((t) => t.id === Number(beforeTicketId));
  const insertAt = wanted < 0 ? siblings.length : wanted;
  return { column, next: [...siblings.slice(0, insertAt), ticket, ...siblings.slice(insertAt)] };
}

/**
 * Drag & drop ordering: place a ticket before `beforeTicketId` (null = end of
 * the column) in `statusId`, moving it there first when the status changes.
 * The affected column(s) are reindexed to a dense 0..n-1 `order` so the board
 * order is stable and syncs through the normal management snapshot. The
 * project-note mirror (`noteRowId`) is preserved; a pure reorder does not bump
 * `updatedAt` (a status change does, like updateTicket). Returns true when the
 * board order actually changed; an in-place drop is a true no-op (the domain is
 * not marked dirty).
 */
export function reorderTicket(id, statusId, beforeTicketId = null) {
  const ticketId = Number(id);
  const ticket = store.db.tickets.find((t) => t.id === ticketId);
  const project = ticket ? store.db.projectsById.get(ticket.projectId) : null;
  if (!ticket || !project) return false;
  const targetStatusId = validStatusId(project, statusId);
  const sourceStatusId = ticket.statusId;
  const preview = insertIntoColumn(store.db, ticket, targetStatusId, beforeTicketId);
  const unchanged = sourceStatusId === targetStatusId
    && preview.next.length === preview.column.length
    && preview.next.every((t, index) => t.id === preview.column[index].id);
  if (unchanged) return false;

  mutateManagement((db) => {
    const live = db.tickets.find((t) => t.id === ticketId);
    if (!live) return;
    const source = live.statusId;
    const at = timestamp();
    const { next } = insertIntoColumn(db, live, targetStatusId, beforeTicketId);
    next.forEach((t, index) => { if (t.order !== index) t.order = index; });
    if (source !== targetStatusId) {
      live.statusId = targetStatusId;
      // v13: dropping into the done column auto-checks `done`.
      const project = db.projectsById.get(live.projectId);
      if (project && targetStatusId === project.doneStatusId) live.done = true;
      live.updatedAt = at;
      // Mirror the normal status update onto the linked project-note row.
      const row = live.noteRowId ? db.noteRows.find((r) => r.id === live.noteRowId) : null;
      if (row) {
        row.done = live.done;
        row.updatedAt = at;
      }
      // The ticket just left its old column: densify the remaining orders.
      orderedTicketsFor(db, live.projectId, source).forEach((t, index) => { if (t.order !== index) t.order = index; });
    }
  });
  return true;
}

export function deleteTicket(id) {
  const ticketId = Number(id);
  mutateManagement((db) => {
    const ticket = db.tickets.find((t) => t.id === ticketId);
    if (!ticket) return;
    db.tickets = db.tickets.filter((t) => t.id !== ticketId);
    if (ticket.noteRowId) {
      db.noteRows = db.noteRows.filter((r) => r.id !== ticket.noteRowId);
    }
  });
}

/** Move a ticket (and its mirrored row) into another project / status (rule 15). */
export function moveTicketToProject(ticketId, targetProjectId, targetStatusId = null) {
  const ticketKey = Number(ticketId);
  const projectKey = Number(targetProjectId);
  let result = -1;
  mutateManagement((db) => {
    const ticket = db.tickets.find((t) => t.id === ticketKey);
    const target = db.projectsById.get(projectKey);
    if (!ticket || !target) return;
    const at = timestamp();
    const previousStatusId = ticket.statusId;
    ticket.projectId = target.id;
    ticket.statusId = targetStatusId == null
      ? validStatusId(target, null)
      : validStatusId(target, targetStatusId);
    // v13: arriving in the target project's done status auto-checks `done`.
    if (ticket.statusId !== previousStatusId && ticket.statusId === target.doneStatusId) ticket.done = true;
    // Appended to the end of the target column (the ticket itself is excluded).
    const column = db.tickets.filter(
      (t) => t.id !== ticket.id && t.projectId === target.id && t.statusId === ticket.statusId,
    );
    ticket.order = column.reduce((max, t) => Math.max(max, t.order), -1) + 1;
    // v15 §2.2: a moved ticket gets a fresh display number in its new project.
    ticket.number = nextTicketNumberFor(db, target.id);
    ticket.updatedAt = at;

    let row = ticket.noteRowId ? db.noteRows.find((r) => r.id === ticket.noteRowId) : null;
    if (row) {
      row.done = ticket.done;
      const targetNote = ensureProjectNote(db, target, at);
      const sourceNote = db.notesById.get(row.noteId);
      row.noteId = targetNote.id;
      row.order = nextRowOrder(db, targetNote.id);
      row.updatedAt = at;
      targetNote.updatedAt = at;
      if (sourceNote && sourceNote.id !== targetNote.id) sourceNote.updatedAt = at;
    } else if (target.noteId) {
      // No row yet but the target has a note: create the mirrored row now.
      const targetNote = db.notesById.get(target.noteId);
      if (targetNote) {
        const created = {
          id: nextId(),
          noteId: targetNote.id,
          text: ticket.title,
          details: ticket.description || '',
          done: ticket.done,
          order: nextRowOrder(db, targetNote.id),
          ticketId: ticket.id,
          priority: clampPriority(ticket.priority),
          labelIds: [...(ticket.labelIds || [])],
          createdAt: ticket.createdAt,
          updatedAt: at,
        };
        db.noteRows.push(created);
        ticket.noteRowId = created.id;
        targetNote.updatedAt = at;
      }
    }
    result = ticket.id;
  });
  return result;
}

/** Clone a ticket into another project with a fresh mirrored row (rule 16). */
export function cloneTicketToProject(ticketId, targetProjectId, targetStatusId = null) {
  const ticketKey = Number(ticketId);
  const projectKey = Number(targetProjectId);
  let createdId = -1;
  mutateManagement((db) => {
    const source = db.tickets.find((t) => t.id === ticketKey);
    const target = db.projectsById.get(projectKey);
    if (!source || !target) return;
    const at = timestamp();
    const statusId = targetStatusId == null
      ? validStatusId(target, null)
      : validStatusId(target, targetStatusId);
    const copy = {
      id: nextId(),
      projectId: target.id,
      title: source.title,
      description: source.description || '',
      statusId,
      order: nextOrderForStatus(db, target.id, statusId),
      // v13: clone keeps the source done flag, then the done-status rule applies.
      done: statusId !== source.statusId && statusId === target.doneStatusId
        ? true
        : Boolean(source.done),
      noteRowId: null,
      priority: clampPriority(source.priority),
      labelIds: sanitiseLabelIds(db, source.labelIds),
      // Attachments are not cloned: their bytes belong to the source ticket.
      attachments: [],
      createdAt: at,
      updatedAt: at,
    };
    db.tickets.push(copy);
    const targetNote = ensureProjectNote(db, target, at);
    const row = {
      id: nextId(),
      noteId: targetNote.id,
      text: copy.title,
      details: copy.description,
      done: copy.done,
      order: nextRowOrder(db, targetNote.id),
      ticketId: copy.id,
      priority: copy.priority,
      labelIds: [...copy.labelIds],
      createdAt: at,
      updatedAt: at,
    };
    db.noteRows.push(row);
    copy.noteRowId = row.id;
    targetNote.updatedAt = at;
    createdId = copy.id;
  });
  return createdId;
}

// -------------------------------------------------------------------- notes

export function createNote(draft = {}) {
  let createdId = null;
  mutateManagement((db) => {
    const at = timestamp();
    const note = {
      id: nextId(),
      title: (draft.title || 'Untitled note').trim() || 'Untitled note',
      projectId: null,
      sortOrder: nextNoteSortOrder(db),
      pinned: Boolean(draft.pinned),
      createdAt: at,
      updatedAt: at,
    };
    db.notes.push(note);
    createdId = note.id;
  });
  return createdId;
}

export function updateNote(id, patch = {}) {
  const noteId = Number(id);
  mutateManagement((db) => {
    const note = db.notesById.get(noteId);
    if (!note) return;
    let contentChanged = false;
    if (patch.title != null) {
      const title = String(patch.title).trim();
      if (title && title !== note.title) { note.title = title; contentChanged = true; }
    }
    // v13: pinning is independent metadata and must not look like an edit
    // (it would otherwise reorder the "Last edited" notes sort).
    if (patch.pinned != null) note.pinned = Boolean(patch.pinned);
    if (contentChanged) note.updatedAt = timestamp();
  });
}

// ---------------------------------------------------- v13 pins (projects/notes)

/** Pin/unpin a project. Pinning never bumps the project's edit timestamp. */
export function setProjectPinned(id, pinned) {
  const projectId = Number(id);
  let updated = false;
  mutateManagement((db) => {
    const project = db.projectsById.get(projectId);
    if (!project) return;
    project.pinned = Boolean(pinned);
    updated = true;
  });
  return updated;
}

/** Pin/unpin a note; independent from the project's own pin flag. */
export function setNotePinned(id, pinned) {
  const noteId = Number(id);
  let updated = false;
  mutateManagement((db) => {
    const note = db.notesById.get(noteId);
    if (!note) return;
    note.pinned = Boolean(pinned);
    updated = true;
  });
  return updated;
}

export function deleteNote(id) {
  const noteId = Number(id);
  mutateManagement((db) => {
    const note = db.notesById.get(noteId);
    if (!note) return;
    const at = timestamp();
    if (note.projectId) {
      const project = db.projectsById.get(note.projectId);
      if (project && project.noteId === noteId) {
        project.noteId = null;
        project.updatedAt = at;
      }
    }
    const rowIds = new Set(db.noteRows.filter((r) => r.noteId === noteId).map((r) => r.id));
    db.tickets = db.tickets.filter((t) => !(t.noteRowId && rowIds.has(t.noteRowId)));
    db.noteRows = db.noteRows.filter((r) => r.noteId !== noteId);
    db.notes = db.notes.filter((n) => n.id !== noteId);
  });
}

export function addNoteRow(noteId, text = '', details = '') {
  let createdId = null;
  if (!String(text || '').trim()) return null; // blank rows are editor drafts only
  mutateManagement((db) => {
    const note = db.notesById.get(Number(noteId));
    if (!note) return;
    const at = timestamp();
    const row = {
      id: nextId(),
      noteId: note.id,
      text: String(text),
      details: String(details || ''),
      done: false,
      order: nextRowOrder(db, note.id),
      ticketId: null,
      priority: 0,
      labelIds: [],
      createdAt: at,
      updatedAt: at,
    };
    db.noteRows.push(row);
    note.updatedAt = at;
    if (note.projectId) {
      const project = db.projectsById.get(note.projectId);
      if (project) {
        const statusId = validStatusId(project, null);
        const ticket = {
          id: nextId(),
          projectId: project.id,
          title: row.text.trim() || 'Task',
          description: row.details || '',
          statusId,
          order: nextOrderForStatus(db, project.id, statusId),
          done: false,
          noteRowId: row.id,
          priority: 0,
          labelIds: [],
          createdAt: at,
          updatedAt: at,
        };
        db.tickets.push(ticket);
        row.ticketId = ticket.id;
      }
    }
    createdId = row.id;
  });
  return createdId;
}

export function updateNoteRow(id, patch = {}) {
  const rowId = Number(id);
  if (patch.text !== undefined && !String(patch.text || '').trim()) {
    deleteNoteRow(rowId);
    return;
  }
  mutateManagement((db) => {
    const row = db.noteRows.find((r) => r.id === rowId);
    if (!row) return;
    const at = timestamp();
    let changed = false;
    if (patch.text != null) { row.text = String(patch.text); changed = true; }
    if (patch.details != null) { row.details = String(patch.details); changed = true; }
    if (patch.done != null) { row.done = Boolean(patch.done); changed = true; }
    if (patch.priority != null) {
      const priority = clampPriority(patch.priority);
      if (priority !== row.priority) { row.priority = priority; changed = true; }
    }
    if (patch.labelIds != null) {
      const labelIds = sanitiseLabelIds(db, patch.labelIds);
      if (labelIds.join(',') !== (row.labelIds || []).join(',')) {
        row.labelIds = labelIds;
        changed = true;
      }
    }
    if (patch.createdAt != null) {
      const createdAt = Number(patch.createdAt);
      if (Number.isFinite(createdAt) && createdAt > 0) {
        row.createdAt = createdAt;
        changed = true;
      }
    }
    if (patch.order != null) { row.order = Number(patch.order); changed = true; }
    if (!changed) return;
    row.updatedAt = at;
    const note = db.notesById.get(row.noteId);
    if (note) note.updatedAt = at;
    if (row.ticketId) {
      const ticket = db.tickets.find((t) => t.id === row.ticketId);
      if (ticket) {
        if (patch.text != null) ticket.title = row.text.trim() || 'Task';
        if (patch.details != null) ticket.description = row.details;
        if (patch.done != null) ticket.done = row.done;
        if (patch.priority != null) ticket.priority = clampPriority(row.priority);
        if (patch.labelIds != null) ticket.labelIds = [...(row.labelIds || [])];
        if (patch.createdAt != null && Number(patch.createdAt) > 0) ticket.createdAt = row.createdAt;
        ticket.updatedAt = at;
      }
    }
  });
}

export function toggleNoteRow(id) {
  const row = store.db.noteRows.find((r) => r.id === Number(id));
  if (!row) return;
  updateNoteRow(id, { done: !row.done });
}

export function deleteNoteRow(id) {
  const rowId = Number(id);
  mutateManagement((db) => {
    const row = db.noteRows.find((r) => r.id === rowId);
    if (!row) return;
    db.noteRows = db.noteRows.filter((r) => r.id !== rowId);
    const note = db.notesById.get(row.noteId);
    if (note) note.updatedAt = timestamp();
    if (row.ticketId) db.tickets = db.tickets.filter((t) => t.id !== row.ticketId);
  });
}

/** Move selected note rows into a project (selective; see docs/SYNC_V3.md). */
export function moveNoteRowsToProject(noteId, projectId, rowIds) {
  const noteKey = Number(noteId);
  const projectKey = Number(projectId);
  const wanted = new Set((rowIds || []).map(Number));
  mutateManagement((db) => {
    const note = db.notesById.get(noteKey);
    const project = db.projectsById.get(projectKey);
    if (!note || !project) return;
    const selected = (db.noteRowsByNote.get(noteKey) || [])
      .filter((row) => wanted.has(row.id) && String(row.text || '').trim());
    if (!selected.length) return;
    const at = timestamp();

    // Make sure the project has a note document to receive the rows.
    const target = ensureProjectNote(db, project, at);

    for (const row of selected) {
      row.noteId = target.id;
      row.order = nextRowOrder(db, target.id);
      row.updatedAt = at;
      if (!row.ticketId) {
        const statusId = validStatusId(project, null);
        const ticket = {
          id: nextId(),
          projectId: project.id,
          title: row.text.trim() || 'Task',
          description: row.details || '',
          statusId,
          order: nextOrderForStatus(db, project.id, statusId),
          done: row.done,
          noteRowId: row.id,
          priority: clampPriority(row.priority),
          labelIds: [...(row.labelIds || [])],
          createdAt: at,
          updatedAt: at,
        };
        db.tickets.push(ticket);
        row.ticketId = ticket.id;
      }
    }
    target.updatedAt = at;

    // Source note: delete it only when standalone and now empty.
    const remaining = db.noteRows.filter((r) => r.noteId === noteKey);
    if (!remaining.length && !note.projectId) {
      db.notes = db.notes.filter((n) => n.id !== noteKey);
    } else {
      note.updatedAt = at;
    }
  });
}

/** Backwards-compatible helper: move every non-empty row of a note. */
export function moveNoteToProject(noteId, projectId) {
  const rows = (store.db.noteRowsByNote.get(Number(noteId)) || [])
    .filter((r) => String(r.text || '').trim())
    .map((r) => r.id);
  moveNoteRowsToProject(noteId, projectId, rows);
}

/**
 * v13: turn a standalone note into a project (`docs/FEATURES_V13.md` §4).
 *
 * The same note record becomes the project's note (identity kept), every
 * non-blank row becomes a ticket in the project's first/default status and the
 * row keeps its ticket id. Returns the new project id, or -1 when the note is
 * unknown or already belongs to a project. A blank title promotes as
 * `Untitled note`.
 */
export function promoteNoteToProject(noteId) {
  const key = Number(noteId);
  const existing = store.db.notesById.get(key);
  if (!existing || existing.projectId != null) return -1;
  let projectId = -1;
  mutateManagement((db) => {
    const note = db.notesById.get(key);
    if (!note || note.projectId != null) return;
    const at = timestamp();
    const statuses = defaultStatuses();
    const project = {
      id: nextId(),
      name: String(note.title || '').trim() || 'Untitled note',
      description: '',
      color: '#16A34A',
      statuses,
      defaultStatusId: statuses[0].id,
      doneStatusId: null,
      noteId: note.id,
      archived: false,
      pinned: false,
      createdAt: at,
      updatedAt: at,
    };
    db.projects.push(project);
    // Keep the note's identity: it becomes the project's note. Same record, no
    // new note; like Android, promoting clears its own pin flag.
    note.projectId = project.id;
    note.updatedAt = at;
    note.pinned = false;

    // Rows sorted by their manual order; ticket.order keeps the row's order
    // value (Android parity), blank rows are deleted.
    const rows = [...(db.noteRowsByNote.get(note.id) || [])];
    const blankRowIds = new Set();
    rows.forEach((row) => {
      if (!String(row.text || '').trim()) {
        blankRowIds.add(row.id);
        return;
      }
      const ticket = {
        id: nextId(),
        projectId: project.id,
        title: String(row.text).trim(),
        description: row.details || '',
        statusId: project.defaultStatusId,
        order: Number(row.order) || 0,
        done: Boolean(row.done),
        noteRowId: row.id,
        priority: clampPriority(row.priority),
        labelIds: [...(row.labelIds || [])],
        createdAt: Number(row.createdAt) || at,
        updatedAt: at,
      };
      db.tickets.push(ticket);
      row.ticketId = ticket.id;
      row.updatedAt = at;
    });
    if (blankRowIds.size) {
      db.noteRows = db.noteRows.filter((r) => !blankRowIds.has(r.id));
    }
    projectId = project.id;
  });
  return projectId;
}

// ------------------------------------------------------------------- labels

/** Create (or reuse, by exact case-sensitive name) a label; -1 when invalid. */
export function createLabel(name, color) {
  const clean = normaliseLabelName(name);
  if (!clean) return -1;
  let labelId = -1;
  mutateManagement((db) => {
    const existing = db.labels.find((l) => l.name === clean);
    if (existing) {
      labelId = existing.id;
      return;
    }
    const at = timestamp();
    const label = {
      id: nextId(),
      name: clean,
      color: normaliseLabelColor(color),
      createdAt: at,
      updatedAt: at,
    };
    db.labels.push(label);
    labelId = label.id;
  });
  return labelId;
}

/** Rename/recolour a label (ids are stable). Invalid name or duplicate -> false. */
export function updateLabel(id, patch = {}) {
  const labelId = Number(id);
  let updated = false;
  mutateManagement((db) => {
    const label = db.labelsById.get(labelId);
    if (!label) return;
    let name = label.name;
    if (patch.name != null) {
      const clean = normaliseLabelName(patch.name);
      if (!clean) return;
      if (db.labels.some((l) => l.id !== labelId && l.name === clean)) return;
      name = clean;
    }
    const color = patch.color != null ? normaliseLabelColor(patch.color) : label.color;
    label.name = name;
    label.color = color;
    label.updatedAt = timestamp();
    updated = true;
  });
  return updated;
}

/** Delete a label from the registry and from every ticket / note row. */
export function deleteLabel(id) {
  const labelId = Number(id);
  mutateManagement((db) => {
    if (!db.labelsById.has(labelId)) return;
    db.labels = db.labels.filter((l) => l.id !== labelId);
    stripLabelIds(db, [labelId], timestamp());
  });
}

/** Labels of a ticket, in id order (unknown ids ignored). */
export function labelsForTicket(ticket) {
  const ids = Array.isArray(ticket?.labelIds) ? ticket.labelIds : [];
  return ids.map((id) => store.db.labelsById.get(Number(id))).filter(Boolean);
}

// -------------------------------------------------------- status templates

/** Upsert a saved status template by trimmed case-sensitive name; -1 when invalid. */
export function saveStatusTemplate(name, statusNames) {
  const clean = String(name ?? '').trim();
  const statuses = (Array.isArray(statusNames) ? statusNames : [])
    .map((s) => String(s ?? '').trim())
    .filter(Boolean);
  if (!clean || !statuses.length) return -1;
  let templateId = -1;
  mutateManagement((db) => {
    const at = timestamp();
    const existing = db.statusTemplates.find((t) => t.name === clean);
    if (existing) {
      existing.statuses = statuses;
      existing.updatedAt = at;
      templateId = existing.id;
      return;
    }
    const template = {
      id: nextId(),
      name: clean,
      statuses,
      createdAt: at,
      updatedAt: at,
    };
    db.statusTemplates.push(template);
    templateId = template.id;
  });
  return templateId;
}

export function deleteStatusTemplate(id) {
  const templateId = Number(id);
  mutateManagement((db) => {
    db.statusTemplates = db.statusTemplates.filter((t) => t.id !== templateId);
  });
}

// ------------------------------------------------------------------- notes
// (manual ordering lives in note.sortOrder; reordering never bumps updatedAt)

export function reorderNotes(orderedIds) {
  mutateManagement((db) => {
    (orderedIds || []).forEach((id, index) => {
      const note = db.notesById.get(Number(id));
      if (note) note.sortOrder = index;
    });
  });
}

// --------------------------------------------------------------- selectors

export function ticketsForStatus(projectId, statusId) {
  return store.db.tickets
    .filter((t) => t.projectId === Number(projectId) && t.statusId === Number(statusId))
    .sort((a, b) => (a.order - b.order) || (a.id - b.id));
}

export function statusCounts(project) {
  const counts = new Map(project.statuses.map((s) => [s.id, 0]));
  for (const ticket of store.db.tickets) {
    if (ticket.projectId === project.id && counts.has(ticket.statusId)) {
      counts.set(ticket.statusId, counts.get(ticket.statusId) + 1);
    }
  }
  return counts;
}

export function noteProgress(noteId) {
  const rows = store.db.noteRowsByNote.get(Number(noteId)) || [];
  return { done: rows.filter((r) => r.done).length, total: rows.length };
}

export function noteRows(noteId) {
  return store.db.noteRowsByNote.get(Number(noteId)) || [];
}

/** Union of the label ids used by a note's (non-blank) rows. */
export function noteLabelIds(noteId) {
  const ids = new Set();
  for (const row of noteRows(noteId)) {
    for (const id of row.labelIds || []) {
      if (store.db.labelsById.has(Number(id))) ids.add(Number(id));
    }
  }
  return ids;
}

/** Project activity = max(project.updatedAt, its note's updatedAt, newest ticket). */
export function projectLastActivityAt(project) {
  if (!project) return 0;
  let at = Number(project.updatedAt) || 0;
  if (project.noteId) {
    const note = store.db.notesById.get(Number(project.noteId));
    if (note) at = Math.max(at, Number(note.updatedAt) || 0);
  }
  for (const ticket of store.db.tickets) {
    if (ticket.projectId !== project.id) continue;
    at = Math.max(at, Number(ticket.updatedAt) || 0);
  }
  return at;
}

const FILTER_ALL = 'ALL';
const FILTER_STANDALONE = 'STANDALONE';
const FILTER_PROJECT = 'PROJECT';

const normaliseSelected = (values) => (Array.isArray(values) ? values : [])
  .map(Number)
  .filter((value) => Number.isFinite(value));

/** v13 priority filter: empty selection matches everything (OR within). */
export function matchesAnyPriority(priority, priorities) {
  const wanted = normaliseSelected(priorities);
  if (!wanted.length) return true;
  return wanted.includes(clampPriority(priority));
}

/** Board filter: label group AND priority group must both match. */
export function ticketMatchesFilters(ticket, { labelIds = [], priorities = [] } = {}) {
  if (!ticket) return false;
  const wantedLabels = normaliseSelected(labelIds);
  if (wantedLabels.length) {
    const ids = (Array.isArray(ticket.labelIds) ? ticket.labelIds : []).map(Number);
    if (!ids.some((id) => wantedLabels.includes(id))) return false;
  }
  return matchesAnyPriority(ticket.priority, priorities);
}

/** Project list order: pinned first, then last activity newest first. */
export function projectsOrdered() {
  return [...store.db.projects]
    .filter((project) => !project.archived)
    .sort((a, b) => (Number(b.pinned) - Number(a.pinned))
      || (projectLastActivityAt(b) - projectLastActivityAt(a))
      || (b.id - a.id));
}

const noteEditedAt = (note) => Number(note.updatedAt) || Number(note.createdAt) || 0;
const compareNotesManual = (a, b) => ((a.sortOrder ?? 0) - (b.sortOrder ?? 0))
  || (noteEditedAt(b) - noteEditedAt(a))
  || (b.id - a.id);
const compareNotesEdited = (a, b) => (noteEditedAt(b) - noteEditedAt(a)) || (b.id - a.id);

/** v13 notes order: pinned first (by the active mode), then unpinned. */
export function notesSorted(mode = 'EDITED') {
  const compare = String(mode).toUpperCase() === 'MANUAL' ? compareNotesManual : compareNotesEdited;
  return [...store.db.notes].sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || compare(a, b));
}

/** Full manual order ids, used by the notes reorder arrows. */
export function notesManualOrderIds() {
  return [...store.db.notes].sort(compareNotesManual).map((note) => note.id);
}

export { noteEditedAt, compareNotesManual, compareNotesEdited };

/**
 * Notes search/filter selector: case-insensitive query over the note title, its
 * rows' text and its project name; All/Standalone/Project filter; label ids are
 * an OR match against the note rows' labels.
 */
export function noteMatchesQuery(note, options = {}) {
  const {
    query = '', filter = FILTER_ALL, labelIds = [], priorities = [],
  } = options || {};
  if (!note) return false;
  const kind = String(filter || FILTER_ALL).toUpperCase();
  if (kind === FILTER_STANDALONE && note.projectId != null) return false;
  if (kind === FILTER_PROJECT && note.projectId == null) return false;

  const wanted = normaliseSelected(labelIds);
  if (wanted.length) {
    const own = noteLabelIds(note.id);
    if (!wanted.some((id) => own.has(id))) return false;
  }
  // v13: priority filter over the note's rows (OR), same group rule as labels.
  const wantedPriorities = normaliseSelected(priorities);
  if (wantedPriorities.length) {
    if (!noteRows(note.id).some((row) => matchesAnyPriority(row.priority, wantedPriorities))) return false;
  }

  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return true;
  if (String(note.title || '').toLowerCase().includes(needle)) return true;
  if (noteRows(note.id).some((row) => String(row.text || '').toLowerCase().includes(needle))) return true;
  const project = note.projectId != null ? store.db.projectsById.get(Number(note.projectId)) : null;
  return Boolean(project && String(project.name || '').toLowerCase().includes(needle));
}

// ------------------------------------------------------------ domain actions

/** Clear all hobby data (management untouched). */
export function clearHobbiesData() {
  saveLocalBackupBeforeChange(DOMAINS.HOBBY, 'pre_clear');
  mutate((db) => {
    db.hobbies = [];
    db.subtasks = [];
    db.logs = [];
    db.reviews.clear();
    db.todos = [];
    db.comments.clear();
    db.libraryTasks = [];
    db.selections.clear();
    db.overrides.clear();
    db.cancellations.clear();
    db.targets = [];
    db.challengeStart = null;
    db.challengeStartUpdatedAt = timestamp();
  });
}

/** Clear all management data (hobbies untouched). */
export function clearManagementData() {
  saveLocalBackupBeforeChange(DOMAINS.MANAGEMENT, 'pre_clear');
  mutateManagement((db) => {
    db.projects = [];
    db.tickets = [];
    db.notes = [];
    db.noteRows = [];
    db.labels = [];
    db.statusTemplates = [];
  });
}

/** Import a hobbies-domain JSON snapshot. */
export function importHobbiesData(data) {
  saveLocalBackupBeforeChange(DOMAINS.HOBBY, 'pre_import');
  const parsed = parseSnapshot(data);
  mutate((db) => {
    db.hobbies = parsed.hobbies;
    db.subtasks = parsed.subtasks;
    db.logs = parsed.logs;
    db.reviews = parsed.reviews;
    db.todos = parsed.todos;
    db.comments = parsed.comments;
    db.libraryTasks = parsed.libraryTasks;
    db.selections = parsed.selections;
    db.overrides = parsed.overrides;
    db.cancellations = parsed.cancellations;
    db.targets = parsed.targets;
    db.challengeStart = parsed.challengeStart;
    db.challengeStartUpdatedAt = parsed.challengeStartUpdatedAt;
    db.quote = parsed.quote || '';
    db.quoteUpdatedAt = parsed.quoteUpdatedAt || 0;
    db.hijriAdjustments = parsed.hijriAdjustments;
    db.hijriAdjustmentsUpdatedAt = parsed.hijriAdjustmentsUpdatedAt;
  });
}

/** Import a management-domain JSON snapshot. */
export function importManagementData(data) {
  saveLocalBackupBeforeChange(DOMAINS.MANAGEMENT, 'pre_import');
  const parsed = parseSnapshot(data);
  sanitiseManagement(parsed);
  mutateManagement((db) => {
    db.projects = parsed.projects;
    db.tickets = parsed.tickets;
    db.notes = parsed.notes;
    db.noteRows = parsed.noteRows;
    db.labels = parsed.labels;
    db.statusTemplates = parsed.statusTemplates;
  });
}
