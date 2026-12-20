// Note editor — checklist rows, move-to-project, project link.

import { h, dialog, toast } from '../dom.js';
import { icon } from '../icons.js';
import { header, labelChips, priorityBadge } from '../components.js';
import {
  addNoteRow, deleteNote, deleteNoteRow, noteProgress, promoteNoteToProject,
  setNotePinned, store, toggleNoteRow, updateNote, updateNoteRow,
} from '../store.js';
import { openMoveNoteDialog, openNoteRowEditor } from '../project-dialogs.js';
import {
  activeWriteUid, deleteAttachmentDocs, ACCOUNT_CHANGED_MESSAGE, isAccountChangedError,
} from '../firebase.js';
import { inlineTicketAttachments } from '../ticket-attachment-view.js';
import { goBack, navigate } from '../router.js';

function detailsArea(rowData) {
  const linkedTicket = rowData.ticketId
    ? store.db.tickets.find((ticket) => ticket.id === rowData.ticketId)
    : null;
  // v14 A: a linked ticket's attachments render in the row details, lazily on
  // expand (same compact view as the board card).
  const attachments = inlineTicketAttachments(linkedTicket);
  const textarea = h('textarea', {
    class: 'note-details-input',
    rows: '3',
    placeholder: 'Add details — long text, links, acceptance criteria…',
    'data-focus': `note-row-details-${rowData.id}`,
    maxlength: '20000',
  });
  textarea.value = rowData.details || '';
  const commit = () => {
    if (textarea.value !== (rowData.details || '')) updateNoteRow(rowData.id, { details: textarea.value });
  };
  textarea.addEventListener('blur', commit);
  const area = h('div', { class: 'note-details' }, textarea, attachments.node);
  area.hidden = true; // details are always hidden until the Details affordance is clicked
  const toggle = (btn) => {
    const showing = !area.hidden;
    if (showing && textarea.value !== (rowData.details || '')) commit();
    area.hidden = showing;
    if (!showing) {
      attachments.load();
      setTimeout(() => textarea.focus(), 30);
      btn.classList.add('active');
    } else {
      btn.classList.remove('active');
    }
  };
  return { area, toggle, attachmentCount: attachments.count };
}

