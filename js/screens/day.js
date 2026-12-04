// Day screen: a full day — hobbies for that date, rating, notes, activity and
// editable tasks (past days included, exactly like the phone's day editor).

import { h, dialog } from '../dom.js';
import { icon } from '../icons.js';
import { fullDateLabel, todayKey, minutesToLabel } from '../dates.js';
import { TYPES, showsOn, todosFor } from '../logic.js';
import { checkButton, emptyHint, groupLabel, header, hobbyCard } from '../components.js';
import { dayDetail } from '../dayview.js';
import { deleteTodo, store, toggleTodo } from '../store.js';
import { openTaskEditor } from '../screens/task-editor.js';
import { goBack, navigate } from '../router.js';

function taskRow(todo, key) {
  return h('div', { class: 'task-row' },
    checkButton({ checked: todo.done, onToggle: () => toggleTodo(todo.id, !todo.done) }),
    h('button', {
      class: `task-title ${todo.done ? 'done' : ''}`,
      style: { textAlign: 'left', padding: 0, background: 'none' },
      onclick: () => openTaskEditor({ date: key, todo }),
      text: `${todo.timeMinutes != null ? `${minutesToLabel(todo.timeMinutes)}${todo.endTimeMinutes != null ? ` – ${minutesToLabel(todo.endTimeMinutes)}` : ''} · ` : ''}${todo.title}`,
    }),
    h('button', {
      class: 'plan-edit',
      'aria-label': 'Edit task',
      title: 'Edit task',
      onclick: () => openTaskEditor({ date: key, todo }),
      html: icon('pencil', 15).outerHTML,
    }),
    h('button', {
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
    }),
  );
}

export function dayScreen(rawKey) {
  const db = store.db;
  const key = /^\d{4}-\d{2}-\d{2}$/.test(rawKey) ? rawKey : todayKey();
  const isToday = key === todayKey();
  const hobbies = db.hobbies.filter((hobby) => showsOn(hobby, key));
  const scheduled = hobbies.filter((hobby) => hobby.type !== TYPES.OCCASIONAL);
  const occasional = hobbies.filter((hobby) => hobby.type === TYPES.OCCASIONAL);
  const todos = todosFor(db, key);

  const node = h('div', null,
    header({
      title: fullDateLabel(key),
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
