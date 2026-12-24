import { STANDARD, paintLive, pack, packLean } from './ink.js';
import { KINDS, leanOf } from './pens.js';
import { rulerOn, toggleRuler, drawRuler, onRuler, edgeAt, holdingRuler, holdRuler, followRuler, dropRuler, turnRuler } from './ruler.js';
import {
  PAGE_W, PAGE_H, PAPERS, FONT, LINE, paint, drawPage, drawPaper, paperOf, isInk, boxOf, boxAround, erases, itemAt, lassoed, moved, straighten,
  GRIDS, drawGrid, snap, snapMove, edgesOf
} from './page.js';
import { PAD, MOST, LEAST, linesOf, cellAt, cellBox, cellOf, contentsOf, relayout, addLine, dropLine, growRow, newTable, room } from './table.js';
import { isReady, prepare, drawPdf, freePicture, dropBack, lend, forget, readImage, countPages } from './files.js';
import { gather, plant } from './clip.js';
import { exportBox } from './share.js';
import * as db from './db.js';
import { $, h, icon, box, askText, askYes, menu, tell, toast, saving } from './ui.js';
import { settings, saveSettings, penFeel } from './settings.js';
import { openSettings } from './panel.js';

const GAP = 18, ERASER = 10;
const COLORS = {
  pen: [['#14203f', 'Svart'], ['#1f5fd6', 'Blå'], ['#d8344a', 'Röd'], ['#1c8a4c', 'Grön'], ['#e07a10', 'Orange']],
  marker: [['#ffe45c', 'Gul'], ['#a9ec8f', 'Grön'], ['#ffb3d1', 'Rosa'], ['#a5dcff', 'Blå'], ['#ffc98a', 'Orange']]
};
const SIZES = {
  pen: [[2, 'Extra tunn'], [3, 'Tunn'], [5, 'Mellan'], [10, 'Tjock']],
  marker: [[14, 'Tunn'], [24, 'Mellan'], [34, 'Tjock']],
  text: [[18, 'Liten text'], [24, 'Mellanstor text'], [36, 'Stor text']]
};
const SHAPES = [['line', 'Linje'], ['arrow', 'Pil'], ['rect', 'Rektangel'], ['ellipse', 'Ellips']];

const desk = $('desk'), base = $('base'), live = $('live');
const bctx = base.getContext('2d'), lctx = live.getContext('2d');
let note = null, pages = [];     // pages: { id, strokes, paper, bmp, back, sharp }; strokes holds every kind of item
let removed = new Map();          // deleted pages, kept while the note is open so that undo can bring them back
let past = [], future = [];       // { page, add, del, paper: [before, after] } or { before, after } (lists of page ids)
let view = { x: 0, y: 0, z: 1 };  // screen = page units * z + x, y
let vw = 0, vh = 0, dpr = 1, moving = false, frame = 0, nextN = 1, onLeave = null;
let queue = Promise.resolve();

export const isOpen = () => !!note;
export const flush = () => queue.catch(() => {});
const store = job => { queue = queue.catch(() => {}).then(() => saving(job())); queue.catch(() => {}); };

/* ---------- Open and close ---------- */
export async function openNote(id, leave) {
  const n = await db.note(id);
  if (!n || n.deleted) return false;
  const strokes = await db.strokesOf(id), byPage = new Map(n.pages.map(p => [p, []])), lost = [];
  nextN = 1;
  for (const s of strokes) {
    byPage.has(s.page) ? byPage.get(s.page).push(s) : lost.push(s.id); // lost: from pages deleted last time
    nextN = Math.max(nextN, s.n + 1);
  }
  note = n;
  onLeave = leave;
  pages = n.pages.map(p => ({ id: p, strokes: byPage.get(p), paper: n.papers?.[p] }));
  removed = new Map();
  past = [];
  future = [];
  if (lost.length) store(() => db.dropStrokes(lost));
  // Files nothing points to any more. They are kept until now so that undo could bring them back.
  const used = new Set([...pages.flatMap(p => p.strokes), ...pages.map(p => p.paper)].map(x => x?.file));
  const unused = (await db.fileIds(id)).filter(f => !used.has(f));
  if (unused.length) store(() => db.dropFiles(unused));
  $('noteTitle').textContent = n.title;
  $('library').hidden = true;
  $('editor').hidden = false;
  $('toast').hidden = true;
  settings.last = id;
  saveSettings();
  if (rulerOn()) toggleRuler();
  measure();
  const place = settings.places[id];
  view = { x: 0, y: 0, z: fitZoom() };
  if (place) view = { z: limitZoom(place.z), x: place.x, y: -place.top * limitZoom(place.z) };
  clamp();
  syncTools();
  render();
  return true;
}
export async function closeNote() {
  if (!note) return;
  endText();
  if (cur) abort();
  select(null);
  stopGlide();
  remember();
  settings.last = null;
  saveSettings();
  const leave = onLeave;
  for (const p of pages) freeBmp(p);
  note = null;
  pages = [];
  $('editor').hidden = true;
  forget();
  await flush();
  leave();
}
function remember() {
  if (!note) return;
  settings.places[note.id] = { z: view.z, x: view.x, top: -view.y / view.z };
  saveSettings();
}
addEventListener('pagehide', remember);
document.addEventListener('visibilitychange', () => { if (document.hidden) { endText(); remember(); } });

/* ---------- View ---------- */
const fitZoom = () => Math.min(vw / PAGE_W, 1.35);
const limitZoom = z => Math.max(fitZoom() * 0.5, Math.min(6, z));
const topOf = i => i * (PAGE_H + GAP);
const FOOT = 90; // room under the last page for the new page button
function clamp() {
  const w = PAGE_W * view.z, all = topOf(pages.length) * view.z + FOOT;
  view.x = w <= vw ? (vw - w) / 2 : Math.min(0, Math.max(vw - w, view.x));
  view.y = Math.min(0, Math.max(Math.min(0, vh - all), view.y));
}
function measure() {
  const w = desk.clientWidth, hh = desk.clientHeight, d = devicePixelRatio || 1;
  if (!w || !hh) return;
  const wasFit = !vw || Math.abs(view.z - fitZoom()) < 0.001, top = view.y / view.z;
  if (w === vw && hh === vh && d === dpr && base.width) return;
  [vw, vh, dpr] = [w, hh, d];
  for (const c of [base, live]) { c.width = Math.round(w * d); c.height = Math.round(hh * d); }
  view.z = wasFit ? fitZoom() : limitZoom(view.z);
  view.y = top * view.z;
  clamp();
}
const watcher = new ResizeObserver(() => { if (note) { measure(); render(); } });
watcher.observe(desk);

// A pinch or a scroll draws ready-made pictures of the pages; the ink is drawn sharp again when it stops.
const bmpScale = () => Math.min(fitZoom() * dpr, 2.05); // about 4 million pixels a page, which iPads manage
function bitmap(p) {
  if (p.bmp && p.bmp.ok) return p.bmp.c;
  const s = bmpScale(), c = p.bmp?.c || document.createElement('canvas');
  c.width = Math.round(PAGE_W * s);
  c.height = Math.round(PAGE_H * s);
  const x = c.getContext('2d');
  x.scale(s, s);
  drawPage(x, p, null, null, gridOver(x, p, dpr / s));
  p.bmp = { c, s, ok: true };
  return c;
}
function freeBmp(p) {
  freePicture(p.bmp);
  p.bmp = null;
  dropBack(p);
}
// Pictures and PDF pages are fetched when their page comes into view, and the page is drawn again when they are here.
function want(p) {
  if (p.wanted || isReady(p, bmpScale())) return;
  const near = () => { const i = pages.indexOf(p), [a, b] = visible(); return !!note && i >= a - 1 && i <= b + 1; };
  p.wanted = true;
  prepare(p, bmpScale(), near).then(() => {
    p.wanted = false;
    if (!pages.includes(p)) return dropBack(p);
    changed(p);
    if (near()) redraw();
  });
}
// Zoomed in, the part of a PDF page that shows is drawn once more in full sharpness.
function sharpen(i) {
  const p = pages[i], { x, y, z } = view, top = y + topOf(i) * z;
  if (paperOf(p) !== 'pdf' || !p.back?.c || z * dpr < p.back.s * 1.15) return;
  const x0 = Math.max(0, -x / z), y0 = Math.max(0, -top / z), x1 = Math.min(PAGE_W, (vw - x) / z), y1 = Math.min(PAGE_H, (vh - top) / z);
  const at = [x0, y0, x1 - x0, y1 - y0], s = p.sharp, e = 0.5;
  if (at[2] < 1 || at[3] < 1) return;
  if (s && s.s > z * dpr * 0.95 && s.at[0] <= x0 + e && s.at[1] <= y0 + e && s.at[0] + s.at[2] >= x1 - e && s.at[1] + s.at[3] >= y1 - e) return;
  const still = () => !!note && pages.includes(p) && !moving && view.x === x && view.y === y && view.z === z;
  drawPdf(p.paper, z * dpr, at, still).then(r => {
    if (!r) return;
    if (!still() || !p.back?.c) return freePicture(r);
    freePicture(p.sharp);
    p.sharp = r;
    redraw();
  }).catch(e => console.warn(e));
}
const changed = p => { if (p.bmp) p.bmp.ok = false; };
function visible() {
  const step = (PAGE_H + GAP) * view.z;
  return [Math.max(0, Math.floor(-view.y / step)), Math.min(pages.length - 1, Math.floor((vh - view.y) / step))];
}
const middlePage = () => Math.max(0, Math.min(pages.length - 1, Math.floor((vh / 2 - view.y) / ((PAGE_H + GAP) * view.z))));

