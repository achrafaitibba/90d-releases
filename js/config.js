// Firebase web app config — public by design (security comes from Firestore rules).
// Register it in Firebase Console → Project settings → Your apps → Web app.
export const firebaseConfig = {
  apiKey: 'AIzaSyC16Kd3Jwf_D0prw-Ncf4KYcLLPA2Y4wB0',
  authDomain: 'ninty-days.firebaseapp.com',
  projectId: 'ninty-days',
  messagingSenderId: '695841847353',
  appId: '1:695841847353:web:09a25303e122e53e03b5e8',
};

// Temporary DSH integration. The deployed GUI is cross-origin and authenticates
// with a SameSite=Strict cookie, so an iframe cannot work reliably (third-party
// cookie blocking). The Projects page links to this top-level /login shortcut in
// a new tab instead; the shortcut establishes the DSH session cookie there.
export const DSH_LOGIN_URL = 'https://dsh-vps.tail0a57a7.ts.net/login';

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
// note manual ordering (see docs/PROJECTS_V2.md).
export const SNAPSHOT_SCHEMA = 12;
