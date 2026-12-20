// Read-only inline attachment view for surfaces that show a ticket's details
// outside the ticket editor: the board card's expanded Details and the linked
// project-note row details. Bytes are fetched lazily — only when the details
// area is expanded — so collapsed cards never touch Firestore.
//
// Images render inline (click = preview overlay with Download); other files are
// compact name + size rows with a Download button.

import { h, toast } from './dom.js';
import { openImageLightbox } from './image-lightbox.js';
import { activeWriteUid, fetchAttachment, ACCOUNT_CHANGED_MESSAGE } from './firebase.js';
import {
  attachmentDataUrl, formatAttachmentSize, parseAttachments,
} from './attachments.js';

// V16 R4: read the attachment documents of the account whose data is loaded,
// only while it is still the live auth account (demo mode: 'demo').
function authorUid() {
  return activeWriteUid();
}

function downloadDoc(doc, fallbackName) {
  const url = attachmentDataUrl(doc);
  if (!url) {
    toast('That attachment could not be read', 'error');
    return;
  }
  const link = h('a', { href: url, download: doc.name || fallbackName || 'attachment' });
  document.body.appendChild(link);
  link.click();
  link.remove();
}

async function loadDoc(meta) {
  const uid = authorUid();
  if (!uid) {
    // The tab no longer owns the loaded account: never read under a stale uid.
    toast(ACCOUNT_CHANGED_MESSAGE, 'error');
    return null;
  }
  try {
    return await fetchAttachment(uid, meta.id);
  } catch (err) {
    toast(`Could not load “${meta.name}”: ${err?.message || err}`, 'error');
    return null;
  }
}

/**
 * v15 §3: image previews now open the shared full-screen lightbox. Kept as a
 * named function so any caller/test that imported it keeps working.
 */
function openImagePreview(meta, doc) {
  const url = attachmentDataUrl(doc);
  if (!url) {
    toast('That attachment could not be read', 'error');
    return;
  }
  openImageLightbox({
    src: url,
    name: meta.name,
    downloadUrl: /^(data:|blob:)/i.test(url) ? url : null,
  });
}

function imageRow(meta) {
  const thumb = h('span', { class: 'ticket-card-attachment-thumb ticket-card-attachment-loading', text: '…' });
  const name = h('div', { class: 'ticket-card-attachment-name', text: meta.name });
  const size = h('div', { class: 'ticket-card-attachment-meta small muted', text: formatAttachmentSize(meta.size) });
  const wrap = h('button', {
    type: 'button',
    class: 'ticket-card-attachment ticket-card-attachment-image',
    title: `Preview ${meta.name}`,
    onclick: async () => {
      const doc = await loadDoc(meta);
      if (doc) openImagePreview(meta, doc);
    },
  }, thumb, name, size);
  (async () => {
    const doc = await loadDoc(meta);
    if (!doc) {
      thumb.classList.remove('ticket-card-attachment-loading');
      thumb.textContent = '⚠';
      thumb.title = 'Not uploaded yet — open this ticket on the device that added it, or sign in there';
      return;
    }
    thumb.classList.remove('ticket-card-attachment-loading');
    thumb.replaceChildren(h('img', { class: 'ticket-card-attachment-thumb-img', alt: meta.name, src: attachmentDataUrl(doc) }));
  })();
  return wrap;
}

function fileRow(meta) {
  return h('div', { class: 'ticket-card-attachment ticket-card-attachment-file', 'data-attachment-id': String(meta.id) },
    h('span', { class: 'ticket-card-attachment-file-icon', text: '📄' }),
    h('div', { class: 'ticket-card-attachment-file-info' },
      h('div', { class: 'ticket-card-attachment-name', text: meta.name }),
      h('div', { class: 'ticket-card-attachment-meta small muted', text: formatAttachmentSize(meta.size) })),
    h('button', {
      type: 'button',
      class: 'btn btn-ghost btn-sm ticket-card-attachment-download',
      text: 'Download',
      onclick: async () => {
        const doc = await loadDoc(meta);
        if (doc) downloadDoc(doc, meta.name);
      },
    }));
}

/**
 * Build a lazily-loaded attachment list for one ticket.
 * The returned node stays hidden/empty until `load()` is called (when the
 * Details area is expanded); `count` lets callers decide whether to show the
 * Details affordance at all.
 */
export function inlineTicketAttachments(ticket) {
  const attachments = parseAttachments(ticket?.attachments);
  const node = h('div', { class: 'ticket-card-attachments', hidden: true, 'data-attachment-count': String(attachments.length) });
  // The board card itself is a button (click opens the ticket editor): clicks
  // inside the attachment list must not bubble and reopen it.
  node.addEventListener('click', (event) => event.stopPropagation());
  let loaded = false;
  const load = () => {
    if (!attachments.length || loaded) return;
    loaded = true;
    node.hidden = false;
    node.replaceChildren(...attachments.map((meta) => (
      meta.kind === 'IMAGE' ? imageRow(meta) : fileRow(meta)
    )));
  };
  return { node, load, count: attachments.length };
}