// Things snap to this grid while it shows
const gridOver = (ctx, p, px) => settings.grid ? () => drawGrid(ctx, p, settings.gridSize, px) : null;
let warmTimer;
function render() {
  cancelAnimationFrame(frame);
  frame = 0;
  if (!note) return;
  const { x, y, z } = view, [first, last] = visible();
  bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  bctx.fillStyle = '#d5deef';
  bctx.fillRect(0, 0, vw, vh);
  for (let i = first; i <= last; i++) {
    const p = pages[i], top = y + topOf(i) * z;
    want(p);
    if (moving) { bctx.drawImage(bitmap(p), x, top, PAGE_W * z, PAGE_H * z); continue; }
    bctx.save();
    bctx.translate(x, top);
    bctx.scale(z, z);
    bctx.beginPath();
    bctx.rect(0, 0, PAGE_W, PAGE_H);
    bctx.clip();
    drawPage(bctx, p, [-x / z, -top / z, (vw - x) / z, (vh - top) / z], typing?.old ? new Set([typing.old]) : cur?.hide, gridOver(bctx, p, 1 / z));
    bctx.restore();
  }
  const foot = y + topOf(pages.length) * z + 14;
  $('addPage').hidden = foot > vh; // out of sight it must not take focus, or the browser scrolls the desk to it
  $('addPage').style.transform = `translate(${vw / 2}px, ${foot}px) translateX(-50%)`;
  $('where').textContent = `Sida ${middlePage() + 1} av ${pages.length}`;
  $('fit').textContent = Math.round(z / fitZoom() * 100) + ' %';
  $('fit').hidden = Math.abs(z / fitZoom() - 1) < 0.01;
  $('hint').hidden = pages.length > 1 || pages[0].strokes.length > 0 || paperOf(pages[0]) !== 'lined' || !!cur || !!typing;
  drawRuler(z, vw, vh);
  if (sel) scheduleLive();
  if (typing) placeText();
  clearTimeout(warmTimer);
  if (!moving) warmTimer = setTimeout(() => {
    if (cur || moving || !note) return;
    pages.forEach((p, i) => { if (i < first - 1 || i > last + 1) freeBmp(p); else if (isReady(p)) bitmap(p); else want(p); });
    for (let i = first; i <= last; i++) sharpen(i);
  }, 250);
}
const redraw = () => { if (!frame) frame = requestAnimationFrame(render); };
function showPage(i) {
  view.y = -topOf(i) * view.z;
  clamp();
  render();
}

/* ---------- Changes and history ---------- */
const pageById = id => pages.find(p => p.id === id);
function setPages(ids) {
  const known = new Map([...removed, ...pages.map(p => [p.id, p])]);
  if (sel && !ids.includes(sel.page.id)) select(null);
  for (const p of pages) if (!ids.includes(p.id)) { freeBmp(p); removed.set(p.id, p); }
  pages = ids.map(id => known.get(id) || { id, strokes: [] });
}
function apply(op, back) {
  if (op.after) {
    setPages(back ? op.before : op.after);
    const id = note.id, list = pages.map(p => p.id);
    const papers = papersNow();
    store(() => db.patchNote(id, { pages: list, papers, updated: Date.now() }));
    clamp();
  } else {
    const p = pageById(op.page), [add, del] = back ? [op.del, op.add] : [op.add, op.del];
    if (del.length) p.strokes = p.strokes.filter(s => !del.includes(s));
    if (add.length) p.strokes = p.strokes.concat(add).sort((a, b) => a.n - b.n);
    changed(p);
    const id = note.id;
    if (op.paper) {
      p.paper = op.paper[back ? 0 : 1];
      dropBack(p);
      const papers = papersNow();
      store(() => db.patchNote(id, { papers }));
    }
    store(() => db.saveInk(id, add, del));
  }
}
function remembered(op) {
  past.push(op);
  if (past.length > 300) past.shift();
  future = [];
  syncHistory();
}
function change(op) { apply(op); remembered(op); render(); }
function step(from, to, back) {
  if (!from.length || cur) return;
  select(null);
  const op = from.pop();
  apply(op, back);
  to.push(op);
  if (op.page) { // go to the change if it is out of sight
    const i = pages.findIndex(p => p.id === op.page), [a, b] = visible();
    if (i < a || i > b) showPage(i);
  }
  syncHistory();
  render();
}
const undo = () => step(past, future, true), redo = () => step(future, past, false);
function syncHistory() {
  $('undo').disabled = !past.length;
  $('redo').disabled = !future.length;
}
const pageIds = () => pages.map(p => p.id);
const papersNow = () => Object.fromEntries(pages.filter(p => p.paper).map(p => [p.id, p.paper]));
// Puts in new pages: list holds { id, strokes, paper }
function insertPages(at, list) {
  const before = pageIds(), after = [...before];
  after.splice(at, 0, ...list.map(p => p.id));
  for (const p of list) removed.set(p.id, p); // setPages finds them there
  change({ before, after });
}
function addPage(at) { // on the same paper as the page before it
  const last = pages[at - 1]?.paper;
  insertPages(at, [{ id: db.newId(), strokes: [], paper: last?.type === 'pdf' ? { type: settings.paper } : last }]);
}
function deletePage(id) {
  const before = pageIds();
  let after = before.filter(p => p !== id);
  if (!after.length) after = [db.newId()]; // a note always has a page
  change({ before, after });
}
function movePage(id, by) {
  const before = pageIds(), after = [...before], i = after.indexOf(id);
  after.splice(i + by, 0, ...after.splice(i, 1));
  change({ before, after });
}

/* ---------- Pen ---------- */
let cur = null; // the stroke or erasing in progress
let rect = null, penAt = -1e9;
const r2 = n => Math.round(n * 100) / 100;
const pageAt = (x, y) => {
  const px = (x - view.x) / view.z, py = (y - view.y) / view.z, i = Math.floor(py / (PAGE_H + GAP));
  return px >= 0 && px <= PAGE_W && i >= 0 && i < pages.length && py - topOf(i) <= PAGE_H ? i : -1;
};
const pointOf = e => {
  let x = e.clientX - rect.left, y = e.clientY - rect.top;
  if (cur.edge) [x, y] = cur.edge(x, y);
  const p = [r2((x - view.x) / view.z), r2((y - view.y) / view.z - topOf(cur.index)), Math.round((e.pressure || 0) * 1000) / 1000];
  if (cur.leans) p.push(leanOf(e));
  return p;
};
// Where a corner of a shape goes: on the grid when there is one
const onGrid = (p, page) => settings.grid ? [0, 1].map(k => snap(p[k], k, page, settings.gridSize)) : p.slice(0, 2);

