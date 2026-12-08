// Local-date helpers. All dates are "YYYY-MM-DD" keys in the device timezone,
// mirroring Android's java.time.LocalDate usage (no UTC math anywhere).

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const MONTHS_SHORT = MONTHS.map((m) => m.slice(0, 3));
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const WEEKDAYS_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export const pad2 = (n) => String(n).padStart(2, '0');

export function keyOf(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function parseKey(key) {
  const [y, m, d] = String(key).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export function todayKey() {
  return keyOf(new Date());
}

export function addDays(key, n) {
  const d = parseKey(key);
  d.setDate(d.getDate() + n);
  return keyOf(d);
}

export function diffDays(aKey, bKey) {
  // Calendar-day difference (b - a), immune to DST shifts.
  const a = parseKey(aKey);
  const b = parseKey(bKey);
  const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((utcB - utcA) / 86400000);
}

/** ISO day of week: Monday=1 … Sunday=7 (matches java.time.DayOfWeek). */
export function isoDow(key) {
  const dow = parseKey(key).getDay(); // Sunday=0
  return dow === 0 ? 7 : dow;
}

/** Sunday-first column index for the calendar grid. */
export function sundayIndex(key) {
  return parseKey(key).getDay();
}

export const DAY_NAMES = WEEKDAYS;
export const DAY_NAMES_SHORT = WEEKDAYS_SHORT;
export const MONTH_NAMES = MONTHS;
export const MONTH_NAMES_SHORT = MONTHS_SHORT;

export function fullDateLabel(key) {
  const d = parseKey(key);
  return `${WEEKDAYS[d.getDay() === 0 ? 6 : d.getDay() - 1]}, ${MONTHS_SHORT[d.getMonth()]} ${d.getDate()}`;
}

export function shortDateLabel(key) {
  const d = parseKey(key);
  return `${MONTHS_SHORT[d.getMonth()]} ${d.getDate()}`;
}

export function monthTitle(year, monthIndex) {
  return `${MONTHS[monthIndex]} ${year}`;
}

export function weekdayLabel(isoDowValue) {
  return WEEKDAYS[isoDowValue - 1].slice(0, 3);
}

export function shortDayLabel(isoDowValue) {
  return WEEKDAYS[isoDowValue - 1][0];
}

export function minutesToLabel(minutes) {
  if (minutes == null) return '';
  return `${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`;
}

export function labelToMinutes(label) {
  if (typeof label !== 'string') return null;
  const parts = label.trim().split(':');
  if (parts.length !== 2) return null;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

export function greeting(hour = new Date().getHours()) {
  if (hour >= 5 && hour <= 11) return 'Good morning';
  if (hour >= 12 && hour <= 17) return 'Good afternoon';
  return 'Good evening';
}

export function dateTimeLabel(epochMillis) {
  if (!epochMillis) return '';
  const d = new Date(epochMillis);
  return `${MONTHS_SHORT[d.getMonth()]} ${d.getDate()}, ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Absolute date + time label (locale-aware), e.g. "Dec 5, 2026, 14:32". */
export function datetimeLabel(epochMillis) {
  if (!epochMillis) return '';
  return new Date(epochMillis).toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

/** `<input type="datetime-local">` value for an epoch timestamp (local time). */
export function toDatetimeLocalValue(epochMillis) {
  if (!epochMillis) return '';
  const d = new Date(epochMillis);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Parse a datetime-local input value back to epoch millis (null when empty/invalid). */
export function fromDatetimeLocalValue(value) {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

export function relativeTime(epochMillis) {
  if (!epochMillis) return '';
  const diff = Date.now() - epochMillis;
  if (diff < 45000) return 'just now';
  const mins = Math.round(diff / 60000);
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  return dateTimeLabel(epochMillis);
}

/** Challenge day number: start day is day 1. 0 when there is no start. */
export function challengeDayNumber(startKey, key = todayKey()) {
  if (!startKey) return 0;
  return Math.max(0, diffDays(startKey, key) + 1);
}

/** Monday-first week start of a date key. */
export function weekStart(key = todayKey()) {
  return addDays(key, -(isoDow(key) - 1));
}

/** Grid cells for a month: null blanks before day 1, padded to full weeks. */
export function monthCells(year, monthIndex) {
  const firstKey = `${year}-${pad2(monthIndex + 1)}-01`;
  const leading = sundayIndex(firstKey);
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const cells = [];
  for (let i = 0; i < leading; i += 1) cells.push(null);
  for (let day = 1; day <= daysInMonth; day += 1) {
    cells.push(`${year}-${pad2(monthIndex + 1)}-${pad2(day)}`);
  }
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

export function nowMinutes() {
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes();
}

/** A <input type="date"> value for a date key. */
export const toInputDate = (key) => key;
