// Snapshot format <-> in-memory database, plus the three-way merge used by both
// the web client and the Android app (see docs/SYNC_V2.md).
//
// The Firestore document mirrors FirestoreSyncManager.buildSnapshot()/parse
// helpers on Android; field names and value conventions stay identical.

import { SNAPSHOT_SCHEMA } from './config.js';

const DAY_CSV = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];

const num = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

const nullableMinutes = (v) => {
  const n = num(v, -1);
  return n >= 0 ? n : null;
};

// ------------------------------------------------------------------- database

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

// ---------------------------------------------------------------------- parse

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
    type: raw.type || 'CHECK_IN',
    measurements,
    days,
    specificDates: String(raw.specificDates || '').split(',').filter(Boolean),
    specificRepeat: raw.specificDatesRepeat || 'OFF',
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

// ------------------------------------------------------------------- serialize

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

export function hobbyToWire(h) {
  return {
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
  };
}

export function todoToWire(t) {
  return {
    id: t.id,
    date: t.date,
    title: t.title,
    hobbyId: t.hobbyId == null ? -1 : t.hobbyId,
    timeMinutes: t.timeMinutes == null ? -1 : t.timeMinutes,
    endTimeMinutes: t.endTimeMinutes == null ? -1 : t.endTimeMinutes,
    preReminderMinutes: t.preReminderMinutes,
    done: t.done,
  };
}

export function libraryTaskToWire(t) {
  return {
    id: t.id,
    title: t.title,
    timeMinutes: t.timeMinutes == null ? -1 : t.timeMinutes,
    endTimeMinutes: t.endTimeMinutes == null ? -1 : t.endTimeMinutes,
    preReminderMinutes: t.preReminderMinutes,
    details: t.details,
    createdAt: t.createdAt,
  };
}

export function selectionToWire(s) {
  return { hobbyId: s.hobbyId, date: s.date, subtaskId: s.subtaskId };
}

export function overrideToWire(o) {
  return {
    hobbyId: o.hobbyId,
    date: o.date,
    startMinutes: o.startMinutes == null ? -1 : o.startMinutes,
    endTimeMinutes: o.endTimeMinutes == null ? -1 : o.endTimeMinutes,
    preReminderMinutes: o.preReminderMinutes,
  };
}

export function serializeSnapshot(db) {
  const selections = [];
  for (const [key, set] of db.selections) {
    const [hobbyId, date] = key.split('|');
    for (const subtaskId of set) selections.push({ hobbyId: Number(hobbyId), date, subtaskId });
  }
  return {
    schemaVersion: SNAPSHOT_SCHEMA,
    updatedAt: Date.now(),
    isMain: false,
    challengeStart: db.challengeStart || '',
    challengeStartUpdatedAt: db.challengeStartUpdatedAt || 0,
    hobbies: db.hobbies.map(hobbyToWire),
    subtasks: db.subtasks.map((s) => ({ id: s.id, hobbyId: s.hobbyId, name: s.name, position: s.position })),
    logs: db.logs.map(logToWire),
    reviews: [...db.reviews.values()].map(reviewToWire),
    todos: db.todos.map(todoToWire),
    comments: [...db.comments.values()].map(commentToWire),
    libraryTasks: db.libraryTasks.map(libraryTaskToWire),
    commonTaskSelections: selections,
    dayOverrides: [...db.overrides.values()].map(overrideToWire),
  };
}

// -------------------------------------------------------------- three-way merge

export const EMPTY_WIRE = Object.freeze({
  schemaVersion: SNAPSHOT_SCHEMA,
  updatedAt: 0,
  isMain: false,
  challengeStart: '',
  challengeStartUpdatedAt: 0,
  hobbies: [],
  subtasks: [],
  logs: [],
  reviews: [],
  todos: [],
  comments: [],
  libraryTasks: [],
  commonTaskSelections: [],
  dayOverrides: [],
});

/** Canonical JSON (sorted keys) so deep equality is independent of field order. */
export function canon(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canon).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canon(value[k])}`).join(',')}}`;
}

const same = (a, b) => canon(a) === canon(b);

