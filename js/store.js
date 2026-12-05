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
} from './snapshot.js';
import { todayKey } from './dates.js';
import { TYPES } from './logic.js';

const listeners = new Set();
const DOMAIN_LIST = [DOMAINS.HOBBY, DOMAINS.MANAGEMENT];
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
});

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
    dst.challengeStart = src.challengeStart;
    dst.challengeStartUpdatedAt = src.challengeStartUpdatedAt;
    dst.quote = src.quote;
    dst.quoteUpdatedAt = src.quoteUpdatedAt;
  } else {
    dst.projects = src.projects;
    dst.tickets = src.tickets;
    dst.notes = src.notes;
    dst.noteRows = src.noteRows;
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
}

export const store = {
  db: emptyDb(),
  mode: 'boot', // boot | demo | live | auth | error
  user: null,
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

  /** Adopt a remote snapshot for one domain. */
  setRemote(domain, remoteData) {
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
    const remote = { ...EMPTY_WIRE, ...remoteData };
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
    const remote = { ...EMPTY_WIRE, ...remoteData };
    const parsed = parseSnapshot(remote);
    if (domain === DOMAINS.MANAGEMENT) sanitiseManagement(parsed);
    state.base = remote;
    state.dirty = false;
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

export function flushPublish() {
  for (const domain of DOMAIN_LIST) {
    clearTimeout(publishTimers[domain]);
    publishTimers[domain] = null;
    store.publishNow(domain);
  }
}

/** Reset account-scoped state (sign-out / account switch). */
export function resetLocalState() {
  store.db = emptyDb();
  for (const domain of DOMAIN_LIST) store.domains[domain] = DOMAIN_STATE();
  store.remoteState = 'none';
  store.remoteError = null;
}

// ---------------------------------------------------------------- mutations

export function nextId() {
  store.idCounter = (store.idCounter + 1) % 1000;
  return Date.now() * 1000 + store.idCounter;
}

function mutate(fn, domain = DOMAINS.HOBBY) {
  fn(store.db);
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
    measurements: [{ unit: 'MINUTES', customUnit: null, target: null }],
    days: [1, 2, 3, 4, 5],
    specificDates: [],
    specificRepeat: 'OFF',
    reminderMinutes: null,
    endTimeMinutes: null,
    preReminderMinutes: 10,
    alarmEnabled: true,
    allowMultipleSessions: false,
    alsoOccasional: false,
    showCalendarStreak: false,
    showChallengeStreak: true,
    showCounter: true,
    subtaskNames: [],
    ...overrides,
  };
}

/** Apply the same normalisation rules as the Android create/edit screen. */
function normaliseHobbyDraft(draft) {
  const type = draft.type;
  const trimmedSubtasks = (draft.subtaskNames || []).map((s) => s.trim()).filter(Boolean);
  return {
    name: (draft.name || '').trim(),
    icon: (draft.icon || '🏋️').trim() || '🏋️',
    colorHex: draft.colorHex || '#10B981',
    type,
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
    reminderMinutes: draft.reminderMinutes == null ? null : Number(draft.reminderMinutes),
    endTimeMinutes: draft.reminderMinutes != null && draft.endTimeMinutes != null ? Number(draft.endTimeMinutes) : null,
    preReminderMinutes: Math.min(1440, Math.max(0, Number(draft.preReminderMinutes) || 0)),
    alarmEnabled: Boolean(draft.alarmEnabled),
    allowMultipleSessions: Boolean(draft.allowMultipleSessions)
      && type !== TYPES.SUBTASKS && type !== TYPES.COMMON_TASKS,
    alsoOccasional: type === TYPES.COMMON_TASKS ? Boolean(draft.alsoOccasional) : false,
    showCalendarStreak: Boolean(draft.showCalendarStreak),
    showChallengeStreak: type === TYPES.OCCASIONAL ? Boolean(draft.showChallengeStreak) : true,
    showCounter: Boolean(draft.showCounter),
    subtaskNames: (type === TYPES.SUBTASKS || type === TYPES.COMMON_TASKS) ? trimmedSubtasks : [],
  };
}

export function saveHobby(id, draft) {
  const clean = normaliseHobbyDraft(draft);
  if (!clean.name) return null;
  let savedId = id == null ? null : Number(id);
  mutate((db) => {
    if (savedId == null) {
      savedId = nextId();
      db.hobbies.push({
        ...clean,
        id: savedId,
        sortOrder: (db.hobbies.reduce((max, h) => Math.max(max, h.sortOrder), -1)) + 1,
        createdAt: Date.now(),
      });
    } else {
      const hobby = db.hobbiesById.get(savedId);
      if (!hobby) return;
      Object.assign(hobby, clean);
    }
    // Reconcile subtasks by name so existing ids (and their logs) survive edits.
    const existing = db.subtasks.filter((s) => s.hobbyId === savedId);
    const byName = new Map(existing.map((s) => [s.name.trim().toLowerCase(), s]));
    const keep = new Set();
    clean.subtaskNames.forEach((name, position) => {
      const key = name.toLowerCase();
      const found = byName.get(key);
      if (found) {
        found.name = name;
        found.position = position;
        keep.add(found.id);
      } else {
        const created = { id: nextId(), hobbyId: savedId, name, position };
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
    const record = {
      id,
      date: todo.date || todayKey(),
      title: (todo.title || '').trim(),
      hobbyId: todo.hobbyId == null ? null : Number(todo.hobbyId),
      timeMinutes: todo.timeMinutes == null ? null : Number(todo.timeMinutes),
      endTimeMinutes: todo.timeMinutes != null && todo.endTimeMinutes != null ? Number(todo.endTimeMinutes) : null,
      preReminderMinutes: Math.min(1440, Math.max(0, Number(todo.preReminderMinutes) || 10)),
      done: Boolean(todo.done),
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
    review = { date: key, rating: 0, summary: '', completed: false, updatedAt: 0 };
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

export function setCompleted(key, completed) {
  mutate((db) => {
    const review = ensureReview(db, key);
    review.completed = Boolean(completed);
    review.updatedAt = Date.now();
  });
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

/** Keep hobbies, clear logs / streaks / ratings / comments (phone parity). */
export function resetTracking() {
  mutate((db) => {
    db.logs = [];
    db.reviews.clear();
    db.comments.clear();
  });
}

/** Delete every hobby and all data (phone parity). */
export function clearAllData() {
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
  });
}

/** Replace local data with an imported JSON snapshot (phone parity). */
export function importSnapshotData(data) {
  const db = parseSnapshot(data);
  mutate(() => {
    store.db = db;
  });
}

export function currentToday() {
  return todayKey();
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
    createdAt: at,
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
      noteId,
      archived: false,
      createdAt: at,
      updatedAt: at,
    };
    db.projects.push(project);
    db.notes.push({ id: noteId, title: name, projectId: project.id, createdAt: at, updatedAt: at });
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
    if (patch.archived != null) project.archived = Boolean(patch.archived);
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
      void oldIds;
    } else if (patch.defaultStatusId != null) {
      const wanted = Number(patch.defaultStatusId);
      if (project.statuses.some((s) => s.id === wanted)) project.defaultStatusId = wanted;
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
    const ticket = {
      id: nextId(),
      projectId: project.id,
      title,
      description: (draft.description || '').trim(),
      statusId,
      order: nextOrderForStatus(db, project.id, statusId),
      done: Boolean(draft.done),
      noteRowId: null,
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
    if (patch.done != null) { ticket.done = Boolean(patch.done); changed = true; }
    if (patch.statusId != null && project) {
      const statusId = validStatusId(project, patch.statusId);
      if (statusId !== ticket.statusId) {
        ticket.statusId = statusId;
        ticket.order = nextOrderForStatus(db, project.id, statusId);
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
      row.updatedAt = at;
    }
  });
}

export function moveTicket(id, statusId) {
  updateTicket(id, { statusId });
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

// -------------------------------------------------------------------- notes

export function createNote(draft = {}) {
  let createdId = null;
  mutateManagement((db) => {
    const at = timestamp();
    const note = {
      id: nextId(),
      title: (draft.title || 'Untitled note').trim() || 'Untitled note',
      projectId: null,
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
    if (patch.title != null) {
      const title = String(patch.title).trim();
      if (title) note.title = title;
    }
    note.updatedAt = timestamp();
  });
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
    let target = project.noteId ? db.notesById.get(project.noteId) : null;
    if (!target) {
      const noteId = nextId();
      target = { id: noteId, title: project.name, projectId: project.id, createdAt: at, updatedAt: at };
      db.notes.push(target);
      project.noteId = noteId;
      project.updatedAt = at;
    }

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

// ------------------------------------------------------------ domain actions

/** Clear all hobby data (management untouched). */
export function clearHobbiesData() {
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
    db.challengeStart = null;
    db.challengeStartUpdatedAt = timestamp();
  });
}

/** Clear all management data (hobbies untouched). */
export function clearManagementData() {
  mutateManagement((db) => {
    db.projects = [];
    db.tickets = [];
    db.notes = [];
    db.noteRows = [];
  });
}

/** Import a hobbies-domain JSON snapshot. */
export function importHobbiesData(data) {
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
    db.challengeStart = parsed.challengeStart;
    db.challengeStartUpdatedAt = parsed.challengeStartUpdatedAt;
    db.quote = parsed.quote || '';
    db.quoteUpdatedAt = parsed.quoteUpdatedAt || 0;
  });
}

/** Import a management-domain JSON snapshot. */
export function importManagementData(data) {
  const parsed = parseSnapshot(data);
  sanitiseManagement(parsed);
  mutateManagement((db) => {
    db.projects = parsed.projects;
    db.tickets = parsed.tickets;
    db.notes = parsed.notes;
    db.noteRows = parsed.noteRows;
  });
}
