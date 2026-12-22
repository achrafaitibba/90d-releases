// Ticket attachments (V14, docs/FEATURES_V14.md §1).
//
// Attachment *metadata* travels inside the sync snapshot as
// `ticket.attachments: [{ id, name, mime, size, kind: 'IMAGE'|'FILE' }]`.
// The bytes never travel in the snapshot: they live in a Firestore document at
// `users/{uid}/sync/att_{id}` (already allowed by the deployed rules) and are
// read/written through the helpers in firebase.js. In demo mode (or before
// Firebase initialises) the same helpers fall back to the in-memory Map below,
// seeded with one tiny image and one small text file so the browser e2e can
// exercise the inline preview + download paths without a backend.
//
// Everything here except the browser-only file helpers is pure Node-testable.

// V18: 750 KiB raw (768,000 bytes). This is the largest file whose base64
// payload plus document metadata still fits Firestore's 1 MiB (1,048,576 B)
// single-document limit: 768,000 raw -> 1,024,000 base64 chars + ~1-2 KB
// metadata. Files stay in the exact V14 single-document shape (`data` base64);
// no chunking and no new fields.
export const MAX_ATTACHMENT_BYTES = 750 * 1024;
export const ATTACHMENT_LIMIT_LABEL = '750 KB';
export const MAX_ATTACHMENTS_PER_TICKET = 8;
export const MAX_IMAGE_SIDE = 1600;
export const ATTACHMENT_NAME_MAX = 200;

export const KINDS = Object.freeze({ IMAGE: 'IMAGE', FILE: 'FILE' });

const num = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

const MIME_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;

/** Lowercase, syntactically valid mime type (fallback: octet-stream). */
export function safeMime(raw) {
  const value = String(raw ?? '').trim().toLowerCase();
  return MIME_RE.test(value) ? value : 'application/octet-stream';
}

/** Trimmed display name, truncated to a sane length. */
export function safeAttachmentName(raw, fallback = 'attachment') {
  const value = String(raw ?? '').trim().replace(/[\r\n\t]/g, ' ');
  if (!value) return fallback;
  return value.length > ATTACHMENT_NAME_MAX ? value.slice(0, ATTACHMENT_NAME_MAX) : value;
}

export function isImageMime(mime) {
  return /^image\//.test(safeMime(mime));
}

/** Kind for a new attachment: explicit kind wins, else inferred from the mime. */
export function attachmentKind(mime, declared) {
  if (declared === KINDS.IMAGE || declared === KINDS.FILE) return declared;
  return isImageMime(mime) ? KINDS.IMAGE : KINDS.FILE;
}

/**
 * One accepted wire metadata entry, or null when malformed. Ids must be
 * positive, names non-empty and the size a non-negative number (unknown kind
 * is inferred from the mime so older/looser writers still parse).
 */
export function normaliseAttachment(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = num(raw.id, 0);
  if (!Number.isFinite(id) || id <= 0) return null;
  const name = safeAttachmentName(raw.name, '');
  if (!name) return null;
  const mime = safeMime(raw.mime);
  return {
    id,
    name,
    mime,
    size: Math.max(0, Math.floor(num(raw.size, 0))),
    kind: attachmentKind(mime, raw.kind),
  };
}

/** Parsed `ticket.attachments`: valid entries only, unique + sorted by id. */
export function parseAttachments(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const entry of raw) {
    const normalised = normaliseAttachment(entry);
    if (!normalised || seen.has(normalised.id)) continue;
    seen.add(normalised.id);
    out.push(normalised);
  }
  return out.sort((a, b) => a.id - b.id);
}

/** Wire form of `ticket.attachments` (sorted unique metadata, no bytes). */
export function attachmentsToWire(list) {
  return parseAttachments(list).map((entry) => ({
    id: entry.id,
    name: entry.name,
    mime: entry.mime,
    size: entry.size,
    kind: entry.kind,
  }));
}

