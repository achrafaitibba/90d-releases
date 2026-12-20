// Sign-in screen: Google sign-in against the same Firebase account as the phone.

import { h } from '../dom.js';
import { icon, googleLogo } from '../icons.js';
import { store } from '../store.js';
import { signIn, friendlyAuthError, initFirebase } from '../firebase.js';
import { AUTH_NOTICE_TEXT } from '../auth-guard.js';
import { DEMO } from '../config.js';
import { navigate } from '../router.js';

export function brandMark() {
  return h('div', { class: 'brand-mark signin-brand', text: '90' });
}

/** Why the sign-in screen is showing after a cross-tab auth change (one-shot). */
function noticeText(notice) {
  if (!notice) return '';
  if (notice.kind === 'signedOutRemotely') return AUTH_NOTICE_TEXT.signedOutRemotely;
  if (notice.kind === 'changedAccount') {
    return AUTH_NOTICE_TEXT.changedAccount(notice.name || notice.uid || '');
  }
  return '';
}

export function signInScreen({ error = null, redirecting = false, notice = null } = {}) {
  const button = h('button', { class: 'google-btn', 'aria-label': 'Continue with Google' },
    googleLogo(18),
    h('span', { text: 'Continue with Google' }));

  const errorNode = h('div', { class: 'signin-error', hidden: !error, text: error || '' });
  const reason = noticeText(notice);
  // V16: subtle one-shot reason line ("You were signed out in another tab.").
  // Theme tokens only, so it follows light/dark; no styling change needed.
  const noticeNode = reason
    ? h('div', {
      class: 'signin-notice',
      role: 'status',
      style: {
        margin: '0 auto 14px', padding: '8px 12px', maxWidth: '300px',
        borderRadius: '10px', border: '1px solid var(--blue)',
        background: 'var(--blue-soft)', color: 'var(--text)',
        fontSize: '12.5px', lineHeight: '1.45', textAlign: 'left',
      },
      text: reason,
    })
    : null;

  button.addEventListener('click', async () => {
    button.disabled = true;
    button.querySelector('span').textContent = 'Signing in…';
    errorNode.hidden = true;
    try {
      // A sign-in started here is not a remote account switch (no "in another
      // tab" notice when onAuthStateChanged fires for this account). Cleared on
      // failure so a later remote sign-in still gets its notice.
      store.selfSignInAt = Date.now();
      initFirebase();
      await signIn();
      // Auth state change re-renders the app; nothing else to do here.
    } catch (err) {
      delete store.selfSignInAt;
      const message = friendlyAuthError(err);
      if (message) {
        errorNode.hidden = false;
        errorNode.textContent = message;
      }
      button.disabled = false;
      button.querySelector('span').textContent = 'Continue with Google';
    }
  });

  return h('div', { class: 'signin-page' },
    h('div', { class: 'signin-card' },
      brandMark(),
      h('h1', { class: 'signin-title', text: 'Your hobbies, on the web' }),
      h('p', { class: 'signin-sub', text: 'Sign in with the same Google account as the Android app to see everything you have synced from your phone.' }),
      noticeNode,
      button,
      errorNode,
      h('ul', { class: 'signin-notes' },
        h('li', null, h('span', { text: '🔒' }), h('span', { text: 'Private: your data lives in your own Firebase project and is only readable by your account.' })),
        h('li', null, h('span', { text: '📱' }), h('span', { text: 'Start syncing on the phone first (Settings → Sync now). The web view reads that snapshot.' })),
        h('li', null, h('span', { text: '↔️' }), h('span', { text: 'Logging on the web is queued and merged by your phone on its next sync.' })),
      ),
      DEMO
        ? null
        : h('div', { class: 'signin-demo' },
          h('a', { href: '?demo=1', text: 'Just looking? Open the demo data →' })),
      h('div', { class: 'signin-foot', text: '90d · 90d.achrafaitibba.com' }),
    ),
  );
}

export function loadingScreen(message = 'Loading your data…') {
  return h('div', { class: 'boot-screen' },
    h('div', { class: 'spinner' }),
    h('div', { class: 'small', text: message }));
}

export function errorScreen(message) {
  return h('div', { class: 'signin-page' },
    h('div', { class: 'signin-card' },
      brandMark(),
      h('h1', { class: 'signin-title', text: 'Could not start' }),
      h('p', { class: 'signin-sub', text: message }),
      h('button', { class: 'btn btn-primary btn-block', text: 'Reload', onclick: () => window.location.reload() })));
}
