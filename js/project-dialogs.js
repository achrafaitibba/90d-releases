// Dialogs for projects, tickets, note-row task options and moving notes into
// projects. Shared field helpers keep the ticket editor and the note-row editor
// (priority / labels / dates) visually and behaviourally identical.

import { closeDialog, dialog, h, toast } from './dom.js';
import { icon } from './icons.js';
import { datetimeLabel, fromDatetimeLocalValue, toDatetimeLocalValue } from './dates.js';
import { labelChip, priorityBadge } from './components.js';
import { copyText } from './clipboard.js';
import { ticketAttachmentsEditor } from './attachment-editor.js';
import {
  activeWriteUid, deleteAttachmentDocs, ACCOUNT_CHANGED_MESSAGE, isAccountChangedError,
} from './firebase.js';
import { ticketAsText, ticketUrl } from './ticket-text.js';
import {
  LABEL_COLORS, cloneTicketToProject, createLabel, createProject, createTicket,
  defaultStatuses, deleteProject, deleteStatusTemplate, deleteTicket,
  moveNoteRowsToProject, moveTicketToProject, nextId, saveStatusTemplate, store,
  ticketLabel, updateLabel, updateNoteRow, updateProject, updateTicket, deleteLabel,
} from './store.js';
import { TICKET_PREFIX_MAX, sanitiseTicketPrefix } from './snapshot.js';
import { navigate } from './router.js';

const COLORS = ['#16A34A', '#2563EB', '#F59E0B', '#DC2626', '#8B5CF6', '#111827', '#0D9488', '#DB2777'];
const PRIORITY_OPTIONS = [[0, 'None'], [1, 'P1'], [2, 'P2'], [3, 'P3']];

function field(label, control, help) {
  return h('div', { class: 'field' }, h('label', { text: label }), control, help ? h('div', { class: 'help small muted', text: help }) : null);
}

/**
 * V16 R4: best-effort attachment-doc cleanup after a local project/ticket
 * delete. Only targets the account that still owns the loaded data; an
 * account change surfaces the clear `account-changed` toast instead of
 * silently deleting (or failing to delete) under a stale uid.
 */
function cleanupAttachmentDocs(attachments) {
  const list = Array.isArray(attachments) ? attachments : [];
  if (!list.length) return;
  const uid = activeWriteUid();
  if (!uid) {
    toast(ACCOUNT_CHANGED_MESSAGE, 'error');
    return;
  }
  deleteAttachmentDocs(uid, list).catch((err) => {
    if (isAccountChangedError(err)) toast(ACCOUNT_CHANGED_MESSAGE, 'error');
  });
}

function textInput(value = '', placeholder = '', type = 'text') {
  return h('input', { type, value, placeholder });
}

// ------------------------------------------------- shared ticket/row fields

/** Priority selector (None / P1 / P2 / P3). Reused by both editors. */
function priorityField(initial = 0) {
  const select = h('select', { class: 'priority-select', 'aria-label': 'Priority' },
    PRIORITY_OPTIONS.map(([value, label]) => h('option', {
      value: String(value),
      text: label,
      selected: Math.min(3, Math.max(0, Number(initial) || 0)) === value,
    })));
  return { node: field('Priority', select), value: () => Number(select.value) || 0 };
}

/** Editable Created date + time. Returns null until the user picks a valid value. */
function createdField(createdAt) {
  const input = h('input', {
    type: 'datetime-local',
    class: 'created-at-input',
    value: toDatetimeLocalValue(createdAt),
    'aria-label': 'Created date and time',
  });
  return {
    node: field('Created', input, 'Creation date/time — editable; mirrored between a ticket and its note row.'),
    value: () => fromDatetimeLocalValue(input.value),
  };
}

/** Read-only last-edited line (`updatedAt` is automatic). */
function lastEditedLine(updatedAt) {
  const label = datetimeLabel(updatedAt);
  return h('div', { class: 'meta-readonly last-edited small muted' },
    'Last edited ',
    h('span', { title: label || '', text: label || '—' }),
    ' · automatic');
}

/**
 * Reusable multi-select labels picker with an inline "new label" form.
 * Exposes `value()` → sorted label ids. Invalid names toast via createLabel(-1).
 */
