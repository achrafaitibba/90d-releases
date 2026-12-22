// Today screen — the home view: summary, plan, tomorrow teaser, rating, hobbies.

import { h, dialog, requestRender, toast } from '../dom.js';
import { icon } from '../icons.js';
import { fullDateLabel, todayKey, addDays, minutesToLabel } from '../dates.js';
import { hijriShortLabel } from '../hijri.js';
import {
  TYPES, RATING_LABELS, alarmsOn, cancellationFor, computeSummary, customTodosFor,
  doneSubtaskIds, effectiveTimes, isDone, isHobbyCanceled, isTodoCanceled, requiredOn, reviewFor,
  scheduledOn, showsOn, subtasksOf, todosFor,
} from '../logic.js';
import {
  achievementsCard, checkButton, challengeHeading, emptyHint, groupLabel, header, hobbyCard,
  openCancelTodoDialog, sectionHead, stars, summaryCard, syncPillSlot,
} from '../components.js';
import {
  hijriAdjustments, setCompleted, setQuote, setRating, setTodoCanceled, store, toggleCheck,
  toggleSubtask, toggleTodo,
} from '../store.js';
import { openHobbyTimeDialog, openCommonSelectionDialog } from '../day-dialogs.js';
import { openTaskEditor } from '../screens/task-editor.js';
import { navigate } from '../router.js';

let planOpen = false;
let occasionalOpen = false;
let leftOnly = false;
const DEFAULT_QUOTE = 'Small steps, every day.';

function openAlarmsDialog(db, key) {
  // v16 §3.4: rows come from the pure `alarmsOn` helper — per-subtask alarm
  // rows (no legacy single Prayer row when subtasks are timed), hobby start
  // rows, timed custom tasks, and day-before rows firing on this date; canceled
  // occurrences and canceled/done tasks are already excluded. Sorted by time.
  const rows = alarmsOn(db, key);
  dialog({
    title: 'Alarms today',
    body: h('div', null,
      // The hint lives above the list so it is always visible (the row list can
      // scroll when a day has many alarms).
      h('div', { class: 'alarm-hint small muted', text: 'Alarms ring and can be muted for the day on the Android app.' }),
      rows.length
        ? h('div', { class: 'alarm-list' }, rows.map((row) => {
          // Subtask titles are "<icon> <hobby> · <subtask>" and the icon is also
          // rendered in its own column, so strip the duplicate prefix here.
          const title = row.kind === 'subtask' && row.icon && row.title.startsWith(`${row.icon} `)
            ? row.title.slice(row.icon.length + 1)
            : row.title;
          return h('div', {
            class: 'alarm-row',
            'data-alarm-kind': row.kind,
            'data-alarm-id': String(row.id),
          },
          h('span', { class: 'alarm-icon', text: row.icon || '⏰' }),
          h('div', { class: 'alarm-main' },
            h('div', { class: 'alarm-title', text: title }),
            row.detail ? h('div', { class: 'alarm-detail small muted', text: row.detail }) : null),
          h('span', { class: 'badge badge-primary alarm-time', text: minutesToLabel(row.timeMinutes) }));
        }))
        : h('div', { class: 'empty', text: 'No alarms scheduled today.' })),
    actions: [{ label: 'Done', kind: 'primary' }],
  });
}

function toggleQuick(db, hobby, key) {
  if (hobby.type === TYPES.SUBTASKS) {
    const subs = subtasksOf(db, hobby.id);
    const doneSet = doneSubtaskIds(db, hobby.id, key);
    const next = subs.find((s) => !doneSet.has(s.id));
    if (next) toggleSubtask(hobby.id, next.id, key);
    else if (subs[0]) toggleSubtask(hobby.id, subs[0].id, key);
    return;
  }
  toggleCheck(hobby.id, key);
}

function timePrefix(db, hobby, key) {
  // v16 §3.1: SUBTASKS uses per-subtask alarms — never show one hobby time.
  if (hobby.type === TYPES.SUBTASKS) return '';
  const times = effectiveTimes(db, hobby, key);
  if (times.start == null) return '';
  return `${minutesToLabel(times.start)}${times.end != null ? ` – ${minutesToLabel(times.end)}` : ''} · `;
}

