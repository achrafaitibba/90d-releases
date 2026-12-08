// Project board — label filter bar + one column per editable status.

import { h, requestRender } from '../dom.js';
import { icon } from '../icons.js';
import { datetimeLabel, relativeTime } from '../dates.js';
import { header, labelChip, labelChips, priorityBadge } from '../components.js';
import { noteProgress, store, ticketsForStatus } from '../store.js';
import { openLabelsManager, openProjectEditor, openTicketEditor } from '../project-dialogs.js';
import { goBack, navigate } from '../router.js';

// Multi-select label filter (OR over ticket.labelIds); survives re-renders.
const labelFilter = new Set();

function matchesLabelFilter(ticket) {
  if (!labelFilter.size) return true;
  const ids = Array.isArray(ticket.labelIds) ? ticket.labelIds : [];
  return ids.some((id) => labelFilter.has(Number(id)));
}

function labelFilterBar() {
  const labels = [...store.db.labels].sort((a, b) => a.name.localeCompare(b.name));
  if (!labels.length) return null;
  const clear = labelFilter.size
    ? h('button', {
      type: 'button',
      class: 'chip-toggle filter-clear',
      text: 'Clear',
      onclick: () => { labelFilter.clear(); requestRender(); },
    })
    : null;
  return h('div', { class: 'label-row filter-bar board-label-filter' },
    h('span', { class: 'filter-bar-label', text: 'Labels' }),
    h('button', {
      type: 'button',
      class: 'chip-toggle board-labels-manage-btn',
      title: 'Manage labels',
      onclick: () => openLabelsManager(),
      html: `${icon('tag', 12).outerHTML}<span>Edit</span>`,
    }),
    labels.map((label) => {
      const active = labelFilter.has(label.id);
      return h('button', {
        type: 'button',
        class: `chip-toggle label-toggle ${active ? 'active' : ''}`,
        'data-label-id': String(label.id),
        'aria-pressed': active ? 'true' : 'false',
        onclick: () => {
          if (active) labelFilter.delete(label.id);
          else labelFilter.add(label.id);
          requestRender();
        },
      }, labelChip(label));
    }),
    clear);
}

function ticketCard(ticket) {
  const hasDetails = Boolean((ticket.description || '').trim());
  const chips = labelChips(ticket.labelIds);
  const details = h('div', { class: 'ticket-details', hidden: true },
    h('div', { class: 'ticket-details-text', text: ticket.description || '' }));
  const detailsBtn = hasDetails
    ? h('button', {
      class: 'ticket-details-btn',
      title: 'Show details',
      'aria-label': 'Show ticket details',
      text: 'Details',
      onclick: (e) => {
        e.stopPropagation();
        details.hidden = !details.hidden;
        detailsBtn.classList.toggle('open', !details.hidden);
      },
    })
    : null;

  const card = h('div', {
    class: `ticket-card ${ticket.done ? 'done' : ''}`,
    role: 'button',
    tabindex: '0',
    'data-ticket-id': String(ticket.id),
    onclick: () => openTicketEditor({ ticket, projectId: ticket.projectId }),
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') openTicketEditor({ ticket, projectId: ticket.projectId }); },
  },
  h('div', { class: 'ticket-title-row' },
    priorityBadge(ticket.priority),
    h('span', { class: 'ticket-title', text: ticket.title }),
    ticket.done ? h('span', { class: 'badge badge-primary', text: 'done' }) : null),
  chips.length ? h('div', { class: 'label-row ticket-label-row' }, chips) : null,
  h('div', { class: 'ticket-meta' },
    h('span', { title: datetimeLabel(ticket.createdAt) || '', text: `created ${relativeTime(ticket.createdAt)}` }),
    h('span', { class: 'ticket-meta-sep', text: ' · ' }),
    h('span', { title: datetimeLabel(ticket.updatedAt) || '', text: `edited ${relativeTime(ticket.updatedAt)}` })),
  detailsBtn,
  );
  card.appendChild(details);
  return card;
}

function statusColumn(project, status, isDefault) {
  const allTickets = ticketsForStatus(project.id, status.id);
  const tickets = allTickets.filter(matchesLabelFilter);
  return h('div', { class: 'board-column' },
    h('div', { class: 'board-column-head' },
      h('span', { class: 'board-column-name', text: status.name }),
      h('span', { class: 'badge badge-neutral', text: String(tickets.length) }),
      isDefault ? h('span', { class: 'badge badge-primary', text: 'default' }) : null),
    h('div', { class: 'board-tickets' },
      tickets.length
        ? tickets.map((ticket) => ticketCard(ticket))
        : h('div', { class: 'board-empty', text: 'No tickets' }),
      h('button', {
        class: 'board-add',
        text: '+ Add ticket',
        onclick: () => openTicketEditor({ projectId: project.id, defaultStatusId: status.id }),
      })),
  );
}

export function projectBoardScreen(rawId) {
  const project = store.db.projectsById.get(Number(rawId));
  if (!project) {
    return {
      node: h('div', null,
        header({ title: 'Project', back: () => goBack('/projects') }),
        h('div', { class: 'card' }, h('div', { class: 'empty', text: 'This project no longer exists.' }))),
      wide: true,
    };
  }
  const note = project.noteId ? store.db.notesById.get(project.noteId) : null;
  const progress = note ? noteProgress(note.id) : { done: 0, total: 0 };

  const node = h('div', null,
    header({
      eyebrow: 'Project',
      title: project.name,
      sub: project.description || `${project.statuses.length} statuses · ${store.db.tickets.filter((t) => t.projectId === project.id).length} tickets`,
      back: () => goBack('/projects'),
      right: [
        note ? h('button', {
          class: 'btn btn-outline btn-sm',
          text: `Notes ${progress.done}/${progress.total}`,
          onclick: () => navigate(`/notes/${note.id}`),
        }) : null,
        h('button', { class: 'btn btn-ghost btn-sm', text: 'Edit', onclick: () => openProjectEditor({ project }) }),
      ].filter(Boolean),
    }),
    labelFilterBar(),
    h('div', { class: 'board' }, project.statuses.map((status) => statusColumn(project, status, status.id === project.defaultStatusId))),
    h('div', { class: 'board-foot', text: `New tickets go to “${(project.statuses.find((s) => s.id === project.defaultStatusId) || project.statuses[0])?.name}”. Tickets and the project note stay in sync both ways.` }),
    project.statuses.length > 1 ? h('div', { class: 'board-swipe-hint', text: '← swipe sideways for more statuses →' }) : null,
    h('div', { style: { height: '16px' } }),
  );
  return { node, wide: true };
}
