// Settings: account, two independent sync channels (hobbies / management),
// appearance, challenge, per-domain export-import-clear, and a guarded
// "clear everything" dialog that offers exports first.

import { h, dialog, toast } from '../dom.js';
import { dateTimeLabel, relativeTime, challengeDayNumber, todayKey } from '../dates.js';
import { globalDayStreak } from '../logic.js';
import {
  DOMAINS, serializeHobbySnapshot, serializeManagementSnapshot,
} from '../snapshot.js';
import { header, syncPillSlot } from '../components.js';
import { domainPill } from '../shell.js';
import {
  clearHobbiesData, clearManagementData, importHobbiesData, importManagementData,
  resetTracking, setChallengeStart, store,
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

const group = (rows) => h('div', { class: 'settings-group' }, rows);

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

function exportHobbies() {
  download(`90d-hobbies-${todayKey()}.json`, JSON.stringify(serializeHobbySnapshot(store.db), null, 2));
  toast('Hobbies backup downloaded');
}

function exportManagement() {
  download(`90d-management-${todayKey()}.json`, JSON.stringify(serializeManagementSnapshot(store.db), null, 2));
  toast('Management backup downloaded');
}

/** Import one domain from a JSON file; only that domain is replaced. */
function importDomain(domain, label) {
  const input = h('input', { type: 'file', accept: 'application/json,.json', style: { display: 'none' } });
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.remove();
    if (!file) return;
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      const expected = domain === DOMAINS.HOBBY ? 'hobbies' : 'projects';
      if (!data || !Array.isArray(data[expected])) throw new Error(`Not a 90d ${label} backup file`);
      confirm({
        title: `Import ${label} data?`,
        body: 'Your current cloud data of this domain is replaced by the backup contents. The other domain is untouched. This cannot be undone.',
        label: 'Import',
        onConfirm: () => {
          if (domain === DOMAINS.HOBBY) importHobbiesData(data);
          else importManagementData(data);
          toast(`${label} data imported`);
        },
      });
    } catch (err) {
      toast(err.message || 'Could not read the file', 'error');
    }
  });
  document.body.appendChild(input);
  input.click();
}