function labelsPicker(initialIds = []) {
  const selected = new Set((Array.isArray(initialIds) ? initialIds : []).map(Number));
  const chipWrap = h('div', { class: 'label-picker-chips label-row' });
  const nameInput = h('input', {
    type: 'text',
    class: 'label-name-input',
    placeholder: 'e.g. UI or bug-fix',
    maxlength: '24',
    autocomplete: 'off',
    spellcheck: 'false',
    'aria-label': 'New label name',
  });
  const swatches = h('div', { class: 'label-swatches' });
  const colorState = { color: LABEL_COLORS[0] };
  const createRow = h('div', { class: 'label-picker-create' });

  const renderSwatches = () => {
    swatches.replaceChildren(...LABEL_COLORS.map((color) => h('button', {
      type: 'button',
      class: `label-swatch ${colorState.color === color ? 'selected' : ''}`,
      style: { background: color },
      'aria-label': `Label colour ${color}`,
      'aria-pressed': colorState.color === color ? 'true' : 'false',
      onclick: () => { colorState.color = color; renderSwatches(); },
    })));
  };

  const renderChips = () => {
    const labels = [...store.db.labels].sort((a, b) => a.name.localeCompare(b.name));
    chipWrap.replaceChildren(...(labels.length
      ? labels.map((label) => {
        const active = selected.has(label.id);
        return h('button', {
          type: 'button',
          class: `chip-toggle label-toggle ${active ? 'active' : ''}`,
          'data-label-id': String(label.id),
          'aria-pressed': active ? 'true' : 'false',
          title: active ? `Remove ${label.name}` : `Add ${label.name}`,
          onclick: () => {
            if (active) selected.delete(label.id);
            else selected.add(label.id);
            renderChips();
          },
        }, labelChip(label));
      })
      : [h('div', { class: 'small muted', text: 'No labels yet — create the first one below.' })]));
  };

  const create = () => {
    const id = createLabel(nameInput.value, colorState.color);
    if (id === -1) {
      toast('Invalid label: 1–24 characters, letters/digits/- only (no spaces)', 'error');
      return;
    }
    selected.add(Number(id));
    nameInput.value = '';
    renderChips();
  };

  nameInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); create(); }
  });

  const createBtn = h('button', { type: 'button', class: 'btn btn-primary btn-sm label-create-btn', text: 'Create label', onclick: create });
  const addBtn = h('button', {
    type: 'button',
    class: 'chip-toggle label-add-btn',
    text: '+ New label',
    'aria-expanded': 'false',
    onclick: () => {
      createRow.hidden = !createRow.hidden;
      addBtn.setAttribute('aria-expanded', createRow.hidden ? 'false' : 'true');
      if (!createRow.hidden) nameInput.focus();
    },
  });

  createRow.append(nameInput, swatches, createBtn);
  createRow.hidden = true;
  renderSwatches();
  renderChips();

  const node = h('div', { class: 'field label-picker' },
    h('label', { text: 'Labels' }),
    chipWrap,
    h('div', { class: 'label-picker-actions' }, addBtn),
    createRow);
  return { node, value: () => [...selected].sort((a, b) => a - b) };
}

/** Move / clone section shared by the ticket editor (edit mode only). */
function moveCloneSection(ticket, project, onSaved) {
  const others = [...store.db.projects]
    .filter((p) => !p.archived && p.id !== project.id)
    .sort((a, b) => a.name.localeCompare(b.name));
  const targetSelect = h('select', { class: 'move-project-select', 'aria-label': 'Move or clone target project' },
    others.map((p) => h('option', { value: String(p.id), text: p.name })));

  const run = (mode) => {
    if (!others.length) return;
    const targetId = Number(targetSelect.value);
    const target = store.db.projectsById.get(targetId);
    if (mode === 'move') {
      if (moveTicketToProject(ticket.id, targetId) === -1) { toast('Could not move the ticket', 'error'); return; }
      toast(`Ticket moved to ${target?.name || 'project'}`);
    } else {
      if (cloneTicketToProject(ticket.id, targetId) === -1) { toast('Could not clone the ticket', 'error'); return; }
      toast(`Ticket cloned into ${target?.name || 'project'}`);
    }
    if (onSaved) onSaved();
    closeDialog();
  };

  return h('div', { class: 'move-clone' },
    h('div', { class: 'dialog-section-label', text: 'Move / clone to another project' }),
    others.length
      ? h('div', { class: 'template-row move-clone-row' },
        targetSelect,
        h('button', { type: 'button', class: 'btn btn-outline btn-sm move-ticket-btn', onclick: () => run('move') },
          icon('arrowRight', 13), h('span', { text: 'Move' })),
        h('button', { type: 'button', class: 'btn btn-ghost btn-sm clone-ticket-btn', onclick: () => run('clone') },
          icon('copy', 13), h('span', { text: 'Clone' })))
      : h('div', { class: 'small muted', text: 'Create another project to move or clone this ticket.' }),
    h('div', { class: 'small muted', style: { marginTop: '6px' }, text: 'Move keeps the linked note row and takes it to the target project. Clone creates a fresh ticket + note row there and leaves this one untouched.' }));
}

