// Hobbies list: search, type filters, task library, v13 targets and the
// reorderable list.

import { dialog, h, requestRender, toast } from '../dom.js';
import { icon } from '../icons.js';
import {
  TYPES, TYPE_LABELS, scheduleLine, subtasksOf, targetNumberText, targetProgress, targetValueText,
} from '../logic.js';
import { emojiTile, header, typeBadge } from '../components.js';
import {
  addTargetItem, createTarget, deleteTarget, removeTargetItem, reorderHobbies, resetTarget,
  setTargetValue, store, targetsSorted, TARGET_NAME_MAX, TARGET_UNIT_MAX, updateTarget,
  updateTargetItem,
} from '../store.js';
import { openLibraryEditor } from '../screens/task-editor.js';
import { navigate } from '../router.js';

let query = '';
let filter = 'ALL';
let libraryOpen = false;
let targetsOpen = false;

const FILTERS = [
  ['ALL', 'All'],
  ['CHECK_IN', 'Check-in'],
  ['QUANTITY', 'Quantity'],
  ['SUBTASKS', 'Subtasks'],
  ['OCCASIONAL', 'Occasional'],
];

function rowSubtitle(db, hobby) {
  if (hobby.type === TYPES.OCCASIONAL) return 'No schedule';
  const line = scheduleLine(hobby);
  if (hobby.type === TYPES.SUBTASKS) {
    const n = subtasksOf(db, hobby.id).length;
    return n ? `${line} · ${n} subtasks` : line;
  }
  if (hobby.type === TYPES.COMMON_TASKS && hobby.alsoOccasional) return `${line} · also occasional`;
  return line;
}

function hobbyRow(db, hobby, { reorder = false } = {}) {
  return h('button', {
    class: 'list-row',
    onclick: () => navigate(`/hobby/${hobby.id}`),
  },
  emojiTile(hobby, 40),
  h('span', { class: 'list-row-main' },
    h('span', { class: 'list-row-title', text: hobby.name }),
    h('span', { class: 'list-row-sub', text: rowSubtitle(db, hobby) })),
  typeBadge(hobby.type),
  reorder
    ? h('span', { class: 'reorder' },
      h('button', {
        'aria-label': 'Move up',
        onclick: (e) => {
          e.stopPropagation();
          const ids = db.hobbies.map((x) => x.id);
          const i = ids.indexOf(hobby.id);
          if (i > 0) {
            [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]];
            reorderHobbies(ids);
          }
        },
        html: icon('chevronUp', 15).outerHTML,
      }),
      h('button', {
        'aria-label': 'Move down',
        onclick: (e) => {
          e.stopPropagation();
          const ids = db.hobbies.map((x) => x.id);
          const i = ids.indexOf(hobby.id);
          if (i >= 0 && i < ids.length - 1) {
            [ids[i + 1], ids[i]] = [ids[i], ids[i + 1]];
            reorderHobbies(ids);
          }
        },
        html: icon('chevronDown', 15).outerHTML,
      }))
    : h('span', { style: { color: 'var(--text-3)', display: 'inline-flex' }, html: icon('chevronRight', 17).outerHTML }),
  );
}

function libraryCard(db) {
  const tasks = db.libraryTasks || [];
  return h('div', { class: 'card collapsible' },
    h('button', {
      class: 'collapsible-head',
      'aria-expanded': libraryOpen ? 'true' : 'false',
      onclick: () => { libraryOpen = !libraryOpen; requestRender(); },
    },
    h('span', { class: 'card-title', text: 'Task library' }),
    h('span', { class: 'section-caption', text: `${tasks.length} saved · tap to ${libraryOpen ? 'collapse' : 'expand'}` })),
    libraryOpen
      ? h('div', { class: 'collapsible-body' },
        tasks.length
          ? h('div', { class: 'stack', style: { gap: '8px' } }, tasks.map((task) => h('div', { class: 'row', style: { gap: '10px', alignItems: 'flex-start' } },
            h('span', { style: { fontSize: '16px' }, text: '🗂' }),
            h('div', { class: 'grow' },
              h('div', { style: { fontWeight: '600', fontSize: '14px' }, text: task.title }),
              task.timeMinutes != null ? h('div', { class: 'small muted', text: `${String(Math.floor(task.timeMinutes / 60)).padStart(2, '0')}:${String(task.timeMinutes % 60).padStart(2, '0')}` }) : null,
              task.details ? h('div', { class: 'small', style: { color: 'var(--text-3)', marginTop: '2px' }, text: task.details }) : null),
            h('button', {
              class: 'plan-edit',
              'aria-label': 'Edit saved task',
              onclick: () => openLibraryEditor({ task }),
              html: icon('pencil', 15).outerHTML,
            }))))
          : h('div', { class: 'empty', text: 'No saved tasks yet.' }),
        h('button', {
          class: 'btn btn-ghost btn-sm',
          style: { alignSelf: 'center', marginTop: '4px' },
          text: '+ Save task',
          onclick: () => openLibraryEditor({}),
        }))
      : null,
  );
}