function planRow(db, hobby, key) {
  const done = isDone(db, hobby, key);
  const canceled = isHobbyCanceled(db, hobby, key);
  const cancelComment = canceled ? String(cancellationFor(db, hobby.id, key)?.comment || '').trim() : '';
  const subs = subtasksOf(db, hobby.id);
  const isSub = hobby.type === TYPES.SUBTASKS && subs.length > 0;
  const isCommon = hobby.type === TYPES.COMMON_TASKS;
  const doneSet = doneSubtaskIds(db, hobby.id, key);
  const chosen = [...(db.selections.get(`${hobby.id}|${key}`) || [])];
  const titleText = `${timePrefix(db, hobby, key)}${hobby.name}${isSub ? ` · ${doneSet.size}/${subs.length}` : ''}`;
  // v16 §1.3: canceled rows stay in the plan (badge + comment) but are
  // display-only: no toggle, no per-day time pencil.
  if (canceled) {
    return h('div', { class: 'plan-row canceled', 'data-hobby-id': String(hobby.id) },
      h('span', { style: { fontSize: '16px', width: '20px', textAlign: 'center' }, text: hobby.icon || '•' }),
      h('div', { class: 'plan-text canceled-text' },
        h('span', { class: 'plan-canceled-line' },
          h('span', { class: 'plan-title-text', text: titleText }),
          h('span', { class: 'badge badge-danger canceled-badge', text: 'Canceled' })),
        cancelComment ? h('div', { class: 'canceled-comment', text: `“${cancelComment}”` }) : null));
  }
  // v16 §3.1: SUBTASKS hobbies have per-subtask alarms; no per-day override.
  const canEditTime = hobby.type !== TYPES.OCCASIONAL && hobby.type !== TYPES.SUBTASKS;
  return h('div', { class: 'plan-row', 'data-hobby-id': String(hobby.id) },
    h('span', { style: { fontSize: '16px', width: '20px', textAlign: 'center' }, text: hobby.icon || '•' }),
    h('button', {
      class: `plan-text ${done ? 'done' : ''}`,
      style: { textAlign: 'left', padding: 0 },
      onclick: () => navigate(`/hobby/${hobby.id}`),
      text: titleText,
    }),
    isSub
      ? h('span', { class: `badge ${doneSet.size === subs.length ? 'badge-primary' : 'badge-neutral'}`, text: `${doneSet.size}/${subs.length}` })
      : isCommon
        ? h('div', { class: 'row', style: { gap: '6px' } },
          h('span', { class: 'badge badge-primary', text: `${chosen.filter((id) => doneSet.has(id)).length}/${chosen.length}` }),
          h('button', {
            class: 'plan-edit',
            'aria-label': 'Choose items',
            title: 'Choose items',
            onclick: () => openCommonSelectionDialog(hobby, key),
            html: icon('list', 16).outerHTML,
          }))
        : checkButton({ checked: done, onToggle: () => toggleQuick(db, hobby, key) }),
    canEditTime
      ? h('button', {
        class: 'plan-edit',
        'aria-label': 'Change time for this day',
        title: 'Change time for this day',
        onclick: () => openHobbyTimeDialog(hobby, key),
        html: icon('pencil', 15).outerHTML,
      })
      : null,
  );
}

