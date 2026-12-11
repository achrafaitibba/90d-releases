// Free-hour maths for the "when can this fit?" hint in the time editors
// (v14, docs/FEATURES_V14.md §3). Pure functions shared by the custom-task
// editor and the per-day hobby time dialog, so the two dialogs can never drift
// apart; unit-tested in Node (web/.test/v14.test.mjs).
//
//   dayTimeItems(db, date)        -> [{ label, start, end }]  (minutes, or null)
//   freeHourSlots(items, { start, end, label })
//                                 -> { free: [{start,end}], startsOnly, occupied }
//
// Convention (same as the rest of the client): minute-of-day 0..1439, an item
// with start+end where end > start occupies [start, end); anything else is a
// "starts at" marker and never blocks a range. The draft being edited is passed
// separately and counted exactly like an item.

import { minutesToLabel } from './dates.js';
import {
  TYPES, customTodosFor, effectiveTimes, isHobbyCanceled, isTodoCanceled, scheduledOn,
} from './logic.js';

export const DAY_MINUTES = 24 * 60;

const clampMinute = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > DAY_MINUTES) return null;
  return Math.floor(n);
};

function normaliseItem(item) {
  const start = clampMinute(item?.start);
  const end = clampMinute(item?.end);
  return { label: String(item?.label ?? '').trim(), start, end };
}

/**
 * Timed items for one date, in snapshot order:
 *  - hobbies scheduled that day with their effective times (day override wins),
 *    cancelled occurrences skipped (they are rest days);
 *  - custom (hobby-less) tasks for that date, cancelled ones skipped (a canceled
 *    task is excluded from every calculation on that day, v13 rule).
 * Options: `excludeHobbyId` drops one hobby occurrence (the one being edited in
 * the day-time dialog, which passes the draft separately).
 */
export function dayTimeItems(db, date, { excludeHobbyId = null } = {}) {
  const items = [];
  for (const hobby of db.hobbies || []) {
    if (hobby.type === TYPES.OCCASIONAL) continue;
    if (excludeHobbyId != null && Number(hobby.id) === Number(excludeHobbyId)) continue;
    if (!scheduledOn(hobby, date)) continue;
    if (isHobbyCanceled(db, hobby, date)) continue;
    const times = effectiveTimes(db, hobby, date);
    items.push({
      label: hobby.name,
      start: times.start,
      end: times.end,
      kind: 'hobby',
      hobbyId: hobby.id,
    });
  }
  for (const todo of customTodosFor(db, date)) {
    if (isTodoCanceled(todo)) continue; // v13: canceled tasks count nowhere that day
    items.push({
      label: todo.title,
      start: todo.timeMinutes,
      end: todo.endTimeMinutes,
      kind: 'task',
      todoId: todo.id,
    });
  }
  return items;
}

/** Merge overlapping/touching [start, end) intervals (sorted, no duplicates). */
export function mergeIntervals(intervals) {
  const sorted = (Array.isArray(intervals) ? intervals : [])
    .map((interval) => ({ start: Number(interval.start), end: Number(interval.end) }))
    .filter((interval) => Number.isFinite(interval.start) && Number.isFinite(interval.end) && interval.end > interval.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [];
  for (const interval of sorted) {
    const last = merged[merged.length - 1];
    if (last && interval.start <= last.end) last.end = Math.max(last.end, interval.end);
    else merged.push({ ...interval });
  }
  return merged;
}

/**
 * Complement of the occupied ranges inside 00:00–24:00, plus the start-only
 * markers. `draft` is `{ start, end, label }` of the form being edited: with a
 * real range it is merged into the occupied ranges (so the free slot disappears
 * while editing), with only a start it appears under `startsOnly`.
 */
export function freeHourSlots(items, draft = null) {
  const startsOnly = [];
  const occupied = [];
  for (const raw of Array.isArray(items) ? items : []) {
    const item = normaliseItem(raw);
    if (item.start == null) continue;
    if (item.end != null && item.end > item.start) {
      occupied.push({ start: item.start, end: Math.min(item.end, DAY_MINUTES), label: item.label });
    } else {
      startsOnly.push({ label: item.label, start: item.start });
    }
  }
  if (draft && clampMinute(draft.start) != null) {
    const start = clampMinute(draft.start);
    const end = clampMinute(draft.end);
    const label = String(draft.label ?? '').trim() || 'This edit';
    if (end != null && end > start) occupied.push({ start, end: Math.min(end, DAY_MINUTES), label });
    else startsOnly.push({ label, start });
  }

  const busy = mergeIntervals(occupied);
  const free = [];
  let cursor = 0;
  for (const interval of busy) {
    if (interval.start > cursor) free.push({ start: cursor, end: interval.start });
    cursor = Math.max(cursor, interval.end);
  }
  if (cursor < DAY_MINUTES) free.push({ start: cursor, end: DAY_MINUTES });

  occupied.sort((a, b) => a.start - b.start || a.end - b.end);
  startsOnly.sort((a, b) => a.start - b.start || a.label.localeCompare(b.label));
  return { free, startsOnly, occupied };
}

/** Range label with a compact en dash and 24:00 for the end of the day. */
export function rangeLabel(range) {
  return `${minutesToLabel(range.start)} – ${minutesToLabel(range.end)}`;
}

/**
 * `Free hours: 06:00 – 07:30 · 09:00 – 12:00 · …` (compact; at most `maxRanges`
 * ranges shown before an ellipsis) or `Free all day` when nothing is occupied.
 */
export function formatFreeHours(slots, { maxRanges = 6 } = {}) {
  const free = Array.isArray(slots?.free) ? slots.free : [];
  if (!free.length) return 'No free time left';
  const fullDay = free.length === 1 && free[0].start === 0 && free[0].end === DAY_MINUTES;
  if (fullDay) return 'Free all day';
  const shown = free.slice(0, Math.max(1, Number(maxRanges) || 6)).map(rangeLabel);
  if (free.length > shown.length) shown.push('…');
  return `Free hours: ${shown.join(' · ')}`;
}

/**
 * `Starts at 07:30: Gym · Al-Baji` lines, grouping items that share a start
 * time; empty array when nothing starts without an end time.
 */
export function formatStartsOnly(startsOnly) {
  const groups = new Map();
  for (const item of Array.isArray(startsOnly) ? startsOnly : []) {
    if (item?.start == null) continue;
    if (!groups.has(item.start)) groups.set(item.start, []);
    const label = String(item.label ?? '').trim();
    if (label) groups.get(item.start).push(label);
  }
  return [...groups.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([start, labels]) => `Starts at ${minutesToLabel(start)}: ${labels.join(' · ')}`);
}

/** Convenience: both lines for a slots result (empty strings omitted). */
export function freeHoursLines(slots) {
  return [formatFreeHours(slots), ...formatStartsOnly(slots?.startsOnly)].filter(Boolean);
}
