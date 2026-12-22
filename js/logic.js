// Domain logic ported from the Android app: schedule matching, summaries,
// streaks, counters and formatting. Pure functions over the parsed snapshot.

import {
  addDays, diffDays, todayKey, isoDow, shortDateLabel, minutesToLabel, weekdayLabel,
  DAY_NAMES_SHORT, DAY_NAMES, fullDateLabel,
} from './dates.js';

export const TYPES = {
  CHECK_IN: 'CHECK_IN',
  QUANTITY: 'QUANTITY',
  SUBTASKS: 'SUBTASKS',
  COMMON_TASKS: 'COMMON_TASKS',
  OCCASIONAL: 'OCCASIONAL',
};

export const REPEAT = { OFF: 'OFF', MONTHLY: 'MONTHLY', YEARLY: 'YEARLY' };

export const TYPE_LABELS = {
  CHECK_IN: 'Check-in',
  QUANTITY: 'Quantity',
  SUBTASKS: 'Subtasks',
  COMMON_TASKS: 'Common tasks',
  OCCASIONAL: 'Occasional',
};

export const UNIT_LABELS = {
  HOURS: 'h', MINUTES: 'min', KILOMETERS: 'km', PAGES: 'pages',
  REPS: 'reps', TIMES: 'times', KILOGRAMS: 'kg', CUSTOM: 'custom',
};

export const UNIT_ORDER = ['HOURS', 'MINUTES', 'KILOMETERS', 'PAGES', 'REPS', 'TIMES', 'KILOGRAMS', 'CUSTOM'];

export const RATING_LABELS = ['', 'Not great', 'Meh', 'Okay', 'Pretty good', 'Amazing'];

export const HOUR_MS = 3600000;

// Hobby importance weight (Android parity: wire field `weight`): any positive decimal, default 1.
export const WEIGHT_PRESETS = [1, 2, 3, 4, 5];

// ---------------------------------------------------------------- formatting

export function trimNumber(v) {
  if (!Number.isFinite(v)) return '0';
  return v % 1 === 0 ? String(Math.trunc(v)) : String(v);
}

export function amountText(value, unit, customUnit) {
  const v = trimNumber(value);
  switch (unit) {
    case 'HOURS': return `${v} h`;
    case 'MINUTES': return `${v} min`;
    case 'KILOMETERS': return `${v} km`;
    case 'PAGES': return `${v} p`;
    case 'REPS': return `${v} reps`;
    case 'TIMES': return `${v}×`;
    case 'KILOGRAMS': return `${v} kg`;
    case 'CUSTOM': return `${v} ${(customUnit || '').trim()}`.trim();
    default: return v;
  }
}

export function unitLabel(unit, customUnit) {
  if (unit === 'CUSTOM') return (customUnit || '').trim() || 'unit';
  return UNIT_LABELS[unit] || 'unit';
}

export function unitStep(unit) {
  if (unit === 'HOURS') return 0.5;
  if (unit === 'MINUTES') return 5;
  return 1;
}

export function amountsLine(amounts, measurements) {
  return measurements
    .map((m) => (amounts && amounts[m.unit] != null ? amountText(amounts[m.unit], m.unit, m.customUnit) : null))
    .filter(Boolean)
    .join(' · ');
}

/** -1 below target, 0 met, 1 above. */
export function targetStatus(value, target) {
  if (target == null) return 0;
  if (value < target) return -1;
  if (value > target) return 1;
  return 0;
}

export function scheduleLine(hobby) {
  const parts = [];
  const days = hobby.days || [];
  if (days.length) {
    if (days.length === 7) parts.push('Every day');
    else if (days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d))) parts.push('Mon–Fri');
    else parts.push([...days].sort((a, b) => a - b).map((d) => DAY_NAMES_SHORT[d - 1][0]).join(' '));
  }
  const dates = hobby.specificDates || [];
  if (dates.length) {
    const sorted = [...dates].sort();
    if (hobby.specificRepeat === 'MONTHLY') parts.push(`Monthly · ${sorted.map((d) => Number(d.slice(8, 10))).join(', ')}`);
    else if (hobby.specificRepeat === 'YEARLY') parts.push(`Yearly · ${sorted.map(shortDateLabel).join(', ')}`);
    else parts.push(sorted.map(shortDateLabel).join(', '));
  }
  const daysPart = parts.length ? parts.join(' · ') : 'No schedule';
  const timePart = hobby.reminderMinutes != null
    ? ` · ${minutesToLabel(hobby.reminderMinutes)}${hobby.endTimeMinutes != null ? ` – ${minutesToLabel(hobby.endTimeMinutes)}` : ''}`
    : '';
  return daysPart + timePart;
}

// ------------------------------------------------------------------ schedule

export function hasSchedule(hobby) {
  return (hobby.days && hobby.days.length > 0) || (hobby.specificDates && hobby.specificDates.length > 0);
}

export function matchesSpecificDate(hobby, key) {
  const dates = hobby.specificDates || [];
  if (!dates.length) return false;
  if (dates.includes(key)) return true;
  const [y, m, d] = key.split('-').map(Number);
  if (hobby.specificRepeat === 'MONTHLY') {
    return dates.some((s) => Number(s.slice(8, 10)) === d && key >= s);
  }
  if (hobby.specificRepeat === 'YEARLY') {
    return dates.some((s) => Number(s.slice(5, 7)) === m && Number(s.slice(8, 10)) === d && key >= s);
  }
  return false;
}

export function scheduledOn(hobby, key) {
  if (matchesSpecificDate(hobby, key)) return true;
  return (hobby.days || []).includes(isoDow(key));
}

export function showsOn(hobby, key) {
  if (hobby.type === TYPES.OCCASIONAL) return true;
  if (scheduledOn(hobby, key)) return true;
  return hobby.type === TYPES.COMMON_TASKS && hobby.alsoOccasional;
}

