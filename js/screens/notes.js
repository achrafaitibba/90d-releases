// Notes list (standalone + project notes): search, filters, labels, manual
// ordering and the Cards / Compact views. Compact flattens the notes' task rows
// into one list (note name + project name on every row); clicking a row opens
// the task/ticket popup, clicking the note name opens the note editor.
//
// UI-only state lives at module level (like screens/hobbies.js) because the app
// shell re-renders a screen function on every store change.

import { h, requestRender } from '../dom.js';
import { icon } from '../icons.js';
import { relativeTime } from '../dates.js';
import { header, labelChip, labelChips, priorityBadge } from '../components.js';
import {
  createNote, noteMatchesQuery, noteProgress, reorderNotes, store, toggleNoteRow,
} from '../store.js';
import { openLabelsManager, openNoteRowEditor } from '../project-dialogs.js';
import { navigate } from '../router.js';

let query = '';
let filter = 'ALL';        // ALL | STANDALONE | PROJECT
let sortMode = 'EDITED';   // EDITED | MANUAL
let view = 'CARDS';        // CARDS | COMPACT
const labelFilters = new Set();

const FILTERS = [
  ['ALL', 'All'],
  ['STANDALONE', 'Independents'],
  ['PROJECT', 'Project notes'],
];
const SORTS = [
  ['EDITED', 'Last edited'],
  ['MANUAL', 'Manual'],
];
const VIEWS = [
  ['CARDS', 'Notes'],
  ['COMPACT', 'All tasks'],
];

const editedAt = (note) => note.updatedAt || note.createdAt || 0;
const manualCompare = (a, b) => ((a.sortOrder ?? 0) - (b.sortOrder ?? 0))
  || (editedAt(b) - editedAt(a))
  || (b.id - a.id);
const editedCompare = (a, b) => (editedAt(b) - editedAt(a)) || (b.id - a.id);

/** Notes matching the current search / type / label filters, in the chosen order. */
function visibleNotes() {
  const labelIds = [...labelFilters];
  return store.db.notes
    .filter((note) => noteMatchesQuery(note, { query, filter, labelIds }))
    .sort(sortMode === 'MANUAL' ? manualCompare : editedCompare);
}

/**
 * Manual reorder while filters are active: swap the clicked note with its
 * previous/next *visible* neighbour inside the full manual order, so the two
 * notes trade places without disturbing hidden notes.
 */
function moveNote(noteId, delta, visible) {
  const visibleIds = visible.map((note) => note.id);
  const index = visibleIds.indexOf(noteId);
  const neighbourId = visibleIds[index + delta];
  if (neighbourId == null) return;
  const fullOrder = [...store.db.notes].sort(manualCompare).map((note) => note.id);
  const from = fullOrder.indexOf(noteId);
  const to = fullOrder.indexOf(neighbourId);
  if (from < 0 || to < 0) return;
  [fullOrder[from], fullOrder[to]] = [fullOrder[to], fullOrder[from]];
  reorderNotes(fullOrder);
}

function reorderControl(note, visible, index) {
  const move = (delta) => (event) => {
    event.stopPropagation();
    moveNote(note.id, delta, visible);
  };
  return h('span', { class: 'reorder' },
    h('button', {
      type: 'button',
      class: 'reorder-up',
      'aria-label': 'Move note up',
      title: 'Move up',
      disabled: index <= 0,
      onclick: move(-1),
      html: icon('chevronUp', 15).outerHTML,
    }),
    h('button', {
      type: 'button',
      class: 'reorder-down',
      'aria-label': 'Move note down',
      title: 'Move down',
      disabled: index >= visible.length - 1,
      onclick: move(1),
      html: icon('chevronDown', 15).outerHTML,
    }));
}

const chevron = () => h('span', { class: 'note-chevron', html: icon('chevronRight', 18).outerHTML });

