// Settings: account, cloud sync, appearance, challenge, data management, about.
// Mirrors the Android Settings screen minus device-only rows (alarms, sound,
// volume, updates, main-device flag which no longer exists).

import { h, dialog, toast } from '../dom.js';
import { icon } from '../icons.js';
import { dateTimeLabel, relativeTime, challengeDayNumber, todayKey } from '../dates.js';
import { globalDayStreak } from '../logic.js';
import { serializeSnapshot } from '../snapshot.js';
import { header, syncPillSlot } from '../components.js';
import {
  clearAllData, importSnapshotData, resetTracking, setChallengeStart, store,
} from '../store.js';
import { setThemeMode, themeMode } from '../theme.js';

function settingRow({ title, sub, control, emoji }) {
  return h('div', { class: 'setting-row' },
    h('div', { class: 'setting-main' },
      h('div', { class: 'setting-title', text: emoji ? `${emoji} ${title}` : title }),
      sub ? h('div', { class: 'setting-sub', text: sub }) : null),
    control ? h('div', { class: 'setting-control' }, control) : null,
  );
}

function group(rows) {
  return h('div', { class: 'settings-group' }, rows);
}

function confirm({ title, body, label, danger = true, onConfirm }) {
  dialog({
    title,
    body,
    actions: [
      { label: 'Cancel', kind: 'ghost' },
      { label, kind: danger ? 'danger' : 'primary', onClick: onConfirm },
    ],
  });
}

function download(name, text) {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// ------------------------------------------------------------------- account

function confirmSignOut() {
  dialog({
    title: 'Sign out?',
    body: 'Your data stays in the cloud. You will need to sign in with Google again to view it.',
    actions: [
      { label: 'Cancel', kind: 'ghost' },
      { label: 'Sign out', kind: 'danger', onClick: () => store.signOut() },
    ],
  });
}

function accountGroup() {
  if (store.mode === 'demo') {
    return group([
      settingRow({
        emoji: '🌐',
        title: 'Demo mode',
        sub: 'You are browsing sample data. Sign in with Google to see your real synced data.',
        control: h('button', {
          class: 'btn btn-ghost btn-sm',
          text: 'Sign in',
          onclick: () => { window.location.href = window.location.pathname; },
        }),
      }),
    ]);
  }
  const user = store.user;
  const initial = (user?.displayName || user?.email || '?').trim().charAt(0).toUpperCase();
  const avatarNode = user?.photoURL
    ? h('span', { class: 'rail-avatar', style: { width: '38px', height: '38px', flexBasis: '38px' } }, h('img', { src: user.photoURL, alt: '', referrerpolicy: 'no-referrer' }))
    : h('span', { class: 'rail-avatar', style: { width: '38px', height: '38px', flexBasis: '38px' }, text: initial });
  return group([
    settingRow({
      emoji: '👤',
      title: user?.displayName || 'Signed in',
      sub: user?.email || 'Google account',
      control: h('div', { class: 'row', style: { gap: '8px' } },
        avatarNode,
        h('button', { class: 'btn btn-outline btn-sm', text: 'Sign out', onclick: confirmSignOut })),
    }),
    settingRow({
      emoji: '🔒',
      title: 'Private by design',
      sub: 'Only this Google account can read or write your data (Firestore rules).',
    }),
  ]);
}

// ---------------------------------------------------------------------- sync

function syncSubtitle() {
  if (store.mode === 'demo') return 'Demo mode — nothing is saved.';
  if (!store.online) return 'Offline — edits stay here and sync when you reconnect.';
  if (store.publishError) return `Last write failed: ${store.publishError}`;
  if (store.publishing) return 'Writing your changes…';
  if (store.dirty) return 'Saving your changes…';
  if (store.lastRemoteAt) return `Last sync ${relativeTime(store.lastRemoteAt)} · ${dateTimeLabel(store.lastRemoteAt)}`;
  return 'Waiting for the first sync from your phone.';
}

function syncGroup() {
  return group([
    settingRow({
      emoji: '☁️',
      title: 'Cloud sync',
      sub: syncSubtitle(),
      control: h('div', { class: 'row', style: { gap: '8px' } }, syncPillSlot(),
        h('button', {
          class: 'btn btn-ghost btn-sm',
          text: 'Refresh',
          onclick: async () => {
            if (store.mode !== 'live' || !store.refreshRemote) {
              toast('Sign in to refresh from the cloud.');
              return;
            }
            try {
              await store.refreshRemote();
              toast('Refreshed from the cloud');
            } catch (err) {
              toast(err?.message || 'Refresh failed', 'error');
            }
          },
        })),
    }),
    settingRow({
      emoji: '⚡',
      title: 'Instant, two-way',
      sub: 'Edits are written to the cloud immediately. The phone pulls them when you open the app, on resume, and every 15 minutes.',
    }),
    settingRow({
      emoji: '📲',
      title: 'Requires Android app 2.0.52 or newer',
      sub: 'The new sync format needs the V2 app update. Until the phone installs it, web edits can be overwritten by the old single-device sync.',
    }),
  ]);
}

// ------------------------------------------------------------------ appearance

function themeGroup() {
  const mode = themeMode();
  const chip = (value, label) => h('button', {
    class: `theme-chip ${mode === value ? 'active' : ''}`,
    text: label,
    onclick: () => { setThemeMode(value); window.dispatchEvent(new CustomEvent('90d:refresh')); },
  });
  return group([
    settingRow({
      emoji: '🎨',
      title: 'Theme',
      sub: 'Dark matches the Android app’s default.',
      control: h('div', { class: 'theme-chips' }, chip('system', 'System'), chip('light', 'Light'), chip('dark', 'Dark')),
    }),
  ]);
}

// ------------------------------------------------------------------- challenge

function openChallengeDialog() {
  const current = store.db.challengeStart || '';
  const input = h('input', { type: 'date', value: current, style: { width: '100%' } });
  dialog({
    title: 'Challenge start date',
    body: h('div', null,
      h('div', { class: 'field' }, h('label', { text: 'Start date' }), input),
      h('div', { class: 'help small muted', text: 'Day 1 is the start date. Streaks and the day counter are measured from it.' })),
    actions: [
      current ? {
        label: 'Remove date',
        kind: 'ghost',
        onClick: () => { setChallengeStart(null); toast('Challenge start cleared'); },
      } : null,
      { label: 'Cancel', kind: 'ghost' },
      {
        label: 'Save',
        kind: 'primary',
        onClick: () => {
          if (!input.value) { toast('Pick a date'); return false; }
          setChallengeStart(input.value);
          toast('Challenge start updated');
        },
      },
    ].filter(Boolean),
  });
}

function challengeGroup() {
  const db = store.db;
  const start = db.challengeStart;
  const day = start ? challengeDayNumber(start, todayKey()) : 0;
  return group([
    settingRow({
      emoji: '🎯',
      title: 'Challenge start date',
      sub: start ? `${start} · Day ${day} of 90 · 🔥 ${globalDayStreak(db)}-day streak` : 'Not set — press Set to start the challenge.',
      control: h('button', { class: 'btn btn-ghost btn-sm', text: start ? 'Change' : 'Set', onclick: openChallengeDialog }),
    }),
  ]);
}

// ------------------------------------------------------------------------ data

function exportData() {
  const snapshot = serializeSnapshot(store.db);
  download(`90d-backup-${todayKey()}.json`, JSON.stringify(snapshot, null, 2));
  toast('Backup downloaded');
}

function importData() {
  const input = h('input', { type: 'file', accept: 'application/json,.json', style: { display: 'none' } });
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.remove();
    if (!file) return;
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      if (!data || !Array.isArray(data.hobbies)) throw new Error('Not a 90d backup file');
      confirm({
        title: 'Import this backup?',
        body: 'Your current cloud data is replaced by the backup contents. This cannot be undone.',
        label: 'Import',
        onConfirm: () => {
          importSnapshotData(data);
          toast('Backup imported');
        },
      });
    } catch (err) {
      toast(err.message || 'Could not read the file', 'error');
    }
  });
  document.body.appendChild(input);
  input.click();
}

