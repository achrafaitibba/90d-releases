# 90d web (V2)

The web companion for the 90d Android app, served at
**https://90d.achrafaitibba.com** from GitHub Pages.

Same product, same data, same visual identity (identical colour tokens, type
scale, radii and copy). Responsive: left rail on desktop, bottom bar on mobile,
two-column calendar, PWA/offline shell.

## Features (Android parity)

Everything the phone does except device-only features:

- **Today** — an editable motivational quote instead of a greeting (synced
  between devices), summary, collapsible plan, tomorrow teaser, rating,
  day-complete flag, all five hobby types with comments and per-day time edits,
  plus an **All / Left to do (n)** filter that shows only incomplete hobbies
  (partial subtask cards stay visible). Today's **custom tasks** are shown as
  cards in a **Tasks** group between the scheduled hobbies and the Occasional
  card, each with a done checkbox, its own editable comment, edit and cancel
  actions. Cancellable hobbies (a per-hobby switch, off by default) and custom
  tasks can be **canceled for the day with a comment**: the occurrence is
  skipped by the summary, achievements, streaks, challenge counter and hobby
  statistics until undone; canceling a custom task can also move a copy into the
  task library. An **Achievements** card under the
  summary shows one importance-weighted percentage for the day: each hobby's
  decimal weight is spread over its subtasks (or earned whole for one-tap
  hobbies), and custom tasks count as 1.
- **Hobbies** — search, type filters, reorder, task library (add/edit/delete), a
  **Targets** tracker (weight, savings, gold, charity, expenses…: name, icon,
  unit, direction, goal, current/starting value, progress bar, add/update/
  reset/edit/delete, synced), create/edit/delete hobbies (all five types, measurements, schedules, specific
  dates + repeat, reminders/end time, importance (any positive decimal), streak/counter toggles,
  subtasks, "can be canceled").
- **Hobby detail** — stats, last-7-days bars, logging, history, edit, delete.
- **Calendar / day editor** — month grid with ratings, day detail (with the same
  importance-weighted achievement percentage for the selected day), rating +
  notes, activity lines (completed **and** missed), task editing on any day.
- **Tomorrow** — next-day plan and tasks.
- **Settings** — account, instant two-way sync, theme, challenge start
  (set/change/remove), export/import JSON, reset tracking, clear everything,
  and **Backups**: per-domain list/restore/download of versioned cloud backups
  plus local (IndexedDB) device backups.
- **Alarms are phone-only**: the web shows today's alarm times read-only.

## V14 additions

- **Ticket attachments** — from the ticket editor attach images/screenshots or any
  file (≤750 KB each since V18, 8 per ticket; images are downscaled): draft previews before
  saving, images shown inline in the editor and in a card's expanded **Details**,
  files offer **Download** and a **Preview** when the browser can render them, and
  a `📎 n` badge marks tickets with attachments. Metadata syncs in the snapshot;
  bytes live in your own Firestore account (`users/{uid}/sync/att_*`), so no
  rules change is needed.
- **Free hours** — the custom-task editor and the per-day hobby time dialog on
  Today/Tomorrow show `Free hours: …` and `Starts at HH:mm: …`, computed from the
  day's timed hobbies/tasks (canceled items skipped) and updating live with the
  draft start/end you are editing.
- **Backup deletion** — cloud and local backup lists (both domains) get
  checkboxes, **Select all** and **Delete selected (n)** with a confirmation; the
  newest backup of each list is always kept.
- **100% calendar glow** — days whose importance-weighted achievement is exactly
  100% get a green glowing border in the month grid.
- **Activity order fix** — subtask summaries in the day activity list render one
  item at a time in their real order, so Arabic/RTL names no longer make ✓/✗
  appear next to the wrong item.
- **Copy as text with priority** — the copied block now prefixes the title with
  `[Priority n/3]` (3/3 = highest) so shared text is readable without app
  context; labels still go on their own line before the title.

## V18 additions

- **Attachments up to 750 KB** — the per-file cap is **750 KiB (768,000 bytes)**,
  the largest raw file whose base64 payload plus metadata fits Firestore's 1 MiB
  single-document limit; the 8-per-ticket cap is unchanged. Storage is the
  **exact same V14 single document** (`users/{uid}/sync/att_{id}` with base64
  `data`) — no chunking, no new fields, no new sync code, no rules/wire-schema
  change. Images are still downscaled to ≤1600 px; ZIP export/import uses the
  same 750 KB limit.
