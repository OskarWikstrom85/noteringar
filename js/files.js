// Pictures and PDF files: read from the database, kept ready while they are needed, and drawn.
import * as db from './db.js';
import { PAGE_W, PAGE_H, paperOf } from './page.js';

// Files that are not in the store, such as those of a template, can be lent for drawing until forget()
const lent = new Map();
export const lend = files => { for (const f of files) lent.set(f.id, f); };
const read = async id => lent.get(id) || db.file(id);

/* ---------- Pictures ---------- */
const images = new Map(); // file id -> { el } | { failed } | { wait }
export const imageOf = id => images.get(id);
function loadImage(id) {
  const have = images.get(id);
  if (have) return have.wait;
  const entry = {};
  entry.wait = (async () => {
    try {
      const f = await read(id);
      entry.el = await decode(new Blob([f.data], { type: f.type }));
    } catch { entry.failed = true; }
  })();
  images.set(id, entry);
  return entry.wait;
}
async function decode(blob) {
  const el = new Image(), url = URL.createObjectURL(blob);
  try {
    el.src = url;
    await new Promise((ok, no) => { el.onload = ok; el.onerror = () => no(new Error('Bilden går inte att läsa.')); });
    return el;
  } finally { URL.revokeObjectURL(url); }
}
// Chromium makes the file between two frames, and can wait for ever if nothing on the page moves: so ask for frames
const toBlob = (c, type, q) => new Promise((ok, no) => {
  let tick = requestAnimationFrame(function again() { tick = requestAnimationFrame(again); });
  c.toBlob(b => { cancelAnimationFrame(tick); b ? ok(b) : no(new Error('Bilden blev för stor för enheten.')); }, type, q);
});
export { toBlob };
// A picture as it is stored: turned the right way and at most 1800 pixels, which is sharp at full page width
export async function readImage(file) {
  const el = await decode(file), k = Math.min(1, 1800 / Math.max(el.naturalWidth, el.naturalHeight));
  const c = document.createElement('canvas'), x = c.getContext('2d');
  c.width = Math.max(1, Math.round(el.naturalWidth * k));
  c.height = Math.max(1, Math.round(el.naturalHeight * k));
  const size = { w: c.width, h: c.height };
  x.drawImage(el, 0, 0, c.width, c.height);
  let out = /png|webp|gif|svg/.test(file.type) ? await toBlob(c, 'image/png') : null; // may be see-through, or a screenshot
  if (!out || out.size > 3e6) {
    x.globalCompositeOperation = 'destination-over';
    x.fillStyle = '#fff';
    x.fillRect(0, 0, c.width, c.height);
    out = await toBlob(c, 'image/jpeg', 0.88);
  }
  c.width = c.height = 0;
  return { type: out.type, data: await out.arrayBuffer(), ...size };
}

/* ---------- PDF ---------- */
const LIB = new URL('../lib/pdfjs/', import.meta.url).href;
let lib, docs = new Map();
async function openPdf(data) {
  lib ||= import('../lib/pdfjs/pdf.js').then(m => { m.GlobalWorkerOptions.workerSrc = LIB + 'pdf.worker.js'; return m; });
  lib.catch(() => { lib = null; });
  const task = (await lib).getDocument({
    data: new Uint8Array(data), standardFontDataUrl: LIB + 'fonts/', wasmUrl: LIB + 'wasm/', iccUrl: LIB + 'iccs/',
    useWorkerFetch: true, isEvalSupported: false, enableXfa: false
  });
  try { return await task.promise; } catch (e) { task.destroy(); throw e; }
}
function docOf(id) {
  if (!docs.has(id)) {
    const d = read(id).then(f => openPdf(f.data.slice(0)));
    d.catch(() => docs.delete(id));
    docs.set(id, d);
  }
  return docs.get(id);
}
export async function countPages(data) {
  let doc;
  try { doc = await openPdf(data.slice(0)); }
  catch (e) { throw new Error(e?.name === 'PasswordException' ? 'PDF-filen är låst med lösenord och går inte att importera.' : 'PDF-filen går inte att läsa.'); }
  const n = doc.numPages;
  doc.loadingTask.destroy();
  return n;
}
// Draws a part of a PDF page. A page that isn't shaped like ours is fitted at the top, with room for notes under it.
let line = Promise.resolve(); // one at a time, which keeps the memory down
export function drawPdf(paper, scale, at = [0, 0, PAGE_W, PAGE_H], still = () => true) {
  const job = line.then(async () => {
    if (!still()) return null;
    const page = await (await docOf(paper.file)).getPage(paper.nr), one = page.getViewport({ scale: 1 });
    const k = Math.min(PAGE_W / one.width, PAGE_H / one.height), left = (PAGE_W - one.width * k) / 2;
    const c = document.createElement('canvas');
    c.width = Math.round(at[2] * scale);
    c.height = Math.round(at[3] * scale);
    await page.render({
      canvas: c, background: '#fff', viewport: page.getViewport({ scale: k * scale, offsetX: (left - at[0]) * scale, offsetY: -at[1] * scale })
    }).promise;
    page.cleanup();
    return { c, s: scale, at };
  });
  line = job.catch(() => {});
  return job;
}

/* ---------- A page's files ---------- */
export const isReady = (p, scale = 0) => p.strokes.every(s => s.tool !== 'image' || imageOf(s.file)?.el || imageOf(s.file)?.failed) &&
  (paperOf(p) !== 'pdf' || !!p.back && (p.back.failed || p.back.s > scale * 0.95));
// Fetches what drawPage needs. still() says whether anyone is waiting for the page any more.
export async function prepare(p, scale, still = () => true) {
  await Promise.all(p.strokes.filter(s => s.tool === 'image').map(s => loadImage(s.file)));
  if (paperOf(p) !== 'pdf' || p.back?.s > scale * 0.95) return;
  const paper = p.paper;
  let back;
  try { back = await drawPdf(paper, scale, undefined, still); } catch (e) { console.warn(e); back = { failed: true }; }
  if (!back) return;
  if (p.paper !== paper || !still()) { freePicture(back); return; }
  freePicture(p.back);
  p.back = back;
}
export function freePicture(b) { if (b?.c) b.c.width = b.c.height = 0; } // iOS gives the memory back only this way
export function dropBack(p) { freePicture(p.back); freePicture(p.sharp); p.back = p.sharp = null; }
export function forget() {
  images.clear();
  lent.clear();
  for (const d of docs.values()) d.then(x => x.loadingTask.destroy()).catch(() => {});
  docs = new Map();
}
