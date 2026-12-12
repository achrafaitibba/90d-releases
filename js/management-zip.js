// Self-contained management export/import as a ZIP (docs/FEATURES_V14.md §15).
//
// The normal JSON/backup paths carry attachment *metadata only* (the bytes are
// separate per-attachment Firestore documents). This format bundles the
// management snapshot together with the raw bytes, so an export can be imported
// into another account/device and the images/files stay usable.
//
// Layout of the archive:
//   90d-management.json   wire snapshot (projects, tickets, notes, labels…)
//   manifest.json         { app:'90d', kind:'management', format:1, …,
//                           attachments:[{ id, ticketId, name, mime, size, file }] }
//   attachments/<id>      raw bytes of each referenced attachment
//
// Import is deliberately conservative: it validates the manifest/snapshot,
// only accepts attachments that the snapshot references, enforces the normal
// 512 KiB attachment limit and reports missing files instead of failing early.

import { isZipBytes, readZip, createZip } from './zip.js';
import { MAX_ATTACHMENT_BYTES } from './attachments.js';

export const MANAGEMENT_ZIP_FORMAT = 1;
export const MANAGEMENT_JSON_NAME = '90d-management.json';
export const MANIFEST_NAME = 'manifest.json';
export const ATTACHMENT_DIR = 'attachments/';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Every attachment referenced by a management wire snapshot, in ticket order. */
export function attachmentRefs(snapshot) {
  const refs = [];
  for (const ticket of Array.isArray(snapshot?.tickets) ? snapshot.tickets : []) {
    const ticketId = Number(ticket?.id);
    if (!(ticketId > 0)) continue;
    for (const attachment of Array.isArray(ticket?.attachments) ? ticket.attachments : []) {
      const id = Number(attachment?.id);
      if (!(id > 0)) continue;
      refs.push({
        id,
        ticketId,
        name: String(attachment?.name || 'attachment'),
        mime: String(attachment?.mime || 'application/octet-stream'),
        size: Math.max(0, Math.floor(Number(attachment?.size) || 0)),
      });
    }
  }
  return refs;
}

/**
 * Build the ZIP for one management snapshot.
 *
 * @param {object} snapshot   management wire snapshot
 * @param {Array<{id:number, bytes:Uint8Array}>} files  raw bytes by attachment id
 * @returns {{ bytes: Uint8Array, included: number, missingIds: number[] }}
 */
export function createManagementArchive(snapshot, files, { now = new Date() } = {}) {
  if (!snapshot || !Array.isArray(snapshot.tickets)) throw new Error('Not a management snapshot');
  const byId = new Map();
  for (const file of Array.isArray(files) ? files : []) {
    const id = Number(file?.id);
    if (!(id > 0)) continue;
    if (!(file.bytes instanceof Uint8Array)) continue;
    byId.set(id, file.bytes);
  }
  const manifestAttachments = [];
  const entries = [];
  const missingIds = [];
  for (const ref of attachmentRefs(snapshot)) {
    const bytes = byId.get(ref.id);
    if (!bytes) { missingIds.push(ref.id); continue; }
    const file = `${ATTACHMENT_DIR}${ref.id}`;
    manifestAttachments.push({
      id: ref.id,
      ticketId: ref.ticketId,
      name: ref.name,
      mime: ref.mime,
      size: bytes.length,
      file,
    });
    entries.push({ name: file, data: bytes });
  }
  const manifest = {
    app: '90d',
    kind: 'management',
    format: MANAGEMENT_ZIP_FORMAT,
    schemaVersion: Number(snapshot.schemaVersion) || 0,
    exportedAt: now.toISOString(),
    attachments: manifestAttachments,
  };
  entries.unshift({ name: MANAGEMENT_JSON_NAME, data: encoder.encode(JSON.stringify(snapshot)) });
  entries.unshift({ name: MANIFEST_NAME, data: encoder.encode(JSON.stringify(manifest, null, 2)) });
  return { bytes: createZip(entries, { now }), included: manifestAttachments.length, missingIds };
}

/** True when this File/Blob looks like a ZIP rather than plain JSON. */
export async function looksLikeZipFile(file) {
  const name = String(file?.name || '').toLowerCase();
  if (name.endsWith('.zip')) return true;
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  return isZipBytes(head);
}

/**
 * Parse a management ZIP into its snapshot + attachment bytes.
 * Throws a user-readable error for malformed/oversized archives.
 *
 * @returns {Promise<{snapshot: object, attachments: Array<{id:number,ticketId:number,name:string,mime:string,bytes:Uint8Array}>, missing: number[], manifest: object|null}>}
 */
export async function readManagementArchive(buffer) {
  const entries = await readZip(buffer);
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const manifestEntry = byName.get(MANIFEST_NAME);
  let manifest = null;
  if (manifestEntry) {
    try {
      manifest = JSON.parse(decoder.decode(manifestEntry.data));
    } catch {
      throw new Error('The ZIP manifest is not valid JSON');
    }
    if (manifest && manifest.app && manifest.app !== '90d') throw new Error('This ZIP was not exported by 90d');
    if (manifest && manifest.kind && manifest.kind !== 'management') throw new Error('This ZIP is not a management export');
  }
  const snapshotEntry = byName.get(MANAGEMENT_JSON_NAME)
    || entries.find((entry) => entry.name.endsWith('.json') && entry.name !== MANIFEST_NAME);
  if (!snapshotEntry) throw new Error('The ZIP does not contain a management snapshot');
  let snapshot;
  try {
    snapshot = JSON.parse(decoder.decode(snapshotEntry.data));
  } catch {
    throw new Error('The management snapshot inside the ZIP is not valid JSON');
  }
  if (!snapshot || !Array.isArray(snapshot.tickets) || !Array.isArray(snapshot.projects)) {
    throw new Error('The ZIP does not contain 90d management data');
  }
  const fileFor = (attachment) => {
    const declared = String(attachment?.file || '');
    if (declared && byName.has(declared)) return byName.get(declared);
    return byName.get(`${ATTACHMENT_DIR}${Number(attachment?.id)}`) || null;
  };
  const refs = new Map(attachmentRefs(snapshot).map((ref) => [ref.id, ref]));
  const declared = Array.isArray(manifest?.attachments)
    ? manifest.attachments
    : [...refs.values()].map((ref) => ({ ...ref }));
  const attachments = [];
  const missing = [];
  const seen = new Set();
  for (const item of declared) {
    const id = Number(item?.id);
    if (!(id > 0) || seen.has(id)) continue;
    const ref = refs.get(id);
    if (!ref) continue; // never import bytes the snapshot does not reference
    const entry = fileFor(item);
    if (!entry) { missing.push(id); continue; }
    if (entry.data.length > MAX_ATTACHMENT_BYTES) {
      throw new Error(`Attachment “${ref.name}” is larger than the ${MAX_ATTACHMENT_BYTES / 1024} KB limit`);
    }
    attachments.push({
      id,
      ticketId: ref.ticketId,
      name: ref.name,
      mime: ref.mime,
      bytes: entry.data,
    });
    seen.add(id);
  }
  for (const ref of refs.values()) {
    if (!seen.has(ref.id) && !missing.includes(ref.id) && !declared.some((item) => Number(item?.id) === ref.id)) {
      missing.push(ref.id);
    }
  }
  return { snapshot, attachments, missing, manifest };
}

/** Inverse of [bytesToBase64] for an attachment document's `data` field. */
export function base64ToBytes(data) {
  const clean = String(data || '').replace(/\s+/g, '');
  if (!clean) return new Uint8Array(0);
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Chunked bytes→base64 (the Firestore attachment document shape). */
export function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