// --------------------------------------------------------------- v13 targets
// Numeric goals (weight, savings, gold, charity, expenses) synced through the
// hobbies domain. Progress maths lives in logic.js `targetProgress`.

// V19 §4: an item amount may be any finite non-zero signed number; negative
// amounts subtract from the balance and can take the value below zero (red).
const TARGET_ITEM_AMOUNT_ERROR = 'Enter an amount (not zero). Use - to subtract.';
const TARGET_ITEM_HELP = 'Use - to subtract (e.g. -25). The total is the initial value plus all items; values below zero show in red.';

function targetIconNode(target) {
  const el = h('span', {
    class: 'emoji-tile target-tile',
    style: { width: '34px', height: '34px', flexBasis: '34px', fontSize: '17px' },
    text: target.icon || '🎯',
  });
  return el;
}

/**
 * v15.2 §7: itemised entries are managed in a popup — the target card never
 * renders item rows inline. Rows can be added, edited (✎) and removed (✕);
 * `value` is always recomputed by the store (`baseline + Σ items.amount`).
 * The popup refreshes in place after every change so several edits can be done
 * without reopening it.
 */
function openTargetItemsDialog(targetId) {
  const id = Number(targetId);
  const initial = store.db.targetsById.get(id);
  if (!initial) return;
  const state = { editingId: null };

  const listWrap = h('div', { class: 'target-items-list-wrap' });
  const totalNode = h('div', { class: 'target-items-total' });
  const errorNode = h('div', { class: 'target-item-error small', hidden: true, role: 'alert' });

  const nameInput = h('input', {
    type: 'text',
    class: 'form-input target-item-name-input',
    placeholder: 'e.g. Coffee',
    maxlength: '80',
    autocomplete: 'off',
    'aria-label': 'Item name',
  });
  // V19 §4: no `min` — negative amounts are allowed (typing `-` subtracts).
  const amountInput = h('input', {
    type: 'number',
    class: 'form-input target-item-amount-input',
    step: 'any',
    placeholder: 'e.g. -25 or 25',
    'aria-label': 'Item amount',
  });
  const amountLabel = h('label', { class: 'target-item-amount-label', text: 'Amount' });
  const submitButton = h('button', {
    type: 'button',
    class: 'btn btn-primary btn-sm target-item-submit',
    text: 'Add',
  });
  const cancelEditButton = h('button', {
    type: 'button',
    class: 'btn btn-ghost btn-sm target-item-cancel-edit',
    text: 'Cancel edit',
    hidden: true,
  });

  const currentTarget = () => store.db.targetsById.get(id) || null;

  const setError = (message) => {
    errorNode.textContent = message || '';
    errorNode.hidden = !message;
  };

  const resetForm = () => {
    state.editingId = null;
    nameInput.value = '';
    amountInput.value = '';
    submitButton.textContent = 'Add';
    cancelEditButton.hidden = true;
    setError('');
  };

  const beginEdit = (item) => {
    state.editingId = item.id;
    nameInput.value = item.name;
    amountInput.value = String(item.amount);
    submitButton.textContent = 'Update';
    cancelEditButton.hidden = false;
    setError('');
    renderList();
    nameInput.focus();
    nameInput.select?.();
  };

  const submit = () => {
    const target = currentTarget();
    if (!target) return;
    const name = nameInput.value.trim();
    const amount = amountInput.value;
    if (!name || name.length > 80) {
      setError('Enter a name of up to 80 characters.');
      nameInput.focus();
      return;
    }
    const value = Number(amount);
    if (amount.trim() === '' || !Number.isFinite(value) || value === 0) {
      setError(TARGET_ITEM_AMOUNT_ERROR);
      amountInput.focus();
      return;
    }
    if (state.editingId != null) {
      if (!updateTargetItem(id, state.editingId, { name, amount })) {
        setError('That item could not be updated.');
        return;
      }
      toast(`Updated ${name}`);
    } else {
      if (addTargetItem(id, { name, amount }) < 0) {
        setError('That item could not be added.');
        return;
      }
      toast(`Added ${name}`);
    }
    resetForm();
    renderList();
    nameInput.focus();
  };

  const removeItem = (item) => {
    if (!currentTarget()) return;
    if (!removeTargetItem(id, item.id)) {
      setError('That item could not be removed.');
      return;
    }
    if (state.editingId === item.id) resetForm();
    setError('');
    renderList();
    toast(`Removed ${item.name}`);
  };

  const renderList = () => {
    const target = currentTarget();
    if (!target) {
      listWrap.replaceChildren(h('div', { class: 'empty', text: 'This target is no longer in your data.' }));
      totalNode.textContent = '';
      totalNode.classList.remove('target-negative');
      return;
    }
    const items = Array.isArray(target.items) ? target.items : [];
    const unit = target.unit ? ` ${target.unit}` : '';
    const editing = state.editingId != null
      ? items.find((item) => item.id === state.editingId) || null
      : null;
    if (state.editingId != null && !editing) resetForm();
    amountLabel.textContent = target.unit ? `Amount (${target.unit})` : 'Amount';
    listWrap.replaceChildren(items.length
      ? h('div', { class: 'target-items-list' }, items.map((item) => h('div', {
        class: `target-item-row ${editing && editing.id === item.id ? 'editing' : ''}`,
        'data-item-id': String(item.id),
      },
      h('span', { class: 'target-item-name', title: item.name, text: item.name }),
      h('span', {
        class: `target-item-amount${Number(item.amount) < 0 ? ' negative' : ''}`,
        text: `${targetNumberText(item.amount)}${unit}`,
      }),
      h('button', {
        type: 'button',
        class: 'plan-edit target-item-edit',
        'aria-label': `Edit ${item.name}`,
        title: 'Edit item',
        html: icon('pencil', 14).outerHTML,
        onclick: () => beginEdit(item),
      }),
      h('button', {
        type: 'button',
        class: 'plan-edit target-item-remove',
        'aria-label': `Remove ${item.name}`,
        title: 'Remove item',
        text: '✕',
        onclick: () => removeItem(item),
      }))))
      : h('div', { class: 'target-items-empty small muted', text: 'No items yet — add the first one below.' }));
    const count = items.length;
    totalNode.textContent = `${count} item${count === 1 ? '' : 's'} · Total: ${targetNumberText(target.value)}${unit}`;
    // V19 §4: the running total (initial value + items) shows red below zero.
    totalNode.classList.toggle('target-negative', Number(target.value) < 0);
  };

  submitButton.addEventListener('click', submit);
  cancelEditButton.addEventListener('click', () => { resetForm(); renderList(); });

  const body = h('div', { class: 'target-items-body' },
    listWrap,
    h('div', { class: 'target-item-form' },
      h('div', { class: 'target-item-form-row' },
        h('div', { class: 'field target-item-name-field' },
          h('label', { text: 'Name' }), nameInput),
        h('div', { class: 'field target-item-amount-field' },
          amountLabel, amountInput)),
      h('div', { class: 'target-item-form-actions' }, submitButton, cancelEditButton),
      errorNode),
    h('div', { class: 'target-items-help small muted', text: TARGET_ITEM_HELP }),
    totalNode);

  const overlay = dialog({
    title: `Items · ${initial.name}`,
    wide: true,
    className: 'target-items-dialog',
    body,
    actions: [{ label: 'Close', kind: 'ghost' }],
  });
  for (const button of overlay.querySelectorAll('.dialog-actions button')) {
    if ((button.textContent || '').trim() === 'Close') button.classList.add('target-items-close');
  }
  renderList();
}

