import { $, saving } from './ui.js';
import { settings } from './settings.js';
import { hooks } from './panel.js';
import { flush, isOpen } from './editor.js';
import { show, open } from './library.js';

hooks.flush = flush;

// Safari and the home screen app keep separate storage on iPad and iPhone, and Safari may clear a site
// that is not used for a week. So notes should be written only in the installed app.
const ios = /iPad|iPhone/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
if (ios && !navigator.standalone) {
  $('install').hidden = false;
  $('anyway').onclick = () => { $('install').hidden = true; };
}

try {
  if (!settings.last || !await open(settings.last)) await saving(show());
} catch { $('library').hidden = false; }
navigator.storage?.persist?.();

if ('serviceWorker' in navigator) {
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').then(reg => {
    const offer = () => {
      if (!reg.waiting || !had) return;
      $('update').hidden = false;
      $('updateButton').onclick = async () => { await flush(); reg.waiting.postMessage('activate'); };
    };
    offer();
    reg.onupdatefound = () => { const w = reg.installing; w.onstatechange = () => { if (w.state === 'installed') offer(); }; };
    document.addEventListener('visibilitychange', () => { if (!document.hidden && !isOpen()) reg.update().catch(() => {}); });
  }).catch(e => console.warn('Offline-läget kunde inte slås på', e));
  let once = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !once) { once = true; location.reload(); } });
}
