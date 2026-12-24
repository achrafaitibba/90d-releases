// Snapshot format <-> in-memory database, plus the three-way merge used by both
// the web client and the Android app (see docs/SYNC_V2.md).
//
// The Firestore document mirrors FirestoreSyncManager.buildSnapshot()/parse
// helpers on Android; field names and value conventions stay identical.

import { SNAPSHOT_SCHEMA } from './config.js';
import { clampHobbyWeight, validCompletedPct } from './logic.js';
import { attachmentsToWire, parseAttachments } from './attachments.js';
import { hijriAdjustmentsToWire } from './hijri.js';

const DAY_CSV = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];

// v15: legacy hobbies (no/invalid `startDate`) count from this date on — the
// user's requested migration default (docs/FEATURES_V15.md §5).
export const HOBBY_START_DATE_DEFAULT = '2026-11-21';

// v15: per-project ticket prefix (`90d-12`). Letters/digits/_/- only, max 12.
export const TICKET_PREFIX_MAX = 12;

/** `'YYYY-MM-DD'` sanity check (the app's only stored date-key format). */
export function isValidDateKey(value) {
  const key = String(value ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
  const [y, m, d] = key.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** Trim + strip everything outside `[A-Za-z0-9_-]`, cap at 12 characters. */
export function sanitiseTicketPrefix(value) {
  return String(value ?? '')
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, '')
    .slice(0, TICKET_PREFIX_MAX);
}

/** Legacy/absent start dates migrate to the documented default. */
export function sanitiseHobbyStartDate(value) {
  return isValidDateKey(value) ? String(value) : HOBBY_START_DATE_DEFAULT;
}

/**
 * Deterministic ticket-number normalisation (docs/FEATURES_V15.md §2.2). Pure
 * and idempotent. Accepts either a ticket array or a db/wire snapshot
 * (`{ tickets }`); returns the array, or the snapshot for the object form.
 */
export function normaliseTicketNumbers(target) {
  const isArray = Array.isArray(target);
  const tickets = isArray ? target : (target && Array.isArray(target.tickets) ? target.tickets : null);
  if (!tickets) return target;
  const byProject = new Map();
  for (const ticket of tickets) {
    const key = String(Number(ticket?.projectId) || 0);
    if (!byProject.has(key)) byProject.set(key, []);
    byProject.get(key).push(ticket);
  }
  const changes = new Map();
  const number = (t) => Math.max(0, Math.round(Number(t?.number) || 0));
  const createdAt = (t) => Number(t?.createdAt) || 0;
  const idOf = (t) => Number(t?.id) || 0;
  for (const list of byProject.values()) {
    const byCreated = [...list].sort((a, b) => (createdAt(a) - createdAt(b)) || (idOf(a) - idOf(b)));
    let max = 0;
    for (const ticket of list) max = Math.max(max, number(ticket));
    let next = max + 1;
    // Unassigned tickets get the next free numbers, oldest first.
    for (const ticket of byCreated) {
      if (number(ticket) > 0) continue;
      changes.set(ticket, next);
      next += 1;
    }
    // Duplicates: keep the first by (createdAt, id), renumber the later ones.
    const positives = list
      .map((ticket) => ({ ticket, n: changes.has(ticket) ? changes.get(ticket) : number(ticket) }))
      .filter((entry) => entry.n > 0)
      .sort((a, b) => (a.n - b.n) || (createdAt(a.ticket) - createdAt(b.ticket)) || (idOf(a.ticket) - idOf(b.ticket)));
    const keptNumbers = new Set();
    for (const { ticket, n } of positives) {
      if (!keptNumbers.has(n)) {
        keptNumbers.add(n);
        continue;
      }
      changes.set(ticket, next);
      next += 1;
    }
  }
  if (!changes.size) return isArray ? tickets : target;
  const normalised = tickets.map((ticket) => (changes.has(ticket)
    ? { ...ticket, number: changes.get(ticket) }
    : ticket));
  if (isArray) return normalised;
  target.tickets = normalised;
  return target;
}

// v15 targets: `target` is nullable (wire -1); legacy `0`/negative means "none".
function parseTargetGoal(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

export const TARGET_ITEM_NAME_MAX = 80;

/** Valid `{id,name,amount,at}` items, de-duplicated and sorted by (at, id). */
export function normaliseTargetItems(raw) {
  if (!Array.isArray(raw)) return [];
  const byId = new Map();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const id = num(item.id, 0);
    const name = String(item.name ?? '').trim().slice(0, TARGET_ITEM_NAME_MAX);
    const amount = Number(item.amount);
    // V19 §4 wire parity with Android (FirestoreSyncManager.parseTargetItems +
    // AppDatabase.jsonToTargetItems): a positive finite id/name and a finite
    // **non-zero** signed amount are required; negative amounts subtract from
    // the balance and are preserved in the wire, while zero/non-finite amounts
    // and everything else are dropped. A missing/non-finite/negative `at` is
    // treated as 0 (legacy rows never wrote the field), never as a reason to
    // lose a valid entry.
    const atRaw = item.at == null || item.at === '' ? 0 : Number(item.at);
    const at = Number.isFinite(atRaw) && atRaw >= 0 ? atRaw : 0;
    if (!(id > 0) || !name || !Number.isFinite(amount) || amount === 0) continue;
    if (byId.has(id)) continue;
    byId.set(id, { id, name, amount, at });
  }
  return [...byId.values()].sort((a, b) => (a.at - b.at) || (a.id - b.id));
}

const num = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

// A minute-of-day is only valid in 0..1439. Android's JSON export writes `null`
// for "no time", the wire uses -1; both mean no time (a raw `null` used to be
// coerced to 0, i.e. midnight). Legacy -1/out-of-range values are also ignored.
const nullableMinutes = (v) => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n < 1440 ? n : null;
};

// v16 §2.1: day-before reminders — days 0..7, clock time 0..1439. Both fields
// are off together: days == 0 or an invalid/absent time -> {0, null}.
export const DAY_BEFORE_MAX_DAYS = 7;
export const DAY_BEFORE_DEFAULT_DAYS = 1;
export const DAY_BEFORE_DEFAULT_TIME = 1200; // 20:00

/**
 * Normalise a `(dayBeforeDays, dayBeforeTimeMinutes)` pair (parse + save).
 * Clamps days to 0..7, accepts an integer minute 0..1439 or `'HH:MM'`-free
 * numeric input, and turns both fields off when either is missing/invalid.
 */
