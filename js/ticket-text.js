// Plain-text export of a ticket for the editor's "Copy as text" action.
// The Android client produces the exact same block (TicketShare.kt), so a
// ticket copied on either device can be pasted into a coding agent unchanged.

/**
 * Minimal paste-ready ticket text: the ticket title, a blank line and then the
 * long-text details. No metadata is included (project/status/priority/labels/
 * created/last edited/done were removed on purpose) and empty details yield
 * just the title line. The block always ends with exactly one newline.
 */
export function ticketAsText({ title = '', description = '' } = {}) {
  const name = String(title || '').trim() || 'Untitled ticket';
  const details = String(description || '').trim();
  return details ? `${name}\n\n${details}\n` : `${name}\n`;
}
