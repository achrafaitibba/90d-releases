// Dialogs for projects, tickets and moving notes into projects.

import { h, dialog, toast } from './dom.js';
import { icon } from './icons.js';
import {
  createProject, createTicket, defaultStatuses, deleteNote, deleteProject, deleteTicket,
  moveNoteRowsToProject, moveTicket, noteProgress, store, updateProject, updateTicket,
} from './store.js';
import { navigate } from './router.js';

const COLORS = ['#16A34A', '#2563EB', '#F59E0B', '#DC2626', '#8B5CF6', '#111827', '#0D9488', '#DB2777'];

function field(label, control, help) {
  return h('div', { class: 'field' }, h('label', { text: label }), control, help ? h('div', { class: 'help small muted', text: help }) : null);
}

function textInput(value = '', placeholder = '', type = 'text') {
  return h('input', { type, value, placeholder });
}

/** Create/edit a project including its editable status list. */
export function openProjectEditor({ project = null, onSaved } = {}) {
  const isEdit = Boolean(project);
  const nameInput = textInput(project?.name || '', 'e.g. 90d web');
  const descInput = textInput(project?.description || '', 'What is this project about?');
  const state = {
    color: project?.color || '#16A34A',
    statuses: (project?.statuses?.length ? project.statuses : defaultStatuses()).map((s) => ({ ...s })),
    defaultStatusId: project?.defaultStatusId ?? null,
  };
  if (!state.defaultStatusId || !state.statuses.some((s) => s.id === state.defaultStatusId)) {
    state.defaultStatusId = state.statuses[0].id;
  }

  const colorRow = h('div', { class: 'swatches' });
  const statusList = h('div', { class: 'stack', style: { gap: '6px' } });

  const renderStatuses = () => {
    colorRow.replaceChildren(...COLORS.map((color) => h('button', {
      class: `swatch ${state.color === color ? 'selected' : ''}`,
      style: { background: color },
      'aria-label': `Colour ${color}`,
      onclick: () => { state.color = color; renderStatuses(); },
    })));
    statusList.replaceChildren(...state.statuses.map((status, index) => {
      const input = h('input', { type: 'text', value: status.name, maxlength: '40' });
      input.addEventListener('input', () => { status.name = input.value; });
      const defaultChip = h('button', {
        class: `badge ${state.defaultStatusId === status.id ? 'badge-primary' : 'badge-neutral'}`,
        title: 'Set as default status for new tickets',
        text: state.defaultStatusId === status.id ? 'default' : 'set default',
        onclick: () => { state.defaultStatusId = status.id; renderStatuses(); },
      });
      const move = (delta) => {
        const target = index + delta;
        if (target < 0 || target >= state.statuses.length) return;
        [state.statuses[index], state.statuses[target]] = [state.statuses[target], state.statuses[index]];
        renderStatuses();
      };
      return h('div', { class: 'status-editor-row' },
        input,
        defaultChip,
        h('button', { class: 'plan-edit', 'aria-label': 'Move status up', onclick: () => move(-1), html: icon('chevronUp', 14).outerHTML }),
        h('button', { class: 'plan-edit', 'aria-label': 'Move status down', onclick: () => move(1), html: icon('chevronDown', 14).outerHTML }),
        h('button', {
          class: 'plan-edit',
          style: { color: 'var(--danger)' },
          'aria-label': 'Remove status',
          disabled: state.statuses.length <= 1,
          onclick: () => {
            if (state.statuses.length <= 1) return;
            state.statuses.splice(index, 1);
            if (state.defaultStatusId === status.id) state.defaultStatusId = state.statuses[0].id;
            renderStatuses();
          },
          html: icon('trash', 14).outerHTML,
        }),
      );
    }).concat([
      h('button', {
        class: 'btn btn-ghost btn-sm',
        style: { alignSelf: 'flex-start' },
        text: '+ Add status',
        onclick: () => {
          state.statuses.push({ id: Date.now() * 1000 + Math.floor(Math.random() * 1000), name: 'New status' });
          renderStatuses();
        },
      }),
    ]));
  };
  renderStatuses();

  const save = () => {
    const name = nameInput.value.trim();
    if (!name) { toast('Give the project a name', 'error'); return false; }
    const statuses = state.statuses.map((s) => ({ id: s.id, name: s.name.trim() || 'Status' }));
    if (isEdit) {
      updateProject(project.id, {
        name,
        description: descInput.value,
        color: state.color,
        statuses,
        defaultStatusId: state.defaultStatusId,
      });
      toast('Project updated');
      if (onSaved) onSaved(project.id);
    } else {
      const id = createProject({
        name,
        description: descInput.value,
        color: state.color,
        statuses,
        defaultStatusId: state.defaultStatusId,
      });
      toast('Project created — its note is ready');
      if (onSaved) onSaved(id);
      else if (id) navigate(`/projects/${id}`);
    }
    return true;
  };

  dialog({
    title: isEdit ? 'Edit project' : 'New project',
    wide: true,
    body: h('div', null,
      field('Name', nameInput),
      field('Description (optional)', descInput),
      field('Colour', colorRow),
      field('Statuses', statusList, 'Drag-free editing: use the arrows to reorder, set the default status, add or remove columns. Deleting a status moves its tickets to the default status.'),
      isEdit ? h('div', { style: { marginTop: '14px' } },
        h('button', {
          class: 'btn btn-danger btn-sm',
          text: 'Delete project',
          onclick: () => {
            dialog({
              title: `Delete ${project.name}?`,
              body: 'Deletes the project, its tickets and its note. This cannot be undone.',
              actions: [
                { label: 'Cancel', kind: 'ghost' },
                {
                  label: 'Delete',
                  kind: 'danger',
                  onClick: () => {
                    deleteProject(project.id);
                    navigate('/projects');
                  },
                },
              ],
            });
          },
        })) : null),
    actions: [
      { label: 'Cancel', kind: 'ghost' },
      { label: isEdit ? 'Save' : 'Create project', kind: 'primary', onClick: save },
    ],
  });
}

