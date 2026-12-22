// Shared UI building blocks used by every screen.

import { dialog, h, isSwapBlur, toast } from './dom.js';
import { icon } from './icons.js';
import {
  todayKey, minutesToLabel, greeting, challengeDayNumber, DAY_NAMES_SHORT,
} from './dates.js';
import {
  TYPES, TYPE_LABELS, RATING_LABELS, amountText, cancellationFor, completionState, targetStatus, unitStep,
  commentFor, computeSummary, doneSubtaskIds, globalDayStreak, hobbyStreaks, isDone, isHobbyCanceled,
  primaryLog, scheduleLine, scheduledOn, sessionLogs, subtasksOf, unitLabel,
} from './logic.js';
import {
  addSession, adjustAmount, cancelHobbyOccurrence, cancelTodoToLibrary, removeSession, setCheckIn,
  setHobbyComment, setTodoCanceled, store, toggleCheck, toggleSubtask, unlogSession,
  uncancelHobbyOccurrence,
} from './store.js';
import { openCommonSelectionDialog } from './day-dialogs.js';
import { navigate } from './router.js';

// ---------------------------------------------------------------- primitives

export function checkButton({ checked, onToggle, small = false, label = '' }) {
  return h('button', {
    class: `check ${small ? 'sm' : ''} ${checked ? 'checked' : ''}`,
    'aria-pressed': checked ? 'true' : 'false',
    'aria-label': label || (checked ? 'Mark as not done' : 'Mark as done'),
    onclick: (e) => { e.stopPropagation(); onToggle(); },
    html: icon('check', small ? 13 : 15, 2.6).outerHTML,
  });
}

export function typeBadge(type) {
  const cls = type === TYPES.SUBTASKS ? 'badge-blue' : type === TYPES.OCCASIONAL ? 'badge-neutral' : 'badge-primary';
  return h('span', { class: `badge ${cls}`, text: TYPE_LABELS[type] || type });
}

export function streakBadges(db, hobby) {
  const s = hobbyStreaks(db, hobby);
  const out = [];
  if (hobby.showCalendarStreak && s.calendar > 0) {
    out.push(h('span', { class: 'badge badge-amber', text: `🔥 ${s.calendar}` }));
  }
  if (hobby.showChallengeStreak && s.challengeTotal > 0) {
    out.push(h('span', { class: 'badge badge-primary', text: `🔥 ${s.challengeDone}/${s.challengeTotal}` }));
  }
  if (hobby.showCounter && s.countExpected > 0) {
    out.push(h('span', { class: 'badge badge-neutral', text: `${s.countDone}/${s.countExpected}` }));
  }
  return out;
}

export function emojiTile(hobby, size = 44) {
  const color = /^#[0-9a-f]{3,8}$/i.test(hobby.colorHex || '') ? hobby.colorHex : '#16a34a';
  const el = h('span', {
    class: 'emoji-tile',
    style: {
      width: `${size}px`, height: `${size}px`, flexBasis: `${size}px`,
      fontSize: `${Math.round(size / 2)}px`,
    },
    text: hobby.icon || '🎯',
  });
  // Object.assign does not set CSS custom properties; setProperty validates too.
  el.style.setProperty('--tile-color', color);
  return el;
}

export function stars(rating, onSet, size = 24) {
  const wrap = h('div', { class: 'stars' });
  for (let i = 1; i <= 5; i += 1) {
    wrap.appendChild(h('button', {
      class: `star star-btn ${i <= rating ? 'filled' : ''}`,
      style: { fontSize: `${size}px` },
      'aria-label': `Rate ${i} of 5`,
      title: RATING_LABELS[i],
      text: '★',
      onclick: () => onSet(i),
    }));
  }
  return wrap;
}

export function sectionHead(title, caption) {
  return h('div', { class: 'section-head' },
    h('h2', { class: 'section-title', text: title }),
    caption ? h('span', { class: 'section-caption', text: caption }) : null);
}

export const emptyHint = (text) => h('div', { class: 'empty', text });
export const groupLabel = (text) => h('div', { class: 'group-label', text });