function noteCard(note, visible, index) {
  const project = note.projectId ? store.db.projectsById.get(note.projectId) : null;
  const rows = store.db.noteRowsByNote.get(note.id) || [];
  const progress = noteProgress(note.id);
  const preview = rows.filter((r) => !r.done).slice(0, 2).map((r) => r.text).filter(Boolean);
  return h('button', {
    class: 'card note-card',
    'data-note-id': String(note.id),
    onclick: () => navigate(`/notes/${note.id}`),
  },
  h('span', { class: 'note-main' },
    h('span', { class: 'note-title-row' },
      h('span', { class: 'note-title', text: note.title }),
      h('span', { class: `badge ${project ? 'badge-primary' : 'badge-neutral'}`, text: project ? 'project' : 'standalone' })),
    preview.length
      ? h('span', { class: 'note-preview', text: preview.map((t) => `○ ${t}`).join('   ') })
      : h('span', { class: 'note-preview', text: progress.total ? 'All items done 🎉' : 'Empty note' }),
    h('span', { class: 'note-meta', text: `${progress.done}/${progress.total} done · ${relativeTime(editedAt(note))}` })),
  h('span', { class: 'note-progress-ring', text: `${progress.done}/${progress.total}` }),
  sortMode === 'MANUAL' ? reorderControl(note, visible, index) : chevron(),
  );
}

/**
 * One flat task row of the Compact view: checkbox, task text (opens the task /
 * ticket popup), the labels/priority of the task, its note name and the project
 * name. Rows of every matching note are listed together, in the note order.
 */
function compactRow(entry) {
  const { row, note, project } = entry;
  const done = Boolean(row.done);
  const badge = priorityBadge(row.priority);
  const chips = labelChips(row.labelIds);
  return h('div', {
    class: `compact-task ${done ? 'done' : ''}`,
    'data-note-id': String(note.id),
    'data-row-id': String(row.id),
  },
  h('input', {
    type: 'checkbox',
    class: 'compact-task-check',
    checked: done,
    'aria-label': done ? 'Mark as not done' : 'Mark as done',
    onchange: () => toggleNoteRow(row.id),
  }),
  h('button', {
    type: 'button',
    class: 'compact-task-main',
    title: 'Open task options',
    onclick: () => openNoteRowEditor({ row }),
  },
  h('span', { class: 'compact-task-line' },
    badge,
    h('span', { class: 'compact-task-text', text: row.text }),
    (row.details || '').trim() ? h('span', { class: 'compact-task-details', html: icon('info', 11).outerHTML }) : null,
    chips.length ? h('span', { class: 'compact-task-labels' }, chips) : null)),
  h('button', {
    type: 'button',
    class: 'compact-note-link',
    title: `Open note “${note.title}”`,
    onclick: (event) => { event.stopPropagation(); navigate(`/notes/${note.id}`); },
  },
  h('span', { class: 'compact-note-name', text: note.title }),
  h('span', { class: 'compact-project', text: project ? project.name : 'Standalone' })),
  );
}

/** Flat task rows for the matching notes, keeping the current note order. */
function compactRows(notes) {
  const entries = [];
  for (const note of notes) {
    const project = note.projectId ? store.db.projectsById.get(note.projectId) : null;
    const rows = (store.db.noteRowsByNote.get(note.id) || [])
      .filter((row) => String(row.text || '').trim());
    for (const row of rows) entries.push({ row, note, project });
  }
  return entries;
}

function segmented({ label, className, options, value, attr, onPick }) {
  return h('div', { class: `segmented ${className}`, role: 'group', 'aria-label': label },
    options.map(([optionValue, optionLabel]) => h('button', {
      type: 'button',
      class: `segment ${value === optionValue ? 'active' : ''}`,
      [attr]: optionValue,
      'aria-pressed': value === optionValue ? 'true' : 'false',
      text: optionLabel,
      onclick: () => onPick(optionValue),
    })));
}

/** Multi-select OR label filter chips; hidden entirely when the registry is empty. */
function labelFilterBar() {
  const labels = [...store.db.labels].sort((a, b) => a.name.localeCompare(b.name));
  if (!labels.length) return null;
  const clear = labelFilters.size
    ? h('button', {
      type: 'button',
      class: 'chip-toggle filter-clear',
      text: 'Clear',
      onclick: () => { labelFilters.clear(); requestRender(); },
    })
    : null;
  return h('div', { class: 'label-row filter-bar notes-label-filter' },
    h('span', { class: 'filter-bar-label', text: 'Labels' }),
    labels.map((label) => {
      const active = labelFilters.has(label.id);
      return h('button', {
        type: 'button',
        class: `chip-toggle label-toggle ${active ? 'active' : ''}`,
        'data-label-id': String(label.id),
        'aria-pressed': active ? 'true' : 'false',
        onclick: () => {
          if (active) labelFilters.delete(label.id);
          else labelFilters.add(label.id);
          requestRender();
        },
      }, labelChip(label));
    }),
    clear);
}

