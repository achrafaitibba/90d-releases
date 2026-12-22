// Day screen: a full day — hobbies for that date, rating, notes, activity and
// editable tasks (past days included, exactly like the phone's day editor).

import { h, dialog, toast } from '../dom.js';
import { icon } from '../icons.js';
import { fullDateLabel, todayKey, minutesToLabel } from '../dates.js';
import { TYPES, isTodoCanceled, requiredOn, showsOn, todosFor } from '../logic.js';
import { checkButton, emptyHint, groupLabel, header, hobbyCard } from '../components.js';
import { dayDetail } from '../dayview.js';
import {
  deleteTodo, hijriAdjustments, setTodoCanceled, store, toggleTodo,
} from '../store.js';
import { gregorianDateLabel } from '../date-picker.js';
import { hijriShortLabel } from '../hijri.js';
import { openTaskEditor } from '../screens/task-editor.js';
import { goBack, navigate } from '../router.js';

// v15 §5 / v17 §1.4: an Optional card stays a normal hobby card with a small
// dynamic hint appended (the shared card markup is not rebuilt). The hint says
// why it is optional: before the start date, or a non-scheduled occurrence
// (e.g. alsoOccasional common task on a day it is not scheduled).
function optionalHobbyCard(db, hobby, key) {
  const card = hobbyCard(db, hobby, key, { context: 'day', onOpen: (hh) => navigate(`/hobby/${hh.id}`) });
  card.classList.add('optional-card');
  const beforeStart = Boolean(hobby.startDate && key < hobby.startDate);
  card.appendChild(h('div', {
    class: 'optional-card-hint small muted',
    text: beforeStart
      ? `Optional — this hobby starts ${gregorianDateLabel(hobby.startDate)}.`
      : 'Optional — not scheduled today; logging it never counts as missed.',
  }));
  return card;
}

function todoTitle(todo) {
  const time = todo.timeMinutes != null
    ? `${minutesToLabel(todo.timeMinutes)}${todo.endTimeMinutes != null ? ` – ${minutesToLabel(todo.endTimeMinutes)}` : ''} · `
    : '';
  return `${time}${todo.title}`;
}

function deleteTaskButton(todo) {
  return h('button', {
    class: 'plan-edit',
    style: { color: 'var(--danger)' },
    'aria-label': 'Delete task',
    title: 'Delete task',
    onclick: () => dialog({
      title: 'Delete task?',
      body: `“${todo.title}” will be removed from this day.`,
      actions: [
        { label: 'Cancel', kind: 'ghost' },
        { label: 'Delete', kind: 'danger', onClick: () => deleteTodo(todo.id) },
      ],
    }),
    html: icon('trash', 15).outerHTML,
  });
}

function taskRow(todo, key) {
  // v16 §1.3: a canceled task is a read-only row — Canceled badge + cancel
  // comment + Undo; no checkbox/edit until it is restored.
  if (isTodoCanceled(todo)) {
    const cancelComment = String(todo.cancelComment || '').trim();
    return h('div', { class: 'task-row canceled', 'data-todo-id': String(todo.id) },
      h('div', { class: 'task-canceled-main' },
        h('div', { class: 'task-canceled-title' },
          h('span', { class: 'task-title canceled', text: todoTitle(todo) }),
          h('span', { class: 'badge badge-danger canceled-badge', text: 'Canceled' })),
        cancelComment
          ? h('div', { class: 'canceled-comment', text: `“${cancelComment}”` })
          : null),
      h('button', {
        type: 'button',
        class: 'btn btn-outline btn-sm undo-cancel-btn',
        text: 'Undo',
        onclick: () => { setTodoCanceled(todo.id, false); toast('Task restored'); },
      }),
      deleteTaskButton(todo),
    );
  }
  return h('div', { class: 'task-row', 'data-todo-id': String(todo.id) },
    checkButton({ checked: todo.done, onToggle: () => toggleTodo(todo.id, !todo.done) }),
    h('button', {
      class: `task-title ${todo.done ? 'done' : ''}`,
      style: { textAlign: 'left', padding: 0, background: 'none' },
      onclick: () => openTaskEditor({ date: key, todo }),
      text: todoTitle(todo),
    }),
    h('button', {
      class: 'plan-edit',
      'aria-label': 'Edit task',
      title: 'Edit task',
      onclick: () => openTaskEditor({ date: key, todo }),
      html: icon('pencil', 15).outerHTML,
    }),
    deleteTaskButton(todo),
  );
}

export function dayScreen(rawKey) {
  const db = store.db;
  const key = /^\d{4}-\d{2}-\d{2}$/.test(rawKey) ? rawKey : todayKey();
  const isToday = key === todayKey();
  const hobbies = db.hobbies.filter((hobby) => showsOn(hobby, key));
  // v17 §1.4: required non-occasional → Scheduled; non-required non-occasional
  // (pre-start AND non-scheduled alsoOccasional occurrences) → Optional;
  // occasional unchanged. Optional rows stay shown + loggable, never required.
  const nonOccasional = hobbies.filter((hobby) => hobby.type !== TYPES.OCCASIONAL);
  const scheduled = nonOccasional.filter((hobby) => requiredOn(hobby, key));
  const optional = nonOccasional.filter((hobby) => !requiredOn(hobby, key));
  const occasional = hobbies.filter((hobby) => hobby.type === TYPES.OCCASIONAL);
  const todos = todosFor(db, key);

  const node = h('div', null,
    header({
      // v15.2 §1.5: Gregorian title + Hijri sub-label on two lines.
      title: fullDateLabel(key),
      sub: hijriShortLabel(key, hijriAdjustments()),
      eyebrow: isToday ? 'Today' : 'Day',
      back: () => goBack('/calendar'),
      right: isToday ? null : [h('button', { class: 'btn btn-ghost btn-sm', text: 'Jump to today', onclick: () => navigate('/today') })],
    }),
    hobbies.length
      ? h('div', null,
        scheduled.length ? groupLabel('Scheduled') : null,
        ...scheduled.map((hobby) => hobbyCard(db, hobby, key, { context: 'day', onOpen: (hh) => navigate(`/hobby/${hh.id}`) })),
        occasional.length ? groupLabel('Occasional') : null,
        ...occasional.map((hobby) => hobbyCard(db, hobby, key, { context: 'day', onOpen: (hh) => navigate(`/hobby/${hh.id}`) })),
        optional.length
          ? h('div', { class: 'optional-group' },
            groupLabel('Optional'),
            h('div', { class: 'optional-group-hint small muted', text: 'Logging these is optional — it never counts as missed.' }),
            ...optional.map((hobby) => optionalHobbyCard(db, hobby, key)))
          : null,
      )
      : h('div', { class: 'card' }, emptyHint('No hobbies for this day.')),
    h('div', { style: { height: '12px' } }),
    h('div', { class: 'card' },
      h('div', { class: 'card-title', text: 'Tasks' }),
      todos.length
        ? h('div', { class: 'stack', style: { gap: '6px', marginTop: '6px' } }, todos.map((todo) => taskRow(todo, key)))
        : h('div', { class: 'empty', text: 'No tasks for this day.' }),
      h('button', {
        class: 'btn btn-ghost btn-sm btn-block',
        style: { marginTop: '8px' },
        text: '+ Add task',
        onclick: () => openTaskEditor({ date: key }),
      }),
    ),
    h('div', { style: { height: '12px' } }),
    dayDetail(db, key, { showHead: false }),
    h('div', { style: { height: '12px' } }),
  );
  return { node, wide: false };
}