/** Room left before the per-ticket cap (never negative). */
export function remainingAttachmentSlots(attachments) {
  const used = Array.isArray(attachments) ? attachments.length : 0;
  return Math.max(0, MAX_ATTACHMENTS_PER_TICKET - used);
}

/** Human size for attachment rows ("< 1 KB", "12.4 KB", "1.2 MB"). */
/** Rejection text for a file over the per-file cap. */
export function attachmentLimitMessage(name, bytes) {
  return `“${safeAttachmentName(name, 'attachment')}” is ${formatAttachmentSize(bytes)} — the limit is ${ATTACHMENT_LIMIT_LABEL} per file.`;
}

export function formatAttachmentSize(bytes) {
  const size = Math.max(0, Number(bytes) || 0);
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(2)} MB`;
}

const EXTENSION_BY_MIME = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'application/json': 'json',
  'application/zip': 'zip',
};

/** Suggested file extension for a mime type ('' when unknown). */
export function extensionForMime(mime) {
  const type = safeMime(mime);
  if (EXTENSION_BY_MIME[type]) return EXTENSION_BY_MIME[type];
  if (type.startsWith('text/')) return 'txt';
  return '';
}

/** Replace the extension of a file name (or add one when the mime is known). */
export function withMimeExtension(name, mime) {
  const ext = extensionForMime(mime);
  if (!ext) return safeAttachmentName(name);
  const base = safeAttachmentName(name).replace(/\.[A-Za-z0-9]{1,8}$/, '');
  return `${base}.${ext}`;
}

// ------------------------------------------------------------------ preview

/**
 * How an attachment can be previewed in the browser:
 *   'image' (inline <img>), 'text' (decoded <pre>), 'embed' (PDF in <embed>),
 *   null (Download only).
 */
export function previewKind(mime) {
  const type = safeMime(mime);
  if (type === 'application/pdf') return 'embed';
  if (type.startsWith('text/') || ['application/json', 'application/xml', 'application/x-yaml', 'application/csv'].includes(type)) {
    return 'text';
  }
  if (type.startsWith('image/') && type !== 'image/svg+xml') return 'image';
  return null;
}

/** True for mimes the browser can render as an inline <img> in the editor. */
export function isInlineImage(mime) {
  return previewKind(mime) === 'image';
}

/** True when the attachment can be previewed at all (button shown). */
export function isPreviewable(mime) {
  return previewKind(mime) !== null;
}

export function base64Clean(data) {
  return String(data ?? '').replace(/\s+/g, '');
}

/** `data:<mime>;base64,<data>` used by <img>/download links. */
export function attachmentDataUrl(doc) {
  if (!doc || !doc.data) return '';
  return `data:${safeMime(doc.mime)};base64,${base64Clean(doc.data)}`;
}

/** Raw byte length of a base64 payload (without allocating a buffer). */
export function base64ByteLength(data) {
  const value = base64Clean(data);
  if (!value) return 0;
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  return Math.floor((value.length * 3) / 4) - padding;
}

/** Decoded UTF-8 text of a base64 payload (browser + Node). */
export function base64ToText(data) {
  const clean = base64Clean(data);
  if (!clean) return '';
  const binary = typeof atob === 'function'
    ? atob(clean)
    : Buffer.from(clean, 'base64').toString('binary');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes);
  return binary;
}

// ------------------------------------------------------------- demo fallback
// Module-level Map used whenever the app runs in demo mode or Firebase is not
// initialised yet. Keys are the attachment ids as strings; the values are the
// exact Firestore document shape so the rest of the UI is backend-agnostic.

const memoryAttachments = new Map();

export function resetDemoAttachments() {
  memoryAttachments.clear();
}

/** Store one attachment document in the in-memory fallback map. */
export async function demoUploadAttachment(uid, doc) {
  const id = num(doc?.id, 0);
  if (id <= 0) throw new Error('Attachment id is missing');
  memoryAttachments.set(String(id), {
    id,
    ticketId: num(doc.ticketId, 0),
    name: safeAttachmentName(doc.name),
    mime: safeMime(doc.mime),
    size: Math.max(0, Math.floor(num(doc.size, 0))),
    data: base64Clean(doc.data),
    createdAt: num(doc.createdAt, Date.now()),
  });
  return true;
}

export async function demoFetchAttachment(uid, id) {
  return memoryAttachments.get(String(num(id, 0))) || null;
}

export async function demoDeleteAttachment(uid, id) {
  memoryAttachments.delete(String(num(id, 0)));
  return true;
}

export function demoAttachmentCount() {
  return memoryAttachments.size;
}

/** All in-memory attachment documents (demo mode self-heal listing). */
export function demoListAttachments() {
  return [...memoryAttachments.values()].map((doc) => ({ ...doc }));
}

// Tiny seeded demo attachments (a 64×64 green PNG + a small text file). The
// ids are stable so demo snapshots can reference them from demo.js.
const DEMO_IMAGE_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAp0lEQVR42u3XsQ3DMBADQE6RoTxYFknr3byCE6QwEBiOShE+QOUXZCHpL89t/Z7Haxk5s82nOv17MtXpPwWq048WmPmepDr9/wLzv1GpTn9VoOV/SHX68wJdf3Oq0/8WaNyLUp3+KNC7k6Y6/bFO8wAP8AAP8AAP8AAP8AAP8AAP8AAP8AAP8AAP8AAP8AAP8AAP8AAP8AAP8AAP8AAP8AAP8MANPLAD+leLHnddrToAAAAASUVORK5CYII=';
const DEMO_TEXT_BASE64 = 'OTBkIGRlbW8gYXR0YWNobWVudAoKVGhpcyBpcyBhIHNtYWxsIHRleHQgZmlsZSBhdHRhY2hlZCB0byB0aGUgdGlja2V0LgpJdCBleGVyY2lzZXMgdGhlIGZpbGUgZG93bmxvYWQgKyBwcmV2aWV3IHBhdGggaW4gZGVtbyBtb2RlLgo=';

export const DEMO_ATTACHMENT_IDS = Object.freeze({ IMAGE: 9700, FILE: 9701 });
export const DEMO_ATTACHMENT_TICKET_ID = 9200;

function demoAttachmentDocs(at = 1765400000000) {
  return [
    {
      id: DEMO_ATTACHMENT_IDS.IMAGE,
      ticketId: DEMO_ATTACHMENT_TICKET_ID,
      name: 'demo-screenshot.png',
      mime: 'image/png',
      size: base64ByteLength(DEMO_IMAGE_BASE64),
      data: DEMO_IMAGE_BASE64,
      createdAt: at,
    },
    {
      id: DEMO_ATTACHMENT_IDS.FILE,
      ticketId: DEMO_ATTACHMENT_TICKET_ID,
      name: 'demo-notes.txt',
      mime: 'text/plain',
      size: base64ByteLength(DEMO_TEXT_BASE64),
      data: DEMO_TEXT_BASE64,
      createdAt: at,
    },
  ];
}

/** Wire metadata of the seeded demo attachments (used by demo.js). */
export function demoAttachmentMetadata() {
  return attachmentsToWire(demoAttachmentDocs().map((doc) => ({
    ...doc,
    kind: attachmentKind(doc.mime),
  })));
}

/** Populate the in-memory attachment store with the demo files. */
export async function seedDemoAttachments() {
  const docs = demoAttachmentDocs();
  await Promise.all(docs.map((doc) => demoUploadAttachment('demo', doc)));
}

// ------------------------------------------------------- new attachment flow
// Browser-only helpers used by the ticket editor. They are async because image
// downscaling goes through canvas; all failures come back as { ok:false, error }
// so the editor can toast the reason and keep the dialog open.

function browserOnly(fn) {
  return typeof document === 'undefined' ? Promise.reject(new Error('Attachments need a browser.')) : fn();
}

function readFileAsDataUrl(file) {
  return browserOnly(() => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Could not read the file.'));
    reader.readAsDataURL(file);
  }));
}

function loadImage(url) {
  return browserOnly(() => new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not read the image.'));
    img.src = url;
  }));
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Could not encode the image.'));
    }, type, quality);
  });
}

async function blobToBase64(blob) {
  const dataUrl = await readFileAsDataUrl(blob);
  const comma = dataUrl.indexOf(',');
  return comma >= 0 ? dataUrl.slice(comma + 1) : '';
}

async function drawScaled(img, width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, width);
  canvas.height = Math.max(1, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not prepare the image.');
  ctx.fillStyle = '#ffffff'; // JPEG has no alpha: flatten on white
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/**
 * Downscale/re-encode an image file until it fits MAX_ATTACHMENT_BYTES.
 * Returns a Blob (JPEG/PNG) or throws a user-facing Error.
 */
export async function compressImageFile(file, maxBytes = MAX_ATTACHMENT_BYTES) {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const sourceW = img.naturalWidth || img.width;
    const sourceH = img.naturalHeight || img.height;
    if (!sourceW || !sourceH) throw new Error('That image has no size.');
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(sourceW, sourceH));
    let width = Math.max(1, Math.round(sourceW * scale));
    let height = Math.max(1, Math.round(sourceH * scale));
    // PNG keeps crisp screenshots; other raster formats become JPEG.
    let type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    let blob = await canvasToBlob(await drawScaled(img, width, height), type, 0.92);
    // Quality steps first (cheap), then shrink the longest side.
    for (let quality = 0.9; blob.size > maxBytes && quality >= 0.5; quality -= 0.15) {
      if (type === 'image/png') {
        type = 'image/jpeg';
        quality = 0.9;
      }
      blob = await canvasToBlob(await drawScaled(img, width, height), type, quality);
      if (type === 'image/jpeg' && quality <= 0.5) break;
    }
    for (let attempt = 0; blob.size > maxBytes && attempt < 6; attempt += 1) {
      width = Math.max(1, Math.round(width * 0.75));
      height = Math.max(1, Math.round(height * 0.75));
      blob = await canvasToBlob(await drawScaled(img, width, height), 'image/jpeg', 0.8);
      type = 'image/jpeg';
    }
    if (blob.size > maxBytes) {
      throw new Error(`That image is too large even after resizing (limit ${ATTACHMENT_LIMIT_LABEL}).`);
    }
    return { blob, mime: type };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Validate + prepare one selected File for saving on a ticket.
 * Returns `{ ok:true, draft }` with `{ id, name, mime, size, kind, data, dataUrl }`
 * or `{ ok:false, error }` for the editor toast.
 */
export async function prepareAttachmentFile(file, id) {
  if (!file) return { ok: false, error: 'No file selected.' };
  const kind = attachmentKind(file.type);
  const originalName = safeAttachmentName(file.name || 'attachment');
  if (kind === KINDS.IMAGE) {
    // Small images are re-encoded too: uniform + strips metadata + safe mime.
    try {
      const { blob, mime } = await compressImageFile(file);
      const data = await blobToBase64(blob);
      return {
        ok: true,
        draft: {
          id,
          name: withMimeExtension(originalName, mime),
          mime,
          size: blob.size,
          kind: KINDS.IMAGE,
          data,
          dataUrl: `data:${mime};base64,${data}`,
        },
      };
    } catch (err) {
      return { ok: false, error: err?.message || 'Could not prepare the image.' };
    }
  }
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return {
      ok: false,
      error: attachmentLimitMessage(originalName, file.size),
    };
  }
  try {
    const dataUrl = await readFileAsDataUrl(file);
    const comma = dataUrl.indexOf(',');
    const data = comma >= 0 ? dataUrl.slice(comma + 1) : '';
    return {
      ok: true,
      draft: {
        id,
        name: originalName,
        mime: safeMime(file.type),
        size: file.size,
        kind: KINDS.FILE,
        data,
        dataUrl: '',
      },
    };
  } catch (err) {
    return { ok: false, error: err?.message || 'Could not read the file.' };
  }
}