function start(e) {
  rect = live.getBoundingClientRect();
  if (moving) settle();
  const tool = e.buttons & 32 ? 'eraser' : settings.tool;
  if (tool === 'lasso' && grab(e)) return;
  select(null);
  const index = pageAt(e.clientX - rect.left, e.clientY - rect.top);
  if (index < 0) return;
  const page = pages[index];
  cur = { id: e.pointerId, type: e.pointerType, index, page, t0: e.timeStamp, guess: [] };
  const pen = tool === 'pen';
  if (pen || tool === 'marker') {
    cur.edge = edgeAt(e.clientX - rect.left, e.clientY - rect.top, (pen ? settings.penSize : settings.markerSize) * view.z * 0.45);
    cur.leans = pen && settings.kind === 'pencil' && e.pointerType === 'pen';
  }
  const p = pointOf(e);
  if (tool === 'lasso') cur.loop = [p];
  else if (tool === 'text') cur.tap = p;
  else if (tool === 'shape') cur.shape = { tool, kind: settings.shape, color: settings.penColor, size: settings.penSize, a: onGrid(p, page), b: onGrid(p, page) };
  else if (tool === 'eraser') {
    Object.assign(cur, { erase: true, at: p, before: page.strokes });
    eraseTo(p);
  } else {
    cur.pts = [p];
    cur.stroke = {
      tool, ...pen && settings.kind !== 'ball' && { kind: settings.kind }, color: pen ? settings.penColor : settings.markerColor, size: pen ? settings.penSize : settings.markerSize,
      z: r2(view.z), sim: e.pointerType !== 'pen', pen: penFeel()
    };
    live.classList.toggle('marker', !pen);
    $('hint').hidden = true;
    scheduleLive();
  }
}
function eraseTo(b) {
  const a = cur.at, left = cur.page.strokes.filter(s => !erases(s, a, b, ERASER / view.z));
  cur.at = b;
  if (left.length !== cur.page.strokes.length) { cur.page.strokes = left; changed(cur.page); redraw(); }
}
function move(e) {
  // The browser sends one event per frame; the samples in between are in the coalesced list.
  let list = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
  if (!list.length) list = [e];
  if (cur.erase) { for (const c of list) eraseTo(pointOf(c)); return; }
  if (cur.tap) { const p = pointOf(e); cur.far ||= Math.hypot(p[0] - cur.tap[0], p[1] - cur.tap[1]) * view.z > 10; return; }
  if (cur.loop) { for (const c of list) cur.loop.push(pointOf(c)); scheduleLive(); return; }
  if (cur.shape) { cur.shape = { ...cur.shape, b: onGrid(straighten(cur.shape.kind, cur.shape.a, pointOf(e).slice(0, 2)), cur.page) }; scheduleLive(); return; }
  if (cur.drag) { drag(pointOf(e)); return; }
  const pts = cur.pts;
  for (const c of list) {
    const p = pointOf(c), q = pts[pts.length - 1];
    if (!p[2]) p[2] = e.pressure || q[2];
    if (p[0] !== q[0] || p[1] !== q[1]) pts.push(p);
    else q[2] = Math.max(q[2], p[2]);
  }
  const end = pts[pts.length - 1];
  cur.guess = settings.predict && e.getPredictedEvents
    ? e.getPredictedEvents().slice(0, 2).map(c => { const p = pointOf(c); p[2] = end[2]; if (cur.leans) p[3] = end[3]; return p; }) : [];
  scheduleLive();
}
function finish() {
  const c = cur;
  cur = null;
  if (c.tap) { if (!c.far) writeAt(c.index, c.tap); return; }
  if (c.drag) { drop(c); return; }
  if (c.loop) { pickOut(c.index, c.loop); return; }
  if (c.shape) {
    clearLive();
    const { a, b } = c.shape;
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) * view.z > 6) change({ page: c.page.id, add: [{ id: db.newId(), note: note.id, page: c.page.id, n: nextN++, ...c.shape }], del: [] });
    else render();
    return;
  }
  if (c.erase) {
    const left = c.page.strokes, del = c.before.filter(s => !left.includes(s));
    if (!del.length) return;
    c.page.strokes = c.before;
    change({ page: c.page.id, add: [], del });
    return;
  }
  const s = { id: db.newId(), note: note.id, page: c.page.id, n: nextN++, ...c.stroke, pts: pack(c.pts) }, lean = packLean(c.pts);
  if (lean) s.lean = lean;
  const op = { page: c.page.id, add: [s], del: [] };
  apply(op);
  remembered(op);
  // The new stroke goes on top of what is there, so nothing else needs to be drawn again
  onPage(bctx, c.index, () => paint(bctx, s));
  clearLive();
  clearTimeout(warmTimer);
  warmTimer = setTimeout(() => { if (!cur && !moving && note && isReady(c.page)) bitmap(c.page); }, 600);
}
function abort() {
  if (cur.erase) { cur.page.strokes = cur.before; changed(cur.page); }
  cur = null;
  if (sel) scheduleLive();
  clearLive();
  render();
}
function onPage(ctx, index, draw) {
  ctx.save();
  ctx.setTransform(dpr * view.z, 0, 0, dpr * view.z, dpr * view.x, dpr * (view.y + topOf(index) * view.z));
  ctx.beginPath();
  ctx.rect(0, 0, PAGE_W, PAGE_H);
  ctx.clip();
  draw();
  ctx.restore();
}
let liveFrame = 0, dirty = null; // the part of the live layer that holds ink
const scheduleLive = () => { if (!liveFrame) liveFrame = requestAnimationFrame(drawLive); };
function clearLive() {
  if (!dirty) return;
  lctx.setTransform(1, 0, 0, 1, 0, 0);
  lctx.clearRect(...dirty);
  dirty = null;
}
function drawLive() {
  liveFrame = 0;
  clearLive();
  if (cur?.loop || cur?.shape || cur?.drag || (sel && !cur)) { drawOver(); return; }
  if (!cur?.stroke) return;
  for (const p of cur.pts.slice(cur.seen || 0)) {
    const b = cur.box ||= [p[0], p[1], p[0], p[1]];
    b[0] = Math.min(b[0], p[0]); b[1] = Math.min(b[1], p[1]); b[2] = Math.max(b[2], p[0]); b[3] = Math.max(b[3], p[1]);
  }
  cur.seen = cur.pts.length;
  const k = dpr * view.z, m = (cur.stroke.size + 6) * k + 60 * dpr, b = cur.box, top = view.y + topOf(cur.index) * view.z;
  dirty = [b[0] * k + view.x * dpr - m, b[1] * k + top * dpr - m, (b[2] - b[0]) * k + 2 * m, (b[3] - b[1]) * k + 2 * m].map(Math.round);
  onPage(lctx, cur.index, () => paintLive(lctx, cur.stroke, cur.guess.length ? cur.pts.concat(cur.guess) : cur.pts));
}

