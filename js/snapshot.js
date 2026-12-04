// Snapshot format <-> in-memory database, plus merge rules.
//
// The Firestore document this mirrors is written by the Android app's
// FirestoreSyncManager.buildSnapshot(); field names and value conventions are
// kept identical so the phone can parse web-authored snapshots without changes.

import { SNAPSHOT_SCHEMA } from './config.js';
import { isoDow, todayKey } from './dates.js';
import { TYPES, REPEAT } from './logic.js';

const DAY_CSV = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];

const num = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

const nullableMinutes = (v) => {
  const n = num(v, -1);
  return n >= 0 ? n : null;
};

export function emptyDb() {
  return {
    hobbies: [],
    subtasks: [],
    logs: [],
    reviews: new Map(),
    todos: [],
    comments: new Map(),
    libraryTasks: [],
    selections: new Map(),
    overrides: new Map(),
    challengeStart: null,
    challengeStartUpdatedAt: 0,
    updatedAt: 0,
    // rebuilt indexes
    hobbiesById: new Map(),
    subtasksByHobby: new Map(),
    logsByDay: new Map(),
  };
}

export function reindex(db) {
  db.hobbiesById = new Map(db.hobbies.map((h) => [h.id, h]));
  db.subtasksByHobby = new Map();
  for (const s of [...db.subtasks].sort((a, b) => a.position - b.position)) {
    if (!db.subtasksByHobby.has(s.hobbyId)) db.subtasksByHobby.set(s.hobbyId, []);
    db.subtasksByHobby.get(s.hobbyId).push(s);
  }
  db.logsByDay = new Map();
  for (const l of db.logs) {
    const key = `${l.hobbyId}|${l.date}`;
    if (!db.logsByDay.has(key)) db.logsByDay.set(key, []);
    db.logsByDay.get(key).push(l);
  }
  return db;
}

function parseHobby(raw) {
  if (!raw) return null;
  const days = String(raw.days || '')
    .split(',')
    .map((d) => DAY_CSV.indexOf(d.trim()) + 1)
    .filter((d) => d > 0);
  const measurements = Array.isArray(raw.measurements) && raw.measurements.length
    ? raw.measurements.map((m) => ({
      unit: m.unit || 'MINUTES',
      customUnit: m.customUnit || null,
      target: m.target == null || num(m.target, -1) < 0 ? null : num(m.target),
    }))
    : [{ unit: raw.unit || 'MINUTES', customUnit: raw.customUnit || null, target: raw.target == null || num(raw.target, -1) < 0 ? null : num(raw.target) }];
  return {
    id: num(raw.id, 0),
    name: raw.name || '',
    icon: raw.icon || '',
    colorHex: raw.color || '#16A34A',
    type: raw.type || TYPES.CHECK_IN,
    measurements,
    days,
    specificDates: String(raw.specificDates || '').split(',').filter(Boolean),
    specificRepeat: REPEAT[raw.specificDatesRepeat] ? raw.specificDatesRepeat : 'OFF',
    reminderMinutes: nullableMinutes(raw.reminderMinutes),
    endTimeMinutes: nullableMinutes(raw.endTimeMinutes),
    preReminderMinutes: num(raw.preReminderMinutes, 10),
    sortOrder: num(raw.sortOrder, 0),
    createdAt: num(raw.createdAt, 0),
    allowMultipleSessions: Boolean(raw.allowMultipleSessions),
    alsoOccasional: Boolean(raw.alsoOccasional),
    showCalendarStreak: Boolean(raw.showCalendarStreak),
    showChallengeStreak: raw.showChallengeStreak !== false,
    showCounter: raw.showCounter !== false,
  };
}

