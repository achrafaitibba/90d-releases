// Firebase bootstrap: Google sign-in, reading `users/{uid}/sync/main`, and
// publishing this browser's snapshot to `users/{uid}/sync/pending_web_<id>`
// (which the Android main device merges and deletes on its next sync).

import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import {
  getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  getRedirectResult, signOut, setPersistence, browserLocalPersistence,
} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import {
  getFirestore, doc, onSnapshot, setDoc, getDoc,
} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';

import { firebaseConfig, PENDING_DOC_PREFIX } from './config.js';

let app = null;
let auth = null;
let firestore = null;
let unsubMain = null;
let unsubPending = null;

function deviceId() {
  const key = '90d.deviceId';
  let id = localStorage.getItem(key);
  if (!id) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(6)))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    localStorage.setItem(key, id);
  }
  return id;
}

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

/**
 * Watch auth + Firestore. Callbacks: onUser(user|null), onSnapshot(data|null),
 * onPending(exists), onError(message).
 */
export function watch({ onUser, onSnapshotData, onPending, onError }) {
  onAuthStateChanged(auth, (user) => {
    if (unsubMain) { unsubMain(); unsubMain = null; }
    if (unsubPending) { unsubPending(); unsubPending = null; }
    onUser(user);
    if (!user) return;
    const mainRef = doc(firestore, 'users', user.uid, 'sync', 'main');
    const pendingRef = doc(firestore, 'users', user.uid, 'sync', `${PENDING_DOC_PREFIX}${deviceId()}`);

    unsubMain = onSnapshot(mainRef, (snap) => {
      onSnapshotData(snap.exists() ? (snap.data() || null) : null);
    }, (err) => {
      onError(err?.code === 'permission-denied'
        ? 'Firestore denied access to your data. Check that Firestore rules allow users/{uid}/sync/{doc} for the signed-in user.'
        : `Could not read synced data: ${err?.message || err}`);
    });

    unsubPending = onSnapshot(pendingRef, (snap) => {
      onPending(snap.exists());
    }, () => {});
  });
}

/** Publish the full snapshot as this device's pending doc (phone merges it). */
export async function publishPending(uid, snapshot) {
  const ref = doc(firestore, 'users', uid, 'sync', `${PENDING_DOC_PREFIX}${deviceId()}`);
  await setDoc(ref, snapshot);
}

/** Read this browser's own pending edits (after a reload). */
export async function readPending(uid) {
  const snap = await getDoc(doc(firestore, 'users', uid, 'sync', `${PENDING_DOC_PREFIX}${deviceId()}`));
  return snap.exists() ? (snap.data() || null) : null;
}

/** One-off read of the main snapshot (used on first load before the listener). */
export async function readMain(uid) {
  const snap = await getDoc(doc(firestore, 'users', uid, 'sync', 'main'));
  return snap.exists() ? (snap.data() || null) : null;
}
