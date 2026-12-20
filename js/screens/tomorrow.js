// Tomorrow — the phone's dedicated next-day screen: plan + tasks only.

import { h } from '../dom.js';
import { icon } from '../icons.js';
import { addDays, fullDateLabel, minutesToLabel, todayKey } from '../dates.js';
import { hijriShortLabel } from '../hijri.js';
import {
  TYPES, cancellationFor, effectiveTimes, isHobbyCanceled, isTodoCanceled, scheduledOn, subtasksOf,
  todosFor,
} from '../logic.js';
import { checkButton, emptyHint, groupLabel, header } from '../components.js';
import { openCommonSelectionDialog, openHobbyTimeDialog } from '../day-dialogs.js';
import { toggleTodo, deleteTodo, hijriAdjustments, store } from '../store.js';
import { openTaskEditor } from '../screens/task-editor.js';
import { goBack, navigate } from '../router.js';

function planRow(db, hobby, key) {
  const times = effectiveTimes(db, hobby, key);
  const subs = subtasksOf(db, hobby.id);
  const isCommon = hobby.type === TYPES.COMMON_TASKS;
  const chosen = [...(db.selections.get(`${hobby.id}|${key}`) || [])];
  const canceled = isHobbyCanceled(db, hobby, key);
  const cancelComment = canceled ? String(cancellationFor(db, hobby.id, key)?.comment || '').trim() : '';
  // v16 §3.1: SUBTASKS uses per-subtask alarms — no single hobby-level time.
  const timePrefix = hobby.type === TYPES.SUBTASKS || times.start == null
    ? ''
    : `${minutesToLabel(times.start)}${times.end != null ? ` – ${minutesToLabel(times.end)}` : ''} · `;
  const titleText = `${timePrefix}${hobby.name}`;
  // v16 §1.3: canceled rows stay visible (badge + comment) but are display-only.
  if (canceled) {
    return h('div', { class: 'plan-row canceled', 'data-hobby-id': String(hobby.id) },
      h('span', { style: { fontSize: '16px', width: '20px', textAlign: 'center' }, text: hobby.icon || '•' }),
      h('div', { class: 'plan-text canceled-text' },
        h('span', { class: 'plan-canceled-line' },
          h('span', { class: 'plan-title-text', text: titleText }),
          h('span', { class: 'badge badge-danger canceled-badge', text: 'Canceled' })),
        cancelComment ? h('div', { class: 'canceled-comment', text: `“${cancelComment}”` }) : null));
  }
  return h('div', { class: 'plan-row', 'data-hobby-id': String(hobby.id) },
    h('span', { style: { fontSize: '16px', width: '20px', textAlign: 'center' }, text: hobby.icon || '•' }),
    h('button', {
      class: 'plan-text',
      style: { textAlign: 'left', padding: 0 },
      onclick: () => navigate(`/hobby/${hobby.id}`),
      text: titleText,
    }),
    isCommon
      ? h('div', { class: 'row', style: { gap: '6px' } },
        h('span', { class: 'badge badge-primary', text: `${chosen.length}/${subs.length || chosen.length}` }),
        h('button', {
          class: 'plan-edit',
          'aria-label': 'Choose items',
          onclick: () => openCommonSelectionDialog(hobby, key),
          html: icon('list', 16).outerHTML,
        }))
      : h('span', { class: 'section-caption', text: subs.length ? `${subs.length} subtasks` : '' }),
    // v16 §3.1: no per-day time override for SUBTASKS (per-subtask alarms).
    hobby.type !== TYPES.SUBTASKS
      ? h('button', {
        class: 'plan-edit',
        'aria-label': 'Change time for tomorrow only',
        title: 'Change time for tomorrow only',
        onclick: () => openHobbyTimeDialog(hobby, key, { label: 'Time · tomorrow only' }),
        html: icon('pencil', 15).outerHTML,
      })
      : null,
  );
}