export function normaliseDayBefore(days, time) {
  let dayCount = 0;
  if (typeof days !== 'boolean') {
    const d = Number(days);
    if (Number.isFinite(d)) dayCount = Math.min(DAY_BEFORE_MAX_DAYS, Math.max(0, Math.trunc(d)));
  }
  const minute = (typeof time === 'number' || typeof time === 'string') ? nullableMinutes(time) : null;
  if (dayCount === 0 || minute == null) return { dayBeforeDays: 0, dayBeforeTimeMinutes: null };
  return { dayBeforeDays: dayCount, dayBeforeTimeMinutes: minute };
}

/** Wire form of one subtask (`alarmTimeMinutes` -1 = no alarm, v16 §3.1). */
export function subtaskToWire(s) {
  const alarm = nullableMinutes(s?.alarmTimeMinutes);
  return {
    id: s.id,
    hobbyId: s.hobbyId,
    name: s.name,
    position: s.position,
    alarmTimeMinutes: alarm == null ? -1 : alarm,
  };
}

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
    // v13: per-day hobby cancellations (key `hobbyId|date`) and numeric targets.
    cancellations: new Map(),
    targets: [],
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
    // v15.2: user Hijri first-day overrides (JSON string, synced hobby domain).
    hijriAdjustments: '',
    hijriAdjustmentsUpdatedAt: 0,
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
    targetsById: new Map(),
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
  db.targetsById = new Map(db.targets.map((t) => [t.id, t]));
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
  const dayBefore = normaliseDayBefore(raw.dayBeforeDays, raw.dayBeforeTimeMinutes);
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
    // v13: only these hobbies offer a cancel action on Today.
    cancellable: Boolean(raw.cancellable),
    // v15: the hobby only counts from this day on (legacy -> 2026-11-21).
    startDate: sanitiseHobbyStartDate(raw.startDate),
    // v16 §2.1: optional reminder N days before each occurrence.
    dayBeforeDays: dayBefore.dayBeforeDays,
    dayBeforeTimeMinutes: dayBefore.dayBeforeTimeMinutes,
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
  db.hijriAdjustments = hijriAdjustmentsToWire(data?.hijriAdjustments);
  db.hijriAdjustmentsUpdatedAt = Math.max(0, num(data?.hijriAdjustmentsUpdatedAt, 0));
  db.hobbies = (data?.hobbies || []).map(parseHobby).filter(Boolean)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  db.subtasks = (data?.subtasks || []).map((s) => ({
    id: num(s.id),
    hobbyId: num(s.hobbyId),
    name: s.name || '',
    position: num(s.position, 0),
    // v16 §3.1: per-subtask alarm clock time (null = plain checklist row).
    alarmTimeMinutes: nullableMinutes(s.alarmTimeMinutes),
  }));
  db.logs = (data?.logs || []).map(parseLog).filter(Boolean);
  for (const r of data?.reviews || []) {
    if (!r || !r.date) continue;
    const completed = Boolean(r.completed);
    db.reviews.set(r.date, {
      date: r.date,
      rating: num(r.rating, 0),
      summary: r.summary || '',
      completed,
      // v17 §2.2: frozen achievement percentage (0..100, one decimal). Only
      // kept while the review is completed and the value is finite in range;
      // absent/invalid (and every legacy v16 review) -> null.
      completedPct: completed ? validCompletedPct(r.completedPct) : null,
      updatedAt: num(r.updatedAt, 0),
    });
  }
  db.todos = (data?.todos || []).map((t) => {
    const dayBefore = normaliseDayBefore(t.dayBeforeDays, t.dayBeforeTimeMinutes);
    return {
      id: num(t.id),
      date: t.date,
      title: t.title || '',
      hobbyId: num(t.hobbyId, -1) >= 0 ? num(t.hobbyId) : null,
      timeMinutes: nullableMinutes(t.timeMinutes),
      endTimeMinutes: nullableMinutes(t.endTimeMinutes),
      preReminderMinutes: num(t.preReminderMinutes, 10),
      done: Boolean(t.done),
      comment: t.comment || '',
      canceled: Boolean(t.canceled),
      cancelComment: t.cancelComment || '',
      // v16 §2.1: optional reminder N days before the task date.
      dayBeforeDays: dayBefore.dayBeforeDays,
      dayBeforeTimeMinutes: dayBefore.dayBeforeTimeMinutes,
    };
  });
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
  // v13 cancellations: identity `hobbyId|date`, absent array -> empty.
  for (const c of data?.cancellations || []) {
    if (!c || c.hobbyId == null || !c.date) continue;
    db.cancellations.set(`${num(c.hobbyId)}|${c.date}`, {
      hobbyId: num(c.hobbyId),
      date: String(c.date),
      comment: c.comment || '',
      createdAt: num(c.createdAt, 0),
      updatedAt: num(c.updatedAt, 0),
    });
  }
  db.cancellations = new Map([...db.cancellations.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
  // v13 targets: order is `sortOrder` then `id`; missing fields default.
  // v15: `target` is nullable (`null` = no numeric goal), itemised tracking
  // (`itemMode` + `items`) is optional and legacy records default to off.
  db.targets = (data?.targets || []).map((t) => ({
    id: num(t.id),
    name: t.name || '',
    icon: t.icon || '🎯',
    unit: t.unit || '',
    target: parseTargetGoal(t.target),
    value: num(t.value, 0),
    baseline: num(t.baseline, 0),
    direction: String(t.direction || 'UP').toUpperCase() === 'DOWN' ? 'DOWN' : 'UP',
    itemMode: Boolean(t.itemMode),
    items: normaliseTargetItems(t.items),
    sortOrder: num(t.sortOrder, 0),
    ...managementTimestamps(t, now),
  })).filter((t) => t.id > 0)
    .sort((a, b) => (a.sortOrder - b.sortOrder) || (a.id - b.id));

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
    doneStatusId: num(p.doneStatusId, -1) >= 0 ? num(p.doneStatusId) : null,
    noteId: num(p.noteId, -1) >= 0 ? num(p.noteId) : null,
    archived: Boolean(p.archived),
    pinned: Boolean(p.pinned),
    // v15: display prefix for this project's tickets (`90d-12`), '' = none.
    ticketPrefix: sanitiseTicketPrefix(p.ticketPrefix),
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
    // v14: attachment metadata (bytes live outside the snapshot).
    attachments: parseAttachments(t.attachments),
    // v15: display identity inside the project (`90d-12`), 0 = unassigned.
    number: Math.max(0, Math.round(num(t.number, 0))),
    ...managementTimestamps(t, now),
  })).filter((t) => t.id > 0);
  db.notes = (data?.notes || []).map((n) => ({
    id: num(n.id),
    title: n.title || '',
    projectId: num(n.projectId, -1) >= 0 ? num(n.projectId) : null,
    sortOrder: num(n.sortOrder, 0),
    pinned: Boolean(n.pinned),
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
  // v15: deterministic ticket numbers (legacy tickets all had `number = 0`).
  normaliseTicketNumbers(db);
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
    // v17 §2.2: `completedPct` (0..100, one decimal) or null; only meaningful
    // when `completed` is true (parse normalises it away otherwise).
    completedPct: r.completedPct ?? null,
    updatedAt: r.updatedAt,
  };
}

export function commentToWire(c) {
  return { hobbyId: c.hobbyId, date: c.date, comment: c.comment, updatedAt: c.updatedAt };
}

export function hobbyToWire(h) {
  const dayBefore = normaliseDayBefore(h.dayBeforeDays, h.dayBeforeTimeMinutes);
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
    cancellable: Boolean(h.cancellable),
    // v15: required-ness floor (legacy records get the migration default).
    startDate: sanitiseHobbyStartDate(h.startDate),
    // v16 §2.1: day-before reminder (wire -1 = no time; both fields off together).
    dayBeforeDays: dayBefore.dayBeforeDays,
    dayBeforeTimeMinutes: dayBefore.dayBeforeTimeMinutes == null ? -1 : dayBefore.dayBeforeTimeMinutes,
  };
}

