// Client-side store: the in-memory database, current user/mode, sync status and
// every mutation the web client is allowed to write back to the phone.

import { emptyDb, mergeRemote, serializeSnapshot } from './snapshot.js';
import { todayKey } from './dates.js';
import { TYPES } from './logic.js';

const listeners = new Set();

export const store = {
  db: emptyDb(),
  mode: 'boot', // boot | demo | live | empty | auth | error
  user: null,
  error: null,
  remoteState: 'none', // none | loading | ready | empty | error
  remoteError: null,
  remoteUpdatedAt: 0,
  lastRemoteAt: 0,
  lastPublishAt: 0,
  pendingExists: false,
  publishing: false,
  publishError: null,
  dirty: false,
  onPublish: null, // set by firebase bootstrap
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

  setMode(mode, extra = {}) {
    store.mode = mode;
    Object.assign(store, extra);
    store.emit();
  },

  setUser(user) {
    store.user = user;
    store.emit();
  },

  setRemote(remoteData, { authoritative = false } = {}) {
    store.db = mergeRemote(store.db, remoteData, { authoritative });
    store.remoteUpdatedAt = Number(remoteData?.updatedAt) || 0;
    store.lastRemoteAt = Date.now();
    if (!store.dirty && !store.pendingExists) store.remoteState = 'ready';
    store.emit();
  },

  reloadFromSnapshot(remoteData, { authoritative = false } = {}) {
    store.db = mergeRemote(emptyDb(), remoteData, { authoritative: true });
    store.remoteUpdatedAt = Number(remoteData?.updatedAt) || 0;
    store.lastRemoteAt = Date.now();
    store.emit();
  },

  setPendingExists(exists) {
    store.pendingExists = exists;
    store.emit();
  },

  markDirty() {
    store.dirty = true;
    store.emit();
    schedulePublish();
  },

  async publishNow() {
    if (store.mode !== 'live' || !store.onPublish) return;
    clearTimeout(publishTimer);
    publishTimer = null;
    if (store.publishing) return;
    store.publishing = true;
    store.publishError = null;
    store.emit();
    try {
      const snapshot = serializeSnapshot(store.db);
      await store.onPublish(snapshot);
      store.lastPublishAt = Date.now();
      store.dirty = false;
      store.pendingExists = true;
    } catch (err) {
      store.publishError = err?.message || String(err);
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
  }, 800);
}

export function flushPublish() {
  clearTimeout(publishTimer);
  publishTimer = null;
  store.publishNow();
}

// ---------------------------------------------------------------- mutations
// All mutations bump the record's edit timestamp, mark the store dirty and
// schedule a debounced push of the full snapshot to `sync/pending_web_<id>`.

function nextId() {
  store.idCounter = (store.idCounter + 1) % 1000;
  return Date.now() * 1000 + store.idCounter;
}

function mutate(fn) {
  fn(store.db);
  store.markDirty();
}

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
  const hobby = store.db.hobbiesById.get(hobbyId);
  if (!hobby) return;
  const log = primaryLog(store.db, hobbyId, key);
  const done = Boolean(log?.done);
  if (hobby.type === TYPES.QUANTITY) {
    if (done) {
      setCheckIn(hobbyId, key, false);
    } else {
      const amounts = { ...(log?.amounts || {}) };
      for (const m of hobby.measurements) amounts[m.unit] = m.target ?? 0;
      mutate((db) => {
        const l = upsertPrimary(db, hobbyId, key, { done: true, amounts });
        l.amount = Object.values(amounts)[0] ?? null;
      });
    }
    return;
  }
  setCheckIn(hobbyId, key, !done);
}

export function adjustAmount(hobbyId, key, measurement, delta) {
  const hobby = store.db.hobbiesById.get(hobbyId);
  if (!hobby) return;
  const log = latestSession(store.db, hobbyId, key);
  const current = Number(log?.amounts?.[measurement.unit] || 0);
  const next = Math.max(0, Math.round((current + delta) * 100) / 100);
  mutate((db) => {
    const amounts = { ...(log?.amounts || {}), [measurement.unit]: next };
    const anyValue = Object.values(amounts).some((v) => v > 0);
    const l = upsertPrimary(db, hobbyId, key, { done: anyValue, amounts });
    l.amount = Object.values(amounts)[0] ?? null;
  });
}

export function setAmountValue(hobbyId, key, measurement, value) {
  const hobby = store.db.hobbiesById.get(hobbyId);
  if (!hobby) return;
  const log = latestSession(store.db, hobbyId, key);
  const next = Math.max(0, Number(value) || 0);
  mutate((db) => {
    const amounts = { ...(log?.amounts || {}), [measurement.unit]: next };
    const anyValue = Object.values(amounts).some((v) => v > 0);
    const l = upsertPrimary(db, hobbyId, key, { done: anyValue, amounts });
    l.amount = Object.values(amounts)[0] ?? null;
  });
}

export function toggleSubtask(hobbyId, subtaskId, key) {
  mutate((db) => {
    const entries = db.logsByDay.get(`${hobbyId}|${key}`) || [];
    const existing = entries.find((l) => l.subtaskId === subtaskId);
    const now = Date.now();
    if (existing) {
      existing.done = !existing.done;
      existing.loggedAt = now;
    } else {
      db.logs.push({
        id: nextId(),
        hobbyId,
        date: key,
        subtaskId,
        done: true,
        amounts: {},
        amount: null,
        comment: null,
        loggedAt: now,
      });
    }
  });
}

export function logSession(hobbyId, key) {
  mutate((db) => {
    db.logs.push({
      id: nextId(),
      hobbyId,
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

export function unlogSession(hobbyId, key) {
  const log = latestSession(store.db, hobbyId, key);
  if (!log) return;
  mutate((db) => {
    const l = db.logs.find((row) => row.id === log.id);
    if (l) {
      l.done = false;
      l.loggedAt = Date.now();
    }
  });
}

export function setHobbyComment(hobbyId, key, comment) {
  mutate((db) => {
    db.comments.set(`${hobbyId}|${key}`, {
      hobbyId,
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
    review.rating = rating;
    review.updatedAt = Date.now();
  });
}

export function setCompleted(key, completed) {
  mutate((db) => {
    const review = ensureReview(db, key);
    review.completed = completed;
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

export function currentToday() {
  return todayKey();
}