/**
 * v17 §1.2 required-ness: a hobby is expected on a date only when it is
 * **scheduled** there (`scheduledOn`) and already existed (`key >= startDate`).
 * Every expected / completion / streak / total computation uses this;
 * `showsOn` stays the display predicate so optional occurrences (an
 * `alsoOccasional` common task on a non-scheduled day, a pre-start day) still
 * render on the day screens and can be logged/canceled without ever counting
 * as missed or inflating the day's expected total.
 *
 * - OCCASIONAL hobbies are never required (v15 §4);
 * - the `alsoOccasional` display fallback is NOT required (v17 §1.2);
 * - pre-start scheduled occurrences are NOT required (v15 §5).
 */
export function requiredOn(hobby, key) {
  if (!hobby) return false;
  // v15 §4: an Occasional hobby is never "required" — its days are optional by
  // definition, so an unlogged day must read “—” in the day log, never
  // “missed”. (showsOn stays true for display/logging.)
  if (hobby.type === TYPES.OCCASIONAL) return false;
  if (hobby.startDate && key < hobby.startDate) return false;
  return scheduledOn(hobby, key);
}

/**
 * v15.1: "this hobby had a scheduled occurrence that day **and it already
 * existed**" — `scheduledOn(hobby, key) && key >= hobby.startDate`.
 *
 * Not the same as `requiredOn`: an OCCASIONAL hobby is never *required* (it is
 * optional by definition, §4), but when it carries `specificDates` those days
 * *are* scheduled occurrences. Streak/reminder/counter maths that ask "did a
 * scheduled occurrence exist that day" must use this instead of `requiredOn`
 * (challenge totals, challenge streaks, the calendar streak eligibility,
 * Android `Schedule.nextOccurrence`); expected/completion/display maths keeps
 * `requiredOn` (v17 §1.2: scheduled + started only — `alsoOccasional`
 * non-scheduled days are optional, not required).
 */
export function scheduleEligible(hobby, key) {
  if (!hobby) return false;
  if (!scheduledOn(hobby, key)) return false;
  return !hobby.startDate || key >= hobby.startDate;
}

export function dayOverride(db, hobbyId, key) {
  return db.overrides.get(`${hobbyId}|${key}`) || null;
}

export function effectiveTimes(db, hobby, key) {
  const o = dayOverride(db, hobby.id, key);
  if (o) {
    return { start: o.startMinutes, end: o.endTimeMinutes, pre: o.preReminderMinutes };
  }
  return { start: hobby.reminderMinutes, end: hobby.endTimeMinutes, pre: hobby.preReminderMinutes };
}

// ---------------------------------------------------- v13 cancellations
// A per-day cancellation record makes a hobby occurrence disappear from all
// day maths (summary, achievements, challenge counter, streaks, hobby stats).
// Custom todos carry their own `canceled` flag instead.

export function cancellationFor(db, hobbyId, date) {
  return db?.cancellations?.get(`${Number(hobbyId)}|${date}`) || null;
}

/** True when this hobby occurrence for `date` has a cancellation record. */
export function isHobbyCanceled(db, hobby, date) {
  if (!hobby || !date) return false;
  return Boolean(cancellationFor(db, hobby.id, date));
}

/** True when a custom daily task is canceled (excluded from statistics). */
export function isTodoCanceled(todo) {
  return Boolean(todo?.canceled);
}

/** Custom (hobby-less) tasks for a date, canceled ones included. */
export function customTodosFor(db, key) {
  return db.todos.filter((t) => t.date === key && t.hobbyId == null);
}

/**
 * A day where every expected item is canceled counts as a skipped/rest day for
 * the global challenge streak: it neither increments the streak nor breaks it.
 *
 * v16 §1.2 canonical rule (Android `fullyCanceledDates` parity): expected items
 * = non-occasional hobbies with `requiredOn(hobby, key)` (v17 §1.2: scheduled
 * and started only — `alsoOccasional` non-scheduled and pre-start occurrences
 * are optional and never keep the day active) + that day's custom todos
 * (`customTodosFor`, canceled ones included). True iff at least one expected
 * item exists and every one of them is canceled.
 */
export function isDayCanceled(db, key) {
  let sawItem = false;
  for (const hobby of db.hobbies) {
    if (hobby.type === TYPES.OCCASIONAL || !requiredOn(hobby, key)) continue;
    sawItem = true;
    if (!isHobbyCanceled(db, hobby, key)) return false;
  }
  for (const todo of customTodosFor(db, key)) {
    sawItem = true;
    if (!isTodoCanceled(todo)) return false;
  }
  return sawItem;
}

// --------------------------------------------------------------- log queries

export function primaryLog(db, hobbyId, key) {
  const entries = db.logsByDay.get(`${hobbyId}|${key}`) || [];
  return entries.find((l) => l.subtaskId == null) || null;
}

export function sessionLogs(db, hobbyId, key) {
  return (db.logsByDay.get(`${hobbyId}|${key}`) || []).filter((l) => l.subtaskId == null);
}

export function subtaskLog(db, hobbyId, subtaskId, key) {
  return (db.logsByDay.get(`${hobbyId}|${key}`) || []).find((l) => l.subtaskId === subtaskId) || null;
}

export function subtasksOf(db, hobbyId) {
  return db.subtasksByHobby.get(hobbyId) || [];
}

export function commentFor(db, hobbyId, key) {
  const entry = db.comments.get(`${hobbyId}|${key}`);
  return entry?.comment || '';
}

export function reviewFor(db, key) {
  // v17 §2: `completedPct` is the frozen importance-weighted percentage saved
  // when the day was marked completed (null = no snapshot yet).
  return db.reviews.get(key) || {
    date: key, rating: 0, summary: '', completed: false, completedPct: null, updatedAt: 0,
  };
}

export function todosFor(db, key) {
  return db.todos.filter((t) => t.date === key);
}

