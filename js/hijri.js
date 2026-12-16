// Hijri (Islamic) calendar math — tabular/civil calendar on Julian Day Numbers.
//
// The web platform calendar (`Intl` "islamic") and the Android
// `HijrahChronology` disagree, so both clients implement this shared integer
// calendar themselves (docs/FEATURES_V15.md §1). V15.2 override model: user
// edits are **first days of a Hijri month** — `hijriAdjustments` maps
// "YYYY-MM" (Hijri year-month) to the Gregorian "YYYY-MM-DD" that is day 1 of
// that month. Every later month inherits the shift until the next override.
//
//   effectiveStartJdn(hy,hm) = hijriMonthStartJdn(hy,hm) + delta(k*)
//     k*    = latest override key <= "hy-hm" (lexicographic)
//     delta = jdn(override[k*]) - hijriMonthStartJdn(k*.year, k*.month)
//
// Legacy V15.0 numeric values (month lengths 29/30) are converted on parse
// into the equivalent first-day overrides. `hijriSetDate` / `hijriResetMonth`
// run the bounded backward/forward auto-cascade so every neighbouring month
// stays 29 or 30 days long.
//
// Everything here is pure integer math on JDN; the device timezone is never
// touched. Gregorian keys stay `YYYY-MM-DD` strings (the app's only date-key
// format). This file must stay byte-identical in behaviour with Android's
// `util/Hijri.kt`: same steps, same maps, same error strings.

import { pad2, todayKey } from './dates.js';

export const HIJRI_MONTHS = Object.freeze([
  'Muharram',
  'Safar',
  "Rabi' al-Awwal",
  "Rabi' al-Thani",
  'Jumada al-Awwal',
  'Jumada al-Thani',
  'Rajab',
  "Sha'ban",
  'Ramadan',
  'Shawwal',
  "Dhu al-Qi'dah",
  'Dhu al-Hijjah',
]);

const HIJRI_MONTHS_SHORT = Object.freeze([
  'Muharram',
  'Safar',
  'Rabi I',
  'Rabi II',
  'Jumada I',
  'Jumada II',
  'Rajab',
  "Sha'ban",
  'Ramadan',
  'Shawwal',
  "Dhu al-Qi'dah",
  'Dhu al-Hijjah',
]);

/** `1` -> "Muharram"; `{ short: true }` -> the compact form. */
export function hijriMonthName(hm, { short = false } = {}) {
  const index = Math.trunc(Number(hm)) - 1;
  if (!Number.isFinite(index) || index < 0 || index > 11) return '';
  return short ? HIJRI_MONTHS_SHORT[index] : HIJRI_MONTHS[index];
}

/** Cascade bounds + user-facing errors — identical strings on Android. */
export const CASCADE_WINDOW_MONTHS = 14;
export const MAX_CASCADE_FIXES = 12;
export const HIJRI_ERROR_INVALID = 'Invalid Hijri date';
export const HIJRI_ERROR_INVALID_GREGORIAN = 'Invalid Gregorian date';
export const HIJRI_ERROR_CASCADE_BOUND = 'Adjustment too large: needs more than 12 months to repair';

const MONTH_KEY_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** Strict `YYYY-MM-DD` Gregorian key (same acceptance as `LocalDate.parse`). */
export function isValidGregorianKey(value) {
  if (typeof value !== 'string') return false;
  const match = DATE_KEY_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const days = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return day <= days;
}

/** `{ hy, hm }` -> the wire adjustment key `"YYYY-MM"` (zero padded). */
export function hijriMonthKey(hy, hm) {
  return `${String(Math.trunc(Number(hy))).padStart(4, '0')}-${pad2(hm)}`;
}

/** Next / previous Hijri month (handles the year rollover). */
function nextMonth(year, month) {
  return month >= 12 ? { hy: year + 1, hm: 1 } : { hy: year, hm: month + 1 };
}

function prevMonth(year, month) {
  return month <= 1 ? { hy: year - 1, hm: 12 } : { hy: year, hm: month - 1 };
}

