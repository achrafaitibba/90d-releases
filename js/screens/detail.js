// Hobby detail: stats, weekly bars, quick logging and the full day log list
// with Log/Unlog toggles (docs/FEATURES_V15.md §4).

import { h, dialog } from '../dom.js';
import { addDays, diffDays, fullDateLabel, todayKey } from '../dates.js';
import {
  TYPES, amountText, amountsLine, dayLogStatus, doneSubtaskIds, hobbyStats, isDone,
  recentFractions, recentLabels, scheduleLine, subtasksOf,
} from '../logic.js';
import { emojiTile, header, hobbyCard } from '../components.js';
import {
  deleteHobby, hijriAdjustments, setCheckIn, store, toggleCheck, toggleSubtask,
} from '../store.js';
import { goBack, navigate } from '../router.js';
import { gregorianDateLabel, hijriDayMonthLabel } from '../date-picker.js';

// v15 §4: guard against absurdly old challenge starts (plain list, no
// virtualisation needed for a normal 90-day challenge).
const MAX_LOG_ROWS = 400;

function statCard(value, label) {
  return h('div', { class: 'stat-card' }, h('div', { class: 'stat-value', text: String(value) }), h('div', { class: 'stat-label', text: label }));
}

function weekCard(db, hobby) {
  const fractions = recentFractions(db, hobby, 7);
  const labels = recentLabels(7);
  const target = hobby.type === TYPES.QUANTITY && hobby.measurements[0]?.target != null
    ? `target ${amountText(hobby.measurements[0].target, hobby.measurements[0].unit, hobby.measurements[0].customUnit)}/session`
    : `${hobby.days.length} day${hobby.days.length === 1 ? '' : 's'}`;
  const today = todayKey();
  return h('div', { class: 'card week-card' },
    h('div', { class: 'week-head' },
      h('div', { class: 'week-title', text: 'Last 7 days' }),
      h('div', { class: 'section-caption', text: target })),
    h('div', { class: 'bars' }, fractions.map((entry, i) => h('div', { class: `bar-col ${entry.key === today ? 'today' : ''}` },
      h('div', { class: 'bar-track' }, h('div', { class: 'bar-fill', style: { height: `${Math.round(entry.fraction * 100)}%` } })),
      h('div', { class: 'bar-label', text: labels[i].label })))),
  );
}

// ------------------------------------------------------------ full day log
// Replaces the old "last 15 log rows" History card: every day from the
// challenge start (or the hobby start date) until today, newest first, each
// with the status word and a Log/Unlog toggle where the hobby may be logged.

function quantityAmounts(db, hobby, key) {
  const logs = (db.logsByDay.get(`${hobby.id}|${key}`) || [])
    .filter((log) => log.subtaskId == null && log.done);
  if (!logs.length) return '';
  const totals = {};
  for (const log of logs) {
    for (const [unit, value] of Object.entries(log.amounts || {})) {
      totals[unit] = (totals[unit] || 0) + value;
    }
  }
  return amountsLine(totals, hobby.measurements);
}

/**
 * One shared log/unlog implementation for every hobby type (§4 toggle
 * semantics): CHECK_IN / QUANTITY / OCCASIONAL store check-ins; SUBTASKS and
 * COMMON_TASKS toggle every subtask of the day.
 */
function toggleDayStatus(hobby, key) {
  const db = store.db;
  const status = dayLogStatus(db, hobby, key);
  if (!status.loggable) return;
  const logging = !status.done;
  switch (hobby.type) {
    case TYPES.QUANTITY:
      if (logging) {
        // Fill every measurement with its target and mark the day done.
        toggleCheck(hobby.id, key);
        if (!isDone(store.db, store.db.hobbiesById.get(hobby.id), key)) toggleCheck(hobby.id, key);
      } else {
        setCheckIn(hobby.id, key, false);
      }
      return;
    case TYPES.OCCASIONAL:
      toggleCheck(hobby.id, key);
      return;
    case TYPES.SUBTASKS:
    case TYPES.COMMON_TASKS: {
      const subtasks = subtasksOf(db, hobby.id);
      const doneIds = doneSubtaskIds(db, hobby.id, key);
      for (const subtask of subtasks) {
        if (logging && !doneIds.has(subtask.id)) toggleSubtask(hobby.id, subtask.id, key);
        else if (!logging && doneIds.has(subtask.id)) toggleSubtask(hobby.id, subtask.id, key);
      }
      return;
    }
    default:
      setCheckIn(hobby.id, key, logging);
  }
}

