// Plain-text export of a ticket for the editor's "Copy as text" action, plus
// the derived ticket permalink (docs/FEATURES_V13.md §9-§10, FEATURES_V14.md §7).
// The Android client produces the exact same block/URL (TicketShare.kt), so a
// ticket copied on either device can be pasted into a coding agent unchanged.

/** Canonical production origin — never `location.origin` (dev copies the same URL). */
export const TICKET_URL_ORIGIN = 'https://90d.achrafaitibba.com';

/**
 * Sorted label names: case-insensitive first, then case-sensitive for names
 * that only differ by case (byte-identical to Android TicketShare.text).
 */
function sortedLabelNames(labels) {
  const names = (Array.isArray(labels) ? labels : [])
    .map((label) => String(label ?? '').trim())
    .filter((name) => name.length > 0);
  // No de-duplication: the Android client sorts/joins the same list verbatim.
  return names.sort((a, b) => {
    const la = a.toLowerCase();
    const lb = b.toLowerCase();
    if (la !== lb) return la < lb ? -1 : 1;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

/**
 * Priority prefix on a 1..3 scale: `[Priority 1/3]` … `[Priority 3/3]`
 * (3/3 = highest). The explicit "Priority n/3" wording keeps the pasted text
 * understandable to someone who does not know the app. '' for 0/none.
 */
export function priorityPrefix(priority) {
  const value = Math.min(3, Math.max(0, Math.round(Number(priority) || 0)));
  return value ? `[Priority ${value}/3] ` : '';
}

/**
 * Minimal paste-ready ticket text: an optional `[labels]` first line (omitted
 * entirely when the ticket has no labels), then the ticket title prefixed with
 * `[Priority n/3] ` when the priority is 1..3 (3/3 = highest) (v14 G), a blank line and the long-text
 * details. No other metadata is included and empty details yield just the title
 * line. The block always ends with exactly one newline.
 */
export function ticketAsText({ title = '', description = '', labels = [], priority = 0 } = {}) {
  const name = String(title || '').trim() || 'Untitled ticket';
  const details = String(description || '').trim();
  const labelNames = sortedLabelNames(labels);
  const labelLine = labelNames.length ? `[${labelNames.join(', ')}]\n` : '';
  const titleLine = `${priorityPrefix(priority)}${name}`;
  return details ? `${labelLine}${titleLine}\n\n${details}\n` : `${labelLine}${titleLine}\n`;
}

/**
 * Stable, derived ticket URL shared by both clients (never stored):
 *   https://90d.achrafaitibba.com/#/projects/<pid>?ticket=<tid>
 */
export function ticketUrl(projectId, ticketId) {
  return `${TICKET_URL_ORIGIN}/#/projects/${projectId}?ticket=${ticketId}`;
}