function targetRow(target) {
  const progress = targetProgress(target);
  // v15.2 §7: a target without a numeric goal only shows the tracked value (no
  // progress bar / percentage). Itemised targets show the running value plus a
  // "Show items (N)" button that opens the items popup.
  const hasTarget = progress.hasTarget;
  const itemMode = Boolean(target.itemMode);
  const itemCount = (target.items || []).length;
  // V19 §4: negative current values (including itemised totals) are shown red.
  const negativeValue = Number(target.value) < 0;
  return h('div', {
    class: `target-row ${progress.done ? 'done' : ''} ${hasTarget ? '' : 'no-goal'} ${itemMode ? 'item-mode' : ''}`,
    'data-target-id': String(target.id),
  },
  targetIconNode(target),
  h('div', { class: 'target-main' },
    h('div', { class: 'target-title-line' },
      h('span', { class: 'target-name', text: target.name }),
      progress.done ? h('span', { class: 'badge badge-primary target-done-badge', text: '✓ done' }) : null,
      h('span', {
        class: 'target-direction small muted',
        text: `${target.direction === 'DOWN' ? 'lower is better' : 'higher is better'} · initial ${targetNumberText(target.baseline)}${target.unit ? ` ${target.unit}` : ''}`,
      })),
    hasTarget
      ? h('div', {
        class: 'target-bar',
        role: 'progressbar',
        'aria-label': `${target.name} progress`,
        'aria-valuemin': '0',
        'aria-valuemax': '100',
        'aria-valuenow': String(progress.pct),
      }, h('div', { class: 'target-fill', style: { width: `${progress.pct}%` } }))
      : null,
    h('div', { class: 'row between target-meta' },
      h('span', {
        class: `target-value${negativeValue ? ' target-negative' : ''}`,
        text: targetValueText(target),
      }),
      hasTarget
        ? h('span', { class: 'target-pct small muted', text: `${progress.pct}%` })
        : h('span', { class: 'small muted target-no-goal-label', text: 'no target' }))),
  h('div', { class: 'target-actions' },
    itemMode
      ? h('button', {
        type: 'button',
        class: 'btn btn-ghost btn-sm target-show-items',
        text: `Show items (${itemCount})`,
        'aria-label': `Show items for ${target.name} (${itemCount})`,
        onclick: () => openTargetItemsDialog(target.id),
      })
      : h('button', {
        type: 'button',
        class: 'btn btn-ghost btn-sm target-update-btn',
        text: 'Update',
        onclick: () => openTargetValueDialog(target),
      }),
    h('button', {
      type: 'button',
      class: 'plan-edit target-edit-btn',
      'aria-label': `Edit target ${target.name}`,
      title: 'Edit target',
      onclick: () => openTargetEditor({ target }),
      html: icon('pencil', 14).outerHTML,
    }),
    itemMode
      ? null
      : h('button', {
        type: 'button',
        class: 'plan-edit target-reset-btn',
        'aria-label': `Reset target ${target.name}`,
        title: 'Reset to the initial value',
        onclick: () => confirmResetTarget(target),
        html: icon('refresh', 14).outerHTML,
      }),
    h('button', {
      type: 'button',
      class: 'plan-edit target-delete-btn',
      style: { color: 'var(--danger)' },
      'aria-label': `Delete target ${target.name}`,
      title: 'Delete target',
      onclick: () => confirmDeleteTarget(target),
      html: icon('trash', 14).outerHTML,
    })));
}

