// Settings: account, two independent sync channels (hobbies / management),
// appearance, challenge, per-domain export-import-clear, and a guarded
// "clear everything" dialog that offers exports first.

import { h, dialog, toast, requestRender } from '../dom.js';
import { fullDateLabel, dateTimeLabel, relativeTime, challengeDayNumber, todayKey } from '../dates.js';
import { globalDayStreak } from '../logic.js';
import { openDualDatePicker } from '../date-picker.js';
import {
  HIJRI_MONTHS, hijriDateFor, hijriFromKey, hijriMonthName, hijriMonthStartKey,
  hijriResetMonth, hijriSetDate, jdnFromKey, keyFromJdn, todayHijriLabel,
} from '../hijri.js';
import {
  BACKUP_REASONS, DOMAINS, serializeHobbySnapshot, serializeManagementSnapshot,
} from '../snapshot.js';
import { header, syncPillSlot } from '../components.js';
import { domainPill } from '../shell.js';
import {
  backfillCompletionSnapshots,
  beginDestructiveWrite, cancelDestructiveWrite, clearHobbiesData, clearManagementData,
  deleteLocalBackups, flushPublish, importHobbiesData, importManagementData, listLocalBackups,
  hijriAdjustments, localBackupsStatus, resetTracking, setChallengeStart,
  setHijriAdjustments, store,
} from '../store.js';
import {
  backupNow, deleteAttachment, deleteBackups, fetchAttachment, getBackup, isBackupRulesError,
  listBackups, restoreBackup, uploadAttachment, currentAuthUid, canWriteAs,
  ACCOUNT_CHANGED_MESSAGE, isAccountChangedError,
} from '../firebase.js';
import {
  attachmentRefs, base64ToBytes, bytesToBase64, createManagementArchive, looksLikeZipFile,
  readManagementArchive,
} from '../management-zip.js';
import { setThemeMode, themeMode } from '../theme.js';
import { SNAPSHOT_SCHEMA } from '../config.js';

