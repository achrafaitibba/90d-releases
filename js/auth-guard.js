// Pure auth/write decision helpers for the multi-tab auth lifecycle (V16 §4).
//
// No DOM, no Firebase, no store imports: everything here is a deterministic
// function of plain values so it can be unit-tested in Node and reused by
// main.js, firebase.js and the screens.
//
// Rules (docs/FEATURES_V16.md §4.2):
//  - R4: a write is allowed only when the tab is live and the actual Firebase
//    auth uid, the cached `store.user.uid` and the uid that owns the loaded data
//    (`store.dataUid`) all agree.
//  - R3/R6: the cross-tab marker is only a hint; only real auth transitions
//    (explicit sign-in, sign-out, account switch) are broadcast, never a fresh
//    tab restoring the persisted session or a signed-out boot.

export const ACCOUNT_CHANGED_CODE = 'account-changed';
export const ACCOUNT_CHANGED_MESSAGE = 'Your account changed in another tab — reload the page before saving.';

/** Notice copy shared by the sign-in screen and the shell banner. */
export const AUTH_NOTICE_TEXT = Object.freeze({
  signedOutRemotely: 'You were signed out in another tab.',
  changedAccount: (name) => `Signed in as ${name || 'another account'} in another tab.`,
});

/** Error thrown when a write is attempted for an account this tab no longer owns. */
export function makeAccountChangedError() {
  const err = new Error(ACCOUNT_CHANGED_MESSAGE);
  err.name = 'AccountChangedError';
  err.code = ACCOUNT_CHANGED_CODE;
  return err;
}

export function isAccountChangedError(err) {
  return Boolean(err && err.code === ACCOUNT_CHANGED_CODE);
}

/**
 * R4 publish/write decision.
 *
 * @param {{mode?: string, dataUid?: string|null, storeUid?: string|null, authUid?: string|null}} input
 * @returns {{allowed: boolean, reason: 'ok'|'not-live'|'signed-out'|'no-data'|'no-store-user'|'account-changed'}}
 */
export function publishDecision({ mode, dataUid, storeUid, authUid } = {}) {
  if (mode !== 'live') return { allowed: false, reason: 'not-live' };
  if (!authUid) return { allowed: false, reason: 'signed-out' };
  if (!dataUid) return { allowed: false, reason: 'no-data' };
  if (!storeUid) return { allowed: false, reason: 'no-store-user' };
  if (dataUid !== authUid || storeUid !== authUid) return { allowed: false, reason: 'account-changed' };
  return { allowed: true, reason: 'ok' };
}

/**
 * R3/R6 auth-transition decision. `mode` is the store mode *before* the
 * transition: `'live'` during normal operation, `'auth'` while the sign-in
 * screen is showing.
 *
 * @param {{prevUid?: string|null, nextUid?: string|null, mode?: string}} input
 * @returns {{reset: boolean, broadcast: boolean, reason: 'restore'|'initial-signed-out'|'signin'|'signout'|'switch'|'same-user'}}
 */
export function authTransition({ prevUid = null, nextUid = null, mode = 'live' } = {}) {
  const prev = prevUid || null;
  const next = nextUid || null;
  if (prev === next) {
    return prev === null
      ? { reset: false, broadcast: false, reason: 'initial-signed-out' }
      : { reset: false, broadcast: false, reason: 'same-user' };
  }
  if (next === null) return { reset: true, broadcast: true, reason: 'signout' };
  if (prev === null) {
    // Signing in from this tab's sign-in screen is a real transition; a fresh
    // tab restoring the persisted session (already in 'live') is not.
    if (mode === 'auth') return { reset: false, broadcast: true, reason: 'signin' };
    return { reset: false, broadcast: false, reason: 'restore' };
  }
  return { reset: true, broadcast: true, reason: 'switch' };
}

/**
 * Validate a `90d:auth-changed` marker payload. Returns null for malformed
 * values. Markers written before this tab booted are stale (ignored by the
 * listener); the payload shape is `{uid, at, tabId, reason}`.
 */
export function parseAuthMarker(raw) {
  let value = raw;
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw); } catch { return null; }
  }
  if (!value || typeof value !== 'object') return null;
  const uid = value.uid === undefined ? null : value.uid;
  if (uid !== null && typeof uid !== 'string') return null;
  const at = Number(value.at);
  if (!Number.isFinite(at) || at <= 0) return null;
  const reason = ['signout', 'switch', 'signin'].includes(value.reason) ? value.reason : 'signin';
  return {
    uid: uid || null,
    at,
    tabId: typeof value.tabId === 'string' ? value.tabId : '',
    reason,
  };
}
