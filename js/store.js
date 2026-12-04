// Client-side store: the in-memory database, auth/mode, sync status and every
// mutation the web client can perform.
//
// Sync V2 (docs/SYNC_V2.md): edits mutate the local database and schedule a
// Firestore transaction that three-way merges (base, local, remote) and writes
// the canonical snapshot immediately. The phone pulls the same document on app
// open / resume / every 15 minutes and merges with its own base, so the phone
// wins conflicts but neither side ever waits for the other to "publish".

import {
  EMPTY_WIRE, canon, emptyDb, mergeThreeWay, parseSnapshot, reindex, serializeSnapshot,
} from './snapshot.js';
import { todayKey } from './dates.js';
import { TYPES } from './logic.js';

const listeners = new Set();

export const store = {
  db: emptyDb(),
  mode: 'boot', // boot | demo | live | auth | error
  user: null,
  remoteState: 'none', // none | loading | ready | empty | error
  remoteError: null,
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  baseSnapshot: null, // last snapshot both sides agreed on
  lastRemoteAt: 0,
  lastPublishedAt: 0,
  publishing: false,
  publishError: null,
  syncError: null,
  dirty: false,
  editSeq: 0,
  onPublish: null, // set by the firebase bootstrap: (base, local) => Promise<merged>
  onSignOut: null,
  refreshRemote: null,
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

  /** Replace local state with a remote snapshot, preserving unsynced edits. */
  setRemote(remoteData) {
    if (!remoteData) {
      store.remoteState = 'empty';
      store.remoteError = null;
      store.emit();
      return;
    }
    const remote = { ...EMPTY_WIRE, ...remoteData };
    store.remoteState = 'ready';
    store.remoteError = null;
    store.lastRemoteAt = Date.now();
    if (!store.baseSnapshot) {
      store.baseSnapshot = remote;
      store.db = parseSnapshot(remote);
    } else if (!store.dirty && !store.publishing) {
      store.baseSnapshot = remote;
      store.db = parseSnapshot(remote);
    } else {
      // Show remote changes while keeping the user's pending edits visible.
      const preview = mergeThreeWay(store.baseSnapshot, store.localSnapshot(), remote, true);
      store.db = parseSnapshot(preview);
    }
    store.emit();
  },

  localSnapshot() {
    return serializeSnapshot(store.db);
  },

  /** Called after a successful transaction commit. */
  applyPublished(merged, seqAtStart) {
    store.baseSnapshot = merged;
    store.lastPublishedAt = Date.now();
    store.syncError = null;
    if (store.editSeq === seqAtStart) {
      store.dirty = false;
      store.db = parseSnapshot(merged);
    } else {
      store.dirty = true; // edits landed while publishing
    }
    store.emit();
    if (store.dirty) schedulePublish();
  },

  markDirty() {
    store.dirty = true;
    store.editSeq += 1;
    store.emit();
    schedulePublish();
  },

  setOnline(online) {
    store.online = online;
    store.emit();
    if (online && store.dirty) schedulePublish();
  },

  setSyncError(message) {
    store.syncError = message;
    store.emit();
  },

  async publishNow() {
    if (store.mode !== 'live' || !store.onPublish || store.publishing) return;
    if (!store.dirty) return;
    clearTimeout(publishTimer);
    publishTimer = null;
    const seq = store.editSeq;
    const base = store.baseSnapshot || EMPTY_WIRE;
    const local = store.localSnapshot();
    store.publishing = true;
    store.publishError = null;
    store.emit();
    try {
      const merged = await store.onPublish(base, local);
      store.applyPublished(merged, seq);
    } catch (err) {
      store.publishError = err?.message || String(err);
      store.syncError = store.online ? store.publishError : 'offline';
    } finally {
      store.publishing = false;
      store.emit();
    }
  },

  signOut() {
    if (store.onSignOut) store.onSignOut();
  },
};

let publishTimer = null;

function schedulePublish() {
  clearTimeout(publishTimer);
  publishTimer = setTimeout(() => {
    publishTimer = null;
    store.publishNow();
  }, 500);
}

export function flushPublish() {
  clearTimeout(publishTimer);
  publishTimer = null;
  store.publishNow();
}

/** Reset account-scoped state (sign-out / account switch). */
export function resetLocalState() {
  store.db = emptyDb();
  store.baseSnapshot = null;
  store.dirty = false;
  store.editSeq = 0;
  store.lastRemoteAt = 0;
  store.lastPublishedAt = 0;
  store.publishError = null;
  store.syncError = null;
  store.remoteState = 'none';
  store.remoteError = null;
  store.remoteError = null;
}

// ---------------------------------------------------------------- mutations

export function nextId() {
  store.idCounter = (store.idCounter + 1) % 1000;
  return Date.now() * 1000 + store.idCounter;
}

function mutate(fn) {
  fn(store.db);
  reindex(store.db);
  store.markDirty();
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

export { canon };