function dayLogRow(db, hobby, key, adjustments) {
  const status = dayLogStatus(db, hobby, key);
  const badgeClass = status.statusText === 'logged'
    ? 'badge-primary'
    : status.statusText === 'missed' ? 'badge-danger' : 'badge-neutral';
  const amounts = hobby.type === TYPES.QUANTITY ? quantityAmounts(db, hobby, key) : '';
  return h('div', {
    class: `log-day-row ${status.statusText === '—' ? 'not-required' : status.statusText}`,
    'data-date': key,
  },
  h('div', { class: 'log-day-main' },
    h('div', { class: 'log-day-dates' },
      h('span', { class: 'log-day-date', text: fullDateLabel(key) }),
      h('span', { class: 'log-day-hijri', text: hijriDayMonthLabel(key, adjustments) })),
    amounts ? h('div', { class: 'log-day-amount small muted', text: amounts }) : null),
  h('span', { class: `badge log-day-status ${badgeClass}`, text: status.statusText }),
  status.loggable
    ? h('button', {
      type: 'button',
      class: `btn btn-ghost btn-sm log-day-toggle ${status.done ? 'is-logged' : ''}`,
      'data-date': key,
      text: status.done ? 'Unlog' : 'Log',
      onclick: () => toggleDayStatus(hobby, key),
    })
    : h('span', { class: 'log-day-toggle-spacer' }));
}

function dayLogCard(db, hobby) {
  const today = todayKey();
  const adjustments = hijriAdjustments();
  let from = db.challengeStart || hobby.startDate || today;
  if (!from || from > today) from = today;
  // Max 400 rows, keeping the most recent ones when the range is longer.
  if (diffDays(from, today) + 1 > MAX_LOG_ROWS) from = addDays(today, -(MAX_LOG_ROWS - 1));

  const keys = [];
  for (let key = today; key >= from; key = addDays(key, -1)) keys.push(key);

  let logged = 0;
  let missed = 0;
  const rows = keys.map((key) => {
    const status = dayLogStatus(db, hobby, key);
    if (status.statusText === 'logged') logged += 1;
    else if (status.statusText === 'missed') missed += 1;
    return dayLogRow(db, hobby, key, adjustments);
  });
  const summary = `Logged ${logged} · Missed ${missed} · from ${gregorianDateLabel(from)}`;

  return h('div', { class: 'card log-days-card' },
    h('div', { class: 'card-head log-days-head' },
      h('div', { class: 'card-title', text: 'Day log' }),
      h('div', { class: 'log-day-summary', text: summary })),
    rows.length
      ? h('div', { class: 'log-day-list' }, rows)
      : h('div', { class: 'empty', text: 'No days to show yet.' }));
}

export function detailScreen(id) {
  const db = store.db;
  const hobby = db.hobbiesById.get(Number(id));
  if (!hobby) {
    return {
      node: h('div', null,
        header({ title: 'Hobby', back: () => goBack('/hobbies') }),
        h('div', { class: 'card' }, h('div', { class: 'empty', text: 'This hobby is no longer in your synced data.' }))),
      wide: false,
    };
  }
  const key = todayKey();
  const stats = hobbyStats(db, hobby);

  const node = h('div', null,
    header({
      title: hobby.name,
      sub: scheduleLine(hobby),
      back: () => goBack('/hobbies'),
      right: [
        h('button', { class: 'btn btn-ghost btn-sm', text: 'Edit', onclick: () => navigate(`/hobby/${hobby.id}/edit`) }),
        emojiTile(hobby, 44),
      ],
    }),
    h('div', { class: 'stat-grid' },
      statCard(stats.dayStreak, 'day streak'),
      statCard(stats.cycleDone, stats.isSinceStart ? 'since start' : 'this week'),
      statCard(stats.totalDone, 'total')),
    h('div', { style: { height: '10px' } }),
    weekCard(db, hobby),
    h('div', { style: { height: '10px' } }),
    hobbyCard(db, hobby, key, { context: 'day' }),
    h('div', { style: { height: '10px' } }),
    dayLogCard(db, hobby),
    h('div', { style: { height: '6px' } }),
    h('button', {
      class: 'btn btn-danger btn-block',
      text: 'Delete hobby',
      onclick: () => dialog({
        title: `Delete ${hobby.name}?`,
        body: 'This removes the hobby and its history from every device.',
        actions: [
          { label: 'Cancel', kind: 'ghost' },
          {
            label: 'Delete',
            kind: 'danger',
            onClick: () => {
              deleteHobby(hobby.id);
              navigate('/hobbies');
            },
          },
        ],
      }),
    }),
    h('div', { style: { height: '12px' } }),
  );
  return { node, wide: false };
}
