// Dual Gregorian/Hijri date picker + shared Hijri label formatters
// (docs/FEATURES_V15.md §1.5, §1.7, §5).
//
// Every custom date choice in the web UI goes through `openDualDatePicker`,
// which shows both calendars in the same cell (the user's "both years merged,
// at the same box"). Stored date keys stay Gregorian `YYYY-MM-DD`; this module
// is display-only apart from the picked key it returns.

import { closeDialog, dialog, h } from './dom.js';
import { icon } from './icons.js';
import {
  DAY_NAMES_SHORT, MONTH_NAMES_SHORT, fullDateLabel, monthCells, monthTitle, parseKey, todayKey,
} from './dates.js';
import {
  hijriDayLabel, hijriFromKey, hijriMonthName, hijriRangeLabel,
} from './hijri.js';
import { hijriAdjustments } from './store.js';

// ------------------------------------------------------------- labels/helpers

const pad2 = (n) => String(n).padStart(2, '0');

/** `data-hijri` value: `2026-12-12` -> `1448-07-02`. */
export function hijriDataAttr(key, adjustments = null) {
  const date = hijriFromKey(key, adjustments);
  if (!date.hm) return '';
  return `${date.hy}-${pad2(date.hm)}-${pad2(date.hd)}`;
}

/** "10 Jumada II 1448" (short month names, matching the contract examples). */
export function hijriDayMonthLabel(key, adjustments = null) {
  const date = hijriFromKey(key, adjustments);
  if (!date.hm) return '';
  return `${date.hd} ${hijriMonthName(date.hm, { short: true })} ${date.hy}`;
}

/** "Mon, Dec 8 · 8 Jumada II 1448" (Calendar day panel + Day screen head). */
export function fullDateLabelWithHijri(key, adjustments = null) {
  const hijri = hijriDayMonthLabel(key, adjustments);
  const gregorian = fullDateLabel(key);
  return hijri ? `${gregorian} · ${hijri}` : gregorian;
}

/** "Nov 21, 2026" — Gregorian label with the year (start dates, summaries). */
export function gregorianDateLabel(key) {
  const [y, m, d] = String(key || '').split('-').map(Number);
  if (!y || !m || !d) return String(key || '');
  return `${MONTH_NAMES_SHORT[m - 1]} ${d}, ${y}`;
}

/** "Nov 21, 2026 · 10 Jumada II 1448" — the hobby start-date field label. */
export function dualDateLabel(key, adjustments = null) {
  const gregorian = gregorianDateLabel(key);
  const hijri = hijriDayMonthLabel(key, adjustments);
  return hijri ? `${gregorian} · ${hijri}` : gregorian;
}

// ---------------------------------------------------------------- the picker

/**
 * Open the shared dual Gregorian/Hijri date picker.
 *
 * @param {{
 *   title?: string,
 *   initialKey?: string,
 *   minKey?: string|null,
 *   maxKey?: string|null,
 *   onPick?: (key: string) => void,
 * }} options
 */
export function openDualDatePicker({
  title = 'Pick date',
  initialKey = null,
  minKey = null,
  maxKey = null,
  onPick = null,
} = {}) {
  const adjustments = hijriAdjustments();
  const today = todayKey();
  const initial = /^\d{4}-\d{2}-\d{2}$/.test(String(initialKey || '')) ? initialKey : today;
  const start = parseKey(initial);
  const state = { year: start.getFullYear(), month: start.getMonth() };

  const monthTitleNode = h('div', { class: 'hijri-picker-title' });
  const rangeNode = h('div', { class: 'hijri-picker-range calendar-hijri-range' });
  const grid = h('div', { class: 'cal-grid hijri-picker-grid' });

  const shift = (delta) => {
    const d = new Date(state.year, state.month + delta, 1);
    state.year = d.getFullYear();
    state.month = d.getMonth();
    render();
  };

  const pick = (key) => {
    if (onPick) onPick(key);
    closeDialog();
  };

  function render() {
    const cells = monthCells(state.year, state.month);
    const keys = cells.filter(Boolean);
    monthTitleNode.textContent = monthTitle(state.year, state.month);
    rangeNode.textContent = keys.length
      ? hijriRangeLabel(keys[0], keys[keys.length - 1], adjustments)
      : '';
    grid.replaceChildren(...cells.map((key) => {
      if (!key) return h('div', { class: 'cal-empty' });
      const disabled = (minKey && key < minKey) || (maxKey && key > maxKey);
      const classes = ['picker-cell'];
      if (key === initial) classes.push('selected');
      if (key === today) classes.push('today');
      return h('button', {
        type: 'button',
        class: classes.join(' '),
        'data-date': key,
        'data-hijri': hijriDataAttr(key, adjustments),
        'aria-label': `${fullDateLabel(key)} · ${hijriDayMonthLabel(key, adjustments)}`,
        disabled: disabled || null,
        onclick: () => pick(key),
      },
      h('span', { class: 'picker-greg', text: String(Number(key.slice(8, 10))) }),
      h('span', { class: 'picker-hijri', text: hijriDayLabel(key, adjustments) }));
    }));
  }

  render();

  const head = h('div', { class: 'hijri-picker-head' },
    h('div', { class: 'hijri-picker-head-text' }, monthTitleNode, rangeNode),
    h('div', { class: 'calendar-nav' },
      h('button', {
        type: 'button',
        class: 'icon-btn',
        'aria-label': 'Previous month',
        onclick: () => shift(-1),
        html: icon('chevronLeft', 18).outerHTML,
      }),
      h('button', {
        type: 'button',
        class: 'icon-btn',
        'aria-label': 'Next month',
        onclick: () => shift(1),
        html: icon('chevronRight', 18).outerHTML,
      })));

  const weekdays = h('div', { class: 'cal-weekdays' },
    [0, 1, 2, 3, 4, 5, 6].map((i) => h('div', {
      class: 'cal-weekday',
      text: DAY_NAMES_SHORT[(i + 6) % 7][0],
    })));

  dialog({
    title,
    wide: true,
    body: h('div', { class: 'hijri-picker' }, head, weekdays, grid),
    actions: [
      { label: 'Today', kind: 'ghost', onClick: () => pick(today) },
      { label: 'Cancel', kind: 'ghost' },
    ],
  });
}
