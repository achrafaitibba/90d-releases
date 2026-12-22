// Ticket editor "Attachments" section (v14, docs/FEATURES_V14.md §1).
//
// Metadata-only in the snapshot; bytes are uploaded through firebase.js only on
// Save (so Cancel never creates orphan documents), then the ticket is written
// and finally the docs of removed attachments are deleted best-effort.

import { h, toast } from './dom.js';
import { openImageLightbox } from './image-lightbox.js';
import { nextId } from './store.js';
import { activeWriteUid, deleteAttachment, deleteAttachmentDocs, fetchAttachment, uploadAttachment } from './firebase.js';
import {
  ATTACHMENT_LIMIT_LABEL, MAX_ATTACHMENTS_PER_TICKET, attachmentsToWire, base64ToText,
  attachmentDataUrl, formatAttachmentSize, parseAttachments, prepareAttachmentFile, previewKind,
} from './attachments.js';

// V16 R4: the account whose data is loaded, only while it is still the live
// Firebase auth account (demo mode: 'demo'). null = account changed or signed
// out: the write helper throws `account-changed` instead of writing stale bytes.
function authorUid() {
  return activeWriteUid();
}

function downloadDoc(doc, fallbackName) {
  const dataUrl = attachmentDataUrl(doc);
  if (!dataUrl) {
    toast('That attachment could not be read', 'error');
    return;
  }
  const link = h('a', { href: dataUrl, download: doc.name || fallbackName || 'attachment' });
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function base64ToBlob(data, mime) {
  const clean = String(data || '').replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime || 'application/octet-stream' });
}

/**
 * Build the attachments editor block.
 *
 * @returns {{
 *   node: HTMLElement,
 *   count: () => number,
 *   changed: () => boolean,
 *   prepareSave: (ticketId: number) => Promise<object[]>,
 *   afterSave: () => Promise<void>,
 * }}
 */
