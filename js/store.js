// Client-side store: the in-memory database, current user/mode, sync status and
// every mutation the web client is allowed to write back to the phone.
//
// Write-back model: mutations are collected as "pending edits" (only the records
// this browser changed — logs, day reviews, hobby comments). Publishing sends a
// delta snapshot to `sync/pending_web_<device>`; the Android main device merges
// it by record key and deletes the doc. Sending a delta (instead of the whole
// database) means a stale web copy can never resurrect phone-deleted hobbies,
// tasks, selections or day overrides.

import { emptyDb, mergeRemote, parseSnapshot, pendingSnapshot, reindex } from './snapshot.js';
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
  /** Records changed on this browser and not yet confirmed merged by the phone. */
  pendingEdits: { logs: new Map(), reviews: new Map(), comments: new Map() },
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
    store.remoteState = 'ready';
    // The phone merged everything we queued before publishing this snapshot.
    if (authoritative) store.clearPendingEdits();
    store.emit();
  },

  /**
   * Re-queue edits from our own pending document after a page reload, so a
   * second edit never overwrites the first one in Firestore.
   */
  absorbPending(data) {
    if (!data) return;
    const partial = parseSnapshot(data);
    for (const log of partial.logs) {
      const existing = store.db.logs.find((l) => l.id === log.id);
      if (!existing) store.db.logs.push(log);
      else if (log.loggedAt > existing.loggedAt) Object.assign(existing, log);
      store.pendingEdits.logs.set(log.id, { ...log });
    }
    for (const [date, review] of partial.reviews) {
      const existing = store.db.reviews.get(date);
      if (!existing || review.updatedAt > existing.updatedAt) store.db.reviews.set(date, review);
      store.pendingEdits.reviews.set(date, { ...review });
    }
    for (const [key, comment] of partial.comments) {
      const existing = store.db.comments.get(key);
      if (!existing || comment.updatedAt > existing.updatedAt) store.db.comments.set(key, comment);
      store.pendingEdits.comments.set(key, { ...comment });
    }
    reindex(store.db);
    store.pendingExists = true;
    store.dirty = false;
    store.emit();
  },

  clearPendingEdits() {
    store.pendingEdits.logs.clear();
    store.pendingEdits.reviews.clear();
    store.pendingEdits.comments.clear();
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
    const { logs, reviews, comments } = store.pendingEdits;
    if (!logs.size && !reviews.size && !comments.size) return;
    store.publishing = true;
    store.publishError = null;
    store.emit();
    try {
      const snapshot = pendingSnapshot(store.pendingEdits);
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
// Every mutation rebuilds the lookup indexes (so new rows appear immediately),
// records the touched record as a pending edit and schedules the debounced push.

function nextId() {
  store.idCounter = (store.idCounter + 1) % 1000;
  return Date.now() * 1000 + store.idCounter;
}

function mutate(fn, after) {
  fn(store.db);
  reindex(store.db);
  if (after) after();
  store.markDirty();
}

function trackLog(log) {
  if (!log) return;
  store.pendingEdits.logs.set(log.id, { ...log });
}

function trackReview(date) {
  const review = store.db.reviews.get(date);
  if (review) store.pendingEdits.reviews.set(date, { ...review });
}

function trackComment(hobbyId, key) {
  const entry = store.db.comments.get(`${hobbyId}|${key}`);
  if (entry) store.pendingEdits.comments.set(`${hobbyId}|${key}`, { ...entry });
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
  let log = null;
  mutate((db) => {
    log = upsertPrimary(db, hobbyId, key, { done });
  }, () => trackLog(log));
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
      let updated = null;
      mutate((db) => {
        updated = upsertPrimary(db, hobbyId, key, { done: true, amounts });
        updated.amount = Object.values(amounts)[0] ?? null;
      }, () => trackLog(updated));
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
  let updated = null;
  mutate((db) => {
    const amounts = { ...(log?.amounts || {}), [measurement.unit]: next };
    const anyValue = Object.values(amounts).some((v) => v > 0);
    updated = upsertPrimary(db, hobbyId, key, { done: anyValue, amounts });
    updated.amount = Object.values(amounts)[0] ?? null;
  }, () => trackLog(updated));
}

export function setAmountValue(hobbyId, key, measurement, value) {
  const hobby = store.db.hobbiesById.get(hobbyId);
  if (!hobby) return;
  const log = latestSession(store.db, hobbyId, key);
  const next = Math.max(0, Number(value) || 0);
  let updated = null;
  mutate((db) => {
    const amounts = { ...(log?.amounts || {}), [measurement.unit]: next };
    const anyValue = Object.values(amounts).some((v) => v > 0);
    updated = upsertPrimary(db, hobbyId, key, { done: anyValue, amounts });
    updated.amount = Object.values(amounts)[0] ?? null;
  }, () => trackLog(updated));
}

export function toggleSubtask(hobbyId, subtaskId, key) {
  let touched = null;
  mutate((db) => {
    const entries = db.logsByDay.get(`${hobbyId}|${key}`) || [];
    const existing = entries.find((l) => l.subtaskId === subtaskId);
    const now = Date.now();
    if (existing) {
      existing.done = !existing.done;
      existing.loggedAt = now;
      touched = existing;
    } else {
      touched = {
        id: nextId(),
        hobbyId,
        date: key,
        subtaskId,
        done: true,
        amounts: {},
        amount: null,
        comment: null,
        loggedAt: now,
      };
      db.logs.push(touched);
    }
  }, () => trackLog(touched));
}

export function logSession(hobbyId, key) {
  let created = null;
  mutate((db) => {
    created = {
      id: nextId(),
      hobbyId,
      date: key,
      subtaskId: null,
      done: true,
      amounts: {},
      amount: null,
      comment: null,
      loggedAt: Date.now(),
    };
    db.logs.push(created);
  }, () => trackLog(created));
}

export function unlogSession(hobbyId, key) {
  const log = latestSession(store.db, hobbyId, key);
  if (!log) return;
  let touched = null;
  mutate((db) => {
    const row = db.logs.find((l) => l.id === log.id);
    if (row) {
      row.done = false;
      row.loggedAt = Date.now();
      touched = row;
    }
  }, () => trackLog(touched));
}

export function setHobbyComment(hobbyId, key, comment) {
  mutate((db) => {
    db.comments.set(`${hobbyId}|${key}`, {
      hobbyId,
      date: key,
      comment,
      updatedAt: Date.now(),
    });
  }, () => trackComment(hobbyId, key));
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
  }, () => trackReview(key));
}

export function setCompleted(key, completed) {
  mutate((db) => {
    const review = ensureReview(db, key);
    review.completed = completed;
    review.updatedAt = Date.now();
  }, () => trackReview(key));
}

export function setDaySummary(key, summary) {
  mutate((db) => {
    const review = ensureReview(db, key);
    review.summary = summary;
    review.updatedAt = Date.now();
  }, () => trackReview(key));
}

export function currentToday() {
  return todayKey();
}