function settingRow({ title, sub, control, emoji, leading = null }) {
  return h('div', { class: 'setting-row' },
    leading ? h('div', { class: 'setting-leading' }, leading) : null,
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

function downloadBlob(name, bytes, type) {
  const blob = new Blob([bytes], { type });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** Self-contained management export: snapshot JSON + the actual attachment bytes. */
async function exportManagementZip() {
  const uid = currentAuthUid() || (store.mode === 'demo' ? 'demo' : null);
  if (!uid) { toast('Sign in to export the files themselves', 'error'); return; }
  if (store.mode === 'live' && store.dataUid !== uid) {
    toast('Your account changed in another tab — reload the page first', 'error');
    return;
  }
  const snapshot = serializeManagementSnapshot(store.db);
  const refs = attachmentRefs(snapshot);
  const files = [];
  let skipped = 0;
  for (const ref of refs) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const doc = await fetchAttachment(uid, ref.id);
      const bytes = doc?.data ? base64ToBytes(doc.data) : null;
      if (!bytes || !bytes.length) { skipped += 1; continue; }
      files.push({ id: ref.id, bytes });
    } catch {
      skipped += 1;
    }
  }
  try {
    const archive = createManagementArchive(snapshot, files);
    downloadBlob(`90d-management-${todayKey()}-with-files.zip`, archive.bytes, 'application/zip');
    toast(skipped
      ? `Management ZIP downloaded — ${archive.included} file(s) included, ${skipped} unavailable`
      : `Management ZIP downloaded with ${archive.included} file(s)`);
  } catch (err) {
    toast(err?.message || 'Could not build the ZIP export', 'error');
  }
}

/** Import a self-contained management ZIP: upload its files, then replace the domain. */
async function importManagementZip(file) {
  let parsed;
  try {
    parsed = await readManagementArchive(await file.arrayBuffer());
  } catch (err) {
    toast(err?.message || 'Could not read that ZIP file', 'error');
    return;
  }
  const count = parsed.attachments.length;
  const missing = parsed.missing.length;
  confirm({
    title: 'Import management ZIP?',
    body: h('div', null,
      h('p', { style: { margin: '0 0 8px' }, text: `This replaces the current management domain with the ZIP contents (${parsed.snapshot.tickets.length} tickets, ${count} attached file${count === 1 ? '' : 's'}). The hobbies domain is untouched. This cannot be undone.` }),
      missing ? h('p', { class: 'small muted', style: { margin: 0 }, text: `${missing} referenced file${missing === 1 ? ' is' : 's are'} missing from the archive; those attachments will not be usable.` }) : null),
    label: 'Import',
    onConfirm: async () => {
      const uid = currentAuthUid() || (store.mode === 'demo' ? 'demo' : null);
      if (!uid) { toast('Sign in first', 'error'); return false; }
      if (store.mode === 'live' && (!backupsLive() || store.dataUid !== uid)) {
        backupBlockedToast();
        return false;
      }
      const uploaded = [];
      try {
        for (const attachment of parsed.attachments) {
          // eslint-disable-next-line no-await-in-loop
          await uploadAttachment(uid, {
            id: attachment.id,
            ticketId: attachment.ticketId,
            name: attachment.name,
            mime: attachment.mime,
            size: attachment.bytes.length,
            data: bytesToBase64(attachment.bytes),
            createdAt: Date.now(),
          });
          uploaded.push(attachment.id);
        }
      } catch (err) {
        for (const id of uploaded) {
          try {
            // eslint-disable-next-line no-await-in-loop
            await deleteAttachment(uid, id);
          } catch { /* best effort */ }
        }
        toast(isAccountChangedError(err) ? ACCOUNT_CHANGED_MESSAGE : `Could not upload the files: ${err?.message || err}`, 'error');
        return false; // keep the dialog open
      }
      // Returns false when the account changed while the files were uploading.
      return applyExplicitReplacement(DOMAINS.MANAGEMENT, () => importManagementData(parsed.snapshot), `Management data imported with ${count} file${count === 1 ? '' : 's'}`);
    },
  });
}

function exportHobbies() {
  download(`90d-hobbies-${todayKey()}.json`, JSON.stringify(serializeHobbySnapshot(store.db), null, 2));
  toast('Hobbies backup downloaded');
}

function exportManagement() {
  download(`90d-management-${todayKey()}.json`, JSON.stringify(serializeManagementSnapshot(store.db), null, 2));
  toast('Management backup downloaded');
}

/** Import one domain from a JSON file (or a self-contained ZIP for management). */
function importDomain(domain, label) {
  const accept = domain === DOMAINS.MANAGEMENT
    ? 'application/json,application/zip,.json,.zip'
    : 'application/json,.json';
  const input = h('input', { type: 'file', accept, style: { display: 'none' } });
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.remove();
    if (!file) return;
    if (domain === DOMAINS.MANAGEMENT) {
      try {
        if (await looksLikeZipFile(file)) {
          await importManagementZip(file);
          return;
        }
      } catch {
        /* not a ZIP after all: fall through to the JSON parser */
      }
    }
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      const expected = domain === DOMAINS.HOBBY ? 'hobbies' : 'projects';
      if (!data || !Array.isArray(data[expected])) throw new Error(`Not a 90d ${label} backup file`);
      confirm({
        title: `Import ${label} data?`,
        body: 'Your current cloud data of this domain is replaced by the backup contents. The other domain is untouched. This cannot be undone.',
        label: 'Import',
        onConfirm: () => applyExplicitReplacement(domain, () => {
          if (domain === DOMAINS.HOBBY) importHobbiesData(data);
          else importManagementData(data);
        }, `${label} data imported`),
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
      ? 'Deletes all hobbies, logs, ratings, tasks and comments. Projects and notes are NOT touched. A cloud backup of the current data is created first and the local copy is kept for 14 days.'
      : 'Deletes all projects, tickets, notes and checklist rows. Hobby data is NOT touched. A cloud backup of the current data is created first and the local copy is kept for 14 days.',
    label: 'Clear',
    onConfirm: async () => {
      const backedUp = await createSafetyBackup(domain);
      if (!backedUp) return false; // keep the dialog open
      return applyExplicitReplacement(domain, () => {
        if (isHobby) clearHobbiesData();
        else clearManagementData();
      }, isHobby ? 'Hobbies data cleared' : 'Management data cleared');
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

// ------------------------------------------------------------------ backups
//
// Versioned Firestore backups (docs/SYNC_V2.md "Backups"): the manifest is the
// retention index, every entry is a full previous-remote snapshot. Backups are
// read lazily with a short cache because Settings re-renders on every store
// emit; explicit actions force a reload.

const BACKUP_CACHE_TTL_MS = 15000;
const BACKUP_LIST_PREVIEW = 6;

const REASON_LABELS = {
  [BACKUP_REASONS.PRE_SYNC]: 'Automatic pre-sync',
  [BACKUP_REASONS.GUARD_BLOCK]: 'Safety guard',
  [BACKUP_REASONS.MANUAL]: 'Manual',
  [BACKUP_REASONS.PRE_RESTORE]: 'Before restore',
  [BACKUP_REASONS.PRE_IMPORT]: 'Before import',
};

// Local-backup reasons (IndexedDB, see store.js).
const LOCAL_REASON_LABELS = {
  pre_adopt: 'Before remote adopt',
  pre_import: 'Before import',
  pre_clear: 'Before clear',
};

const backupPanels = {
  [DOMAINS.HOBBY]: {
    at: 0, loading: false, error: null, cloudUnavailable: null, manifest: null, docs: {},
    local: null, localStatus: null, expanded: false,
    // v14: multi-select deletion state (ids) for the cloud and local lists.
    cloudSel: new Set(), localSel: new Set(),
  },
  [DOMAINS.MANAGEMENT]: {
    at: 0, loading: false, error: null, cloudUnavailable: null, manifest: null, docs: {},
    local: null, localStatus: null, expanded: false,
    cloudSel: new Set(), localSel: new Set(),
  },
};

function domainLabel(domain) {
  return domain === DOMAINS.HOBBY ? 'hobbies' : 'management';
}

// V16 §4.3/R4: cloud backup actions are only live while the loaded data
// (`store.dataUid`) still belongs to the actual Firebase auth account and the
// cached store user. A stale/frozen tab disables them instead of writing to the
// wrong (or previous) account.
function backupsLive() {
  return store.mode === 'live' && Boolean(store.dataUid) && canWriteAs(store.dataUid);
}

function backupUid() {
  return backupsLive() ? store.dataUid : '';
}

/** Toast for a cloud backup action attempted from a stale/frozen tab. */
function backupBlockedToast() {
  toast(store.mode === 'live' ? ACCOUNT_CHANGED_MESSAGE : 'Sign in to create cloud backups.', 'error');
}

function reasonLabel(reason, local = false) {
  const labels = local ? LOCAL_REASON_LABELS : REASON_LABELS;
  return labels[reason] || (reason ? String(reason).replaceAll('_', ' ') : 'Backup');
}

function formatBytes(bytes) {
  const size = Number(bytes) || 0;
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(2)} MB`;
}

function backupWhen(ms) {
  if (!ms) return 'unknown time';
  return `${relativeTime(ms)} · ${dateTimeLabel(ms)}`;
}

function loadBackupsSoon(domain) {
  queueMicrotask(() => { loadBackups(domain); });
}

async function loadBackups(domain, { force = false } = {}) {
  const panel = backupPanels[domain];
  if (!panel || panel.loading) return;
  if (!force && panel.at && Date.now() - panel.at < BACKUP_CACHE_TTL_MS) return;
  panel.loading = true;
  requestRender();
  try {
    if (backupsLive()) {
      try {
        panel.manifest = await listBackups(backupUid(), domain);
        panel.error = null;
        panel.cloudUnavailable = null;
      } catch (err) {
        panel.manifest = null;
        if (isBackupRulesError(err)) {
          // Rollout fallback: sync keeps working without cloud backups until the
          // new Firestore rules are published. Non-blocking warning, not an error.
          panel.cloudUnavailable = err.message;
          panel.error = null;
        } else {
          panel.cloudUnavailable = null;
          panel.error = err?.message || String(err);
        }
      }
      panel.docs = {};
      const preview = (panel.manifest?.entries || []).slice(0, BACKUP_LIST_PREVIEW);
      await Promise.all(preview.map(async (entry) => {
        try {
          const backup = await getBackup(backupUid(), domain, entry.id);
          panel.docs[entry.id] = backup
            ? { schemaVersion: Number(backup.schemaVersion) || 0 }
            : null; // pruned by another client: show it, but mark missing
        } catch {
          panel.docs[entry.id] = null;
        }
      }));
    } else {
      panel.manifest = null;
      panel.docs = {};
      panel.error = null;
      panel.cloudUnavailable = null;
    }
    panel.local = await listLocalBackups(domain);
    panel.localStatus = localBackupsStatus();
  } finally {
    panel.loading = false;
    panel.at = Date.now();
    requestRender();
  }
}

function backupPanelSub(domain) {
  const panel = backupPanels[domain];
  if (!backupsLive()) {
    return store.mode === 'live'
      ? ACCOUNT_CHANGED_MESSAGE
      : 'Sign in to manage versioned cloud backups. Local backups are listed below.';
  }
  if (panel.cloudUnavailable) return 'Cloud backups are unavailable until the updated Firestore rules are deployed. Sync still works; local backups below are unaffected.';
  if (panel.loading && !panel.at) return 'Loading backups…';
  if (panel.error) return `Could not read cloud backups: ${panel.error}`;
  const entries = panel.manifest?.entries || [];
  if (!entries.length) return 'No cloud backups yet — one is created automatically before the next cloud write.';
  const latest = entries[0];
  return `${reasonLabel(latest.reason)} · ${backupWhen(latest.createdAt)} · ${formatBytes(latest.bytes)} · ${entries.length} kept`;
}

function backupWarning(domain) {
  const state = store.domains[domain];
  const error = state.publishError || state.syncError;
  if (!error) return null;
  return h('div', { class: 'backup-warning' },
    h('div', { class: 'backup-warning-title', text: 'The last cloud write for this domain did not complete' }),
    h('div', { class: 'backup-warning-body', text: String(error) }),
    h('div', { class: 'backup-warning-hint', text: 'Nothing was changed remotely. Review or restore a backup below; “Backup now” saves the current cloud copy. Explicit imports and clears bypass the guard once after confirmation.' }));
}

/** Non-blocking rollout warning: cloud backups unavailable until rules deploy. */
function backupRulesWarning(domain) {
  const panel = backupPanels[domain];
  if (!panel.cloudUnavailable) return null;
  return h('div', { class: 'backup-rules-warning' },
    h('span', { class: 'backup-rules-icon', text: 'ℹ️' }),
    h('div', { class: 'backup-rules-main' },
      h('div', { class: 'backup-rules-title', text: 'Cloud backups are not available yet' }),
      h('div', { class: 'backup-rules-body', text: panel.cloudUnavailable }),
      h('div', { class: 'backup-rules-hint', text: 'Sync, imports and local device backups keep working. This warning disappears automatically once the rules are deployed.' })));
}

// ------------------------------------------------- v14 multi-select deletion
// The latest backup of each list is never deletable (contract): it powers the
// automatic pre-write backup policy and stays restorable. Checkboxes select the
// older ones; "Select all" selects every deletable id (including rows hidden by
// the collapsed preview) and "Delete selected (n)" confirms before deleting.

function cloudDeletableIds(panel) {
  const entries = panel.manifest?.entries || [];
  return entries.slice(1).map((entry) => entry.id);
}

function localDeletableIds(panel) {
  const records = panel.local || [];
  return records.slice(1).map((record) => record.id);
}

/** Keep only ids that still exist and are deletable (latest always excluded). */
function pruneSelection(domain) {
  const panel = backupPanels[domain];
  const cloud = new Set(cloudDeletableIds(panel));
  for (const id of [...panel.cloudSel]) if (!cloud.has(id)) panel.cloudSel.delete(id);
  const local = new Set(localDeletableIds(panel));
  for (const id of [...panel.localSel]) if (!local.has(id)) panel.localSel.delete(id);
}

function selectionBar(domain, kind) {
  const panel = backupPanels[domain];
  const cloud = kind === 'cloud';
  const deletable = cloud ? cloudDeletableIds(panel) : localDeletableIds(panel);
  if (!deletable.length) return null;
  const selected = cloud ? panel.cloudSel : panel.localSel;
  const allSelected = selected.size === deletable.length;
  const allBox = h('input', {
    type: 'checkbox',
    class: `backup-select-all ${kind}-select-all`,
    checked: allSelected,
    'aria-label': `Select all deletable ${cloud ? 'cloud' : 'local'} backups`,
  });
  allBox.indeterminate = selected.size > 0 && !allSelected;
  allBox.addEventListener('change', () => {
    selected.clear();
    if (allBox.checked) deletable.forEach((id) => selected.add(id));
    requestRender();
  });
  return h('div', { class: 'backup-select-bar' },
    h('label', { class: 'row', style: { gap: '8px', cursor: 'pointer' } },
      allBox,
      h('span', { class: 'small', text: cloud ? 'Select all cloud backups' : 'Select all local backups' })),
    h('button', {
      type: 'button',
      class: `btn btn-danger btn-sm backup-delete-selected ${kind}-delete-selected`,
      text: `Delete selected (${selected.size})`,
      disabled: selected.size === 0 || panel.loading,
      onclick: () => confirmDeleteSelected(domain, kind),
    }));
}

function selectionCheckbox(domain, kind, id, latest) {
  const panel = backupPanels[domain];
  const selected = kind === 'cloud' ? panel.cloudSel : panel.localSel;
  const box = h('input', {
    type: 'checkbox',
    class: `backup-row-checkbox ${kind}-row-checkbox`,
    'data-backup-id': id,
    checked: !latest && selected.has(id),
    disabled: latest,
    title: latest ? 'The latest backup is always kept' : 'Select this backup for deletion',
    'aria-label': latest ? 'Latest backup (always kept)' : 'Select backup for deletion',
  });
  box.addEventListener('change', () => {
    if (latest) return;
    if (box.checked) selected.add(id);
    else selected.delete(id);
    requestRender();
  });
  return box;
}

function confirmDeleteSelected(domain, kind) {
  const panel = backupPanels[domain];
  const cloud = kind === 'cloud';
  const selected = cloud ? panel.cloudSel : panel.localSel;
  const ids = [...selected];
  if (!ids.length) return;
  const label = domainLabel(domain);
  const noun = cloud ? 'cloud' : 'local device';
  dialog({
    title: `Delete ${ids.length} ${label} ${noun} backup${ids.length === 1 ? '' : 's'}?`,
    body: h('div', null,
      h('p', { style: { margin: '0 0 8px' }, text: `This permanently deletes ${ids.length} ${noun} backup${ids.length === 1 ? '' : 's'} of the ${label} data.` }),
      h('p', { class: 'small muted', style: { margin: 0 }, text: 'Deletion cannot be undone. The latest backup of each kind is always kept and stays restorable; current data is not affected.' })),
    actions: [
      { label: 'Cancel', kind: 'ghost' },
      {
        label: `Delete ${ids.length}`,
        kind: 'danger',
        onClick: async () => {
          // Cloud deletion is a direct write: refuse when the account changed.
          if (cloud && !backupsLive()) {
            backupBlockedToast();
            selected.clear();
            requestRender();
            return;
          }
          try {
            const result = cloud
              ? await deleteBackups(backupUid(), domain, ids)
              : await deleteLocalBackups(domain, ids);
            const deleted = result?.deleted?.length || 0;
            toast(`${deleted} ${noun} backup${deleted === 1 ? '' : 's'} deleted${result?.skipped?.length ? ' · latest kept' : ''}`);
          } catch (err) {
            toast(err?.message || 'Could not delete the backups', 'error');
          }
          selected.clear();
          await loadBackups(domain, { force: true });
          requestRender();
        },
      },
    ],
  });
}

function backupButtons(domain, entry) {
  return h('div', { class: 'row backup-actions', style: { gap: '6px' } },
    h('button', {
      class: 'btn btn-outline btn-sm',
      text: 'Restore',
      onclick: () => confirmRestoreRemote(domain, entry),
    }),
    h('button', {
      class: 'btn btn-ghost btn-sm',
      text: 'Download',
      onclick: () => downloadRemoteBackup(domain, entry),
    }));
}

function remoteBackupRows(domain) {
  const panel = backupPanels[domain];
  if (!backupsLive()) return [];
  const entries = panel.manifest?.entries || [];
  if (!entries.length) return [];
  const shown = panel.expanded ? entries : entries.slice(0, BACKUP_LIST_PREVIEW);
  const bar = selectionBar(domain, 'cloud');
  const rows = shown.map((entry, index) => {
    const meta = panel.docs[entry.id];
    const schema = meta && meta.schemaVersion ? `v${meta.schemaVersion} · ` : '';
    const missing = meta === null ? ' · no longer on the server' : '';
    const latest = index === 0;
    return settingRow({
      emoji: '🧾',
      title: `${reasonLabel(entry.reason)} backup${latest ? ' · latest' : ''}`,
      sub: `${backupWhen(entry.createdAt)} · ${schema}${formatBytes(entry.bytes)} · ${entry.id}${missing}`,
      leading: selectionCheckbox(domain, 'cloud', entry.id, latest),
      control: backupButtons(domain, entry),
    });
  });
  return bar ? [bar, ...rows] : rows;
}

function localBackupRows(domain) {
  const panel = backupPanels[domain];
  const status = panel.localStatus;
  if (status && !status.available) {
    return [settingRow({ emoji: '⚠️', title: 'Local device backups unavailable', sub: status.reason })];
  }
  const records = panel.local || [];
  if (!records.length) {
    return [settingRow({
      emoji: '💾',
      title: 'Local device backups',
      sub: panel.loading && !panel.at
        ? 'Loading…'
        : 'None yet — one is saved on this device before a remote snapshot replaces local data or before an import/clear.',
    })];
  }
  const shown = panel.expanded ? records : records.slice(0, BACKUP_LIST_PREVIEW);
  const rows = shown.map((record, index) => {
    const latest = index === 0;
    return settingRow({
      emoji: '💾',
      title: `Local backup · ${reasonLabel(record.reason, true)}${latest ? ' · latest' : ''}`,
      sub: `${backupWhen(record.createdAt)} · ${record.schemaVersion ? `v${record.schemaVersion} · ` : ''}${formatBytes(record.bytes)} · saved on this device`,
      leading: selectionCheckbox(domain, 'local', record.id, latest),
      control: h('div', { class: 'row backup-actions', style: { gap: '6px' } },
        h('button', {
          class: 'btn btn-outline btn-sm',
          text: 'Restore',
          onclick: () => confirmRestoreLocal(domain, record),
        }),
        h('button', {
          class: 'btn btn-ghost btn-sm',
          text: 'Download',
          onclick: () => downloadLocalBackup(domain, record),
        })),
    });
  });
  const bar = selectionBar(domain, 'local');
  return bar ? [bar, ...rows] : rows;
}

function totalBackups(panel) {
  return (backupsLive() ? (panel.manifest?.entries || []).length : 0) + (panel.local || []).length;
}

function hiddenBackups(panel) {
  const remote = backupsLive() ? (panel.manifest?.entries || []).length : 0;
  const local = (panel.local || []).length;
  const shown = BACKUP_LIST_PREVIEW;
  return Math.max(0, remote - shown) + Math.max(0, local - shown);
}

function backupGroup(domain) {
  const panel = backupPanels[domain];
  if (!panel.at && !panel.loading) loadBackupsSoon(domain);
  pruneSelection(domain);
  const label = domainLabel(domain);
  const rows = [];
  const rulesWarning = backupRulesWarning(domain);
  if (rulesWarning) rows.push(rulesWarning);
  const warning = backupWarning(domain);
  if (warning) rows.push(warning);
  rows.push(settingRow({
    emoji: '🛟',
    title: `Backups · ${label}`,
    sub: backupPanelSub(domain),
    control: h('button', {
      class: 'btn btn-primary btn-sm',
      text: 'Backup now',
      disabled: !backupsLive() || panel.loading,
      onclick: () => backupNowAction(domain),
    }),
  }));
  rows.push(...remoteBackupRows(domain));
  rows.push(...localBackupRows(domain));
  if (hiddenBackups(panel) > 0 || (panel.expanded && totalBackups(panel) > BACKUP_LIST_PREVIEW)) {
    rows.push(h('div', { class: 'backup-show-all' },
      h('button', {
        class: 'btn btn-ghost btn-sm',
        text: panel.expanded ? 'Show fewer backups' : `Show all ${totalBackups(panel)} backups`,
        onclick: () => { panel.expanded = !panel.expanded; requestRender(); },
      })));
  }
  return group(rows);
}

// --------------------------------------------------------- backup actions

/** Safety backup of the current cloud copy before a clear; false aborts it. */
async function createSafetyBackup(domain) {
  if (store.mode !== 'live') return true; // demo: nothing cloud-side to protect
  if (!backupsLive()) {
    // V16: the account changed in another tab — abort the clear/import instead
    // of replacing local data that can no longer be published to the cloud.
    backupBlockedToast();
    return false;
  }
  try {
    await backupNow(backupUid(), domain, BACKUP_REASONS.MANUAL);
    return true;
  } catch (err) {
    const message = err?.message || String(err);
    if (/Nothing to back up/.test(message)) return true; // domain empty: nothing to lose
    toast(`Could not create a safety backup first: ${message}`, 'error');
    return false;
  }
}

/**
 * Explicit destructive replacement (import / clear / local restore): mark the
 * next publish as an allowed destructive write, apply the change locally and
 * flush immediately, then clear the one-shot bypass whatever happened.
 */
async function applyExplicitReplacement(domain, applyFn, successMessage) {
  // V16: an import/clear/local-restore replaces loaded data and publishes it;
  // refuse when the tab is no longer the active account for that data.
  if (store.mode === 'live' && !backupsLive()) {
    backupBlockedToast();
    return false;
  }
  beginDestructiveWrite(domain, { reason: BACKUP_REASONS.PRE_IMPORT, forceBackup: true });
  try {
    applyFn();
    // V17 §2.1 #7: an explicit hobbies import / local-backup restore freezes
    // legacy completed reviews at the current live percentage before the
    // pending publish below. (The in-memory demo *seed* is loaded directly by
    // main.js loadDemo() and never passes through here, so demo stays on the
    // V14 live-glow behaviour until the user explicitly imports/restores.)
    if (domain === DOMAINS.HOBBY) backfillCompletionSnapshots();
    await flushPublish();
  } finally {
    if (store.domains[domain].destructive) cancelDestructiveWrite(domain);
  }
  const error = store.domains[domain].publishError;
  if (error) toast(error, 'error');
  else toast(successMessage);
  await loadBackups(domain, { force: true });
  return true;
}

async function backupNowAction(domain) {
  if (!backupsLive()) {
    backupBlockedToast();
    return;
  }
  const label = domainLabel(domain);
  try {
    const result = await backupNow(backupUid(), domain, BACKUP_REASONS.MANUAL);
    if (result.skipped) toast(`No changes since the last ${label} backup — nothing to duplicate.`);
    else toast(`${label} backup created`);
  } catch (err) {
    toast(err?.message || 'Backup failed', 'error');
  }
  await loadBackups(domain, { force: true });
}

function confirmRestoreRemote(domain, entry) {
  const label = domainLabel(domain);
  dialog({
    title: `Restore ${label} backup?`,
    body: h('div', null,
      h('p', { style: { margin: '0 0 8px' }, text: `The ${label} data in the cloud and on every device is replaced with this backup (${backupWhen(entry.createdAt)}, ${formatBytes(entry.bytes)}).` }),
      h('p', { class: 'small muted', style: { margin: '0 0 8px' }, text: 'A safety backup of the current cloud data is created first (pre_restore). The other domain is untouched.' }),
      h('p', { class: 'small muted', style: { margin: 0 }, text: 'Restore is an explicit action, so the sync safety guard does not block it.' })),
    actions: [
      { label: 'Cancel', kind: 'ghost' },
      {
        label: 'Restore',
        kind: 'danger',
        onClick: async () => {
          // V16 R4: restoring writes the live doc directly — only for the
          // account that still owns the loaded data.
          if (!backupsLive()) {
            backupBlockedToast();
            return;
          }
          try {
            const result = await restoreBackup(backupUid(), domain, entry.id);
            // Re-check before adopting the restored snapshot locally.
            if (!backupsLive() || store.dataUid !== backupUid()) {
              backupBlockedToast();
              return;
            }
            store.pullOnly(domain, result.snapshot);
            // V17 §2.1 #7: a restored backup may predate completedPct — freeze
            // its legacy completed reviews once and let the store publish them.
            if (domain === DOMAINS.HOBBY) backfillCompletionSnapshots();
            toast(`${label} restored from backup`);
            await loadBackups(domain, { force: true });
          } catch (err) {
            toast(err?.message || 'Restore failed', 'error');
          }
        },
      },
    ],
  });
}

async function downloadRemoteBackup(domain, entry) {
  if (!backupsLive()) {
    backupBlockedToast();
    return;
  }
  try {
    const backup = await getBackup(backupUid(), domain, entry.id);
    if (!backup || !backup.snapshot) {
      toast('That backup no longer exists on the server (it may have been pruned).', 'error');
      await loadBackups(domain, { force: true });
      return;
    }
    download(`90d-${domainLabel(domain)}-backup-${entry.id}.json`, JSON.stringify(backup.snapshot, null, 2));
    toast('Backup downloaded');
  } catch (err) {
    toast(err?.message || 'Download failed', 'error');
  }
}

function confirmRestoreLocal(domain, record) {
  const label = domainLabel(domain);
  dialog({
    title: `Restore this device's ${label} backup?`,
    body: h('div', null,
      h('p', { style: { margin: '0 0 8px' }, text: `This device's ${label} data is replaced with the local backup from ${backupWhen(record.createdAt)} and synced to the cloud.` }),
      h('p', { class: 'small muted', style: { margin: 0 }, text: 'A fresh local backup and a pre-import cloud backup are created first, so this is reversible.' })),
    actions: [
      { label: 'Cancel', kind: 'ghost' },
      {
        label: 'Restore',
        kind: 'danger',
        onClick: async () => {
          if (!record.wire) {
            toast('That local backup is incomplete.', 'error');
            return;
          }
          await applyExplicitReplacement(domain, () => {
            if (domain === DOMAINS.HOBBY) importHobbiesData(record.wire);
            else importManagementData(record.wire);
          }, `${label} restored from a local backup`);
        },
      },
    ],
  });
}

function downloadLocalBackup(domain, record) {
  download(`90d-${domainLabel(domain)}-local-backup-${record.id}.json`, JSON.stringify(record.wire, null, 2));
  toast('Local backup downloaded');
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
  // v15 §1.7: the challenge start uses the shared dual Gregorian/Hijri picker
  // instead of the browser's Gregorian-only date input.
  const current = store.db.challengeStart || todayKey();
  openDualDatePicker({
    title: 'Challenge start date',
    initialKey: current,
    onPick: (key) => {
      setChallengeStart(key);
      toast('Challenge start updated');
    },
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
      control: h('div', { class: 'row', style: { gap: '6px' } },
        h('button', { class: 'btn btn-ghost btn-sm challenge-set-btn', text: start ? 'Change' : 'Set', onclick: openChallengeDialog }),
        start
          ? h('button', {
            class: 'btn btn-ghost btn-sm challenge-clear-btn',
            text: 'Clear',
            onclick: () => confirm({
              title: 'Clear the challenge start date?',
              body: 'Streaks and the day counter stop being measured until you set a new start date.',
              label: 'Clear',
              onConfirm: () => { setChallengeStart(null); toast('Challenge start cleared'); },
            }),
          })
          : null),
    }),
  ]);
}

