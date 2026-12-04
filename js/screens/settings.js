// Settings: account, sync, appearance, challenge, data export and web info.

import { h, dialog, toast } from '../dom.js';
import { icon } from '../icons.js';
import { dateTimeLabel, relativeTime, challengeDayNumber, todayKey } from '../dates.js';
import { globalDayStreak } from '../logic.js';
import { serializeSnapshot } from '../snapshot.js';
import { header, syncPillSlot } from '../components.js';
import { store } from '../store.js';
import { setThemeMode, themeMode } from '../theme.js';

function switchEl({ checked, onToggle, disabled = false, label = '' }) {
  return h('button', {
    class: `switch ${checked ? 'on' : ''}`,
    role: 'switch',
    'aria-checked': checked ? 'true' : 'false',
    'aria-label': label,
    'aria-disabled': disabled ? 'true' : null,
    onclick: disabled ? null : onToggle,
  });
}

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

function download(name, text) {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function accountGroup() {
  if (store.mode === 'demo') {
    return group([
      settingRow({
        emoji: '🌐',
        title: 'Demo mode',
        sub: 'You are browsing sample data. Sign in with Google to see your real synced data.',
        control: h('button', { class: 'btn btn-ghost btn-sm', text: 'Sign in', onclick: () => { window.location.href = window.location.pathname; } }),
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

function syncGroup() {
  const pending = store.pendingExists;
  const sub = pending
    ? 'Saved to the cloud queue. Open the 90d app on your phone and sync — the phone merges it, then the web view updates.'
    : store.lastRemoteAt
      ? `Last read ${relativeTime(store.lastRemoteAt)} · ${dateTimeLabel(store.remoteUpdatedAt || store.lastRemoteAt)}`
      : 'Waiting for the first sync from your phone.';
  return group([
    settingRow({
      emoji: '☁️',
      title: 'Cloud sync',
      sub,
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
            } catch (err) {
              toast(err?.message || 'Refresh failed', 'error');
            }
          },
        })),
    }),
    settingRow({
      emoji: '📱',
      title: 'Your phone is the source of truth',
      sub: 'On the phone: Settings → “This is the main device” must be on, so pending web changes get merged.',
    }),
  ]);
}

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

function challengeGroup() {
  const db = store.db;
  const start = db.challengeStart;
  const day = start ? challengeDayNumber(start, todayKey()) : 0;
  return group([
    settingRow({
      emoji: '🎯',
      title: 'Challenge start date',
      sub: start ? `${start} · Day ${day} · 🔥 ${globalDayStreak(db)}-day streak` : 'Not set. Set it in the Android app to start the 90-day challenge.',
      control: start ? h('span', { class: 'badge badge-primary', text: 'synced' }) : h('span', { class: 'badge badge-neutral', text: 'not set' }),
    }),
  ]);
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
      control: h('button', {
        class: 'btn btn-ghost btn-sm',
        text: 'Download JSON',
        onclick: () => {
          download(`90d-backup-${todayKey()}.json`, JSON.stringify(snapshot, null, 2));
          toast('Backup downloaded');
        },
      }),
    }),
    settingRow({
      emoji: '🗄️',
      title: 'Schema version',
      sub: 'Versioned sync snapshots keep every schema change backward compatible.',
      control: h('span', { class: 'badge badge-neutral', text: 'v9' }),
    }),
    settingRow({
      emoji: '✏️',
      title: 'Editing & creating hobbies',
      sub: 'Hobby definitions are edited in the Android app. From the web you can log check-ins, quantities, subtasks, sessions, ratings and comments.',
    }),
    settingRow({
      emoji: '🔔',
      title: 'Alarms & notifications',
      sub: 'Reminders and the pinned summary are phone-only.',
    }),
  ]);
}

function aboutGroup() {
  return group([
    settingRow({
      emoji: '🌍',
      title: '90d for the web',
      sub: 'Companion to the Android app. Offline-first phone, cloud-bridged web.',
      control: h('a', { class: 'btn btn-outline btn-sm', href: 'https://github.com/achrafaitibba/90d', target: '_blank', rel: 'noopener', text: 'Source' }),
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
    h('div', { class: 'settings-footer', text: 'Web v2 — same data as your phone. Pending web edits are merged by the Android main device on its next sync.' }),
    h('div', { style: { height: '12px' } }),
  );
  return { node, wide: false };
}