export function header({ eyebrow, title, titleNode = null, sub, challenge, right = [], back = null }) {
  const titleContent = titleNode != null ? titleNode : (title || '');
  return h('div', { class: 'header-row' },
    h('div', { class: 'header-left' },
      h('div', { class: 'row', style: { gap: '10px', alignItems: 'flex-start' } },
        back ? h('button', { class: 'back-btn', 'aria-label': 'Back', onclick: back, html: '‹' }) : null,
        h('div', { class: 'header-titles' },
          eyebrow ? h('div', { class: 'header-eyebrow', text: eyebrow }) : null,
          h('h1', { class: `screen-title ${back ? 'sm' : ''}` }, titleContent),
          sub ? h('div', { class: 'header-sub', text: sub }) : null,
          challenge ? h('div', { class: 'challenge-line', text: challenge }) : null,
        ),
      ),
    ),
    h('div', { class: 'header-right' }, right));
}

// --------------------------------------------------------------------- summary

export function summaryCard(db) {
  const key = todayKey();
  const summary = computeSummary(db, key);
  const challenge = db.challengeStart
    ? `Day ${challengeDayNumber(db.challengeStart, key)} of 90`
    : 'No active challenge';
  const pct = Math.round(summary.progress * 100);
  return h('section', { class: 'summary-card' },
    h('div', { class: 'summary-pills' },
      h('span', { class: 'summary-pill', html: '📌 Pinned · updates live' }),
      h('span', { class: 'summary-pill subtle', text: challenge }),
    ),
    h('div', { class: 'summary-main' },
      h('div', { class: 'summary-numbers' },
        h('span', { class: 'summary-done', text: String(summary.done) }),
        h('span', { class: 'summary-sep', text: '/' }),
        h('span', { class: 'summary-total', text: String(summary.total) }),
      ),
      h('div', { class: 'summary-caption' },
        h('div', { class: 'summary-caption-title', text: "Today's progress" }),
        h('div', { class: 'summary-caption-sub', text: 'Resets at midnight' }),
      ),
    ),
    h('div', { class: 'summary-progress' },
      h('div', { class: 'summary-progress-fill', style: { width: `${pct}%` } })),
  );
}

// --------------------------------------------------------------- achievements
// V17 §2.3: shared by Today ("Today") and the Calendar selected day ("Selected
// day"). The big value + bar show the persisted snapshot once "Day completed"
// was checked; the small muted `live X%` next to it shows the current live
// calculation even when both are equal. With no saved snapshot this is exactly
// the V14 UI (big live pct, bar = live).
export function achievementsCard(db, key, hint = '') {
  const state = completionState(db, key);
  const savedValueTitle = 'Saved when the day was marked completed';
  const liveValueTitle = 'Live calculation from current data';
  return h('section', {
    class: 'card achievements-card',
    'aria-label': 'Achievements',
    'data-saved': state.isSaved ? 'true' : 'false',
    'data-pct': String(state.pct),
    'data-live-pct': String(state.live.pct),
  },
  h('div', { class: 'achievements-head' },
    h('span', { class: 'card-title', text: 'Achievements' }),
    hint ? h('span', { class: 'achievement-hint', text: hint }) : null),
  h('div', { class: 'achievement-single' },
    h('div', { class: 'achievement-line' },
      h('span', { class: 'achievement-label', text: 'BY IMPORTANCE' }),
      h('span', {
        class: 'achievement-values',
        title: state.isSaved
          ? `Big value: saved when the day was marked completed. Small value: live calculation from current data.`
          : undefined,
      },
      h('span', {
        class: 'achievement-pct',
        title: state.isSaved ? savedValueTitle : undefined,
        text: state.label,
      }),
      state.isSaved
        ? h('span', { class: 'achievement-live', title: liveValueTitle, text: `live ${state.liveLabel}` })
        : null)),
    h('div', {
      class: 'achievement-bar',
      role: 'progressbar',
      'aria-label': 'Importance-weighted achievement',
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-valuenow': String(state.pct),
      ...(state.isSaved ? { 'aria-valuetext': `${state.label} saved, live ${state.liveLabel}` } : {}),
    }, h('div', { class: 'achievement-fill weighted', style: { width: `${state.pct}%` } }))));
}

// ------------------------------------------------------- v13 cancel dialogs
// Canceling always opens a dialog with a visible comment textarea. Hobby
// occurrences have Cancel/Save; custom tasks additionally offer
// "Cancel and move to Library" so the task can be reused later.