export function todoToWire(t) {
  const dayBefore = normaliseDayBefore(t.dayBeforeDays, t.dayBeforeTimeMinutes);
  return {
    id: t.id,
    date: t.date,
    title: t.title,
    hobbyId: t.hobbyId == null ? -1 : t.hobbyId,
    timeMinutes: t.timeMinutes == null ? -1 : t.timeMinutes,
    endTimeMinutes: t.endTimeMinutes == null ? -1 : t.endTimeMinutes,
    preReminderMinutes: t.preReminderMinutes,
    done: t.done,
    comment: t.comment || '',
    canceled: Boolean(t.canceled),
    cancelComment: t.cancelComment || '',
    // v16 §2.1: day-before reminder (wire -1 = no time; both fields off together).
    dayBeforeDays: dayBefore.dayBeforeDays,
    dayBeforeTimeMinutes: dayBefore.dayBeforeTimeMinutes == null ? -1 : dayBefore.dayBeforeTimeMinutes,
  };
}

export function cancellationToWire(c) {
  return {
    hobbyId: c.hobbyId,
    date: c.date,
    comment: c.comment || '',
    createdAt: c.createdAt || 0,
    updatedAt: c.updatedAt || 0,
  };
}

export function targetToWire(t) {
  return {
    id: t.id,
    name: t.name,
    icon: t.icon || '🎯',
    unit: t.unit || '',
    // v15: -1 sentinel = no numeric goal; itemised tracking stays optional.
    target: t.target == null ? -1 : Number(t.target),
    value: Number(t.value) || 0,
    baseline: Number(t.baseline) || 0,
    direction: t.direction === 'DOWN' ? 'DOWN' : 'UP',
    itemMode: Boolean(t.itemMode),
    items: normaliseTargetItems(t.items).map((item) => ({
      id: item.id, name: item.name, amount: item.amount, at: item.at,
    })),
    sortOrder: t.sortOrder || 0,
    createdAt: t.createdAt || 0,
    updatedAt: t.updatedAt || 0,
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
    doneStatusId: p.doneStatusId == null ? -1 : p.doneStatusId,
    noteId: p.noteId == null ? -1 : p.noteId,
    archived: Boolean(p.archived),
    pinned: Boolean(p.pinned),
    ticketPrefix: sanitiseTicketPrefix(p.ticketPrefix),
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
    // v14: sorted/unique attachment metadata; bytes never enter the snapshot.
    attachments: attachmentsToWire(t.attachments),
    number: Math.max(0, Math.round(Number(t.number) || 0)),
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
    pinned: Boolean(n.pinned),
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
    hijriAdjustments: hijriAdjustmentsToWire(db.hijriAdjustments),
    hijriAdjustmentsUpdatedAt: Math.max(0, Number(db.hijriAdjustmentsUpdatedAt) || 0),
    hobbies: db.hobbies.map(hobbyToWire),
    subtasks: db.subtasks.map(subtaskToWire),
    logs: db.logs.map(logToWire),
    reviews: [...db.reviews.values()].map(reviewToWire),
    todos: db.todos.map(todoToWire),
    comments: [...db.comments.values()].map(commentToWire),
    libraryTasks: db.libraryTasks.map(libraryTaskToWire),
    commonTaskSelections: selections,
    dayOverrides: [...db.overrides.values()].map(overrideToWire),
    cancellations: [...db.cancellations.values()]
      .sort((a, b) => (`${a.hobbyId}|${a.date}` < `${b.hobbyId}|${b.date}` ? -1 : `${a.hobbyId}|${a.date}` > `${b.hobbyId}|${b.date}` ? 1 : 0))
      .map(cancellationToWire),
    targets: [...db.targets]
      .sort((a, b) => (a.sortOrder - b.sortOrder) || (a.id - b.id))
      .map(targetToWire),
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
    hijriAdjustments: hijriAdjustmentsToWire(db.hijriAdjustments),
    hijriAdjustmentsUpdatedAt: Math.max(0, Number(db.hijriAdjustmentsUpdatedAt) || 0),
    hobbies: db.hobbies.map(hobbyToWire),
    subtasks: db.subtasks.map(subtaskToWire),
    logs: db.logs.map(logToWire),
    reviews: [...db.reviews.values()].map(reviewToWire),
    todos: db.todos.map(todoToWire),
    comments: [...db.comments.values()].map(commentToWire),
    libraryTasks: db.libraryTasks.map(libraryTaskToWire),
    commonTaskSelections: selections,
    dayOverrides: [...db.overrides.values()].map(overrideToWire),
    cancellations: [...db.cancellations.values()]
      .sort((a, b) => (`${a.hobbyId}|${a.date}` < `${b.hobbyId}|${b.date}` ? -1 : `${a.hobbyId}|${a.date}` > `${b.hobbyId}|${b.date}` ? 1 : 0))
      .map(cancellationToWire),
    targets: [...db.targets]
      .sort((a, b) => (a.sortOrder - b.sortOrder) || (a.id - b.id))
      .map(targetToWire),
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
  hijriAdjustments: '',
  hijriAdjustmentsUpdatedAt: 0,
  hobbies: [],
  subtasks: [],
  logs: [],
  reviews: [],
  todos: [],
  comments: [],
  libraryTasks: [],
  commonTaskSelections: [],
  dayOverrides: [],
  cancellations: [],
  targets: [],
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
  { name: 'cancellations', key: (r) => `${r.hobbyId}|${r.date}`, ts: (r) => Number(r.updatedAt) || 0 },
  { name: 'targets', key: (r) => String(r.id), ts: (r) => Number(r.updatedAt) || 0 },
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

/**
 * V14.1: attachments are files, not text — losing them to a last-write-wins
 * conflict is destructive. When BOTH sides changed a ticket, keep the union of
 * both attachment lists instead of only the winning record's list. (A genuine
 * simultaneous removal is rare; a retry deletes it again.)
 */
function attachmentUnion(records) {
  const byId = new Map();
  for (const record of records) {
    if (!record || !Array.isArray(record.attachments)) continue;
    for (const attachment of record.attachments) {
      const id = Number(attachment?.id);
      if (!(id > 0) || byId.has(id)) continue;
      byId.set(id, attachment);
    }
  }
  return [...byId.entries()].sort((a, b) => a[0] - b[0]).map(([, a]) => a);
}

function withAttachmentUnion(winner, ...records) {
  if (!winner || typeof winner !== 'object') return winner;
  const union = attachmentUnion(records);
  if (!union.length) return winner;
  return { ...winner, attachments: union };
}

function mergeRecords(base, local, remote, preferLocal, timestampOf, mergeAttachments = false) {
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
        const pick = lt > rt ? l : r;
        out.push(mergeAttachments && l !== undefined && r !== undefined
          ? withAttachmentUnion(pick, l, r)
          : pick);
        continue;
      }
    }
    const winner = preferLocal ? l : r;
    if (winner !== undefined) {
      out.push(mergeAttachments && l !== undefined && r !== undefined
        ? withAttachmentUnion(winner, l, r)
        : winner);
    }
  }
  return out;
}

