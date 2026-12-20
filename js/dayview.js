// Shared day review pieces used by the Calendar day panel and the Day screen.

import { h, debounce, requestRender } from './dom.js';
import { icon } from './icons.js';
import { fullDateLabel, minutesToLabel, todayKey } from './dates.js';
import {
  RATING_LABELS, customTodosFor, dayLogLines, isTodoCanceled, reviewFor,
} from './logic.js';
import { checkButton, stars } from './components.js';
import { hijriAdjustments, setCompleted, setDaySummary, setRating } from './store.js';
import { navigate } from './router.js';
import { hijriShortLabel } from './hijri.js';

function noteEditor(db, key) {
  const review = reviewFor(db, key);
  const textarea = h('textarea', {
    class: 'note-field',
    rows: '2',
    placeholder: 'Add a note about this day…',
    'data-focus': `day-note-${key}`,
    'aria-label': 'Day note',
    value: review.summary || '',
  });
  const saved = h('span', { class: 'saved-flag', style: { visibility: 'hidden' }, text: 'Saved ✓' });
  const commit = (value) => {
    if (value !== (reviewFor(db, key).summary || '')) setDaySummary(key, value);
    saved.style.visibility = 'visible';
    setTimeout(() => { saved.style.visibility = 'hidden'; }, 1800);
  };
  const debounced = debounce(commit, 650);
  textarea.addEventListener('input', () => debounced(textarea.value));
  textarea.addEventListener('blur', () => { debounced.flush(textarea.value); });
  return h('div', { class: 'stack', style: { gap: '7px' } },
    textarea,
    h('div', { class: 'note-actions' },
      h('button', { class: 'btn btn-ghost btn-sm', text: 'Save note', onclick: () => commit(textarea.value) }),
      saved),
  );
}

export function dayRatingCard(db, key) {
  const review = reviewFor(db, key);
  const isToday = key === todayKey();
  const label = review.rating > 0 ? RATING_LABELS[review.rating] : (isToday ? 'Tap to rate' : 'Rate this day');
  return h('div', { class: 'card stack', style: { gap: '10px' } },
    h('div', { class: 'rating-line' }, stars(review.rating, (value) => setRating(key, value)), h('span', { class: 'rating-label', text: label })),
    h('div', { class: 'completed-row', style: { marginTop: '0' } },
      checkButton({ checked: review.completed, onToggle: () => setCompleted(key, !review.completed) }),
      h('span', { class: `completed-label ${review.completed ? 'on' : ''}`, text: 'Day completed' })),
    noteEditor(db, key),
  );
}

export function dayLogsCard(db, key) {
  // v16 §1.3: canceled occurrences stay visible here (this card is both the
  // calendar day summary and the Day screen's Activity card) as read-only rows
  // with a Canceled badge + comment, in hobby order. Day todos use
  // customTodosFor (Android parity) and canceled tasks render the same way.
  const lines = dayLogLines(db, key, { includeCanceled: true });
  const todos = customTodosFor(db, key);
  return h('div', { class: 'card' },
    h('div', { class: 'card-title', text: 'Activity' }),
    lines.length
      ? h('div', { style: { marginTop: '4px' } }, lines.map((line) => (line.canceled
        ? h('div', { class: 'log-line canceled', 'data-canceled': 'true' },
          h('div', { class: 'log-head' },
            h('span', { class: 'log-name canceled', text: line.hobby.name }),
            h('span', { class: 'badge badge-danger canceled-badge', text: 'Canceled' })),
          line.cancelComment
            ? h('div', { class: 'canceled-comment', text: `“${line.cancelComment}”` })
            : h('div', { class: 'small muted', text: 'Canceled for this day.' }),
          line.comment ? h('div', { class: 'log-comment', text: `“${line.comment}”` }) : null)
        : h('div', { class: 'log-line' },
          h('div', { class: 'log-head' },
            h('span', { class: `log-mark ${line.done ? 'ok' : 'no'}`, text: line.done ? '✓' : '✗' }),
            h('span', { class: `log-name ${line.done ? 'done' : 'not-done'}`, text: `${line.hobby.name}` }),
            line.detail ? h('span', { class: 'log-detail', text: line.detail }) : null,
            line.prefix ? h('span', { class: 'log-detail', text: line.prefix }) : null),
          // v14 F: one element per subtask inside an LTR flex-wrap row, each name
          // dir="auto" so Arabic names stay attached to their own ✓/✗ mark.
          line.subtasks && line.subtasks.length
            ? h('div', { class: 'log-subtasks', dir: 'ltr' }, line.subtasks.map((subtask) => h('span', { class: 'log-subtask' },
              h('span', { class: `log-mark ${subtask.done ? 'ok' : 'no'}`, text: subtask.done ? '✓' : '✗' }),
              h('span', { class: 'log-subtask-name', dir: 'auto', text: subtask.name }))))
            : line.subDetail ? h('div', { class: 'log-sub', text: line.subDetail }) : null,
          line.comment ? h('div', { class: 'log-comment', text: `“${line.comment}”` }) : null))))
      : h('div', { class: 'empty', text: 'Nothing logged this day.' }),
    todos.length
      ? h('div', null,
        h('hr', { class: 'divider' }),
        todos.map((todo) => {
          const canceled = isTodoCanceled(todo);
          const cancelComment = String(todo.cancelComment || '').trim();
          const title = `${todo.timeMinutes != null ? `${minutesToLabel(todo.timeMinutes)} · ` : ''}${todo.title}`;
          return h('div', {
            class: `row log-todo-row ${canceled ? 'canceled' : ''}`,
            'data-todo-id': String(todo.id),
            style: { gap: '9px', padding: '5px 0', alignItems: canceled ? 'flex-start' : 'center' },
          },
          canceled ? null : h('span', { class: `todo-dot ${todo.done ? 'done' : ''}` }),
          h('div', { class: 'grow', style: { minWidth: 0 } },
            h('div', { class: 'log-todo-title-line' },
              h('span', { class: `plan-text ${!canceled && todo.done ? 'done' : ''}`, text: title }),
              canceled ? h('span', { class: 'badge badge-danger canceled-badge', text: 'Canceled' }) : null),
            canceled && cancelComment
              ? h('div', { class: 'canceled-comment', text: `“${cancelComment}”` })
              : null),
          canceled ? null : h('span', { class: 'badge badge-neutral', text: 'task' }));
        }))
      : null,
  );
}

export function dayDetail(db, key, { inCalendar = false, showHead = inCalendar } = {}) {
  // v15.2 §1.5: both calendars on TWO lines (Gregorian primary, Hijri small
  // muted beneath) so the "Open day" button is never squeezed for long dates.
  const hijriLabel = hijriShortLabel(key, hijriAdjustments());
  return h('div', { class: 'day-detail' },
    showHead
      ? h('div', { class: 'day-detail-head' },
        h('div', { class: 'day-detail-title-col' },
          h('div', { class: 'day-detail-title', text: fullDateLabel(key) }),
          hijriLabel ? h('div', { class: 'day-detail-hijri', text: hijriLabel }) : null),
        h('button', { class: 'btn btn-ghost btn-sm day-detail-open', text: 'Open day', onclick: () => navigate(`/day/${key}`) }))
      : null,
    dayRatingCard(db, key),
    dayLogsCard(db, key),
  );
}
