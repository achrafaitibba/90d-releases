// Firebase web app config — public by design (security comes from Firestore rules).
// Register it in Firebase Console → Project settings → Your apps → Web app.
export const firebaseConfig = {
  apiKey: 'AIzaSyC16Kd3Jwf_D0prw-Ncf4KYcLLPA2Y4wB0',
  authDomain: 'ninty-days.firebaseapp.com',
  projectId: 'ninty-days',
  messagingSenderId: '695841847353',
  appId: '1:695841847353:web:09a25303e122e53e03b5e8',
};

export const SITE = {
  name: '90d',
  tagline: 'Hobbies tracker',
  domain: '90d.achrafaitibba.com',
  // Max width of the content column on wide screens (matches the 390px phone rhythm).
  contentMax: 640,
};

// Opening the site with ?demo=1 shows a fully populated demo without signing in.
export const DEMO = new URLSearchParams(location.search).has('demo');

export const isFirebaseConfigured = Boolean(
  firebaseConfig.apiKey && firebaseConfig.projectId && firebaseConfig.appId,
);

// Snapshot schema version understood by this client (Android: SCHEMA_VERSION).
// v12 adds label registry, status templates, ticket priority/labels/dates and
// note manual ordering (see docs/PROJECTS_V2.md); v13 adds cancellable hobby
// occurrences, custom-task comments/cancel state, numeric targets, project done
// status and project/note pins (see docs/FEATURES_V13.md); v14 adds ticket
// attachment metadata (bytes live in users/{uid}/sync/att_{id}, never in the
// snapshot) and keeps every other collection unchanged (docs/FEATURES_V14.md);
// v15 adds the Hijri adjustment scalars, hobby start dates, per-project ticket
// prefixes + ticket numbers, and nullable/itemised targets
// (docs/FEATURES_V15.md §10); v16 adds the day-before reminder fields on
// hobbies/todos and per-subtask alarm times (docs/FEATURES_V16.md §6) — no new
// collections or top-level scalars; v17 adds the optional
// `reviews[].completedPct` (frozen daily achievement percentage, 0..100 with at
// most one decimal, or null when uncompleted/absent) and nothing else
// (docs/FEATURES_V17.md §0/§2).
export const SNAPSHOT_SCHEMA = 17;
