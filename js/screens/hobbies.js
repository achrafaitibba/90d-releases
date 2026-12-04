// Hobbies list: search, type filters, task library and the reorderable list.

import { h, requestRender } from '../dom.js';
import { icon } from '../icons.js';
import { TYPES, TYPE_LABELS, scheduleLine, subtasksOf } from '../logic.js';
import { emojiTile, header, typeBadge } from '../components.js';
import { reorderHobbies, store } from '../store.js';
import { openLibraryEditor } from '../screens/task-editor.js';
import { navigate } from '../router.js';

let query = '';
let filter = 'ALL';
let libraryOpen = false;

const FILTERS = [
  ['ALL', 'All'],
  ['CHECK_IN', 'Check-in'],
  ['QUANTITY', 'Quantity'],
  ['SUBTASKS', 'Subtasks'],
  ['OCCASIONAL', 'Occasional'],
];

function rowSubtitle(db, hobby) {
  if (hobby.type === TYPES.OCCASIONAL) return 'No schedule';
  const line = scheduleLine(hobby);
  if (hobby.type === TYPES.SUBTASKS) {
    const n = subtasksOf(db, hobby.id).length;
    return n ? `${line} · ${n} subtasks` : line;
  }
  if (hobby.type === TYPES.COMMON_TASKS && hobby.alsoOccasional) return `${line} · also occasional`;
  return line;
}

function hobbyRow(db, hobby, { reorder = false } = {}) {
  return h('button', {
    class: 'list-row',
    onclick: () => navigate(`/hobby/${hobby.id}`),
  },
  emojiTile(hobby, 40),
  h('span', { class: 'list-row-main' },
    h('span', { class: 'list-row-title', text: hobby.name }),
    h('span', { class: 'list-row-sub', text: rowSubtitle(db, hobby) })),
  typeBadge(hobby.type),
  reorder
    ? h('span', { class: 'reorder' },
      h('button', {
        'aria-label': 'Move up',
        onclick: (e) => {
          e.stopPropagation();
          const ids = db.hobbies.map((x) => x.id);
          const i = ids.indexOf(hobby.id);
          if (i > 0) {
            [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]];
            reorderHobbies(ids);
          }
        },
        html: icon('chevronUp', 15).outerHTML,
      }),
      h('button', {
        'aria-label': 'Move down',
        onclick: (e) => {
          e.stopPropagation();
          const ids = db.hobbies.map((x) => x.id);
          const i = ids.indexOf(hobby.id);
          if (i >= 0 && i < ids.length - 1) {
            [ids[i + 1], ids[i]] = [ids[i], ids[i + 1]];
            reorderHobbies(ids);
          }
        },
        html: icon('chevronDown', 15).outerHTML,
      }))
    : h('span', { style: { color: 'var(--text-3)', display: 'inline-flex' }, html: icon('chevronRight', 17).outerHTML }),
  );
}

function libraryCard(db) {
  const tasks = db.libraryTasks || [];
  return h('div', { class: 'card collapsible' },
    h('button', {
      class: 'collapsible-head',
      'aria-expanded': libraryOpen ? 'true' : 'false',
      onclick: () => { libraryOpen = !libraryOpen; requestRender(); },
    },
    h('span', { class: 'card-title', text: 'Task library' }),
    h('span', { class: 'section-caption', text: `${tasks.length} saved · tap to ${libraryOpen ? 'collapse' : 'expand'}` })),
    libraryOpen
      ? h('div', { class: 'collapsible-body' },
        tasks.length
          ? h('div', { class: 'stack', style: { gap: '8px' } }, tasks.map((task) => h('div', { class: 'row', style: { gap: '10px', alignItems: 'flex-start' } },
            h('span', { style: { fontSize: '16px' }, text: '🗂' }),
            h('div', { class: 'grow' },
              h('div', { style: { fontWeight: '600', fontSize: '14px' }, text: task.title }),
              task.timeMinutes != null ? h('div', { class: 'small muted', text: `${String(Math.floor(task.timeMinutes / 60)).padStart(2, '0')}:${String(task.timeMinutes % 60).padStart(2, '0')}` }) : null,
              task.details ? h('div', { class: 'small', style: { color: 'var(--text-3)', marginTop: '2px' }, text: task.details }) : null),
            h('button', {
              class: 'plan-edit',
              'aria-label': 'Edit saved task',
              onclick: () => openLibraryEditor({ task }),
              html: icon('pencil', 15).outerHTML,
            }))))
          : h('div', { class: 'empty', text: 'No saved tasks yet.' }),
        h('button', {
          class: 'btn btn-ghost btn-sm',
          style: { alignSelf: 'center', marginTop: '4px' },
          text: '+ Save task',
          onclick: () => openLibraryEditor({}),
        }))
      : null,
  );
}

export function hobbiesScreen() {
  const db = store.db;
  const q = query.trim().toLowerCase();
  const filtered = db.hobbies.filter((hobby) => {
    if (filter !== 'ALL' && hobby.type !== filter) return false;
    if (!q) return true;
    return hobby.name.toLowerCase().includes(q);
  });
  const scheduled = filtered.filter((hobby) => hobby.type !== TYPES.OCCASIONAL);
  const occasional = filtered.filter((hobby) => hobby.type === TYPES.OCCASIONAL);

  const search = h('input', {
    class: 'search-input',
    type: 'search',
    placeholder: 'Search hobbies…',
    value: query,
    'data-focus': 'hobby-search',
    'aria-label': 'Search hobbies',
  });
  search.addEventListener('input', () => {
    query = search.value;
    requestRender();
  });

  const chips = h('div', { class: 'chip-row' }, FILTERS.map(([value, label]) => h('button', {
    class: `chip ${filter === value ? 'active' : ''}`,
    text: label,
    onclick: () => { filter = value; requestRender(); },
  })));

  const canReorder = !q && filter === 'ALL';
  const node = h('div', null,
    header({
      eyebrow: `${db.hobbies.length} hobbies`,
      title: 'Hobbies',
      right: [h('button', { class: 'btn btn-primary btn-sm', text: '+ New hobby', onclick: () => navigate('/new-hobby') })],
    }),
    libraryCard(db),
    h('div', { style: { height: '14px' } }),
    h('div', { class: 'search-wrap' },
      h('span', { class: 'search-icon', html: icon('search', 17).outerHTML }),
      search),
    h('div', { style: { height: '10px' } }),
    chips,
    h('div', { style: { height: '6px' } }),
    filtered.length
      ? h('div', null,
        scheduled.length ? h('div', null, h('div', { class: 'group-label', text: 'Scheduled' }), h('div', { class: 'list-card card flush' }, scheduled.map((hobby) => hobbyRow(db, hobby, { reorder: canReorder })))) : null,
        occasional.length ? h('div', null, h('div', { class: 'group-label', text: 'Occasional' }), h('div', { class: 'list-card card flush' }, occasional.map((hobby) => hobbyRow(db, hobby, { reorder: canReorder })))) : null,
      )
      : h('div', { class: 'card' }, h('div', { class: 'empty', text: 'No hobbies match.' })),
    h('div', { style: { height: '12px' } }),
  );
  return { node, wide: false };
}
