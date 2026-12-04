// Firebase bootstrap: Google sign-in and the bidirectional snapshot sync.
//
// Sync V2 (docs/SYNC_V2.md): both the web client and the Android app read and
// write `users/{uid}/sync/main` inside a Firestore transaction using a
// three-way merge (base, local, remote). Web writes land immediately; the phone
// pulls them on app open / resume / periodic sync.

import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import {
  getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  getRedirectResult, signOut, setPersistence, browserLocalPersistence,
} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import {
  getFirestore, doc, onSnapshot, getDoc, runTransaction,
} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';

import { firebaseConfig } from './config.js';
import { canon, DOMAINS, EMPTY_WIRE, mergeThreeWay, snapshotBytes } from './snapshot.js';

let app = null;
let auth = null;
let firestore = null;
let unsubMain = null;
let unsubManagement = null;

export function initFirebase() {
  app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  firestore = getFirestore(app);
  setPersistence(auth, browserLocalPersistence).catch(() => {});
  return { app, auth, firestore };
}

export function friendlyAuthError(err) {
  const code = err?.code || '';
  switch (code) {
    case 'auth/unauthorized-domain':
      return 'This domain is not authorised for sign-in. Add 90d.achrafaitibba.com in Firebase Console → Authentication → Settings → Authorized domains.';
    case 'auth/popup-blocked':
      return 'Your browser blocked the sign-in popup. Allow popups for this site and try again.';
    case 'auth/popup-closed-by-user':
      return 'Sign-in was cancelled.';
    case 'auth/cancelled-popup-request':
      return null;
    case 'auth/operation-not-allowed':
      return 'Google sign-in is not enabled for this Firebase project (Authentication → Sign-in method → Google).';
    case 'auth/network-request-failed':
      return 'Network error while signing in. Check your connection and try again.';
    default:
      return err?.message || 'Sign-in failed.';
  }
}

export async function signIn() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    await signInWithPopup(auth, provider);
  } catch (err) {
    if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment'].includes(err?.code)) {
      await signInWithRedirect(auth, provider);
      return;
    }
    throw err;
  }
}

export async function completeRedirectSignIn() {
  try {
    await getRedirectResult(auth);
  } catch (err) {
    throw err;
  }
}

export async function signOutUser() {
  await signOut(auth);
}

export function watch({ onUser, onHobbySnapshot, onManagementSnapshot, onError }) {
  onAuthStateChanged(auth, (user) => {
    if (unsubMain) { unsubMain(); unsubMain = null; }
    if (unsubManagement) { unsubManagement(); unsubManagement = null; }
    onUser(user);
    if (!user) return;
    const handleError = (err) => {
      onError(err?.code === 'permission-denied'
        ? 'Firestore denied access to your data. Check that Firestore rules allow users/{uid}/sync/{doc} for the signed-in user.'
        : `Could not read synced data: ${err?.message || err}`);
    };
    unsubMain = onSnapshot(
      doc(firestore, 'users', user.uid, 'sync', 'main'),
      (snap) => onHobbySnapshot(snap.exists() ? (snap.data() || null) : null),
      handleError,
    );
    unsubManagement = onSnapshot(
      doc(firestore, 'users', user.uid, 'sync', 'management'),
      (snap) => onManagementSnapshot(snap.exists() ? (snap.data() || null) : null),
      handleError,
    );
  });
}

function sameData(a, b) {
  const strip = (snap) => (snap ? { ...snap, updatedAt: 0, isMain: false } : {});
  return canon(strip(a)) === canon(strip(b));
}

/**
 * Transactional three-way merge + write for one sync domain.
 * Returns the snapshot that ended up in Firestore; the caller adopts it as its
 * new local copy and base.
 */
async function mergeWriteDomain(uid, docName, domain, base, local) {
  const ref = doc(firestore, 'users', uid, 'sync', docName);
  return runTransaction(firestore, async (tx) => {
    const snap = await tx.get(ref);
    const remote = snap.exists() ? (snap.data() || EMPTY_WIRE) : EMPTY_WIRE;
    const merged = mergeThreeWay(base || remote, local, remote, false, domain);
    const next = { ...merged, updatedAt: Date.now(), isMain: false };
    const bytes = snapshotBytes(next);
    if (bytes > 900 * 1024) {
      throw new Error(`Snapshot is ~${Math.round(bytes / 1024)} KB, close to Firestore's 1 MiB document limit. Prune old data or move to per-record documents.`);
    }
    if (!snap.exists() || !sameData(next, remote)) tx.set(ref, next);
    return next;
  });
}

/** Hobbies domain → sync/main. */
export function mergeWriteHobbies(uid, base, local) {
  return mergeWriteDomain(uid, 'main', DOMAINS.HOBBY, base, local);
}

/** Projects/notes domain → sync/management. */
export function mergeWriteManagement(uid, base, local) {
  return mergeWriteDomain(uid, 'management', DOMAINS.MANAGEMENT, base, local);
}

/** One-off reads (manual refresh / pull only). */
export async function readHobbies(uid) {
  const snap = await getDoc(doc(firestore, 'users', uid, 'sync', 'main'));
  return snap.exists() ? (snap.data() || null) : null;
}

export async function readManagement(uid) {
  const snap = await getDoc(doc(firestore, 'users', uid, 'sync', 'management'));
  return snap.exists() ? (snap.data() || null) : null;
}
