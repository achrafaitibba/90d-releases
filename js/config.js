// Firebase web app config — public by design (security comes from Firestore rules).
// Register it in Firebase Console → Project settings → Your apps → Web app.
export const firebaseConfig = {
  apiKey: 'AIzaSyC16Kd3Jwf_D0prw-Ncf4KYcLLPA2Y4wB0',
  authDomain: 'ninty-days.firebaseapp.com',
  projectId: 'ninty-days',
  storageBucket: 'ninty-days.firebasestorage.app',
  messagingSenderId: '695841847353',
  appId: '1:695841847353:web:09a25303e122e53e03b5e8',
  measurementId: 'G-XYW010GWYN',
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

// Name of the Firestore document this browser writes its snapshots to. The
// Android main device merges every `pending_*` doc it finds, then deletes it.
export const PENDING_DOC_PREFIX = 'pending_web_';

// Snapshot schema version understood by this client (Android: SCHEMA_VERSION 9).
export const SNAPSHOT_SCHEMA = 9;
