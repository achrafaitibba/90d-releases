// Calendar: month grid (Sunday-first, rated days dotted) + day detail panel.

import { h, dialog, requestRender } from '../dom.js';
import { icon } from '../icons.js';
import { monthCells, monthTitle, todayKey, parseKey, fullDateLabel, DAY_NAMES_SHORT } from '../dates.js';
import { header } from '../components.js';
import { dayDetail } from '../dayview.js';
import { achievementStats, isDayComplete, reviewFor } from '../logic.js';
import { hijriAdjustments, store } from '../store.js';
import { hijriDataAttr, hijriDayMonthLabel } from '../date-picker.js';
import { hijriFromKey, hijriRangeLabel } from '../hijri.js';

const state = {
  year: new Date().getFullYear(),
  month: new Date().getMonth(),
  selected: todayKey(),
};

function clampToMonth(key) {
  const [y, m] = key.split('-').map(Number);
  if (y !== state.year || m - 1 !== state.month) {
    state.year = y;
    state.month = m - 1;
  }
  state.selected = key;
}

function shiftMonth(delta) {
  const d = new Date(state.year, state.month + delta, 1);
  state.year = d.getFullYear();
  state.month = d.getMonth();
  const today = parseKey(todayKey());
  const isCurrent = today.getFullYear() === state.year && today.getMonth() === state.month;
  state.selected = isCurrent ? todayKey() : `${state.year}-${String(state.month + 1).padStart(2, '0')}-01`;
  requestRender();
}

function openJumpDialog() {
  const monthInput = h('input', { type: 'number', min: '1', max: '12', value: String(state.month + 1) });
  const yearInput = h('input', { type: 'number', min: '2000', max: '2100', value: String(state.year) });
  dialog({
    title: 'Go to date',
    body: h('div', null,
      h('div', { class: 'field' }, h('label', { text: 'Month (1-12)' }), monthInput),
      h('div', { class: 'field' }, h('label', { text: 'Year' }), yearInput)),
    actions: [
      { label: 'Cancel', kind: 'ghost' },
      {
        label: 'Go',
        kind: 'primary',
        onClick: () => {
          const m = Math.min(12, Math.max(1, Number(monthInput.value) || 1)) - 1;
          const y = Math.min(2100, Math.max(2000, Number(yearInput.value) || state.year));
          state.year = y;
          state.month = m;
          state.selected = `${y}-${String(m + 1).padStart(2, '0')}-01`;
          requestRender();
        },
      },
    ],
  });
}

function achievementsCard(db, key) {
  const stats = achievementStats(db, key);
  return h('section', { class: 'card achievements-card', 'aria-label': 'Achievements' },
    h('div', { class: 'achievements-head' },
      h('span', { class: 'card-title', text: 'Achievements' }),
      h('span', { class: 'achievement-hint', text: 'Selected day' })),
    h('div', { class: 'achievement-single' },
      h('div', { class: 'achievement-line' },
        h('span', { class: 'achievement-label', text: 'BY IMPORTANCE' }),
        h('span', { class: 'achievement-pct', text: stats.label })),
      h('div', {
        class: 'achievement-bar',
        role: 'progressbar',
        'aria-label': 'Importance-weighted achievement',
        'aria-valuemin': '0',
        'aria-valuemax': '100',
        'aria-valuenow': String(stats.pct),
      }, h('div', { class: 'achievement-fill weighted', style: { width: `${stats.pct}%` } }))));
}

function calendarCard(db) {
  const cells = monthCells(state.year, state.month);
  const today = todayKey();
  // v15 §1.5: parse the user's Hijri overrides once per render; the grid keys
  // and every stored date stay Gregorian.
  const adjustments = hijriAdjustments();
  const present = cells.filter(Boolean);
  const rangeLabel = present.length
    ? hijriRangeLabel(present[0], present[present.length - 1], adjustments)
    : '';
  const weekdayRow = h('div', { class: 'cal-weekdays' }, [0, 1, 2, 3, 4, 5, 6].map((i) => h('div', { class: 'cal-weekday', text: DAY_NAMES_SHORT[(i + 6) % 7][0] })));
  const grid = h('div', { class: 'cal-grid' }, cells.map((key) => {
    if (!key) return h('div', { class: 'cal-empty' });
    const review = reviewFor(db, key);
    const selected = key === state.selected;
    // v14 E: glow exactly-100% days (importance-weighted, at least one item).
    const complete = isDayComplete(db, key);
    return h('button', {
      class: `cal-cell ${selected ? 'selected' : ''} ${key === today ? 'today' : ''} ${complete ? 'complete' : ''}`,
      'aria-label': `${fullDateLabel(key)} · ${hijriDayMonthLabel(key, adjustments)}`,
      'data-hijri': hijriDataAttr(key, adjustments),
      onclick: () => { state.selected = key; requestRender(); },
    },
    h('span', { class: 'cal-day-num', text: String(Number(key.slice(8, 10))) }),
    h('span', { class: 'cal-hijri', 'aria-hidden': 'true', text: hijriDayLabelSafe(key, adjustments) }),
    review.rating > 0 ? h('span', { class: 'cal-dot' }) : null);
  }));

  return h('div', { class: 'card' },
    h('div', { class: 'calendar-head' },
      h('div', { class: 'calendar-head-main' },
        h('button', { class: 'calendar-month', onclick: openJumpDialog, title: 'Jump to a date', text: monthTitle(state.year, state.month) }),
        rangeLabel ? h('div', { class: 'calendar-hijri-range', text: rangeLabel }) : null),
      h('div', { class: 'calendar-nav' },
        h('button', { class: 'icon-btn', 'aria-label': 'Previous month', onclick: () => shiftMonth(-1), html: icon('chevronLeft', 18).outerHTML }),
        h('button', { class: 'icon-btn', 'aria-label': 'Next month', onclick: () => shiftMonth(1), html: icon('chevronRight', 18).outerHTML }))),
    weekdayRow,
    grid,
  );
}

// Small Hijri day number for the second grid line (contract §1.5).
function hijriDayLabelSafe(key, adjustments) {
  const date = hijriFromKey(key, adjustments);
  return date.hm ? String(date.hd) : '';
}

export function calendarScreen() {
  const db = store.db;
  const node = h('div', null,
    header({ eyebrow: 'Calendar', title: 'Your days' }),
    h('div', { class: 'calendar-layout two-col' },
      h('div', null, calendarCard(db)),
      h('div', { class: 'day-detail-col' }, achievementsCard(db, state.selected), dayDetail(db, state.selected, { inCalendar: true }))),
    h('div', { style: { height: '12px' } }),
  );
  return { node, wide: true };
}
