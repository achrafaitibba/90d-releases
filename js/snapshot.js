// Snapshot format <-> in-memory database, plus the three-way merge used by both
// the web client and the Android app (see docs/SYNC_V2.md).
//
// The Firestore document mirrors FirestoreSyncManager.buildSnapshot()/parse
// helpers on Android; field names and value conventions stay identical.

import { SNAPSHOT_SCHEMA } from './config.js';
import { clampHobbyWeight } from './logic.js';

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
    // Projects & notes (independent from the hobby tracker)
    projects: [],
    tickets: [],
    notes: [],
    noteRows: [],
    labels: [],
    statusTemplates: [],
    challengeStart: null,
    challengeStartUpdatedAt: 0,
    quote: '',
    quoteUpdatedAt: 0,
    updatedAt: 0,
    // rebuilt indexes
    hobbiesById: new Map(),
    subtasksByHobby: new Map(),
    logsByDay: new Map(),
    projectsById: new Map(),
    ticketsByProject: new Map(),
    notesById: new Map(),
    noteRowsByNote: new Map(),
    labelsById: new Map(),
    statusTemplatesById: new Map(),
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
  db.projectsById = new Map(db.projects.map((p) => [p.id, p]));
  db.ticketsByProject = new Map();
  for (const t of [...db.tickets].sort((a, b) => (a.order - b.order) || (a.id - b.id))) {
    if (!db.ticketsByProject.has(t.projectId)) db.ticketsByProject.set(t.projectId, []);
    db.ticketsByProject.get(t.projectId).push(t);
  }
  db.notesById = new Map(db.notes.map((n) => [n.id, n]));
  db.noteRowsByNote = new Map();
  for (const r of [...db.noteRows].sort((a, b) => (a.order - b.order) || (a.id - b.id))) {
    if (!db.noteRowsByNote.has(r.noteId)) db.noteRowsByNote.set(r.noteId, []);
    db.noteRowsByNote.get(r.noteId).push(r);
  }
  db.labelsById = new Map(db.labels.map((l) => [l.id, l]));
  db.statusTemplatesById = new Map(db.statusTemplates.map((t) => [t.id, t]));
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
    // Achievement importance (Android `weight`): integer 1..5, default 1 for
    // snapshots written before the field existed.
    weight: clampHobbyWeight(raw.weight),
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

// --- v12 management helpers ------------------------------------------------
// Missing scalar/list fields default (priority 0, labelIds [], sortOrder 0) and
// legacy records get createdAt = now / updatedAt = createdAt (PROJECTS_V2.md).

const clampPriority = (v) => Math.min(3, Math.max(0, Math.round(num(v, 0))));

const parseLabelIds = (raw) => {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((id) => num(id, -1)).filter((id) => id > 0))].sort((a, b) => a - b);
};

function managementTimestamps(raw, now) {
  const rawCreatedAt = num(raw.createdAt, 0);
  const createdAt = rawCreatedAt > 0 ? rawCreatedAt : now;
  const rawUpdatedAt = num(raw.updatedAt, 0);
  return { createdAt, updatedAt: rawUpdatedAt > 0 ? rawUpdatedAt : createdAt };
}