function parseLog(raw) {
  if (!raw || raw.id == null) return null;
  const subtaskId = num(raw.subtaskId, -1);
  const amounts = {};
  if (raw.amounts && typeof raw.amounts === 'object') {
    for (const [unit, value] of Object.entries(raw.amounts)) amounts[unit] = num(value, 0);
  }
  return {
    id: num(raw.id),
    hobbyId: num(raw.hobbyId),
    date: raw.date,
    subtaskId: subtaskId >= 0 ? subtaskId : null,
    done: Boolean(raw.done),
    amounts,
    amount: Object.values(amounts)[0] ?? (raw.amount != null ? num(raw.amount) : null),
    comment: raw.comment || null,
    loggedAt: num(raw.loggedAt, 0),
  };
}

export function parseSnapshot(data) {
  const db = emptyDb();
  db.updatedAt = num(data?.updatedAt, 0);
  db.challengeStart = data?.challengeStart || null;
  db.challengeStartUpdatedAt = num(data?.challengeStartUpdatedAt, 0);
  db.hobbies = (data?.hobbies || []).map(parseHobby).filter(Boolean)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  db.subtasks = (data?.subtasks || []).map((s) => ({
    id: num(s.id),
    hobbyId: num(s.hobbyId),
    name: s.name || '',
    position: num(s.position, 0),
  }));
  db.logs = (data?.logs || []).map(parseLog).filter(Boolean);
  for (const r of data?.reviews || []) {
    if (!r || !r.date) continue;
    db.reviews.set(r.date, {
      date: r.date,
      rating: num(r.rating, 0),
      summary: r.summary || '',
      completed: Boolean(r.completed),
      updatedAt: num(r.updatedAt, 0),
    });
  }
  db.todos = (data?.todos || []).map((t) => ({
    id: num(t.id),
    date: t.date,
    title: t.title || '',
    hobbyId: num(t.hobbyId, -1) >= 0 ? num(t.hobbyId) : null,
    timeMinutes: nullableMinutes(t.timeMinutes),
    endTimeMinutes: nullableMinutes(t.endTimeMinutes),
    preReminderMinutes: num(t.preReminderMinutes, 10),
    done: Boolean(t.done),
  }));
  for (const c of data?.comments || []) {
    if (!c || c.hobbyId == null || !c.date) continue;
    db.comments.set(`${num(c.hobbyId)}|${c.date}`, {
      hobbyId: num(c.hobbyId),
      date: c.date,
      comment: c.comment || '',
      updatedAt: num(c.updatedAt, 0),
    });
  }
  db.libraryTasks = (data?.libraryTasks || []).map((t) => ({
    id: num(t.id),
    title: t.title || '',
    timeMinutes: nullableMinutes(t.timeMinutes),
    endTimeMinutes: nullableMinutes(t.endTimeMinutes),
    preReminderMinutes: num(t.preReminderMinutes, 10),
    details: t.details || '',
    createdAt: num(t.createdAt, 0),
  }));
  for (const s of data?.commonTaskSelections || []) {
    if (!s || s.hobbyId == null || !s.date) continue;
    const key = `${num(s.hobbyId)}|${s.date}`;
    if (!db.selections.has(key)) db.selections.set(key, new Set());
    db.selections.get(key).add(num(s.subtaskId));
  }
  for (const o of data?.dayOverrides || []) {
    if (!o || o.hobbyId == null || !o.date) continue;
    db.overrides.set(`${num(o.hobbyId)}|${o.date}`, {
      hobbyId: num(o.hobbyId),
      date: o.date,
      startMinutes: nullableMinutes(o.startMinutes),
      endTimeMinutes: nullableMinutes(o.endTimeMinutes),
      preReminderMinutes: num(o.preReminderMinutes, 10),
    });
  }
  return reindex(db);
}

/**
 * Merge a newer remote snapshot into the local database.
 *
 * - Structure (hobbies, subtasks, todos, task library, selections, overrides)
 *   is owned by the phone: remote always wins.
 * - Logs, day reviews and hobby comments are last-write-wins by their edit
 *   timestamp so edits made on this browser survive until the phone merges them.
 * - When the remote snapshot is newer than our last publish and nothing is
 *   pending, remote becomes authoritative (this is what removes the local copy
 *   of a session once the phone has merged it and assigned it a canonical id).
 */