function taskRow(todo, key) {
  const titleText = `${todo.timeMinutes != null ? `${minutesToLabel(todo.timeMinutes)} · ` : ''}${todo.title}`;
  // v16 §1.3: a canceled task is display-only here (badge + comment, no toggle).
  if (isTodoCanceled(todo)) {
    const cancelComment = String(todo.cancelComment || '').trim();
    return h('div', { class: 'plan-row canceled task-plan-row', 'data-todo-id': String(todo.id) },
      h('span', { style: { width: '20px', textAlign: 'center', fontSize: '15px' }, text: '📋' }),
      h('div', { class: 'plan-text canceled-text' },
        h('span', { class: 'plan-canceled-line' },
          h('span', { class: 'plan-title-text', text: titleText }),
          h('span', { class: 'badge badge-danger canceled-badge', text: 'Canceled' })),
        cancelComment ? h('div', { class: 'canceled-comment', text: `“${cancelComment}”` }) : null),
      h('button', {
        class: 'plan-edit',
        style: { color: 'var(--danger)' },
        'aria-label': 'Delete task',
        onclick: () => deleteTodo(todo.id),
        html: icon('trash', 15).outerHTML,
      }),
    );
  }
  return h('div', { class: 'plan-row task-plan-row', 'data-todo-id': String(todo.id) },
    h('span', { style: { width: '20px', textAlign: 'center', fontSize: '15px' }, text: '📋' }),
    h('button', {
      class: `plan-text ${todo.done ? 'done' : ''}`,
      style: { textAlign: 'left', padding: 0 },
      onclick: () => openTaskEditor({ date: key, todo }),
      text: titleText,
    }),
    checkButton({ checked: todo.done, onToggle: () => toggleTodo(todo.id, !todo.done) }),
    h('button', {
      class: 'plan-edit',
      'aria-label': 'Edit task',
      onclick: () => openTaskEditor({ date: key, todo }),
      html: icon('pencil', 15).outerHTML,
    }),
    h('button', {
      class: 'plan-edit',
      style: { color: 'var(--danger)' },
      'aria-label': 'Delete task',
      onclick: () => deleteTodo(todo.id),
      html: icon('trash', 15).outerHTML,
    }),
  );
}

export function tomorrowScreen() {
  const db = store.db;
  const key = addDays(todayKey(), 1);
  const items = db.hobbies.filter((hobby) => hobby.type !== TYPES.OCCASIONAL && scheduledOn(hobby, key));
  const common = items.filter((hobby) => hobby.type === TYPES.COMMON_TASKS);
  const other = items.filter((hobby) => hobby.type !== TYPES.COMMON_TASKS);
  const todos = todosFor(db, key);

  const node = h('div', null,
    header({
      // v15.2 §1.5: Gregorian title + Hijri sub-label on two lines.
      title: fullDateLabel(key),
      sub: hijriShortLabel(key, hijriAdjustments()),
      eyebrow: 'Tomorrow',
      back: () => goBack('/today'),
    }),
    h('div', { class: 'card' },
      h('div', { class: 'card-head' },
        h('div', { class: 'card-title', text: 'Tomorrow’s plan' }),
        h('span', { class: 'section-caption', text: `${other.length + common.length + todos.length} items` })),
      other.length ? h('div', { style: { marginTop: '6px' } }, groupLabel('Scheduled'), other.map((hobby) => planRow(db, hobby, key))) : null,
      common.length ? h('div', null, groupLabel('Common tasks'), common.map((hobby) => planRow(db, hobby, key))) : null,
      h('div', null, groupLabel('Tasks'),
        todos.length ? todos.map((todo) => taskRow(todo, key)) : h('div', { class: 'small muted', style: { padding: '4px 0' }, text: 'No tasks yet.' })),
      h('button', {
        class: 'btn btn-ghost btn-sm btn-block',
        style: { marginTop: '8px' },
        text: '+ Add task',
        onclick: () => openTaskEditor({ date: key }),
      }),
      !items.length && !todos.length ? emptyHint('Nothing scheduled tomorrow yet.') : null,
    ),
    h('div', { style: { height: '12px' } }),
  );
  return { node, wide: false };
}