/** Create/edit a ticket. */
export function openTicketEditor({ ticket = null, projectId, defaultStatusId = null, onSaved } = {}) {
  const project = store.db.projectsById.get(Number(projectId || ticket?.projectId));
  if (!project) return;
  const isEdit = Boolean(ticket);
  const titleInput = textInput(ticket?.title || '', 'e.g. Fix login on mobile');
  const descInput = h('textarea', { rows: '4', placeholder: 'Add details — long text, links, acceptance criteria…', maxlength: '20000' });
  descInput.value = ticket?.description || '';
  const statusSelect = h('select', null, project.statuses.map((s) => h('option', {
    value: String(s.id),
    text: s.name,
    selected: ticket ? ticket.statusId === s.id : (defaultStatusId ?? project.defaultStatusId) === s.id,
  })));
  const doneInput = h('input', { type: 'checkbox', checked: Boolean(ticket?.done) });

  const save = () => {
    const title = titleInput.value.trim();
    if (!title) { toast('Give the ticket a title', 'error'); return false; }
    const payload = {
      title,
      description: descInput.value,
      statusId: Number(statusSelect.value),
      done: doneInput.checked,
    };
    if (isEdit) updateTicket(ticket.id, payload);
    else createTicket(project.id, payload);
    toast(isEdit ? 'Ticket updated' : 'Ticket added');
    if (onSaved) onSaved();
    return true;
  };

  dialog({
    title: isEdit ? 'Edit ticket' : `New ticket · ${project.name}`,
    body: h('div', null,
      field('Title', titleInput),
      field('Details (long text)', descInput),
      field('Status', statusSelect),
      h('label', { class: 'checkbox-row' }, doneInput, h('span', { text: 'Done' })),
      isEdit ? h('div', { style: { marginTop: '12px' } },
        h('button', {
          class: 'btn btn-danger btn-sm',
          text: 'Delete ticket',
          onclick: () => {
            deleteTicket(ticket.id);
            toast('Ticket deleted');
            if (onSaved) onSaved();
          },
        })) : null),
    actions: [
      { label: 'Cancel', kind: 'ghost' },
      { label: isEdit ? 'Save' : 'Add ticket', kind: 'primary', onClick: save },
    ],
  });
}

/** Move selected rows of a note into a project. */
export function openMoveNoteDialog(note, onMoved) {
  const projects = [...store.db.projects].filter((p) => !p.archived);
  if (!projects.length) {
    toast('Create a project first');
    return;
  }
  const candidates = (store.db.noteRowsByNote.get(note.id) || [])
    .filter((row) => String(row.text || '').trim());
  if (!candidates.length) {
    toast('This note has no non-empty rows to move');
    return;
  }
  const select = h('select', null, projects.map((p) => h('option', { value: String(p.id), text: p.name })));
  const chosen = new Set(candidates.map((r) => r.id));
  const list = h('div', { class: 'stack', style: { gap: '4px' } });
  const renderRows = () => {
    list.replaceChildren(...candidates.map((row) => {
      const checkbox = h('input', { type: 'checkbox', checked: chosen.has(row.id) });
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) chosen.add(row.id);
        else chosen.delete(row.id);
      });
      return h('label', { class: 'row', style: { gap: '10px', padding: '5px 0', cursor: 'pointer', alignItems: 'flex-start' } },
        checkbox,
        h('span', { class: 'small', text: row.text }));
    }));
  };
  renderRows();
  const toggleAll = (checked) => {
    chosen.clear();
    if (checked) candidates.forEach((row) => chosen.add(row.id));
    renderRows();
  };
  const allBox = h('input', { type: 'checkbox', checked: true });
  allBox.addEventListener('change', () => toggleAll(allBox.checked));

  dialog({
    title: 'Move rows to a project',
    body: h('div', null,
      h('div', { class: 'field' }, h('label', { text: 'Project' }), select),
      h('div', { class: 'row between', style: { margin: '6px 0 4px' } },
        h('div', { class: 'form-label', text: 'Rows to move' }),
        h('label', { class: 'row', style: { gap: '7px', cursor: 'pointer' } }, allBox, h('span', { class: 'small', text: 'Select all' }))),
      list,
      h('div', { class: 'small muted', style: { marginTop: '8px' }, text: 'Only checked rows become tickets in the project’s default status. Unchecked rows stay in this note.' })),
    actions: [
      { label: 'Cancel', kind: 'ghost' },
      {
        label: 'Move selected',
        kind: 'primary',
        onClick: () => {
          if (!chosen.size) { toast('Select at least one row'); return false; }
          moveNoteRowsToProject(note.id, Number(select.value), [...chosen]);
          toast(`${chosen.size} row${chosen.size === 1 ? '' : 's'} moved into the project`);
          if (onMoved) onMoved(Number(select.value));
        },
      },
    ],
  });
}
