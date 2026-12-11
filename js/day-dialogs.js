// Small day-scoped dialogs shared by Today / Day / Tomorrow: per-day time
// override (phone's "Time · today only") and common-task selection.

import { h, dialog, toast } from './dom.js';
import { minutesToLabel, labelToMinutes } from './dates.js';
import { bindFreeHours, freeHoursSection } from './free-hours-ui.js';
import { subtasksOf } from './logic.js';
import { clearDayOverride, setCommonSelection, setDayOverride, store } from './store.js';

/** Edit the start/end/pre-reminder for one specific day only. */
export function openHobbyTimeDialog(hobby, date, { label = 'Time · today only' } = {}) {
  const existing = store.db.overrides.get(`${hobby.id}|${date}`);
  const startInput = h('input', { type: 'time', value: minutesToLabel(existing ? existing.startMinutes : hobby.reminderMinutes) });
  const endInput = h('input', {
    type: 'time',
    value: minutesToLabel(existing ? existing.endTimeMinutes : hobby.endTimeMinutes),
    disabled: !(existing ? existing.startMinutes : hobby.reminderMinutes) && true,
  });
  const preInput = h('input', {
    type: 'number', min: '0', max: '1440',
    value: String((existing?.preReminderMinutes ?? hobby.preReminderMinutes) || 0),
  });
  const syncEndState = () => { endInput.disabled = !startInput.value; if (!startInput.value) endInput.value = ''; };
  startInput.addEventListener('input', syncEndState);
  syncEndState();
  // v14: show the day's free hours; the hobby occurrence being edited is left
  // out of the day list and passed as the draft (live, per input change).
  const freeHours = freeHoursSection({
    db: store.db,
    date,
    excludeHobbyId: hobby.id,
    getDraft: () => ({
      start: labelToMinutes(startInput.value),
      end: labelToMinutes(endInput.value),
      label: hobby.name,
    }),
  });
  bindFreeHours([startInput, endInput], freeHours);

  dialog({
    title: label,
    body: h('div', null,
      h('p', { class: 'small muted', style: { margin: '0 0 8px' }, text: 'Only for this day — your hobby’s own schedule stays unchanged.' }),
      h('div', { class: 'field' }, h('label', { text: 'Start time' }), startInput),
      h('div', { class: 'field' }, h('label', { text: 'End time (optional)' }), endInput),
      freeHours.node,
      h('div', { class: 'field' }, h('label', { text: 'Remind me before (minutes)' }), preInput)),
    actions: [
      existing ? {
        label: 'Use hobby default',
        kind: 'ghost',
        onClick: () => { clearDayOverride(hobby.id, date); toast('Back to the hobby schedule'); },
      } : null,
      { label: 'Cancel', kind: 'ghost' },
      {
        label: 'Save',
        kind: 'primary',
        onClick: () => {
          setDayOverride(hobby.id, date, {
            startMinutes: labelToMinutes(startInput.value),
            endTimeMinutes: labelToMinutes(endInput.value),
            preReminderMinutes: Number(preInput.value) || 0,
          });
          toast('Time updated for this day');
        },
      },
    ].filter(Boolean),
  });
}

/** Pick which subtasks of a common-tasks hobby count for one day. */
export function openCommonSelectionDialog(hobby, date) {
  const subs = subtasksOf(store.db, hobby.id);
  const chosen = new Set(store.db.selections.get(`${hobby.id}|${date}`) || []);
  if (!subs.length) {
    toast('This hobby has no subtasks yet — add them in Edit hobby');
    return;
  }
  const rows = subs.map((sub) => {
    const checkbox = h('input', { type: 'checkbox', checked: chosen.has(sub.id) });
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) chosen.add(sub.id);
      else chosen.delete(sub.id);
    });
    return h('label', { class: 'row', style: { gap: '10px', padding: '7px 0', cursor: 'pointer' } },
      checkbox, h('span', { text: sub.name }));
  });
  dialog({
    title: `Choose for ${date}`,
    body: h('div', null,
      h('p', { class: 'small muted', style: { margin: '0 0 6px' }, text: hobby.name }),
      h('div', { class: 'stack' }, rows)),
    actions: [
      { label: 'Cancel', kind: 'ghost' },
      {
        label: 'Save',
        kind: 'primary',
        onClick: () => {
          setCommonSelection(hobby.id, date, [...chosen]);
          toast('Selection updated');
        },
      },
    ],
  });
}