function row(rowData) {
  const checkbox = h('input', {
    type: 'checkbox',
    checked: rowData.done,
    'aria-label': rowData.done ? 'Mark as not done' : 'Mark as done',
    onchange: () => toggleNoteRow(rowData.id),
  });
  const text = h('input', {
    class: `note-row-input ${rowData.done ? 'done' : ''}`,
    type: 'text',
    value: rowData.text,
    placeholder: 'Write a task…',
    'data-focus': `note-row-${rowData.id}`,
    maxlength: '500',
  });
  const commit = () => {
    if (text.value !== rowData.text) updateNoteRow(rowData.id, { text: text.value });
  };
  text.addEventListener('blur', commit);
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); text.blur(); }
  });

  const { area, toggle, attachmentCount } = detailsArea(rowData);
  const hasDetails = Boolean((rowData.details || '').trim()) || attachmentCount > 0;
  const detailsBtn = h('button', {
    class: `plan-edit details-toggle ${hasDetails ? 'has-details' : ''}`,
    style: { color: hasDetails ? 'var(--primary-strong)' : 'var(--text-3)' },
    'aria-label': hasDetails ? 'Show task details' : 'Add task details',
    title: hasDetails ? 'Show details' : 'Add details',
    html: icon('info', 15).outerHTML,
  });
  detailsBtn.addEventListener('click', () => toggle(detailsBtn));

  // Task popup affordance (priority / labels / created / last edited).
  const metaBtn = h('button', {
    type: 'button',
    class: 'plan-edit note-row-meta-btn',
    style: { color: rowData.priority || (rowData.labelIds || []).length ? 'var(--primary-strong)' : 'var(--text-3)' },
    'aria-label': 'Task options: priority, labels and dates',
    title: 'Priority, labels and dates',
    onclick: () => openNoteRowEditor({ row: rowData, onSaved: () => {} }),
    html: icon('tag', 15).outerHTML,
  });

  const metaChips = labelChips(rowData.labelIds);
  const priority = priorityBadge(rowData.priority);
  const meta = (priority || metaChips.length)
    ? h('div', { class: 'note-row-meta' }, priority, ...metaChips)
    : null;

  return h('div', { class: 'note-row-wrap' },
    h('div', { class: 'note-row' },
      checkbox,
      h('div', { class: 'note-row-main' }, text, meta),
      detailsBtn,
      metaBtn,
      h('button', {
        class: 'plan-edit',
        style: { color: 'var(--text-3)' },
        'aria-label': 'Delete row',
        onclick: () => dialog({
          title: 'Delete this row?',
          body: rowData.ticketId
            ? `“${rowData.text}” and its linked project ticket will be deleted. This cannot be undone.`
            : `“${rowData.text}” will be deleted. This cannot be undone.`,
          actions: [
            { label: 'Cancel', kind: 'ghost' },
            {
              label: 'Delete',
              kind: 'danger',
              onClick: () => {
                // v14: deleting a mirrored row also deletes its ticket; clean up
                // the ticket's attachment documents best-effort.
                const linked = rowData.ticketId
                  ? store.db.tickets.find((t) => t.id === rowData.ticketId)
                  : null;
                deleteNoteRow(rowData.id);
                // V16 R4: clean up the linked ticket's attachment docs only for
                // the account that still owns the loaded data; surface a clear
                // toast instead of writing/reading under a stale uid.
                if (linked) {
                  const gone = linked.attachments || [];
                  const uid = activeWriteUid();
                  if (!uid) {
                    if (gone.length) toast(ACCOUNT_CHANGED_MESSAGE, 'error');
                  } else {
                    deleteAttachmentDocs(uid, gone).catch((err) => {
                      if (isAccountChangedError(err)) toast(ACCOUNT_CHANGED_MESSAGE, 'error');
                    });
                  }
                }
              },
            },
          ],
        }),
        html: icon('trash', 15).outerHTML,
      }),
    ),
    area,
  );
}

/** A row that only exists in the editor until the user types something. */
function createDraftRow(noteId, onDiscard) {
  const text = h('input', {
    class: 'note-row-input',
    type: 'text',
    placeholder: 'Write a task…',
    maxlength: '500',
  });
  const wrap = h('div', { class: 'note-row draft' }, h('span', { style: { width: '18px' } }), text);
  let committed = false;
  const commit = () => {
    if (committed) return;
    const value = text.value.trim();
    if (!value) {
      wrap.remove();
      if (onDiscard) onDiscard();
      return;
    }
    committed = true;
    addNoteRow(noteId, value, '');
  };
  text.addEventListener('blur', commit);
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commit(); }
    if (e.key === 'Escape') { wrap.remove(); if (onDiscard) onDiscard(); }
  });
  setTimeout(() => text.focus(), 30);
  return wrap;
}

