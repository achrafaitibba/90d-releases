// Today screen — the home view: summary, plan, tomorrow teaser, rating, hobbies.

import { h, dialog, requestRender } from '../dom.js';
import { icon } from '../icons.js';
import { fullDateLabel, greeting, todayKey, addDays, minutesToLabel } from '../dates.js';
import {
  TYPES, RATING_LABELS, computeSummary, doneSubtaskIds, effectiveTimes, isDone, reviewFor,
  scheduledOn, showsOn, subtasksOf, todosFor,
} from '../logic.js';
import {
  checkButton, challengeHeading, emptyHint, emojiTile, groupLabel, header, hobbyCard,
  sectionHead, stars, summaryCard, syncPillSlot,
} from '../components.js';
import {
  setCompleted, setRating, store, toggleCheck, toggleSubtask,
} from '../store.js';
import { navigate } from '../router.js';

let planOpen = false;

function alarmRows(db, key) {
  const rows = [];
  for (const hobby of db.hobbies) {
    if (hobby.type === TYPES.OCCASIONAL) continue;
    if (!scheduledOn(hobby, key)) continue;
    const times = effectiveTimes(db, hobby, key);
    if (times.start == null) continue;
    rows.push({
      icon: hobby.icon || '🎯',
      name: hobby.name,
      time: `${minutesToLabel(times.start)}${times.end != null ? ` – ${minutesToLabel(times.end)}` : ''}`,
      detail: times.pre > 0 ? `pre-alert ${times.pre} min before` : 'at start',
    });
  }
  for (const todo of todosFor(db, key)) {
    if (todo.timeMinutes == null) continue;
    rows.push({ icon: '📋', name: todo.title, time: minutesToLabel(todo.timeMinutes), detail: 'task' });
  }
  rows.sort((a, b) => (a.time < b.time ? -1 : 1));
  return rows;
}

function openAlarmsDialog(db, key) {
  const rows = alarmRows(db, key);
  dialog({
    title: 'Alarms today',
    body: rows.length
      ? h('div', { class: 'stack', style: { gap: '10px', textAlign: 'left' } }, rows.map((r) => h('div', { class: 'row', style: { gap: '10px' } },
        h('span', { style: { fontSize: '18px' }, text: r.icon }),
        h('div', { class: 'grow' },
          h('div', { style: { fontWeight: '600', fontSize: '13.5px' }, text: r.name }),
          h('div', { class: 'small muted', text: r.detail })),
        h('span', { class: 'badge badge-primary', text: r.time }))))
      : h('div', { class: 'empty', text: 'No alarms scheduled today.' }),
    actions: [{ label: 'Done', kind: 'primary' }],
  });
}

function toggleQuick(db, hobby, key) {
  if (hobby.type === TYPES.SUBTASKS) {
    const subs = subtasksOf(db, hobby.id);
    const doneSet = doneSubtaskIds(db, hobby.id, key);
    const next = subs.find((s) => !doneSet.has(s.id));
    if (next) toggleSubtask(hobby.id, next.id, key);
    else if (subs[0]) toggleSubtask(hobby.id, subs[0].id, key);
    return;
  }
  toggleCheck(hobby.id, key);
}

function planRow(db, hobby, key) {
  const done = isDone(db, hobby, key);
  const times = effectiveTimes(db, hobby, key);
  const timePrefix = times.start != null
    ? `${minutesToLabel(times.start)}${times.end != null ? ` – ${minutesToLabel(times.end)}` : ''} · `
    : '';
  const subs = subtasksOf(db, hobby.id);
  const isSub = hobby.type === TYPES.SUBTASKS && subs.length > 0;
  const doneSet = doneSubtaskIds(db, hobby.id, key);
  const chosen = [...(db.selections.get(`${hobby.id}|${key}`) || [])];
  const isCommon = hobby.type === TYPES.COMMON_TASKS;
  return h('div', { class: 'plan-row' },
    h('span', { style: { fontSize: '16px', width: '20px', textAlign: 'center' }, text: hobby.icon || '•' }),
    h('button', {
      class: `plan-text ${done ? 'done' : ''}`,
      style: { textAlign: 'left', padding: 0 },
      onclick: () => navigate(`/hobby/${hobby.id}`),
      text: `${timePrefix}${hobby.name}${isSub ? ` · ${doneSet.size}/${subs.length}` : ''}`,
    }),
    isSub
      ? h('span', { class: `badge ${doneSet.size === subs.length ? 'badge-primary' : 'badge-neutral'}`, text: `${doneSet.size}/${subs.length}` })
      : isCommon
        ? h('span', { class: 'badge badge-primary', text: `${chosen.filter((id) => doneSet.has(id)).length}/${chosen.length}` })
        : checkButton({ checked: done, onToggle: () => toggleQuick(db, hobby, key) }),
  );
}

function taskPlanRow(todo) {
  return h('div', { class: 'plan-row' },
    h('span', { style: { width: '20px', textAlign: 'center', fontSize: '15px' }, text: '📋' }),
    h('span', { class: `plan-text ${todo.done ? 'done' : ''}`, text: `${todo.timeMinutes != null ? `${minutesToLabel(todo.timeMinutes)} · ` : ''}${todo.title}` }),
    h('span', { class: 'badge badge-neutral', text: 'task' }),
  );
}