/**
 * V14.1: a pre-v14 client writes ticket records **without** the `attachments`
 * key. Treat a missing key as "unknown" and inherit the known list from the
 * other side (or the base) so a legacy/stale writer can never silently erase
 * attachments. An explicit empty array is still respected (a removal).
 */
function hasAttachmentField(record) {
  return Boolean(record && typeof record === 'object' && Object.prototype.hasOwnProperty.call(record, 'attachments'));
}

function carryAttachments(localMap, remoteMap, baseMap) {
  const keys = new Set([...baseMap.keys(), ...localMap.keys(), ...remoteMap.keys()]);
  for (const key of keys) {
    const b = baseMap.get(key);
    const l = localMap.get(key);
    const r = remoteMap.get(key);
    const lHas = hasAttachmentField(l);
    const rHas = hasAttachmentField(r);
    const bHas = hasAttachmentField(b);
    if (!lHas && rHas) localMap.set(key, { ...l, attachments: r.attachments });
    if (!rHas && lHas) remoteMap.set(key, { ...r, attachments: l.attachments });
    if (!lHas && !rHas && bHas) {
      if (l !== undefined) localMap.set(key, { ...l, attachments: b.attachments });
      if (r !== undefined) remoteMap.set(key, { ...r, attachments: b.attachments });
    }
  }
}

/**
 * Non-mutating convenience used when adopting a remote snapshot: copy known
 * attachment lists from [localWire] into remote tickets that lack the field.
 */
export function inheritTicketAttachments(remoteWire, localWire) {
  if (!remoteWire || !Array.isArray(remoteWire.tickets)) return remoteWire;
  const localById = new Map((localWire?.tickets || []).map((t) => [String(t.id), t]));
  let changed = false;
  const tickets = remoteWire.tickets.map((ticket) => {
    if (!ticket || hasAttachmentField(ticket)) return ticket;
    const local = localById.get(String(ticket.id));
    if (!local || !Array.isArray(local.attachments)) return ticket;
    changed = true;
    return { ...ticket, attachments: local.attachments };
  });
  return changed ? { ...remoteWire, tickets } : remoteWire;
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

    // v15.2: hijriAdjustments (first-day JSON string) — like quote: newest
    // hijriAdjustmentsUpdatedAt wins, tie -> preferLocal. The field is only
    // emitted when at least one side knows it, so legacy snapshots stay
    // byte-identical through the merge.
    const hijriKnown = [base, local, remote].some((wire) => wire
      && (Object.prototype.hasOwnProperty.call(wire, 'hijriAdjustments')
        || Object.prototype.hasOwnProperty.call(wire, 'hijriAdjustmentsUpdatedAt')));
    if (hijriKnown) {
      const hijriParts = [
        { value: hijriAdjustmentsToWire(base.hijriAdjustments), at: Number(base.hijriAdjustmentsUpdatedAt) || 0 },
        { value: hijriAdjustmentsToWire(local.hijriAdjustments), at: Number(local.hijriAdjustmentsUpdatedAt) || 0 },
        { value: hijriAdjustmentsToWire(remote.hijriAdjustments), at: Number(remote.hijriAdjustmentsUpdatedAt) || 0 },
      ];
      const hijriLocalChanged = !same(hijriParts[1], hijriParts[0]);
      const hijriRemoteChanged = !same(hijriParts[2], hijriParts[0]);
      let hijriPick;
      if (!hijriLocalChanged) hijriPick = hijriParts[2];
      else if (!hijriRemoteChanged) hijriPick = hijriParts[1];
      else hijriPick = hijriParts[1].at > hijriParts[2].at
        ? hijriParts[1]
        : hijriParts[1].at < hijriParts[2].at
          ? hijriParts[2]
          : (preferLocal ? hijriParts[1] : hijriParts[2]);
      out.hijriAdjustments = hijriPick.value;
      out.hijriAdjustmentsUpdatedAt = hijriPick.at;
    }
  }

  for (const collection of COLLECTIONS) {
    if (domain !== 'all' && domainOfCollection(collection.name) !== domain) continue;
    const baseMap = mapFor(collection, base[collection.name]);
    const localMap = mapFor(collection, local[collection.name]);
    const remoteMap = mapFor(collection, remote[collection.name]);
    // V14.1: legacy ticket records (pre-v14 writers) have no `attachments` key.
    // Carry the known list across so a stale client cannot erase attachments.
    if (collection.name === 'tickets') carryAttachments(localMap, remoteMap, baseMap);
    const merged = mergeRecords(
      baseMap,
      localMap,
      remoteMap,
      preferLocal,
      collection.ts,
      collection.name === 'tickets',
    );
    if (collection.name === 'hobbies') {
      merged.sort((a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0) || (Number(a.id) || 0) - (Number(b.id) || 0));
    } else if (collection.name === 'noteRows' && merged.some((row) => row.noteId != null)) {
      merged.sort((a, b) => (a.noteId - b.noteId) || ((Number(a.order) || 0) - (Number(b.order) || 0)));
    } else if (collection.name === 'targets') {
      merged.sort((a, b) => ((Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0))
        || ((Number(a.id) || 0) - (Number(b.id) || 0)));
    } else {
      merged.sort((a, b) => {
        const ka = collection.key(a);
        const kb = collection.key(b);
        return ka < kb ? -1 : ka > kb ? 1 : 0;
      });
    }
    out[collection.name] = merged;
  }
  // v15: re-run deterministic ticket numbering after the merge (duplicate
  // numbers from concurrent creations are resolved identically on both clients).
  if (Array.isArray(out.tickets)) out.tickets = normaliseTicketNumbers(out.tickets);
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