function openTargetEditor({ target = null } = {}) {
  const isEdit = Boolean(target);
  const nameInput = h('input', { type: 'text', class: 'form-input target-name-input', value: target?.name || '', placeholder: 'e.g. Savings', maxlength: String(TARGET_NAME_MAX) });
  const iconInput = h('input', { type: 'text', class: 'form-input target-icon-input', value: target?.icon || '🎯', placeholder: '🎯', maxlength: '8' });
  iconInput.style.width = '70px';
  iconInput.style.textAlign = 'center';
  const unitInput = h('input', { type: 'text', class: 'form-input target-unit-input', value: target?.unit || '', placeholder: 'MAD, kg, pages…', maxlength: String(TARGET_UNIT_MAX) });
  const directionSelect = h('select', { class: 'form-input target-direction-select', 'aria-label': 'Direction' },
    h('option', { value: 'UP', text: 'Higher is better (savings, gold, charity)' }),
    h('option', { value: 'DOWN', text: 'Lower is better (weight, expenses)' }));
  if (target?.direction === 'DOWN') directionSelect.value = 'DOWN';
  // v15 §7: the goal may be left empty ("no target, just track") and an
  // itemised target tracks entries instead of a manually typed value.
  const targetInput = h('input', {
    type: 'number',
    class: 'form-input target-goal-input',
    step: 'any',
    value: target?.target == null ? '' : String(target.target),
    placeholder: 'Optional — leave empty for no numeric goal',
  });
  const baselineInput = h('input', { type: 'number', class: 'form-input target-baseline-input', step: 'any', value: target != null ? String(target.baseline) : '0', placeholder: 'e.g. 1000' });
  let itemMode = Boolean(target?.itemMode);
  const itemModeButton = h('button', {
    type: 'button',
    class: `switch target-item-mode-switch ${itemMode ? 'on' : ''}`,
    role: 'switch',
    'aria-checked': itemMode ? 'true' : 'false',
    onclick: () => {
      itemMode = !itemMode;
      itemModeButton.className = `switch target-item-mode-switch ${itemMode ? 'on' : ''}`;
      itemModeButton.setAttribute('aria-checked', itemMode ? 'true' : 'false');
    },
  });
  const itemModeRow = h('div', { class: 'form-row target-item-mode-row' },
    h('div', { class: 'grow' },
      h('div', { class: 'form-row-title', text: 'Track items (name + amount)' }),
      h('div', { class: 'form-row-sub', text: 'Add entries to a running total (e.g. expenses) instead of typing the current value each time. Negative amounts subtract; results below zero show in red.' })),
    itemModeButton);

  const save = () => {
    const payload = {
      name: nameInput.value,
      icon: iconInput.value,
      unit: unitInput.value,
      direction: directionSelect.value,
      target: targetInput.value,
      baseline: baselineInput.value,
      itemMode,
    };
    // A new target starts at its starting value (store default), so the bar
    // starts at 0% and it is not instantly marked done.
    const ok = isEdit ? updateTarget(target.id, payload) : createTarget(payload) > 0;
    if (!ok) {
      toast('Check the target: name, direction and numeric values are required', 'error');
      return false;
    }
    toast(isEdit ? 'Target updated' : 'Target added');
    return true;
  };

  dialog({
    title: isEdit ? 'Edit target' : 'Add target',
    body: h('div', null,
      h('div', { class: 'field' }, h('label', { text: 'Name' }), nameInput),
      h('div', { class: 'row', style: { gap: '10px' } },
        h('div', { class: 'field', style: { flex: '0 0 auto' } }, h('label', { text: 'Icon' }), iconInput),
        h('div', { class: 'field', style: { flex: '1 1 auto' } }, h('label', { text: 'Unit' }), unitInput)),
      h('div', { class: 'field' }, h('label', { text: 'Direction' }), directionSelect),
      h('div', { class: 'row', style: { gap: '10px' } },
        h('div', { class: 'field', style: { flex: '1 1 0' } }, h('label', { text: 'Goal (optional)' }), targetInput),
        h('div', { class: 'field', style: { flex: '1 1 0' } }, h('label', { text: 'Initial value' }), baselineInput)),
      itemModeRow,
      h('div', { class: 'small muted target-help', text: 'Initial value is the starting number (e.g. 1000 for a 1000 MAD budget). Leave the goal empty to track a value with no numeric target (no progress bar). A new target starts with its current value equal to the initial value, so the bar begins at 0% (the goal is an absolute number such as 80 kg, not 0). The initial value is also what Reset returns to; use Update to change the current value.' }),
      h('div', { class: 'small muted target-help target-help-negative', text: 'With Track items on, negative amounts subtract from the balance (type -25 to subtract 25). Results below zero are allowed and show in red; the goal stays optional and positive.' })),
    actions: [
      { label: 'Cancel', kind: 'ghost' },
      { label: isEdit ? 'Save' : 'Add target', kind: 'primary', onClick: save },
    ],
  });
  setTimeout(() => nameInput.focus(), 40);
}