export function parseSnapshot(data) {
  const db = emptyDb();
  const now = Date.now();
  db.updatedAt = num(data?.updatedAt, 0);
  db.challengeStart = data?.challengeStart || null;
  db.challengeStartUpdatedAt = num(data?.challengeStartUpdatedAt, 0);
  db.quote = typeof data?.quote === 'string' ? data.quote : '';
  db.quoteUpdatedAt = num(data?.quoteUpdatedAt, 0);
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

  // --- Projects & notes ---
  db.projects = (data?.projects || []).map((p) => ({
    id: num(p.id),
    name: p.name || '',
    description: p.description || '',
    color: /^#[0-9a-f]{3,8}$/i.test(p.color || '') ? p.color : '#16A34A',
    statuses: (Array.isArray(p.statuses) ? p.statuses : []).map((st) => ({
      id: num(st.id),
      name: st.name || 'Status',
    })),
    defaultStatusId: num(p.defaultStatusId, -1) >= 0 ? num(p.defaultStatusId) : null,
    noteId: num(p.noteId, -1) >= 0 ? num(p.noteId) : null,
    archived: Boolean(p.archived),
    ...managementTimestamps(p, now),
  })).filter((p) => p.id > 0);
  db.labels = (data?.labels || []).map((l) => ({
    id: num(l.id),
    name: l.name || '',
    color: /^#[0-9a-f]{6}$/i.test(l.color || '') ? l.color : '#2563EB',
    ...managementTimestamps(l, now),
  })).filter((l) => l.id > 0);
  db.statusTemplates = (data?.statusTemplates || []).map((t) => ({
    id: num(t.id),
    name: t.name || '',
    statuses: (Array.isArray(t.statuses) ? t.statuses : []).map((s) => String(s ?? '')),
    ...managementTimestamps(t, now),
  })).filter((t) => t.id > 0);
  db.tickets = (data?.tickets || []).map((t) => ({
    id: num(t.id),
    projectId: num(t.projectId),
    title: t.title || '',
    description: t.description || '',
    statusId: num(t.statusId),
    order: num(t.order, 0),
    done: Boolean(t.done),
    noteRowId: num(t.noteRowId, -1) >= 0 ? num(t.noteRowId) : null,
    priority: clampPriority(t.priority),
    labelIds: parseLabelIds(t.labelIds),
    ...managementTimestamps(t, now),
  })).filter((t) => t.id > 0);
  db.notes = (data?.notes || []).map((n) => ({
    id: num(n.id),
    title: n.title || '',
    projectId: num(n.projectId, -1) >= 0 ? num(n.projectId) : null,
    sortOrder: num(n.sortOrder, 0),
    ...managementTimestamps(n, now),
  })).filter((n) => n.id > 0);
  db.noteRows = (data?.noteRows || []).map((r) => ({
    id: num(r.id),
    noteId: num(r.noteId),
    text: r.text || '',
    details: r.details || '',
    done: Boolean(r.done),
    order: num(r.order, 0),
    ticketId: num(r.ticketId, -1) >= 0 ? num(r.ticketId) : null,
    priority: clampPriority(r.priority),
    labelIds: parseLabelIds(r.labelIds),
    ...managementTimestamps(r, now),
  })).filter((r) => r.id > 0);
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
    weight: clampHobbyWeight(h.weight),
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

export function projectToWire(p) {
  return {
    id: p.id,
    name: p.name,
    description: p.description || '',
    color: p.color,
    statuses: p.statuses.map((st) => ({ id: st.id, name: st.name })),
    defaultStatusId: p.defaultStatusId == null ? -1 : p.defaultStatusId,
    noteId: p.noteId == null ? -1 : p.noteId,
    archived: Boolean(p.archived),
    createdAt: p.createdAt || 0,
    updatedAt: p.updatedAt || 0,
  };
}

/** Sorted + unique label id list for the v12 wire format. */
function labelIdsToWire(ids) {
  const list = Array.isArray(ids) ? ids : [];
  return [...new Set(list.map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0))]
    .sort((a, b) => a - b);
}

export function labelToWire(l) {
  return {
    id: l.id,
    name: l.name,
    color: l.color || '#2563EB',
    createdAt: l.createdAt || 0,
    updatedAt: l.updatedAt || 0,
  };
}

export function statusTemplateToWire(t) {
  return {
    id: t.id,
    name: t.name,
    statuses: [...(t.statuses || [])].map(String),
    createdAt: t.createdAt || 0,
    updatedAt: t.updatedAt || 0,
  };
}

export function ticketToWire(t) {
  return {
    id: t.id,
    projectId: t.projectId,
    title: t.title,
    description: t.description || '',
    statusId: t.statusId,
    order: t.order || 0,
    done: Boolean(t.done),
    noteRowId: t.noteRowId == null ? -1 : t.noteRowId,
    priority: Number.isFinite(Number(t.priority)) ? Math.min(3, Math.max(0, Math.round(Number(t.priority)))) : 0,
    labelIds: labelIdsToWire(t.labelIds),
    createdAt: t.createdAt || 0,
    updatedAt: t.updatedAt || 0,
  };
}

export function noteToWire(n) {
  return {
    id: n.id,
    title: n.title,
    projectId: n.projectId == null ? -1 : n.projectId,
    sortOrder: n.sortOrder || 0,
    createdAt: n.createdAt || 0,
    updatedAt: n.updatedAt || 0,
  };
}

export function noteRowToWire(r) {
  return {
    id: r.id,
    noteId: r.noteId,
    text: r.text,
    details: r.details || '',
    done: Boolean(r.done),
    order: r.order || 0,
    ticketId: r.ticketId == null ? -1 : r.ticketId,
    priority: Number.isFinite(Number(r.priority)) ? Math.min(3, Math.max(0, Math.round(Number(r.priority)))) : 0,
    labelIds: labelIdsToWire(r.labelIds),
    createdAt: r.createdAt || 0,
    updatedAt: r.updatedAt || 0,
  };
}

/** Hobbies-domain wire snapshot (sync/main). */
export function serializeHobbySnapshot(db) {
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
    quote: db.quote || '',
    quoteUpdatedAt: db.quoteUpdatedAt || 0,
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

/** Management-domain wire snapshot (sync/management). */
export function serializeManagementSnapshot(db) {
  return {
    schemaVersion: SNAPSHOT_SCHEMA,
    updatedAt: Date.now(),
    projects: db.projects.map(projectToWire),
    tickets: db.tickets.map(ticketToWire),
    notes: db.notes.map(noteToWire),
    noteRows: db.noteRows.map(noteRowToWire),
    labels: db.labels.map(labelToWire),
    statusTemplates: db.statusTemplates.map(statusTemplateToWire),
  };
}

/** Full snapshot (demo data, full export) - not written to a sync document. */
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
    quote: db.quote || '',
    quoteUpdatedAt: db.quoteUpdatedAt || 0,
    hobbies: db.hobbies.map(hobbyToWire),
    subtasks: db.subtasks.map((s) => ({ id: s.id, hobbyId: s.hobbyId, name: s.name, position: s.position })),
    logs: db.logs.map(logToWire),
    reviews: [...db.reviews.values()].map(reviewToWire),
    todos: db.todos.map(todoToWire),
    comments: [...db.comments.values()].map(commentToWire),
    libraryTasks: db.libraryTasks.map(libraryTaskToWire),
    commonTaskSelections: selections,
    dayOverrides: [...db.overrides.values()].map(overrideToWire),
    projects: db.projects.map(projectToWire),
    tickets: db.tickets.map(ticketToWire),
    notes: db.notes.map(noteToWire),
    noteRows: db.noteRows.map(noteRowToWire),
    labels: db.labels.map(labelToWire),
    statusTemplates: db.statusTemplates.map(statusTemplateToWire),
  };
}