// ---------------------------------------------------------------- backups
//
// Versioned Firestore backups (docs/SYNC_V2.md "Backups"). Everything in this
// section is pure (no Firestore, no DOM) so the policy, retention, hash and
// guard rules can be unit-tested in Node and reused by the sync transaction.
//
// Wire contract shared with Android (see firebase.js for the Firestore side):
//   users/{uid}/backup_meta                          -> manifest (below)
//   users/{uid}/backups_hobbies/{versionId}          -> backup document
//   users/{uid}/backups_management/{versionId}       -> backup document
//
// Manifest: { hobbies: { lastAt, lastHash, entries: [{id, createdAt, bytes, hash, reason}] },
//             management: { ...same... } }
// Backup:   { snapshot, schemaVersion, createdAt, reason, writer, sourceUpdatedAt, bytes, hash }

export const BACKUP_MIN_INTERVAL_MS = 15 * 60 * 1000;
export const BACKUP_DENSE_WINDOW_MS = 24 * 60 * 60 * 1000;
export const BACKUP_DAILY_WINDOW_DAYS = 30;
export const BACKUP_WEEKLY_WINDOW_WEEKS = 26;
export const BACKUP_DOC_MAX_BYTES = 900 * 1024;
export const BACKUP_ID_SUFFIX_LENGTH = 6;

export const BACKUP_REASONS = Object.freeze({
  PRE_SYNC: 'pre_sync',
  GUARD_BLOCK: 'guard_block',
  MANUAL: 'manual',
  PRE_RESTORE: 'pre_restore',
  PRE_IMPORT: 'pre_import',
});

export function backupCollectionName(domain) {
  return domain === DOMAINS.MANAGEMENT ? 'backups_management' : 'backups_hobbies';
}

/** Collections belonging to one sync domain (wire array names, same as Android). */
export const DOMAIN_COLLECTIONS = Object.freeze({
  [DOMAINS.HOBBY]: Object.freeze([
    'hobbies', 'subtasks', 'logs', 'reviews', 'todos', 'comments', 'libraryTasks',
    'commonTaskSelections', 'dayOverrides', 'cancellations', 'targets',
  ]),
  [DOMAINS.MANAGEMENT]: Object.freeze([
    'projects', 'tickets', 'notes', 'noteRows', 'labels', 'statusTemplates',
  ]),
});

/** UTC day key `YYYY-MM-DD` used by the daily retention rule. */
export function utcDayKey(ms) {
  const date = new Date(Number(ms) || 0);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 10);
}

/** ISO-8601 week key (UTC) e.g. `2026-W50`, used by the weekly retention rule. */
export function isoWeekKey(ms) {
  const date = new Date(Number(ms) || 0);
  if (Number.isNaN(date.getTime())) return '';
  // Move to the Thursday of the current ISO week: its calendar year is the ISO year.
  const thursday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const weekday = thursday.getUTCDay() || 7; // Monday = 1 .. Sunday = 7
  thursday.setUTCDate(thursday.getUTCDate() + 4 - weekday);
  const yearStart = Date.UTC(thursday.getUTCFullYear(), 0, 1);
  const week = Math.ceil((((thursday.getTime() - yearStart) / 86400000) + 1) / 7);
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/** Opaque backup id: UTC epoch millis + short random lowercase base36 suffix. */
export function createBackupVersionId(now = Date.now(), random = Math.random) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let suffix = '';
  for (let i = 0; i < BACKUP_ID_SUFFIX_LENGTH; i += 1) {
    const roll = Math.min(0.999999, Math.max(0, Number(random()) || 0));
    suffix += alphabet[Math.floor(roll * alphabet.length)];
  }
  return `${Math.max(0, Math.floor(Number(now) || 0))}_${suffix}`;
}

/** Backup fingerprint payload: the exact wire snapshot without volatile fields. */
export function backupFingerprint(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return {};
  const copy = { ...snapshot };
  delete copy.updatedAt;
  delete copy.isMain;
  return copy;
}

async function sha256Hex(text) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof TextEncoder === 'undefined') {
    throw new Error('Web Crypto (SHA-256) is not available in this context.');
  }
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Deterministic backup hash: lowercase hex SHA-256 of the canonical JSON of the
 * snapshot with `updatedAt`/`isMain` removed. Must match the Android client.
 */
export function backupHash(snapshot) {
  return sha256Hex(canon(backupFingerprint(snapshot)));
}

/** True when the backup document payload fits the 900 KB safety budget. */
export function backupFits(doc) {
  return snapshotBytes(doc) <= BACKUP_DOC_MAX_BYTES;
}

function normaliseEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' ? raw.id : '';
  if (!id) return null;
  return {
    id,
    createdAt: Math.max(0, Math.floor(Number(raw.createdAt) || 0)),
    bytes: Math.max(0, Math.floor(Number(raw.bytes) || 0)),
    hash: typeof raw.hash === 'string' ? raw.hash : '',
    reason: typeof raw.reason === 'string' ? raw.reason : '',
  };
}

/** Validate/clean one domain's manifest (`{lastAt,lastHash,entries}`). */
export function normaliseDomainManifest(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const lastAt = Math.max(0, Math.floor(Number(src.lastAt) || 0));
  const lastHash = typeof src.lastHash === 'string' ? src.lastHash : '';
  const entries = [];
  const seen = new Set();
  for (const rawEntry of Array.isArray(src.entries) ? src.entries : []) {
    const entry = normaliseEntry(rawEntry);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    entries.push(entry);
  }
  entries.sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { lastAt, lastHash, entries };
}

/** One domain's manifest out of the full backup_meta document. */
export function readDomainManifest(manifest, domain) {
  return normaliseDomainManifest(manifest && typeof manifest === 'object' ? manifest[domain] : null);
}

