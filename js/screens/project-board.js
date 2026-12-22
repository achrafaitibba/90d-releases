// Project board — priority + label filter bar + one column per editable status.

import { h, requestRender, toast } from '../dom.js';
import { icon } from '../icons.js';
import { datetimeLabel, relativeTime } from '../dates.js';
import { header, labelChip, labelChips, priorityBadge } from '../components.js';
import {
  noteProgress, reorderTicket, setProjectPinned, store, ticketLabel, ticketMatchesFilters,
  ticketsForStatus,
} from '../store.js';
import { openLabelsManager, openProjectEditor, openTicketEditor } from '../project-dialogs.js';
import { inlineTicketAttachments } from '../ticket-attachment-view.js';
import { goBack, navigate } from '../router.js';

// Multi-select priority filter (v13, OR over ticket.priority: 1/2/3).
const priorityFilter = new Set();
// Multi-select label filter (OR over ticket.labelIds); survives re-renders.
const labelFilter = new Set();

// Ticket permalinks (#/projects/<id>?ticket=<tid>) open the editor exactly once
// per navigation. A hashchange (even to the same hash) arms it again.
let deepLinkConsumed = '';
if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', () => { deepLinkConsumed = ''; });
}

function openTicketFromQuery(project, query) {
  const raw = query?.ticket;
  if (raw == null || raw === '') return;
  const token = `${project.id}|${raw}|${typeof location !== 'undefined' ? location.hash : ''}`;
  if (deepLinkConsumed === token) return;
  deepLinkConsumed = token;
  // Defer until the board is in the DOM so the editor opens on top of it.
  setTimeout(() => {
    const ticket = store.db.tickets.find((t) => t.id === Number(raw) && t.projectId === project.id);
    if (!ticket) {
      toast('That ticket could not be found');
      return;
    }
    openTicketEditor({ ticket, projectId: project.id });
  }, 0);
}

// ---------------------------------------------------- drag & drop between statuses
// Pointer Events drive this for every input type (a plain HTML5 dragstart never
// fires for touch). A press only becomes a drag after a few pixels of movement,
// so tapping a card still opens the ticket editor.

const DRAG_THRESHOLD = 6;      // px the pointer must travel before a press becomes a drag
const EDGE_SCROLL = 56;        // px from the board edge where auto-scroll kicks in
const EDGE_SCROLL_SPEED = 20;  // max px scrolled per animation frame

let press = null; // { card, ticket, pointerId, startX, startY, x, y, active, ghost, ... }