/* ---------- Lasso ---------- */
let sel = null;  // { page, items, box, table, cell }: what is picked out. table is there when it is one table with what is in it.
let clip = null; // what was last copied; it stays until the app is closed, so it can be put in another note
const EDGE = 8, GRIP = 22; // screen px: room around the box, and how near a corner counts as on it
const indexOf = page => pages.indexOf(page);
function select(page, items, cell) {
  const had = sel, tables = page ? items.filter(s => s.tool === 'table') : [];
  let table;
  if (tables.length === 1) {
    const inside = contentsOf(tables[0], page.strokes);
    if (items.every(s => s === tables[0] || inside.includes(s))) { table = tables[0]; items = [table, ...inside]; }
  }
  sel = page && items.length ? { page, items, table, box: table ? boxOf(table) : boxAround(items) } : null;
  if (table) sel.cell = [Math.min(cell?.[0] ?? 1e9, table.rows.length - 1), Math.min(cell?.[1] ?? 1e9, table.cols.length - 1)];
  if (!had && !sel) return;
  if (!sel) clearLive(); else scheduleLive();
  actions();
}
const corners = b => {
  const e = EDGE / view.z, [x0, y0, x1, y1] = [b[0] - e, b[1] - e, b[2] + e, b[3] + e];
  const list = [[x1, y1, x0, y0], [x0, y0, x1, y1], [x1, y0, x0, y1], [x0, y1, x1, y0]]; // the corner, and the one across that stays put
  return Math.min(x1 - x0, y1 - y0) * view.z < 70 ? list.slice(0, 1) : list; // a small box needs its middle for moving
};
// Starts moving or resizing if the pen or finger came down on the box
function grab(e) {
  const index = sel ? indexOf(sel.page) : -1;
  if (index < 0) return false;
  cur = { id: e.pointerId, type: e.pointerType, index, page: sel.page, t0: e.timeStamp };
  const p = pointOf(e), g = GRIP / view.z, b = sel.box, m = EDGE / view.z;
  const corner = corners(b).find(c => Math.hypot(p[0] - c[0], p[1] - c[1]) < g);
  if (!corner && (p[0] < b[0] - m || p[0] > b[2] + m || p[1] < b[1] - m || p[1] > b[3] + m)) { cur = null; return false; }
  cur.drag = { from: p, corner, line: !corner && sel.table && lineAt(sel.table, p), t: null };
  return true;
}
// The line in a table that the pen came down on, but not the first ones: those move the whole table
function lineAt(t, p) {
  const l = linesOf(t), near = 9 / view.z;
  for (const [key, k] of [['cols', 0], ['rows', 1]]) {
    const i = l[key].findIndex((v, n) => n && Math.abs(p[k] - v) < near);
    if (i > 0) return { key, k, i: i - 1 };
  }
  return null;
}
function dragTable(dx, dy) { // a line changes one row or column, a corner changes them all
  const t = sel.table, { corner, line } = cur.drag, by = [dx, dy], b = sel.box, next = {};
  const aim = (v, k) => settings.grid ? snap(v, k, sel.page, settings.gridSize) : v;
  if (line) {
    const { key, k, i } = line, from = linesOf(t)[key][i], most = room(t, key) - t[key].reduce((a, v) => a + v, 0) + t[key][i];
    const size = Math.min(most, Math.max(LEAST[key] * 0.75, aim(from + t[key][i] + by[k], k) - from));
    next[key] = t[key].map((v, n) => n === i ? size : v);
  } else ['cols', 'rows'].forEach((key, k) => {
    const far = corner[k] > corner[k + 2], still = far ? b[k] : b[k + 2], old = b[k + 2] - b[k], least = LEAST[key] * 0.75 * t[key].length;
    const size = Math.max(least, Math.min(far ? room(t, key) : still - 4, Math.abs(aim((far ? b[k + 2] : b[k]) + by[k], k) - still)));
    next[key] = t[key].map(v => v * size / old);
    if (!far) next[k ? 'y' : 'x'] = still - size;
  });
  const r = relayout(t, sel.page.strokes, next);
  cur.drag.t = { items: r.items };
}
function drag(p) {
  const { from, corner, t } = cur.drag, b = sel.box, dx = p[0] - from[0], dy = p[1] - from[1];
  if (!t) {
    if (Math.hypot(dx, dy) * view.z < 4) return;
    cur.hide = new Set(sel.items);
    $('actions').hidden = true;
    redraw();
  }
  if (sel.table && (corner || cur.drag.line)) { dragTable(dx, dy); scheduleLive(); return; }
  const e = settings.grid && edgesOf(sel.items), G = settings.gridSize;
  if (corner && e) {
    // The corner that is held lands on the grid, and the one across from it stays where it is
    const right = corner[0] > corner[2], low = corner[1] > corner[3], ax = right ? e[0] : e[2], ay = low ? e[1] : e[3], hx = right ? e[2] : e[0], hy = low ? e[3] : e[1];
    const w = hx - ax, hh = hy - ay, one = sel.items.length === 1 && sel.items[0];
    if (one.tool === 'shape') { // a shape can change its proportions
      const to = (v, size, a, k) => { // a flat line has no height to change
        if (Math.abs(size) < 1) return () => a;
        let at = snap(v, k, sel.page, G);
        if ((at - a) * size <= 0) at = a + Math.sign(size) * G;
        return x => a + (x - a) * (at - a) / size;
      };
      const X = to(hx + dx, w, ax, 0), Y = to(hy + dy, hh, ay, 1);
      cur.drag.t = { items: [{ ...one, id: db.newId(), a: [X(one.a[0]), Y(one.a[1])], b: [X(one.b[0]), Y(one.b[1])] }] };
    } else {
      const free = Math.max(0.02, ((hx + dx - ax) * w + (hy + dy - ay) * hh) / (w * w + hh * hh)), big = Math.max(b[2] - b[0], b[3] - b[1]);
      const fits = [Math.abs(w) > 1 && (snap(ax + w * free, 0, sel.page, G) - ax) / w, Math.abs(hh) > 1 && (snap(ay + hh * free, 1, sel.page, G) - ay) / hh].filter(k => k > 0.02);
      const k = fits.sort((p, q) => Math.abs(p - free) - Math.abs(q - free))[0] || free;
      cur.drag.t = { k: Math.max(12 / big, Math.min(8, 2 * PAGE_H / big, k)), ox: ax, oy: ay, dx: 0, dy: 0 };
    }
  } else if (corner) {
    const [cx, cy, ox, oy] = corner, w = cx - ox, hh = cy - oy;
    const k = ((cx + dx - ox) * w + (cy + dy - oy) * hh) / (w * w + hh * hh), big = Math.max(b[2] - b[0], b[3] - b[1]);
    cur.drag.t = { k: Math.max(12 / big, Math.min(8, 2 * PAGE_H / big, k)), ox, oy, dx: 0, dy: 0 };
  } else { // the middle of the box stays on the page, so that nothing can get lost outside it
    const mx = (b[0] + b[2]) / 2, my = (b[1] + b[3]) / 2;
    cur.drag.t = { k: 1, ox: 0, oy: 0, dx: Math.max(-mx, Math.min(PAGE_W - mx, dx)), dy: Math.max(-my, Math.min(PAGE_H - my, dy)) };
    if (e) { const t = cur.drag.t; [t.dx, t.dy] = snapMove(e, t.dx, t.dy, sel.page, G); }
  }
  scheduleLive();
}
function swapFor(items) { // the picked out items are replaced by these, and stay picked out
  const { page, items: old } = sel;
  const { cell } = sel;
  change({ page: page.id, add: items.filter(s => !old.includes(s)), del: old.filter(s => !items.includes(s)) });
  select(page, items, cell);
}
function drop(c) {
  const t = c.drag.t;
  if (!t && sel.table) { select(sel.page, sel.items, cellAt(sel.table, ...c.drag.from) || sel.cell); return; } // a tap picks a cell
  if (t?.items) swapFor(t.items);
  else if (t && (t.k !== 1 || t.dx || t.dy)) swapFor(sel.items.map(s => moved(s, t)));
  else { scheduleLive(); if (t) render(); } // it snapped back to where it was
}
function pickOut(index, loop) {
  const page = pages[index], [x0, y0, x1, y1] = loop.reduce((a, p) => [Math.min(a[0], p[0]), Math.min(a[1], p[1]), Math.max(a[2], p[0]), Math.max(a[3], p[1])], [1e9, 1e9, -1e9, -1e9]);
  const one = Math.max(x1 - x0, y1 - y0) * view.z < 8; // a tap picks out what is under it
  const items = one ? [itemAt(page.strokes, loop[0], 10 / view.z)].filter(Boolean) : lassoed(page.strokes, loop);
  clearLive();
  select(page, items, one && items[0]?.tool === 'table' ? cellAt(items[0], ...loop[0]) : null);
  render();
}
function drawOver() {
  dirty = [0, 0, live.width, live.height];
  const px = 1 / view.z;
  if (cur?.shape) { onPage(lctx, cur.index, () => paint(lctx, cur.shape)); return; }
  if (cur?.loop) {
    onPage(lctx, cur.index, () => {
      lctx.beginPath();
      for (const p of cur.loop) lctx.lineTo(...p);
      lctx.fillStyle = 'rgb(31 95 214/.08)';
      lctx.fill();
      lctx.strokeStyle = '#1f5fd6';
      lctx.lineWidth = 2 * px;
      lctx.setLineDash([7 * px, 6 * px]);
      lctx.stroke();
    });
    return;
  }
  const index = indexOf(sel.page), t = cur?.drag?.t;
  const frameIt = () => {
    lctx.setTransform(dpr * view.z, 0, 0, dpr * view.z, dpr * view.x, dpr * (view.y + topOf(index) * view.z));
    const at = t && !t.items ? (x, y) => [t.ox + (x - t.ox) * t.k + t.dx, t.oy + (y - t.oy) * t.k + t.dy] : (x, y) => [x, y];
    const table = t?.items?.find(s => s.tool === 'table') || (!t && sel.table), box = t?.items ? table ? boxOf(table) : boxAround(t.items) : [...at(sel.box[0], sel.box[1]), ...at(sel.box[2], sel.box[3])], [x0, y0, x1, y1] = box, e = EDGE * px;
    lctx.strokeStyle = '#1f5fd6';
    lctx.lineWidth = 1.5 * px;
    lctx.setLineDash([6 * px, 5 * px]);
    lctx.strokeRect(x0 - e, y0 - e, x1 - x0 + 2 * e, y1 - y0 + 2 * e);
    lctx.setLineDash([]);
    if (table) {
      const l = linesOf(table);
      if (!t) {
        const [cx0, cy0, cx1, cy1] = cellBox(table, sel.cell);
        lctx.fillStyle = 'rgb(31 95 214/.13)';
        lctx.fillRect(cx0, cy0, cx1 - cx0, cy1 - cy0);
      }
      lctx.fillStyle = '#1f5fd6'; // marks where the lines can be pulled
      for (const x of l.cols.slice(1, -1)) lctx.fillRect(x - 3 * px, y0 - 14 * px, 6 * px, 12 * px);
      for (const y of l.rows.slice(1, -1)) lctx.fillRect(x0 - 14 * px, y - 3 * px, 12 * px, 6 * px);
    }
    lctx.fillStyle = '#fff';
    lctx.lineWidth = 2 * px;
    for (const [cx, cy] of corners([x0, y0, x1, y1])) { lctx.beginPath(); lctx.arc(cx, cy, 7 * px, 0, 7); lctx.fill(); lctx.stroke(); }
  };
  if (t?.items) onPage(lctx, index, () => { for (const s of t.items) paint(lctx, s); });
  else if (t) onPage(lctx, index, () => {
    lctx.translate(t.ox + t.dx, t.oy + t.dy);
    lctx.scale(t.k, t.k);
    lctx.translate(-t.ox, -t.oy);
    for (const s of sel.items) paint(lctx, s);
  });
  lctx.save();
  frameIt();
  lctx.restore();
  if (!cur) placeActions(index);
}
/* What can be done with it: a row of buttons over or under the box */
function placeActions(index) {
  const el = $('actions'), z = view.z, top = view.y + topOf(index) * z, b = sel.box;
  el.hidden = false;
  const w = el.offsetWidth, hh = el.offsetHeight, over = top + b[1] * z - hh - 24, under = top + b[3] * z + 24;
  const x = Math.max(8, Math.min(vw - w - 8, view.x + (b[0] + b[2]) / 2 * z - w / 2));
  const y = over > 8 ? over : under + hh < vh - 8 ? under : 8;
  el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
}
function changeTable(r, cell, mode) {
  if (!r) { toast('Det får inte plats fler på sidan'); return; }
  const { page } = sel;
  change({ page: page.id, add: r.add, del: r.del });
  select(page, r.items, cell);
  actions(mode);
}
function actions(mode) {
  const el = $('actions');
  syncPaste();
  if (!sel) { el.hidden = true; return; }
  const { page, items } = sel, b = (label, onclick, cls) => h('button', { onclick, class: cls }, label);
  if (mode === 'rows' || mode === 'cols') {
    const t = sel.table, all = page.strokes, k = mode === 'rows' ? 0 : 1, at = sel.cell[k], many = t[mode].length;
    const to = i => { const c = [...sel.cell]; c[k] = i; return c; };
    const [before, after, away] = k ? ['Till vänster', 'Till höger', 'Ta bort kolumnen'] : ['Ovanför', 'Under', 'Ta bort raden'];
    const drop = b(away, () => changeTable(dropLine(t, all, mode, at), to(Math.min(at, many - 2)), mode), 'red');
    drop.disabled = many < 2;
    el.replaceChildren(h('span', {}, k ? 'Ny kolumn:' : 'Ny rad:'), b(before, () => changeTable(addLine(t, all, mode, at, at), to(at), mode)),
      b(after, () => changeTable(addLine(t, all, mode, at + 1, at), to(at + 1), mode)), drop, b('Tillbaka', () => { actions(); scheduleLive(); }));
    scheduleLive();
    return;
  }
  const colors = mode;
  if (colors) {
    el.replaceChildren(...COLORS[colors].map(([c, name]) => {
      const s = h('button', { class: 'swatch', 'aria-label': name, onclick: () => {
        swapFor(items.map(i => i.tool === 'image' || (sel.table && i !== sel.table) || (i.tool === 'marker') !== (colors === 'marker') ? i : { ...i, id: db.newId(), color: c }));
      } }, h('i'));
      s.style.color = c;
      return s;
    }), b('Tillbaka', () => { actions(); scheduleLive(); }));
    scheduleLive();
    return;
  }
  const inks = items.filter(s => s.tool !== 'image'), text = items.length === 1 && items[0].tool === 'text' && items[0];
  const cut = () => change({ page: page.id, add: [], del: items });
  el.replaceChildren(...[
    text && b('Ändra text', () => { pick('text'); write(indexOf(page), text); }),
    sel.table && b('Rad', () => actions('rows')), sel.table && b('Kolumn', () => actions('cols')),
    inks.length && b('Färg', () => actions(inks.every(s => s.tool === 'marker') ? 'marker' : 'pen')),
    b('Kopiera', () => copy(items, 'Kopierat. Klistra in på valfri sida.')),
    b('Klipp ut', async () => { if (await copy(items, 'Urklippt. Klistra in på valfri sida.')) { select(null); cut(); } }),
    b('Ta bort', () => { select(null); cut(); }, 'red')
  ].filter(Boolean));
}
async function copy(items, said) {
  try { clip = await gather(items); } catch { toast('Det gick inte att kopiera'); return false; }
  syncPaste();
  toast(said);
  return true;
}
const syncPaste = () => { $('paste').hidden = settings.tool !== 'lasso' || !clip; };
// Where new things go: the middle of what shows of the page
function spot() {
  const index = middlePage(), top = view.y + topOf(index) * view.z;
  const mid = (a, b) => (a + b) / 2;
  return {
    index, x: mid(Math.max(0, -view.x / view.z), Math.min(PAGE_W, (vw - view.x) / view.z)),
    y: mid(Math.max(0, -top / view.z), Math.min(PAGE_H, (vh - top) / view.z))
  };
}
async function putIn(made, index) { // files first, so that no item can point to a file that isn't there
  const id = note.id, page = pages[index];
  if (made.files.length) try { await saving(db.putFiles(made.files)); } catch { return; }
  if (note?.id !== id || !pages.includes(page) || cur) return;
  pick('lasso');
  change({ page: page.id, add: made.items, del: [] });
  select(page, made.items);
}
$('paste').onclick = () => {
  const b = boxAround(clip.items), { index, x, y } = spot();
  const t = { k: 1, ox: 0, oy: 0, dx: x - (b[0] + b[2]) / 2, dy: y - (b[1] + b[3]) / 2 }, e = settings.grid && edgesOf(clip.items);
  if (e) [t.dx, t.dy] = snapMove(e, t.dx, t.dy, pages[index], settings.gridSize);
  putIn(plant({ ...clip, items: clip.items.map(s => moved(s, t)) }, note.id, pages[index].id, () => nextN++), index);
};

