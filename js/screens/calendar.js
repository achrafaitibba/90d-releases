// Calendar: month grid (Sunday-first, rated days dotted) + day detail panel.

import { h, dialog, requestRender } from '../dom.js';
import { icon } from '../icons.js';
import { monthCells, monthTitle, todayKey, parseKey, fullDateLabel, DAY_NAMES_SHORT } from '../dates.js';
import { header } from '../components.js';
import { dayDetail } from '../dayview.js';
import { achievementStats, reviewFor } from '../logic.js';
import { store } from '../store.js';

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

function achievementRow(label, data, kind) {
  return h('div', { class: 'achievement-row', title: `${label}: ${data.pct}%` },
    h('div', { class: 'achievement-line' },
      h('span', { class: 'achievement-label', text: label }),
      h('span', { class: 'achievement-pct', text: `${data.pct}%` })),
    h('div', {
      class: 'achievement-bar',
      role: 'progressbar',
      'aria-label': `${label} achievement`,
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-valuenow': String(data.pct),
    }, h('div', { class: `achievement-fill ${kind}`, style: { width: `${data.pct}%` } })));
}

/** Same two percentages as Today, for the day selected in the calendar grid. */
function achievementsCard(db, key) {
  const stats = achievementStats(db, key);
  return h('section', { class: 'card achievements-card', 'aria-label': 'Achievements' },
    h('div', { class: 'achievements-head' },
      h('span', { class: 'card-title', text: 'Achievements' }),
      h('span', { class: 'achievement-hint', text: 'Selected day' })),
    h('div', { class: 'achievement-grid' },
      achievementRow('Weighted', stats.weighted, 'weighted'),
      achievementRow('Equal', stats.equal, 'equal')));
}

function calendarCard(db) {
  const cells = monthCells(state.year, state.month);
  const today = todayKey();
  const weekdayRow = h('div', { class: 'cal-weekdays' }, [0, 1, 2, 3, 4, 5, 6].map((i) => h('div', { class: 'cal-weekday', text: DAY_NAMES_SHORT[(i + 6) % 7][0] })));
  const grid = h('div', { class: 'cal-grid' }, cells.map((key) => {
    if (!key) return h('div', { class: 'cal-empty' });
    const review = reviewFor(db, key);
    const selected = key === state.selected;
    return h('button', {
      class: `cal-cell ${selected ? 'selected' : ''} ${key === today ? 'today' : ''}`,
      'aria-label': fullDateLabel(key),
      onclick: () => { state.selected = key; requestRender(); },
    },
    h('span', { text: String(Number(key.slice(8, 10))) }),
    review.rating > 0 ? h('span', { class: 'cal-dot' }) : null);
  }));

  return h('div', { class: 'card' },
    h('div', { class: 'calendar-head' },
      h('button', { class: 'calendar-month', onclick: openJumpDialog, title: 'Jump to a date', text: monthTitle(state.year, state.month) }),
      h('div', { class: 'calendar-nav' },
        h('button', { class: 'icon-btn', 'aria-label': 'Previous month', onclick: () => shiftMonth(-1), html: icon('chevronLeft', 18).outerHTML }),
        h('button', { class: 'icon-btn', 'aria-label': 'Next month', onclick: () => shiftMonth(1), html: icon('chevronRight', 18).outerHTML }))),
    weekdayRow,
    grid,
  );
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