function openTargetValueDialog(target) {
  const negativeValue = Number(target.value) < 0;
  const valueInput = h('input', {
    type: 'number',
    class: 'form-input target-current-input',
    step: 'any',
    value: String(target.value),
    'aria-label': 'Current value',
  });
  dialog({
    title: `Update ${target.name}`,
    body: h('div', null,
      h('div', {
        class: `small muted target-current-line${negativeValue ? ' target-negative' : ''}`,
        text: targetValueText(target),
      }),
      h('div', { class: 'field', style: { marginTop: '10px' } }, h('label', { text: 'Current value' }), valueInput),
      h('div', { class: 'small muted target-current-help', text: 'Negative values are allowed and show in red.' })),
    actions: [
      { label: 'Cancel', kind: 'ghost' },
      {
        label: 'Save',
        kind: 'primary',
        onClick: () => {
          if (!setTargetValue(target.id, valueInput.value)) {
            toast('Enter a number', 'error');
            return false;
          }
          toast(`${target.name} updated`);
          return true;
        },
      },
    ],
  });
  setTimeout(() => { valueInput.focus(); valueInput.select?.(); }, 40);
}

function confirmResetTarget(target) {
  dialog({
    title: `Reset ${target.name}?`,
    body: `The current value goes back to the initial value (${targetValueText({ ...target, value: target.baseline })}).`,
    actions: [
      { label: 'Cancel', kind: 'ghost' },
      {
        label: 'Reset',
        kind: 'primary',
        onClick: () => { resetTarget(target.id); toast(`${target.name} reset`); },
      },
    ],
  });
}