function planCard(db, key) {
  const hobbies = db.hobbies.filter((hobby) => showsOn(hobby, key));
  const todos = todosFor(db, key);
  const total = hobbies.length + todos.length;
  const summaryText = total
    ? `${total} item${total > 1 ? 's' : ''} · ${planOpen ? 'tap to collapse' : 'tap to expand'}`
    : 'Nothing scheduled today';

  const body = h('div', { class: 'collapsible-body' });
  if (planOpen && total) {
    const scheduled = hobbies.filter((x) => x.type !== TYPES.OCCASIONAL);
    const occasional = hobbies.filter((x) => x.type === TYPES.OCCASIONAL);
    if (scheduled.length) {
      body.appendChild(groupLabel('Scheduled'));
      scheduled.forEach((hobby) => body.appendChild(planRow(db, hobby, key)));
    }
    if (occasional.length) {
      body.appendChild(groupLabel('Occasional'));
      occasional.forEach((hobby) => body.appendChild(planRow(db, hobby, key)));
    }
    if (todos.length) {
      body.appendChild(groupLabel('Tasks'));
      todos.forEach((todo) => body.appendChild(taskPlanRow(todo)));
    }
  }

  return h('div', { class: 'card collapsible' },
    h('button', {
      class: 'collapsible-head',
      'aria-expanded': planOpen ? 'true' : 'false',
      onclick: () => { planOpen = !planOpen; requestRender(); },
    },
    h('span', { class: 'card-title', text: "Today's plan" }),
    h('span', { class: 'section-caption', text: summaryText }),
    planOpen ? h('span', { style: { color: 'var(--text-3)', display: 'inline-flex' }, html: icon('chevronUp', 16).outerHTML }) : h('span', { style: { color: 'var(--text-3)', display: 'inline-flex' }, html: icon('chevronDown', 16).outerHTML }),
    ),
    planOpen && total ? body : null,
  );
}

function tomorrowTeaser(db) {
  const tomorrow = addDays(todayKey(), 1);
  const names = db.hobbies
    .filter((hobby) => hobby.type !== TYPES.OCCASIONAL && scheduledOn(hobby, tomorrow))
    .map((hobby) => `${hobby.icon} ${hobby.name}`);
  const todos = todosFor(db, tomorrow).map((t) => `📋 ${t.title}`);
  const items = [...names, ...todos];
  return h('div', null,
    sectionHead('Tomorrow'),
    h('button', { class: 'card tomorrow-link', onclick: () => navigate(`/day/${tomorrow}`) },
      h('div', { class: 'grow' },
        h('div', { class: 'tomorrow-card-title', text: items.length ? 'Tomorrow’s plan' : 'Open tomorrow' }),
        h('div', { class: 'tomorrow-card-sub', text: items.length ? items.join(' · ') : 'Nothing scheduled yet' })),
      h('span', { style: { color: 'var(--text-3)' }, html: icon('arrowRight', 18).outerHTML })),
  );
}

function ratingCard(db, key) {
  const review = reviewFor(db, key);
  const label = review.rating > 0 ? RATING_LABELS[review.rating] : 'Tap to rate';
  return h('div', null,
    sectionHead('Daily rating', 'How was today?'),
    h('div', { class: 'card' },
      h('div', { class: 'rating-line' }, stars(review.rating, (value) => setRating(key, value)), h('span', { class: 'rating-label', text: label })),
      h('div', { class: 'completed-row' },
        checkButton({ checked: review.completed, onToggle: () => setCompleted(key, !review.completed) }),
        h('span', { class: `completed-label ${review.completed ? 'on' : ''}`, text: 'Day completed' })),
    ),
  );
}

export function todayScreen() {
  const db = store.db;
  const key = todayKey();
  const summary = computeSummary(db, key);
  const left = summary.total - summary.done;

  const scheduled = db.hobbies.filter((hobby) => hobby.type !== TYPES.OCCASIONAL && showsOn(hobby, key));
  const occasional = db.hobbies.filter((hobby) => hobby.type === TYPES.OCCASIONAL);

  const hobbiesSection = db.hobbies.length
    ? h('div', null,
      sectionHead("Today's hobbies", `${Math.max(left, 0)} left`),
      scheduled.length ? groupLabel('Scheduled') : null,
      ...scheduled.map((hobby) => hobbyCard(db, hobby, key, { onOpen: (hh) => navigate(`/hobby/${hh.id}`) })),
      occasional.length ? groupLabel('Occasional') : null,
      ...occasional.map((hobby) => hobbyCard(db, hobby, key, { onOpen: (hh) => navigate(`/hobby/${hh.id}`) })),
    )
    : h('div', null, sectionHead("Today's hobbies"), emptyHint('No hobbies yet — create one in the Android app and it will appear here after sync.'));

  const node = h('div', null,
    header({
      title: `${greeting()} 👋`,
      sub: fullDateLabel(key),
      challenge: challengeHeading(db),
      right: [
        syncPillSlot(),
        h('button', {
          class: 'icon-btn primary-soft',
          'aria-label': 'Alarms today',
          title: 'Alarms today',
          onclick: () => openAlarmsDialog(db, key),
          html: '<span style="font-size:18px">⏰</span>',
        }),
      ],
    }),
    summaryCard(db),
    h('div', { style: { height: '12px' } }),
    planCard(db, key),
    tomorrowTeaser(db),
    ratingCard(db, key),
    hobbiesSection,
    h('div', { style: { height: '12px' } }),
  );
  return { node, wide: false };
}