function clearDomain(domain) {
  const isHobby = domain === DOMAINS.HOBBY;
  confirm({
    title: isHobby ? 'Clear hobbies data?' : 'Clear management data?',
    body: isHobby
      ? 'Deletes all hobbies, logs, ratings, tasks and comments. Projects and notes are NOT touched.'
      : 'Deletes all projects, tickets, notes and checklist rows. Hobby data is NOT touched.',
    label: 'Clear',
    onConfirm: () => {
      if (isHobby) clearHobbiesData();
      else clearManagementData();
      toast(isHobby ? 'Hobbies data cleared' : 'Management data cleared');
    },
  });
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

function syncSubtitle(domain) {
  if (store.mode === 'demo') return 'Demo mode — nothing is saved.';
  if (!store.online) return 'Offline — edits stay here and sync when you reconnect.';
  const state = store.domains[domain];
  if (state.publishError) return `Last write failed: ${state.publishError}`;
  if (state.publishing) return 'Writing your changes…';
  if (state.dirty) return 'Saving your changes…';
  if (state.lastRemoteAt) return `Last sync ${relativeTime(state.lastRemoteAt)} · ${dateTimeLabel(state.lastRemoteAt)}`;
  return 'Waiting for the first sync.';
}

function syncNow(domain, label) {
  if (store.mode !== 'live') {
    toast('Sign in to sync.');
    return;
  }
  store.publishNow(domain);
  toast(`${label} sync requested`);
}

function pullOnly(domain, label) {
  const fn = domain === DOMAINS.HOBBY ? store.pullHobbies : store.pullManagement;
  if (store.mode !== 'live' || !fn) {
    toast('Sign in to restore from the cloud.');
    return;
  }
  confirm({
    title: `Restore ${label} from the cloud?`,
    body: `This replaces the local ${label} data with the last synced cloud copy. The other domain is untouched. Nothing is uploaded.`,
    label: 'Restore',
    onConfirm: async () => {
      try {
        const done = await fn();
        toast(done ? `${label} restored from the cloud` : 'Nothing synced yet for this domain');
      } catch (err) {
        toast(err?.message || 'Restore failed', 'error');
      }
    },
  });
}

function syncGroup(domain, { title, emoji, description }) {
  const label = domain === DOMAINS.HOBBY ? 'hobbies' : 'management';
  return group([
    settingRow({
      emoji,
      title,
      sub: syncSubtitle(domain),
      control: h('div', { class: 'row', style: { gap: '8px' } }, domainPill(domain),
        h('button', { class: 'btn btn-ghost btn-sm', text: 'Sync now', onclick: () => syncNow(domain, title) })),
    }),
    settingRow({
      emoji: '📥',
      title: `Restore ${label} from cloud`,
      sub: 'Pull only: replace this device’s data with the last synced copy.',
      control: h('button', { class: 'btn btn-outline btn-sm', text: 'Pull only', onclick: () => pullOnly(domain, label) }),
    }),
    settingRow({
      emoji: '⚡',
      title: description.title,
      sub: description.sub,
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

function dataActions(domain, label) {
  return [
    settingRow({
      emoji: '📤',
      title: `Export ${label}`,
      sub: `Download the ${label} data as JSON (independent from the other domain).`,
      control: h('button', {
        class: 'btn btn-ghost btn-sm',
        text: 'Download JSON',
        onclick: domain === DOMAINS.HOBBY ? exportHobbies : exportManagement,
      }),
    }),
    settingRow({
      emoji: '📥',
      title: `Import ${label}`,
      sub: `Restore a ${label} JSON backup (replaces only this domain).`,
      control: h('button', {
        class: 'btn btn-outline btn-sm',
        text: 'Choose file',
        onclick: () => importDomain(domain, label),
      }),
    }),
    settingRow({
      emoji: '🗑️',
      title: `Clear ${label}`,
      sub: domain === DOMAINS.HOBBY
        ? 'Delete all hobbies and their data. Projects and notes stay.'
        : 'Delete all projects, tickets, notes and rows. Hobbies stay.',
      control: h('button', {
        class: 'btn btn-outline btn-sm',
        text: 'Clear',
        onclick: () => clearDomain(domain),
      }),
    }),
  ];
}

function hobbiesDataGroup() {
  return group([
    ...dataActions(DOMAINS.HOBBY, 'hobbies'),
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
      emoji: '🗄️',
      title: 'Schema version',
      sub: 'Two independent versioned sync documents (hobbies + management).',
      control: h('span', { class: 'badge badge-neutral', text: 'v11' }),
    }),
  ]);
}

function managementDataGroup() {
  return group(dataActions(DOMAINS.MANAGEMENT, 'management'));
}

/** Destructive everything dialog: offers exports before deleting both domains. */
function openClearEverythingDialog() {
  dialog({
    title: 'Delete everything?',
    body: h('div', null,
      h('p', { style: { margin: '0 0 10px' }, text: 'This permanently deletes ALL hobbies data and ALL projects/notes data from the cloud and every device. This cannot be undone.' }),
      h('p', { class: 'small muted', style: { margin: '0 0 8px' }, text: 'You can download a backup of each domain first:' }),
      h('div', { class: 'stack', style: { gap: '8px' } },
        h('button', {
          class: 'btn btn-outline btn-sm',
          text: '📤 Export hobbies first',
          onclick: () => { exportHobbies(); return false; }, // keep the dialog open
        }),
        h('button', {
          class: 'btn btn-outline btn-sm',
          text: '📤 Export management first',
          onclick: () => { exportManagement(); return false; },
        }))),
    actions: [
      { label: 'Cancel', kind: 'ghost' },
      {
        label: 'Delete everything',
        kind: 'danger',
        onClick: () => {
          clearHobbiesData();
          clearManagementData();
          toast('All data deleted');
        },
      },
    ],
  });
}

// ----------------------------------------------------------------------- about

function aboutGroup() {
  return group([
    settingRow({
      emoji: '🌍',
      title: '90d for the web · v2',
      sub: 'Companion to the Android app. Two independent sync channels: hobbies and management.',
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
    syncGroup(DOMAINS.HOBBY, {
      title: 'Cloud sync · hobbies',
      emoji: '☁️',
      description: {
        title: 'Hobbies sync channel',
        sub: 'Hobbies, logs, ratings, tasks and the challenge start sync in their own snapshot document.',
      },
    }),
    syncGroup(DOMAINS.MANAGEMENT, {
      title: 'Cloud sync · management',
      emoji: '🗂️',
      description: {
        title: 'Management sync channel',
        sub: 'Projects, tickets, notes and checklist rows sync in a separate document with its own status and restore.',
      },
    }),
    themeGroup(),
    challengeGroup(),
    h('div', { class: 'group-label', text: 'Hobbies data' }),
    hobbiesDataGroup(),
    h('div', { class: 'group-label', text: 'Management data' }),
    managementDataGroup(),
    h('div', { class: 'group-label', text: 'Danger zone' }),
    group([
      settingRow({
        emoji: '🗑️',
        title: 'Clear everything',
        sub: 'Delete all hobbies and all projects/notes data from every device. This cannot be undone.',
        control: h('button', { class: 'btn btn-danger btn-sm', text: 'Clear', onclick: openClearEverythingDialog }),
      }),
    ]),
    aboutGroup(),
    h('div', { class: 'settings-footer', text: 'Web v2 — two independent sync channels. The phone remains the source of truth for records edited on both sides while it was offline.' }),
    h('div', { style: { height: '12px' } }),
  );
  return { node, wide: false };
}
