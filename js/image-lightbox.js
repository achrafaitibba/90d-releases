// Full-screen image lightbox for the web client (docs/FEATURES_V15.md §3).
//
// Replaces the old image `dialog` previews: a fixed black overlay with the
// filename and close button on top, the image centred, and zoom controls at the
// bottom. Wheel zoom (0.5×–6×), double-click 1×↔2×, pointer drag pan, two-finger
// pinch, Escape / scrim click to close. No dependencies (CSP-safe).

import { h } from './dom.js';

const MIN_SCALE = 0.5;
const MAX_SCALE = 6;
const ZOOM_STEP = 1.2;
const DOUBLE_TAP_SCALE = 2;

function isDownloadable(src, downloadUrl) {
  return Boolean(downloadUrl) || /^(data:|blob:)/i.test(String(src || ''));
}

/**
 * Open the lightbox.
 *
 * @param {{
 *   src: string,
 *   name?: string,
 *   downloadUrl?: string|null,
 *   onClose?: (() => void)|null,
 * }} options
 * @returns {{ close: () => void } | null}
 */
export function openImageLightbox({
  src = '', name = '', downloadUrl = null, onClose = null,
} = {}) {
  if (!src) return null;

  const state = {
    scale: 1,
    x: 0,
    y: 0,
    pointers: new Map(),
    drag: null,
    pinch: null,
    downAt: null,
    scrimTimer: 0,
  };

  const img = h('img', {
    class: 'image-lightbox-img',
    alt: name || 'Image',
    src,
    draggable: 'false',
  });
  const zoomLabel = h('span', { class: 'image-lightbox-zoom', 'aria-live': 'polite', text: '100%' });
  const stage = h('div', { class: 'image-lightbox-stage' }, img);

  const apply = () => {
    img.style.transform = `translate(${Math.round(state.x)}px, ${Math.round(state.y)}px) scale(${state.scale})`;
    zoomLabel.textContent = `${Math.round(state.scale * 100)}%`;
    overlay.classList.toggle('is-zoomed', state.scale > 1);
  };

  const centre = () => {
    const rect = stage.getBoundingClientRect();
    return { cx: rect.left + rect.width / 2, cy: rect.top + rect.height / 2 };
  };

  /** Zoom so the point under (clientX, clientY) stays put (cursor anchoring). */
  const zoomAt = (nextScale, clientX, clientY) => {
    const target = Math.min(MAX_SCALE, Math.max(MIN_SCALE, nextScale));
    const { cx, cy } = centre();
    const x = Number.isFinite(clientX) ? clientX : cx;
    const y = Number.isFinite(clientY) ? clientY : cy;
    if (target === state.scale) return;
    // Local (unscaled) image coordinates under the anchor point.
    const localX = (x - cx - state.x) / state.scale;
    const localY = (y - cy - state.y) / state.scale;
    state.x = x - cx - localX * target;
    state.y = y - cy - localY * target;
    state.scale = target;
    apply();
  };

  const reset = () => {
    state.scale = 1;
    state.x = 0;
    state.y = 0;
    apply();
  };

  const close = () => {
    if (state.scrimTimer) {
      clearTimeout(state.scrimTimer);
      state.scrimTimer = 0;
    }
    document.removeEventListener('keydown', onKeydown);
    overlay.removeEventListener('wheel', onWheel);
    overlay.classList.remove('show');
    setTimeout(() => overlay.remove(), 160);
    if (onClose) onClose();
  };

  // ------------------------------------------------------------- wheel zoom
  function onWheel(event) {
    event.preventDefault();
    const factor = event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP;
    zoomAt(state.scale * factor, event.clientX, event.clientY);
  }

  // -------------------------------------------------------- keyboard / close
  function onKeydown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  }

  // ---------------------------------------------------------------- pointers
  const pointerDistance = () => {
    const [a, b] = [...state.pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  const pointerMidpoint = () => {
    const [a, b] = [...state.pointers.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };

  function onPointerDown(event) {
    if (event.button != null && event.button !== 0) return;
    if (event.target.closest?.('button, a')) return;
    state.downAt = { x: event.clientX, y: event.clientY };
    state.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    try { stage.setPointerCapture(event.pointerId); } catch { /* ignore */ }
    if (state.pointers.size === 1) {
      state.drag = { x: event.clientX, y: event.clientY, startX: state.x, startY: state.y };
    } else if (state.pointers.size === 2) {
      state.drag = null;
      state.pinch = { distance: pointerDistance(), scale: state.scale };
    }
  }

  function onPointerMove(event) {
    if (!state.pointers.has(event.pointerId)) return;
    state.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (state.pointers.size >= 2 && state.pinch && state.pinch.distance > 0) {
      const midpoint = pointerMidpoint();
      zoomAt(state.pinch.scale * (pointerDistance() / state.pinch.distance), midpoint.x, midpoint.y);
      return;
    }
    if (state.drag && state.scale > 1) {
      state.x = state.drag.startX + (event.clientX - state.drag.x);
      state.y = state.drag.startY + (event.clientY - state.drag.y);
      apply();
    }
  }

  function onPointerUp(event) {
    state.pointers.delete(event.pointerId);
    if (state.pointers.size === 0) {
      state.drag = null;
      state.pinch = null;
    } else if (state.pointers.size === 1) {
      // Keep panning with the remaining finger from its current position.
      state.pinch = null;
      const remaining = [...state.pointers.values()][0];
      state.drag = { x: remaining.x, y: remaining.y, startX: state.x, startY: state.y };
    }
    try { stage.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
  }

  function onDoubleClick(event) {
    if (event.target.closest?.('button, a')) return;
    // Cancel the pending scrim click so a double-click zooms instead of closing.
    if (state.scrimTimer) {
      clearTimeout(state.scrimTimer);
      state.scrimTimer = 0;
    }
    if (state.scale === 1) zoomAt(DOUBLE_TAP_SCALE, event.clientX, event.clientY);
    else reset();
  }

  function onScrimClick(event) {
    // Anything that is not the image or a control counts as the scrim: the
    // overlay, the stage around the image, the top/bottom bars and their labels.
    if (event.target.closest?.('.image-lightbox-img, button, a')) return;
    // A drag that started on the scrim must not turn into a close.
    const down = state.downAt;
    if (down && Math.hypot(event.clientX - down.x, event.clientY - down.y) > 6) return;
    // Small delay so a double-click (zoom) is not swallowed by the close.
    if (state.scrimTimer) clearTimeout(state.scrimTimer);
    state.scrimTimer = setTimeout(close, 260);
  }

  // ------------------------------------------------------------------- nodes
  const downloadHref = isDownloadable(src, downloadUrl) ? (downloadUrl || src) : null;
  const downloadLink = downloadHref
    ? h('a', {
      class: 'image-lightbox-btn image-lightbox-download',
      'data-lightbox-download': '',
      href: downloadHref,
      download: name || 'image',
      title: 'Download',
      text: '⬇ Download',
    })
    : null;

  const overlay = h('div', {
    class: 'image-lightbox',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': name ? `Image preview: ${name}` : 'Image preview',
  },
  h('div', { class: 'image-lightbox-top' },
    h('div', { class: 'image-lightbox-name', title: name || '', text: name || 'Image' }),
    h('button', {
      type: 'button',
      class: 'image-lightbox-btn image-lightbox-close',
      'data-lightbox-close': '',
      'aria-label': 'Close image preview',
      title: 'Close',
      text: '✕',
      onclick: close,
    })),
  stage,
  h('div', { class: 'image-lightbox-bar' },
    h('button', {
      type: 'button',
      class: 'image-lightbox-btn',
      'data-lightbox-zoom-out': '',
      'aria-label': 'Zoom out',
      title: 'Zoom out',
      text: '−',
      onclick: () => zoomAt(state.scale / ZOOM_STEP),
    }),
    zoomLabel,
    h('button', {
      type: 'button',
      class: 'image-lightbox-btn',
      'data-lightbox-zoom-in': '',
      'aria-label': 'Zoom in',
      title: 'Zoom in',
      text: '+',
      onclick: () => zoomAt(state.scale * ZOOM_STEP),
    }),
    h('button', {
      type: 'button',
      class: 'image-lightbox-btn',
      'data-lightbox-reset': '',
      'aria-label': 'Reset zoom to 1:1',
      title: 'Reset zoom',
      text: '1:1',
      onclick: reset,
    }),
    downloadLink));

  overlay.addEventListener('click', onScrimClick);
  overlay.addEventListener('wheel', onWheel, { passive: false });
  overlay.addEventListener('dblclick', onDoubleClick);
  overlay.addEventListener('pointerdown', onPointerDown);
  overlay.addEventListener('pointermove', onPointerMove);
  overlay.addEventListener('pointerup', onPointerUp);
  overlay.addEventListener('pointercancel', onPointerUp);
  document.addEventListener('keydown', onKeydown);

  document.body.appendChild(overlay);
  apply();
  requestAnimationFrame(() => overlay.classList.add('show'));
  return { close };
}