export function mergeRemote(db, remoteData, { authoritative = false } = {}) {
  const remote = parseSnapshot(remoteData);
  const remoteUpdatedAt = remote.updatedAt;
  const out = emptyDb();
  out.updatedAt = Math.max(remoteUpdatedAt, db.updatedAt);
  out.challengeStart = remote.challengeStart || db.challengeStart;
  out.challengeStartUpdatedAt = Math.max(remote.challengeStartUpdatedAt, db.challengeStartUpdatedAt);
  out.hobbies = remote.hobbies;
  out.subtasks = remote.subtasks;
  out.todos = remote.todos;
  out.libraryTasks = remote.libraryTasks;
  out.selections = remote.selections;
  out.overrides = remote.overrides;

  const localLogById = new Map(db.logs.map((l) => [l.id, l]));
  const remoteLogIds = new Set(remote.logs.map((l) => l.id));
  const logs = [];
  for (const r of remote.logs) {
    const l = localLogById.get(r.id);
    logs.push(l && l.loggedAt > r.loggedAt ? l : r);
  }
  for (const l of db.logs) {
    if (remoteLogIds.has(l.id)) continue;
    // A local-only log survives only if it was created after this snapshot
    // (still waiting to be merged). Once the phone has merged it, the merged
    // copy comes back under a canonical id and the local copy expires.
    if (l.loggedAt > remoteUpdatedAt) logs.push(l);
  }
  out.logs = logs;

  for (const [key, r] of remote.reviews) {
    const l = db.reviews.get(key);
    out.reviews.set(key, l && l.updatedAt > r.updatedAt ? l : r);
  }
  for (const [key, l] of db.reviews) {
    if (!remote.reviews.has(key) && l.updatedAt > remoteUpdatedAt) out.reviews.set(key, l);
  }
  for (const [key, r] of remote.comments) {
    const l = db.comments.get(key);
    out.comments.set(key, l && l.updatedAt > r.updatedAt ? l : r);
  }
  for (const [key, l] of db.comments) {
    if (!remote.comments.has(key) && l.updatedAt > remoteUpdatedAt) out.comments.set(key, l);
  }
  return reindex(out);
}

export function logToWire(l) {
  return {
    id: l.id,
    hobbyId: l.hobbyId,
    date: l.date,
    subtaskId: l.subtaskId == null ? -1 : l.subtaskId,
    done: l.done,
    amounts: l.amounts,
    comment: l.comment || '',
    loggedAt: l.loggedAt,
  };
}

export function reviewToWire(r) {
  return {
    date: r.date,
    rating: r.rating,
    summary: r.summary,
    completed: r.completed,
    updatedAt: r.updatedAt,
  };
}

export function commentToWire(c) {
  return { hobbyId: c.hobbyId, date: c.date, comment: c.comment, updatedAt: c.updatedAt };
}

/**
 * Delta snapshot for `sync/pending_web_*`: only the records this browser
 * edited. Structure arrays stay empty so a phone-side deletion can never be
 * resurrected by a stale web copy, and the phone's identity remap resolves the
 * hobby/subtask ids because they are the main snapshot's canonical ids.
 */
export function pendingSnapshot(pendingEdits, now = Date.now()) {
  return {
    schemaVersion: SNAPSHOT_SCHEMA,
    updatedAt: now,
    isMain: false,
    challengeStart: '',
    challengeStartUpdatedAt: 0,
    hobbies: [],
    subtasks: [],
    logs: [...pendingEdits.logs.values()].map(logToWire),
    reviews: [...pendingEdits.reviews.values()].map(reviewToWire),
    comments: [...pendingEdits.comments.values()].map(commentToWire),
    todos: [],
    libraryTasks: [],
    commonTaskSelections: [],
    dayOverrides: [],
  };
}

