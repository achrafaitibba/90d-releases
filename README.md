# 90d web (V2)

The web companion for the 90d Android app, served at
**https://90d.achrafaitibba.com** from GitHub Pages.

Same product, same data, same visual identity (identical colour tokens, type
scale, radii and copy), but laid out for the browser: a left rail instead of the
bottom bar on wide screens, and a two-column calendar/day view.

## What it does

- **Google sign-in** with the same Firebase account the phone syncs with.
- **Reads** the phone's last synced snapshot (`users/{uid}/sync/main`).
- **Logs** check-ins, quantities, subtasks, extra sessions, hobby comments, day
  ratings, the "day completed" flag and day notes.
- **Writes back** through the Android app's own sync channel: the browser
  publishes a full snapshot to `users/{uid}/sync/pending_web_<device-id>`, and
  the phone's next sync merges it, deletes the pending doc, and republishes
  `sync/main`. The web view then picks up the merged result live.
- **Exports** the current snapshot as JSON.

Hobby definitions (name, type, schedule, reminders, subtasks) are edited in the
Android app. Everything web-authored is timestamped (`loggedAt` / `updatedAt`)
so the phone's merge is last-write-wins and cannot resurrect stale edits.

## Deploy pipeline (free)

```
git push main (web/** changed)
  -> .github/workflows/web.yml
  -> rsync web/ to the `web` branch of the public repo achrafaitibba/90d-releases
  -> GitHub Pages (source: branch `web`, custom domain 90d.achrafaitibba.com)
```

The source repo stays private; only the built static files are published. This
is the same pattern as the APK release pipeline (`90d-releases`). GitHub Pages on
a **private** repo requires a paid plan, which is why the site is published to
the public releases repo.

## Local development

```bash
cd web
python3 -m http.server 8100
# app:  http://localhost:8100/?demo=1   (demo data, no sign-in)
# app:  http://localhost:8100/          (real sign-in; localhost is an
#                                       authorised Firebase domain by default)
```

There is no build step: plain ES modules, static CSS, Firebase SDK loaded from
`gstatic.com`. Serve over HTTP (opening `index.html` from disk blocks ES modules).

`node .test/snapshot.test.mjs` checks the snapshot wire format and merge rules.

## Firebase setup (one-time)

1. **Register the web app** — Firebase Console → Project settings → Your apps →
   Add app → Web (`90d-web`), then copy the `firebaseConfig` object into
   [`js/config.js`](js/config.js). That config is public by design; access is
   controlled by Firestore rules.
2. **Authorise the domain** — Authentication → Settings → Authorized domains →
   add `90d.achrafaitibba.com` (and keep `localhost`). Without it Google sign-in
   fails with `auth/unauthorized-domain`.
3. **Google provider** — Authentication → Sign-in method → Google must be
   enabled (it already is for the phone).
4. **Firestore rules** — must allow the signed-in owner:
   `match /users/{uid}/{document=**} { allow read, write: if request.auth != null && request.auth.uid == uid; }`

## DNS (one-time)

At the `achrafaitibba.com` DNS provider (Cloudflare):

| Type | Name | Target | Proxy |
|---|---|---|---|
| CNAME | `90d` | `achrafaitibba.github.io` | **DNS only** (grey cloud) |

Then GitHub issues the HTTPS certificate (Repository → Settings → Pages →
Enforce HTTPS once the certificate is ready).

## How writes flow

The web never publishes the whole database: it sends a **delta** (only the
records it edited) so a stale browser tab can never resurrect a hobby, task or
day override deleted on the phone. The phone resolves hobby/subtask ids through
an identity remap added to `mergeSnapshot`, then merges record by record.

| Web action | Delta record | Phone behaviour after merge |
|---|---|---|
| Toggle check-in / quantity / subtask | `logs[]` (`loggedAt`) | updated in place / inserted |
| Log occasional session | `logs[]` new row (`loggedAt`) | inserted |
| Undo a log | `logs[]` `done=false` (`loggedAt`) | updated in place |
| Hobby comment | `comments[]` (`updatedAt`) | last-write-wins |
| Day rating / completed / note | `reviews[]` (`updatedAt`) | last-write-wins |
| Export | — | full snapshot download only |

Pending edits survive a page reload: the browser re-reads its own
`pending_web_<id>` document and re-queues those records until the phone deletes
the document during a merged sync.

Requires the Android build with sync schema **v9** (merge upserts, comment
timestamps, identity remap) and **"This is the main device"** enabled on the
phone, because the main device is the only one that merges `pending_*`
snapshots.

Limitations (by design, for now): no creating/editing/deleting hobbies, no task
library or todo editing, and extra sessions beyond the first are logged on the
phone (the phone's merge identifies a day's log by hobby+date, so the web only
updates that row). Alarms and notifications remain phone-only.

## Layout notes

- Design tokens are lifted from `mobile/.../ui/theme/Color.kt`; dark is the
  default theme, exactly like a fresh install of the app (`Settings → Cached
  theme`), with System / Light / Dark chips in Settings.
- ≥ 900 px: bottom bar becomes the left rail. Calendar uses a
  grid + day-detail two-column layout; detail cards keep the phone's width.
- `?demo=1` renders a full sample dataset for design review without credentials.