// -------------------------------------------------------------- hijri calendar
// v15.2 §1.6: pick a Hijri date and the Gregorian day it fell on. `hijriSetDate`
// runs the bounded backward/forward auto-cascade so every month stays 29–30
// days; the whole map is persisted immediately (synced via the hobbies domain).

const HIJRI_EXPLAINER = 'Pick a Hijri date and the Gregorian day it fell on. '
  + 'Adjusting a month\'s first day shifts that month and the following ones; '
  + 'previous months adjust automatically so every month stays 29–30 days.';

function openHijriDialog() {
  const adjustments = hijriAdjustments();
  const todayHijri = hijriFromKey(todayKey(), adjustments);
  const currentYear = todayHijri.hy || 1448;
  const currentMonth = todayHijri.hm || 1;
  const years = Array.from({ length: 7 }, (_, index) => currentYear - 3 + index);

  // --- Hijri date: Year / Month / Day in one row -------------------------
  const yearSelect = h('select', { class: 'hijri-year', 'aria-label': 'Hijri year' },
    years.map((year) => h('option', { value: String(year), text: String(year) })));
  const monthSelect = h('select', { class: 'hijri-month', 'aria-label': 'Hijri month' },
    HIJRI_MONTHS.map((name, index) => h('option', { value: String(index + 1), text: name })));
  const daySelect = h('select', { class: 'hijri-day', 'aria-label': 'Hijri day' },
    Array.from({ length: 30 }, (_, index) => index + 1)
      .map((day) => h('option', { value: String(day), text: String(day) })));
  yearSelect.value = String(currentYear);
  monthSelect.value = String(currentMonth);
  daySelect.value = '1';

  // --- Gregorian date: the day the chosen Hijri date fell on --------------
  const gregInput = h('input', { type: 'date', class: 'hijri-greg-date', 'aria-label': 'Gregorian date' });
  const previewNode = h('div', { class: 'hijri-preview', 'aria-live': 'polite' });
  const warningNode = h('div', { class: 'hijri-warning small', hidden: true, role: 'status' });

  const selection = () => ({
    year: Number(yearSelect.value),
    month: Number(monthSelect.value),
    day: Number(daySelect.value),
  });

  const setWarning = (message) => {
    warningNode.textContent = message || '';
    warningNode.hidden = !message;
  };

  /** Recompute the live preview + validation for the current selection. */
  const refreshPreview = () => {
    const { year, month, day } = selection();
    const label = `${hijriMonthName(month)} ${year}`;
    const greg = String(gregInput.value || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(greg) || !(day >= 1)) {
      previewNode.textContent = `Pick the Gregorian day for ${day} ${label}.`;
      previewNode.classList.add('invalid');
      setWarning('Pick a valid Hijri date and the Gregorian day it fell on.');
      return;
    }
    // Day 1 of the chosen Hijri month is `greg - (day - 1)`.
    const startKey = keyFromJdn(jdnFromKey(greg) - (day - 1));
    previewNode.textContent = `1 ${label} = ${fullDateLabel(startKey)}, ${startKey.slice(0, 4)}`;
    previewNode.classList.remove('invalid');

    const res = hijriSetDate(adjustments, year, month, day, greg);
    if (!res.ok) {
      setWarning(res.error || 'This adjustment cannot be applied.');
      return;
    }
    // "Far" soft warning: the picked first day is > 2 days from the computed one.
    const computedStart = hijriMonthStartKey(year, month, adjustments);
    const delta = jdnFromKey(startKey) - jdnFromKey(computedStart);
    if (Math.abs(delta) > 2) {
      setWarning(`This moves the start of ${label} ${Math.abs(delta)} day${Math.abs(delta) === 1 ? '' : 's'} ${delta > 0 ? 'later' : 'earlier'} than the computed calendar.`);
    } else {
      setWarning('');
    }
  };

  /** Whenever the Hijri date changes, re-prefill the Gregorian date with its current mapping. */
  const syncGregToHijri = () => {
    const { year, month, day } = selection();
    gregInput.value = hijriDateFor(year, month, day, adjustments);
    refreshPreview();
  };
  yearSelect.addEventListener('change', syncGregToHijri);
  monthSelect.addEventListener('change', syncGregToHijri);
  daySelect.addEventListener('change', syncGregToHijri);
  gregInput.addEventListener('input', refreshPreview);
  gregInput.addEventListener('change', refreshPreview);
  syncGregToHijri();

  const dateCol = (label, control) => h('label', { class: 'hijri-date-col' },
    h('span', { class: 'hijri-sub-label', text: label }), control);

  const overlay = dialog({
    title: 'Adjust Hijri calendar',
    wide: true,
    className: 'hijri-adjust-dialog',
    body: h('div', { class: 'hijri-adjust-body' },
      h('div', { class: 'hijri-adjust-explainer small muted', text: HIJRI_EXPLAINER }),
      h('div', { class: 'field hijri-date-field' },
        h('label', { class: 'hijri-field-label', text: 'Hijri date' }),
        h('div', { class: 'hijri-date-row' },
          dateCol('Year', yearSelect),
          dateCol('Month', monthSelect),
          dateCol('Day', daySelect))),
      h('div', { class: 'field hijri-greg-field' },
        h('label', { text: 'Gregorian date' }), gregInput),
      previewNode,
      warningNode),
    actions: [
      {
        label: 'Reset month',
        kind: 'ghost',
        onClick: () => {
          const { year, month } = selection();
          const res = hijriResetMonth(hijriAdjustments(), year, month);
          if (!res.ok) {
            setWarning(res.error || 'Could not reset this month.');
            return false;
          }
          setHijriAdjustments(res.adjustments);
          toast(`${hijriMonthName(month)} ${year} reset to the computed calendar`);
          return true;
        },
      },
      { label: 'Cancel', kind: 'ghost' },
      {
        label: 'Save',
        kind: 'primary',
        onClick: () => {
          const { year, month, day } = selection();
          const res = hijriSetDate(hijriAdjustments(), year, month, day, gregInput.value);
          if (!res.ok) {
            setWarning(res.error || 'Could not apply this date.');
            return false;
          }
          setHijriAdjustments(res.adjustments);
          toast('Hijri calendar updated');
          return true;
        },
      },
    ],
  });
  // Stable action-button selectors (§1.6). `Cancel` doubles as `hijri-done`:
  // the contract lists that selector for closing the dialog without saving.
  for (const button of overlay.querySelectorAll('.dialog-actions button')) {
    const label = (button.textContent || '').trim();
    if (label === 'Reset month') button.classList.add('hijri-reset-month');
    else if (label === 'Cancel') button.classList.add('hijri-cancel', 'hijri-done');
    else if (label === 'Save') button.classList.add('hijri-save');
  }
}

