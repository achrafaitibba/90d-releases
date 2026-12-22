// Note editor — checklist rows, move-to-project, project link.

import { h, dialog, isSwapBlur, requestRender, toast } from '../dom.js';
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

// ---------------------------------------------------------- editor draft row
// V17 §3: the draft row's text lives in module state, not only in the DOM, so a
// store emit / sync re-render keeps the typed text + caret and never commits on
// the render-caused blur. Shape: { noteId, text, focusPending }. Reset whenever
// the editor renders for a different note.
let draftState = null;

// V17 §3: which row Details areas are open in the current note. Kept across the
// shell's re-renders so a store emit while editing a row's details does not
// collapse the area and drop focus/caret (it still starts collapsed). Cleared
// when the editor opens a different note.
let editorNoteId = null;
const openDetails = new Set();

/** Fresh row record from the store (never a stale render closure). */
function freshRow(rowId) {
  return store.db.noteRows.find((row) => row.id === rowId) || null;
}

function focusDraftInput(input) {
  if (!input || !input.isConnected) return false;
  input.focus({ preventScroll: true });
  try {
    const end = input.value.length;
    input.setSelectionRange(end, end);
  } catch { /* ignore */ }
  return true;
}

function openDraft(note) {
  // "+ Add row": if an open draft has non-blank text, commit it first and then
  // open a fresh blank one. Blur the focused draft explicitly so a real blur
  // commit always runs before the new blank draft is created (and so the old
  // input can never be re-focused/mistaken for the fresh draft after render).
  const live = document.querySelector('[data-focus="note-draft"]');
  if (live && live === document.activeElement) live.blur();
  if (draftState && draftState.noteId === note.id) {
    const pending = String(draftState.text || '').trim();
    if (pending) {
      draftState = null;
      addNoteRow(note.id, pending, '');
    }
  }
  draftState = { noteId: note.id, text: '', focusPending: true };
  requestRender();
}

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
    // V17 §3: never commit on a render/swap blur; compare against fresh state.
    if (isSwapBlur(textarea)) return;
    const live = freshRow(rowData.id);
    if (!live) return;
    if (textarea.value !== (live.details || '')) updateNoteRow(live.id, { details: textarea.value });
  };
  textarea.addEventListener('blur', commit);
  const area = h('div', { class: 'note-details' }, textarea, attachments.node);
  // v17 §3: details start collapsed, but stay open across re-renders while the
  // user is editing them (otherwise a store emit would collapse the area).
  const wasOpen = openDetails.has(rowData.id);
  area.hidden = !wasOpen;
  if (wasOpen) attachments.load();
  const toggle = (btn) => {
    const showing = !area.hidden;
    const live = freshRow(rowData.id);
    if (showing && live && textarea.value !== (live.details || '')) commit();
    area.hidden = showing;
    if (!showing) {
      openDetails.add(rowData.id);
      attachments.load();
      setTimeout(() => textarea.focus(), 30);
      btn.classList.add('active');
    } else {
      openDetails.delete(rowData.id);
      btn.classList.remove('active');
    }
  };
  return { area, toggle, attachmentCount: attachments.count, open: wasOpen };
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
    // V17 §3: skip render-caused blurs; write against the fresh row record.
    if (isSwapBlur(text)) return;
    const live = freshRow(rowData.id);
    if (!live) return;
    if (text.value !== live.text) updateNoteRow(live.id, { text: text.value });
  };
  text.addEventListener('blur', commit);
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); text.blur(); }
  });

  const { area, toggle, attachmentCount, open: detailsOpen } = detailsArea(rowData);
  const hasDetails = Boolean((rowData.details || '').trim()) || attachmentCount > 0;
  const detailsBtn = h('button', {
    class: `plan-edit details-toggle ${hasDetails ? 'has-details' : ''} ${detailsOpen ? 'active' : ''}`.trim(),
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

/** The single editor draft row, rendered from module state (V17 §3). */
function draftRow(noteId) {
  if (!draftState || draftState.noteId !== noteId) return null;
  const input = h('input', {
    class: 'note-row-input',
    type: 'text',
    value: draftState.text || '',
    placeholder: 'Write a task…',
    'data-focus': 'note-draft',
    'aria-label': 'New task row',
    maxlength: '500',
  });
  const wrap = h('div', { class: 'note-row draft' }, h('span', { style: { width: '18px' } }), input);
  // "+ Add row" asks for the fresh draft to be focused; do it after the shell
  // swap has inserted this exact element (a microtask scheduled during the rAF
  // render runs after replaceChildren, so the stale pre-render input can never
  // be focused/captured by mistake).
  if (draftState.focusPending) {
    draftState.focusPending = false;
    queueMicrotask(() => {
      if (draftState && draftState.noteId === noteId) focusDraftInput(input);
    });
  }
  let finished = false;
  const endDraft = (commit) => {
    if (finished) return;
    if (commit) {
      const value = input.value.trim();
      if (!value) {
        // Blank draft: nothing to add; drop it without touching the store.
        finished = true;
        draftState = null;
        requestRender();
        return;
      }
      // Commit once on a real blur / Enter (never on a render/swap blur), and
      // only if the note still exists in the fresh store.
      const note = store.db.notesById.get(Number(noteId));
      finished = true;
      draftState = null;
      if (note) addNoteRow(note.id, value, '');
      return;
    }
    // Escape: discard the draft.
    finished = true;
    draftState = null;
    requestRender();
  };
  input.addEventListener('input', () => {
    if (draftState && draftState.noteId === noteId) draftState.text = input.value;
  });
  input.addEventListener('blur', () => {
    if (isSwapBlur(input)) return;
    endDraft(true);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); endDraft(true); }
    if (e.key === 'Escape') { e.preventDefault(); endDraft(false); }
  });
  return wrap;
}

export function noteEditorScreen(rawId) {
  const noteId = Number(rawId);
  // Reset per-note editor UI state when the editor opens a different note.
  if (editorNoteId !== noteId) {
    editorNoteId = noteId;
    openDetails.clear();
    if (draftState && draftState.noteId !== noteId) draftState = null;
  }
  const note = store.db.notesById.get(noteId);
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
    // V17 §3: a render/swap blur must not commit; compare with the fresh note.
    if (isSwapBlur(titleInput)) return;
    const live = store.db.notesById.get(note.id);
    if (!live) return;
    if (titleInput.value.trim() && titleInput.value !== live.title) updateNote(live.id, { title: titleInput.value });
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
      h('div', { class: 'checklist drafts' }, draftRow(note.id)),
      h('button', {
        class: 'btn btn-ghost btn-sm add-note-row-btn',
        style: { marginTop: '10px' },
        text: '+ Add row',
        // V17: keep the focused draft alive through mousedown so the blur-commit
        // render cannot reflow the button between mousedown and mouseup (which
        // swallowed the click). openDraft() commits the draft itself.
        onmousedown: (e) => e.preventDefault(),
        onclick: () => openDraft(note),
      }),
      project
        ? h('div', { class: 'small muted', style: { marginTop: '10px' }, text: 'Rows in a project note are tickets in the project’s default status. Checking a row marks its ticket done.' })
        : h('div', { class: 'small muted', style: { marginTop: '10px' }, text: 'Move this note into a project to turn its rows into tickets.' }),
    ),
    h('div', { style: { height: '16px' } }),
  );
  return { node, wide: false };
}