- **Board scroll stays put** — project-board column scroll positions and the
  horizontal board scroll now survive ticket moves/edits and sync/publish
  re-renders, so moving a ticket (or a background re-render while scrolling)
  no longer jumps the column to the top.

## Projects & notes

The web client also ships a project-management area, independent from the hobby
tracker (desktop rail: a separator + **Project management** section below
Settings; mobile web: a fifth **Projects** bottom-nav item):

- **Projects** — a kanban board with an ordered, **editable status list** per
  project (defaults `Todo`, `In progress`, `Dev`, `Prod`), a default status used
  for new tickets, an optional **done status** (moving/creating a ticket in it
  marks the ticket done while the Done checkbox stays independently editable),
  ticket add/edit/move/delete and a project colour. Projects and notes can be
  **pinned** independently (pinned first in each list; pinning a project never
  pins its note).
- **Notes** — checklist notes (title + rows with a checkbox and an optional
  hidden long-text *Details* section per row; tickets have the same details
  field, mirrored with the linked row). A project's note
  is created automatically; rows ↔ tickets are mirrored both ways (checking a
  row marks the ticket done, adding a row creates a ticket in the default
  status, editing either updates the other). A standalone note can be **moved
  into a project** (selectively — pick which rows become tickets) or turned into
  a brand-new project with the same name via **Turn into project** (the note
  keeps its identity and becomes that project's note; all its rows become
  tickets).
- Empty rows are editor drafts only and never create tickets.
- **Browsing notes** — case-insensitive search (title, row text and project
  name), an All / Independents / Project-notes filter, label filters, a
  Last edited / Manual sort switch with reorder arrows, and a **Notes /
  All tasks** toggle: *All tasks* lists the rows of every note as one flat list
  (task + note name + project name); clicking a task opens its popup, clicking
  the note name opens the note editor.
- **Ticket priorities** — `P1`/`P2`/`P3` (3 = highest) shown next to ticket and
  note-row names. **Labels** — account-wide, case-sensitive, no-space names with
  a colour; select existing labels or create a new one while editing a ticket or
  note row, filter the board and the notes list by label or by priority
  (`P1`/`P2`/`P3`, combined with labels). The **Labels** button
  next to “+ New note” (and “Edit labels” on the board filter) opens a manager
  that renames, recolours and deletes labels (deleting strips them everywhere). **Ticket dates** —
  creation date/time is editable, last-edited date/time is automatic and shown
  in the editor and on cards.
- **Copy a ticket as text** — the ticket editor's **Copy as text** button copies
  the ticket for a coding agent: an optional `[LabelA, LabelB]` first line
  (omitted when the ticket has no labels), the title, a blank line, then the
  details (only the labels/title lines when there are no details). Unsaved edits
  are included. A **Copy URL** button next to it copies the ticket's derived
  permalink `https://90d.achrafaitibba.com/#/projects/<projectId>?ticket=<ticketId>`;
  opening that link opens the board and the ticket editor. The phone produces
  the identical text/URL (see [`../docs/PROJECTS_V2.md`](../docs/PROJECTS_V2.md)).
- **Drag & drop on the board** — drag a ticket card (mouse, touch or pen) to
  reorder it inside its column or drop it into another status column at the
  exact position shown by the insertion line. The change goes through the
  normal store update (`statusId` + reindexed `order` fields) so sync and the
  project-note mirror stay consistent. Columns stretch to the tallest column so
  the empty area under a short column is still a drop target. A short press
  still opens the ticket editor, drag with a horizontal intent on touch so
  vertical swipes keep scrolling, and Escape cancels a drag.
- **Move / clone tickets** — a ticket can be moved to another project (its note
  row moves with it) or cloned into one, keeping the project-note mirror.
- **Status templates** — save a project's ordered status list as a template and
  apply it from the create/edit project dialog.
- **Ordering** — projects are listed by last activity (newest first); notes by
  last edited or by manual order.
- Data lives in six collections (`projects`, `tickets`, `notes`, `noteRows`,
  `labels`, `statusTemplates`; schema v13 adds the done status and pins)
  that sync through their **own** Firestore document and their own sync channel
  (`sync/management`), separate from hobbies (`sync/main`). Settings therefore
  has separate Sync/Restore buttons, separate export/import and separate clear
  actions per domain, plus a guarded “clear everything” dialog that offers both
  exports first. Contracts: [`../docs/PROJECTS_V2.md`](../docs/PROJECTS_V2.md),
  [`../docs/SYNC_V3.md`](../docs/SYNC_V3.md).

## Sync V2 — instant and bidirectional

The web and the phone read and write **two independent snapshot documents**
through Firestore transactions:

