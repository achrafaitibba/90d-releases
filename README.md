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
  (partial subtask cards stay visible). An **Achievements** card under the
  summary shows one importance-weighted percentage for the day: each hobby's
  decimal weight is spread over its subtasks (or earned whole for one-tap
  hobbies), and custom tasks count as 1.
- **Hobbies** — search, type filters, reorder, task library (add/edit/delete),
  create/edit/delete hobbies (all five types, measurements, schedules, specific
  dates + repeat, reminders/end time, importance (any positive decimal), streak/counter toggles,
  subtasks).
- **Hobby detail** — stats, last-7-days bars, logging, history, edit, delete.
- **Calendar / day editor** — month grid with ratings, day detail (with the same
  importance-weighted achievement percentage for the selected day), rating +
  notes, activity lines (completed **and** missed), task editing on any day.
- **Tomorrow** — next-day plan and tasks.
- **Settings** — account, instant two-way sync, theme, challenge start
  (set/change/remove), export/import JSON, reset tracking, clear everything.
- **Alarms are phone-only**: the web shows today's alarm times read-only.

## Projects & notes

The web client also ships a project-management area, independent from the hobby
tracker (desktop rail: a separator + **Project management** section below
Settings; mobile web: a fifth **Projects** bottom-nav item):

- **Projects** — a kanban board with an ordered, **editable status list** per
  project (defaults `Todo`, `In progress`, `Dev`, `Prod`), a default status used
  for new tickets, ticket add/edit/move/delete and a project colour.
- **Notes** — checklist notes (title + rows with a checkbox and an optional
  hidden long-text *Details* section per row; tickets have the same details
  field, mirrored with the linked row). A project's note
  is created automatically; rows ↔ tickets are mirrored both ways (checking a
  row marks the ticket done, adding a row creates a ticket in the default
  status, editing either updates the other). A standalone note can be **moved
  into a project**, turning its rows into tickets.
- Moving a note into a project is **selective**: pick which rows become tickets;
  the rest stay in the note. Empty rows are editor drafts only and never create
  tickets.
- **Browsing notes** — case-insensitive search (title, row text and project
  name), an All / Independents / Project-notes filter, label filters, a
  Last edited / Manual sort switch with reorder arrows, and a **Notes /
  All tasks** toggle: *All tasks* lists the rows of every note as one flat list
  (task + note name + project name); clicking a task opens its popup, clicking
  the note name opens the note editor.
- **Ticket priorities** — `P1`/`P2`/`P3` (3 = highest) shown next to ticket and
  note-row names. **Labels** — account-wide, case-sensitive, no-space names with
  a colour; select existing labels or create a new one while editing a ticket or
  note row, filter the board and the notes list by label. The **Labels** button
  next to “+ New note” (and “Edit labels” on the board filter) opens a manager
  that renames, recolours and deletes labels (deleting strips them everywhere). **Ticket dates** —
  creation date/time is editable, last-edited date/time is automatic and shown
  in the editor and on cards.
- **Copy a ticket as text** — the ticket editor's **Copy as text** button copies
  just the ticket title and its long-text details as plain text for a coding
  agent: `title`, a blank line, then the details (only the title line when there
  are no details). Unsaved edits are included. The phone produces the identical
  block (see [`../docs/PROJECTS_V2.md`](../docs/PROJECTS_V2.md)).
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
- Data lives in four collections (`projects`, `tickets`, `notes`, `noteRows`)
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
node .test/snapshot.test.mjs     # wire format + three-way merge rules
node .test/store.test.mjs        # store mutations (labels, priorities, move/clone, ordering)
node .test/achievements.test.mjs # importance-weighted achievement math + decimal hobby weight
node .test/ticket-text.test.mjs  # "Copy as text" block shared with Android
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