export function noteEditorScreen(rawId) {
  const note = store.db.notesById.get(Number(rawId));
  if (!note) {
    return {
      node: h('div', null,
        header({ title: 'Note', back: () => goBack('/notes') }),
        h('div', { class: 'card' }, h('div', { class: 'empty', text: 'This note no longer exists.' }))),
      wide: false,
    };
  }
  const project = note.projectId ? store.db.projectsById.get(note.projectId) : null;
  const rows = store.db.noteRowsByNote.get(note.id) || [];
  const progress = noteProgress(note.id);

  const titleInput = h('input', {
    class: 'note-title-input',
    type: 'text',
    value: note.title,
    maxlength: '120',
    'data-focus': 'note-title',
    'aria-label': 'Note title',
  });
  const commitTitle = () => {
    if (titleInput.value.trim() && titleInput.value !== note.title) updateNote(note.id, { title: titleInput.value });
  };
  titleInput.addEventListener('blur', commitTitle);
  titleInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); titleInput.blur(); } });

  // v13: turn a standalone note into a project (the note keeps its identity and
  // becomes the project note; its rows become tickets).
  const confirmPromote = () => {
    if (project) return;
    dialog({
      title: 'Turn this note into a project?',
      body: 'The note becomes a project with the same name; its rows become tickets.',
      actions: [
        { label: 'Cancel', kind: 'ghost' },
        {
          label: 'Turn into project',
          kind: 'primary',
          onClick: () => {
            const projectId = promoteNoteToProject(note.id);
            if (!(projectId > 0)) {
              toast('Could not turn this note into a project', 'error');
              return;
            }
            toast('Note turned into a project');
            navigate(`/projects/${projectId}`);
          },
        },
      ],
    });
  };

  const node = h('div', null,
    header({
      eyebrow: project ? `Project note · ${project.name}` : 'Standalone note',
      title: 'Note',
      back: () => goBack('/notes'),
      right: [
        h('button', {
          class: `icon-btn note-pin-btn ${note.pinned ? 'pinned' : ''}`,
          'aria-label': note.pinned ? `Unpin ${note.title}` : `Pin ${note.title}`,
          'aria-pressed': note.pinned ? 'true' : 'false',
          title: note.pinned ? 'Unpin note' : 'Pin note',
          text: '📌',
          onclick: () => setNotePinned(note.id, !note.pinned),
        }),
        project
          ? h('button', { class: 'btn btn-outline btn-sm', text: 'Open project', onclick: () => navigate(`/projects/${project.id}`) })
          : h('button', {
            class: 'btn btn-outline btn-sm turn-into-project-btn',
            text: 'Turn into project',
            onclick: () => confirmPromote(),
          }),
        project
          ? null
          : h('button', { class: 'btn btn-ghost btn-sm', text: 'Move to project', onclick: () => openMoveNoteDialog(note, (projectId) => navigate(`/projects/${projectId}`)) }),
        h('button', {
          class: 'btn btn-danger btn-sm',
          text: 'Delete',
          onclick: () => dialog({
            title: `Delete “${note.title}”?`,
            body: project
              ? 'This deletes the project’s note and the tickets created from it. The project itself stays.'
              : 'This deletes the note and its checklist.',
            actions: [
              { label: 'Cancel', kind: 'ghost' },
              {
                label: 'Delete',
                kind: 'danger',
                onClick: () => {
                  deleteNote(note.id);
                  navigate('/notes');
                },
              },
            ],
          }),
        }),
      ],
    }),
    h('div', { class: 'card note-editor-card' },
      h('div', { class: 'row between' },
        titleInput,
        note.pinned ? h('span', { class: 'pin-marker', title: 'Pinned', text: '📌' }) : null,
        h('span', { class: 'badge badge-neutral', text: `${progress.done}/${progress.total} done` })),
      h('div', { class: 'checklist' },
        rows.length
          ? rows.map((rowData) => row(rowData))
          : h('div', { class: 'small muted', style: { padding: '8px 0' }, text: 'No rows yet — add the first task below.' })),
      h('div', { class: 'checklist drafts' }),
      h('button', {
        class: 'btn btn-ghost btn-sm',
        style: { marginTop: '10px' },
        text: '+ Add row',
        onclick: (e) => {
          const container = e.currentTarget.closest('.note-editor-card').querySelector('.checklist.drafts');
          container.appendChild(createDraftRow(note.id));
        },
      }),
      project
        ? h('div', { class: 'small muted', style: { marginTop: '10px' }, text: 'Rows in a project note are tickets in the project’s default status. Checking a row marks its ticket done.' })
        : h('div', { class: 'small muted', style: { marginTop: '10px' }, text: 'Move this note into a project to turn its rows into tickets.' }),
    ),
    h('div', { style: { height: '16px' } }),
  );
  return { node, wide: false };
}