/* ---------- Text ---------- */
let typing = null; // { index, page, old, el, x, y, w, color, size }
let swallow = false; // the tap that ended the writing must not start a new text
function writeAt(index, p) {
  if (swallow) return;
  const texts = pages[index].strokes.filter(s => s.tool === 'text'), old = itemAt(texts, p, 6);
  const table = !old && pages[index].strokes.findLast(s => s.tool === 'table' && cellAt(s, ...p));
  if (!table) return write(index, old, p);
  const cell = cellAt(table, ...p), [x0, y0, x1, y1] = cellBox(table, cell), tall = settings.textSize * LINE;
  const there = texts.find(s => String(cellOf(table, s)) === String(cell));
  write(index, there, p, { x: x0 + PAD, y: y0 + Math.max(0, Math.min(PAD, (y1 - y0 - tall) / 2)), w: x1 - x0 - 2 * PAD });
}
function write(index, old, p, cell) { // cell is where the text goes in a table
  const size = old?.size || settings.textSize, el = h('textarea', { 'aria-label': 'Text', rows: 1, autocapitalize: 'sentences', spellcheck: 'false' });
  select(null);
  const x = old ? old.x : cell ? cell.x : Math.max(8, Math.min(PAGE_W - 140, p[0])), y = old ? old.y : cell ? cell.y : Math.max(0, Math.min(PAGE_H - size * LINE, p[1] - size * LINE / 2));
  typing = { index, page: pages[index], old, el, x, y, w: old?.w || cell?.w || PAGE_W - x - 20, color: old?.color || settings.textColor, size };
  if (old) {
    settings.textColor = old.color;
    el.value = old.text;
  }
  el.oninput = placeText;
  $('desk').append(el);
  syncTools();
  placeText();
  render();
  el.focus({ preventScroll: true });
  el.setSelectionRange(el.value.length, el.value.length);
}
function placeText() {
  const { el, index, x, y, w, color, size } = typing;
  const font = Math.max(16, size), k = view.z * size / font; // iOS zooms the whole page if the letters are under 16 px
  Object.assign(el.style, {
    fontSize: font + 'px', fontFamily: FONT, lineHeight: LINE, color, width: w * font / size + 'px', height: 'auto',
    transform: `translate(${view.x + x * view.z}px, ${view.y + (topOf(index) + y) * view.z}px) scale(${k})`
  });
  el.style.height = el.scrollHeight + 'px';
}
function endText() {
  if (!typing) return;
  const { page, old, el, x, y, w, color, size } = typing, text = el.value.replace(/\s+$/, '');
  typing = null;
  el.remove();
  scrollTo(0, 0); // iOS moves the page to make room for the keyboard
  if (!pages.includes(page)) return;
  if (old && old.text === text && old.color === color && old.size === size) { render(); return; }
  if (!text.trim() && !old) { render(); return; }
  const s = { tool: 'text', text, color, size, x, y, w };
  if (!text.trim()) { change({ page: page.id, add: [], del: [old] }); return; }
  const made = { id: db.newId(), note: note.id, page: page.id, n: old?.n || nextN++, ...s }, all = [...page.strokes.filter(i => i !== old), made];
  const table = all.findLast(i => i.tool === 'table' && cellOf(i, made)), r = table && growRow(table, all, made);
  const add = r ? r.add : [], del = r ? r.del : [];
  // The new text itself was never saved, so it must not be on the list of what to take away
  change({ page: page.id, add: del.includes(made) ? add : [...add, made], del: [...del.filter(i => i !== made), ...old ? [old] : []] });
}
document.addEventListener('pointerdown', e => {
  swallow = false;
  if (!typing || e.target === typing.el || e.target.closest?.('#colors, #sizes')) return;
  swallow = e.target === live;
  endText();
}, true);

/* ---------- New table ---------- */
const tableBox = () => box('Tabell', done => {
  const n = { rows: 4, cols: 3 }, c = h('canvas', { class: 'tablepad', width: 720, height: 420, 'aria-hidden': 'true' }), x = c.getContext('2d'), show = [];
  const make = () => newTable(n.rows, n.cols, settings.grid && settings.gridSize);
  const draw = () => {
    const t = make(), wide = t.cols[0] * n.cols, tall = t.rows[0] * n.rows, k = Math.min(1, 680 / wide, 380 / tall);
    x.clearRect(0, 0, 720, 420);
    x.save();
    x.translate((720 - wide * k) / 2, (420 - tall * k) / 2);
    x.scale(k, k);
    paint(x, { ...t, size: 1.5 / k });
    x.restore();
    show.forEach(f => f());
  };
  const count = (key, label, one) => {
    const out = h('output', { id: 'count-' + key }), by = d => () => { n[key] += d; draw(); };
    const less = h('button', { 'aria-label': `En ${one} mindre`, onclick: by(-1) }, icon('minus')), more = h('button', { 'aria-label': `En ${one} till`, onclick: by(1) }, icon('plus'));
    show.push(() => { out.textContent = n[key]; less.disabled = n[key] < 2; more.disabled = n[key] >= MOST[key]; });
    return h('div', { class: 'count' }, h('b', {}, label), less, out, more);
  };
  const content = [count('rows', 'Rader', 'rad'), count('cols', 'Kolumner', 'kolumn'), c,
    h('p', { class: 'small' }, 'Du kan ändra tabellen efteråt: tryck på den med lasson.'),
    h('div', { class: 'row' }, h('button', { onclick: () => done() }, 'Avbryt'), h('button', { class: 'main', onclick: () => { done(); addTable(make()); } }, 'Lägg till'))];
  draw();
  return content;
});
function addTable(t) {
  const { index, x, y } = spot(), page = pages[index], b = boxOf(t), w = b[2], hh = b[3];
  t.x = Math.max(4, Math.min(PAGE_W - 4 - w, x - w / 2));
  t.y = Math.max(4, Math.min(PAGE_H - 4 - hh, y - hh / 2));
  const G = settings.grid ? settings.gridSize : paperOf(page) === 'lined' ? 36 : 0; // the rows follow the lines of the paper
  if (G) {
    if (settings.grid) t.x = snap(t.x, 0, page, G);
    t.y = snap(t.y, 1, page, G);
    if (t.y + hh > PAGE_H - 4) t.y -= G;
  }
  putIn({ files: [], items: [{ id: db.newId(), note: note.id, page: page.id, n: nextN++, ...t }] }, index);
}

