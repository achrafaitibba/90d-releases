// Create / edit hobby screen — port of the Android CreateEditHobbyScreen.
// Route: #/new-hobby and #/hobby/:id/edit.

import { h, dialog, toast } from '../dom.js';
import { icon } from '../icons.js';
import { labelToMinutes, minutesToLabel, todayKey } from '../dates.js';
import { dualDateLabel, openDualDatePicker } from '../date-picker.js';
import {
  TYPES, UNIT_ORDER, unitLabel, WEIGHT_PRESETS, clampHobbyWeight, formatWeight,
} from '../logic.js';
import { header } from '../components.js';
import { blankHobbyDraft, deleteHobby, hijriAdjustments, saveHobby, store } from '../store.js';
import { goBack, navigate } from '../router.js';

const ICONS = ['🏋️', '📖', '🕌', '✏️', '💼', '🧘', '🚶', '💧', '🌙', '🛌', '🎯', '🎸', '🧠', '🍎', '📚', '🏃'];
const COLORS = ['#10B981', '#16A34A', '#2563EB', '#F59E0B', '#DC2626', '#8B5CF6', '#111827', '#0D9488', '#DB2777'];
const DAY_LABELS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
const WEIGHT_LABELS = ['', 'Light', 'Minor', 'Medium', 'High', 'Essential'];
const TYPE_OPTIONS = [
  { value: TYPES.CHECK_IN, icon: '✓', label: 'Check-in', desc: 'Just mark it done on scheduled days', short: '+ Add measurement' },
  { value: TYPES.QUANTITY, icon: '🔢', label: 'Quantity', desc: 'Track numbers against targets' },
  { value: TYPES.SUBTASKS, icon: '☑', label: 'Subtasks', desc: 'Track smaller named steps' },
  { value: TYPES.OCCASIONAL, icon: '✨', label: 'Occasional', desc: 'No schedule, just log it' },
  { value: TYPES.COMMON_TASKS, icon: '🗂', label: 'Common tasks', desc: 'Pick sub-tasks (e.g. books) each day' },
];

function hobbyToDraft(hobby) {
  return {
    name: hobby.name,
    icon: hobby.icon,
    colorHex: hobby.colorHex,
    type: hobby.type,
    weight: hobby.weight ?? 1,
    measurements: hobby.measurements.map((m) => ({ ...m })),
    days: [...hobby.days],
    specificDates: [...hobby.specificDates],
    specificRepeat: hobby.specificRepeat,
    startDate: hobby.startDate,
    reminderMinutes: hobby.reminderMinutes,
    endTimeMinutes: hobby.endTimeMinutes,
    preReminderMinutes: hobby.preReminderMinutes,
    alarmEnabled: hobby.alarmEnabled,
    allowMultipleSessions: hobby.allowMultipleSessions,
    alsoOccasional: hobby.alsoOccasional,
    showCalendarStreak: hobby.showCalendarStreak,
    showChallengeStreak: hobby.showChallengeStreak,
    showCounter: hobby.showCounter,
    cancellable: Boolean(hobby.cancellable),
    subtaskNames: (store.db.subtasksByHobby.get(hobby.id) || []).map((s) => s.name),
  };
}

function field(label, control, help) {
  return h('div', { class: 'form-group' },
    h('label', { class: 'form-label', text: label }),
    control,
    help ? h('div', { class: 'form-help', text: help }) : null);
}

function textInput({ value = '', placeholder = '', type = 'text', maxlength = null, step = null }) {
  const input = h('input', {
    class: 'form-input',
    type,
    value,
    placeholder,
    maxlength: maxlength == null ? null : String(maxlength),
    step: step == null ? null : String(step),
    inputmode: type === 'number' ? 'decimal' : null,
  });
  return input;
}

function switchRow({ title, sub, checked, onChange }) {
  const btn = h('button', {
    class: `switch ${checked ? 'on' : ''}`,
    role: 'switch',
    'aria-checked': checked ? 'true' : 'false',
    onclick: () => onChange(!checked),
  });
  return h('div', { class: 'form-row' },
    h('div', { class: 'grow' },
      h('div', { class: 'form-row-title', text: title }),
      sub ? h('div', { class: 'form-row-sub', text: sub }) : null),
    btn);
}

