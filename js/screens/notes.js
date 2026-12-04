// Notes list (standalone + project notes).

import { h } from '../dom.js';
import { icon } from '../icons.js';
import { relativeTime } from '../dates.js';
import { header } from '../components.js';
import { createNote, noteProgress, store } from '../store.js';
import { navigate } from '../router.js';

function noteCard(note) {
  const project = note.projectId ? store.db.projectsById.get(note.projectId) : null;
  const rows = store.db.noteRowsByNote.get(note.id) || [];
  const progress = noteProgress(note.id);
  const preview = rows.filter((r) => !r.done).slice(0, 2).map((r) => r.text).filter(Boolean);
  return h('button', {
    class: 'card note-card',
    onclick: () => navigate(`/notes/${note.id}`),
  },
  h('span', { class: 'note-main' },
    h('span', { class: 'note-title-row' },
      h('span', { class: 'note-title', text: note.title }),
      h('span', { class: `badge ${project ? 'badge-primary' : 'badge-neutral'}`, text: project ? 'project' : 'standalone' })),
    preview.length
      ? h('span', { class: 'note-preview', text: preview.map((t) => `○ ${t}`).join('   ') })
      : h('span', { class: 'note-preview', text: progress.total ? 'All items done 🎉' : 'Empty note' }),
    h('span', { class: 'note-meta', text: `${progress.done}/${progress.total} done · ${relativeTime(note.updatedAt || note.createdAt)}` })),
  h('span', { class: 'note-progress-ring', text: `${progress.done}/${progress.total}` }),
  h('span', { style: { color: 'var(--text-3)', display: 'inline-flex' }, html: icon('chevronRight', 18).outerHTML }),
  );
}

export function notesScreen() {
  const notes = [...store.db.notes].sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt) || b.id - a.id);
  const newNote = () => {
    const id = createNote({ title: 'Untitled note' });
    if (id) navigate(`/notes/${id}`);
  };
  const node = h('div', null,
    header({
      eyebrow: 'Notes & checklists',
      title: 'Notes',
      right: [
        h('button', { class: 'btn btn-outline btn-sm', text: 'Projects', onclick: () => navigate('/projects') }),
        h('button', { class: 'btn btn-primary btn-sm', text: '+ New note', onclick: newNote }),
      ],
    }),
    notes.length
      ? h('div', null, notes.map((note) => noteCard(note)))
      : h('div', { class: 'card' },
        h('div', { class: 'empty', text: 'No notes yet. Project notes appear here automatically.' }),
        h('div', { style: { display: 'flex', justifyContent: 'center', paddingBottom: '14px' } },
          h('button', { class: 'btn btn-primary', text: '+ New note', onclick: newNote }))),
    h('div', { style: { height: '16px' } }),
  );
  return { node, wide: false };
}