// Entity identity + optional edit timestamp used to resolve both-changed cases.
const COLLECTIONS = [
  { name: 'hobbies', key: (r) => String(r.id) },
  { name: 'subtasks', key: (r) => String(r.id) },
  { name: 'logs', key: (r) => String(r.id), ts: (r) => Number(r.loggedAt) || 0 },
  { name: 'reviews', key: (r) => String(r.date), ts: (r) => Number(r.updatedAt) || 0 },
  { name: 'todos', key: (r) => String(r.id) },
  { name: 'comments', key: (r) => `${r.hobbyId}|${r.date}`, ts: (r) => Number(r.updatedAt) || 0 },
  { name: 'libraryTasks', key: (r) => String(r.id) },
  { name: 'commonTaskSelections', key: (r) => `${r.hobbyId}|${r.date}|${r.subtaskId}` },
  { name: 'dayOverrides', key: (r) => `${r.hobbyId}|${r.date}` },
];

function mapFor(collection, list) {
  const map = new Map();
  for (const record of list || []) map.set(collection.key(record), record);
  return map;
}

function COLLECTIONS_KEY_FOR() {
  throw new Error('unused');
}

function mergeRecords(base, local, remote, preferLocal, timestampOf) {
  const keys = new Set([...base.keys(), ...local.keys(), ...remote.keys()]);
  const out = [];
  for (const key of keys) {
    const b = base.get(key);
    const l = local.get(key);
    const r = remote.get(key);
    if (same(l, r)) {
      if (l !== undefined) out.push(l);
      continue;
    }
    if (same(r, b)) {
      if (l !== undefined) out.push(l); // local edit or deletion
      continue;
    }
    if (same(l, b)) {
      if (r !== undefined) out.push(r); // remote edit or deletion
      continue;
    }
    // Both changed: records with an edit timestamp use last-write-wins.
    if (timestampOf && l !== undefined && r !== undefined) {
      const lt = timestampOf(l);
      const rt = timestampOf(r);
      if (lt !== rt) {
        out.push(lt > rt ? l : r);
        continue;
      }
    }
    const winner = preferLocal ? l : r;
    if (winner !== undefined) out.push(winner);
  }
  return out;
}

/**
 * Merge three wire snapshots. `base` is the last snapshot both sides agreed on;
 * absent values mean deleted. See docs/SYNC_V2.md for the full rules.
 */
export function mergeThreeWay(baseWire, localWire, remoteWire, preferLocal) {
  const base = baseWire || EMPTY_WIRE;
  const local = localWire || EMPTY_WIRE;
  const remote = remoteWire || EMPTY_WIRE;
  const out = {
    schemaVersion: SNAPSHOT_SCHEMA,
    updatedAt: Math.max(Number(base.updatedAt) || 0, Number(local.updatedAt) || 0, Number(remote.updatedAt) || 0),
    isMain: false,
    challengeStart: '',
    challengeStartUpdatedAt: 0,
  };

  // challengeStart: newest challengeStartUpdatedAt wins; tie → preferLocal.
  const startParts = [
    { value: base.challengeStart || '', at: Number(base.challengeStartUpdatedAt) || 0 },
    { value: local.challengeStart || '', at: Number(local.challengeStartUpdatedAt) || 0 },
    { value: remote.challengeStart || '', at: Number(remote.challengeStartUpdatedAt) || 0 },
  ];
  const localChanged = !same(startParts[1], startParts[0]);
  const remoteChanged = !same(startParts[2], startParts[0]);
  let startPick;
  if (!localChanged) startPick = startParts[2];
  else if (!remoteChanged) startPick = startParts[1];
  else startPick = startParts[1].at > startParts[2].at
    ? startParts[1]
    : startParts[1].at < startParts[2].at
      ? startParts[2]
      : (preferLocal ? startParts[1] : startParts[2]);
  out.challengeStart = startPick.value;
  out.challengeStartUpdatedAt = startPick.at;

  for (const collection of COLLECTIONS) {
    const merged = mergeRecords(
      mapFor(collection, base[collection.name]),
      mapFor(collection, local[collection.name]),
      mapFor(collection, remote[collection.name]),
      preferLocal,
      collection.ts,
    );
    if (collection.name === 'hobbies') {
      merged.sort((a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0) || (Number(a.id) || 0) - (Number(b.id) || 0));
    } else {
      merged.sort((a, b) => {
        const ka = collection.key(a);
        const kb = collection.key(b);
        return ka < kb ? -1 : ka > kb ? 1 : 0;
      });
    }
    out[collection.name] = merged;
  }
  return out;
}

/** True when two wire snapshots carry the same data (ignoring updatedAt/isMain). */
export function sameSnapshot(a, b) {
  if (!a || !b) return a === b;
  return canon(a) === canon(b);
}

export function snapshotBytes(snapshot) {
  return new Blob([JSON.stringify(snapshot)]).size;
}
