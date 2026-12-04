// Hobby detail: stats, weekly bars, quick logging and history.

import { h, dialog } from '../dom.js';
import { todayKey, shortDateLabel } from '../dates.js';
import {
  TYPES, amountText, amountsLine, doneSubtaskIds, hobbyStats, isDone, recentFractions,
  recentLabels, scheduleLine, subtasksOf, targetStatus, unitLabel,
} from '../logic.js';
import { emojiTile, header, hobbyCard } from '../components.js';
import { deleteHobby, store } from '../store.js';
import { goBack, navigate } from '../router.js';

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

function historyRows(db, hobby) {
  const rows = [];
  const logs = db.logs
    .filter((l) => l.hobbyId === hobby.id)
    .sort((a, b) => b.loggedAt - a.loggedAt)
    .slice(0, 15);

  if (hobby.type === TYPES.SUBTASKS) {
    const subs = subtasksOf(db, hobby.id);
    const byDate = new Map();
    for (const log of logs) {
      if (log.subtaskId == null) continue;
      if (!byDate.has(log.date)) byDate.set(log.date, new Set());
      if (log.done) byDate.get(log.date).add(log.subtaskId);
    }
    for (const [date, done] of [...byDate.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).slice(0, 15)) {
      rows.push({ date, text: `${done.size}/${subs.length} subtasks`, badge: done.size === subs.length ? ['✓', 'badge-primary'] : [`${done.size}/${subs.length}`, 'badge-neutral'] });
    }
    return rows;
  }

  const seen = new Set();
  for (const log of logs) {
    if (hobby.type === TYPES.COMMON_TASKS) {
      if (log.subtaskId == null) continue;
      if (seen.has(log.date)) continue;
      seen.add(log.date);
      rows.push({ date: log.date, text: 'Selected task done', badge: ['✓', 'badge-primary'] });
      continue;
    }
    if (log.subtaskId != null) continue;
    if (seen.has(log.date) && !hobby.allowMultipleSessions) continue;
    if (!hobby.allowMultipleSessions) seen.add(log.date);
    const detail = hobby.type === TYPES.QUANTITY ? amountsLine(log.amounts, hobby.measurements) : '';
    const text = [detail, log.comment].filter(Boolean).join(' · ') || (log.done ? 'Done' : 'Missed');
    rows.push({
      date: log.date,
      text,
      badge: log.done ? ['done', 'badge-primary'] : ['missed', 'badge-danger'],
    });
    if (rows.length >= 15) break;
  }
  return rows;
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
  const rows = historyRows(db, hobby);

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
    h('div', { class: 'card' },
      h('div', { class: 'card-head' }, h('div', { class: 'card-title', text: 'History' })),
      rows.length
        ? h('div', { style: { marginTop: '4px' } }, rows.map((row) => h('div', { class: 'history-row' },
          h('span', { class: 'history-date', text: shortDateLabel(row.date) }),
          h('span', { class: 'history-text', text: row.text }),
          h('span', { class: `badge ${row.badge[1]}`, text: row.badge[0] }))))
        : h('div', { class: 'empty', text: 'No entries yet.' }),
    ),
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