export function notesScreen() {
  const notes = visibleNotes();
  const newNote = () => {
    const id = createNote({ title: 'Untitled note' });
    if (id) navigate(`/notes/${id}`);
  };

  const search = h('input', {
    class: 'search-input notes-search',
    type: 'search',
    placeholder: 'Search notes, rows or projects…',
    value: query,
    'data-focus': 'notes-search',
    'aria-label': 'Search notes',
  });
  search.addEventListener('input', () => {
    query = search.value;
    requestRender();
  });

  const filterControl = segmented({
    label: 'Note type filter',
    className: 'notes-filter',
    options: FILTERS,
    value: filter,
    attr: 'data-filter',
    onPick: (value) => { filter = value; requestRender(); },
  });
  const sortControl = segmented({
    label: 'Sort notes',
    className: 'notes-sort',
    options: SORTS,
    value: sortMode,
    attr: 'data-sort',
    onPick: (value) => { sortMode = value; requestRender(); },
  });
  const viewControl = segmented({
    label: 'Note view',
    className: 'notes-view',
    options: VIEWS,
    value: view,
    attr: 'data-view',
    onPick: (value) => { view = value; requestRender(); },
  });

  const labelBar = labelFilterBar();
  const hasAnyNotes = store.db.notes.length > 0;
  const tasks = compactRows(notes);
  // All-tasks view: notes that have no rows yet stay listed as empty rows so
  // they can still be opened; project + standalone notes with rows are flat.
  const emptyNotes = notes.filter((note) => (store.db.noteRowsByNote.get(note.id) || [])
    .every((row) => !String(row.text || '').trim()));
  const emptyAll = h('div', { class: 'card' },
    h('div', { class: 'empty', text: 'No notes yet. Project notes appear here automatically.' }),
    h('div', { style: { display: 'flex', justifyContent: 'center', paddingBottom: '14px' } },
      h('button', { class: 'btn btn-primary', text: '+ New note', onclick: newNote })));
  const noMatches = h('div', { class: 'card' },
    h('div', { class: 'empty', text: 'No notes match the current search or filters.' }),
    h('div', { style: { display: 'flex', justifyContent: 'center', paddingBottom: '14px' } },
      h('button', {
        class: 'btn btn-ghost btn-sm',
        text: 'Clear filters',
        onclick: () => {
          query = '';
          filter = 'ALL';
          labelFilters.clear();
          requestRender();
        },
      })));

  const node = h('div', null,
    header({
      eyebrow: 'Notes & checklists',
      title: 'Notes',
      right: [
        h('button', { class: 'btn btn-outline btn-sm', text: 'Projects', onclick: () => navigate('/projects') }),
        h('button', {
          class: 'btn btn-outline btn-sm labels-manage-btn',
          title: 'Manage labels',
          onclick: () => openLabelsManager(),
        }, icon('tag', 14), h('span', { text: 'Labels' })),
        h('button', { class: 'btn btn-primary btn-sm', text: '+ New note', onclick: newNote }),
      ],
    }),
    hasAnyNotes
      ? h('div', null,
        h('div', { class: 'search-wrap' },
          h('span', { class: 'search-icon', html: icon('search', 17).outerHTML }),
          search),
        h('div', { class: 'notes-toolbar' },
          filterControl,
          h('div', { class: 'notes-toolbar-controls' }, sortControl, viewControl)),
        labelBar,
        notes.length
          ? (view === 'COMPACT'
            ? h('div', { class: 'card compact-tasks', 'data-view': 'compact' },
              tasks.length
                ? h('div', { class: 'compact-task-list' }, tasks.map((entry) => compactRow(entry)))
                : h('div', { class: 'empty', text: 'No tasks yet in the listed notes.' }),
              emptyNotes.length
                ? h('div', { class: 'compact-empty-notes' },
                  h('div', { class: 'group-label', text: 'Notes without tasks' }),
                  emptyNotes.map((note) => {
                    const project = note.projectId ? store.db.projectsById.get(note.projectId) : null;
                    return h('button', {
                      type: 'button',
                      class: 'compact-empty-note',
                      'data-note-id': String(note.id),
                      onclick: () => navigate(`/notes/${note.id}`),
                    },
                    h('span', { class: 'compact-note-name', text: note.title }),
                    h('span', { class: 'compact-project', text: project ? project.name : 'Standalone' }));
                  }))
                : null)
            : h('div', { 'data-view': 'cards' }, notes.map((note, index) => noteCard(note, notes, index))))
          : noMatches)
      : emptyAll,
    h('div', { style: { height: '16px' } }),
  );
  return { node, wide: false };
}