export function openCancelHobbyDialog(hobby, key) {
  const comment = h('textarea', {
    class: 'note-details-input cancel-comment-input',
    rows: '3',
    placeholder: 'Why are you canceling? (optional)',
    maxlength: '500',
    'aria-label': 'Cancellation comment',
  });
  dialog({
    title: `Cancel ${hobby.name}?`,
    body: h('div', null,
      h('div', { class: 'small muted', text: 'This occurrence is skipped: it stays out of Today’s summary, achievements, streaks and hobby statistics. You can undo it from the card.' }),
      h('div', { class: 'field', style: { marginTop: '10px' } },
        h('label', { text: 'Comment (optional)' }),
        comment)),
    actions: [
      { label: 'Keep it', kind: 'ghost' },
      {
        label: 'Cancel occurrence',
        kind: 'danger',
        onClick: () => {
          cancelHobbyOccurrence(hobby.id, key, comment.value.trim());
          toast('Occurrence canceled');
        },
      },
    ],
  });
  setTimeout(() => comment.focus(), 40);
}

export function openCancelTodoDialog(todo) {
  const comment = h('textarea', {
    class: 'note-details-input cancel-comment-input',
    rows: '3',
    placeholder: 'Why are you canceling? (optional)',
    maxlength: '500',
    'aria-label': 'Cancellation comment',
  });
  dialog({
    title: `Cancel “${todo.title}”?`,
    body: h('div', null,
      h('div', { class: 'small muted', text: 'Canceled tasks stay visible with an Undo action but are excluded from the summary, achievements and streaks.' }),
      h('div', { class: 'field', style: { marginTop: '10px' } },
        h('label', { text: 'Comment (optional)' }),
        comment)),
    actions: [
      { label: 'Keep task', kind: 'ghost' },
      {
        label: 'Cancel task',
        kind: 'danger',
        onClick: () => {
          setTodoCanceled(todo.id, true, comment.value.trim());
          toast('Task canceled');
        },
      },
      {
        label: 'Cancel and move to Library',
        kind: 'primary',
        onClick: () => {
          const moved = cancelTodoToLibrary(todo.id, comment.value.trim());
          if (moved) toast('Task canceled and saved to the library');
          else toast('This task is already canceled', 'error');
        },
      },
    ],
  });
  setTimeout(() => comment.focus(), 40);
}

// --------------------------------------------------------------- hobby cards

function commentField(db, hobby, key) {
  const input = h('input', {
    class: 'comment-input',
    type: 'text',
    placeholder: 'Add a comment…',
    value: commentFor(db, hobby.id, key),
    'data-focus': `comment-${hobby.id}-${key}`,
    maxlength: '280',
    'aria-label': `${hobby.name} comment`,
  });
  const commit = () => {
    // V17 §3: a render-caused blur must never commit the outgoing input; and
    // compare against fresh store state (this closure's `db` may be stale).
    if (isSwapBlur(input)) return;
    const value = input.value.trim();
    if (value !== commentFor(store.db, hobby.id, key)) setHobbyComment(hobby.id, key, value);
  };
  input.addEventListener('blur', commit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
    if (e.key === 'Escape') {
      input.value = commentFor(store.db, hobby.id, key);
      input.blur();
    }
  });
  return input;
}

function measurementRows(db, hobby, key) {
  const log = primaryLog(db, hobby.id, key);
  const amounts = log?.amounts || {};
  return hobby.measurements.map((m) => {
    const value = Number(amounts[m.unit] || 0);
    const status = targetStatus(value, m.target);
    let badge = null;
    if (m.target != null && value > 0) {
      if (status < 0) badge = h('span', { class: 'badge badge-amber', text: 'Below' });
      else if (status > 0) badge = h('span', { class: 'badge badge-primary', text: 'Above' });
      else badge = h('span', { class: 'badge badge-primary', text: 'Met' });
    }
    return h('div', { class: 'measure-row' },
      h('div', { class: 'row', style: { gap: '7px', minWidth: '0' } },
        h('span', { class: 'measure-label', text: m.target != null ? `target ${amountText(m.target, m.unit, m.customUnit)}` : unitLabel(m.unit, m.customUnit) }),
        badge),
      h('div', { class: 'stepper' },
        h('button', { class: 'step-btn', 'aria-label': `Decrease ${unitLabel(m.unit, m.customUnit)}`, text: '−', onclick: () => adjustAmount(hobby.id, key, m, -unitStep(m.unit)) }),
        h('span', { class: 'step-value', text: amountText(value, m.unit, m.customUnit) }),
        h('button', { class: 'step-btn', 'aria-label': `Increase ${unitLabel(m.unit, m.customUnit)}`, text: '+', onclick: () => adjustAmount(hobby.id, key, m, unitStep(m.unit)) }),
      ),
    );
  });
}