export function hobbyFormScreen(rawId) {
  const isEdit = rawId != null && rawId !== '-1' && rawId !== 'new';
  const hobbyId = isEdit ? Number(rawId) : null;
  const existing = hobbyId == null ? null : store.db.hobbiesById.get(hobbyId);
  if (isEdit && !existing) {
    return { node: h('div', null, header({ title: 'Edit hobby', back: () => goBack('/hobbies') }), h('div', { class: 'card' }, 'This hobby no longer exists.')), wide: false };
  }
  const state = existing ? hobbyToDraft(existing) : blankHobbyDraft();
  const container = h('div', { class: 'form-body' });
  const screen = { node: null, wide: false };

  const rerender = () => {
    container.replaceChildren(...buildForm());
  };

  const buildForm = () => {
    const out = [];
    // NAME
    out.push(field('Name', (() => {
      const input = textInput({ value: state.name, placeholder: 'e.g. Workout', maxlength: 80 });
      input.addEventListener('input', () => { state.name = input.value; });
      return input;
    })()));

    // ICON
    const iconInput = textInput({ value: state.icon, placeholder: 'Paste an emoji', maxlength: 8 });
    iconInput.style.width = '90px';
    iconInput.style.fontSize = '20px';
    iconInput.style.textAlign = 'center';
    iconInput.addEventListener('input', () => { state.icon = iconInput.value.slice(0, 8); });
    out.push(field('Icon',
      h('div', null,
        h('div', { class: 'row', style: { gap: '10px', alignItems: 'center' } }, iconInput,
          h('div', { class: 'preset-icons' }, ICONS.map((emoji) => h('button', {
            class: `preset-icon ${state.icon === emoji ? 'active' : ''}`,
            text: emoji,
            onclick: () => { state.icon = emoji; rerender(); },
          })))),
      ),
      'Click a preset or paste any emoji.'));

    // COLOR
    out.push(field('Color',
      h('div', { class: 'swatches' }, COLORS.map((color) => h('button', {
        class: `swatch ${state.colorHex === color ? 'selected' : ''}`,
        style: { background: color },
        'aria-label': `Color ${color}`,
        onclick: () => { state.colorHex = color; rerender(); },
      })))));

    // TYPE
    out.push(field('Type',
      h('div', { class: 'type-grid' }, TYPE_OPTIONS.map((option) => h('button', {
        class: `type-option ${state.type === option.value ? 'selected' : ''}`,
        onclick: () => {
          if (state.type === option.value) return;
          state.type = option.value;
          if (state.type === TYPES.OCCASIONAL) state.days = [];
          if (state.type !== TYPES.COMMON_TASKS) state.alsoOccasional = false;
          if (state.type === TYPES.SUBTASKS || state.type === TYPES.COMMON_TASKS) state.allowMultipleSessions = false;
          if (state.type !== TYPES.OCCASIONAL) state.showChallengeStreak = true;
          rerender();
        },
      },
      h('span', { class: 'type-icon', text: option.icon }),
      h('span', { class: 'type-name', text: option.label }),
      h('span', { class: 'type-desc', text: option.desc }),
      )))));

    // IMPORTANCE / achievement weight (any positive decimal, default 1)
    const weightInput = h('input', {
      type: 'number',
      min: '0.1',
      step: '0.1',
      class: 'weight-custom',
      value: formatWeight(state.weight),
      'aria-label': 'Custom importance weight',
    });
    weightInput.addEventListener('input', () => {
      state.weight = clampHobbyWeight(weightInput.value);
    });
    out.push(field('Importance',
      h('div', { class: 'weight-editor' },
        h('div', { class: 'weight-picker', role: 'group', 'aria-label': 'Hobby importance presets' },
          WEIGHT_PRESETS.map((value) => h('button', {
            type: 'button',
            class: `weight-option ${Number(state.weight) === value ? 'selected' : ''}`,
            'aria-pressed': Number(state.weight) === value ? 'true' : 'false',
            'aria-label': `Importance ${value} — ${WEIGHT_LABELS[value]}`,
            onclick: () => {
              state.weight = value;
              weightInput.value = formatWeight(value);
              rerender();
            },
          },
          h('span', { class: 'weight-number', text: String(value) }),
          h('span', { class: 'weight-caption', text: WEIGHT_LABELS[value] })))),
        h('label', { class: 'weight-custom-row' },
          h('span', { text: 'Custom weight' }),
          weightInput)),
      'Any positive number, decimals allowed (e.g. 2.5). Weight 1 is neutral; higher means it matters more.'));

    // Conditional switches
    if (state.type === TYPES.COMMON_TASKS) {
      out.push(switchRow({
        title: 'Also available on non-scheduled days',
        sub: 'Shows up every day like an occasional task, in addition to its schedule.',
        checked: state.alsoOccasional,
        onChange: (value) => { state.alsoOccasional = value; rerender(); },
      }));
    }
    if (state.type !== TYPES.SUBTASKS && state.type !== TYPES.COMMON_TASKS) {
      out.push(switchRow({
        title: 'Allow multiple sessions per day',
        checked: state.allowMultipleSessions,
        onChange: (value) => { state.allowMultipleSessions = value; rerender(); },
      }));
    }
    // v13: only cancellable hobbies show a cancel action on Today. Off by
    // default so prayer-like hobbies stay non-cancelable unless enabled here.
    out.push(switchRow({
      title: 'Can be canceled',
      sub: 'Shows a cancel action on Today; a canceled occurrence is skipped by all stats and streaks.',
      checked: state.cancellable,
      onChange: (value) => { state.cancellable = value; rerender(); },
    }));
    out.push(switchRow({
      title: 'Show calendar streak',
      sub: state.type === TYPES.OCCASIONAL
        ? 'Adds a 🔥 count of consecutive days logged, independent of the challenge start.'
        : 'Adds a 🔥 count of consecutive scheduled days done. The challenge streak (🔥 done/total) is always shown.',
      checked: state.showCalendarStreak,
      onChange: (value) => { state.showCalendarStreak = value; rerender(); },
    }));
    out.push(switchRow({
      title: 'Show counter',
      sub: 'Adds a done/expected count since the challenge start. It never resets when a day is missed.',
      checked: state.showCounter,
      onChange: (value) => { state.showCounter = value; rerender(); },
    }));
    if (state.type === TYPES.OCCASIONAL) {
      out.push(switchRow({
        title: 'Show challenge streak',
        sub: 'Optional for occasional hobbies. It counts only scheduled days.',
        checked: state.showChallengeStreak,
        onChange: (value) => { state.showChallengeStreak = value; rerender(); },
      }));
    }

    // QUANTITY measurements
    if (state.type === TYPES.QUANTITY) {
      state.measurements.forEach((measurement, index) => {
        const unitChips = h('div', { class: 'unit-chips' }, UNIT_ORDER.map((unit) => h('button', {
          class: `unit-chip ${measurement.unit === unit ? 'active' : ''}`,
          text: unitLabel(unit, null),
          onclick: () => {
            measurement.unit = unit;
            if (unit !== 'CUSTOM') measurement.customUnit = null;
            rerender();
          },
        })));
        const customInput = measurement.unit === 'CUSTOM'
          ? (() => {
            const input = textInput({ value: measurement.customUnit || '', placeholder: 'e.g. cups' });
            input.addEventListener('input', () => { measurement.customUnit = input.value; });
            return input;
          })()
          : null;
        const targetInput = textInput({ type: 'number', step: '0.5', value: measurement.target ?? '', placeholder: 'Target per session' });
        targetInput.addEventListener('input', () => {
          measurement.target = targetInput.value === '' ? null : Number(targetInput.value);
        });
        out.push(h('div', { class: 'card measure-card' },
          h('div', { class: 'row between' },
            h('div', { class: 'form-label', text: `Measurement ${index + 1}` }),
            state.measurements.length > 1
              ? h('button', {
                class: 'btn btn-danger btn-sm',
                text: 'Remove',
                onclick: () => { state.measurements.splice(index, 1); rerender(); },
              })
              : null),
          h('div', { class: 'unit-chips' }, unitChips),
          customInput,
          targetInput,
        ));
      });
      out.push(h('button', {
        class: 'btn btn-ghost btn-sm',
        text: '+ Add measurement',
        onclick: () => {
          state.measurements.push({ unit: 'MINUTES', customUnit: null, target: null });
          rerender();
        },
      }));
    }

    // START DATE (v15 §5) — counts from this day on; earlier days are optional
    // and shown in the day screen's Optional group.
    out.push(field('Start date',
      h('button', {
        class: 'form-input dual-date-btn',
        type: 'button',
        'data-focus': 'hobbyStartDate',
        title: 'Pick the start date (Gregorian + Hijri)',
        text: dualDateLabel(state.startDate || todayKey(), hijriAdjustments()),
        onclick: () => openDualDatePicker({
          title: 'Hobby start date',
          initialKey: state.startDate || todayKey(),
          onPick: (key) => { state.startDate = key; rerender(); },
        }),
      }),
      'The hobby counts from this day on; earlier days are optional.'));

    // SCHEDULE
    if (state.type !== TYPES.OCCASIONAL) {
      out.push(field('Repeat on',
        h('div', { class: 'day-pills' }, DAY_LABELS.map((label, i) => h('button', {
          class: `day-pill ${state.days.includes(i + 1) ? 'selected' : ''}`,
          text: label,
          onclick: () => {
            if (state.days.includes(i + 1)) state.days = state.days.filter((d) => d !== i + 1);
            else state.days = [...state.days, i + 1].sort((a, b) => a - b);
            rerender();
          },
        }))),
        'Like an alarm — pick the weekdays you do it.'));

      const dateRows = h('div', { class: 'date-chips' }, state.specificDates.map((dateKey) => h('span', { class: 'date-chip' },
        h('span', { text: dateKey }),
        h('button', {
          text: '×',
          'aria-label': 'Remove date',
          onclick: () => { state.specificDates = state.specificDates.filter((d) => d !== dateKey); rerender(); },
        }))));
      const addDateButton = h('button', {
        class: 'btn btn-ghost btn-sm add-specific-date-btn',
        type: 'button',
        text: '+ Add date',
        onclick: () => openDualDatePicker({
          title: 'Add a specific date',
          initialKey: todayKey(),
          onPick: (key) => {
            if (!state.specificDates.includes(key)) {
              state.specificDates = [...state.specificDates, key].sort();
              if (state.days.length) state.days = [];
            }
            rerender();
          },
        }),
      });
      out.push(field('Specific dates',
        h('div', null,
          dateRows,
          h('div', { class: 'row', style: { gap: '8px', marginTop: '6px' } }, addDateButton)),
        'Optional dates — e.g. fasting on the 13th, 14th and 15th. Adding the first date clears the weekday set.'));

      if (state.specificDates.length) {
        out.push(field('Repeat these dates',
          h('div', { class: 'day-pills' }, [['OFF', 'Once'], ['MONTHLY', 'Monthly'], ['YEARLY', 'Yearly']].map(([value, label]) => h('button', {
            class: `chip ${state.specificRepeat === value ? 'active' : ''}`,
            text: label,
            onclick: () => { state.specificRepeat = value; rerender(); },
          }))),
          'Monthly repeats on the same day each month; yearly on the same date each year.'));
      }
    }

    // TIME
    const startInput = h('input', { class: 'form-input', type: 'time', value: minutesToLabel(state.reminderMinutes), style: { width: 'auto' } });
    startInput.addEventListener('input', () => { state.reminderMinutes = labelToMinutes(startInput.value); });
    const endInput = h('input', { class: 'form-input', type: 'time', value: minutesToLabel(state.endTimeMinutes), style: { width: 'auto' }, disabled: state.reminderMinutes == null });
    endInput.addEventListener('input', () => { state.endTimeMinutes = labelToMinutes(endInput.value); });
    const preInput = textInput({ type: 'number', value: state.preReminderMinutes });
    preInput.style.width = '100px';
    preInput.addEventListener('input', () => { state.preReminderMinutes = Number(preInput.value) || 0; });
    out.push(h('div', { class: 'card' },
      h('div', { class: 'form-label', text: 'Start time / reminder' }),
      h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap' } },
        startInput,
        h('button', { class: 'btn btn-outline btn-sm', text: 'Clear', onclick: () => { state.reminderMinutes = null; state.endTimeMinutes = null; rerender(); } }),
        endInput,
      ),
      h('div', { class: 'row', style: { gap: '8px', marginTop: '10px', alignItems: 'center' } },
        h('span', { class: 'form-help', text: 'Remind me before (minutes)' }), preInput),
      h('div', { class: 'form-help', style: { marginTop: '6px' }, text: state.reminderMinutes != null ? 'An alert fires at this time (delivered by the phone).' : 'No reminder set.' }),
      switchRow({
        title: 'Native alarm (this device)',
        sub: 'Alarm switches are per-device; the phone keeps its own.',
        checked: state.alarmEnabled,
        onChange: (value) => { state.alarmEnabled = value; rerender(); },
      })));

    // SUBTASKS
    if (state.type === TYPES.SUBTASKS || state.type === TYPES.COMMON_TASKS) {
      out.push(h('div', { class: 'card' },
        h('div', { class: 'form-label', text: 'Subtasks' }),
        h('div', { class: 'stack', style: { gap: '6px', marginTop: '6px' } }, state.subtaskNames.map((name, index) => {
          const input = textInput({ value: name, placeholder: index === 0 ? 'e.g. Fajr' : 'Another step' });
          input.addEventListener('input', () => { state.subtaskNames[index] = input.value; });
          return h('div', { class: 'row', style: { gap: '8px' } }, input,
            h('button', {
              class: 'plan-edit',
              'aria-label': 'Remove subtask',
              onclick: () => { state.subtaskNames.splice(index, 1); rerender(); },
              html: icon('x', 15).outerHTML,
            }));
        })),
        h('button', {
          class: 'btn btn-ghost btn-sm',
          text: '+ Add subtask',
          style: { marginTop: '8px' },
          onclick: () => { state.subtaskNames.push(''); rerender(); },
        })));
    }

    return out;
  };

  const save = () => {
    if (!state.name.trim()) {
      toast('Give the hobby a name', 'error');
      return;
    }
    const savedId = saveHobby(hobbyId, state);
    if (savedId == null) {
      toast('Could not save the hobby', 'error');
      return;
    }
    navigate(`/hobby/${savedId}`, { replace: true });
  };

  rerender();

  const node = h('div', null,
    header({
      title: existing ? 'Edit hobby' : 'New hobby',
      back: () => goBack('/hobbies'),
      right: [h('button', { class: 'btn btn-primary btn-sm', text: 'Save', onclick: save })],
    }),
    container,
    h('button', { class: 'btn btn-primary btn-block', style: { marginTop: '14px' }, text: 'Save hobby', onclick: save }),
    existing
      ? h('div', { class: 'danger-row', style: { marginTop: '14px' } },
        h('button', {
          class: 'btn btn-danger btn-sm',
          text: 'Delete hobby',
          onclick: () => dialog({
            title: `Delete ${existing.name}?`,
            body: 'This removes the hobby and its history from every device.',
            actions: [
              { label: 'Cancel', kind: 'ghost' },
              {
                label: 'Delete',
                kind: 'danger',
                onClick: () => {
                  deleteHobby(existing.id);
                  navigate('/hobbies');
                },
              },
            ],
          }),
        }))
      : null,
    h('div', { style: { height: '20px' } }),
  );
  screen.node = node;
  return screen;
}