/* ---------- Pictures, PDF files and paper ---------- */
const choose = (accept, use) => {
  const input = $('pickFile');
  input.accept = accept;
  input.value = '';
  input.onchange = () => { if (input.files[0]) use(input.files[0]); };
  input.click();
};
async function addImage(file) {
  const id = note.id, { index, x, y } = spot();
  let pic;
  try { pic = await readImage(file); } catch (e) { console.error(e); tell('Det gick inte', 'Bilden går inte att läsa.'); return; }
  if (note?.id !== id || !pages[index]) return;
  const f = { id: db.newId(), note: id, type: pic.type, data: pic.data }, G = settings.gridSize;
  let k = Math.min(1, 420 / pic.w, 520 / pic.h);
  if (settings.grid) k = Math.max(1, Math.round(pic.w * k / G)) * G / pic.w; // a whole number of squares wide
  const w = pic.w * k, hh = pic.h * k;
  const s = { id: db.newId(), note: id, page: pages[index].id, n: nextN++, tool: 'image', file: f.id, x: x - w / 2, y: Math.max(0, Math.min(PAGE_H - hh, y - hh / 2)), w, h: hh };
  if (settings.grid) [s.x, s.y] = [0, 1].map(i => snap(i ? s.y : s.x, i, pages[index], G));
  putIn({ files: [f], items: [s] }, index);
}
// Saves a PDF in a note and gives its pages
export async function takePdf(file, noteId) {
  if (file.size > 100e6) throw new Error('PDF-filen är större än 100 MB. Dela upp den och försök igen.');
  const data = await file.arrayBuffer(), n = await countPages(data), id = db.newId();
  await saving(db.putFiles([{ id, note: noteId, type: 'application/pdf', data }]));
  return Array.from({ length: n }, (_, i) => ({ id: db.newId(), strokes: [], paper: { type: 'pdf', file: id, nr: i + 1 } }));
}
async function addPdf(file) {
  const id = note.id, after = pages[middlePage()];
  toast('Hämtar PDF-filen …');
  let list;
  try { list = await takePdf(file, id); } catch (e) { console.error(e); tell('Det gick inte', e.message); return; }
  if (note?.id !== id) return;
  const at = pages.includes(after) ? pages.indexOf(after) + 1 : pages.length;
  insertPages(at, list);
  showPage(at);
  toast(`${list.length} ${list.length === 1 ? 'sida' : 'sidor'} tillagda`);
}
const paperBox = () => box('Papper och mallar', done => {
  const page = pages[middlePage()], own = h('div', { class: 'papers' }), grid = h('div', { class: 'papers' });
  let where = page.strokes.length || paperOf(page) === 'pdf' ? 'new' : 'here';
  const always = h('input', { type: 'checkbox', id: 'set-paper' });
  const tile = (name, p, use, more) => {
    const c = h('canvas', { width: 240, height: Math.round(240 * PAGE_H / PAGE_W) }), x = c.getContext('2d');
    x.scale(240 / PAGE_W, 240 / PAGE_W);
    const mine = { strokes: p.items || [], paper: p.paper };
    drawPaper(x, mine);
    if (p.items) prepare(mine, 240 / PAGE_W).catch(() => {}).then(() => { drawPage(x, mine); dropBack(mine); });
    return h('div', { class: 'tile' }, h('button', { class: 'open', onclick: use }, c, h('b', {}, name)), more);
  };
  const place = async (paper, items = [], files = []) => {
    const id = note.id;
    done();
    if (files.length) try { await saving(db.putFiles(files)); } catch { return; }
    if (note?.id !== id || !pages.includes(page)) return;
    if (where === 'here') {
      const add = items.map(s => ({ ...s, page: page.id }));
      change({ page: page.id, add, del: [], paper: [page.paper, paper] });
      return;
    }
    const fresh = { id: db.newId(), strokes: [], paper };
    fresh.strokes = items.map(s => ({ ...s, page: fresh.id }));
    if (items.length) { const put = fresh.strokes; store(() => db.saveInk(id, put, [])); }
    const at = pages.indexOf(page) + 1;
    insertPages(at, [fresh]);
    showPage(at);
  };
  const seg = [['here', 'Ändra den här sidan'], ['new', 'Lägg till en ny sida']].map(([v, t]) => h('button', { 'aria-pressed': String(where === v), onclick: () => { where = v; seg.forEach((b, i) => b.setAttribute('aria-pressed', (i ? 'new' : 'here') === v)); } }, t));
  grid.append(...PAPERS.map(([type, name]) => tile(name, { paper: { type } }, () => {
    if (always.checked) { settings.paper = type; saveSettings(); }
    place({ type });
  })));
  const fill = async () => {
    const list = await db.templates();
    for (const t of list) lend(t.files);
    own.replaceChildren(...list.map(t => tile(t.name, t, () => {
      const made = plant(t, note.id, null, () => nextN++);
      place(made.paper || { type: 'lined' }, made.items, made.files);
    }, h('button', { class: 'dots', 'aria-label': `Mer för ${t.name}`, onclick: () => menu(t.name, [
      ['Byt namn', async () => { const name = await askText('Byt namn', t.name, 'Spara'); if (name) { await saving(db.putTemplate({ ...t, name })); fill(); } }],
      ['Ta bort', async () => { if (await askYes(`Ta bort ${t.name}?`, 'Sidor som du har gjort med mallen finns kvar.', 'Ta bort')) { await saving(db.deleteTemplate(t.id)); fill(); } }, true]
    ]) }, icon('more')))));
    if (!list.length) own.append(h('p', { class: 'small' }, 'Du har inga egna mallar än. Gör en sida som du vill ha den och spara den här.'));
  };
  fill();
  return [
    h('div', { class: 'seg two', role: 'group', 'aria-label': 'Var' }, seg), grid,
    h('label', { class: 'check' }, always, h('b', {}, 'Använd även i nya anteckningar'), h('small', {}, 'Gäller papperet du väljer nu.')),
    h('h3', {}, 'Egna mallar'), own,
    h('div', { class: 'row' }, h('button', { onclick: async () => {
      const name = await askText('Spara sidan som mall', '', 'Spara');
      if (!name) return;
      const t = await gather(page.strokes, page.paper);
      try { await saving(db.putTemplate({ id: db.newId(), name, created: Date.now(), ...t })); } catch { return; }
      fill();
    } }, 'Spara sidan som mall'), h('button', { class: 'main', onclick: () => done() }, 'Stäng'))
  ];
});
// The file picker opens only straight from a tap, so it can't wait for the box to close
$('insert').onclick = () => box('Lägg till', done => h('div', { class: 'menu' }, [
  ['Tabell', tableBox],
  ['Bild eller foto', () => choose('image/*', addImage)],
  ['PDF, efter den här sidan', () => choose('application/pdf,.pdf', addPdf)],
  ['Papper och mallar', paperBox]
].map(([label, act]) => h('button', { onclick: () => { act(); done(); } }, label))));
$('export').onclick = () => exportBox(note.title, pages, middlePage());