/** `{ hy, hm }` shifted by `delta` months (any integer delta). */
function shiftMonth(hy, hm, delta) {
  const total = hy * 12 + (hm - 1) + delta;
  return { hy: Math.floor(total / 12), hm: ((total % 12) + 12) % 12 + 1 };
}

// ---------------------------------------------------------------- parsing

/** Keep valid `"YYYY-MM" -> "YYYY-MM-DD"` entries, sorted by key. */
function canonicalMap(map) {
  const out = new Map();
  if (!map) return out;
  for (const key of [...map.keys()].sort()) {
    if (!MONTH_KEY_RE.test(key)) continue;
    const value = String(map.get(key) ?? '').trim();
    if (!isValidGregorianKey(value)) continue;
    out.set(key, value);
  }
  return out;
}

/** Legacy numeric token (29/30, number or string) -> number, else null. */
function legacyLength(value) {
  if (typeof value === 'number' && Number.isInteger(value)) {
    return value === 29 || value === 30 ? value : null;
  }
  if (typeof value === 'string') {
    const text = value.trim().replace(/^"|"$/g, '');
    if (!/^[+-]?\d+$/.test(text)) return null;
    const n = Number(text);
    return n === 29 || n === 30 ? n : null;
  }
  return null;
}

/**
 * Parse `hijriAdjustments` (JSON string, plain object or Map) into a sorted
 * `Map<'YYYY-MM', 'YYYY-MM-DD'>` (first-day overrides). Invalid keys/values are
 * dropped. Legacy V15.0 numeric values (29/30 month lengths) are converted to
 * the equivalent first-day overrides, preserving the old effective dates.
 */
export function parseHijriAdjustments(raw) {
  if (raw == null) return new Map();
  let entries;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text || text === '{}' || text === 'null') return new Map();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return new Map();
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return new Map();
    entries = Object.entries(parsed);
  } else if (raw instanceof Map) {
    entries = [...raw.entries()];
  } else if (typeof raw === 'object' && !Array.isArray(raw)) {
    entries = Object.entries(raw);
  } else {
    return new Map();
  }

  const direct = new Map(); // "YYYY-MM" -> "YYYY-MM-DD" (explicit first days)
  const legacy = new Map(); // "YYYY-MM" -> 29|30 (interim V15.0 month lengths)
  for (const [rawKey, rawValue] of entries) {
    const key = String(rawKey);
    if (!MONTH_KEY_RE.test(key)) continue;
    const length = legacyLength(rawValue);
    if (length != null) {
      legacy.set(key, length);
      continue;
    }
    let dateText = '';
    if (typeof rawValue === 'string') dateText = rawValue.trim().replace(/^"|"$/g, '');
    if (dateText && isValidGregorianKey(dateText)) direct.set(key, dateText);
  }

  if (legacy.size) {
    // Old model: effectiveStart(m) = baseStart(m) + Σ_{k<m}(len[k] - baseLen(k)).
    // Exact conversion (incl. the carry that cancels a shift): for each legacy
    // key k ascending, write override[k] when its start differs from the base
    // (or an earlier shift is still active), and write the carry override[k+1]
    // = start(k+1) unless k+1 is itself a legacy key.
    // Example: {"1448-08":30,"1449-09":29} ->
    // {"1448-09":"2027-02-09","1449-09":"2028-01-29","1449-10":"2028-02-27"}.
    const sortedLegacy = [...legacy.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const converted = new Map();
    let cumBefore = 0;
    for (const [key, len] of sortedLegacy) {
      const year = Number(key.slice(0, 4));
      const month = Number(key.slice(5, 7));
      const baseStart = hijriMonthStartJdn(year, month);
      const startK = baseStart + cumBefore;
      const cumAfter = cumBefore + (len - baseMonthLength(year, month));
      if (startK !== baseStart || cumBefore !== 0) converted.set(key, keyFromJdn(startK));
      const next = nextMonth(year, month);
      const nextKey = hijriMonthKey(next.hy, next.hm);
      if (!legacy.has(nextKey)) {
        converted.set(nextKey, keyFromJdn(hijriMonthStartJdn(next.hy, next.hm) + cumAfter));
      }
      cumBefore = cumAfter;
    }
    // Explicit first-day entries in a mixed map win over converted ones.
    for (const [key, value] of converted) if (!direct.has(key)) direct.set(key, value);
  }
  return canonicalMap(direct);
}

