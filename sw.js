// Minimal service worker: cache the app shell so the web view opens fast and
// survives a flaky connection. Data always comes from Firestore.

// 22a5fe1 is stamped with the deploy commit so clients pick up new assets.
const VERSION = '90d-web-22a5fe1';
const SHELL = [
  './',
  './index.html',
  './assets/app.css',
  './assets/forms.css',
  './manifest.webmanifest',
  './icons/icon.svg',
  './js/main.js',
  './js/theme-boot.js',
  './js/config.js',
  './js/dates.js',
  './js/hijri.js',
  './js/date-picker.js',
  './js/image-lightbox.js',
  './js/logic.js',
  './js/snapshot.js',
  './js/store.js',
  './js/firebase.js',
  './js/auth-guard.js',
  './js/dom.js',
  './js/clipboard.js',
  './js/icons.js',
  './js/ticket-text.js',
  './js/attachments.js',
  './js/attachment-editor.js',
  './js/ticket-attachment-view.js',
  './js/free-slots.js',
  './js/free-hours-ui.js',
  './js/theme.js',
  './js/shell.js',
  './js/router.js',
  './js/components.js',
  './js/dayview.js',
  './js/day-dialogs.js',
  './js/demo.js',
  './js/screens/today.js',
  './js/screens/hobbies.js',
  './js/screens/detail.js',
  './js/screens/calendar.js',
  './js/screens/day.js',
  './js/screens/settings.js',
  './js/screens/signin.js',
  './js/screens/tomorrow.js',
  './js/screens/hobby-form.js',
  './js/screens/task-editor.js',
  './js/project-dialogs.js',
  './js/screens/projects.js',
  './js/screens/project-board.js',
  './js/screens/notes.js',
  './js/screens/note-editor.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== location.origin) return; // Firebase/Google Fonts: network only.
  event.respondWith(
    caches.match(request).then((cached) => cached || fetch(request).then((response) => {
      const copy = response.clone();
      caches.open(VERSION).then((cache) => cache.put(request, copy)).catch(() => {});
      return response;
    }).catch(() => caches.match('./index.html'))),
  );
});