function sessionsControl(db, hobby, key) {
  if (!hobby.allowMultipleSessions) return null;
  const sessions = sessionLogs(db, hobby.id, key).filter((l) => l.done).sort((a, b) => b.loggedAt - a.loggedAt);
  const count = sessions.length;
  return h('div', { class: 'row', style: { gap: '8px' } },
    h('span', { class: 'muted small', text: 'Sessions' }),
    h('div', { class: 'stepper' },
      h('button', {
        class: 'step-btn',
        'aria-label': 'Remove the latest session',
        text: '−',
        onclick: () => {
          if (!sessions.length) return;
          if (count === 1) setCheckIn(hobby.id, key, false);
          else removeSession(sessions[0].id);
        },
      }),
      h('span', { class: 'step-value', text: String(count) }),
      h('button', { class: 'step-btn', 'aria-label': 'Log another session', text: '+', onclick: () => addSession(hobby.id, key) }),
    ),
  );
}

function subtaskRows(db, hobby, key) {
  const subs = subtasksOf(db, hobby.id);
  const done = doneSubtaskIds(db, hobby.id, key);
  if (!subs.length) return emptyHint('No subtasks');
  return h('div', { class: 'stack', style: { gap: '2px' } }, subs.map((s) => h('button', {
    class: `subtask-row ${done.has(s.id) ? 'checked' : ''}`,
    onclick: () => toggleSubtask(hobby.id, s.id, key),
  },
  checkButton({ checked: done.has(s.id), small: true, onToggle: () => toggleSubtask(hobby.id, s.id, key) }),
  h('span', { class: 'subtask-name', text: s.name }),
  // v16 §3.1/§5: a timed subtask shows its alarm time as a small chip.
  s.alarmTimeMinutes != null
    ? h('span', {
      class: 'subtask-alarm-chip',
      title: `Subtask alarm ${minutesToLabel(s.alarmTimeMinutes)}`,
      text: minutesToLabel(s.alarmTimeMinutes),
    })
    : null,
  )));
}

function commonTaskRows(db, hobby, key) {
  const subs = subtasksOf(db, hobby.id);
  const chosen = [...(db.selections.get(`${hobby.id}|${key}`) || [])];
  const done = doneSubtaskIds(db, hobby.id, key);
  if (!subs.length) return h('div', { class: 'small muted', text: 'No saved items yet — add them in Edit hobby.' });
  const rows = chosen.map((id) => {
    const s = subs.find((x) => x.id === id);
    if (!s) return null;
    return h('button', { class: `subtask-row ${done.has(s.id) ? 'checked' : ''}`, onclick: () => toggleSubtask(hobby.id, s.id, key) },
      checkButton({ checked: done.has(s.id), small: true, onToggle: () => toggleSubtask(hobby.id, s.id, key) }),
      h('span', { class: 'subtask-name', text: s.name }));
  }).filter(Boolean);
  return h('div', { class: 'stack', style: { gap: '4px' } },
    chosen.length ? rows : h('div', { class: 'small muted', text: 'Nothing chosen for today yet.' }),
    h('button', {
      class: 'btn btn-outline btn-sm',
      style: { alignSelf: 'flex-start' },
      text: chosen.length ? 'Change selection…' : 'Choose items…',
      onclick: () => openCommonSelectionDialog(hobby, key),
    }),
  );
}