/** Map -> canonical JSON string, sorted keys; `'{}'` when empty. */
export function serialiseHijriAdjustments(map) {
  const valid = canonicalMap(parseHijriAdjustments(map));
  if (!valid.size) return '{}';
  return JSON.stringify(Object.fromEntries(valid.entries()));
}

/** Canonical wire value: `''` (the wire default) for an empty map. */
export function hijriAdjustmentsToWire(raw) {
  const valid = canonicalMap(parseHijriAdjustments(raw));
  return valid.size ? serialiseHijriAdjustments(valid) : '';
}

/** Adjustments as a canonical Map (`null`/garbage -> empty). */
function adjustmentMap(adjustments) {
  if (!adjustments) return new Map();
  return parseHijriAdjustments(adjustments);
}

// ------------------------------------------------------------------ JDN math

/** Base (unadjusted) JDN of the first day of Hijri month `hm` of year `hy`. */
export function hijriMonthStartJdn(hy, hm) {
  const year = Math.trunc(Number(hy));
  const month = Math.trunc(Number(hm));
  return 1 + Math.ceil(29.5 * (month - 1)) + (year - 1) * 354
    + Math.floor((3 + 11 * year) / 30) + 1948439;
}

/**
 * Base length of a Hijri month using **real** month adjacency: month 12 rolls
 * over to (hy + 1, 1) because the base formula at `hm = 13` can differ from
 * `monthStartJdn(hy + 1, 1)` by one day (Android parity).
 */
function baseMonthLength(hy, hm) {
  const next = nextMonth(hy, hm);
  return hijriMonthStartJdn(next.hy, next.hm) - hijriMonthStartJdn(hy, hm);
}

/**
 * Effective first-day JDN of a Hijri month: base start + the delta of the
 * latest override key `<= "hy-hm"` (later months inherit the shift until the
 * next override).
 */
export function effectiveMonthStartJdn(hy, hm, adjustments = null) {
  const base = hijriMonthStartJdn(hy, hm);
  if (!adjustments) return base;
  const map = adjustmentMap(adjustments);
  if (!map.size) return base;
  const targetKey = hijriMonthKey(hy, hm);
  let bestKey = null;
  for (const key of map.keys()) {
    if (key > targetKey) continue;
    if (bestKey == null || key > bestKey) bestKey = key;
  }
  if (bestKey == null) return base;
  const overrideJdn = jdnFromKey(map.get(bestKey));
  if (!Number.isFinite(overrideJdn)) return base;
  const [year, month] = bestKey.split('-').map(Number);
  return base + (overrideJdn - hijriMonthStartJdn(year, month));
}

/** Gregorian key -> JDN (UTC; the key is a calendar day, not an instant). */
export function jdnFromKey(key) {
  const [y, m, d] = String(key ?? '').split('-').map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return NaN;
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000) + 2440588;
}

function pad4(n) {
  return String(n).padStart(4, '0');
}