- `users/{uid}/sync/main` — hobbies, logs, ratings, tasks, challenge start;
- `users/{uid}/sync/management` — projects, tickets, notes, note rows.

Each domain keeps its own `base` snapshot and runs a **three-way merge**
(base, local, remote) per record, independently. The rule set lives in
[`../docs/SYNC_V2.md`](../docs/SYNC_V2.md); the split and migration are in
[`../docs/SYNC_V3.md`](../docs/SYNC_V3.md).

- Web edits are written **immediately** — no "waiting for your phone" step.
- The phone pulls on app launch, on resume, every 15 minutes (WorkManager), and
  on manual "Sync now"; it also pushes ~2s after local changes.
- If both sides edited the same record while the phone was offline, the
  **phone wins** structural conflicts; logs/reviews/comments use their edit
  timestamps (newer wins). Deletions propagate because the base snapshot
  remembers what existed.
- Offline web edits stay in the page and are written when the connection
  returns (Firestore transactions cannot run offline, so writes are never
  blindly queued).
- The whole history is one Firestore document, so it is capped by the 1 MiB
  document limit (~a few hundred thousand log rows). Migrating to per-record
  subcollections keeps the same merge rules.

## Versioned backups

Every cloud write is protected by a bounded history of the **previous remote
snapshot**, stored in Firestore next to the live documents (format shared with
the Android app — see [`../docs/SYNC_V2.md`](../docs/SYNC_V2.md) "Backups"):

```
users/{uid}/backup_meta/manifest                 # retention manifest (one doc)
users/{uid}/backups_hobbies/{versionId}          # full snapshot per backup
users/{uid}/backups_management/{versionId}
```

> The design doc names the manifest `users/{uid}/backup_meta`; that is a
> Firestore **collection** path, so the manifest document is
> `users/{uid}/backup_meta/manifest` (same choice on Android).

A backup document is
`{ snapshot, schemaVersion, createdAt, reason, writer, sourceUpdatedAt, bytes, hash }`
where `snapshot` is the exact wire snapshot that was live before the write and
`reason` is one of `pre_sync`, `guard_block`, `manual`, `pre_restore`,
`pre_import`. `versionId` is `<epochMillis>_<6 lowercase base36>` and `hash` is
the lowercase hex SHA-256 of the canonical JSON of the snapshot with
`updatedAt`/`isMain` removed (stable across clients; used to skip duplicates).

The manifest is
`{ hobbies: { lastAt, lastHash, entries: [{id, createdAt, bytes, hash, reason}] }, management: {...} }`.

The backup and the manifest are read/written **in the same transaction** as the
live document, so a backup is atomic with the write it protects. Policy
(constants in [`js/snapshot.js`](js/snapshot.js)):

- at most one backup every **15 minutes** plus the first write of each UTC day;
- forced for manual backup, import, restore and guard blocks;
- skipped when the remote hash equals the last backed-up hash;
- retention: every backup from 24h, newest per UTC day for 30 days, newest per
  ISO week for 26 weeks, always the latest (computed from the manifest only —
  old snapshots are never downloaded);
- pruned backup documents are deleted in batches **after** commit; cleanup
  failures never fail a sync;
- a write is aborted (nothing changed) when the backup document would exceed the
  900 KB safety budget or the live snapshot approaches the 1 MiB limit.

**Safety guard.** Before an automatic write both clients validate the merged
snapshot: dangling `logs[].subtaskId` references may not increase versus remote,
and no collection present in remote may be emptied or drop below 50%. A blocked
write stores a `guard_block` backup of remote, leaves the live document alone
and surfaces a clear error in Settings → Backups. Explicit user actions
(import, clear, restore) bypass the guard **once** after confirmation.

**Restore** creates a forced `pre_restore` backup of the current remote, writes
the selected snapshot back with a fresh `updatedAt`, updates the manifest and
then adopts it locally with `base = restored`, so there is no immediate
re-merge. Backups newer than the current schema (v12) are refused.

**Local device backups** (IndexedDB `90d-backups`) save the current local wire
snapshot before a remote snapshot is adopted and before any import/clear, so a
bad cloud adoption can be undone offline. Retention: 20 most recent + the newest
per UTC day for 14 days, plus a size cap; they degrade gracefully (a warning in
Settings) when IndexedDB is unavailable.