function taskPlanRow(db, todo, key) {
  const titleText = `${todo.timeMinutes != null ? `${minutesToLabel(todo.timeMinutes)} · ` : ''}${todo.title}`;
  // v16 §1.3: canceled custom tasks in the plan are display-only (badge +
  // comment, no checkbox/edit).
  if (isTodoCanceled(todo)) {
    const cancelComment = String(todo.cancelComment || '').trim();
    return h('div', { class: 'plan-row canceled task-plan-row', 'data-todo-id': String(todo.id) },
      h('span', { style: { width: '20px', textAlign: 'center', fontSize: '15px' }, text: '📋' }),
      h('div', { class: 'plan-text canceled-text' },
        h('span', { class: 'plan-canceled-line' },
          h('span', { class: 'plan-title-text', text: titleText }),
          h('span', { class: 'badge badge-danger canceled-badge', text: 'Canceled' })),
        cancelComment ? h('div', { class: 'canceled-comment', text: `“${cancelComment}”` }) : null));
  }
  return h('div', { class: 'plan-row task-plan-row', 'data-todo-id': String(todo.id) },
    h('span', { style: { width: '20px', textAlign: 'center', fontSize: '15px' }, text: '📋' }),
    h('button', {
      class: `plan-text ${todo.done ? 'done' : ''}`,
      style: { textAlign: 'left', padding: 0 },
      onclick: () => openTaskEditor({ date: key, todo }),
      text: titleText,
    }),
    checkButton({ checked: todo.done, onToggle: () => toggleTodo(todo.id, !todo.done) }),
    h('button', {
      class: 'plan-edit',
      'aria-label': 'Edit task',
      title: 'Edit task',
      onclick: () => openTaskEditor({ date: key, todo }),
      html: icon('pencil', 15).outerHTML,
    }),
  );
}

/**
 * v13: a custom (hobby-less) task shown as a card in the Today "Tasks" group —
 * the visible home-page representation of today's todos, with comment, done,
 * edit, cancel and Undo (canceled tasks are excluded from all statistics).
 */
function taskCard(db, todo, key) {
  const canceled = isTodoCanceled(todo);
  const timeLine = todo.timeMinutes != null
    ? `${minutesToLabel(todo.timeMinutes)}${todo.endTimeMinutes != null ? ` – ${minutesToLabel(todo.endTimeMinutes)}` : ''}`
    : 'No time set';
  const preLine = todo.timeMinutes != null ? ` · pre-alert ${todo.preReminderMinutes} min before` : '';
  const comment = String(todo.comment || '').trim();
  const cancelComment = String(todo.cancelComment || '').trim();
  const titleBlock = h('span', { class: 'hobby-main' },
    h('span', { class: 'hobby-title-line' },
      h('span', { class: `hobby-name ${todo.done && !canceled ? 'task-done' : ''}`, text: todo.title }),
      canceled ? h('span', { class: 'badge badge-danger canceled-badge', text: 'Canceled' }) : null,
      h('span', { class: 'badge badge-neutral', text: 'task' })),
    h('div', { class: 'hobby-sub', text: `${timeLine}${preLine}` }));

  const body = h('div', { class: 'hobby-body' });
  if (canceled) {
    body.appendChild(h('div', { class: 'canceled-info' },
      cancelComment
        ? h('div', { class: 'canceled-comment', text: `“${cancelComment}”` })
        : h('div', { class: 'small muted', text: 'Canceled for today.' }),
      h('button', {
        type: 'button',
        class: 'btn btn-outline btn-sm undo-cancel-btn',
        text: 'Undo',
        onclick: () => { setTodoCanceled(todo.id, false); toast('Task restored'); },
      })));
  } else {
    body.appendChild(h('div', { class: 'row', style: { gap: '10px' } },
      checkButton({ checked: todo.done, onToggle: () => toggleTodo(todo.id, !todo.done) }),
      h('span', { class: 'small muted', text: todo.done ? 'Done today' : 'Tap to mark done' })));
    if (comment) {
      body.appendChild(h('button', {
        type: 'button',
        class: 'task-comment-line',
        title: 'Edit the task comment',
        onclick: () => openTaskEditor({ date: key, todo }),
        text: `💬 ${comment}`,
      }));
    }
    body.appendChild(h('div', { class: 'hobby-actions' },
      h('button', {
        type: 'button',
        class: 'btn btn-ghost btn-sm task-edit-btn',
        text: comment ? 'Edit · comment' : 'Edit · add comment',
        onclick: () => openTaskEditor({ date: key, todo }),
      }),
      h('button', {
        type: 'button',
        class: 'btn btn-ghost btn-sm cancel-task-btn',
        text: 'Cancel',
        onclick: () => openCancelTodoDialog(todo),
      })));
  }

  return h('div', {
    class: `card hobby-card task-card ${canceled ? 'canceled' : ''}`,
    'data-todo-id': String(todo.id),
  },
  h('div', { class: 'hobby-top' },
    h('span', { class: 'emoji-tile task-tile', text: '📋' }),
    titleBlock),
  body);
}