/* ---------- Fingers: scroll and pinch ---------- */
// dead: a touch that is ignored until it lifts, such as the hand that rests while the pen writes
const fingers = new Map();
let hold = null, glide = 0, track = [];
const active = () => [...fingers.values()].filter(f => !f.dead).slice(0, 2);
function grip() { // start over from where the fingers are now
  const f = active();
  hold = f.length ? { view: { ...view }, at: f.map(p => ({ x: p.x, y: p.y })), started: moving } : null;
  track = [];
}
function follow(time) {
  const f = active();
  if (!hold || !f.length) return;
  const mid = a => a.length < 2 ? a[0] : { x: (a[0].x + a[1].x) / 2, y: (a[0].y + a[1].y) / 2 };
  const gap = a => a.length < 2 ? 1 : Math.max(20, Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y));
  const m0 = mid(hold.at), m = mid(f);
  if (!hold.started) {
    if (f.length < 2 && Math.hypot(m.x - m0.x, m.y - m0.y) < 8) return; // not a scroll yet
    hold.started = moving = true;
  }
  const z = limitZoom(hold.view.z * gap(f) / gap(hold.at)), k = z / hold.view.z;
  view = { z, x: m.x - (m0.x - hold.view.x) * k, y: m.y - (m0.y - hold.view.y) * k };
  clamp();
  track.push({ t: time, x: view.x, y: view.y, n: f.length });
  if (track.length > 8) track.shift();
  redraw();
}
function settle() {
  stopGlide();
  moving = false;
  if (Math.abs(view.z / fitZoom() - 1) < 0.06) { // close to the normal size: land on it
    const k = fitZoom() / view.z;
    view = { z: fitZoom(), x: 0, y: vh / 2 - (vh / 2 - view.y) * k };
    clamp();
  }
  render();
}
function stopGlide() { cancelAnimationFrame(glide); glide = 0; }
function release(time) {
  const a = track.find(p => time - p.t < 90 && p.n === 1), b = track[track.length - 1];
  if (!a || !b || b.t - a.t < 10) return settle();
  let vx = (b.x - a.x) / (b.t - a.t), vy = (b.y - a.y) / (b.t - a.t), t0 = performance.now();
  const go = now => {
    const dt = Math.min(40, now - t0), x = view.x, y = view.y;
    t0 = now;
    view.x += vx * dt;
    view.y += vy * dt;
    clamp();
    const fade = Math.exp(-dt / 325);
    vx *= fade;
    vy *= fade;
    if (Math.hypot(vx, vy) < 0.03 || (dt > 0 && x === view.x && y === view.y)) return settle();
    render();
    glide = requestAnimationFrame(go);
  };
  glide = requestAnimationFrame(go);
}
// The pen takes over: the hand on the screen stops counting, and a jolt it just caused is taken back.
function penTakesOver(e) {
  if (hold?.started && e.timeStamp - hold.t0 < 400) view = { ...hold.view };
  for (const f of fingers.values()) f.dead = true;
  if (holdingRuler()) { dropRuler(e.timeStamp); drawRuler(view.z, vw, vh); }
  hold = null;
  stopGlide();
  if (moving) settle();
}

const overRuler = e => { const r = live.getBoundingClientRect(); return onRuler(e.clientX - r.left, e.clientY - r.top); };
live.addEventListener('pointerdown', e => {
  const type = e.pointerType;
  if (type === 'mouse' && e.button !== 0) return;
  try { live.setPointerCapture(e.pointerId); } catch {}
  if (type === 'pen') {
    penAt = e.timeStamp;
    if (!settings.penSeen) { settings.penOnly = settings.penSeen = true; saveSettings(); }
    if (cur) { if (cur.type === 'pen') return; abort(); } // the palm landed first: drop its mark
    penTakesOver(e);
    start(e);
    return;
  }
  if (type === 'touch') {
    const f = { x: e.clientX, y: e.clientY, dead: cur?.type === 'pen' || e.timeStamp - penAt < 350 };
    fingers.set(e.pointerId, f);
    if (f.dead) return;
    // A finger on the ruler moves it, and a second one anywhere turns it
    if (holdingRuler()) { if (active().length < 3) holdRuler(active()); return; }
    if (!cur && !glide && active().length === 1 && overRuler(e)) { if (moving) settle(); holdRuler(active(), e.timeStamp); return; }
    // A finger may move what is picked out even when only the pen draws
    if (settings.penOnly && settings.tool === 'lasso' && sel && fingers.size === 1 && !glide) {
      rect = live.getBoundingClientRect();
      if (grab(e)) return;
    }
    const draws = !settings.penOnly;
    if (draws && fingers.size === 1 && !glide) { start(e); return; }
    if (cur) { // a second finger: a pinch if it comes at once, otherwise a hand that brushed the screen
      if (e.timeStamp - cur.t0 > 300 && cur.pts?.length > 6) { f.dead = true; return; }
      abort();
    }
    stopGlide();
    grip();
    hold.t0 = e.timeStamp;
    return;
  }
  if (cur) return;
  if (overRuler(e)) { fingers.set(e.pointerId, { x: e.clientX, y: e.clientY }); holdRuler(active(), e.timeStamp); return; }
  start(e);
});
live.addEventListener('pointermove', e => {
  if (e.pointerType === 'pen') penAt = e.timeStamp;
  const f = fingers.get(e.pointerId);
  if (f) { f.x = e.clientX; f.y = e.clientY; }
  if (cur) { if (e.pointerId === cur.id) move(e); return; }
  if (!f || f.dead) return;
  if (holdingRuler()) { followRuler(active()); drawRuler(view.z, vw, vh); return; }
  follow(e.timeStamp);
});
function lift(e) {
  const f = fingers.get(e.pointerId);
  fingers.delete(e.pointerId);
  if (e.pointerType === 'pen') penAt = e.timeStamp;
  if (cur) {
    if (e.pointerId !== cur.id) return;
    if (e.type === 'pointercancel' && cur.type === 'touch') abort(); else finish();
    return;
  }
  if (!f || f.dead) return;
  if (holdingRuler()) { if (active().length) holdRuler(active()); else dropRuler(Infinity); return; }
  if (!hold) return;
  if (active().length) { const t0 = hold.t0; grip(); hold.t0 = t0; return; }
  const tapped = !hold.started && !moving && e.type === 'pointerup' && fingers.size === 0;
  hold = null;
  if (tapped && (settings.tool === 'text' || settings.tool === 'lasso')) { // with the pen in use, a finger can still tap
    start(e);
    if (cur) finish();
    return;
  }
  if (moving) e.type === 'pointercancel' ? settle() : release(e.timeStamp);
}
live.addEventListener('pointerup', lift);
live.addEventListener('pointercancel', lift);

let wheelTimer;
live.addEventListener('wheel', e => {
  e.preventDefault();
  if (cur) return;
  if (overRuler(e)) { turnRuler(Math.sign(e.deltaY || e.deltaX)); drawRuler(view.z, vw, vh); return; }
  stopGlide();
  moving = true;
  if (e.ctrlKey || e.metaKey) {
    const r = live.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const z = limitZoom(view.z * Math.exp(-e.deltaY / 300)), k = z / view.z;
    view = { z, x: x - (x - view.x) * k, y: y - (y - view.y) * k };
  } else { view.x -= e.deltaX; view.y -= e.deltaY; }
  clamp();
  redraw();
  clearTimeout(wheelTimer);
  wheelTimer = setTimeout(() => { if (!hold && !cur) { moving = false; render(); } }, 160);
}, { passive: false });

// Without this, Scribble on iPadOS can swallow quick pen strokes.
for (const t of ['touchstart', 'touchmove', 'touchend']) live.addEventListener(t, e => e.preventDefault(), { passive: false });
for (const t of ['gesturestart', 'gesturechange']) document.addEventListener(t, e => e.preventDefault());

/* ---------- Toolbar ---------- */
function pick(tool) { select(null); settings.tool = tool; saveSettings(); syncTools(); }
function syncTools() {
  const t = settings.tool, kind = t === 'marker' || t === 'text' ? t : 'pen', palette = COLORS[kind] || COLORS.pen; // shapes use the pen's colour and width
  // A text being written follows the choices made here
  if (typing) { Object.assign(typing, { color: settings.textColor, size: typing.old && !typing.resized ? typing.size : settings.textSize }); placeText(); }
  for (const b of $('tools').children) b.setAttribute('aria-pressed', b.dataset.v === t);
  $('colors').hidden = t === 'eraser' || t === 'lasso';
  $('sizes').hidden = $('colors').hidden || t === 'shape';
  $('shapes').hidden = t !== 'shape';
  $('barNote').hidden = t !== 'eraser' && t !== 'lasso';
  $('barNote').textContent = t === 'eraser' ? 'Suddar hela streck' : 'Ringa in eller tryck på något';
  $('shapes').replaceChildren(...SHAPES.map(([v, name]) => h('button', {
    'aria-label': name, title: name, 'aria-pressed': String(settings.shape === v), onclick: () => { settings.shape = v; saveSettings(); syncTools(); }
  }, icon(v))));
  syncPaste();
  live.classList.toggle('marker', t === 'marker');
  const own = h('input', { type: 'color', id: 'own', value: settings.custom, 'aria-label': 'Välj egen färg' });
  own.oninput = () => { settings.custom = settings[kind + 'Color'] = own.value; saveSettings(); if (typing) { typing.color = own.value; placeText(); } own.parentNode.style.color = own.value; };
  own.onchange = syncTools;
  own.onclick = () => { settings[kind + 'Color'] = settings.custom; saveSettings(); };
  const swatch = (c, props, ...kids) => { const b = h(kids.length ? 'label' : 'button', props, h('i'), ...kids); b.style.color = c; return b; };
  const isOwn = !palette.some(([c]) => c === settings[kind + 'Color']);
  $('colors').replaceChildren(...palette.map(([c, name]) => swatch(c, {
    class: 'swatch', 'aria-label': name, 'aria-pressed': String(settings[kind + 'Color'] === c),
    onclick: () => { settings[kind + 'Color'] = c; saveSettings(); syncTools(); }
  })), swatch(settings.custom, { class: 'swatch own' + (isOwn ? ' on' : ''), title: 'Egen färg' }, own));
  $('sizes').replaceChildren(...SIZES[kind].map(([s, name], i) => {
    const dot = h('i');
    dot.style.width = dot.style.height = (kind === 'pen' ? [4, 7, 11, 17][i] : [10, 15, 20][i]) + 'px';
    if (kind === 'text') { dot.className = 'letter'; dot.textContent = 'A'; dot.style.fontSize = [15, 20, 28][i] + 'px'; }
    return h('button', {
      class: 'size', 'aria-label': name, 'aria-pressed': String(settings[kind + 'Size'] === s),
      onclick: () => { settings[kind + 'Size'] = s; if (typing) typing.resized = true; saveSettings(); syncTools(); }
    }, dot);
  }));
  syncExtra();
  syncHistory();
}
/* The second row: favourite pens, kinds of pen, ruler and grid */
const same = (a, b) => a.tool === b.tool && a.color === b.color && a.size === b.size && (a.tool === 'marker' || a.kind === b.kind);
const penNow = () => settings.tool === 'marker' ? { tool: 'marker', color: settings.markerColor, size: settings.markerSize }
  : settings.tool === 'pen' ? { tool: 'pen', kind: settings.kind, color: settings.penColor, size: settings.penSize } : null;
