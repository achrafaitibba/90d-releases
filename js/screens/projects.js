// Projects list — entry point of the project-management area.

import { h } from '../dom.js';
import { icon } from '../icons.js';
import { datetimeLabel, relativeTime } from '../dates.js';
import { header } from '../components.js';
import { noteProgress, projectLastActivityAt, projectsOrdered, setProjectPinned, statusCounts, store } from '../store.js';
import { openProjectEditor } from '../project-dialogs.js';
import { navigate } from '../router.js';

function projectCard(project) {
  const counts = statusCounts(project);
  const tickets = store.db.tickets.filter((t) => t.projectId === project.id);
  const note = project.noteId ? store.db.notesById.get(project.noteId) : null;
  const progress = note ? noteProgress(note.id) : { done: 0, total: 0 };
  const lastActivity = projectLastActivityAt(project);
  const open = () => navigate(`/projects/${project.id}`);
  return h('div', {
    class: `card project-card ${project.pinned ? 'pinned' : ''}`,
    role: 'button',
    tabindex: '0',
    onclick: open,
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } },
  },
  h('span', { class: 'project-color', style: { background: project.color || '#16A34A' } }),
  h('span', { class: 'project-main' },
    h('span', { class: 'project-title-row' },
      project.pinned ? h('span', { class: 'pin-marker', title: 'Pinned', text: '📌' }) : null,
      h('span', { class: 'project-name', text: project.name }),
      h('span', { class: 'badge badge-neutral', text: `${tickets.length} ticket${tickets.length === 1 ? '' : 's'}` })),
    project.description ? h('span', { class: 'project-desc', text: project.description }) : null,
    h('span', { class: 'status-chips' }, project.statuses.map((status) => h('span', {
      class: 'status-chip',
      text: `${status.name} ${counts.get(status.id) || 0}`,
    }))),
    h('span', { class: 'project-last-edited', title: datetimeLabel(lastActivity), text: `edited ${relativeTime(lastActivity)}` }),
    note
      ? h('span', { class: 'project-note-line', text: `📝 Note · ${progress.done}/${progress.total} done · ${relativeTime(note.updatedAt || note.createdAt)}` })
      : null),
  h('button', {
    type: 'button',
    class: `icon-btn project-pin-btn ${project.pinned ? 'pinned' : ''}`,
    'aria-label': project.pinned ? `Unpin ${project.name}` : `Pin ${project.name}`,
    'aria-pressed': project.pinned ? 'true' : 'false',
    title: project.pinned ? 'Unpin project' : 'Pin project',
    text: '📌',
    onclick: (event) => {
      event.stopPropagation();
      setProjectPinned(project.id, !project.pinned);
    },
  }),
  h('span', { style: { color: 'var(--text-3)', display: 'inline-flex' }, html: icon('chevronRight', 18).outerHTML }),
  );
}

export function projectsScreen() {
  // v13: pinned projects first, then by last activity (newest first):
  // max(project, its note, newest ticket).
  const projects = projectsOrdered();

  const node = h('div', null,
    header({
      eyebrow: 'Project management',
      title: 'Projects',
      right: [
        h('button', { class: 'btn btn-outline btn-sm', text: 'Notes', onclick: () => navigate('/notes') }),
        h('button', { class: 'btn btn-primary btn-sm', text: '+ New project', onclick: () => openProjectEditor({}) }),
      ],
    }),
    projects.length
      ? h('div', null, projects.map((project) => projectCard(project)))
      : h('div', { class: 'card' },
        h('div', { class: 'empty', text: 'No projects yet. Create one and its task note will be created automatically.' }),
        h('div', { style: { display: 'flex', justifyContent: 'center', paddingBottom: '14px' } },
          h('button', { class: 'btn btn-primary', text: '+ New project', onclick: () => openProjectEditor({}) }))),
    h('div', { style: { height: '16px' } }),
  );
  return { node, wide: false };
}