function planCard(db, key) {
  const hobbies = db.hobbies.filter((hobby) => showsOn(hobby, key));
  const todos = todosFor(db, key);
  const total = hobbies.length + todos.length;
  const summaryText = total
    ? `${total} item${total > 1 ? 's' : ''} · ${planOpen ? 'tap to collapse' : 'tap to expand'}`
    : 'Nothing scheduled today';

  const body = h('div', { class: 'collapsible-body' });
  if (planOpen) {
    // v17 §1.4: non-occasional hobbies split into Scheduled (required today) and
    // Optional (pre-start or non-scheduled alsoOccasional); occasional + tasks
    // keep their order (Tasks last in the plan).
    const nonOccasional = hobbies.filter((x) => x.type !== TYPES.OCCASIONAL);
    const scheduled = nonOccasional.filter((x) => requiredOn(x, key));
    const optional = nonOccasional.filter((x) => !requiredOn(x, key));
    const occasional = hobbies.filter((x) => x.type === TYPES.OCCASIONAL);
    if (scheduled.length) {
      body.appendChild(groupLabel('Scheduled'));
      scheduled.forEach((hobby) => body.appendChild(planRow(db, hobby, key)));
    }
    if (optional.length) {
      body.appendChild(groupLabel('Optional'));
      optional.forEach((hobby) => body.appendChild(planRow(db, hobby, key)));
    }
    if (occasional.length) {
      body.appendChild(groupLabel('Occasional'));
      occasional.forEach((hobby) => body.appendChild(planRow(db, hobby, key)));
    }
    body.appendChild(groupLabel('Tasks'));
    todos.forEach((todo) => body.appendChild(taskPlanRow(db, todo, key)));
    if (!todos.length) body.appendChild(h('div', { class: 'small muted', style: { padding: '4px 0' }, text: 'No tasks yet.' }));
    body.appendChild(h('button', {
      class: 'btn btn-ghost btn-sm',
      style: { marginTop: '6px', alignSelf: 'center' },
      text: '+ Add task',
      onclick: () => openTaskEditor({ date: key }),
    }));
  }

  return h('div', { class: 'card collapsible' },
    h('button', {
      class: 'collapsible-head',
      'aria-expanded': planOpen ? 'true' : 'false',
      onclick: () => { planOpen = !planOpen; requestRender(); },
    },
    h('span', { class: 'card-title', text: "Today's plan" }),
    h('span', { class: 'section-caption', text: summaryText }),
    h('span', { style: { color: 'var(--text-3)', display: 'inline-flex' }, html: icon(planOpen ? 'chevronUp' : 'chevronDown', 16).outerHTML }),
    ),
    planOpen ? body : null,
  );
}

/**
 * Occasional hobbies stay on Today but start minimized, using the same
 * collapsible-card interaction as the "Today's plan" card above: header +
 * count/summary + chevron, tap to expand/collapse. Scheduled hobbies are
 * rendered unchanged in the section above. The open state is session-only.
 */
function occasionalCard(db, key, hobbies) {
  const left = hobbies.filter((hobby) => !isDone(db, hobby, key)).length;
  const summaryText = `${hobbies.length} item${hobbies.length > 1 ? 's' : ''} · ${left} left · ${occasionalOpen ? 'tap to collapse' : 'tap to expand'}`;
  const body = h('div', { class: 'collapsible-body' });
  if (occasionalOpen) {
    hobbies.forEach((hobby) => body.appendChild(
      hobbyCard(db, hobby, key, { onOpen: (hh) => navigate(`/hobby/${hh.id}`) }),
    ));
  }
  return h('div', { class: 'card collapsible occasional-card' },
    h('button', {
      class: 'collapsible-head occasional-head',
      'aria-expanded': occasionalOpen ? 'true' : 'false',
      onclick: () => { occasionalOpen = !occasionalOpen; requestRender(); },
    },
    h('span', { class: 'card-title', text: 'Occasional' }),
    h('span', { class: 'section-caption', text: summaryText }),
    h('span', { style: { color: 'var(--text-3)', display: 'inline-flex' }, html: icon(occasionalOpen ? 'chevronUp' : 'chevronDown', 16).outerHTML }),
    ),
    occasionalOpen ? body : null,
  );
}