export function doneSubtaskIds(db, hobbyId, key) {
  const ids = new Set();
  for (const l of db.logsByDay.get(`${hobbyId}|${key}`) || []) {
    if (l.subtaskId != null && l.done) ids.add(l.subtaskId);
  }
  return ids;
}

/** Is the hobby "done" for a day (per type), mirroring Streaks.kt isDone. */
export function isDone(db, hobby, key) {
  const logs = db.logsByDay.get(`${hobby.id}|${key}`) || [];
  switch (hobby.type) {
    case TYPES.SUBTASKS: {
      const subs = subtasksOf(db, hobby.id);
      if (!subs.length) return false;
      const done = doneSubtaskIds(db, hobby.id, key);
      return subs.every((s) => done.has(s.id));
    }
    case TYPES.COMMON_TASKS:
      return logs.some((l) => l.subtaskId != null && l.done);
    case TYPES.OCCASIONAL:
      return logs.some((l) => l.done);
    case TYPES.QUANTITY:
      return logs.some((l) => l.subtaskId == null && l.done);
    default:
      return logs.some((l) => l.subtaskId == null && l.done);
  }
}

/** Fraction of the hobby completed on a day, for week bars / calendar cells. */
export function fractionDone(db, hobby, key) {
  if (hobby.type === TYPES.SUBTASKS) {
    const subs = subtasksOf(db, hobby.id);
    if (!subs.length) return 0;
    const done = doneSubtaskIds(db, hobby.id, key);
    return subs.filter((s) => done.has(s.id)).length / subs.length;
  }
  return isDone(db, hobby, key) ? 1 : 0;
}

/**
 * v15 §4: one row of the hobby detail full day list. Pure so the UI only maps
 * it to markup:
 *   { required, done, canceled, loggable, statusText }
 * - required: `requiredOn` and not canceled (affects expected/percentages);
 * - done: `isDone` (a logged/done day, even when optional);
 * - canceled: a cancellation record exists (never loggable);
 * - loggable: the day shows on the schedule, or is before `hobby.startDate`
 *   (the user explicitly wants to log there); canceled days are not loggable;
 * - statusText: 'logged' | 'missed' | 'canceled' | '—'.
 */
export function dayLogStatus(db, hobby, key) {
  if (!hobby) return { required: false, done: false, canceled: false, loggable: false, statusText: '—' };
  const canceled = isHobbyCanceled(db, hobby, key);
  const done = isDone(db, hobby, key);
  const required = !canceled && requiredOn(hobby, key);
  const beforeStart = Boolean(hobby.startDate) && key < hobby.startDate;
  const loggable = !canceled && (beforeStart || showsOn(hobby, key));
  let statusText = '—';
  if (canceled) statusText = 'canceled';
  else if (done) statusText = 'logged';
  else if (required && key < todayKey()) statusText = 'missed';
  return { required, done, canceled, loggable, statusText };
}

// ------------------------------------------------------------------- summary

export function computeSummary(db, key) {
  let done = 0;
  let total = 0;
  for (const hobby of db.hobbies) {
    if (hobby.type === TYPES.OCCASIONAL) continue;
    if (!requiredOn(hobby, key)) continue;
    if (isHobbyCanceled(db, hobby, key)) continue; // v13: cancel = skip, no total
    if (hobby.type === TYPES.SUBTASKS) {
      const subs = subtasksOf(db, hobby.id);
      total += subs.length;
      const doneIds = doneSubtaskIds(db, hobby.id, key);
      done += subs.filter((s) => doneIds.has(s.id)).length;
    } else if (hobby.type === TYPES.COMMON_TASKS) {
      total += 1;
      if (isDone(db, hobby, key)) done += 1;
    } else {
      total += 1;
      if (isDone(db, hobby, key)) done += 1;
    }
  }
  for (const t of todosFor(db, key)) {
    if (t.hobbyId == null) {
      if (isTodoCanceled(t)) continue; // v13: canceled custom tasks are excluded
      total += 1;
      if (t.done) done += 1;
    }
  }
  return { done, total, progress: total ? done / total : 0 };
}