/** Serialise the in-memory database to the Firestore snapshot shape. */
export function serializeSnapshot(db, { isMain = false, now = Date.now() } = {}) {
  const reviews = [...db.reviews.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
  const comments = [...db.comments.values()];
  const selections = [];
  for (const [key, set] of db.selections) {
    const [hobbyId, date] = key.split('|');
    for (const subtaskId of set) selections.push({ hobbyId: Number(hobbyId), date, subtaskId });
  }
  const overrides = [...db.overrides.values()];
  return {
    schemaVersion: SNAPSHOT_SCHEMA,
    updatedAt: now,
    isMain,
    challengeStart: db.challengeStart || '',
    challengeStartUpdatedAt: db.challengeStartUpdatedAt || 0,
    hobbies: db.hobbies.map((h) => ({
      id: h.id,
      name: h.name,
      icon: h.icon,
      color: h.colorHex,
      type: h.type,
      measurements: h.measurements.map((m) => ({
        unit: m.unit,
        customUnit: m.customUnit || '',
        target: m.target == null ? -1.0 : m.target,
      })),
      days: [...h.days].sort((a, b) => a - b).map((d) => DAY_CSV[d - 1]).join(','),
      specificDates: [...h.specificDates].sort().join(','),
      specificDatesRepeat: h.specificRepeat,
      reminderMinutes: h.reminderMinutes == null ? -1 : h.reminderMinutes,
      endTimeMinutes: h.endTimeMinutes == null ? -1 : h.endTimeMinutes,
      preReminderMinutes: h.preReminderMinutes,
      sortOrder: h.sortOrder,
      createdAt: h.createdAt,
      allowMultipleSessions: h.allowMultipleSessions,
      alsoOccasional: h.alsoOccasional,
      showCalendarStreak: h.showCalendarStreak,
      showChallengeStreak: h.showChallengeStreak,
      showCounter: h.showCounter,
    })),
    subtasks: db.subtasks.map((s) => ({ id: s.id, hobbyId: s.hobbyId, name: s.name, position: s.position })),
    logs: db.logs.map(logToWire),
    reviews: reviews.map(reviewToWire),
    todos: db.todos.map((t) => ({
      id: t.id,
      date: t.date,
      title: t.title,
      hobbyId: t.hobbyId == null ? -1 : t.hobbyId,
      timeMinutes: t.timeMinutes == null ? -1 : t.timeMinutes,
      endTimeMinutes: t.endTimeMinutes == null ? -1 : t.endTimeMinutes,
      preReminderMinutes: t.preReminderMinutes,
      done: t.done,
    })),
    comments: comments.map(commentToWire),
    libraryTasks: db.libraryTasks.map((t) => ({
      id: t.id,
      title: t.title,
      timeMinutes: t.timeMinutes == null ? -1 : t.timeMinutes,
      endTimeMinutes: t.endTimeMinutes == null ? -1 : t.endTimeMinutes,
      preReminderMinutes: t.preReminderMinutes,
      details: t.details,
      createdAt: t.createdAt,
    })),
    commonTaskSelections: selections,
    dayOverrides: overrides.map((o) => ({
      hobbyId: o.hobbyId,
      date: o.date,
      startMinutes: o.startMinutes == null ? -1 : o.startMinutes,
      endTimeMinutes: o.endTimeMinutes == null ? -1 : o.endTimeMinutes,
      preReminderMinutes: o.preReminderMinutes,
    })),
  };
}

/** Size guard: Firestore documents are capped at 1 MiB. */
export function snapshotBytes(snapshot) {
  return new Blob([JSON.stringify(snapshot)]).size;
}

export function demoDb(snapshotData) {
  return parseSnapshot(snapshotData);
}

export { todayKey, isoDow };
