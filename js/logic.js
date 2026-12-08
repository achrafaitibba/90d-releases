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
  return db.reviews.get(key) || { date: key, rating: 0, summary: '', completed: false, updatedAt: 0 };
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

// ------------------------------------------------------------------- summary

export function computeSummary(db, key) {
  let done = 0;
  let total = 0;
  for (const hobby of db.hobbies) {
    if (hobby.type === TYPES.OCCASIONAL) continue;
    if (!scheduledOn(hobby, key)) continue;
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
 * Over scheduled hobbies (not occasional, scheduledOn(key)) and that day's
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
    if (!scheduledOn(hobby, key)) continue;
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
    total += 1;
    if (t.done) earned += 1;
  }
  const pct = achievementPercent(earned, total);
  return { earned, total, pct, label: achievementPercentLabel(pct) };
}

/** "5/10 hobbies" breakdown for the summary card. */
export function summaryBreakdown(db, key) {
  const parts = [];
  for (const hobby of db.hobbies) {
    if (hobby.type === TYPES.OCCASIONAL || !scheduledOn(hobby, key)) continue;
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
      if (isDone(db, hobby, cursor)) count += 1;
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
    if (scheduledOn(hobby, cursor)) total += 1;
    cursor = addDays(cursor, 1);
    guard += 1;
  }
  return total;
}

export function hobbyStreaks(db, hobby) {
  const today = todayKey();
  const hasSched = hasSchedule(hobby);
  const calendar = consecutive(db, hobby, {
    isEligible: (d) => (hasSched ? scheduledOn(hobby, d) : true),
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
      if (scheduledOn(hobby, cursor) && isDone(db, hobby, cursor)) challengeDone += 1;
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
  if (!reviewFor(db, today).completed) cursor = addDays(today, -1);
  let count = 0;
  let guard = 0;
  while (cursor >= start && guard < 3700) {
    if (reviewFor(db, cursor).completed) count += 1;
    else break;
    cursor = addDays(cursor, -1);
    guard += 1;
  }
  return count;
}

export function hobbyStats(db, hobby) {
  const today = todayKey();
  let cursor = today;
  if (!isDone(db, hobby, today)) cursor = addDays(today, -1);
  let dayStreak = 0;
  let guard = 0;
  let earliest = earliestLogKey(db, hobby.id) || today;
  while (cursor >= earliest && guard < 3700) {
    if (isDone(db, hobby, cursor)) dayStreak += 1;
    else break;
    cursor = addDays(cursor, -1);
    guard += 1;
  }
  const start = challengeStart(db);
  const weekMonday = addDays(today, -(isoDow(today) - 1));
  const cycleFrom = start || weekMonday;
  let cycleDone = 0;
  cursor = cycleFrom;
  guard = 0;
  while (cursor <= today && guard < 3700) {
    if (isDone(db, hobby, cursor)) cycleDone += 1;
    cursor = addDays(cursor, 1);
    guard += 1;
  }
  let totalDone;
  switch (hobby.type) {
    case TYPES.SUBTASKS: {
      totalDone = 0;
      for (const l of db.logs) if (l.hobbyId === hobby.id && l.subtaskId != null && l.done) totalDone += 1;
      break;
    }
    case TYPES.COMMON_TASKS: {
      totalDone = 0;
      const seen = new Set();
      for (const l of db.logs) {
        if (l.hobbyId !== hobby.id || l.subtaskId == null || !l.done) continue;
        seen.add(l.date);
      }
      totalDone = seen.size;
      break;
    }
    case TYPES.OCCASIONAL: {
      totalDone = db.logs.filter((l) => l.hobbyId === hobby.id && l.done).length;
      break;
    }
    case TYPES.QUANTITY: {
      totalDone = db.logs.filter((l) => l.hobbyId === hobby.id && l.subtaskId == null && l.done).length;
      break;
    }
    default: {
      const seen = new Set();
      for (const l of db.logs) {
        if (l.hobbyId === hobby.id && l.subtaskId == null && l.done) seen.add(l.date);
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
    out.push({ key, fraction: fractionDone(db, hobby, key) });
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

export function dayLogLines(db, key) {
  const lines = [];
  for (const hobby of db.hobbies) {
    const isOccasional = hobby.type === TYPES.OCCASIONAL;
    if (!isOccasional && !scheduledOn(hobby, key)) continue;
    const logs = (db.logsByDay.get(`${hobby.id}|${key}`) || []).filter((l) => l.done);
    const subs = subtasksOf(db, hobby.id);
    const doneIds = doneSubtaskIds(db, hobby.id, key);
    const comment = commentFor(db, hobby.id, key);

    if (hobby.type === TYPES.SUBTASKS) {
      if (!subs.length) continue;
      const done = subs.every((s) => doneIds.has(s.id));
      lines.push({
        hobby,
        done,
        detail: '',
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
        done: chosen.some((id) => doneIds.has(id)),
        detail: names.join(', '),
        subDetail: '',
        comment,
        sessions: 0,
      });
      continue;
    }

    // Occasional hobbies only appear on days they were logged.
    if (isOccasional && !logs.length) continue;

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
