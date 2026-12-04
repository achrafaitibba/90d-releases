// Demo dataset: lets the UI be explored (and screenshot-tested) without signing
// in. Nothing here is written anywhere — demo mode is read/edit-local only.

import { addDays, todayKey } from './dates.js';

function dt(daysAgo, hour = 8, minute = 0) {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hour, minute, 0, 0);
  return d.getTime();
}

function buildDemoSnapshot() {
  const today = todayKey();
  const start = addDays(today, -37);

  const hobbies = [
    {
      id: 1, name: 'Workout', icon: '🏋️', color: '#16A34A', type: 'QUANTITY',
      measurements: [{ unit: 'MINUTES', customUnit: '', target: 45 }],
      days: 'MONDAY,TUESDAY,WEDNESDAY,THURSDAY,FRIDAY',
      specificDates: '', specificDatesRepeat: 'OFF',
      reminderMinutes: 450, endTimeMinutes: 495, preReminderMinutes: 10,
      sortOrder: 0, createdAt: dt(80).valueOf(),
      allowMultipleSessions: false, alsoOccasional: false,
      showCalendarStreak: true, showChallengeStreak: true, showCounter: true,
    },
    {
      id: 2, name: 'Reading', icon: '📖', color: '#2563EB', type: 'CHECK_IN',
      measurements: [{ unit: 'MINUTES', customUnit: '', target: -1 }],
      days: 'MONDAY,WEDNESDAY,FRIDAY', specificDates: '', specificDatesRepeat: 'OFF',
      reminderMinutes: 1230, endTimeMinutes: -1, preReminderMinutes: 10,
      sortOrder: 1, createdAt: dt(80).valueOf(),
      allowMultipleSessions: false, alsoOccasional: false,
      showCalendarStreak: false, showChallengeStreak: true, showCounter: true,
    },
    {
      id: 3, name: 'Prayer', icon: '🕌', color: '#0D9488', type: 'SUBTASKS',
      measurements: [{ unit: 'MINUTES', customUnit: '', target: -1 }],
      days: 'MONDAY,TUESDAY,WEDNESDAY,THURSDAY,FRIDAY,SATURDAY,SUNDAY',
      specificDates: '', specificDatesRepeat: 'OFF',
      reminderMinutes: 300, endTimeMinutes: -1, preReminderMinutes: 5,
      sortOrder: 2, createdAt: dt(80).valueOf(),
      allowMultipleSessions: false, alsoOccasional: false,
      showCalendarStreak: false, showChallengeStreak: true, showCounter: true,
    },
    {
      id: 4, name: 'Sketching', icon: '✏️', color: '#8B5CF6', type: 'OCCASIONAL',
      measurements: [{ unit: 'MINUTES', customUnit: '', target: -1 }],
      days: '', specificDates: '', specificDatesRepeat: 'OFF',
      reminderMinutes: -1, endTimeMinutes: -1, preReminderMinutes: 10,
      sortOrder: 3, createdAt: dt(40).valueOf(),
      allowMultipleSessions: false, alsoOccasional: false,
      showCalendarStreak: true, showChallengeStreak: false, showCounter: false,
    },
    {
      id: 5, name: 'Business reading', icon: '💼', color: '#F59E0B', type: 'COMMON_TASKS',
      measurements: [{ unit: 'MINUTES', customUnit: '', target: -1 }],
      days: 'TUESDAY,THURSDAY', specificDates: '2026-12-13', specificDatesRepeat: 'MONTHLY',
      reminderMinutes: 1290, endTimeMinutes: -1, preReminderMinutes: 10,
      sortOrder: 4, createdAt: dt(60).valueOf(),
      allowMultipleSessions: false, alsoOccasional: true,
      showCalendarStreak: false, showChallengeStreak: true, showCounter: true,
    },
  ];

  const subtasks = [
    { id: 100, hobbyId: 3, name: 'Fajr', position: 0 },
    { id: 101, hobbyId: 3, name: 'Dhuhr', position: 1 },
    { id: 102, hobbyId: 3, name: 'Asr', position: 2 },
    { id: 103, hobbyId: 3, name: 'Maghrib', position: 3 },
    { id: 104, hobbyId: 3, name: 'Isha', position: 4 },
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
    { id: 300, date: today, title: 'Call the bank', hobbyId: -1, timeMinutes: 600, endTimeMinutes: -1, preReminderMinutes: 10, done: false },
    { id: 301, date: today, title: 'Pick up groceries', hobbyId: -1, timeMinutes: 1080, endTimeMinutes: -1, preReminderMinutes: 10, done: true },
    { id: 302, date: addDays(today, 1), title: 'Dentist', hobbyId: -1, timeMinutes: 540, endTimeMinutes: 600, preReminderMinutes: 30, done: false },
  ];

  return {
    schemaVersion: 9,
    updatedAt: Date.now() - 1000 * 60 * 7,
    isMain: true,
    challengeStart: start,
    challengeStartUpdatedAt: dt(38).valueOf(),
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
  };
}

export default buildDemoSnapshot;