/** JDN -> Gregorian key (UTC; never the local timezone). */
export function keyFromJdn(jdn) {
  const n = Number(jdn);
  if (!Number.isFinite(n)) return '';
  const date = new Date((Math.trunc(n) - 2440588) * 86400000);
  if (Number.isNaN(date.getTime())) return '';
  return `${pad4(date.getUTCFullYear())}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

/** Effective Gregorian `YYYY-MM-DD` of day 1 of Hijri month (hy, hm). */
export function hijriMonthStartKey(hy, hm, adjustments = null) {
  return keyFromJdn(effectiveMonthStartJdn(hy, hm, adjustments));
}

/** `{ hy, hm, hd }` -> Gregorian key (no month-length clamp, like Android). */
export function hijriDateFor(hy, hm, hd, adjustments = null) {
  if (!(hm >= 1 && hm <= 12) || hd < 1) return '';
  return keyFromJdn(effectiveMonthStartJdn(hy, hm, adjustments) + Math.trunc(Number(hd)) - 1);
}

/** Alias kept for the §1.2 API: `keyFromHijri(hy, hm, hd, adj)`. */
export function keyFromHijri(hy, hm, hd, adjustments = null) {
  return hijriDateFor(hy, hm, hd, adjustments);
}

/** JDN -> `{ hy, hm, hd }` with the user adjustments applied. */
export function hijriFromJdn(jdn, adjustments = null) {
  const day = Math.trunc(Number(jdn));
  if (!Number.isFinite(day)) return { hy: 0, hm: 0, hd: 0 };
  let hy = Math.floor((day - 1948439) / 354.367) + 1;
  let guard = 0;
  while (effectiveMonthStartJdn(hy, 1, adjustments) > day && guard < 1000) {
    hy -= 1;
    guard += 1;
  }
  while (day >= effectiveMonthStartJdn(hy + 1, 1, adjustments) && guard < 1000) {
    hy += 1;
    guard += 1;
  }
  let hm = 12;
  while (hm > 1 && effectiveMonthStartJdn(hy, hm, adjustments) > day) hm -= 1;
  const start = effectiveMonthStartJdn(hy, hm, adjustments);
  return { hy, hm, hd: day - start + 1 };
}

/** Gregorian key -> `{ hy, hm, hd }`. */
export function hijriFromKey(key, adjustments = null) {
  return hijriFromJdn(jdnFromKey(key), adjustments);
}

/**
 * Effective month length (29 or 30 for cascade-produced calendars), using real
 * month adjacency: `nextMonth(hy, 12) = (hy + 1, 1)`.
 */
export function hijriMonthLength(hy, hm, adjustments = null) {
  const next = nextMonth(hy, hm);
  return effectiveMonthStartJdn(next.hy, next.hm, adjustments) - effectiveMonthStartJdn(hy, hm, adjustments);
}

// ------------------------------------------------------- auto-cascade (§1.1)
//
// `repairBackward`/`repairForward` are line-for-line ports of Android's
// `util/Hijri.kt`, so both clients produce identical maps for identical input.

function repairBackward(map, hy, hm) {
  let curYear = hy;
  let curMonth = hm;
  let fixes = 0;
  let steps = 0;
  while (steps++ < CASCADE_WINDOW_MONTHS) {
    const prev = prevMonth(curYear, curMonth);
    const curStart = effectiveMonthStartJdn(curYear, curMonth, map);
    const prevStart = effectiveMonthStartJdn(prev.hy, prev.hm, map);
    const len = curStart - prevStart;
    if (len === 29 || len === 30) return map;
    if (fixes++ >= MAX_CASCADE_FIXES) return null;
    const shift = len > 30 ? len - 30 : len - 29;
    // Moving the previous month's start later by `shift` shortens `len`
    // (a too-long month); moving it earlier lengthens it (too short).
    map.set(hijriMonthKey(prev.hy, prev.hm), keyFromJdn(prevStart + shift));
    curYear = prev.hy;
    curMonth = prev.hm;
  }
  return null;
}

function repairForward(map, hy, hm) {
  let curYear = hy;
  let curMonth = hm;
  let fixes = 0;
  let steps = 0;
  // One boundary more than the backward scan: the ±14-month invariant includes
  // the length of month +14, which is the (M+14) -> (M+15) boundary, so an
  // anchor at +15 must be repairable too (Android parity).
  while (steps++ < CASCADE_WINDOW_MONTHS + 1) {
    const next = nextMonth(curYear, curMonth);
    const curStart = effectiveMonthStartJdn(curYear, curMonth, map);
    const nextStart = effectiveMonthStartJdn(next.hy, next.hm, map);
    const len = nextStart - curStart;
    if (len !== 29 && len !== 30) {
      if (fixes++ >= MAX_CASCADE_FIXES) return null;
      const shift = len > 30 ? len - 30 : len - 29;
      // Move the next month's first day to make this boundary 29/30:
      // too long -> earlier (minus shift), too short -> later.
      map.set(hijriMonthKey(next.hy, next.hm), keyFromJdn(nextStart - shift));
    }
    curYear = next.hy;
    curMonth = next.hm;
  }
  return map;
}

function repair(map, hy, hm) {
  if (!repairBackward(map, hy, hm)) return null;
  if (!repairForward(map, hy, hm)) return null;
  return map;
}

function failure(error) {
  return { ok: false, adjustments: new Map(), error };
}

function success(map) {
  return { ok: true, adjustments: canonicalMap(map), error: null };
}

/**
 * V15.2 §1.1 `hijriSetDate`: pick Hijri date (hy, hm, hd) and the Gregorian
 * key it fell on (hd may be > 1: the month start is `jdn(gregKey) - (hd - 1)`),
 * then run the backward + forward auto-cascade. Returns
 * `{ ok: true, adjustments: Map, error: null }` or `{ ok: false, adjustments:
 * empty Map, error }` — identical result shape/messages as Android's
 * `Hijri.setDate` (`HijriSetResult`). Nothing is persisted here.
 */
export function hijriSetDate(adjustments, hy, hm, hd, gregKey) {
  const year = Math.trunc(Number(hy));
  const month = Math.trunc(Number(hm));
  const day = Math.trunc(Number(hd));
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12
    || !Number.isFinite(day) || day < 1) {
    return failure(HIJRI_ERROR_INVALID);
  }
  const greg = typeof gregKey === 'string' ? gregKey.trim() : '';
  if (!isValidGregorianKey(greg)) return failure(HIJRI_ERROR_INVALID_GREGORIAN);
  const startJdn = jdnFromKey(greg) - (day - 1);
  const map = new Map(adjustmentMap(adjustments));
  map.set(hijriMonthKey(year, month), keyFromJdn(startJdn));
  const repaired = repair(map, year, month);
  if (!repaired) return failure(HIJRI_ERROR_CASCADE_BOUND);
  return success(repaired);
}

/**
 * V15.2 §1.1 `hijriResetMonth`: delete `override["hy-hm"]`, then run the same
 * backward + forward repair from (hy, hm). Returns the same result shape as
 * `hijriSetDate` (Android's `Hijri.resetMonth` does the same).
 */
export function hijriResetMonth(adjustments, hy, hm) {
  const year = Math.trunc(Number(hy));
  const month = Math.trunc(Number(hm));
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) {
    return failure(HIJRI_ERROR_INVALID);
  }
  const map = new Map(adjustmentMap(adjustments));
  map.delete(hijriMonthKey(year, month));
  const repaired = repair(map, year, month);
  if (!repaired) return failure(HIJRI_ERROR_CASCADE_BOUND);
  return success(repaired);
}

// -------------------------------------------------------------------- labels

/** "Rajab 1448 AH". */
export function hijriMonthTitle(hy, hm) {
  return `${hijriMonthName(hm)} ${Math.trunc(Number(hy))} AH`;
}

/** "2 Rajab 1448". */
export function hijriShortLabel(key, adjustments = null) {
  const date = hijriFromKey(key, adjustments);
  if (!date.hm) return '';
  return `${date.hd} ${hijriMonthName(date.hm)} ${date.hy}`;
}

/** "2" — the small day number under the Gregorian one. */
export function hijriDayLabel(key, adjustments = null) {
  const date = hijriFromKey(key, adjustments);
  return date.hm ? String(date.hd) : '';
}

/**
 * "Jumada II – Rajab 1448" when the two keys fall in different Hijri months,
 * "Rajab 1448" when they share one (calendar month header).
 */
export function hijriRangeLabel(firstKey, lastKey, adjustments = null) {
  const first = hijriFromKey(firstKey, adjustments);
  const last = hijriFromKey(lastKey, adjustments);
  if (!first.hm || !last.hm) return '';
  if (first.hy === last.hy && first.hm === last.hm) return `${hijriMonthName(last.hm)} ${last.hy}`;
  if (first.hy === last.hy) {
    return `${hijriMonthName(first.hm, { short: true })} – ${hijriMonthName(last.hm, { short: true })} ${last.hy}`;
  }
  return `${hijriMonthName(first.hm, { short: true })} ${first.hy} – ${hijriMonthName(last.hm, { short: true })} ${last.hy}`;
}

/** Today's Hijri date, e.g. "2 Rajab 1448" (used by Settings). */
export function todayHijriLabel(adjustments = null) {
  return hijriShortLabel(todayKey(), adjustments);
}