export function ticketAttachmentsEditor({ ticket = null } = {}) {
  const state = {
    existing: parseAttachments(ticket?.attachments), // signed-in/remote metadata
    added: [],   // { id, name, mime, size, kind, data, dataUrl }
    removed: [], // existing metadata removed in this edit
    saving: false,
  };

  const list = h('div', { class: 'attachment-list' });
  const fileInput = h('input', {
    type: 'file',
    class: 'attachment-input',
    multiple: true,
    'aria-label': 'Add attachment files',
    style: { display: 'none' },
  });
  const addButton = h('button', {
    type: 'button',
    class: 'btn btn-outline btn-sm attachment-add-btn',
    text: '+ Add files',
    onclick: () => fileInput.click(),
  });
  const countLabel = h('span', { class: 'attachment-count small muted' });

  const all = () => [...state.existing, ...state.added];

  const refreshCount = () => {
    const used = all().length;
    countLabel.textContent = `${used} / ${MAX_ATTACHMENTS_PER_TICKET}`;
    addButton.disabled = state.saving || used >= MAX_ATTACHMENTS_PER_TICKET;
  };

  const removeExisting = (meta) => {
    state.existing = state.existing.filter((entry) => entry.id !== meta.id);
    state.removed.push(meta);
  };

  const removeAdded = (draft) => {
    state.added = state.added.filter((entry) => entry.id !== draft.id);
  };

  const fetchDocFor = async (meta) => {
    if (Object.prototype.hasOwnProperty.call(meta, 'data')) {
      return { id: meta.id, name: meta.name, mime: meta.mime, size: meta.size, data: meta.data };
    }
    try {
      return await fetchAttachment(authorUid(), meta.id);
    } catch (err) {
      toast(`Could not load “${meta.name}”: ${err?.message || err}`, 'error');
      return null;
    }
  };

  const download = async (meta) => {
    const doc = await fetchDocFor(meta);
    if (doc) downloadDoc(doc, meta.name);
    else toast('That attachment is no longer available', 'error');
  };

  const closePreview = (previewNode) => {
    if (previewNode._blobUrl) {
      URL.revokeObjectURL(previewNode._blobUrl);
      previewNode._blobUrl = null;
    }
    previewNode.hidden = true;
    previewNode.replaceChildren();
  };

  const openPreview = async (meta, previewNode) => {
    if (!previewNode.hidden) {
      closePreview(previewNode);
      return;
    }
    const kind = previewKind(meta.mime);
    if (!kind) return;
    const doc = await fetchDocFor(meta);
    if (!doc) return;
    if (kind === 'text') {
      previewNode.replaceChildren(h('pre', { class: 'attachment-preview-text', text: base64ToText(doc.data) }));
    } else if (kind === 'image') {
      // v15 §3: images open the full-screen lightbox (zoom/pan/download)
      // instead of the old inline `.attachment-preview-img` panel.
      const url = attachmentDataUrl(doc);
      if (!url) {
        toast('That attachment could not be read', 'error');
        return;
      }
      openImageLightbox({ src: url, name: meta.name, downloadUrl: /^(data:|blob:)/i.test(url) ? url : null });
      // v15: the lightbox replaces the inline preview node, so it must never be
      // marked "open" here — otherwise the next click on the same thumbnail
      // would be swallowed by the preview toggle and the lightbox would not
      // reopen after a close.
      return;
    } else if (kind === 'embed') {
      const url = URL.createObjectURL(base64ToBlob(doc.data, doc.mime));
      previewNode._blobUrl = url;
      const embed = h('embed', {
        class: 'attachment-preview-embed',
        type: doc.mime || 'application/pdf',
        src: url,
        title: meta.name,
      });
      previewNode.replaceChildren(embed);
    }
    previewNode.hidden = false;
  };

  // In-app image review: clicking any thumbnail (draft or saved) opens the
  // attachment preview overlay — never the browser's native image view.
  const showThumb = (wrap, src, meta, launchPreview) => {
    wrap.classList.remove('attachment-thumb-loading');
    wrap.replaceChildren(h('img', { class: 'attachment-thumb-img', alt: meta.name, src }));
    wrap.title = 'Click to preview';
    wrap.addEventListener('click', (event) => {
      event.stopPropagation();
      launchPreview();
    });
  };

  const imageThumb = (meta, launchPreview) => {
    // Existing image: lazy fetch with a loading placeholder; drafts already
    // have their data URL from the canvas re-encode.
    const wrap = h('span', { class: 'attachment-thumb attachment-thumb-loading', text: '…' });
    if (meta.dataUrl) {
      showThumb(wrap, meta.dataUrl, meta, launchPreview);
      return wrap;
    }
    (async () => {
      try {
        const doc = await fetchAttachment(authorUid(), meta.id);
        if (!doc) {
          wrap.textContent = '⚠';
          wrap.title = 'Not uploaded yet — open this ticket on the device that added it, or sign in there';
          return;
        }
        showThumb(wrap, attachmentDataUrl(doc), meta, launchPreview);
      } catch {
        wrap.textContent = '⚠';
        wrap.title = 'Could not load this attachment';
      }
    })();
    return wrap;
  };

  const renderRow = (meta, draft) => {
    const kind = meta.kind === 'IMAGE' ? 'IMAGE' : 'FILE';
    const previewable = previewKind(meta.mime) !== null && kind !== 'IMAGE';
    const previewNode = h('div', { class: 'attachment-preview', hidden: true });
    const row = h('div', { class: 'attachment-row', 'data-attachment-id': String(meta.id) });
    const open = () => openPreview(meta, previewNode);

    const main = h('div', { class: 'attachment-main' },
      kind === 'IMAGE'
        ? imageThumb(meta, open)
        : h('span', { class: 'attachment-file-icon', text: '📄' }),
      h('div', { class: 'attachment-info' },
        h('div', { class: 'attachment-name', title: meta.name, text: meta.name }),
        h('div', { class: 'attachment-meta small muted', text: `${formatAttachmentSize(meta.size)} · ${draft ? 'new' : kind === 'IMAGE' ? 'image' : 'file'}` })));

    const actions = h('div', { class: 'attachment-actions' },
      h('button', {
        type: 'button',
        class: 'btn btn-ghost btn-sm attachment-download-btn',
        text: 'Download',
        onclick: () => download(meta),
      }),
      previewable
        ? h('button', {
          type: 'button',
          class: 'btn btn-ghost btn-sm attachment-preview-btn',
          text: 'Preview',
          onclick: open,
        })
        : null,
      h('button', {
        type: 'button',
        class: 'btn btn-ghost btn-sm attachment-remove-btn',
        'aria-label': `Remove ${meta.name}`,
        title: 'Remove attachment',
        text: '✕',
        onclick: () => {
          if (draft) removeAdded(meta);
          else removeExisting(meta);
          render();
        },
      }));

    row.append(main, actions, previewNode);
    return row;
  };

  const render = () => {
    const rows = all().map((meta) => renderRow(meta, Object.prototype.hasOwnProperty.call(meta, 'data')));
    list.replaceChildren(...(rows.length ? rows : [h('div', {
      class: 'attachment-empty small muted',
      text: 'No attachments yet — add screenshots or files to this ticket.',
    })]));
    refreshCount();
  };

  fileInput.addEventListener('change', async () => {
    const files = [...(fileInput.files || [])];
    fileInput.value = '';
    if (!files.length) return;
    const slots = MAX_ATTACHMENTS_PER_TICKET - all().length;
    if (slots <= 0) {
      toast(`A ticket can have at most ${MAX_ATTACHMENTS_PER_TICKET} attachments`, 'error');
      return;
    }
    if (files.length > slots) {
      toast(`Only ${slots} more attachment${slots === 1 ? '' : 's'} fit on this ticket`, 'error');
    }
    addButton.disabled = true;
    for (const file of files.slice(0, slots)) {
      // eslint-disable-next-line no-await-in-loop
      const result = await prepareAttachmentFile(file, nextId());
      if (!result.ok) {
        toast(result.error, 'error');
        continue;
      }
      state.added.push(result.draft);
    }
    addButton.disabled = false;
    render();
  });

  render();

  return {
    node: h('div', { class: 'field attachment-field' },
      h('label', { text: 'Attachments' }),
      h('div', { class: 'attachment-head' },
        h('span', { class: 'small muted', text: `Images and files (max ${MAX_ATTACHMENTS_PER_TICKET} · ${ATTACHMENT_LIMIT_LABEL} each)` }),
        countLabel,
        addButton),
      fileInput,
      list,
      h('div', { class: 'attachment-help small muted', text: 'Bytes are uploaded when you save. Cancel keeps the cloud untouched.' })),

    count: () => all().length,

    changed: () => state.added.length > 0 || state.removed.length > 0,

    /**
     * Upload new bytes first. Returns the full metadata list to write on the
     * ticket. Throws (after cleaning up this save's uploads) when any upload
     * fails, so the caller aborts the save and nothing is half written.
     */
    async prepareSave(ticketId) {
      const uploaded = [];
      try {
        for (const draft of state.added) {
          // eslint-disable-next-line no-await-in-loop
          await uploadAttachment(authorUid(), {
            id: draft.id,
            ticketId: Number(ticketId) || 0,
            name: draft.name,
            mime: draft.mime,
            size: draft.size,
            data: draft.data,
            createdAt: Date.now(),
          });
          uploaded.push(draft);
        }
      } catch (err) {
        // Best-effort cleanup of this save's uploads; if the account changed
        // mid-save the cleanup is skipped and the original error surfaces.
        const cleanupUid = authorUid();
        if (cleanupUid) {
          for (const draft of uploaded) {
            try {
              // eslint-disable-next-line no-await-in-loop
              await deleteAttachment(cleanupUid, draft.id);
            } catch { /* best effort */ }
          }
        }
        throw err;
      }
      return attachmentsToWire([...state.existing, ...state.added]);
    },

    /** Delete the docs of attachments removed during this edit (best effort). */
    async afterSave() {
      if (!state.removed.length) return;
      await deleteAttachmentDocs(authorUid(), state.removed);
      state.removed = [];
    },
  };
}