**Rollout fallback (rules not deployed yet).** If the deployed Firestore rules
do not allow the backup paths, a backup read fails with `PERMISSION_DENIED`.
The client then probes `backup_meta` once and, while it is denied, keeps syncing
through the legacy path: the transaction reads only the live document (never
`backup_meta`/`backups_*`), the safety guard still blocks dangerous writes (just
without a `guard_block` backup), and the live write proceeds normally. A denied
probe is **not** cached, so the next sync retries and backups start working
automatically as soon as the rules are published; network errors are not
mistaken for "rules missing". While cloud backups are unavailable, Settings
shows a non-blocking amber warning with the exact message
("Cloud backups need the updated Firestore rules. Publish firestore.rules
(backup_meta and backups_* paths), then try again.") and local device backups
keep working. Backup actions surface the same message instead of a generic error.

API in [`js/firebase.js`](js/firebase.js): `listBackups(uid, domain)`,
`listBackupManifests(uid)`, `getBackup(uid, domain, versionId)`,
`backupNow(uid, domain, reason)`, `restoreBackup(uid, domain, versionId)`,
`bypassNextWrite(domain, {reason, forceBackup})`, `probeBackupAccess(uid)`,
`checkBackupAccess(uid)`, `isBackupRulesError(err)`, `BACKUP_RULES_MESSAGE`; the
pure policy lives in [`js/snapshot.js`](js/snapshot.js) (`backupDue`,
`selectRetainedBackups`, `planBackupWrite`, `planMergeWrite` with
`backupsEnabled`, `evaluateSyncGuard`, `backupHash`,
`validateBackupForRestore`, `selectRetainedLocalBackups`).

## Deploy pipeline (free)

```
git push main (web/** changed)
  -> .github/workflows/web.yml
  -> rsync web/ to the `web` branch of the public repo achrafaitibba/90d-releases
  -> GitHub Pages (branch `web`, custom domain 90d.achrafaitibba.com, HTTPS enforced)
```

The source repo stays private; only the built static files are published (same
pattern as the APK release pipeline). GitHub Pages on a **private** repo needs a
paid plan, which is why the site is mirrored to the public releases repo.

## Local development

```bash
cd web
python3 -m http.server 8100
# http://localhost:8100/?demo=1   demo data, no sign-in
# http://localhost:8100/          real sign-in (localhost is an authorised domain)
```

No build step: plain ES modules, static CSS, Firebase SDK from `gstatic.com`.
Serve over HTTP — opening `index.html` from disk blocks ES modules.

Checks:

```bash
node .test/snapshot.test.mjs      # wire format + three-way merge rules
node .test/store.test.mjs         # store mutations (labels, priorities, move/clone, ordering)
node .test/achievements.test.mjs  # importance-weighted achievement math + decimal hobby weight
node .test/ticket-text.test.mjs   # "Copy as text" block shared with Android
node .test/backups.test.mjs       # backup due policy, retention, hash, guard, manifest, planMergeWrite (incl. rules-missing fallback)

# Browser checks (needs Playwright + Chromium from /tmp/pw2, and a static server
# on 127.0.0.1:8123; `mkdir -p .tmp` keeps Chromium temp files off the full /tmp):
python3 -m http.server 8123 &
mkdir -p .tmp
TMPDIR=$PWD/.tmp node .test/settings-backups.cjs        # Settings → Backups render/local backups (demo)
TMPDIR=$PWD/.tmp node .test/firebase-backup-fakes.cjs   # backup/guard/restore transaction glue vs fake Firestore (new + old rules)
```

## Firebase setup (one-time, already done)

1. Web app registered (`firebaseConfig` in [`js/config.js`](js/config.js) — public
   by design; access is controlled by Firestore rules).
2. `90d.achrafaitibba.com` in Authentication → Settings → Authorized domains.
3. Google sign-in provider enabled.
4. Firestore rules must allow the signed-in owner, e.g.
   `match /users/{uid}/{document=**} { allow read, write: if request.auth != null && request.auth.uid == uid; }`

See [`../docs/SECURITY-AUDIT.md`](../docs/SECURITY-AUDIT.md) for the full security
review and the recommended console hardening (API-key restrictions, rules
playground test, App Check).

## Layout notes

- The left rail (desktop) / bottom bar (mobile) can be hidden with the slim edge
  handle on the left or the `\` keyboard shortcut; the preference is stored in
  `localStorage` (`90d.navHidden`). While hidden the content uses the full window
  width instead of the 672/1020px caps.
- Colours/type come from `mobile/.../ui/theme/Color.kt`; **dark is the default**
  like a fresh app install, with System / Light / Dark in Settings.
- `?demo=1` renders a full sample dataset without credentials.
- Service worker caches the static shell only; data always comes from Firestore.