function dataGroup() {
  const db = store.db;
  const snapshot = serializeSnapshot(db);
  const bytes = new Blob([JSON.stringify(snapshot)]).size;
  return group([
    settingRow({
      emoji: '📤',
      title: 'Export data',
      sub: `${db.hobbies.length} hobbies · ${db.logs.length} logs · ${db.reviews.size} day reviews · ~${Math.max(1, Math.round(bytes / 1024))} KB`,
      control: h('button', { class: 'btn btn-ghost btn-sm', text: 'Download JSON', onclick: exportData }),
    }),
    settingRow({
      emoji: '📥',
      title: 'Import data',
      sub: 'Restore a previous JSON backup (replaces the current data).',
      control: h('button', { class: 'btn btn-outline btn-sm', text: 'Choose file', onclick: importData }),
    }),
    settingRow({
      emoji: '♻️',
      title: 'Reset tracking',
      sub: 'Keep hobbies, clear logs / streaks / ratings / comments.',
      control: h('button', {
        class: 'btn btn-outline btn-sm',
        text: 'Reset',
        onclick: () => confirm({
          title: 'Reset tracking?',
          body: 'This clears all logs, streaks, ratings and comments but keeps your hobbies.',
          label: 'Reset',
          onConfirm: () => { resetTracking(); toast('Tracking reset'); },
        }),
      }),
    }),
    settingRow({
      emoji: '🗑️',
      title: 'Clear everything',
      sub: 'Delete all hobbies and their data. This cannot be undone.',
      control: h('button', {
        class: 'btn btn-danger btn-sm',
        text: 'Clear',
        onclick: () => confirm({
          title: 'Delete everything?',
          body: 'This permanently deletes all hobbies and their history from the cloud and every device.',
          label: 'Delete all',
          onConfirm: () => { clearAllData(); toast('All data deleted'); },
        }),
      }),
    }),
    settingRow({
      emoji: '🗄️',
      title: 'Schema version',
      sub: 'Versioned sync snapshots keep every schema change backward compatible.',
      control: h('span', { class: 'badge badge-neutral', text: 'v9' }),
    }),
  ]);
}

// ----------------------------------------------------------------------- about

function aboutGroup() {
  return group([
    settingRow({
      emoji: '🌍',
      title: '90d for the web · v2',
      sub: 'Companion to the Android app. Instant two-way sync through the same Firestore snapshot.',
      control: h('a', { class: 'btn btn-outline btn-sm', href: 'https://github.com/achrafaitibba/90d', target: '_blank', rel: 'noopener', text: 'Source' }),
    }),
    settingRow({
      emoji: '📱',
      title: 'Phone-only features',
      sub: 'Alarms, ringtones and notifications stay on the Android app.',
    }),
  ]);
}

export function settingsScreen() {
  const node = h('div', null,
    header({ eyebrow: 'Settings', title: 'Preferences' }),
    accountGroup(),
    syncGroup(),
    themeGroup(),
    challengeGroup(),
    dataGroup(),
    aboutGroup(),
    h('div', { class: 'settings-footer', text: 'Web v2 — instant two-way sync. The phone remains the source of truth when a record was edited on both sides while it was offline.' }),
    h('div', { style: { height: '12px' } }),
  );
  return { node, wide: false };
}