function tomorrowTeaser(db) {
  const tomorrow = addDays(todayKey(), 1);
  const names = db.hobbies
    .filter((hobby) => hobby.type !== TYPES.OCCASIONAL && scheduledOn(hobby, tomorrow))
    .map((hobby) => `${hobby.icon} ${hobby.name}`);
  const todos = todosFor(db, tomorrow).map((t) => `📋 ${t.title}`);
  const items = [...names, ...todos];
  return h('div', null,
    sectionHead('Tomorrow'),
    h('button', { class: 'card tomorrow-link', onclick: () => navigate('/tomorrow') },
      h('div', { class: 'grow' },
        h('div', { class: 'tomorrow-card-title', text: items.length ? 'Tomorrow’s plan' : 'Plan tomorrow' }),
        h('div', { class: 'tomorrow-card-sub', text: items.length ? items.join(' · ') : 'Nothing scheduled yet' })),
      h('span', { style: { color: 'var(--text-3)' }, html: icon('arrowRight', 18).outerHTML })),
  );
}

function ratingCard(db, key) {
  const review = reviewFor(db, key);
  const label = review.rating > 0 ? RATING_LABELS[review.rating] : 'Tap to rate';
  return h('div', null,
    sectionHead('Daily rating', 'How was today?'),
    h('div', { class: 'card' },
      h('div', { class: 'rating-line' }, stars(review.rating, (value) => setRating(key, value)), h('span', { class: 'rating-label', text: label })),
      h('div', { class: 'completed-row' },
        checkButton({ checked: review.completed, onToggle: () => setCompleted(key, !review.completed) }),
        h('span', { class: `completed-label ${review.completed ? 'on' : ''}`, text: 'Day completed' })),
    ),
  );
}

function openQuoteDialog() {
  const current = store.db.quote || '';
  const input = h('textarea', {
    class: 'note-details-input',
    rows: '2',
    maxlength: '200',
    placeholder: 'Write a quote or intention for today…',
  });
  input.value = current;
  dialog({
    title: 'Today’s quote',
    body: h('div', null,
      input,
      h('div', { class: 'small muted', style: { marginTop: '8px' }, text: 'Shown at the top of Today and synced between your devices.' })),
    actions: [
      current ? {
        label: 'Clear',
        kind: 'ghost',
        onClick: () => { setQuote(''); toast('Quote cleared'); },
      } : null,
      { label: 'Cancel', kind: 'ghost' },
      {
        label: 'Save',
        kind: 'primary',
        onClick: () => { setQuote(input.value); toast('Quote updated'); },
      },
    ].filter(Boolean),
  });
}

function quoteTitleNode(db) {
  const quote = (db.quote || '').trim() || DEFAULT_QUOTE;
  return h('span', { class: 'today-quote' },
    h('span', { class: 'quote-text', text: quote }),
    h('button', {
      class: 'quote-edit',
      'aria-label': 'Edit today’s quote',
      title: 'Edit quote',
      onclick: openQuoteDialog,
      html: icon('pencil', 16).outerHTML,
    }));
}

function filterToggle(totalLeft) {
  return h('div', { class: 'segmented', role: 'group', 'aria-label': 'Filter hobbies' },
    h('button', {
      class: `segment ${leftOnly ? '' : 'active'}`,
      text: 'All',
      onclick: () => { leftOnly = false; requestRender(); },
    }),
    h('button', {
      class: `segment ${leftOnly ? 'active' : ''}`,
      text: `Left to do (${totalLeft})`,
      onclick: () => { leftOnly = true; requestRender(); },
    }));
}