/** Create/edit a project including its editable status list and templates. */
export function openProjectEditor({ project = null, onSaved } = {}) {
  const isEdit = Boolean(project);
  const nameInput = textInput(project?.name || '', 'e.g. 90d web');
  const descInput = textInput(project?.description || '', 'What is this project about?');
  // v15 §2.3: per-project ticket prefix (`90d-12`). Sanitised on save by the
  // store; the field just caps the length and shows the helper copy.
  const prefixInput = h('input', {
    type: 'text',
    class: 'ticket-prefix-input',
    value: project?.ticketPrefix || '',
    placeholder: 'e.g. 90d',
    maxlength: String(TICKET_PREFIX_MAX),
    'data-focus': 'ticketPrefix',
    autocomplete: 'off',
  });
  const state = {
    color: project?.color || '#16A34A',
    statuses: (project?.statuses?.length ? project.statuses : defaultStatuses()).map((s) => ({ ...s })),
    defaultStatusId: project?.defaultStatusId ?? null,
    // v13: optional "done" status; moving a ticket into it auto-checks done.
    doneStatusId: project?.doneStatusId ?? null,
  };
  if (!state.defaultStatusId || !state.statuses.some((s) => s.id === state.defaultStatusId)) {
    state.defaultStatusId = state.statuses[0].id;
  }
  if (state.doneStatusId != null && !state.statuses.some((s) => s.id === state.doneStatusId)) {
    state.doneStatusId = null;
  }
  const newStatusId = () => Date.now() * 1000 + Math.floor(Math.random() * 1000);

  const colorRow = h('div', { class: 'swatches' });
  const statusList = h('div', { class: 'stack', style: { gap: '6px' } });
  // v13 Done-status picker (None + status names), kept in sync with the list.
  const doneSelect = h('select', { class: 'project-done-status-select', 'aria-label': 'Done status' });
  const renderDoneOptions = () => {
    const previous = state.doneStatusId == null ? '-1' : String(state.doneStatusId);
    doneSelect.replaceChildren(
      h('option', { value: '-1', text: 'None' }),
      ...state.statuses.map((status) => h('option', {
        value: String(status.id),
        text: status.name.trim() || 'Status',
      })),
    );
    const exists = state.doneStatusId != null && state.statuses.some((s) => s.id === state.doneStatusId);
    if (!exists) state.doneStatusId = null;
    doneSelect.value = state.doneStatusId == null ? '-1' : String(state.doneStatusId);
    void previous;
  };
  doneSelect.addEventListener('change', () => {
    state.doneStatusId = doneSelect.value === '-1' ? null : Number(doneSelect.value);
  });

  const renderStatuses = () => {
    colorRow.replaceChildren(...COLORS.map((color) => h('button', {
      type: 'button',
      class: `swatch ${state.color === color ? 'selected' : ''}`,
      style: { background: color },
      'aria-label': `Colour ${color}`,
      onclick: () => { state.color = color; renderStatuses(); },
    })));
    statusList.replaceChildren(...state.statuses.map((status, index) => {
      const input = h('input', { type: 'text', value: status.name, maxlength: '40' });
      input.addEventListener('input', () => { status.name = input.value; renderDoneOptions(); });
      const defaultChip = h('button', {
        type: 'button',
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
        h('button', { type: 'button', class: 'plan-edit', 'aria-label': 'Move status up', onclick: () => move(-1), html: icon('chevronUp', 14).outerHTML }),
        h('button', { type: 'button', class: 'plan-edit', 'aria-label': 'Move status down', onclick: () => move(1), html: icon('chevronDown', 14).outerHTML }),
        h('button', {
          type: 'button',
          class: 'plan-edit',
          style: { color: 'var(--danger)' },
          'aria-label': 'Remove status',
          disabled: state.statuses.length <= 1,
          onclick: () => {
            if (state.statuses.length <= 1) return;
            state.statuses.splice(index, 1);
            if (state.defaultStatusId === status.id) state.defaultStatusId = state.statuses[0].id;
            // v13: deleting the done status clears it.
            if (state.doneStatusId === status.id) state.doneStatusId = null;
            renderStatuses();
          },
          html: icon('trash', 14).outerHTML,
        }),
      );
    }).concat([
      h('button', {
        type: 'button',
        class: 'btn btn-ghost btn-sm',
        style: { alignSelf: 'flex-start' },
        text: '+ Add status',
        onclick: () => {
          state.statuses.push({ id: newStatusId(), name: 'New status' });
          renderStatuses();
        },
      }),
    ]));
    renderDoneOptions();
  };
  renderStatuses();

  // ---- status templates (apply / save-current / delete) -------------------
  const templateSelect = h('select', { class: 'template-select', 'aria-label': 'Status template' });
  const templatePrompt = h('div', { class: 'template-prompt', hidden: true });
  const templateNameInput = h('input', {
    type: 'text',
    class: 'template-name-input',
    placeholder: 'Template name',
    maxlength: '40',
    autocomplete: 'off',
    'aria-label': 'New status template name',
  });

  const renderTemplates = () => {
    const templates = store.db.statusTemplates;
    const previous = templateSelect.value;
    if (!templates.length) {
      templateSelect.replaceChildren(h('option', { value: '', text: 'No saved templates' }));
      templateSelect.disabled = true;
      return;
    }
    templateSelect.disabled = false;
    templateSelect.replaceChildren(...templates.map((template) => h('option', {
      value: String(template.id),
      text: `${template.name} · ${template.statuses.join(' → ')}`,
    })));
    const keep = templates.some((template) => String(template.id) === previous);
    templateSelect.value = keep ? previous : String(templates[0].id); // default = first
  };

  const applyTemplate = () => {
    const template = store.db.statusTemplatesById.get(Number(templateSelect.value));
    if (!template) { toast('Select a template first', 'error'); return; }
    // Reuse the id of a current status whose name matches (case-insensitive) so
    // applying a template to an existing project keeps tickets in their columns;
    // statuses that disappear are removed and new names are added on save.
    const byName = new Map(state.statuses.map((status) => [status.name.trim().toLowerCase(), status.id]));
    state.statuses = template.statuses.map((name) => ({
      id: byName.get(name.trim().toLowerCase()) ?? newStatusId(),
      name,
    }));
    state.defaultStatusId = state.statuses[0]?.id ?? null; // default = first
    // v13: same template rule as the default status (removed id -> null).
    if (state.doneStatusId != null && !state.statuses.some((s) => s.id === state.doneStatusId)) {
      state.doneStatusId = null;
    }
    renderStatuses();
    toast(`Applied template “${template.name}”`);
  };

  const deleteTemplate = () => {
    const template = store.db.statusTemplatesById.get(Number(templateSelect.value));
    if (!template) return;
    deleteStatusTemplate(template.id);
    toast(`Deleted template “${template.name}”`);
    renderTemplates();
  };

  const commitTemplate = () => {
    const names = state.statuses.map((status) => status.name.trim()).filter(Boolean);
    const id = saveStatusTemplate(templateNameInput.value, names);
    if (id === -1) { toast('Template needs a name and at least one status', 'error'); return; }
    templatePrompt.hidden = true;
    templateNameInput.value = '';
    renderTemplates();
    templateSelect.value = String(id);
    toast('Status template saved');
  };

  templateNameInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); commitTemplate(); }
  });

  const templateRow = h('div', { class: 'template-row' },
    templateSelect,
    h('button', { type: 'button', class: 'btn btn-outline btn-sm template-apply', text: 'Apply', onclick: applyTemplate }),
    h('button', {
      type: 'button',
      class: 'plan-edit template-delete',
      title: 'Delete selected template',
      'aria-label': 'Delete status template',
      onclick: deleteTemplate,
      html: icon('x', 14).outerHTML,
    }));

  templatePrompt.append(
    templateNameInput,
    h('button', { type: 'button', class: 'btn btn-primary btn-sm template-name-save', text: 'Save template', onclick: commitTemplate }),
    h('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: 'Cancel', onclick: () => { templatePrompt.hidden = true; } }),
  );

  const doneStatusField = field('Done status', doneSelect,
    'Optional. Moving a ticket into this status marks it done automatically (the Done checkbox stays independent).');
  const templateSection = field('Status template',
    h('div', null,
      templateRow,
      h('div', { class: 'template-actions' },
        h('button', {
          type: 'button',
          class: 'btn btn-ghost btn-sm template-save',
          text: 'Save current statuses as template',
          onclick: () => {
            templatePrompt.hidden = !templatePrompt.hidden;
            if (!templatePrompt.hidden) setTimeout(() => templateNameInput.focus(), 20);
          },
        })),
      templatePrompt),
    'Apply a saved template to replace the ordered status list below, or save the current statuses as a new template.');
  renderTemplates();

  const save = () => {
    const name = nameInput.value.trim();
    if (!name) { toast('Give the project a name', 'error'); return false; }
    const statuses = state.statuses.map((s) => ({ id: s.id, name: s.name.trim() || 'Status' }));
    const ticketPrefix = sanitiseTicketPrefix(prefixInput.value);
    if (isEdit) {
      updateProject(project.id, {
        name,
        description: descInput.value,
        ticketPrefix,
        color: state.color,
        statuses,
        defaultStatusId: state.defaultStatusId,
        doneStatusId: state.doneStatusId,
      });
      toast('Project updated');
      if (onSaved) onSaved(project.id);
    } else {
      const id = createProject({
        name,
        description: descInput.value,
        ticketPrefix,
        color: state.color,
        statuses,
        defaultStatusId: state.defaultStatusId,
        doneStatusId: state.doneStatusId,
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
      field('Ticket prefix', prefixInput,
        'Tickets show as PREFIX-1, PREFIX-2 … Leave empty to show #1, #2 …'),
      field('Colour', colorRow),
      templateSection,
      field('Statuses', statusList, 'Use the arrows to reorder, set the default status, add or remove columns. Deleting a status moves its tickets to the default status.'),
      doneStatusField,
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
                    // v14: best-effort attachment doc cleanup for the project's tickets.
                    const gone = store.db.tickets
                      .filter((t) => t.projectId === project.id)
                      .flatMap((t) => t.attachments || []);
                    deleteProject(project.id);
                    cleanupAttachmentDocs(gone);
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

/** Create/edit a ticket (priority, labels, dates and move/clone included). */
export function openTicketEditor({ ticket = null, projectId, defaultStatusId = null, onSaved } = {}) {
  const project = store.db.projectsById.get(Number(projectId || ticket?.projectId));
  if (!project) return;
  const isEdit = Boolean(ticket);
  const titleInput = textInput(ticket?.title || '', 'e.g. Fix login on mobile');
  const descInput = h('textarea', { rows: '4', placeholder: 'Add details — long text, links, acceptance criteria…', maxlength: '20000' });
  descInput.value = ticket?.description || '';
  const statusSelect = h('select', { class: 'ticket-status-select', 'aria-label': 'Status' }, project.statuses.map((s) => h('option', {
    value: String(s.id),
    text: s.name,
    selected: ticket ? ticket.statusId === s.id : (defaultStatusId ?? project.defaultStatusId) === s.id,
  })));
  const doneInput = h('input', { type: 'checkbox', checked: Boolean(ticket?.done) });
  const priority = priorityField(ticket?.priority ?? 0);
  const labels = labelsPicker(ticket?.labelIds || []);
  const created = createdField(ticket?.createdAt);
  const moveSection = isEdit ? moveCloneSection(ticket, project, onSaved) : null;
  // v14: attachments editor — bytes are only uploaded on Save.
  const attachments = ticketAttachmentsEditor({ ticket });

  // Copy the ticket as plain text (current, unsaved field values included) so it
  // can be pasted into a coding agent. Optional `[labels]` first line, then the
  // title, a blank line and the details — identical to the Android app.
  const currentLabelNames = () => labels.value()
    .map((id) => store.db.labelsById.get(Number(id)))
    .filter(Boolean)
    .map((label) => label.name);
  const copyTicketAsText = async () => {
    const copied = await copyText(ticketAsText({
      title: titleInput.value,
      description: descInput.value,
      labels: currentLabelNames(),
      // v14 G: the current (unsaved) priority prefix goes on the title line.
      priority: priority.value(),
    }));
    toast(
      copied ? 'Ticket copied — paste it into your coding agent' : 'Could not copy the ticket',
      copied ? 'info' : 'error',
    );
  };

  // v13: derived ticket permalink + Copy URL (existing tickets only).
  const permalink = isEdit ? ticketUrl(project.id, ticket.id) : '';
  const copyTicketUrl = async () => {
    const copied = await copyText(permalink);
    toast(copied ? 'Ticket URL copied' : 'Could not copy the ticket URL', copied ? 'info' : 'error');
  };
  const copySection = h('div', { class: 'copy-ticket' },
    h('div', { class: 'copy-ticket-actions' },
      h('button', { type: 'button', class: 'btn btn-outline btn-sm copy-ticket-btn', onclick: copyTicketAsText },
        icon('copy', 14), h('span', { text: 'Copy as text' })),
      isEdit ? h('button', { type: 'button', class: 'btn btn-outline btn-sm copy-ticket-url-btn', onclick: copyTicketUrl },
        icon('link', 14), h('span', { text: 'Copy URL' })) : null),
    isEdit ? h('div', { class: 'ticket-url-line small muted' },
      h('span', { class: 'ticket-url-label', text: 'URL ' }),
      h('span', { class: 'ticket-url-value', text: permalink })) : null,
    h('div', {
      class: 'small muted copy-ticket-help',
      text: 'Copies the ticket labels, title and details as plain text for a coding agent.',
    }));

  const save = async () => {
    const title = titleInput.value.trim();
    if (!title) { toast('Give the ticket a title', 'error'); return false; }
    const payload = {
      title,
      description: descInput.value,
      statusId: Number(statusSelect.value),
      done: doneInput.checked,
      priority: priority.value(),
      labelIds: labels.value(),
    };
    const createdAt = created.value();
    if (createdAt != null && createdAt > 0) payload.createdAt = createdAt;
    // v14: pre-allocate the id for a new ticket so the attachment documents can
    // carry their ticketId; for an edit the id already exists.
    const ticketId = isEdit ? ticket.id : nextId();
    let metadata;
    try {
      // Upload new bytes first; a failure aborts the whole save (nothing is
      // written to the ticket and this save's uploads are cleaned up).
      metadata = await attachments.prepareSave(ticketId);
    } catch (err) {
      // V16: an account switch mid-save is not an upload failure — say so.
      toast(isAccountChangedError(err)
        ? ACCOUNT_CHANGED_MESSAGE
        : `Could not upload the attachments: ${err?.message || err}`, 'error');
      return false;
    }
    payload.attachments = metadata;
    if (isEdit) updateTicket(ticket.id, payload);
    else createTicket(project.id, { ...payload, id: ticketId });
    // Then delete the documents of removed attachments (best effort).
    attachments.afterSave().catch((err) => {
      if (isAccountChangedError(err)) toast(ACCOUNT_CHANGED_MESSAGE, 'error');
    });
    toast(isEdit ? 'Ticket updated' : 'Ticket added');
    if (onSaved) onSaved();
    return true;
  };

  const numberLabel = ticketLabel(project, ticket || { number: 0 });
  dialog({
    title: `${numberLabel} · ${isEdit ? 'Edit ticket' : 'New ticket'}`,
    wide: true,
    body: h('div', null,
      field('Title', titleInput),
      // v15 §2.3: the (automatic, not editable) ticket number under the title.
      isEdit
        ? h('div', { class: 'ticket-number-readonly small muted' },
          'Ticket number ',
          h('span', { class: 'ticket-number-label', text: numberLabel }))
        : null,
      field('Details (long text)', descInput),
      attachments.node,
      copySection,
      field('Status', statusSelect),
      h('label', { class: 'checkbox-row' }, doneInput, h('span', { text: 'Done' })),
      priority.node,
      labels.node,
      created.node,
      lastEditedLine(ticket?.updatedAt),
      moveSection,
      isEdit ? h('div', { style: { marginTop: '14px' } },
        h('button', {
          class: 'btn btn-danger btn-sm',
          text: 'Delete ticket',
          onclick: () => dialog({
            title: `Delete “${ticket.title}”?`,
            body: ticket.noteRowId
              ? 'This deletes the ticket and its linked note row. This cannot be undone.'
              : 'This deletes the ticket. This cannot be undone.',
            actions: [
              { label: 'Cancel', kind: 'ghost' },
              {
                label: 'Delete',
                kind: 'danger',
                onClick: () => {
                  const gone = ticket.attachments || [];
                  deleteTicket(ticket.id);
                  cleanupAttachmentDocs(gone);
                  toast('Ticket deleted');
                  if (onSaved) onSaved();
                },
              },
            ],
          }),
        })) : null),
    actions: [
      { label: 'Cancel', kind: 'ghost' },
      { label: isEdit ? 'Save' : 'Add ticket', kind: 'primary', onClick: save },
    ],
  });
}

/**
 * Note-row task popup: priority, labels and the created date (mirrors onto the
 * linked ticket through the store), plus the read-only last-edited line.
 */
export function openNoteRowEditor({ row, onSaved } = {}) {
  if (!row) return;
  const priority = priorityField(row.priority ?? 0);
  const labels = labelsPicker(row.labelIds || []);
  const created = createdField(row.createdAt);
  const linked = Number(row.ticketId) > 0;

  const save = () => {
    const patch = { priority: priority.value(), labelIds: labels.value() };
    const createdAt = created.value();
    if (createdAt != null && createdAt > 0) patch.createdAt = createdAt;
    updateNoteRow(row.id, patch);
    toast(linked ? 'Task updated — mirrored to its ticket' : 'Task updated');
    if (onSaved) onSaved();
    return true;
  };

  dialog({
    title: 'Task options',
    body: h('div', null,
      h('div', { class: 'row-topic' },
        priorityBadge(row.priority),
        h('span', { class: 'row-topic-text', text: row.text })),
      priority.node,
      labels.node,
      created.node,
      lastEditedLine(row.updatedAt),
      linked ? h('div', { class: 'small muted', style: { marginTop: '8px' }, text: 'This row is linked to a project ticket — changes are mirrored both ways.' }) : null),
    actions: [
      { label: 'Cancel', kind: 'ghost' },
      { label: 'Save', kind: 'primary', onClick: save },
    ],
  });
}

/** How many tickets / note rows currently use a label (delete warning). */
function labelUsageCount(labelId) {
  let count = 0;
  for (const ticket of store.db.tickets) if ((ticket.labelIds || []).includes(labelId)) count += 1;
  for (const row of store.db.noteRows) if ((row.labelIds || []).includes(labelId)) count += 1;
  return count;
}

/**
 * Labels manager: every account-wide label with an edit (rename + recolour) and
 * a delete action, plus the inline "new label" form. Labels are global, so this
 * is reachable from the notes page and from the project board.
 */
export function openLabelsManager() {
  const list = h('div', { class: 'label-manager-list' });
  let editing = null; // { id, name, color } of the label being edited, or null

  const renderList = () => {
    const labels = [...store.db.labels].sort((a, b) => a.name.localeCompare(b.name));
    if (!labels.length) {
      list.replaceChildren(h('div', { class: 'small muted', text: 'No labels yet — create the first one below.' }));
      return;
    }
    list.replaceChildren(...labels.map((label) => {
      const used = labelUsageCount(label.id);
      // One editor row at a time: the pencil swaps it for name + swatches.
      const view = (!editing || editing.id !== label.id)
        ? h('div', { class: 'label-manager-row', 'data-label-id': String(label.id) },
          labelChip(label),
          h('span', { class: 'label-usage small muted', text: used ? `${used} in use` : 'unused' }),
          h('button', {
            type: 'button',
            class: 'plan-edit label-edit-btn',
            title: `Edit ${label.name}`,
            'aria-label': `Edit label ${label.name}`,
            onclick: () => { editing = { id: label.id, name: label.name, color: label.color }; renderList(); },
            html: icon('pencil', 14).outerHTML,
          }),
          h('button', {
            type: 'button',
            class: 'plan-edit label-delete-btn',
            style: { color: 'var(--danger)' },
            title: `Delete ${label.name}`,
            'aria-label': `Delete label ${label.name}`,
            onclick: () => confirmDelete(label, used),
            html: icon('trash', 14).outerHTML,
          }))
        : h('div', { class: 'label-manager-row editing', 'data-label-id': String(label.id) },
          (() => {
            const nameInput = h('input', {
              type: 'text',
              class: 'label-manager-edit-name',
              value: editing.name,
              maxlength: '24',
              'aria-label': 'Label name',
            });
            nameInput.addEventListener('input', () => { editing.name = nameInput.value; });
            const swatches = h('div', { class: 'label-swatches' },
              LABEL_COLORS.map((color) => h('button', {
                type: 'button',
                class: `label-swatch ${editing.color === color ? 'selected' : ''}`,
                style: { background: color },
                'aria-label': `Label colour ${color}`,
                onclick: () => { editing.color = color; renderList(); },
              })));
            return [nameInput, swatches];
          })(),
          h('span', { class: 'label-manager-actions' },
            h('button', {
              type: 'button',
              class: 'btn btn-primary btn-sm label-manager-save',
              text: 'Save',
              onclick: () => {
                const ok = updateLabel(label.id, { name: editing.name, color: editing.color });
                if (!ok) {
                  toast('Invalid label: 1–24 characters, letters/digits/- only, and not already taken', 'error');
                  return;
                }
                editing = null;
                toast(`Label “${label.name}” updated`);
                renderList();
              },
            }),
            h('button', {
              type: 'button',
              class: 'btn btn-ghost btn-sm label-manager-cancel',
              text: 'Cancel',
              onclick: () => { editing = null; renderList(); },
            })));
      return view;
    }));
  };

  const confirmDelete = (label, used) => {
    editing = null;
    dialog({
      title: `Delete label “${label.name}”?`,
      body: used
        ? `This label is used by ${used} ticket${used === 1 ? '' : 's'}/task${used === 1 ? '' : 's'}. Deleting it removes it from all of them. This cannot be undone.`
        : 'This label is not used by any ticket or task. This cannot be undone.',
      actions: [
        { label: 'Cancel', kind: 'ghost' },
        {
          label: 'Delete label',
          kind: 'danger',
          onClick: () => {
            deleteLabel(label.id);
            toast(`Label “${label.name}” deleted`);
          },
        },
      ],
    });
  };

  // Inline "new label" form, same rules as the picker in the editors.
  const newName = h('input', {
    type: 'text',
    class: 'label-manager-name-input',
    placeholder: 'New label name (e.g. UI, bug-fix)',
    maxlength: '24',
    autocomplete: 'off',
    spellcheck: 'false',
    'aria-label': 'New label name',
  });
  const colorState = { color: LABEL_COLORS[0] };
  const swatches = h('div', { class: 'label-swatches' });
  const renderSwatches = () => {
    swatches.replaceChildren(...LABEL_COLORS.map((color) => h('button', {
      type: 'button',
      class: `label-swatch ${colorState.color === color ? 'selected' : ''}`,
      style: { background: color },
      'aria-label': `Label colour ${color}`,
      onclick: () => { colorState.color = color; renderSwatches(); },
    })));
  };
  const create = () => {
    const id = createLabel(newName.value, colorState.color);
    if (id === -1) {
      toast('Invalid label: 1–24 characters, letters/digits/- only (no spaces)', 'error');
      return;
    }
    const created = store.db.labelsById.get(Number(id));
    if (created) toast(`Label “${created.name}” ready`);
    newName.value = '';
    renderList();
  };
  newName.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); create(); }
  });
  renderSwatches();
  renderList();

  dialog({
    title: 'Labels',
    body: h('div', null,
      h('div', { class: 'small muted', style: { marginBottom: '8px' }, text: 'Labels are shared by tickets and tasks on every device. Names are case-sensitive (UI ≠ ui) and may only use letters, digits and “-”.' }),
      list,
      h('div', { class: 'dialog-section-label', style: { marginTop: '14px' }, text: 'New label' }),
      h('div', { class: 'label-manager-create' },
        newName,
        swatches,
        h('button', { type: 'button', class: 'btn btn-primary btn-sm label-manager-create-btn', text: 'Add label', onclick: create }))),
    actions: [{ label: 'Done', kind: 'primary' }],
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