function confirmDeleteTarget(target) {
  dialog({
    title: `Delete ${target.name}?`,
    body: 'The target and its current progress are removed from every device. This cannot be undone.',
    actions: [
      { label: 'Cancel', kind: 'ghost' },
      {
        label: 'Delete',
        kind: 'danger',
        onClick: () => { deleteTarget(target.id); toast(`${target.name} deleted`); },
      },
    ],
  });
}

function targetsCard() {
  const targets = targetsSorted();
  return h('div', { class: 'card collapsible targets-card' },
    h('button', {
      class: 'collapsible-head targets-head',
      'aria-expanded': targetsOpen ? 'true' : 'false',
      onclick: () => { targetsOpen = !targetsOpen; requestRender(); },
    },
    h('span', { class: 'card-title', text: 'Targets' }),
    h('span', { class: 'section-caption', text: `${targets.length} tracked · tap to ${targetsOpen ? 'collapse' : 'expand'}` })),
    targetsOpen
      ? h('div', { class: 'collapsible-body' },
        targets.length
          ? h('div', { class: 'stack', style: { gap: '10px' } }, targets.map((target) => targetRow(target)))
          : h('div', { class: 'empty target-empty', text: 'No targets yet — add one to track weight, savings, gold, charity, expenses…' }),
        h('button', {
          type: 'button',
          class: 'btn btn-ghost btn-sm add-target-btn',
          style: { alignSelf: 'center', marginTop: '4px' },
          text: '+ Add target',
          onclick: () => openTargetEditor({}),
        }))
      : null,
  );
}

export function hobbiesScreen() {
  const db = store.db;
  const q = query.trim().toLowerCase();
  const filtered = db.hobbies.filter((hobby) => {
    if (filter !== 'ALL' && hobby.type !== filter) return false;
    if (!q) return true;
    return hobby.name.toLowerCase().includes(q);
  });
  const scheduled = filtered.filter((hobby) => hobby.type !== TYPES.OCCASIONAL);
  const occasional = filtered.filter((hobby) => hobby.type === TYPES.OCCASIONAL);

  const search = h('input', {
    class: 'search-input',
    type: 'search',
    placeholder: 'Search hobbies…',
    value: query,
    'data-focus': 'hobby-search',
    'aria-label': 'Search hobbies',
  });
  search.addEventListener('input', () => {
    query = search.value;
    requestRender();
  });

  const chips = h('div', { class: 'chip-row' }, FILTERS.map(([value, label]) => h('button', {
    class: `chip ${filter === value ? 'active' : ''}`,
    text: label,
    onclick: () => { filter = value; requestRender(); },
  })));

  const canReorder = !q && filter === 'ALL';
  const node = h('div', null,
    header({
      eyebrow: `${db.hobbies.length} hobbies`,
      title: 'Hobbies',
      right: [h('button', { class: 'btn btn-primary btn-sm', text: '+ New hobby', onclick: () => navigate('/new-hobby') })],
    }),
    libraryCard(db),
    targetsCard(),
    h('div', { style: { height: '14px' } }),
    h('div', { class: 'search-wrap' },
      h('span', { class: 'search-icon', html: icon('search', 17).outerHTML }),
      search),
    h('div', { style: { height: '10px' } }),
    chips,
    h('div', { style: { height: '6px' } }),
    filtered.length
      ? h('div', null,
        scheduled.length ? h('div', null, h('div', { class: 'group-label', text: 'Scheduled' }), h('div', { class: 'list-card card flush' }, scheduled.map((hobby) => hobbyRow(db, hobby, { reorder: canReorder })))) : null,
        occasional.length ? h('div', null, h('div', { class: 'group-label', text: 'Occasional' }), h('div', { class: 'list-card card flush' }, occasional.map((hobby) => hobbyRow(db, hobby, { reorder: canReorder })))) : null,
      )
      : h('div', { class: 'card' }, h('div', { class: 'empty', text: 'No hobbies match.' })),
    h('div', { style: { height: '12px' } }),
  );
  return { node, wide: false };
}
