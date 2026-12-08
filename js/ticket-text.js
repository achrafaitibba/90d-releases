// Plain-text export of a ticket for the editor's "Copy as text" action.
// The Android client produces the exact same block (TicketShare.kt), so a
// ticket copied on either device can be pasted into a coding agent unchanged.

import { pad2 } from './dates.js';

const PRIORITY_LABELS = ['None', 'P1', 'P2', 'P3'];

/** Local `YYYY-MM-DD HH:mm` stamp (stable, unambiguous for a coding agent). */
export function shareTimestamp(epochMillis) {
  const ms = Number(epochMillis) || 0;
  if (ms <= 0) return '';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * Human- and agent-readable ticket text: a markdown heading, the metadata a
 * coding agent needs (project, status, priority, labels, dates, done) and the
 * long-text details. Empty optional fields are omitted, never rendered blank.
 */
export function ticketAsText({
  title = '',
  description = '',
  projectName = '',
  statusName = '',
  priority = 0,
  labels = [],
  createdAt = 0,
  updatedAt = 0,
  done = false,
} = {}) {
  const lines = [`# ${String(title || '').trim() || 'Untitled ticket'}`];
  const meta = [];
  if (String(projectName || '').trim()) meta.push(`- Project: ${String(projectName).trim()}`);
  if (String(statusName || '').trim()) meta.push(`- Status: ${String(statusName).trim()}`);
  const clamped = Math.min(3, Math.max(0, Math.trunc(Number(priority) || 0)));
  if (clamped > 0) meta.push(`- Priority: ${PRIORITY_LABELS[clamped]}`);
  const names = (Array.isArray(labels) ? labels : [])
    .map((name) => String(name || '').trim())
    .filter(Boolean)
    .sort();
  if (names.length) meta.push(`- Labels: ${names.join(', ')}`);
  const created = shareTimestamp(createdAt);
  if (created) meta.push(`- Created: ${created}`);
  const edited = shareTimestamp(updatedAt);
  if (edited) meta.push(`- Last edited: ${edited}`);
  if (done) meta.push('- Done: yes');
  if (meta.length) lines.push('', ...meta);

  const details = String(description || '').trim();
  if (details) lines.push('', '## Details', '', details);

  return `${lines.join('\n').trimEnd()}\n`;
}
