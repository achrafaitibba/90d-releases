// Demo dataset: lets the UI be explored (and screenshot-tested) without signing
// in. Nothing here is written anywhere — demo mode is read/edit-local only.

import { addDays, todayKey } from './dates.js';
import { demoAttachmentMetadata } from './attachments.js';

function dt(daysAgo, hour = 8, minute = 0) {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hour, minute, 0, 0);
  return d.getTime();
}

function buildDemoSnapshot() {
  const today = todayKey();
  const start = addDays(today, -37);
  // v15: one hobby only starts a few days after the challenge, so the day list
  // has "before the hobby start date" rows (optional, loggable, no expectation).
  const lateHobbyStart = addDays(start, 4);

  const hobbies = [
    {
      id: 1, name: 'Workout', icon: '🏋️', color: '#16A34A', type: 'QUANTITY', weight: 4,
      measurements: [{ unit: 'MINUTES', customUnit: '', target: 45 }],
      days: 'MONDAY,TUESDAY,WEDNESDAY,THURSDAY,FRIDAY',
      specificDates: '', specificDatesRepeat: 'OFF',
      reminderMinutes: 450, endTimeMinutes: 495, preReminderMinutes: 10,
      // v16 §2.1: day-before reminder (20:00 the evening before each occurrence).
      dayBeforeDays: 1, dayBeforeTimeMinutes: 1200,
      sortOrder: 0, createdAt: dt(80).valueOf(), startDate: start,
      allowMultipleSessions: false, alsoOccasional: false,
      showCalendarStreak: true, showChallengeStreak: true, showCounter: true,
    },
    {
      id: 2, name: 'Reading', icon: '📖', color: '#2563EB', type: 'CHECK_IN', weight: 3,
      measurements: [{ unit: 'MINUTES', customUnit: '', target: -1 }],
      days: 'MONDAY,WEDNESDAY,FRIDAY', specificDates: '', specificDatesRepeat: 'OFF',
      reminderMinutes: 1230, endTimeMinutes: -1, preReminderMinutes: 10,
      sortOrder: 1, createdAt: dt(80).valueOf(), startDate: lateHobbyStart,
      allowMultipleSessions: false, alsoOccasional: false,
      showCalendarStreak: false, showChallengeStreak: true, showCounter: true,
      cancellable: true,
    },
    {
      id: 3, name: 'Prayer', icon: '🕌', color: '#0D9488', type: 'SUBTASKS', weight: 5,
      measurements: [{ unit: 'MINUTES', customUnit: '', target: -1 }],
      days: 'MONDAY,TUESDAY,WEDNESDAY,THURSDAY,FRIDAY,SATURDAY,SUNDAY',
      specificDates: '', specificDatesRepeat: 'OFF',
      // v16 §3.1: per-subtask alarms replace the hobby-level single reminder.
      reminderMinutes: -1, endTimeMinutes: -1, preReminderMinutes: 5,
      // v16 §2.1: daily hobby, so a day-before row shows every day (target's
      // first timed subtask = Fajr 05:00); Workout above is Mon–Fri only.
      dayBeforeDays: 1, dayBeforeTimeMinutes: 1200,
      sortOrder: 2, createdAt: dt(80).valueOf(), startDate: start,
      allowMultipleSessions: false, alsoOccasional: false,
      showCalendarStreak: false, showChallengeStreak: true, showCounter: true,
    },
    {
      id: 4, name: 'Sketching', icon: '✏️', color: '#8B5CF6', type: 'OCCASIONAL', weight: 2,
      measurements: [{ unit: 'MINUTES', customUnit: '', target: -1 }],
      days: '', specificDates: '', specificDatesRepeat: 'OFF',
      reminderMinutes: -1, endTimeMinutes: -1, preReminderMinutes: 10,
      sortOrder: 3, createdAt: dt(40).valueOf(), startDate: start,
      allowMultipleSessions: true, alsoOccasional: false,
      showCalendarStreak: true, showChallengeStreak: false, showCounter: false,
    },
    {
      id: 5, name: 'Business reading', icon: '💼', color: '#F59E0B', type: 'COMMON_TASKS', weight: 4,
      measurements: [{ unit: 'MINUTES', customUnit: '', target: -1 }],
      days: 'TUESDAY,THURSDAY', specificDates: '2026-12-13', specificDatesRepeat: 'MONTHLY',
      reminderMinutes: 1290, endTimeMinutes: -1, preReminderMinutes: 10,
      sortOrder: 4, createdAt: dt(60).valueOf(), startDate: start,
      allowMultipleSessions: false, alsoOccasional: true,
      showCalendarStreak: false, showChallengeStreak: true, showCounter: true,
    },
    // v13: an always-scheduled cancellable hobby so Today always demos the
    // canceled-card state (with a comment) and the undo action.
    {
      id: 6, name: 'Evening walk', icon: '🚶', color: '#0D9488', type: 'CHECK_IN', weight: 2,
      measurements: [{ unit: 'MINUTES', customUnit: '', target: -1 }],
      days: 'MONDAY,TUESDAY,WEDNESDAY,THURSDAY,FRIDAY,SATURDAY,SUNDAY',
      specificDates: '', specificDatesRepeat: 'OFF',
      reminderMinutes: 1170, endTimeMinutes: -1, preReminderMinutes: 10,
      sortOrder: 5, createdAt: dt(30).valueOf(), startDate: addDays(start, 30),
      allowMultipleSessions: false, alsoOccasional: false,
      showCalendarStreak: true, showChallengeStreak: true, showCounter: true,
      cancellable: true,
    },
  ];

  const subtasks = [
    // v16 §3.1: Prayer's alarms are per-subtask (Fajr 05:00 … Isha 20:00);
    // Tahajjud (105) is deliberately untimed to exercise a mixed checklist row.
    { id: 100, hobbyId: 3, name: 'Fajr', position: 0, alarmTimeMinutes: 300 },
    { id: 101, hobbyId: 3, name: 'Dhuhr', position: 1, alarmTimeMinutes: 780 },
    { id: 102, hobbyId: 3, name: 'Asr', position: 2, alarmTimeMinutes: 990 },
    { id: 103, hobbyId: 3, name: 'Maghrib', position: 3, alarmTimeMinutes: 1110 },
    { id: 104, hobbyId: 3, name: 'Isha', position: 4, alarmTimeMinutes: 1200 },
    { id: 105, hobbyId: 3, name: 'Tahajjud', position: 5 },
    { id: 200, hobbyId: 5, name: 'The Lean Startup', position: 0 },
    { id: 201, hobbyId: 5, name: 'Zero to One', position: 1 },
    { id: 202, hobbyId: 5, name: 'Deep Work', position: 2 },
  ];

  const logs = [];
  const reviews = [];
  const comments = [];
  let logId = 1000;

  // Deterministic pseudo-random sequence so screenshots are stable.
  let seed = 42;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };

  for (let ago = 45; ago >= 0; ago -= 1) {
    const key = addDays(today, -ago);
    const dow = new Date(`${key}T12:00:00`).getDay();
    const isWeekday = dow >= 1 && dow <= 5;
    const doneWorkout = isWeekday && rnd() > 0.28;
    if (doneWorkout) {
      logs.push({
        id: ++logId, hobbyId: 1, date: key, subtaskId: -1, done: true,
        amounts: { MINUTES: [30, 45, 60, 50][Math.floor(rnd() * 4)] },
        comment: '', loggedAt: dt(ago, 8, 10),
      });
    }
    if ((dow === 1 || dow === 3 || dow === 5) && rnd() > 0.2) {
      logs.push({
        id: ++logId, hobbyId: 2, date: key, subtaskId: -1, done: true, amounts: {},
        comment: rnd() > 0.7 ? 'Finished a chapter' : '', loggedAt: dt(ago, 21, 20),
      });
    }
    const prayed = [5, 4, 5, 3, 5, 4, 5][ago % 7];
    for (let i = 0; i < prayed; i += 1) {
      logs.push({
        id: ++logId, hobbyId: 3, date: key, subtaskId: 100 + i, done: true, amounts: {},
        comment: '', loggedAt: dt(ago, 5 + i, 15),
      });
    }
    if (rnd() > 0.72) {
      logs.push({
        id: ++logId, hobbyId: 4, date: key, subtaskId: -1, done: true, amounts: {},
        comment: rnd() > 0.6 ? 'Portrait study' : '', loggedAt: dt(ago, 20, 40),
      });
    }
    if ((dow === 2 || dow === 4) && rnd() > 0.35) {
      const picked = rnd() > 0.5 ? 200 : 201;
      logs.push({
        id: ++logId, hobbyId: 5, date: key, subtaskId: picked, done: true, amounts: {},
        comment: '', loggedAt: dt(ago, 21, 30),
      });
    }
    if (ago <= 30) {
      const rating = doneWorkout && prayed >= 4 ? 4 + (rnd() > 0.6 ? 1 : 0) : 2 + Math.floor(rnd() * 2);
      reviews.push({
        date: key, rating, summary: ago === 1 ? 'Solid day. Gym and all prayers.' : '',
        completed: rating >= 4, updatedAt: dt(ago, 22, 0),
      });
    }
    if (ago === 2) {
      comments.push({ hobbyId: 2, date: key, comment: 'Two chapters of Atomic Habits', updatedAt: dt(ago, 21, 25) });
    }
  }

  const todos = [
    { id: 300, date: today, title: 'Call the bank', hobbyId: -1, timeMinutes: 600, endTimeMinutes: -1, preReminderMinutes: 10, done: false, comment: 'Ask about the new card and the transfer fee.', canceled: false, cancelComment: '' },
    { id: 301, date: today, title: 'Pick up groceries', hobbyId: -1, timeMinutes: 1080, endTimeMinutes: -1, preReminderMinutes: 10, done: true, comment: '', canceled: false, cancelComment: '' },
    // v16 §2.1: Dentist is tomorrow with a day-before reminder at 20:00 today,
    // so today's Alarms list always has a `todo_day_before` row.
    { id: 302, date: addDays(today, 1), title: 'Dentist', hobbyId: -1, timeMinutes: 540, endTimeMinutes: 600, preReminderMinutes: 30, done: false, comment: '', canceled: false, cancelComment: '', dayBeforeDays: 1, dayBeforeTimeMinutes: 1200 },
    // v13: a canceled custom task (with comment) demos the Canceled badge + Undo.
    { id: 303, date: today, title: 'Renew gym membership', hobbyId: -1, timeMinutes: 1020, endTimeMinutes: -1, preReminderMinutes: 10, done: false, comment: 'Need the new bank card first.', canceled: true, cancelComment: 'Canceled — the card arrives next week.' },
    // v16 §1.3: a second canceled custom task on today with the canonical v16
    // comment, so the calendar day summary / edit day / Today all demo
    // "Canceled · comment" rows next to active items.
    { id: 304, date: today, title: 'Pick up the dry cleaning', hobbyId: -1, timeMinutes: 900, endTimeMinutes: -1, preReminderMinutes: 10, done: false, comment: 'After work.', canceled: true, cancelComment: 'Rescheduled to Friday', dayBeforeDays: 0, dayBeforeTimeMinutes: -1 },
    // v16 §2.1: active custom task on today with a day-before reminder
    // configured (its own day-before fires the day before today).
    { id: 305, date: today, title: 'Book the dentist follow-up', hobbyId: -1, timeMinutes: 1020, endTimeMinutes: -1, preReminderMinutes: 10, done: false, comment: '', canceled: false, cancelComment: '', dayBeforeDays: 1, dayBeforeTimeMinutes: 1200 },
  ];

  // v13: per-day cancellations (keyed hobbyId|date). Walking is canceled today
  // with a comment and yesterday without one.
  const cancellations = [
    { hobbyId: 6, date: today, comment: 'Rained all evening — skipped it.', createdAt: dt(0, 18, 30), updatedAt: dt(0, 18, 30) },
    { hobbyId: 6, date: addDays(today, -1), comment: '', createdAt: dt(1, 19, 0), updatedAt: dt(1, 19, 0) },
  ];

  // v13: numeric targets (hobbies domain) — savings going up, weight going down.
  const targets = [
    {
      id: 9600, name: 'Savings', icon: '💰', unit: 'MAD',
      target: 5000, value: 1250, baseline: 0, direction: 'UP', sortOrder: 0,
      createdAt: dt(25).valueOf(), updatedAt: dt(1).valueOf(),
    },
    {
      id: 9601, name: 'Weight', icon: '⚖️', unit: 'kg',
      target: 78, value: 82.4, baseline: 86, direction: 'DOWN', sortOrder: 1,
      createdAt: dt(20).valueOf(), updatedAt: dt(2).valueOf(),
    },
    // v15 §7: no numeric goal, only itemised tracking (target = -1 on the wire).
    {
      id: 9602, name: 'Spending', icon: '💸', unit: 'MAD',
      target: -1, value: 105, baseline: 0, direction: 'UP', sortOrder: 2,
      itemMode: true,
      items: [
        { id: 96020, name: 'Coffee', amount: 25, at: dt(3).valueOf() },
        { id: 96021, name: 'Taxi', amount: 80, at: dt(1).valueOf() },
      ],
      createdAt: dt(15).valueOf(), updatedAt: dt(1).valueOf(),
    },
  ];


  // Projects, tickets and notes (project-management area).
  // Account-wide label registry (v12) and saved status templates.
  const labels = [
    { id: 9400, name: 'UI', color: '#2563EB', createdAt: dt(40).valueOf(), updatedAt: dt(5).valueOf() },
    { id: 9401, name: 'DESIGN', color: '#8B5CF6', createdAt: dt(38).valueOf(), updatedAt: dt(6).valueOf() },
    { id: 9402, name: 'issue', color: '#F59E0B', createdAt: dt(35).valueOf(), updatedAt: dt(7).valueOf() },
    { id: 9403, name: 'bug', color: '#DC2626', createdAt: dt(33).valueOf(), updatedAt: dt(8).valueOf() },
    { id: 9404, name: 'to-buy', color: '#16A34A', createdAt: dt(30).valueOf(), updatedAt: dt(9).valueOf() },
    { id: 9405, name: 'travel', color: '#0D9488', createdAt: dt(28).valueOf(), updatedAt: dt(10).valueOf() },
    { id: 9406, name: 'food', color: '#DB2777', createdAt: dt(25).valueOf(), updatedAt: dt(11).valueOf() },
    { id: 9407, name: 'learn', color: '#111827', createdAt: dt(20).valueOf(), updatedAt: dt(12).valueOf() },
  ];

  const statusTemplates = [
    { id: 9500, name: 'Default', statuses: ['Todo', 'In progress', 'Dev', 'Prod'], createdAt: dt(40).valueOf(), updatedAt: dt(4).valueOf() },
    { id: 9501, name: 'Simple', statuses: ['Todo', 'Doing', 'Done'], createdAt: dt(25).valueOf(), updatedAt: dt(6).valueOf() },
    { id: 9502, name: 'Garden', statuses: ['Todo', 'Planting', 'Growing', 'Shipped'], createdAt: dt(18).valueOf(), updatedAt: dt(3).valueOf() },
  ];

  const projects = [
    {
      id: 9000, name: '90d app', description: 'Personal hobby tracker — mobile + web',
      color: '#2563EB',
      statuses: [{ id: 9001, name: 'Todo' }, { id: 9002, name: 'In progress' }, { id: 9003, name: 'Dev' }, { id: 9004, name: 'Prod' }],
      defaultStatusId: 9001, doneStatusId: 9004, noteId: 9100, archived: false, pinned: false,
      ticketPrefix: '90d',
      createdAt: dt(40).valueOf(), updatedAt: dt(0, 9).valueOf(),
    },
    {
      id: 9010, name: 'Garden tracker', description: 'Weekend project: sensors + watering',
      color: '#16A34A',
      statuses: [{ id: 9011, name: 'Todo' }, { id: 9012, name: 'Doing' }, { id: 9013, name: 'Shipped' }],
      defaultStatusId: 9011, doneStatusId: 9013, noteId: 9110, archived: false, pinned: true,
      ticketPrefix: 'garden',
      createdAt: dt(20).valueOf(), updatedAt: dt(2).valueOf(),
    },
  ];

  const tickets = [
    { id: 9200, number: 3, projectId: 9000, title: 'Add Projects board', description: 'Kanban with editable statuses.\n\n- columns per status\n- add/edit/move tickets\n- default status for new tickets', statusId: 9003, order: 0, done: false, noteRowId: 9300, priority: 3, labelIds: [9400], attachments: demoAttachmentMetadata(), createdAt: dt(12).valueOf(), updatedAt: dt(1).valueOf() },
    { id: 9201, number: 4, projectId: 9000, title: 'Notes ↔ tickets mirroring', description: 'Checklist rows become project tickets and stay linked both ways.\nChecking a row marks the ticket done; editing either side mirrors the title.', statusId: 9002, order: 0, done: false, noteRowId: 9301, priority: 3, labelIds: [9400, 9401], createdAt: dt(10).valueOf(), updatedAt: dt(2).valueOf() },
    { id: 9202, number: 1, projectId: 9000, title: 'Security hardening', description: 'CSP + Firebase rules + API key restrictions.\nDone: meta CSP, firestore.rules, sha256 on releases.', statusId: 9004, order: 0, done: true, noteRowId: 9302, priority: 2, labelIds: [9402], createdAt: dt(30).valueOf(), updatedAt: dt(3).valueOf() },
    { id: 9203, number: 2, projectId: 9000, title: 'Sync V2 transactions', description: 'Instant two-way sync', statusId: 9004, order: 1, done: true, noteRowId: 9303, priority: 2, labelIds: [9402], createdAt: dt(26).valueOf(), updatedAt: dt(4).valueOf() },
    { id: 9204, number: 5, projectId: 9000, title: 'Offline retry banner', statusId: 9001, order: 0, done: false, noteRowId: 9304, priority: 1, labelIds: [9403], createdAt: dt(2).valueOf(), updatedAt: dt(1).valueOf() },
    { id: 9205, number: 6, projectId: 9000, title: 'Write migration notes', statusId: 9001, order: 1, done: false, noteRowId: 9305, priority: 0, labelIds: [9407], createdAt: dt(2).valueOf(), updatedAt: dt(2).valueOf() },
    { id: 9210, number: 1, projectId: 9010, title: 'Sensor calibration', description: 'Soil moisture probes:\n- calibrate dry/wet thresholds\n- test battery life', statusId: 9012, order: 0, done: false, noteRowId: 9310, priority: 2, labelIds: [9402, 9403], createdAt: dt(8).valueOf(), updatedAt: dt(1).valueOf() },
    { id: 9211, number: 2, projectId: 9010, title: 'Watering schedule', statusId: 9011, order: 0, done: false, noteRowId: 9311, priority: 1, labelIds: [9404], createdAt: dt(6).valueOf(), updatedAt: dt(2).valueOf() },
    // v15.2 §11: 18 backlog tickets in 9000's Todo column (on top of 9204/9205)
    // so the board column scrolls immediately in demo mode. They have no
    // mirrored note row (noteRowId -1) and older timestamps, so project 9000
    // stays the most recently active project.
    ...Array.from({ length: 18 }, (_, index) => {
      const n = index + 1;
      return {
        id: 9299 + n,
        number: 6 + n,
        projectId: 9000,
        title: `Backlog item ${n}`,
        description: index % 4 === 0 ? 'Placeholder backlog entry for the demo board.\n\n- detail one\n- detail two' : '',
        statusId: 9001,
        order: 1 + n,
        done: false,
        noteRowId: -1,
        priority: index % 5 === 0 ? 1 : 0,
        labelIds: index % 3 === 0 ? [9407] : [],
        attachments: [],
        createdAt: dt(4 + (index % 9)).valueOf(),
        updatedAt: dt(3 + (index % 8)).valueOf(),
      };
    }),
  ];

  const notes = [
    { id: 9100, title: '90d app', projectId: 9000, sortOrder: 0, pinned: false, createdAt: dt(40).valueOf(), updatedAt: dt(1).valueOf() },
    { id: 9110, title: 'Garden tracker', projectId: 9010, sortOrder: 1, pinned: false, createdAt: dt(20).valueOf(), updatedAt: dt(2).valueOf() },
    { id: 9120, title: 'Ideas', projectId: -1, sortOrder: 2, pinned: true, createdAt: dt(9).valueOf(), updatedAt: dt(3).valueOf() },
  ];

  const makeRow = (id, noteId, text, done, order, ticketId, details = '', priority = 0, labelIds = []) => ({
    id, noteId, text, details, done, order, ticketId: ticketId ?? -1,
    priority, labelIds,
    createdAt: dt(9).valueOf(), updatedAt: dt(1).valueOf(),
  });
  const noteRows = [
    makeRow(9300, 9100, 'Add Projects board', false, 0, 9200, 'Kanban with editable statuses.\n\n- columns per status\n- add/edit/move tickets\n- default status for new tickets', 3, [9400]),
    makeRow(9301, 9100, 'Notes ↔ tickets mirroring', false, 1, 9201, 'Checklist rows become project tickets and stay linked both ways.\nChecking a row marks the ticket done; editing either side mirrors the title.', 3, [9400, 9401]),
    makeRow(9302, 9100, 'Security hardening', true, 2, 9202, 'CSP + Firebase rules + API key restrictions.\nDone: meta CSP, firestore.rules, sha256 on releases.', 2, [9402]),
    makeRow(9303, 9100, 'Sync V2 transactions', true, 3, 9203, '', 2, [9402]),
    makeRow(9304, 9100, 'Offline retry banner', false, 4, 9204, 'Web edits made offline are kept in the page and retried when the connection returns.\nShow a clear banner instead of silently failing.', 1, [9403]),
    makeRow(9305, 9100, 'Write migration notes', false, 5, 9205, 'Document the V1 → V2 sync move for future reference:\n- base snapshot in meta\n- three-way rules\n- phone wins structural conflicts', 0, [9407]),
    makeRow(9310, 9110, 'Sensor calibration', false, 0, 9210, 'Soil moisture probes:\n- calibrate dry/wet thresholds\n- test battery life', 2, [9402, 9403]),
    makeRow(9311, 9110, 'Watering schedule', false, 1, 9211, 'Two zones, 20 min each, every other day.', 1, [9404]),
    // Standalone note (not linked to a project yet → “Move to project” demo).
    makeRow(9320, 9120, 'Write a blog post about the 90-day challenge', false, 0, null, 'Outline:\n1. why I started\n2. what changed (hobbies, projects, notes)\n3. what I would do differently\n\nTarget: 1200 words, publish before the challenge ends.', 1, [9407]),
    makeRow(9321, 9120, 'Read Deep Work', true, 1, null, 'Finish chapter 4 and write three takeaways.', 0, [9407]),
    makeRow(9322, 9120, 'Try a 6am routine for a week', false, 2, null, '', 2, [9407]),
    makeRow(9323, 9120, 'Book flights for the spring trip', false, 3, null, 'Compare morning departures; stay within the travel budget.', 2, [9405]),
    makeRow(9324, 9120, 'Plan the week of meal prep', false, 4, null, 'Sunday prep: grains, proteins, two sauces.', 1, [9406]),
  ];

  return {
    schemaVersion: 15,
    updatedAt: Date.now() - 1000 * 60 * 7,
    isMain: true,
    challengeStart: start,
    challengeStartUpdatedAt: dt(38).valueOf(),
    quote: 'Small steps, every day.',
    quoteUpdatedAt: dt(2).valueOf(),
    // v15.2 §1.1/§11: one first-day override (1 Muharram 1449 = Jun 7, 2027),
    // far enough ahead that today still reads "2 Rajab 1448".
    hijriAdjustments: JSON.stringify({ '1449-01': '2027-06-07' }),
    hijriAdjustmentsUpdatedAt: dt(2).valueOf(),
    hobbies,
    subtasks,
    logs,
    reviews,
    todos,
    comments,
    libraryTasks: [
      { id: 400, title: 'Deep clean the desk', timeMinutes: -1, endTimeMinutes: -1, preReminderMinutes: 10, details: 'Clear papers, wipe, reset the cable tray.', createdAt: dt(20).valueOf() },
      { id: 401, title: 'Weekly review', timeMinutes: 1140, endTimeMinutes: 1200, preReminderMinutes: 10, details: 'Plan the next week and rate it.', createdAt: dt(20).valueOf() },
    ],
    commonTaskSelections: [{ hobbyId: 5, date: today, subtaskId: 201 }],
    dayOverrides: [],
    cancellations,
    targets,
    projects,
    tickets,
    notes,
    noteRows,
    labels,
    statusTemplates,
  };
}

export default buildDemoSnapshot;
