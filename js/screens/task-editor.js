// Task / saved-task editor dialogs shared by Today, Day, Tomorrow and Hobbies.
// Same behaviour as the Android TaskEditor dialog.

import { h, dialog, toast } from '../dom.js';
import { labelToMinutes, minutesToLabel } from '../dates.js';
import { bindFreeHours, freeHoursSection } from '../free-hours-ui.js';
import { DAY_BEFORE_DEFAULT_DAYS, DAY_BEFORE_DEFAULT_TIME, DAY_BEFORE_MAX_DAYS } from '../snapshot.js';
import {
  deleteLibraryTask, deleteTodo, saveLibraryTask, saveTodo, store,
} from '../store.js';

function field(label, control) {
  return h('div', { class: 'field' }, h('label', { text: label }), control);
}

function checkboxRow(label, checked) {
  const input = h('input', { type: 'checkbox', checked });
  return { node: h('label', { class: 'checkbox-row' }, input, h('span', { text: label })), input };
}

export function openTaskEditor({ date, todo = null, onSaved } = {}) {
  const isEdit = Boolean(todo);
  const titleInput = h('input', { type: 'text', value: todo?.title || '', placeholder: 'e.g. Gym', maxlength: '120' });
  const startInput = h('input', { type: 'time', value: minutesToLabel(todo?.timeMinutes) });
  const endInput = h('input', {
    type: 'time',
    value: minutesToLabel(todo?.endTimeMinutes),
    disabled: todo?.timeMinutes == null,
  });
  const preInput = h('input', { type: 'number', min: '0', max: '1440', value: String(todo?.preReminderMinutes ?? 10) });
  // v16 §2.1/§2.3: day-before reminder for custom tasks (off by default; when
  // enabled the defaults are 1 day before at 20:00).
  const dayBeforeOn = (todo?.dayBeforeDays ?? 0) > 0;
  const dayBeforeCheckbox = h('input', {
    type: 'checkbox',
    class: 'day-before-toggle',
    'data-focus': 'dayBeforeToggle',
    'aria-label': 'Remind me before day',
    checked: dayBeforeOn,
  });
  const dayBeforeDaysSelect = h('select', {
    class: 'day-before-days',
    'data-focus': 'dayBeforeDays',
    'aria-label': 'Days before',
  }, Array.from({ length: DAY_BEFORE_MAX_DAYS }, (_, index) => index + 1).map((n) => h('option', {
    value: String(n),
    text: n === 1 ? '1 day before' : `${n} days before`,
  })));
  dayBeforeDaysSelect.value = String(dayBeforeOn
    ? Math.min(DAY_BEFORE_MAX_DAYS, Math.max(1, Number(todo?.dayBeforeDays) || DAY_BEFORE_DEFAULT_DAYS))
    : DAY_BEFORE_DEFAULT_DAYS);
  const dayBeforeTimeInput = h('input', {
    type: 'time',
    class: 'day-before-time',
    'data-focus': 'dayBeforeTime',
    'aria-label': 'Day-before reminder time',
    value: minutesToLabel(dayBeforeOn && todo?.dayBeforeTimeMinutes != null
      ? todo.dayBeforeTimeMinutes
      : DAY_BEFORE_DEFAULT_TIME),
  });
  const dayBeforeControls = h('div', { class: 'day-before-controls', hidden: !dayBeforeOn },
    h('div', { class: 'field day-before-field' },
      h('label', { text: 'Days before' }), dayBeforeDaysSelect),
    h('div', { class: 'field day-before-field' },
      h('label', { text: 'Time' }), dayBeforeTimeInput));
  dayBeforeCheckbox.addEventListener('change', () => {
    dayBeforeControls.hidden = !dayBeforeCheckbox.checked;
  });
  const dayBeforeBlock = h('div', { class: 'day-before-block' },
    h('label', { class: 'checkbox-row day-before-toggle-row' },
      dayBeforeCheckbox, h('span', { text: 'Remind me before day' })),
    dayBeforeControls,
    h('div', { class: 'helper small muted', text: 'One reminder before the task day (rings on the Android app).' }));
  // v13: custom-task comment (shown on the Today card and copied to the library
  // when the task is canceled and moved there).
  const commentInput = h('textarea', {
    class: 'note-details-input task-comment-input',
    rows: '2',
    placeholder: 'Add a comment for this task (optional)…',
    maxlength: '500',
    'aria-label': 'Task comment',
  });
  commentInput.value = todo?.comment || '';
  startInput.addEventListener('input', () => {
    endInput.disabled = !startInput.value;
    if (!startInput.value) endInput.value = '';
  });
  // v14: the day's free hours update live; the draft being edited is counted
  // (a start+end range blocks its slot, a start-only draft becomes a marker).
  const freeHours = freeHoursSection({
    db: store.db,
    date,
    getDraft: () => ({
      start: labelToMinutes(startInput.value),
      end: labelToMinutes(endInput.value),
      label: titleInput.value.trim() || 'This task',
    }),
  });
  bindFreeHours([titleInput, startInput, endInput], freeHours);

  const library = store.db.libraryTasks;
  let librarySelect = null;
  if (library.length) {
    librarySelect = h('select', null,
      h('option', { value: '', text: '— none —' }),
      library.map((task) => h('option', { value: String(task.id), text: task.title })));
    librarySelect.addEventListener('change', () => {
      const task = library.find((t) => String(t.id) === librarySelect.value);
      if (!task) return;
      titleInput.value = task.title;
      startInput.value = minutesToLabel(task.timeMinutes);
      endInput.value = minutesToLabel(task.endTimeMinutes);
      preInput.value = String(task.preReminderMinutes ?? 10);
      if (task.details) commentInput.value = task.details;
      endInput.disabled = !startInput.value;
      freeHours.update();
    });
  }

  const save = () => {
    const title = titleInput.value.trim();
    if (!title) {
      toast('Give the task a title', 'error');
      return false;
    }
    // v16 §2.1/§5: day-before validation — days 1..7 and a valid time when on.
    const dayBeforeEnabled = dayBeforeCheckbox.checked;
    const dayBeforeDays = dayBeforeEnabled
      ? (Number(dayBeforeDaysSelect.value) || DAY_BEFORE_DEFAULT_DAYS)
      : 0;
    const dayBeforeTime = dayBeforeEnabled ? labelToMinutes(dayBeforeTimeInput.value) : null;
    if (dayBeforeEnabled && !(dayBeforeDays >= 1 && dayBeforeDays <= DAY_BEFORE_MAX_DAYS)) {
      toast('Days before must be between 1 and 7', 'error');
      return false;
    }
    if (dayBeforeEnabled && (dayBeforeTime == null || dayBeforeTime < 0 || dayBeforeTime > 1439)) {
      toast('Pick a time for the day-before reminder', 'error');
      return false;
    }
    saveTodo({
      id: todo?.id,
      date,
      title,
      timeMinutes: labelToMinutes(startInput.value),
      endTimeMinutes: labelToMinutes(endInput.value),
      preReminderMinutes: Number(preInput.value) || 0,
      done: todo?.done ?? false,
      comment: commentInput.value.trim(),
      dayBeforeDays,
      dayBeforeTimeMinutes: dayBeforeTime,
    });
    toast(isEdit ? 'Task updated' : 'Task added');
    if (onSaved) onSaved();
    return true;
  };

  dialog({
    title: isEdit ? 'Edit task' : 'Add task',
    body: h('div', null,
      field('Title', titleInput),
      librarySelect ? field('From library', librarySelect) : null,
      field('Start time', startInput),
      field('End time', endInput),
      freeHours.node,
      field('Remind me before (minutes)', preInput),
      dayBeforeBlock,
      field('Comment', commentInput),
      h('div', { class: 'helper small muted', text: 'Alarms and reminders ring on the Android app.' })),
    actions: [
      isEdit ? {
        label: 'Delete',
        kind: 'danger',
        onClick: () => {
          deleteTodo(todo.id);
          toast('Task deleted');
          if (onSaved) onSaved();
        },
      } : null,
      { label: 'Cancel', kind: 'ghost' },
      { label: 'Save', kind: 'primary', onClick: save },
    ].filter(Boolean),
  });

  setTimeout(() => titleInput.focus(), 40);
}