/** Full backup_meta document with one domain's manifest replaced. */
export function withDomainManifest(manifest, domain, domainManifest) {
  const base = manifest && typeof manifest === 'object' ? { ...manifest } : {};
  base[domain] = domainManifest;
  return base;
}

/** Normalise a whole backup_meta document (both domains) for UI/model use. */
export function normaliseBackupManifest(raw) {
  return {
    [DOMAINS.HOBBY]: readDomainManifest(raw, DOMAINS.HOBBY),
    [DOMAINS.MANAGEMENT]: readDomainManifest(raw, DOMAINS.MANAGEMENT),
  };
}

/** Due policy: 15-minute interval or the first write of a new UTC day. */
export function backupDue(lastAt, now = Date.now()) {
  const last = Number(lastAt) || 0;
  const current = Number(now) || 0;
  if (last <= 0) return true;
  if (current - last >= BACKUP_MIN_INTERVAL_MS) return true;
  return utcDayKey(current) !== utcDayKey(last);
}

/**
 * Retention selection over manifest entries only (no snapshot downloads).
 * Keeps: every backup from the last 24h, the newest per UTC day for 30 days,
 * the newest per ISO week for 26 weeks, and always the single latest backup.
 * Returns entries sorted newest first and the ids that may be deleted afterwards.
 */
export function selectRetainedBackups(entries, now = Date.now()) {
  const current = Number(now) || 0;
  const sorted = [];
  const seen = new Set();
  for (const entry of Array.isArray(entries) ? entries : []) {
    const normalised = normaliseEntry(entry);
    if (!normalised || seen.has(normalised.id)) continue;
    seen.add(normalised.id);
    sorted.push(normalised);
  }
  sorted.sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const keep = new Set();
  if (sorted.length) keep.add(sorted[0].id); // always the latest backup
  const denseCutoff = current - BACKUP_DENSE_WINDOW_MS;
  const dailyCutoff = current - (BACKUP_DAILY_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const weeklyCutoff = current - (BACKUP_WEEKLY_WINDOW_WEEKS * 7 * 24 * 60 * 60 * 1000);

  for (const entry of sorted) {
    if (entry.createdAt >= denseCutoff) keep.add(entry.id);
  }
  const days = new Set();
  for (const entry of sorted) {
    if (entry.createdAt < dailyCutoff) continue;
    const day = utcDayKey(entry.createdAt);
    if (days.has(day)) continue;
    days.add(day);
    keep.add(entry.id);
  }
  const weeks = new Set();
  for (const entry of sorted) {
    if (entry.createdAt < weeklyCutoff) continue;
    const week = isoWeekKey(entry.createdAt);
    if (weeks.has(week)) continue;
    weeks.add(week);
    keep.add(entry.id);
  }

  const kept = sorted.filter((entry) => keep.has(entry.id)).sort((a, b) => (
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  ));
  kept.sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const prunedIds = sorted.filter((entry) => !keep.has(entry.id)).map((entry) => entry.id);
  return { entries: kept, prunedIds };
}

/**
 * Decide whether to write a backup of `snapshot` and build the backup document
 * plus the next domain manifest. `hash`/`bytes` are pre-computed by the caller
 * (hash is async Web Crypto). Pure so the sync transaction stays testable.
 */
export function planBackupWrite({
  domain,
  snapshot,
  domainManifest,
  now = Date.now(),
  force = false,
  reason = BACKUP_REASONS.PRE_SYNC,
  hash = '',
  bytes,
  writer = 'web',
}) {
  const manifest = normaliseDomainManifest(domainManifest);
  const due = Boolean(force) || backupDue(manifest.lastAt, now);
  if (!due) {
    return { due: false, create: false, identical: false, manifest, prunedIds: [], entry: null, doc: null };
  }
  if (manifest.lastHash && hash && manifest.lastHash === hash) {
    return { due: true, create: false, identical: true, manifest, prunedIds: [], entry: null, doc: null };
  }
  const size = Math.max(0, Math.floor(Number(bytes) || 0));
  const id = createBackupVersionId(now);
  const entry = { id, createdAt: Math.max(0, Math.floor(Number(now) || 0)), bytes: size, hash, reason };
  const selected = selectRetainedBackups([entry, ...manifest.entries], now);
  const schemaVersion = Math.floor(Number(snapshot?.schemaVersion));
  const doc = {
    snapshot,
    schemaVersion: Number.isFinite(schemaVersion) && schemaVersion > 0 ? schemaVersion : SNAPSHOT_SCHEMA,
    createdAt: entry.createdAt,
    reason,
    writer,
    sourceUpdatedAt: Math.max(0, Number(snapshot?.updatedAt) || 0),
    bytes: size,
    hash,
  };
  return {
    due: true,
    create: true,
    identical: false,
    manifest: { lastAt: entry.createdAt, lastHash: hash, entries: selected.entries },
    prunedIds: selected.prunedIds,
    entry,
    doc,
  };
}

// ------------------------------------------------------- backup deletion plan
//
// User-triggered deletion from Settings → Backups (docs/FEATURES_V14.md §4).
// The newest backup of each domain is part of the contract and is never
// deleted; the plan returns the docs to delete and the rewritten manifest so
// the Firestore transaction in firebase.js only performs reads/writes.

/**
 * Plan deleting cloud backups by id. The latest entry is always kept, unknown
 * ids are skipped, and the manifest is returned without the deleted entries
 * (lastAt/lastHash stay: they describe the retained latest backup).
 */
export function planBackupDeletion(domainManifest, requestedIds) {
  const manifest = normaliseDomainManifest(domainManifest);
  const latestId = manifest.entries.length ? manifest.entries[0].id : null;
  const known = new Set(manifest.entries.map((entry) => entry.id));
  const deleteIds = [];
  const skippedIds = [];
  const seen = new Set();
  for (const raw of Array.isArray(requestedIds) ? requestedIds : []) {
    const id = typeof raw === 'string' ? raw : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (id === latestId || !known.has(id)) skippedIds.push(id);
    else deleteIds.push(id);
  }
  const removed = new Set(deleteIds);
  const nextManifest = {
    ...manifest,
    entries: manifest.entries.filter((entry) => !removed.has(entry.id)),
  };
  return { latestId, deleteIds, skippedIds, nextManifest, changed: deleteIds.length > 0 };
}

// ------------------------------------------------------------------ guard

export function collectionCount(snapshot, collection) {
  const value = snapshot ? snapshot[collection] : null;
  return Array.isArray(value) ? value.length : 0;
}

/** Number of records in a domain (sum of its collections). */
export function domainRecordCount(domain, snapshot) {
  const collections = DOMAIN_COLLECTIONS[domain] || [];
  return collections.reduce((total, name) => total + collectionCount(snapshot, name), 0);
}

/** Logs whose `subtaskId` points at a subtask missing from the same snapshot. */
export function countDanglingSubtaskLogs(snapshot) {
  if (!snapshot) return 0;
  const subtaskIds = new Set((Array.isArray(snapshot.subtasks) ? snapshot.subtasks : [])
    .map((subtask) => Number(subtask?.id))
    .filter((id) => Number.isFinite(id)));
  let dangling = 0;
  for (const log of Array.isArray(snapshot.logs) ? snapshot.logs : []) {
    const subtaskId = log?.subtaskId;
    if (subtaskId == null) continue;
    const id = Number(subtaskId);
    if (!Number.isFinite(id) || id < 0) continue; // -1 is the wire "no subtask"
    if (!subtaskIds.has(id)) dangling += 1;
  }
  return dangling;
}

/**
 * Safety guard for automatic writes: block a merged snapshot that introduces
 * dangling subtask references or that empties/drops below 50% a collection that
 * exists in remote. Only the domain's own collections are compared.
 */
export function evaluateSyncGuard(domain, remote, merged) {
  const reasons = [];
  if (domain === DOMAINS.HOBBY) {
    const mergedOrphans = countDanglingSubtaskLogs(merged);
    const remoteOrphans = countDanglingSubtaskLogs(remote);
    if (mergedOrphans > remoteOrphans && mergedOrphans > 0) {
      reasons.push({ kind: 'dangling_subtasks', merged: mergedOrphans, remote: remoteOrphans });
    }
  }
  for (const collection of DOMAIN_COLLECTIONS[domain] || []) {
    const remoteCount = collectionCount(remote, collection);
    if (remoteCount <= 0) continue;
    const mergedCount = collectionCount(merged, collection);
    if (mergedCount === 0 || mergedCount < remoteCount / 2) {
      reasons.push({ kind: 'collection_loss', collection, merged: mergedCount, remote: remoteCount });
    }
  }
  return { blocked: reasons.length > 0, reasons };
}

/**
 * Human-readable reason list for a blocked guard result. When cloud backups are
 * unavailable (old Firestore rules still deployed) the message must not claim a
 * backup was saved.
 */
export function guardBlockMessage(guard, { backupsAvailable = true } = {}) {
  const parts = (guard?.reasons || []).map((reason) => {
    if (reason.kind === 'dangling_subtasks') {
      return `dangling subtask references would grow from ${reason.remote} to ${reason.merged} log${reason.merged === 1 ? '' : 's'}`;
    }
    return `the ${reason.collection} collection would drop from ${reason.remote} to ${reason.merged} record${reason.merged === 1 ? '' : 's'}`;
  });
  const detail = parts.length ? `Sync blocked by the safety guard: ${parts.join('; ')}. Nothing was changed.` : 'The safety guard blocked this sync. Nothing was changed.';
  if (backupsAvailable) {
    return `${detail} A backup of the current remote data was saved — review Settings → Backups before retrying.`;
  }
  return `${detail} Cloud backups are unavailable until the updated Firestore rules are deployed, so no backup could be saved.`;
}

/** Validate a backup document before restoring it. Returns an error string or null. */
export function validateBackupForRestore(domain, backup) {
  if (!backup || typeof backup !== 'object') return 'That backup document is malformed.';
  const snapshot = backup.snapshot;
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    return 'That backup has no snapshot to restore.';
  }
  const schema = Number(snapshot.schemaVersion ?? backup.schemaVersion);
  if (!Number.isFinite(schema)) return 'That backup is missing its schema version.';
  if (schema > SNAPSHOT_SCHEMA) {
    return `That backup uses schema v${schema}, newer than this web app (v${SNAPSHOT_SCHEMA}). Update the web app first.`;
  }
  const required = domain === DOMAINS.MANAGEMENT ? 'projects' : 'hobbies';
  if (!Array.isArray(snapshot[required])) {
    return `That backup is not a ${domain === DOMAINS.MANAGEMENT ? 'management' : 'hobbies'} snapshot.`;
  }
  try {
    parseSnapshot(snapshot);
  } catch (err) {
    return `That backup could not be parsed: ${err?.message || err}`;
  }
  return null;
}

