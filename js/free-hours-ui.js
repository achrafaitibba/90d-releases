// Shared "Free hours" block for the two v14 time editors (docs/FEATURES_V14.md
// §3): the custom-task editor and the per-day hobby time dialog. The maths lives
// in free-slots.js; this module only builds the live-updating DOM fragment.

import { h } from './dom.js';
import { dayTimeItems, formatFreeHours, formatStartsOnly, freeHourSlots } from './free-slots.js';

/**
 * Build the free-hours block.
 *
 * @param {object} options
 *   db             parsed snapshot
 *   date           'YYYY-MM-DD'
 *   getDraft()     -> { start, end, label } current form values (minutes)
 *   excludeHobbyId hobby occurrence to leave out of the day list (the one being
 *                  edited in the day-time dialog; its draft is passed instead)
 * @returns {{ node: HTMLElement, update: () => void }}
 */
export function freeHoursSection({
  db, date, getDraft, excludeHobbyId = null, className = '',
} = {}) {
  const freeLine = h('div', { class: 'free-hours-line free-hours-free' });
  const startsWrap = h('div', { class: 'free-hours-starts' });
  const node = h('div', {
    class: `free-hours ${className}`.trim(),
    'aria-live': 'polite',
    'data-free-hours': date,
  }, freeLine, startsWrap);

  const update = () => {
    const items = dayTimeItems(db, date, { excludeHobbyId });
    const slots = freeHourSlots(items, typeof getDraft === 'function' ? getDraft() : null);
    freeLine.textContent = formatFreeHours(slots);
    const lines = formatStartsOnly(slots.startsOnly);
    startsWrap.replaceChildren(...lines.map((line) => h('div', {
      class: 'free-hours-line free-hours-starts-line',
      text: line,
    })));
    node.dataset.freeRanges = String(slots.free.length);
    node.dataset.occupiedRanges = String(slots.occupied.length);
    node.dataset.startsOnly = String(slots.startsOnly.length);
  };
  update();
  return { node, update };
}

/** Wire `input` listeners on the given controls to keep the block live. */
export function bindFreeHours(controls, free) {
  for (const control of Array.isArray(controls) ? controls : []) {
    if (!control) continue;
    control.addEventListener('input', () => free.update());
    control.addEventListener('change', () => free.update());
  }
}
