// Tiny DOM helpers: hyperscript, escaping, dialogs and toasts.

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'style' && typeof value === 'object') Object.assign(el.style, value);
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'html') el.innerHTML = value;
    else if (key === 'text') el.textContent = value;
    else if (key === 'value') el.value = value;
    else if (['checked', 'disabled', 'selected', 'autofocus', 'readOnly', 'hidden'].includes(key)) el[key] = Boolean(value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  appendChildren(el, children);
  return el;
}

function appendChildren(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false || child === '') continue;
    if (child instanceof Node) el.appendChild(child);
    else el.appendChild(document.createTextNode(String(child)));
  }
}

export const frag = (...children) => {
  const f = document.createDocumentFragment();
  appendChildren(f, children);
  return f;
};

export const esc = (value) => String(value ?? '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&#39;');

export const svg = (paths, { size = 22, stroke = 'currentColor', fill = 'none', width = 1.8 } = {}) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  el.setAttribute('viewBox', '0 0 24 24');
  el.setAttribute('width', String(size));
  el.setAttribute('height', String(size));
  el.setAttribute('fill', fill);
  el.setAttribute('stroke', stroke);
  el.setAttribute('stroke-width', String(width));
  el.setAttribute('stroke-linecap', 'round');
  el.setAttribute('stroke-linejoin', 'round');
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML = paths;
  return el;
};

// ------------------------------------------------------------------ dialogs

let openDialog = null;

export function dialog({ title, body, actions = [], onClose, wide = false, className = '' }) {
  closeDialog();
  const overlay = h('div', { class: 'dialog-overlay', role: 'dialog', 'aria-modal': 'true' },
    h('div', { class: `dialog ${wide ? 'dialog-wide' : ''} ${className}` },
      h('div', { class: 'dialog-head' },
        h('h3', { class: 'dialog-title', text: title || '' }),
        h('button', {
          class: 'icon-btn dialog-close',
          'aria-label': 'Close',
          onclick: () => closeDialog(),
          html: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
        }),
      ),
      h('div', { class: 'dialog-body' }, body),
      actions.length
        ? h('div', { class: `dialog-actions${actions.length >= 3 ? ' dialog-actions-many' : ''}` }, actions.map((a) => h('button', {
          class: `btn ${a.kind === 'primary' ? 'btn-primary' : a.kind === 'danger' ? 'btn-danger' : 'btn-ghost'}`,
          onclick: async () => {
            if (a.onClick) {
              const keep = await a.onClick();
              if (keep === false) return;
            }
            closeDialog();
          },
          disabled: a.disabled,
        }, a.label)))
        : null,
    ),
  );
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) closeDialog(); });
  document.addEventListener('keydown', onKeydown);
  openDialog = { overlay, onClose };
  document.body.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('show'));
  const focusable = overlay.querySelector('input, textarea, select, button');
  if (focusable) focusable.focus();
  return overlay;
}

function onKeydown(e) {
  if (e.key === 'Escape') closeDialog();
}

export function closeDialog() {
  if (!openDialog) return;
  const { overlay, onClose } = openDialog;
  openDialog = null;
  document.removeEventListener('keydown', onKeydown);
  overlay.classList.remove('show');
  setTimeout(() => overlay.remove(), 160);
  if (onClose) onClose();
}

// ------------------------------------------------------------------- toasts

let toastTimer = null;
export function toast(message, kind = 'info') {
  let el = document.getElementById('toast');
  if (!el) {
    el = h('div', { id: 'toast', class: 'toast' });
    document.body.appendChild(el);
  }
  el.className = `toast show ${kind}`;
  el.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast'; }, 3200);
}

// ------------------------------------------------------------------- timing

export function debounce(fn, wait) {
  let timer = null;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
  wrapped.flush = (...args) => { clearTimeout(timer); fn(...args); };
  return wrapped;
}

export const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

// ------------------------------------------------------------------- refresh

/** Ask the app shell to re-render (for local UI-only state such as accordions). */
export function requestRender() {
  window.dispatchEvent(new CustomEvent('90d:refresh'));
}

// --------------------------------------------------------------- dom swaps
// The shell re-renders by replacing the whole tree. Removing the focused input
// makes Chromium fire `blur`/`focusout` on the old (still connected) element,
// which used to run every blur-commit handler against a stale closure and feed
// a render loop (V17 §3). `withDomSwap` marks the synchronous replace so blur
// handlers can tell a render-caused blur from a real user blur; `isSwapBlur`
// also catches blurs fired on an element that has already been detached.

let domSwapDepth = 0;

export function withDomSwap(fn) {
  domSwapDepth += 1;
  try {
    return fn();
  } finally {
    domSwapDepth -= 1;
  }
}

export function isDomSwap() {
  return domSwapDepth > 0;
}

/** True when a blur is caused by a render replacing/removing the element. */
export function isSwapBlur(el) {
  return domSwapDepth > 0 || !el?.isConnected;
}
