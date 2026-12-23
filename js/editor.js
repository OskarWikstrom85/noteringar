import { PAGE_W, PAGE_H, makePath, pack, paint, drawPage, touches } from './ink.js';
import * as db from './db.js';
import { $, h, icon, box, askText, toast, saving } from './ui.js';
import { settings, saveSettings, penFeel } from './settings.js';
import { openSettings } from './panel.js';

const GAP = 18, ERASER = 10;
const COLORS = {
  pen: [['#14203f', 'Svart'], ['#1f5fd6', 'Blå'], ['#d8344a', 'Röd'], ['#1c8a4c', 'Grön'], ['#e07a10', 'Orange']],
  marker: [['#ffe45c', 'Gul'], ['#a9ec8f', 'Grön'], ['#ffb3d1', 'Rosa'], ['#a5dcff', 'Blå'], ['#ffc98a', 'Orange']]
};
const SIZES = {
  pen: [[2, 'Extra tunn'], [3, 'Tunn'], [5, 'Mellan'], [10, 'Tjock']],
  marker: [[14, 'Tunn'], [24, 'Mellan'], [34, 'Tjock']]
};

const desk = $('desk'), base = $('base'), live = $('live');
const bctx = base.getContext('2d'), lctx = live.getContext('2d');
let note = null, pages = [];     // pages: { id, strokes, bmp }
let removed = new Map();          // deleted pages, kept while the note is open so that undo can bring them back
let past = [], future = [];       // { page, add, del } or { before, after } (lists of page ids)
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
  pages = n.pages.map(p => ({ id: p, strokes: byPage.get(p) }));
  removed = new Map();
  past = [];
  future = [];
  if (lost.length) store(() => db.dropStrokes(lost));
  $('noteTitle').textContent = n.title;
  $('library').hidden = true;
  $('editor').hidden = false;
  $('toast').hidden = true;
  settings.last = id;
  saveSettings();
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
  if (cur) abort();
  stopGlide();
  remember();
  settings.last = null;
  saveSettings();
  const leave = onLeave;
  for (const p of pages) freeBmp(p);
  note = null;
  pages = [];
  $('editor').hidden = true;
  await flush();
  leave();
}
function remember() {
  if (!note) return;
  settings.places[note.id] = { z: view.z, x: view.x, top: -view.y / view.z };
  saveSettings();
}
addEventListener('pagehide', remember);
document.addEventListener('visibilitychange', () => { if (document.hidden) remember(); });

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
  drawPage(x, p.strokes);
  p.bmp = { c, s, ok: true };
  return c;
}
function freeBmp(p) {
  if (p.bmp) { p.bmp.c.width = p.bmp.c.height = 0; p.bmp = null; } // iOS gives the memory back only this way
}
const changed = p => { if (p.bmp) p.bmp.ok = false; };
function visible() {
  const step = (PAGE_H + GAP) * view.z;
  return [Math.max(0, Math.floor(-view.y / step)), Math.min(pages.length - 1, Math.floor((vh - view.y) / step))];
}
const middlePage = () => Math.max(0, Math.min(pages.length - 1, Math.floor((vh / 2 - view.y) / ((PAGE_H + GAP) * view.z))));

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
    if (moving) { bctx.drawImage(bitmap(p), x, top, PAGE_W * z, PAGE_H * z); continue; }
    bctx.save();
    bctx.translate(x, top);
    bctx.scale(z, z);
    bctx.beginPath();
    bctx.rect(0, 0, PAGE_W, PAGE_H);
    bctx.clip();
    drawPage(bctx, p.strokes, [-x / z, -top / z, (vw - x) / z, (vh - top) / z]);
    bctx.restore();
  }
  const foot = y + topOf(pages.length) * z + 14;
  $('addPage').hidden = foot > vh; // out of sight it must not take focus, or the browser scrolls the desk to it
  $('addPage').style.transform = `translate(${vw / 2}px, ${foot}px) translateX(-50%)`;
  $('where').textContent = `Sida ${middlePage() + 1} av ${pages.length}`;
  $('fit').textContent = Math.round(z / fitZoom() * 100) + ' %';
  $('fit').hidden = Math.abs(z / fitZoom() - 1) < 0.01;
  $('hint').hidden = pages.length > 1 || pages[0].strokes.length > 0 || !!cur;
  clearTimeout(warmTimer);
  if (!moving) warmTimer = setTimeout(() => {
    if (cur || moving || !note) return;
    pages.forEach((p, i) => { if (i < first - 1 || i > last + 1) freeBmp(p); else bitmap(p); });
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
  for (const p of pages) if (!ids.includes(p.id)) { freeBmp(p); removed.set(p.id, p); }
  pages = ids.map(id => known.get(id) || { id, strokes: [] });
}
function apply(op, back) {
  if (op.after) {
    setPages(back ? op.before : op.after);
    const id = note.id, list = pages.map(p => p.id);
    store(() => db.patchNote(id, { pages: list, updated: Date.now() }));
    clamp();
  } else {
    const p = pageById(op.page), [add, del] = back ? [op.del, op.add] : [op.add, op.del];
    if (del.length) p.strokes = p.strokes.filter(s => !del.includes(s));
    if (add.length) p.strokes = p.strokes.concat(add).sort((a, b) => a.n - b.n);
    changed(p);
    const id = note.id;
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
function addPage(at) {
  const before = pageIds(), after = [...before];
  after.splice(at, 0, db.newId());
  change({ before, after });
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
const pointOf = e => [r2((e.clientX - rect.left - view.x) / view.z), r2((e.clientY - rect.top - view.y) / view.z - topOf(cur.index)), Math.round((e.pressure || 0) * 1000) / 1000];

function start(e) {
  rect = live.getBoundingClientRect();
  const index = pageAt(e.clientX - rect.left, e.clientY - rect.top);
  if (index < 0) return;
  if (moving) settle();
  const tool = e.buttons & 32 ? 'eraser' : settings.tool, page = pages[index];
  cur = { id: e.pointerId, type: e.pointerType, index, page, t0: e.timeStamp, guess: [] };
  const p = pointOf(e);
  if (tool === 'eraser') {
    Object.assign(cur, { erase: true, at: p, before: page.strokes });
    eraseTo(p);
  } else {
    const pen = tool === 'pen';
    cur.pts = [p];
    cur.stroke = {
      tool, color: pen ? settings.penColor : settings.markerColor, size: pen ? settings.penSize : settings.markerSize,
      z: r2(view.z), sim: e.pointerType !== 'pen', pen: penFeel()
    };
    live.classList.toggle('marker', !pen);
    $('hint').hidden = true;
    scheduleLive();
  }
}
function eraseTo(b) {
  const a = cur.at, left = cur.page.strokes.filter(s => !touches(s, a, b, ERASER / view.z));
  cur.at = b;
  if (left.length !== cur.page.strokes.length) { cur.page.strokes = left; changed(cur.page); redraw(); }
}
function move(e) {
  // The browser sends one event per frame; the samples in between are in the coalesced list.
  let list = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
  if (!list.length) list = [e];
  if (cur.erase) { for (const c of list) eraseTo(pointOf(c)); return; }
  const pts = cur.pts;
  for (const c of list) {
    const p = pointOf(c), q = pts[pts.length - 1];
    if (!p[2]) p[2] = e.pressure || q[2];
    if (p[0] !== q[0] || p[1] !== q[1]) pts.push(p);
    else q[2] = Math.max(q[2], p[2]);
  }
  const end = pts[pts.length - 1];
  cur.guess = settings.predict && e.getPredictedEvents
    ? e.getPredictedEvents().slice(0, 2).map(c => { const p = pointOf(c); p[2] = end[2]; return p; }) : [];
  scheduleLive();
}
function finish() {
  const c = cur;
  cur = null;
  if (c.erase) {
    const left = c.page.strokes, del = c.before.filter(s => !left.includes(s));
    if (!del.length) return;
    c.page.strokes = c.before;
    change({ page: c.page.id, add: [], del });
    return;
  }
  const s = { id: db.newId(), note: note.id, page: c.page.id, n: nextN++, ...c.stroke, pts: pack(c.pts) };
  const op = { page: c.page.id, add: [s], del: [] };
  apply(op);
  remembered(op);
  // The new stroke goes on top of what is there, so nothing else needs to be drawn again
  onPage(bctx, c.index, () => paint(bctx, s));
  clearLive();
  clearTimeout(warmTimer);
  warmTimer = setTimeout(() => { if (!cur && !moving && note) bitmap(c.page); }, 600);
}
function abort() {
  if (cur.erase) { cur.page.strokes = cur.before; changed(cur.page); }
  cur = null;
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
  if (!cur || cur.erase) return;
  for (const p of cur.pts.slice(cur.seen || 0)) {
    const b = cur.box ||= [p[0], p[1], p[0], p[1]];
    b[0] = Math.min(b[0], p[0]); b[1] = Math.min(b[1], p[1]); b[2] = Math.max(b[2], p[0]); b[3] = Math.max(b[3], p[1]);
  }
  cur.seen = cur.pts.length;
  const k = dpr * view.z, m = (cur.stroke.size + 6) * k + 60 * dpr, b = cur.box, top = view.y + topOf(cur.index) * view.z;
  dirty = [b[0] * k + view.x * dpr - m, b[1] * k + top * dpr - m, (b[2] - b[0]) * k + 2 * m, (b[3] - b[1]) * k + 2 * m].map(Math.round);
  const path = makePath(cur.stroke, cur.guess.length ? cur.pts.concat(cur.guess) : cur.pts);
  onPage(lctx, cur.index, () => { lctx.fillStyle = cur.stroke.color; lctx.fill(path); });
}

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
  hold = null;
  stopGlide();
  if (moving) settle();
}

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
  if (!cur) start(e);
});
live.addEventListener('pointermove', e => {
  if (e.pointerType === 'pen') penAt = e.timeStamp;
  const f = fingers.get(e.pointerId);
  if (f) { f.x = e.clientX; f.y = e.clientY; }
  if (cur) { if (e.pointerId === cur.id) move(e); return; }
  if (f && !f.dead) follow(e.timeStamp);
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
  if (!f || f.dead || !hold) return;
  if (active().length) { const t0 = hold.t0; grip(); hold.t0 = t0; return; }
  hold = null;
  if (moving) e.type === 'pointercancel' ? settle() : release(e.timeStamp);
}
live.addEventListener('pointerup', lift);
live.addEventListener('pointercancel', lift);

let wheelTimer;
live.addEventListener('wheel', e => {
  e.preventDefault();
  if (cur) return;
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
function pick(tool) { settings.tool = tool; saveSettings(); syncTools(); }
function syncTools() {
  const t = settings.tool, kind = t === 'marker' ? 'marker' : 'pen';
  for (const b of $('tools').children) b.setAttribute('aria-pressed', b.dataset.v === t);
  $('colors').hidden = $('sizes').hidden = t === 'eraser';
  $('eraserNote').hidden = t !== 'eraser';
  const own = h('input', { type: 'color', id: 'own', value: settings.custom, 'aria-label': 'Välj egen färg' });
  own.oninput = () => { settings.custom = settings[kind + 'Color'] = own.value; saveSettings(); own.parentNode.style.color = own.value; };
  own.onchange = syncTools;
  own.onclick = () => { settings[kind + 'Color'] = settings.custom; saveSettings(); };
  const swatch = (c, props, ...kids) => { const b = h(kids.length ? 'label' : 'button', props, h('i'), ...kids); b.style.color = c; return b; };
  const isOwn = !COLORS[kind].some(([c]) => c === settings[kind + 'Color']);
  $('colors').replaceChildren(...COLORS[kind].map(([c, name]) => swatch(c, {
    class: 'swatch', 'aria-label': name, 'aria-pressed': String(settings[kind + 'Color'] === c),
    onclick: () => { settings[kind + 'Color'] = c; saveSettings(); syncTools(); }
  })), swatch(settings.custom, { class: 'swatch own' + (isOwn ? ' on' : ''), title: 'Egen färg' }, own));
  $('sizes').replaceChildren(...SIZES[kind].map(([s, name], i) => {
    const dot = h('i');
    dot.style.width = dot.style.height = (kind === 'pen' ? [4, 7, 11, 17][i] : [10, 15, 20][i]) + 'px';
    return h('button', {
      class: 'size', 'aria-label': name, 'aria-pressed': String(settings[kind + 'Size'] === s),
      onclick: () => { settings[kind + 'Size'] = s; saveSettings(); syncTools(); }
    }, dot);
  }));
  syncHistory();
}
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
  if (!note || !(e.ctrlKey || e.metaKey) || document.querySelector('dialog[open]')) return;
  const k = e.key.toLowerCase();
  if (k === 'z' || k === 'y') { e.preventDefault(); k === 'y' || e.shiftKey ? redo() : undo(); }
});

/* ---------- Page overview ---------- */
$('pagesButton').onclick = () => box('Sidor', done => {
  const list = h('div', { class: 'pages' });
  const thumbOf = p => {
    const c = h('canvas', { width: 260, height: Math.round(260 * PAGE_H / PAGE_W) }), x = c.getContext('2d');
    x.scale(260 / PAGE_W, 260 / PAGE_W);
    drawPage(x, p.strokes);
    return c;
  };
  const kept = new Map(); // a page's picture is drawn once
  const act = (label, name, onclick, disabled) => h('button', { 'aria-label': label, title: label, onclick, disabled }, icon(name));
  const fill = () => {
    const here = middlePage();
    list.replaceChildren(...pages.map((p, i) => {
      if (!kept.has(p.id)) kept.set(p.id, thumbOf(p));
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