export function todayScreen() {
  const db = store.db;
  const key = todayKey();
  const summary = computeSummary(db, key);
  const left = summary.total - summary.done;

  const allScheduled = db.hobbies.filter((hobby) => hobby.type !== TYPES.OCCASIONAL && showsOn(hobby, key));
  const allOccasional = db.hobbies.filter((hobby) => hobby.type === TYPES.OCCASIONAL);
  const incomplete = (hobby) => !isHobbyCanceled(db, hobby, key) && !isDone(db, hobby, key);
  // v13: custom tasks are part of the day's "left to do" count, canceled ones not.
  const allTasks = customTodosFor(db, key);
  const taskLeft = (todo) => !isTodoCanceled(todo) && !todo.done;
  const leftCount = [...allScheduled, ...allOccasional].filter(incomplete).length
    + allTasks.filter(taskLeft).length;
  // v17 §1.4: split non-occasional cards into Scheduled (required today) and
  // Optional (pre-start or a non-scheduled alsoOccasional occurrence). "Left to
  // do" keeps counting plan items, not the score.
  const visibleScheduled = leftOnly ? allScheduled.filter(incomplete) : allScheduled;
  const scheduled = visibleScheduled.filter((hobby) => requiredOn(hobby, key));
  const optional = visibleScheduled.filter((hobby) => !requiredOn(hobby, key));
  const occasional = leftOnly ? allOccasional.filter(incomplete) : allOccasional;
  const tasks = leftOnly ? allTasks.filter(taskLeft) : allTasks;

  const hobbiesSection = h('div', null,
    h('div', { class: 'section-head' },
      h('h2', { class: 'section-title', text: "Today's hobbies" }),
      h('div', { class: 'row', style: { gap: '10px' } },
        filterToggle(leftCount),
        h('button', {
          class: 'btn btn-ghost btn-sm',
          text: '+ New',
          onclick: () => navigate('/new-hobby'),
        }))),
    db.hobbies.length || allTasks.length
      ? (leftOnly && !scheduled.length && !optional.length && !occasional.length && !tasks.length
        ? h('div', { class: 'card' }, h('div', { class: 'empty', text: 'Nothing left for today 🎉' }))
        : h('div', null,
          scheduled.length ? groupLabel('Scheduled') : null,
          ...scheduled.map((hobby) => hobbyCard(db, hobby, key, { onOpen: (hh) => navigate(`/hobby/${hh.id}`) })),
          optional.length ? groupLabel('Optional') : null,
          ...optional.map((hobby) => hobbyCard(db, hobby, key, { onOpen: (hh) => navigate(`/hobby/${hh.id}`) })),
          // v13: custom tasks live in a Tasks group between Scheduled and Occasional.
          tasks.length || !leftOnly
            ? h('div', { class: 'tasks-group' },
              groupLabel('Tasks'),
              ...tasks.map((todo) => taskCard(db, todo, key)),
              h('button', {
                type: 'button',
                class: 'btn btn-ghost btn-sm add-task-btn',
                style: { marginTop: '4px' },
                text: '+ Add task',
                onclick: () => openTaskEditor({ date: key }),
              }))
            : null,
          occasional.length ? occasionalCard(db, key, occasional) : null))
      : emptyHint('No hobbies yet — tap “New” to create one.'),
  );

  const node = h('div', null,
    header({
      titleNode: quoteTitleNode(db),
      // v15.2 §1.5: Today has no date button; the dual date lives on the sub line.
      sub: `${fullDateLabel(key)} · ${hijriShortLabel(key, hijriAdjustments())}`,
      challenge: challengeHeading(db),
      right: [
        syncPillSlot(),
        h('button', {
          class: 'icon-btn primary-soft',
          'aria-label': 'Alarms today',
          title: 'Alarms today',
          onclick: () => openAlarmsDialog(db, key),
          html: '<span class="icon-emoji">⏰</span>',
        }),
      ],
    }),
    summaryCard(db),
    h('div', { style: { height: '12px' } }),
    achievementsCard(db, key, 'Today'),
    planCard(db, key),
    tomorrowTeaser(db),
    ratingCard(db, key),
    hobbiesSection,
    h('div', { style: 'height:12px' }),
  );
  return { node, wide: false };
}