function subtitle(db, hobby, key) {
  if (hobby.type === TYPES.OCCASIONAL) {
    const n = sessionLogs(db, hobby.id, key).filter((l) => l.done).length;
    return n > 0 ? `${n} session${n > 1 ? 's' : ''} today` : 'No schedule';
  }
  // v16 §3.1/§5: a SUBTASKS hobby has per-subtask alarms, never one hobby time
  // (a legacy hobby-level reminder must not be shown as "the" alarm here).
  const line = scheduleLine(hobby.type === TYPES.SUBTASKS
    ? { ...hobby, reminderMinutes: null, endTimeMinutes: null }
    : hobby);
  if (hobby.type === TYPES.SUBTASKS) {
    const subs = subtasksOf(db, hobby.id);
    return subs.length ? `${line} · ${subs.length} subtasks` : line;
  }
  if (hobby.type === TYPES.COMMON_TASKS) {
    const scheduled = scheduledOn(hobby, key);
    if (!scheduled && hobby.alsoOccasional) return `Available today${line === 'No schedule' ? '' : ` · also ${line}`}`;
    return hobby.alsoOccasional ? `${line} · also occasional` : line;
  }
  return line;
}

export function hobbyCard(db, hobby, key, { context = 'today', onOpen = null } = {}) {
  const canceled = isHobbyCanceled(db, hobby, key);
  const cancellation = canceled ? cancellationFor(db, hobby.id, key) : null;
  const done = !canceled && isDone(db, hobby, key);
  const scheduled = hobby.type !== TYPES.OCCASIONAL && scheduledOn(hobby, key);

  const titleBlock = h('span', { class: 'hobby-main' },
    h('span', { class: 'hobby-title-line' },
      h('span', { class: 'hobby-name', text: hobby.name }),
      ...(context === 'today' && !canceled ? streakBadges(db, hobby) : []),
      canceled ? h('span', { class: 'badge badge-danger canceled-badge', text: 'Canceled' }) : null,
      typeBadge(hobby.type),
      hobby.type === TYPES.SUBTASKS ? countBadge(subtasksOf(db, hobby.id), doneSubtaskIds(db, hobby.id, key), 'badge-blue') : null,
      hobby.type === TYPES.COMMON_TASKS ? commonBadge(db, hobby, key) : null,
    ),
    h('div', { class: 'hobby-sub', text: subtitle(db, hobby, key) }),
  );

  const top = h('div', { class: 'hobby-top' },
    emojiTile(hobby),
    onOpen
      ? h('button', { class: 'hobby-title-btn grow', style: { flex: '1', minWidth: '0' }, onclick: () => onOpen(hobby) }, titleBlock)
      : titleBlock);

  const body = h('div', { class: 'hobby-body' });

  if (canceled) {
    // Canceled occurrence: badge, comment and Undo only (no check/edit actions).
    body.appendChild(h('div', { class: 'canceled-info' },
      cancellation?.comment
        ? h('div', { class: 'canceled-comment', text: `“${cancellation.comment}”` })
        : h('div', { class: 'small muted', text: 'Canceled for this day.' }),
      h('button', {
        type: 'button',
        class: 'btn btn-outline btn-sm undo-cancel-btn',
        text: 'Undo',
        onclick: () => {
          uncancelHobbyOccurrence(hobby.id, key);
          toast('Occurrence restored');
        },
      })));
    return h('div', { class: `card hobby-card canceled ${scheduled ? 'scheduled' : ''}` }, top, body);
  }

  if (hobby.type === TYPES.SUBTASKS) {
    body.appendChild(subtaskRows(db, hobby, key));
  } else if (hobby.type === TYPES.COMMON_TASKS) {
    body.appendChild(commonTaskRows(db, hobby, key));
  } else if (hobby.type === TYPES.QUANTITY) {
    body.appendChild(h('div', { class: 'row top', style: { gap: '10px' } },
      checkButton({ checked: done, onToggle: () => toggleCheck(hobby.id, key) }),
      h('div', { class: 'grow stack', style: { gap: '7px' } }, measurementRows(db, hobby, key))));
    const sessions = sessionsControl(db, hobby, key);
    if (sessions) body.appendChild(sessions);
  } else if (hobby.type === TYPES.OCCASIONAL) {
    body.appendChild(h('div', { class: 'occasional-cta' },
      h('span', { class: 'occasional-state', text: done ? 'Logged today' : 'Log when it happens' }),
      hobby.allowMultipleSessions
        ? sessionsControl(db, hobby, key)
        : h('button', {
          class: `btn ${done ? 'btn-outline' : 'btn-ghost'} btn-sm`,
          text: done ? 'Logged · undo' : 'Log today',
          onclick: () => (done ? unlogSession(hobby.id, key) : addSession(hobby.id, key)),
        }),
    ));
  } else {
    body.appendChild(h('div', { class: 'row', style: { gap: '10px' } },
      hobby.allowMultipleSessions
        ? h('span', { class: 'small muted', text: done ? 'Logged today' : 'No session logged yet' })
        : checkButton({ checked: done, onToggle: () => toggleCheck(hobby.id, key) }),
      h('span', { class: 'small muted', text: done ? 'Done today' : 'Tap to log' })));
    const sessions = sessionsControl(db, hobby, key);
    if (sessions) body.appendChild(sessions);
  }

  body.appendChild(commentField(db, hobby, key));

  // v13: cancellable hobbies expose a Cancel action on Today only.
  if (hobby.cancellable && context === 'today') {
    body.appendChild(h('div', { class: 'hobby-actions' },
      h('button', {
        type: 'button',
        class: 'btn btn-ghost btn-sm cancel-hobby-btn',
        text: 'Cancel',
        onclick: () => openCancelHobbyDialog(hobby, key),
      })));
  }

  return h('div', { class: `card hobby-card ${scheduled ? 'scheduled' : ''}` }, top, body);
}