function onCardPointerDown(e, ticket, card) {
  if (press) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  // Let buttons inside the card (the Details chip) handle their own presses.
  if (e.target.closest('button, a, input, textarea, select')) return;
  press = {
    card, ticket, pointerId: e.pointerId, pointerType: e.pointerType,
    startX: e.clientX, startY: e.clientY,
    x: e.clientX, y: e.clientY,
    active: false, frame: 0, ghost: null, targetColumn: null, targetStatusId: null,
    beforeTicketId: null, indicatorNodes: [],
  };
  try { card.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  // Listen on window (events bubble there even if a re-render detaches the card)
  // so a press can never get stuck if the board re-renders mid-gesture.
  window.addEventListener('pointermove', onCardPointerMove);
  window.addEventListener('pointerup', onCardPointerUp);
  window.addEventListener('pointercancel', onCardPointerUp);
}

function onCardPointerMove(e) {
  const p = press;
  if (!p || e.pointerId !== p.pointerId) return;
  p.x = e.clientX;
  p.y = e.clientY;
  if (!p.card.isConnected) { endPress(p); return; }
  if (!p.active) {
    const dx = e.clientX - p.startX;
    const dy = e.clientY - p.startY;
    const adx = Math.abs(dx);
    const ady = Math.abs(dy);
    if (p.pointerType === 'mouse') {
      if (dx * dx + dy * dy < DRAG_THRESHOLD * DRAG_THRESHOLD) return;
    } else if (adx < DRAG_THRESHOLD || adx <= ady) {
      // Touch/pen: only a sideways swipe starts a drag; a vertical one is left
      // to the browser so the page still scrolls normally.
      return;
    }
    beginDrag(p);
  }
  if (e.cancelable) e.preventDefault();
  scheduleDragFrame(p);
}

function beginDrag(p) {
  p.active = true;
  const rect = p.card.getBoundingClientRect();
  const ghost = p.card.cloneNode(true);
  ghost.classList.add('drag-ghost');
  ghost.classList.remove('dragging');
  ghost.removeAttribute('data-ticket-id');
  ghost.removeAttribute('tabindex');
  ghost.removeAttribute('role');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.style.width = `${rect.width}px`;
  ghost.style.height = `${rect.height}px`;
  document.body.appendChild(ghost);
  p.ghost = ghost;
  p.offsetX = p.startX - rect.left;
  p.offsetY = p.startY - rect.top;
  p.board = p.card.closest('.board');
  p.card.classList.add('dragging');
  p.card.setAttribute('aria-grabbed', 'true');
  document.body.classList.add('board-dragging');
  window.addEventListener('keydown', onDragKeydown, true);
  window.addEventListener('blur', onDragWindowBlur);
  // Touch scrolling is governed by touch-action, so a non-passive touchmove
  // listener is what actually keeps the page still while a finger drags a card.
  if (p.pointerType !== 'mouse') window.addEventListener('touchmove', onDragTouchMove, { passive: false });
  positionGhost(p);
}

function positionGhost(p) {
  if (!p.ghost) return;
  p.ghost.style.transform = `translate(${Math.round(p.x - p.offsetX)}px, ${Math.round(p.y - p.offsetY)}px) rotate(1.5deg)`;
}

function scheduleDragFrame(p) {
  if (p.frame) return;
  p.frame = requestAnimationFrame(() => {
    p.frame = 0;
    if (press !== p) return;
    positionGhost(p);
    updateDropTarget(p);
    // §9: both the horizontal board and the nearest column's ticket list can
    // auto-scroll while dragging (evaluate both, never short-circuit).
    const scrolledBoard = autoScrollBoard(p);
    const scrolledColumn = autoScrollTickets(p);
    if (scrolledBoard || scrolledColumn) scheduleDragFrame(p);
  });
}

const INSERT_CLASSES = ['insert-before', 'insert-after', 'insert-line-top'];

/** Remove the insertion line/gap drawn on the previous drag frame. */
function clearInsertion(p) {
  for (const node of p.indicatorNodes || []) node.classList.remove(...INSERT_CLASSES);
  p.indicatorNodes = [];
}

/**
 * Resolve the column under the pointer and the drop position inside it.
 * `p.beforeTicketId` is the ticket the dragged card will be inserted before
 * (null = end of the column). Cards hidden by the label filter are skipped
 * here; the store helper maps the visible neighbour back to its slot in the
 * full column order.
 */
function updateDropTarget(p) {
  const el = document.elementFromPoint(p.x, p.y);
  const column = el?.closest?.('.board-column') || null;
  if (p.targetColumn && p.targetColumn !== column) p.targetColumn.classList.remove('drop-target');
  p.targetColumn = column;
  p.targetStatusId = column ? Number(column.dataset.statusId) : null;
  if (column) column.classList.add('drop-target');

  clearInsertion(p);
  p.beforeTicketId = null;
  const wrap = column?.querySelector?.('.board-tickets');
  if (!wrap) return;
  const cards = [...wrap.querySelectorAll('.ticket-card[data-ticket-id]')]
    .filter((card) => !card.classList.contains('dragging'));
  const before = cards.find((card) => {
    const rect = card.getBoundingClientRect();
    return p.y < rect.top + rect.height / 2;
  }) || null;
  if (before) {
    before.classList.add('insert-before');
    p.indicatorNodes = [before];
    p.beforeTicketId = Number(before.dataset.ticketId);
  } else if (cards.length) {
    const last = cards[cards.length - 1];
    last.classList.add('insert-after');
    p.indicatorNodes = [last];
  } else {
    wrap.classList.add('insert-line-top');
    p.indicatorNodes = [wrap];
  }
}

function autoScrollBoard(p) {
  const board = p.board;
  if (!board || board.scrollWidth <= board.clientWidth + 1) return false;
  const rect = board.getBoundingClientRect();
  let speed = 0;
  if (p.x < rect.left + EDGE_SCROLL) {
    speed = -EDGE_SCROLL_SPEED * Math.min(1, (rect.left + EDGE_SCROLL - p.x) / EDGE_SCROLL);
  } else if (p.x > rect.right - EDGE_SCROLL) {
    speed = EDGE_SCROLL_SPEED * Math.min(1, (p.x - (rect.right - EDGE_SCROLL)) / EDGE_SCROLL);
  }
  if (!speed) return false;
  const before = board.scrollLeft;
  board.scrollLeft = before + speed;
  return board.scrollLeft !== before;
}

/** v15 §9: scroll the hovered column's ticket list when dragging near its top/bottom. */
function autoScrollTickets(p) {
  const wrap = p.targetColumn?.querySelector?.('.board-tickets') || null;
  if (!wrap || wrap.scrollHeight <= wrap.clientHeight + 1) return false;
  const rect = wrap.getBoundingClientRect();
  let speed = 0;
  if (p.y < rect.top + EDGE_SCROLL) {
    speed = -EDGE_SCROLL_SPEED * Math.min(1, (rect.top + EDGE_SCROLL - p.y) / EDGE_SCROLL);
  } else if (p.y > rect.bottom - EDGE_SCROLL) {
    speed = EDGE_SCROLL_SPEED * Math.min(1, (p.y - (rect.bottom - EDGE_SCROLL)) / EDGE_SCROLL);
  }
  if (!speed) return false;
  const before = wrap.scrollTop;
  wrap.scrollTop = before + speed;
  return wrap.scrollTop !== before;
}

function onCardPointerUp(e) {
  const p = press;
  if (!p || e.pointerId !== p.pointerId) return;
  // Re-resolve the drop position synchronously: the last animation frame may
  // not have run since the final pointermove.
  if (p.active && e.type !== 'pointercancel') updateDropTarget(p);
  const ticket = p.ticket;
  const wasActive = p.active;
  const drop = wasActive && e.type !== 'pointercancel'
    ? { statusId: p.targetStatusId, beforeTicketId: p.beforeTicketId }
    : null;
  endPress(p);
  if (!wasActive) return; // a plain tap: let the click open the ticket editor
  // Swallow the click that browsers synthesise after a drag.
  swallowNextClick();
  if (!drop || drop.statusId == null || !Number.isFinite(drop.statusId)) return;
  // Same-column drops reorder; cross-column drops move and insert at the drop
  // position. The store reindexes the affected column(s) and keeps the
  // project-note mirror (noteRowId) intact.
  if (reorderTicket(ticket.id, drop.statusId, drop.beforeTicketId)) requestRender();
}

function onDragKeydown(e) {
  if (e.key !== 'Escape' || !press?.active) return;
  e.preventDefault();
  e.stopPropagation();
  endPress(press);
  swallowNextClick();
}

function onDragTouchMove(e) {
  if (press?.active && e.cancelable) e.preventDefault();
}

function onDragWindowBlur() {
  if (press) endPress(press);
}

function endPress(p) {
  if (press === p) press = null;
  window.removeEventListener('pointermove', onCardPointerMove);
  window.removeEventListener('pointerup', onCardPointerUp);
  window.removeEventListener('pointercancel', onCardPointerUp);
  try {
    if (p.card.hasPointerCapture?.(p.pointerId)) p.card.releasePointerCapture(p.pointerId);
  } catch { /* ignore */ }
  if (p.frame) cancelAnimationFrame(p.frame);
  window.removeEventListener('keydown', onDragKeydown, true);
  window.removeEventListener('blur', onDragWindowBlur);
  window.removeEventListener('touchmove', onDragTouchMove);
  clearInsertion(p);
  if (p.targetColumn) p.targetColumn.classList.remove('drop-target');
  if (p.ghost) p.ghost.remove();
  p.card.classList.remove('dragging');
  p.card.removeAttribute('aria-grabbed');
  document.body.classList.remove('board-dragging');
}

// After a drag the browser may still deliver a click (immediately for mouse,
// delayed for touch); swallow exactly one so we never open the editor by accident.
function swallowNextClick() {
  const swallow = (ev) => {
    window.removeEventListener('click', swallow, true);
    ev.preventDefault();
    ev.stopPropagation();
  };
  window.addEventListener('click', swallow, true);
  setTimeout(() => window.removeEventListener('click', swallow, true), 500);
}

function matchesBoardFilters(ticket) {
  return ticketMatchesFilters(ticket, {
    labelIds: [...labelFilter],
    priorities: [...priorityFilter],
  });
}

/** v13 priority chips: P1/P2/P3 toggle chips (multi-select, OR). */
function priorityFilterBar() {
  const clear = priorityFilter.size
    ? h('button', {
      type: 'button',
      class: 'chip-toggle filter-clear',
      text: 'Clear',
      onclick: () => { priorityFilter.clear(); requestRender(); },
    })
    : null;
  return h('div', { class: 'label-row filter-bar board-priority-filter' },
    h('span', { class: 'filter-bar-label', text: 'Priority' }),
    [1, 2, 3].map((value) => {
      const active = priorityFilter.has(value);
      return h('button', {
        type: 'button',
        class: `chip-toggle priority-toggle p${value} ${active ? 'active' : ''}`,
        'data-priority': String(value),
        'aria-pressed': active ? 'true' : 'false',
        text: `P${value}`,
        onclick: () => {
          if (active) priorityFilter.delete(value);
          else priorityFilter.add(value);
          requestRender();
        },
      });
    }),
    clear);
}

function labelFilterBar() {
  const labels = [...store.db.labels].sort((a, b) => a.name.localeCompare(b.name));
  return h('div', null,
    priorityFilterBar(),
    labels.length
      ? h('div', { class: 'label-row filter-bar board-label-filter' },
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
        (labelFilter.size || priorityFilter.size) ? h('button', {
          type: 'button',
          class: 'chip-toggle filter-clear',
          text: 'Clear filters',
          onclick: () => { labelFilter.clear(); priorityFilter.clear(); requestRender(); },
        }) : null)
      : null);
}

function ticketCard(project, ticket) {
  const hasDescription = Boolean((ticket.description || '').trim());
  const chips = labelChips(ticket.labelIds);
  // v14 A: image/file attachments render inside the expanded Details only and
  // are fetched lazily on expand (collapsed cards never touch Firestore).
  const attachments = inlineTicketAttachments(ticket);
  const hasDetails = hasDescription || attachments.count > 0;
  const details = h('div', { class: 'ticket-details', hidden: true },
    hasDescription ? h('div', { class: 'ticket-details-text', text: ticket.description }) : null,
    attachments.node);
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
        if (!details.hidden) attachments.load();
      },
    })
    : null;

  const card = h('div', {
    class: `ticket-card ${ticket.done ? 'done' : ''}`,
    role: 'button',
    tabindex: '0',
    'data-ticket-id': String(ticket.id),
    title: 'Drag to reorder or move between statuses · click to open',
    onpointerdown: (e) => onCardPointerDown(e, ticket, card),
    onclick: () => openTicketEditor({ ticket, projectId: ticket.projectId }),
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') openTicketEditor({ ticket, projectId: ticket.projectId }); },
  },
  // v15 §2.3: the human-readable ticket number sits on top of the card, before
  // the priority badge and the title.
  h('div', { class: 'ticket-number', title: 'Ticket number', text: ticketLabel(project, ticket) }),
  h('div', { class: 'ticket-title-row' },
    priorityBadge(ticket.priority),
    h('span', { class: 'ticket-title', text: ticket.title }),
    // v14 A: attachment count chip (bytes are never loaded on the board).
    ticket.attachments && ticket.attachments.length
      ? h('span', {
        class: 'badge badge-neutral ticket-attach-badge',
        title: `${ticket.attachments.length} attachment${ticket.attachments.length === 1 ? '' : 's'}`,
        text: `📎 ${ticket.attachments.length}`,
      })
      : null,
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
  const tickets = allTickets.filter(matchesBoardFilters);
  const isDone = project.doneStatusId === status.id;
  return h('div', { class: `board-column ${isDone ? 'is-done-column' : ''}`, 'data-status-id': String(status.id) },
    h('div', { class: 'board-column-head' },
      h('span', { class: 'board-column-name', text: status.name }),
      h('span', { class: 'badge badge-neutral', text: String(tickets.length) }),
      isDefault ? h('span', { class: 'badge badge-primary', text: 'default' }) : null,
      isDone ? h('span', {
        class: 'badge badge-primary board-done-marker',
        title: 'Moving a ticket into this column marks it done',
        text: '✓ done',
      }) : null),
    // v15 §9: the ticket list is the bounded scrolling area; the head and the
    // Add button stay visible around it. V18 §2: its scroll offset is preserved
    // across the shell's whole-tree re-render (ticket move / sync / publish).
    h('div', { class: 'board-tickets', 'data-scroll-key': `board-${project.id}-col-${status.id}` },
      tickets.length
        ? tickets.map((ticket) => ticketCard(project, ticket))
        : h('div', { class: 'board-empty', text: 'No tickets' })),
    h('button', {
      class: 'board-add',
      text: '+ Add ticket',
      onclick: () => openTicketEditor({ projectId: project.id, defaultStatusId: status.id }),
    }),
  );
}

export function projectBoardScreen(rawId, query = {}) {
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
        h('button', {
          class: `icon-btn project-pin-btn ${project.pinned ? 'pinned' : ''}`,
          'aria-label': project.pinned ? `Unpin ${project.name}` : `Pin ${project.name}`,
          'aria-pressed': project.pinned ? 'true' : 'false',
          title: project.pinned ? 'Unpin project' : 'Pin project',
          text: '📌',
          onclick: () => setProjectPinned(project.id, !project.pinned),
        }),
        note ? h('button', {
          class: 'btn btn-outline btn-sm',
          text: `Notes ${progress.done}/${progress.total}`,
          onclick: () => navigate(`/notes/${note.id}`),
        }) : null,
        h('button', { class: 'btn btn-ghost btn-sm', text: 'Edit', onclick: () => openProjectEditor({ project }) }),
      ].filter(Boolean),
    }),
    labelFilterBar(),
    // V18 §2: scroll keys opt both the horizontal board and the per-column lists
    // into shell.js's inner-scroll preservation across re-renders.
    h('div', { class: 'board', 'data-project-id': String(project.id), 'data-scroll-key': `board-${project.id}` }, project.statuses.map((status) => statusColumn(project, status, status.id === project.defaultStatusId))),
    h('div', { class: 'board-foot', text: `New tickets go to “${(project.statuses.find((s) => s.id === project.defaultStatusId) || project.statuses[0])?.name}”. Tickets and the project note stay in sync both ways.` }),
    project.statuses.length > 1 ? h('div', { class: 'board-swipe-hint', text: '← swipe sideways for more statuses →' }) : null,
    h('div', { style: { height: '16px' } }),
  );
  openTicketFromQuery(project, query);
  return { node, wide: true };
}