// -------------------------------------------------------- local backups (IDB)

export const LOCAL_BACKUP_KEEP_RECENT = 20;
export const LOCAL_BACKUP_DAILY_DAYS = 14;
export const LOCAL_BACKUP_MAX_BYTES = 8 * 1024 * 1024;

/**
 * Retention for local (IndexedDB) backups: the 20 most recent plus the newest
 * per UTC day for 14 days, then a total-size cap that drops the oldest entries
 * first (the newest is always kept).
 */
export function selectRetainedLocalBackups(records, now = Date.now(), maxTotalBytes = LOCAL_BACKUP_MAX_BYTES) {
  const current = Number(now) || 0;
  const seen = new Set();
  const sorted = [];
  for (const raw of Array.isArray(records) ? records : []) {
    if (!raw || typeof raw.id !== 'string' || !raw.id || seen.has(raw.id)) continue;
    seen.add(raw.id);
    sorted.push(raw);
  }
  sorted.sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0)
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const keep = new Set();
  for (const record of sorted.slice(0, LOCAL_BACKUP_KEEP_RECENT)) keep.add(record.id);
  if (sorted.length) keep.add(sorted[0].id);
  const cutoff = current - (LOCAL_BACKUP_DAILY_DAYS * 24 * 60 * 60 * 1000);
  const days = new Set();
  for (const record of sorted) {
    if ((Number(record.createdAt) || 0) < cutoff) continue;
    const day = utcDayKey(record.createdAt);
    if (days.has(day)) continue;
    days.add(day);
    keep.add(record.id);
  }
  let total = 0;
  const newestId = sorted.length ? sorted[0].id : null;
  for (const record of sorted) {
    if (!keep.has(record.id)) continue;
    const size = Math.max(0, Number(record.bytes) || 0);
    // The single newest backup is always kept, even when it alone exceeds the
    // byte budget; older records are dropped until the budget fits.
    if (record.id !== newestId && total + size > maxTotalBytes) {
      keep.delete(record.id);
      continue;
    }
    total += size;
  }
  return {
    kept: sorted.filter((record) => keep.has(record.id)),
    prunedIds: sorted.filter((record) => !keep.has(record.id)).map((record) => record.id),
  };
}