/** Hobby importance: any positive decimal, default 1 (legacy records have no field). */
export function clampHobbyWeight(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

/** The weight of a hobby record, tolerating records parsed before the field existed. */
export function hobbyWeight(hobby) {
  return clampHobbyWeight(hobby ? hobby.weight : undefined);
}

/** Percentage with at most one decimal; 0 when there is nothing to measure. */
export function achievementPercent(earned, total) {
  if (!(total > 0)) return 0;
  const pct = (earned / total) * 100;
  return Math.min(100, Math.max(0, Math.round(pct * 10) / 10));
}

/** "71.4%" / "100%" display form. */
export function achievementPercentLabel(pct) {
  return Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(1)}%`;
}

/** "1" / "2.5" — no trailing zeros. */
export function formatWeight(weight) {
  const n = clampHobbyWeight(weight);
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(4)));
}

/**
 * The single importance-weighted achievement for a day (Android parity).
 *
 * Over required hobbies (not occasional, requiredOn(key)) and that day's
 * custom todos:
 *  - each hobby contributes its positive-decimal `weight` to the total;
 *  - CHECK_IN / QUANTITY earn the whole weight when done;
 *  - SUBTASKS split the weight equally over their subtasks (prayer w=5, 5
 *    subtasks -> 1 each; 4 done = 4/5); a SUBTASKS hobby with no subtasks is
 *    ignored entirely;
 *  - COMMON_TASKS split the weight over the subtasks selected for that day;
 *    finishing every selected subtask earns the whole weight;
 *  - every custom (hobby-less) todo is worth 1.
 */
export function achievementStats(db, key) {
  let earned = 0;
  let total = 0;
  for (const hobby of db.hobbies) {
    if (hobby.type === TYPES.OCCASIONAL) continue;
    if (!requiredOn(hobby, key)) continue;
    if (isHobbyCanceled(db, hobby, key)) continue; // v13: no weight, earned or total
    const weight = hobbyWeight(hobby);
    if (hobby.type === TYPES.SUBTASKS) {
      const subs = subtasksOf(db, hobby.id);
      if (!subs.length) continue;
      total += weight;
      const doneIds = doneSubtaskIds(db, hobby.id, key);
      const done = subs.filter((s) => doneIds.has(s.id)).length;
      earned += (done / subs.length) * weight;
    } else if (hobby.type === TYPES.COMMON_TASKS) {
      total += weight;
      const subs = subtasksOf(db, hobby.id);
      const selected = [...(db.selections.get(`${hobby.id}|${key}`) || [])]
        .filter((id) => subs.some((s) => s.id === id));
      if (selected.length) {
        const doneIds = doneSubtaskIds(db, hobby.id, key);
        const done = selected.filter((id) => doneIds.has(id)).length;
        earned += (done / selected.length) * weight;
      }
    } else {
      total += weight;
      if (isDone(db, hobby, key)) earned += weight;
    }
  }
  for (const t of todosFor(db, key)) {
    if (t.hobbyId != null) continue; // custom tasks only
    if (isTodoCanceled(t)) continue; // v13: canceled tasks contribute nothing
    total += 1;
    if (t.done) earned += 1;
  }
  const pct = achievementPercent(earned, total);
  return { earned, total, pct, label: achievementPercentLabel(pct) };
}

// ------------------------------------------------- v17 persistent completion

/**
 * A valid saved completion snapshot: a finite number (or numeric string) in
 * `0..100`, else null. Mirrors the wire/parse normalisation (`completedPct` is
 * only meaningful when the review is completed).
 */
export function validCompletedPct(value) {
  if (value == null || value === '' || typeof value === 'boolean') return null;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
}

/**
 * v17 §2.1/§2.4: the single completion view for a date. `live` is always the
 * current importance-weighted achievement; `savedPct` is the frozen percentage
 * stored when "Day completed" was checked (null when uncompleted or absent).
 * `pct`/`label` are what the big label and bar show (`savedPct ?? live.pct`),
 * `liveLabel` the small live figure, `progress` = `pct / 100` (0..1).
 * `isComplete` is the saved-aware glow predicate: a saved snapshot decides on
 * its own value (`>= 100`); without one, fall back to the V14 live rule
 * (at least one weighted item and exactly 100%).
 */
export function completionState(db, key) {
  const live = achievementStats(db, key);
  const review = reviewFor(db, key);
  const savedPct = review.completed ? validCompletedPct(review.completedPct) : null;
  const pct = savedPct != null ? savedPct : live.pct;
  return {
    live,
    savedPct,
    pct,
    label: achievementPercentLabel(pct),
    liveLabel: achievementPercentLabel(live.pct),
    progress: pct / 100,
    isSaved: savedPct != null,
    isComplete: savedPct != null ? savedPct >= 100 : (live.total > 0 && live.pct === 100),
  };
}

/**
 * v17 §2.1 #7 pure backfill planner: every review that is `completed` but has
 * no valid `completedPct` snapshot gets the current live percentage
 * (`round1(live.pct)`, even 0). Mutates the review records in place and returns
 * how many changed; no timestamps (the store bumps `updatedAt` and publishes).
 * Uncompleted reviews are never touched and a second run is a no-op.
 */
export function backfillCompletedPcts(db) {
  let changed = 0;
  for (const review of db.reviews.values()) {
    if (!review || !review.completed || !review.date) continue;
    if (validCompletedPct(review.completedPct) != null) continue;
    review.completedPct = achievementStats(db, review.date).pct;
    changed += 1;
  }
  return changed;
}

/**
 * A day "glows" on the calendar when it is complete (v14 feature E, refined by
 * v17 §2.1 #6): with a saved `completedPct` snapshot, only a saved 100% glows
 * (the frozen percentage earns the glow regardless of later data changes);
 * without one, the live rule applies — importance-weighted achievement exactly
 * 100% with at least one weighted item. Rating is deliberately NOT used.
 */
export function isDayComplete(db, key) {
  return completionState(db, key).isComplete;
}

/** "5/10 hobbies" breakdown for the summary card. */
export function summaryBreakdown(db, key) {
  const parts = [];
  for (const hobby of db.hobbies) {
    if (hobby.type === TYPES.OCCASIONAL || !requiredOn(hobby, key)) continue;
    if (isHobbyCanceled(db, hobby, key)) continue;
    if (hobby.type === TYPES.SUBTASKS) {
      const subs = subtasksOf(db, hobby.id);
      if (!subs.length) continue;
      const doneIds = doneSubtaskIds(db, hobby.id, key);
      parts.push(`${hobby.name} ${subs.filter((s) => doneIds.has(s.id)).length}/${subs.length}`);
    } else if (isDone(db, hobby, key)) {
      parts.push(hobby.name);
    }
    if (parts.length >= 3) break;
  }
  return parts.join(' · ');
}

// ------------------------------------------------------------------- streaks

function earliestLogKey(db, hobbyId) {
  let earliest = null;
  for (const l of db.logs) {
    if (l.hobbyId !== hobbyId) continue;
    if (!earliest || l.date < earliest) earliest = l.date;
  }
  return earliest;
}

function consecutive(db, hobby, { isEligible, floor, fromKey }) {
  let cursor = fromKey;
  const today = todayKey();
  if (isEligible(today) && !isDone(db, hobby, today)) cursor = addDays(today, -1);
  let count = 0;
  let guard = 0;
  while (cursor >= floor && guard < 3700) {
    if (isEligible(cursor)) {
      if (isHobbyCanceled(db, hobby, cursor)) {
        // v13: a canceled occurrence is skipped, never counted nor missed.
      } else if (isDone(db, hobby, cursor)) count += 1;
      else break;
    }
    cursor = addDays(cursor, -1);
    guard += 1;
  }
  return count;
}

export function challengeStart(db) {
  return db.challengeStart || null;
}

export function challengeTotalUpTo(db, hobby, key) {
  const start = challengeStart(db);
  if (!start || start > key) return 0;
  if (!hasSchedule(hobby)) return 0;
  let total = 0;
  let cursor = start;
  let guard = 0;
  while (cursor <= key && guard < 3700) {
    if (scheduleEligible(hobby, cursor) && !isHobbyCanceled(db, hobby, cursor)) total += 1;
    cursor = addDays(cursor, 1);
    guard += 1;
  }
  return total;
}

export function hobbyStreaks(db, hobby) {
  const today = todayKey();
  const hasSched = hasSchedule(hobby);
  const calendar = consecutive(db, hobby, {
    // v15.1: a scheduled occurrence that already existed counts for the
    // calendar streak — OCCASIONAL hobbies with `specificDates` included.
    isEligible: (d) => (hasSched ? scheduleEligible(hobby, d) : true),
    floor: earliestLogKey(db, hobby.id) || today,
    fromKey: today,
  });
  const start = challengeStart(db);
  let challengeDone = 0;
  let challengeTotal = 0;
  if (start && start <= today && hasSched) {
    challengeTotal = challengeTotalUpTo(db, hobby, today);
    let cursor = start;
    let guard = 0;
    while (cursor <= today && guard < 3700) {
      if (scheduleEligible(hobby, cursor) && !isHobbyCanceled(db, hobby, cursor) && isDone(db, hobby, cursor)) challengeDone += 1;
      cursor = addDays(cursor, 1);
      guard += 1;
    }
  }
  let countDone = 0;
  if (start && start <= today && hasSched) {
    countDone = challengeDone;
  }
  return {
    calendar,
    challengeDone,
    challengeTotal,
    countDone,
    countExpected: challengeTotal,
  };
}

/** Global day streak from day "completed" flags. */
export function globalDayStreak(db) {
  const start = challengeStart(db);
  if (!start) return 0;
  const today = todayKey();
  let cursor = today;
  // A fully canceled day is skipped rather than treated as unfinished, so it
  // does not move the cursor back the way an uncompleted today does.
  if (!reviewFor(db, today).completed && !isDayCanceled(db, today)) cursor = addDays(today, -1);
  let count = 0;
  let guard = 0;
  while (cursor >= start && guard < 3700) {
    if (isDayCanceled(db, cursor)) {
      // skipped/rest day: neither counted nor a streak breaker
    } else if (reviewFor(db, cursor).completed) count += 1;
    else break;
    cursor = addDays(cursor, -1);
    guard += 1;
  }
  return count;
}

/** max(challengeStart, startDate) — the v15 floor for hobby counters. */
function hobbyFloor(db, hobby, fallbackKey) {
  const keys = [challengeStart(db), hobby?.startDate, fallbackKey].filter(Boolean);
  return keys.length ? keys.reduce((max, key) => (key > max ? key : max)) : '';
}

export function hobbyStats(db, hobby) {
  const today = todayKey();
  // v16 §1.2 #4: rest days are not misses. Same eligibility/rollback rule as
  // `consecutive`: only scheduled occurrences count, today is skipped only when
  // it is itself an eligible occurrence, and non-eligible days are stepped over
  // without breaking the streak.
  const hasSched = hasSchedule(hobby);
  const isEligible = (d) => (hasSched ? scheduleEligible(hobby, d) : true);
  let cursor = today;
  if (isEligible(today) && !isDone(db, hobby, today)) cursor = addDays(today, -1);
  let dayStreak = 0;
  let guard = 0;
  // v15 §5: the streak never reaches back before the hobby existed (or before
  // the challenge started); v16 keeps the earliest-log floor too.
  const streakFloor = hobbyFloor(db, hobby, earliestLogKey(db, hobby.id) || today);
  while (cursor >= streakFloor && guard < 3700) {
    if (isEligible(cursor)) {
      if (isHobbyCanceled(db, hobby, cursor)) {
        // skipped day (canceled occurrence) — neither counted nor breaking
      } else if (isDone(db, hobby, cursor)) dayStreak += 1;
      else break;
    }
    cursor = addDays(cursor, -1);
    guard += 1;
  }
  const start = challengeStart(db);
  const weekMonday = addDays(today, -(isoDow(today) - 1));
  // v15 §5: the cycle starts at max(challengeStart/week start, startDate).
  const cycleFloor = hobbyFloor(db, hobby, start || weekMonday);
  const cycleFrom = (start || weekMonday) > cycleFloor ? (start || weekMonday) : cycleFloor;
  let cycleDone = 0;
  cursor = cycleFrom;
  guard = 0;
  while (cursor <= today && guard < 3700) {
    if (!isHobbyCanceled(db, hobby, cursor) && isDone(db, hobby, cursor)) cycleDone += 1;
    cursor = addDays(cursor, 1);
    guard += 1;
  }
  let totalDone;
  switch (hobby.type) {
    case TYPES.SUBTASKS: {
      totalDone = 0;
      for (const l of db.logs) {
        if (l.hobbyId !== hobby.id || l.subtaskId == null || !l.done) continue;
        if (isHobbyCanceled(db, hobby, l.date)) continue;
        totalDone += 1;
      }
      break;
    }
    case TYPES.COMMON_TASKS: {
      totalDone = 0;
      const seen = new Set();
      for (const l of db.logs) {
        if (l.hobbyId !== hobby.id || l.subtaskId == null || !l.done) continue;
        if (isHobbyCanceled(db, hobby, l.date)) continue;
        seen.add(l.date);
      }
      totalDone = seen.size;
      break;
    }
    case TYPES.OCCASIONAL: {
      totalDone = db.logs.filter((l) => l.hobbyId === hobby.id && l.done && !isHobbyCanceled(db, hobby, l.date)).length;
      break;
    }
    case TYPES.QUANTITY: {
      totalDone = db.logs.filter((l) => l.hobbyId === hobby.id && l.subtaskId == null && l.done && !isHobbyCanceled(db, hobby, l.date)).length;
      break;
    }
    default: {
      const seen = new Set();
      for (const l of db.logs) {
        if (l.hobbyId === hobby.id && l.subtaskId == null && l.done && !isHobbyCanceled(db, hobby, l.date)) seen.add(l.date);
      }
      totalDone = seen.size;
    }
  }
  return { dayStreak, cycleDone, totalDone, cycleFrom, isSinceStart: Boolean(start) };
}

export function recentFractions(db, hobby, count = 7) {
  const out = [];
  const today = todayKey();
  for (let i = count - 1; i >= 0; i -= 1) {
    const key = addDays(today, -i);
    const canceled = isHobbyCanceled(db, hobby, key);
    // A canceled occurrence contributes nothing to the day's stats.
    out.push({ key, fraction: canceled ? 0 : fractionDone(db, hobby, key), canceled });
  }
  return out;
}

/** Weekday labels for the trailing-7 bar chart (actual weekdays, not fixed M–S). */
export function recentLabels(count = 7) {
  const out = [];
  const today = todayKey();
  for (let i = count - 1; i >= 0; i -= 1) {
    const key = addDays(today, -i);
    out.push({ key, label: weekdayLabel(isoDow(key)) });
  }
  return out;
}

// -------------------------------------------------------- calendar day detail

/**
 * Activity / day-detail lines for a date.
 *
 * v17 §1.3 inclusion rule (Android `ActivityRules.include` parity): a hobby row
 * is listed when
 *  - it is **required** on that date (`requiredOn` — scheduled and started):
 *    always listed, even when not done (✓/✗, as before);
 *  - it has at least one **done** log on that date, regardless of schedule
 *    (completed optional non-scheduled `alsoOccasional` occurrence, completed
 *    pre-start occurrence, partially completed SUBTASKS, …);
 *  - it is **canceled** on that date — only when the caller opts into canceled
 *    rows (`includeCanceled: true`).
 * Optional (non-required) occurrences with no done logs and not canceled are
 * not listed, and OCCASIONAL hobbies only appear on days they were logged
 * (`requiredOn` is always false for them).
 *
 * v16 §1.3: `{ includeCanceled = true }` emits a display-only row for every
 * canceled occurrence (in hobby order):
 *   `{ hobby, canceled: true, cancelComment, done: false, detail: '',
 *      subDetail: '', comment, sessions: 0 }`
 * Active rows carry `canceled: false`. The default (`false`) keeps the V13
 * behavior (canceled occurrences are omitted entirely).
 */
export function dayLogLines(db, key, { includeCanceled = false } = {}) {
  const lines = [];
  for (const hobby of db.hobbies) {
    // v13: canceled occurrences are excluded from activity lines; v16 §1.3:
    // optionally emit them as display-only canceled rows instead. v17 §1.3:
    // the canceled branch comes first so a canceled optional occurrence is
    // still visible when the caller opts in.
    if (isHobbyCanceled(db, hobby, key)) {
      if (includeCanceled) {
        lines.push({
          hobby,
          canceled: true,
          cancelComment: cancellationFor(db, hobby.id, key)?.comment || '',
          done: false,
          detail: '',
          subDetail: '',
          comment: commentFor(db, hobby.id, key),
          sessions: 0,
        });
      }
      continue;
    }
    const logs = (db.logsByDay.get(`${hobby.id}|${key}`) || []).filter((l) => l.done);
    // v17 §1.3: required rows are always listed; non-required rows (optional
    // `alsoOccasional` / pre-start / OCCASIONAL) only when they have a done log.
    if (!requiredOn(hobby, key) && !logs.length) continue;
    const subs = subtasksOf(db, hobby.id);
    const doneIds = doneSubtaskIds(db, hobby.id, key);
    const comment = commentFor(db, hobby.id, key);

    if (hobby.type === TYPES.SUBTASKS) {
      if (!subs.length) continue;
      const done = subs.every((s) => doneIds.has(s.id));
      lines.push({
        hobby,
        canceled: false,
        done,
        detail: '',
        // v14 F: ordered {name, done} list rendered as separate LTR items so
        // RTL/Arabic names can never reorder the ✓/✗ marks.
        subtasks: subs.map((s) => ({ name: s.name, done: doneIds.has(s.id) })),
        // Kept for compatibility; the day view renders `subtasks` when present.
        subDetail: subs.map((s) => `${doneIds.has(s.id) ? '✓' : '✗'} ${s.name}`).join('  '),
        comment,
        sessions: 0,
      });
      continue;
    }

    if (hobby.type === TYPES.COMMON_TASKS) {
      const chosen = [...(db.selections.get(`${hobby.id}|${key}`) || [])];
      const names = chosen.map((id) => (subs.find((s) => s.id === id) || {}).name || '').filter(Boolean);
      lines.push({
        hobby,
        canceled: false,
        done: chosen.some((id) => doneIds.has(id)),
        detail: names.join(', '),
        subDetail: '',
        comment,
        sessions: 0,
      });
      continue;
    }

    // (OCCASIONAL hobbies are covered by the `requiredOn` guard above: they are
    // never required, so they only reach here when they have a done log.)

    const sessions = logs.length;
    const done = sessions > 0;
    let detail = '';
    if (hobby.type === TYPES.QUANTITY) {
      const totals = {};
      for (const l of logs) {
        for (const [unit, value] of Object.entries(l.amounts || {})) totals[unit] = (totals[unit] || 0) + value;
      }
      detail = amountsLine(totals, hobby.measurements);
    }
    lines.push({
      hobby,
      canceled: false,
      done,
      detail,
      subDetail: '',
      comment,
      sessions,
      prefix: sessions > 1 ? `× ${sessions}` : '',
    });
  }
  return lines;
}

// ------------------------------------------------- v16 alarms / reminders
//
// Web has no notification engine (the phone is the alarm engine), so these are
// pure, read-only helpers shared by the "Alarms today" dialog and the Node
// tests. They mirror the Android `alarmsFor` / `DayBefore` / `SubtaskAlarms`
// rules (docs/FEATURES_V16.md §2.3, §3.4).

const TODO_ICON = '📋';

/** A valid clock minute 0..1439, or null (null/''/out-of-range/boolean). */
function clockMinute(value) {
  if (value == null || value === '' || typeof value === 'boolean') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n < 1440 ? Math.trunc(n) : null;
}

/** v16 §2.1: a valid `dayBeforeDays` (1..7) or null when off/invalid. */
function dayBeforeDaysValue(value) {
  if (typeof value === 'boolean' || value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const days = Math.trunc(n);
  return days >= 1 && days <= 7 ? days : null;
}

function preAlertDetail(pre) {
  const p = Math.max(0, Math.trunc(Number(pre) || 0));
  return p > 0 ? `pre-alert ${p} min before` : 'at start';
}

/**
 * v16 §3.1: the timed subtask alarms of a hobby, in `(position, id)` order.
 * Scope is `SUBTASKS` hobbies only (COMMON_TASKS keeps its single reminder);
 * rows without a valid `alarmTimeMinutes` are plain checklist rows.
 * Returns `[{ subtaskId, name, timeMinutes }]`.
 */
export function subtaskAlarms(hobby, subtasks) {
  if (!hobby || hobby.type !== TYPES.SUBTASKS) return [];
  return (Array.isArray(subtasks) ? [...subtasks] : [])
    .map((subtask) => ({ subtask, timeMinutes: clockMinute(subtask?.alarmTimeMinutes) }))
    .filter((entry) => entry.timeMinutes != null)
    .sort((a, b) => ((Number(a.subtask.position) || 0) - (Number(b.subtask.position) || 0))
      || ((Number(a.subtask.id) || 0) - (Number(b.subtask.id) || 0)))
    .map((entry) => ({
      subtaskId: entry.subtask.id,
      name: entry.subtask.name || '',
      timeMinutes: entry.timeMinutes,
    }));
}

/**
 * v16 §3.2 legacy migration plan: a SUBTASKS hobby with a single
 * `reminderMinutes`, at least one subtask and **no** timed subtask moves that
 * time to the first subtask by `(position, id)` and clears the hobby-level
 * reminder/end time. Everything else is unchanged (null).
 * Returns `{ moveToSubtaskId, timeMinutes, clearHobbyReminder: true }` or null.
 * Matches Android `SubtaskAlarms.legacyPlan`.
 */
export function legacySubtaskAlarmPlan(hobby, subtasks) {
  if (!hobby || hobby.type !== TYPES.SUBTASKS) return null;
  const time = clockMinute(hobby.reminderMinutes);
  if (time == null) return null;
  const list = Array.isArray(subtasks) ? subtasks : [];
  if (!list.length) return null;
  if (list.some((s) => clockMinute(s?.alarmTimeMinutes) != null)) return null;
  const first = [...list].sort((a, b) => ((Number(a.position) || 0) - (Number(b.position) || 0))
    || ((Number(a.id) || 0) - (Number(b.id) || 0)))[0];
  return { moveToSubtaskId: first.id, timeMinutes: time, clearHobbyReminder: true };
}

/**
 * v16 §2.1/§3.4 day-before row detail, e.g. `"Day-before · tomorrow 07:30"` /
 * `"Day-before · in 2 days"` (the target's start time is appended when known).
 */
export function dayBeforeDetail(days, targetTimeMinutes = null) {
  const n = Math.trunc(Number(days));
  const time = clockMinute(targetTimeMinutes);
  const at = time != null ? ` ${minutesToLabel(time)}` : '';
  if (n === 1) return `Day-before · tomorrow${at}`;
  return `Day-before · in ${n} days${at}`;
}

/** Target-occurrence start time used in a day-before row's detail. */
function targetStartMinutes(db, hobby, targetKey) {
  // SUBTASKS with timed subtasks: the earliest timed subtask stands in for the
  // target's start time (the hobby-level time/overrides are ignored).
  if (hobby.type === TYPES.SUBTASKS) {
    const timed = subtaskAlarms(hobby, subtasksOf(db, hobby.id));
    if (timed.length) return timed[0].timeMinutes;
  }
  return effectiveTimes(db, hobby, targetKey).start;
}

/**
 * v16 §2.3/§3.4 pure "Alarms today" list for a date (read-only on web).
 *
 * Rows: `{ kind, id, title, icon, timeMinutes, detail }`, sorted by
 * `(timeMinutes, kind, id)`. Kinds:
 *  - `hobby`: a hobby occurrence on `key` with a hobby-level reminder time
 *    (`effectiveTimes(db, hobby, key)` — per-day override wins). SUBTASKS
 *    hobbies with timed subtasks emit `subtask` rows instead (no hobby row);
 *    SUBTASKS with no timed subtask keep the legacy single-reminder fallback.
 *  - `subtask`: one row per timed subtask of a SUBTASKS occurrence
 *    (title `"<icon> <hobby> · <subtask>"`, detail `"Subtask alarm"`).
 *  - `todo`: a custom (hobby-less) task on `key`, not done/canceled, with a time.
 *  - `hobby_day_before`: day-before reminder firing on `key` for a hobby whose
 *    target `key + dayBeforeDays` is `scheduleEligible` and not canceled.
 *  - `todo_day_before`: day-before reminder firing on `key` for a custom todo
 *    whose `date` is `key + dayBeforeDays` (not done/canceled).
 * Occurrences are `scheduleEligible` days (before-`startDate` and non-scheduled
 * days excluded; OCCASIONAL only on its specific dates); canceled occurrences
 * and canceled/done tasks are skipped. Rows are listed regardless of
 * `alarmEnabled` (device-local; Android shows them as "Reminder only").
 */
export function alarmsOn(db, key) {
  const rows = [];
  for (const hobby of db.hobbies) {
    const icon = hobby.icon || '🎯';
    // --- occurrence rows on `key`
    if (scheduleEligible(hobby, key) && !isHobbyCanceled(db, hobby, key)) {
      if (hobby.type === TYPES.SUBTASKS) {
        const timed = subtaskAlarms(hobby, subtasksOf(db, hobby.id));
        if (timed.length) {
          for (const entry of timed) {
            rows.push({
              kind: 'subtask',
              id: entry.subtaskId,
              title: `${icon} ${hobby.name} · ${entry.name}`,
              icon,
              timeMinutes: entry.timeMinutes,
              detail: 'Subtask alarm',
            });
          }
        } else {
          const times = effectiveTimes(db, hobby, key);
          if (times.start != null) {
            rows.push({
              kind: 'hobby',
              id: hobby.id,
              title: hobby.name,
              icon,
              timeMinutes: times.start,
              detail: preAlertDetail(times.pre),
            });
          }
        }
      } else {
        const times = effectiveTimes(db, hobby, key);
        if (times.start != null) {
          rows.push({
            kind: 'hobby',
            id: hobby.id,
            title: hobby.name,
            icon,
            timeMinutes: times.start,
            detail: preAlertDetail(times.pre),
          });
        }
      }
    }
    // --- day-before row firing on `key` (target = key + days)
    const days = dayBeforeDaysValue(hobby.dayBeforeDays);
    const fireAt = clockMinute(hobby.dayBeforeTimeMinutes);
    if (days != null && fireAt != null) {
      const target = addDays(key, days);
      if (scheduleEligible(hobby, target) && !isHobbyCanceled(db, hobby, target)) {
        rows.push({
          kind: 'hobby_day_before',
          id: hobby.id,
          title: hobby.name,
          icon,
          timeMinutes: fireAt,
          detail: dayBeforeDetail(days, targetStartMinutes(db, hobby, target)),
        });
      }
    }
  }
  // --- custom todos on `key` (active + timed)
  for (const todo of customTodosFor(db, key)) {
    if (todo.done || todo.canceled) continue;
    const time = clockMinute(todo.timeMinutes);
    if (time == null) continue;
    rows.push({
      kind: 'todo',
      id: todo.id,
      title: todo.title,
      icon: TODO_ICON,
      timeMinutes: time,
      detail: preAlertDetail(todo.preReminderMinutes),
    });
  }
  // --- custom todo day-before rows firing on `key` (todo.date = key + days)
  for (const todo of db.todos) {
    if (todo.hobbyId != null || todo.done || todo.canceled || !todo.date) continue;
    const days = dayBeforeDaysValue(todo.dayBeforeDays);
    const fireAt = clockMinute(todo.dayBeforeTimeMinutes);
    if (days == null || fireAt == null) continue;
    if (addDays(key, days) !== todo.date) continue;
    rows.push({
      kind: 'todo_day_before',
      id: todo.id,
      title: todo.title,
      icon: TODO_ICON,
      timeMinutes: fireAt,
      detail: dayBeforeDetail(days, clockMinute(todo.timeMinutes)),
    });
  }
  rows.sort((a, b) => (a.timeMinutes - b.timeMinutes)
    || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0)
    || (Number(a.id) - Number(b.id)));
  return rows;
}


// ------------------------------------------------------------------ targets
// Numeric goals (weight, savings, gold, charity, expenses). Pure so both the UI
// and the Node tests share the exact same maths (docs/FEATURES_V13.md §6).

/** Clamped 0..1 progress plus done state for one target record. */
export function targetProgress(target) {
  const direction = target?.direction === 'DOWN' ? 'DOWN' : 'UP';
  const value = Number(target?.value) || 0;
  const baseline = Number(target?.baseline) || 0;
  // v15 §7: a target without a numeric goal (null) just tracks its value.
  if (target?.target == null) {
    return {
      hasTarget: false, direction, target: null, value, baseline,
      done: false, ratio: 0, pct: 0,
    };
  }
  const goal = Number(target.target) || 0;
  const done = direction === 'UP' ? value >= goal : value <= goal;
  // The bar measures only the distance travelled from the starting value to the
  // goal (0% while current == start, 100% when the goal is reached), for both
  // directions. The goal itself is the user's absolute value (e.g. 80 kg), not 0.
  const span = goal - baseline;
  const ratio = span !== 0 ? (value - baseline) / span : (done ? 1 : 0);
  const clamped = Math.min(1, Math.max(0, ratio));
  const pct = Math.round(clamped * 1000) / 10;
  return { hasTarget: true, direction, target: goal, value, baseline, done, ratio: clamped, pct };
}

/** "1 250" / "82.4" / "-3" — grouped, at most two decimals, no trailing zeros. */
export function targetNumberText(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '0';
  const rounded = Math.round(n * 100) / 100;
  const sign = rounded < 0 ? '-' : '';
  const [intPart, fracPart] = String(Math.abs(rounded)).split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return fracPart ? `${sign}${grouped}.${fracPart}` : `${sign}${grouped}`;
}

/** "1 250 / 5 000 MAD" (unit omitted when blank). */
export function targetValueText(target) {
  const unit = String(target?.unit || '').trim();
  // v15: no numeric goal -> just the tracked total ("1 250 MAD").
  const text = target?.target == null
    ? targetNumberText(target?.value)
    : `${targetNumberText(target?.value)} / ${targetNumberText(target?.target)}`;
  return unit ? `${text} ${unit}` : text;
}
