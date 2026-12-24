// Keeps the whole app on the device so that it works offline. Raise VERSION with every release.
const VERSION = '3.0.0', PREFIX = 'noteringar-app-', CACHE = PREFIX + VERSION;
const FILES = ['./', 'index.html', 'app.css', 'manifest.webmanifest', 'lib/perfect-freehand.js',
  'js/app.js', 'js/ink.js', 'js/smooth.js', 'js/pens.js', 'js/ruler.js', 'js/table.js', 'js/page.js', 'js/files.js', 'js/clip.js', 'js/share.js', 'js/db.js', 'js/ui.js', 'js/settings.js', 'js/editor.js', 'js/library.js', 'js/panel.js', 'js/backup.js',
  'lib/pdfjs/fonts/FoxitDingbats.pfb', 'lib/pdfjs/fonts/FoxitFixed.pfb', 'lib/pdfjs/fonts/FoxitFixedBold.pfb', 'lib/pdfjs/fonts/FoxitFixedBoldItalic.pfb',
  'lib/pdfjs/fonts/FoxitFixedItalic.pfb', 'lib/pdfjs/fonts/FoxitSerif.pfb', 'lib/pdfjs/fonts/FoxitSerifBold.pfb', 'lib/pdfjs/fonts/FoxitSerifBoldItalic.pfb',
  'lib/pdfjs/fonts/FoxitSerifItalic.pfb', 'lib/pdfjs/fonts/FoxitSymbol.pfb', 'lib/pdfjs/fonts/LiberationSans-Bold.ttf', 'lib/pdfjs/fonts/LiberationSans-BoldItalic.ttf',
  'lib/pdfjs/fonts/LiberationSans-Italic.ttf', 'lib/pdfjs/fonts/LiberationSans-Regular.ttf', 'lib/pdfjs/iccs/CGATS001Compat-v2-micro.icc', 'lib/pdfjs/pdf.js',
  'lib/pdfjs/pdf.worker.js', 'lib/pdfjs/wasm/jbig2.wasm', 'lib/pdfjs/wasm/openjpeg.wasm', 'lib/pdfjs/wasm/qcms_bg.wasm',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', e => e.waitUntil(
  caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))));
self.addEventListener('message', e => { if (e.data === 'activate') self.skipWaiting(); });
// Other pages can share this address, so only this app's own old files are removed
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith(PREFIX) && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.open(CACHE).then(c => c.match(e.request, { ignoreSearch: true })).then(r => r || fetch(e.request)));
});