/**
 * Plan deleting local (IndexedDB) backups by id. The newest record of the
 * domain is always kept (contract: "never delete the newest record"); unknown
 * ids are reported as skipped.
 */
export function planLocalBackupDeletion(records, requestedIds) {
  const sorted = [];
  const seenRecords = new Set();
  for (const raw of Array.isArray(records) ? records : []) {
    if (!raw || typeof raw.id !== 'string' || !raw.id || seenRecords.has(raw.id)) continue;
    seenRecords.add(raw.id);
    sorted.push(raw);
  }
  sorted.sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0)
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const latestId = sorted.length ? sorted[0].id : null;
  const known = new Set(sorted.map((record) => record.id));
  const deleteIds = [];
  const skippedIds = [];
  const seen = new Set();
  for (const raw of Array.isArray(requestedIds) ? requestedIds : []) {
    const id = typeof raw === 'string' ? raw : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (id === latestId || !known.has(id)) skippedIds.push(id);
    else deleteIds.push(id);
  }
  return { latestId, deleteIds, skippedIds, changed: deleteIds.length > 0 };
}

// ------------------------------------------------------ merge + backup plan
//
// Pure (async only because the hash uses Web Crypto) decision function behind
// the sync transaction: three-way merge, safety guard, pre-write backup policy
// and the exact documents the transaction must write. firebase.js only performs
// the reads/writes around it, so the whole write policy is unit-tested in Node.

function sameMergeData(a, b) {
  const strip = (snap) => (snap ? { ...snap, updatedAt: 0, isMain: false } : {});
  return canon(strip(a)) === canon(strip(b));
}

/**
 * Decide one sync write.
 *
 * @returns {{
 *   next: object,                 // snapshot to write as the live document
 *   willWrite: boolean,           // false when merged equals remote
 *   blocked: object|null,         // guard result when the write is blocked
 *   backupDoc: object|null,       // backup document to set (same transaction)
 *   backupEntry: object|null,     // manifest entry for that backup
 *   backupId: string|null,        // empty when no backup is written
 *   nextManifest: object|null,    // full backup_meta document to set
 *   prunedIds: string[],          // backup docs to delete after commit
 *   fatal: {code, bytes}|null,    // abort the transaction with a clear error
 * }}
 *
 * `backupsEnabled = false` is the rules-missing rollout fallback: the safety
 * guard still runs, but no backup document/manifest is planned (the transaction
 * must not read or write backup paths under the old Firestore rules) and the
 * live write proceeds normally.
 */
export async function planMergeWrite({
  domain,
  base,
  local,
  remote,
  remoteExists = true,
  manifest = {},
  now = Date.now(),
  override = null,
  writer = 'web',
  backupsEnabled = true,
}) {
  const currentRemote = remote || EMPTY_WIRE;
  const merged = mergeThreeWay(base || currentRemote, local, currentRemote, false, domain);
  const next = { ...merged, updatedAt: now, isMain: false };
  const mainBytes = snapshotBytes(next);
  if (mainBytes > BACKUP_DOC_MAX_BYTES) {
    return {
      next, willWrite: false, blocked: null, backupDoc: null, backupEntry: null,
      backupId: null, nextManifest: null, prunedIds: [], fatal: { code: 'snapshot-too-large', bytes: mainBytes },
    };
  }
  const willWrite = !remoteExists || !sameMergeData(next, currentRemote);
  const outcome = {
    next, willWrite, blocked: null, backupDoc: null, backupEntry: null,
    backupId: null, nextManifest: null, prunedIds: [], fatal: null,
  };
  if (!willWrite) return outcome;

  const remoteHasData = domainRecordCount(domain, currentRemote) > 0;
  if (!remoteHasData) return outcome; // nothing to back up yet (first write)

  const bypass = override && now <= Number(override.until || 0) ? override : null;

  // Rules-missing rollout fallback: still guard the write, but never plan a
  // backup (the caller must not read/write backup_meta or backups_* docs).
  if (!backupsEnabled) {
    if (!bypass) {
      const guard = evaluateSyncGuard(domain, currentRemote, merged);
      if (guard.blocked) {
        outcome.blocked = guard;
        outcome.willWrite = false;
      }
    }
    return outcome;
  }

  const remoteBytes = snapshotBytes(currentRemote);
  const remoteHash = await backupHash(currentRemote);

  // 1) Safety guard (automatic writes only). A block stores a guard_block
  // backup of remote, leaves the live document untouched and reports the block.
  if (!bypass) {
    const guard = evaluateSyncGuard(domain, currentRemote, merged);
    if (guard.blocked) {
      const plan = planBackupWrite({
        domain,
        snapshot: currentRemote,
        domainManifest: readDomainManifest(manifest, domain),
        now,
        force: true,
        reason: BACKUP_REASONS.GUARD_BLOCK,
        hash: remoteHash,
        bytes: remoteBytes,
        writer,
      });
      outcome.blocked = guard;
      if (plan.create) {
        const backupBytes = snapshotBytes(plan.doc);
        if (backupBytes > BACKUP_DOC_MAX_BYTES) {
          outcome.fatal = { code: 'backup-too-large', bytes: backupBytes };
          return outcome;
        }
        outcome.backupDoc = plan.doc;
        outcome.backupEntry = plan.entry;
        outcome.backupId = plan.entry.id;
        outcome.nextManifest = withDomainManifest(manifest, domain, plan.manifest);
        outcome.prunedIds = plan.prunedIds;
      }
      outcome.willWrite = false; // never write main on a guard block
      return outcome;
    }
  }

  // 2) Pre-write backup of the previous remote, on the 15-minute / daily /
  // forced policy. The live write and the backup commit atomically.
  const forcedReason = bypass && bypass.forceBackup ? bypass.reason : null;
  const plan = planBackupWrite({
    domain,
    snapshot: currentRemote,
    domainManifest: readDomainManifest(manifest, domain),
    now,
    force: Boolean(forcedReason),
    reason: forcedReason || BACKUP_REASONS.PRE_SYNC,
    hash: remoteHash,
    bytes: remoteBytes,
    writer,
  });
  if (plan.create) {
    const backupBytes = snapshotBytes(plan.doc);
    if (backupBytes > BACKUP_DOC_MAX_BYTES) {
      outcome.willWrite = false;
      outcome.fatal = { code: 'backup-too-large', bytes: backupBytes };
      return outcome;
    }
    outcome.backupDoc = plan.doc;
    outcome.backupEntry = plan.entry;
    outcome.backupId = plan.entry.id;
    outcome.nextManifest = withDomainManifest(manifest, domain, plan.manifest);
    outcome.prunedIds = plan.prunedIds;
  }
  return outcome;
}