const nameIn = (list, v) => list.find(x => x[0] === v)?.[1];
const penName = p => [p.tool === 'marker' ? 'Överstrykningspenna' : nameIn(KINDS, p.kind), nameIn(COLORS[p.tool], p.color) || 'Egen färg', nameIn(SIZES[p.tool], p.size)].filter(Boolean).join(', ');
// A short line written with the pen, 38 x 30
function sample({ tool, kind, size, color }) {
  const c = h('canvas', { width: 114, height: 90 }), x = c.getContext('2d'), marker = tool === 'marker';
  x.scale(3, 3);
  const pts = Array.from({ length: 25 }, (_, i) => marker ? [9 + i * 20 / 24, 15, 0.3] : [6 + i * 26 / 24, 15 + 7 * Math.sin(i / 24 * 2 * Math.PI), 0.12 + 0.3 * i / 24]);
  paintLive(x, { tool, kind, color, size: marker ? size * 0.55 : Math.min(size, 8), z: 1, sim: false, pen: STANDARD }, pts);
  return c;
}
function usePen(p) {
  if (!COLORS[p.tool].some(([c]) => c === p.color)) settings.custom = p.color;
  settings[p.tool + 'Color'] = p.color;
  settings[p.tool + 'Size'] = p.size;
  if (p.tool === 'pen') settings.kind = p.kind;
  pick(p.tool);
}
function setCase(list) { settings.penCase = list; saveSettings(); syncExtra(); }
const gridIndex = () => Math.max(0, GRIDS.findIndex(g => g[0] > settings.gridSize - 0.01));
function syncExtra() {
  const now = penNow(), list = settings.penCase, had = now && list.some(p => same(p, now));
  $('case').replaceChildren(...list.map(p => {
    const on = !!now && same(p, now), name = penName(p);
    return h('button', { class: 'kept', 'aria-label': name, title: name, 'aria-pressed': String(on), onclick: () => on ? menu(name, [
      ['Lägg först', () => setCase([p, ...list.filter(q => q !== p)])],
      ['Ta bort ur pennfacket', () => setCase(list.filter(q => q !== p)), true]
    ]) : usePen(p) }, sample(p));
  }), h('button', { 'aria-label': 'Spara pennan i pennfacket', title: 'Spara pennan i pennfacket', disabled: !now || had, onclick: () => {
    setCase([...list, now]);
    $('case').scrollLeft = 1e6;
    toast('Pennan ligger i pennfacket. Tryck på den igen för att flytta eller ta bort den.');
  } }, icon('plus')));
  $('kinds').hidden = settings.tool !== 'pen';
  $('kinds').replaceChildren(...KINDS.map(([v, name]) => h('button', {
    'aria-label': name, title: name, 'aria-pressed': String(settings.kind === v), onclick: () => { settings.kind = v; saveSettings(); syncExtra(); }
  }, sample({ tool: 'pen', kind: v, size: v === 'fountain' ? 5 : 3, color: settings.kind === v ? '#122a69' : '#ffffff' }))));
  $('rulerButton').setAttribute('aria-pressed', String(rulerOn()));
  $('gridButton').setAttribute('aria-pressed', String(settings.grid));
  $('gridSize').hidden = !settings.grid;
  const i = gridIndex();
  $('gridNow').textContent = GRIDS[i][1] + ' mm';
  $('gridLess').disabled = i === 0;
  $('gridMore').disabled = i === GRIDS.length - 1;
}
$('rulerButton').onclick = () => { toggleRuler(vw, vh); drawRuler(view.z, vw, vh); syncExtra(); };
function setGrid(on, by = 0) {
  settings.grid = on;
  settings.gridSize = GRIDS[gridIndex() + by][0];
  saveSettings();
  pages.forEach(changed);
  syncExtra();
  render();
}
$('gridButton').onclick = () => setGrid(!settings.grid);
$('gridLess').onclick = () => setGrid(true, -1);
$('gridMore').onclick = () => setGrid(true, 1);
$('tools').onclick = e => { const b = e.target.closest('button'); if (b) pick(b.dataset.v); };
$('undo').onclick = undo;
$('redo').onclick = redo;
$('back').onclick = closeNote;
$('penSettings').onclick = openSettings;
$('addPage').onclick = () => { addPage(pages.length); showPage(pages.length - 1); };
$('fit').onclick = () => {
  const k = fitZoom() / view.z;
  view = { z: fitZoom(), x: 0, y: vh / 2 - (vh / 2 - view.y) * k };
  clamp();
  render();
};
$('noteTitle').onclick = async () => {
  const id = note.id, title = await askText('Byt namn', note.title, 'Spara');
  if (!title) return;
  store(() => db.patchNote(id, { title, updated: Date.now() }));
  if (note?.id === id) { note.title = title; $('noteTitle').textContent = title; }
};
addEventListener('keydown', e => {
  if (!note || document.querySelector('dialog[open]')) return;
  if (typing) { if (e.key === 'Escape') endText(); return; }
  if (sel && !cur && (e.key === 'Delete' || e.key === 'Backspace')) { const { page, items } = sel; select(null); change({ page: page.id, add: [], del: items }); return; }
  if (sel && e.key === 'Escape') { select(null); return; }
  if (!(e.ctrlKey || e.metaKey)) return;
  const k = e.key.toLowerCase();
  if (k === 'z' || k === 'y') { e.preventDefault(); k === 'y' || e.shiftKey ? redo() : undo(); }
});

/* ---------- Page overview ---------- */
$('pagesButton').onclick = () => box('Sidor', done => {
  const list = h('div', { class: 'pages' });
  const thumbOf = p => {
    const c = h('canvas', { width: 260, height: Math.round(260 * PAGE_H / PAGE_W) }), x = c.getContext('2d');
    x.scale(260 / PAGE_W, 260 / PAGE_W);
    x.fillStyle = '#fff';
    x.fillRect(0, 0, PAGE_W, PAGE_H);
    c.draw = async () => {
      const mine = { strokes: p.strokes, paper: p.paper };
      await prepare(mine, 260 / PAGE_W, () => c.isConnected).catch(() => {});
      drawPage(x, mine);
      dropBack(mine);
    };
    return c;
  };
  // Drawn when it scrolls into sight, since a PDF can have hundreds of pages
  const seen = new IntersectionObserver(l => { for (const e of l) if (e.isIntersecting) { seen.unobserve(e.target); e.target.draw(); } }, { rootMargin: '200px' });
  const kept = new Map(); // a page's picture is drawn once
  const act = (label, name, onclick, disabled) => h('button', { 'aria-label': label, title: label, onclick, disabled }, icon(name));
  const fill = () => {
    const here = middlePage();
    list.replaceChildren(...pages.map((p, i) => {
      if (!kept.has(p.id)) { const c = thumbOf(p); kept.set(p.id, c); seen.observe(c); }
      const nr = `sida ${i + 1}`;
      return h('div', { class: 'page' + (i === here ? ' here' : '') },
        h('button', { class: 'open', 'aria-label': `Gå till ${nr}`, onclick: () => { showPage(i); done(); } }, kept.get(p.id)),
        h('b', {}, `Sida ${i + 1}`),
        h('div', { class: 'acts' },
          act(`Flytta ${nr} bakåt`, 'left', () => { movePage(p.id, -1); fill(); }, i === 0),
          act(`Flytta ${nr} framåt`, 'right', () => { movePage(p.id, 1); fill(); }, i === pages.length - 1),
          act(`Ny sida efter ${nr}`, 'plus', () => { addPage(i + 1); fill(); }),
          act(`Ta bort ${nr}`, 'trash', () => { deletePage(p.id); fill(); })));
    }));
  };
  fill();
  return [
    h('p', { class: 'small' }, 'Tryck på en sida för att gå dit. En borttagen sida kan ångras så länge anteckningen är öppen.'), list,
    h('div', { class: 'row' }, h('button', { onclick: () => { if (past.at(-1)?.after) { undo(); fill(); } else toast('Ingen sidändring att ångra'); } }, 'Ångra sidändring'),
      h('button', { class: 'main', onclick: () => done() }, 'Klar'))
  ];
});