export function openLibraryEditor({ task = null, onSaved } = {}) {
  const isEdit = Boolean(task);
  const titleInput = h('input', { type: 'text', value: task?.title || '', placeholder: 'e.g. Weekly review', maxlength: '120' });
  const startInput = h('input', { type: 'time', value: minutesToLabel(task?.timeMinutes) });
  const endInput = h('input', {
    type: 'time',
    value: minutesToLabel(task?.endTimeMinutes),
    disabled: task?.timeMinutes == null,
  });
  startInput.addEventListener('input', () => {
    endInput.disabled = !startInput.value;
    if (!startInput.value) endInput.value = '';
  });
  const preInput = h('input', { type: 'number', min: '0', max: '1440', value: String(task?.preReminderMinutes ?? 10) });
  const detailsInput = h('textarea', { rows: '3', placeholder: 'Add details or instructions…', maxlength: '2000' });
  detailsInput.value = task?.details || '';

  const save = () => {
    const title = titleInput.value.trim();
    if (!title) {
      toast('Give the task a title', 'error');
      return false;
    }
    saveLibraryTask({
      id: task?.id,
      title,
      timeMinutes: labelToMinutes(startInput.value),
      endTimeMinutes: labelToMinutes(endInput.value),
      preReminderMinutes: Number(preInput.value) || 0,
      details: detailsInput.value,
      createdAt: task?.createdAt || Date.now(),
    });
    toast(isEdit ? 'Saved task updated' : 'Task saved to library');
    if (onSaved) onSaved();
    return true;
  };

  dialog({
    title: isEdit ? 'Edit saved task' : 'Save task',
    body: h('div', null,
      field('Title', titleInput),
      field('Start time', startInput),
      field('End time', endInput),
      field('Remind me before (minutes)', preInput),
      field('Details', detailsInput)),
    actions: [
      isEdit ? {
        label: 'Delete',
        kind: 'danger',
        onClick: () => {
          deleteLibraryTask(task.id);
          toast('Saved task deleted');
          if (onSaved) onSaved();
        },
      } : null,
      { label: 'Cancel', kind: 'ghost' },
      { label: 'Save', kind: 'primary', onClick: save },
    ].filter(Boolean),
  });

  setTimeout(() => titleInput.focus(), 40);
}