// -------------------------------------------------------------- three-way merge

export const EMPTY_WIRE = Object.freeze({
  schemaVersion: SNAPSHOT_SCHEMA,
  updatedAt: 0,
  isMain: false,
  challengeStart: '',
  challengeStartUpdatedAt: 0,
  quote: '',
  quoteUpdatedAt: 0,
  hobbies: [],
  subtasks: [],
  logs: [],
  reviews: [],
  todos: [],
  comments: [],
  libraryTasks: [],
  commonTaskSelections: [],
  dayOverrides: [],
  projects: [],
  tickets: [],
  notes: [],
  noteRows: [],
  labels: [],
  statusTemplates: [],
});

/** Canonical JSON (sorted keys) so deep equality is independent of field order. */
export function canon(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canon).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canon(value[k])}`).join(',')}}`;
}

const same = (a, b) => canon(a) === canon(b);

export const DOMAINS = {
  HOBBY: 'hobbies',
  MANAGEMENT: 'management',
};

export function domainOfCollection(name) {
  return ['projects', 'tickets', 'notes', 'noteRows', 'labels', 'statusTemplates'].includes(name)
    ? DOMAINS.MANAGEMENT
    : DOMAINS.HOBBY;
}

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
  { name: 'projects', key: (r) => String(r.id), ts: (r) => Number(r.updatedAt) || 0 },
  { name: 'tickets', key: (r) => String(r.id), ts: (r) => Number(r.updatedAt) || 0 },
  { name: 'notes', key: (r) => String(r.id), ts: (r) => Number(r.updatedAt) || 0 },
  { name: 'noteRows', key: (r) => String(r.id), ts: (r) => Number(r.updatedAt) || 0 },
  { name: 'labels', key: (r) => String(r.id), ts: (r) => Number(r.updatedAt) || 0 },
  { name: 'statusTemplates', key: (r) => String(r.id), ts: (r) => Number(r.updatedAt) || 0 },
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
export function mergeThreeWay(baseWire, localWire, remoteWire, preferLocal, domain = 'all') {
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

  const wantsHobbies = domain === 'all' || domain === DOMAINS.HOBBY;

  // challengeStart (hobbies domain only): newest updatedAt wins; tie → preferLocal.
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
  if (wantsHobbies) {
    out.challengeStart = startPick.value;
    out.challengeStartUpdatedAt = startPick.at;

    // quote: pure last-write-wins on quoteUpdatedAt; tie → preferLocal.
    const quoteParts = [
      { value: base.quote || '', at: Number(base.quoteUpdatedAt) || 0 },
      { value: local.quote || '', at: Number(local.quoteUpdatedAt) || 0 },
      { value: remote.quote || '', at: Number(remote.quoteUpdatedAt) || 0 },
    ];
    const quoteLocalChanged = !same(quoteParts[1], quoteParts[0]);
    const quoteRemoteChanged = !same(quoteParts[2], quoteParts[0]);
    let quotePick;
    if (!quoteLocalChanged) quotePick = quoteParts[2];
    else if (!quoteRemoteChanged) quotePick = quoteParts[1];
    else quotePick = quoteParts[1].at > quoteParts[2].at
      ? quoteParts[1]
      : quoteParts[1].at < quoteParts[2].at
        ? quoteParts[2]
        : (preferLocal ? quoteParts[1] : quoteParts[2]);
    out.quote = quotePick.value;
    out.quoteUpdatedAt = quotePick.at;
  }

  for (const collection of COLLECTIONS) {
    if (domain !== 'all' && domainOfCollection(collection.name) !== domain) continue;
    const merged = mergeRecords(
      mapFor(collection, base[collection.name]),
      mapFor(collection, local[collection.name]),
      mapFor(collection, remote[collection.name]),
      preferLocal,
      collection.ts,
    );
    if (collection.name === 'hobbies') {
      merged.sort((a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0) || (Number(a.id) || 0) - (Number(b.id) || 0));
    } else if (collection.name === 'noteRows' && merged.some((row) => row.noteId != null)) {
      merged.sort((a, b) => (a.noteId - b.noteId) || ((Number(a.order) || 0) - (Number(b.order) || 0)));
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