function calendarGroup() {
  const adjustments = hijriAdjustments();
  const count = adjustments.size;
  const countText = count ? `${count} adjustment${count === 1 ? '' : 's'}` : 'computed calendar';
  return group([
    settingRow({
      emoji: '🌙',
      title: 'Hijri calendar',
      sub: `Today: ${todayHijriLabel(adjustments)} · ${countText}`,
      control: h('button', { class: 'btn btn-ghost btn-sm hijri-adjust-btn', text: 'Adjust', onclick: openHijriDialog }),
    }),
  ]);
}

// ------------------------------------------------------------------------ data

function dataActions(domain, label) {
  const isManagement = domain === DOMAINS.MANAGEMENT;
  const exportControls = [
    h('button', {
      class: 'btn btn-ghost btn-sm',
      text: 'Download JSON',
      onclick: isManagement ? exportManagement : exportHobbies,
    }),
  ];
  if (isManagement) {
    exportControls.push(h('button', {
      class: 'btn btn-outline btn-sm',
      text: 'ZIP + files',
      title: 'Self-contained export: includes the actual images/files, not just their references',
      onclick: exportManagementZip,
    }));
  }
  return [
    settingRow({
      emoji: '📤',
      title: `Export ${label}`,
      sub: isManagement
        ? 'Download the management data as JSON, or a self-contained ZIP that also contains the attachment files.'
        : `Download the ${label} data as JSON (independent from the other domain).`,
      control: h('div', { class: 'row', style: { gap: '6px' } }, exportControls),
    }),
    settingRow({
      emoji: '📥',
      title: `Import ${label}`,
      sub: isManagement
        ? 'Restore a management JSON backup or a self-contained ZIP with its files (replaces only this domain).'
        : `Restore a ${label} JSON backup (replaces only this domain).`,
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
      sub: 'Two independent versioned sync documents (hobbies + management), with versioned backups.',
      control: h('span', { class: 'badge badge-neutral', text: `v${SNAPSHOT_SCHEMA}` }),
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
        onClick: async () => {
          for (const domain of [DOMAINS.HOBBY, DOMAINS.MANAGEMENT]) {
            const backedUp = await createSafetyBackup(domain);
            if (!backedUp) return false; // keep the dialog open
          }
          beginDestructiveWrite(DOMAINS.HOBBY, { reason: BACKUP_REASONS.PRE_IMPORT, forceBackup: false });
          beginDestructiveWrite(DOMAINS.MANAGEMENT, { reason: BACKUP_REASONS.PRE_IMPORT, forceBackup: false });
          clearHobbiesData();
          clearManagementData();
          try {
            await flushPublish();
          } finally {
            if (store.domains[DOMAINS.HOBBY].destructive) cancelDestructiveWrite(DOMAINS.HOBBY);
            if (store.domains[DOMAINS.MANAGEMENT].destructive) cancelDestructiveWrite(DOMAINS.MANAGEMENT);
          }
          const failure = store.domains[DOMAINS.HOBBY].publishError || store.domains[DOMAINS.MANAGEMENT].publishError;
          if (failure) toast(failure, 'error');
          else toast('All data deleted');
          await Promise.all([
            loadBackups(DOMAINS.HOBBY, { force: true }),
            loadBackups(DOMAINS.MANAGEMENT, { force: true }),
          ]);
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
    h('div', { class: 'group-label', text: 'Backups' }),
    backupGroup(DOMAINS.HOBBY),
    backupGroup(DOMAINS.MANAGEMENT),
    themeGroup(),
    challengeGroup(),
    calendarGroup(),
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