function countBadge(subs, doneSet, cls) {
  if (!subs.length) return null;
  return h('span', { class: `badge ${cls}`, text: `${subs.filter((s) => doneSet.has(s.id)).length}/${subs.length}` });
}

function commonBadge(db, hobby, key) {
  const subs = subtasksOf(db, hobby.id);
  const chosen = [...(db.selections.get(`${hobby.id}|${key}`) || [])];
  if (!subs.length) return null;
  const done = doneSubtaskIds(db, hobby.id, key);
  return h('span', { class: 'badge badge-primary', text: `${chosen.filter((id) => done.has(id)).length}/${chosen.length || subs.length}` });
}

// ------------------------------------------------------------ shell-ish bits

export function syncPill() {
  return h('span', { class: 'sync-pill', id: 'sync-pill' });
}

export function challengeHeading(db) {
  if (!db.challengeStart) return null;
  const day = challengeDayNumber(db.challengeStart, todayKey());
  const streak = globalDayStreak(db);
  // Non-breaking spaces keep the date and streak readable when the line wraps.
  return `Day ${day} of 90 · 🔥 ${streak}-day\u00A0streak · started\u00A0${db.challengeStart}`;
}

// ------------------------------------------------- v12 labels and priority
// Shared chips/badges for tickets, note rows, the board label filter and the
// dialog label picker (docs/PROJECTS_V2.md rules 12-13).

const FALLBACK_LABEL_COLOR = '#2563EB';
const LABEL_COLOR_RE = /^#[0-9a-f]{6}$/i;

/** A readable foreground for a label colour (dark text on light colours). */
function readableOnColor(hex) {
  const value = parseInt(hex.slice(1), 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.62 ? '#0f172a' : '#ffffff';
}

/** A small coloured label chip for one label record. */
export function labelChip(label) {
  if (!label) return null;
  const color = LABEL_COLOR_RE.test(label.color || '') ? label.color : FALLBACK_LABEL_COLOR;
  return h('span', {
    class: 'label-chip',
    style: { background: color, color: readableOnColor(color) },
    title: label.name,
    text: label.name,
  });
}

/** The labels of a record (`labelIds`) as coloured chips (unknown ids ignored). */
export function labelChips(labelIds) {
  const ids = Array.isArray(labelIds) ? labelIds : [];
  return ids
    .map((id) => store.db.labelsById?.get(Number(id)))
    .filter(Boolean)
    .map((label) => labelChip(label));
}

/** Small `P1`/`P2`/`P3` badge; null for priority 0 (none). */
export function priorityBadge(priority) {
  const value = Math.min(3, Math.max(0, Math.round(Number(priority) || 0)));
  if (!value) return null;
  const hint = value === 3 ? 'highest' : value === 1 ? 'low' : 'medium';
  return h('span', {
    class: `priority-badge p${value}`,
    title: `Priority ${value} — ${hint}`,
    text: `P${value}`,
  });
}

export { greeting, navigate };

// Re-exported for screens: the sync pill is built by the shell (it owns status).
export { syncPillSlot } from './shell.js';
