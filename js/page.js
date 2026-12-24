// Everything that can lie on a page besides ink, the paper under it, and how a whole page is drawn.
import { paintStroke, boxOf as inkBox, touches as inkTouches } from './ink.js';
import { paintTable, tableBox } from './table.js';
import { imageOf } from './files.js';
import { newId } from './db.js';

export const PAGE_W = 820, PAGE_H = 1160; // page units; 1 unit is 1 CSS px on a portrait iPad at normal zoom

/*
All items are kept in the same store as the strokes and, like them, never change: an edit makes a new item with a
new id. They share { id, note, page, n, tool }, where n is the drawing order.
  pen, marker  see ink.js
  shape        { kind: 'line' | 'arrow' | 'rect' | 'ellipse', color, size, a: [x, y], b: [x, y] }
  text         { text, color, size, x, y, w }     size is the height of the letters, w is where lines wrap
  table        { x, y, cols: [width], rows: [height], color, size }   see table.js
  image        { file, x, y, w, h }               file is an id in the files store
A page's paper is { type } from PAPERS, or { type: 'pdf', file, nr } for a page of an imported PDF.
*/

/* ---------- Text ---------- */
export const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif', LINE = 1.3;
const measure = document.createElement('canvas').getContext('2d'), wrapped = new WeakMap();
function linesOf(s) {
  let l = wrapped.get(s);
  if (l) return l;
  measure.font = `${s.size}px ${FONT}`;
  const wide = t => measure.measureText(t).width, rows = [];
  for (const part of s.text.split('\n')) {
    let row = '';
    for (let word of part.match(/\s+|\S+/g) || []) {
      if (/\S/.test(word) && row && wide(row + word) > s.w) { rows.push(row.trimEnd()); row = ''; }
      while (wide(row + word) > s.w && word.length > 1 && /\S/.test(word)) { // a word longer than the line
        let k = word.length - 1;
        while (k > 1 && wide(word.slice(0, k)) > s.w) k--;
        rows.push(word.slice(0, k));
        word = word.slice(k);
      }
      row += word;
    }
    rows.push(row.trimEnd());
  }
  wrapped.set(s, l = { rows, w: Math.max(s.size / 2, ...rows.map(wide)), h: rows.length * s.size * LINE });
  return l;
}
function paintText(ctx, s) {
  ctx.font = `${s.size}px ${FONT}`;
  ctx.fillStyle = s.color;
  ctx.textBaseline = 'alphabetic';
  const m = ctx.measureText('Å'), up = m.fontBoundingBoxAscent ?? s.size * 0.95, down = m.fontBoundingBoxDescent ?? s.size * 0.25;
  linesOf(s).rows.forEach((r, i) => ctx.fillText(r, s.x, s.y + i * s.size * LINE + (s.size * LINE - up - down) / 2 + up));
}

/* ---------- Shapes ---------- */
const outlines = new WeakMap();
// The shape as a line of points, so that the eraser and the lasso can treat it as ink
function outline(s) {
  let o = outlines.get(s);
  if (o) return o;
  const [x0, y0] = s.a, [x1, y1] = s.b, p = [];
  const to = (x, y) => { // points along the way, so that the lasso can tell how much of it is inside
    const [fx, fy] = p.length ? p[p.length - 1] : [x, y];
    for (let i = p.length ? 1 : 12; i <= 12; i++) p.push([fx + (x - fx) * i / 12, fy + (y - fy) * i / 12]);
  };
  if (s.kind === 'ellipse') {
    for (let i = 0; i <= 48; i++) p.push([(x0 + x1) / 2 + (x1 - x0) / 2 * Math.cos(i * Math.PI / 24), (y0 + y1) / 2 + (y1 - y0) / 2 * Math.sin(i * Math.PI / 24)]);
  } else if (s.kind === 'rect') { to(x0, y0); to(x1, y0); to(x1, y1); to(x0, y1); to(x0, y0); }
  else {
    to(x0, y0);
    to(x1, y1);
    if (s.kind === 'arrow') for (const h of head(s)) { p.push(h); p.push([x1, y1]); }
  }
  outlines.set(s, o = { size: s.size, pts: Float32Array.from(p.flatMap(q => [q[0], q[1], 0])) });
  return o;
}
function head(s) {
  const [x0, y0] = s.a, [x1, y1] = s.b, turn = Math.atan2(y1 - y0, x1 - x0);
  const len = Math.min(Math.max(14, s.size * 4), Math.hypot(x1 - x0, y1 - y0) * 0.6);
  return [2.6, -2.6].map(d => [x1 + len * Math.cos(turn + d), y1 + len * Math.sin(turn + d)]);
}
function paintShape(ctx, s) {
  const [x0, y0] = s.a, [x1, y1] = s.b;
  ctx.strokeStyle = s.color;
  ctx.lineWidth = s.size * 0.8;
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.beginPath();
  if (s.kind === 'rect') ctx.rect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
  else if (s.kind === 'ellipse') ctx.ellipse((x0 + x1) / 2, (y0 + y1) / 2, Math.abs(x1 - x0) / 2, Math.abs(y1 - y0) / 2, 0, 0, 7);
  else {
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    if (s.kind === 'arrow') { const [p, q] = head(s); ctx.moveTo(...p); ctx.lineTo(x1, y1); ctx.lineTo(...q); }
  }
  ctx.stroke();
}
// A line drawn almost straight across or straight down becomes exactly that.
export function straighten(kind, a, b) {
  if (kind !== 'line' && kind !== 'arrow') return b;
  const dx = Math.abs(b[0] - a[0]), dy = Math.abs(b[1] - a[1]);
  return dy < dx * 0.07 ? [b[0], a[1]] : dx < dy * 0.07 ? [a[0], b[1]] : b;
}

/* ---------- Any item ---------- */
export const isInk = s => s.tool === 'pen' || s.tool === 'marker';
export function boxOf(s) {
  if (s.tool === 'image') return [s.x, s.y, s.x + s.w, s.y + s.h];
  if (s.tool === 'table') return tableBox(s);
  if (s.tool === 'text') { const l = linesOf(s); return [s.x, s.y, s.x + l.w, s.y + l.h]; }
  return inkBox(s.tool === 'shape' ? outline(s) : s);
}
export const boxAround = items => items.map(boxOf).reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);
// The eraser takes ink and shapes. Text, tables and pictures are removed with the lasso, so that a swipe can't take them by mistake.
export const erases = (s, a, b, r) => (isInk(s) || s.tool === 'shape') && inkTouches(s.tool === 'shape' ? outline(s) : s, a, b, r);
export function itemAt(items, p, r) {
  const hit = s => { if (isInk(s) || s.tool === 'shape') return erases(s, p, p, r); const b = boxOf(s); return p[0] > b[0] - r && p[0] < b[2] + r && p[1] > b[1] - r && p[1] < b[3] + r; };
  const all = ordered(items).reverse();
  return all.find(s => s.tool !== 'table' && hit(s)) || all.find(hit); // what lies in a table comes before the table
}
function within(poly, x, y) {
  let odd = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, ay] = poly[i], [bx, by] = poly[j];
    if (ay > y !== by > y && x < (bx - ax) * (y - ay) / (by - ay) + ax) odd = !odd;
  }
  return odd;
}
// The items that lie mostly inside the loop
export function lassoed(items, poly) {
  return items.filter(s => {
    if (isInk(s) || s.tool === 'shape') {
      const f = isInk(s) ? s.pts : outline(s).pts;
      let hit = 0;
      for (let i = 0; i < f.length; i += 3) if (within(poly, f[i], f[i + 1])) hit++;
      return hit > f.length / 6;
    }
    const [x0, y0, x1, y1] = boxOf(s);
    let hit = 0;
    for (const u of [0.1, 0.5, 0.9]) for (const v of [0.1, 0.5, 0.9]) if (within(poly, x0 + (x1 - x0) * u, y0 + (y1 - y0) * v)) hit++;
    return hit > 4;
  });
}
// t moves and resizes: a point p goes to o + (p - o) * k + d
export function moved(s, { k, ox, oy, dx, dy }) {
  const X = x => ox + (x - ox) * k + dx, Y = y => oy + (y - oy) * k + dy, id = newId();
  if (s.tool === 'image') return { ...s, id, x: X(s.x), y: Y(s.y), w: s.w * k, h: s.h * k };
  if (s.tool === 'text') return { ...s, id, x: X(s.x), y: Y(s.y), w: s.w * k, size: s.size * k };
  if (s.tool === 'table') return { ...s, id, x: X(s.x), y: Y(s.y), cols: s.cols.map(v => v * k), rows: s.rows.map(v => v * k), size: s.size * k };
  if (s.tool === 'shape') return { ...s, id, a: [X(s.a[0]), Y(s.a[1])], b: [X(s.b[0]), Y(s.b[1])], size: s.size * k };
  // Smoothing works on points * z, so dividing z by k gives exactly the same line in the new size
  return { ...s, id, size: s.size * k, z: s.z / k, pts: s.pts.map((v, i) => i % 3 === 0 ? X(v) : i % 3 === 1 ? Y(v) : v) };
}

/* ---------- Paper ---------- */
const RULE = '#cfdcf3', MARGIN = '#eb9aa5', LABEL = '#51607f';
const rules = (c, from, to = PAGE_H - 20, x = 0, w = PAGE_W) => { c.fillStyle = RULE; for (let y = from; y < to; y += 36) c.fillRect(x, y, w, 1); };
const label = (c, text, x, y, size = 17) => { c.fillStyle = LABEL; c.font = `600 ${size}px ${FONT}`; c.textBaseline = 'alphabetic'; c.fillText(text, x, y); };
const bar = (c, x, y, w, h) => { c.fillStyle = '#9db1d8'; c.fillRect(x, y, w, h); };
const boxes = (c, x, from, to) => { c.strokeStyle = '#9db1d8'; c.lineWidth = 1.5; for (let y = from; y < to; y += 36) c.strokeRect(x, y - 25, 18, 18); };
export const PAPERS = [
  ['lined', 'Linjerat', c => { rules(c, 107); c.fillStyle = MARGIN; c.fillRect(63, 0, 1, PAGE_H); }],
  ['blank', 'Blankt', () => {}],
  ['grid', 'Rutat', c => {
    c.fillStyle = '#dbe4f5';
    for (let x = 23; x < PAGE_W; x += 27) c.fillRect(x, 0, 1, PAGE_H);
    for (let y = 26; y < PAGE_H; y += 27) c.fillRect(0, y, PAGE_W, 1);
  }],
  ['dots', 'Prickat', c => {
    c.fillStyle = '#a9b8d6';
    c.beginPath();
    for (let y = 26; y < PAGE_H; y += 27) for (let x = 23; x < PAGE_W; x += 27) { c.moveTo(x + 1.4, y); c.arc(x, y, 1.4, 0, 7); }
    c.fill();
  }],
  ['meeting', 'Möte', c => {
    label(c, 'Möte', 40, 66); label(c, 'Datum', 560, 66); label(c, 'Deltagare', 40, 112);
    c.fillStyle = RULE; c.fillRect(100, 70, 440, 1); c.fillRect(625, 70, 155, 1); c.fillRect(135, 116, 645, 1);
    bar(c, 40, 142, 740, 2);
    label(c, 'Anteckningar', 40, 172); rules(c, 212, 700, 40, 740);
    label(c, 'Beslut', 40, 748); rules(c, 788, 870, 40, 740);
    label(c, 'Att göra', 40, 916); label(c, 'Vem', 540, 916); label(c, 'När', 680, 916);
    rules(c, 956, 1140, 40, 740); boxes(c, 42, 956, 1140);
  }],
  ['todo', 'Att göra', c => {
    label(c, 'Att göra', 40, 70, 24); label(c, 'Datum', 560, 70);
    c.fillStyle = RULE; c.fillRect(625, 74, 155, 1);
    bar(c, 40, 96, 740, 2); rules(c, 148, PAGE_H - 20, 40, 740); boxes(c, 42, 148, PAGE_H - 20);
  }],
  ['cornell', 'Cornell', c => {
    rules(c, 107, 920); bar(c, 240, 71, 2, 850); bar(c, 0, 70, PAGE_W, 2); bar(c, 0, 920, PAGE_W, 2);
    label(c, 'Ämne', 40, 50); label(c, 'Datum', 600, 50); label(c, 'Stödord', 40, 98, 15); label(c, 'Sammanfattning', 40, 950, 15);
  }]
];
export const isPaper = t => PAPERS.some(p => p[0] === t);
export const paperOf = page => page.paper?.type || 'lined'; // notes from version 1 have no paper of their own
export function drawPaper(c, page) {
  c.fillStyle = '#fff';
  c.fillRect(0, 0, PAGE_W, PAGE_H);
  if (paperOf(page) !== 'pdf') { PAPERS.find(p => p[0] === paperOf(page))?.[2](c); return; }
  const { back, sharp } = page;
  if (back?.c) c.drawImage(back.c, 0, 0, PAGE_W, PAGE_H);
  else { c.textAlign = 'center'; label(c, back?.failed ? 'PDF-sidan gick inte att visa' : 'Hämtar PDF-sidan …', PAGE_W / 2, 200, 20); c.textAlign = 'left'; }
  if (sharp && back?.c) c.drawImage(sharp.c, ...sharp.at);
}

/* ---------- The grid that things snap to ---------- */
// A help while drawing, never a part of the page. It lies on the lines of squared, dotted and lined paper when the size is theirs.
const MM = PAGE_W / 210; // a page is as wide as an A4 sheet
export const GRIDS = [[3 * MM, 3], [4 * MM, 4], [5 * MM, 5], [6 * MM, 6], [27, 7], [8 * MM, 8], [36, 9], [10 * MM, 10], [12 * MM, 12],
  [15 * MM, 15], [20 * MM, 20], [25 * MM, 25], [30 * MM, 30], [40 * MM, 40]]; // page units, and what it is called in mm
const gridStart = page => paperOf(page) === 'lined' ? [63.5, 107.5] : [23.5, 26.5];
export function drawGrid(c, page, size, px) { // px is the width of a thin line
  const [x0, y0] = gridStart(page);
  c.beginPath();
  for (let x = x0 % size; x < PAGE_W; x += size) { c.moveTo(x, 0); c.lineTo(x, PAGE_H); }
  for (let y = y0 % size; y < PAGE_H; y += size) { c.moveTo(0, y); c.lineTo(PAGE_W, y); }
  c.strokeStyle = 'rgb(31 140 170/.42)';
  c.lineWidth = px;
  c.stroke();
}
// The nearest place on the grid that lies on the page. k is 0 for x and 1 for y.
export function snap(v, k, page, size) {
  const from = gridStart(page)[k] % size, last = Math.floor(((k ? PAGE_H : PAGE_W) - from) / size);
  return from + Math.max(0, Math.min(last, Math.round((v - from) / size))) * size;
}
// The true edges of the things that snap, without room for the width of their lines. Handwriting doesn't snap.
export function edgesOf(items) {
  const tables = items.filter(s => s.tool === 'table'); // a table counts before what is in it
  const list = (tables.length ? tables : items.filter(s => !isInk(s))).map(s => s.tool !== 'shape' ? boxOf(s) :
    [Math.min(s.a[0], s.b[0]), Math.min(s.a[1], s.b[1]), Math.max(s.a[0], s.b[0]), Math.max(s.a[1], s.b[1])]);
  return list.length ? list.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]) : null;
}
// Changes a move so that the edge that is nearest to a grid line lands on it
export function snapMove(e, dx, dy, page, size) {
  return [dx, dy].map((d, k) => {
    const [a, b] = [e[k], e[k + 2]].map(v => snap(v + d, k, page, size) - v - d);
    return d + (Math.abs(b) < Math.abs(a) ? b : a);
  });
}

/* ---------- A whole page ---------- */
export function paint(ctx, s) {
  if (s.tool === 'text') return paintText(ctx, s);
  if (s.tool === 'shape') return paintShape(ctx, s);
  if (s.tool === 'table') return paintTable(ctx, s);
  if (s.tool !== 'image') return paintStroke(ctx, s);
  const i = imageOf(s.file);
  if (i?.el) { ctx.drawImage(i.el, s.x, s.y, s.w, s.h); return; }
  ctx.fillStyle = '#edf2fb';
  ctx.fillRect(s.x, s.y, s.w, s.h);
  if (i?.failed) label(ctx, 'Bilden saknas', s.x + 12, s.y + 28);
}
// Pictures lie at the bottom and tables next, so that writing on them always shows
const level = s => s.tool === 'image' ? 0 : s.tool === 'table' ? 1 : 2;
const ordered = items => items.some(s => level(s) < 2) ? [0, 1, 2].flatMap(l => items.filter(s => level(s) === l)) : [...items];
// page is { strokes, paper } and, for a PDF page, the picture that files.js made of it.
// view = [x0, y0, x1, y1] leaves out what lies outside it, hide is a set of items to leave out,
// under() draws something between the paper and what is on it.
export function drawPage(ctx, page, view, hide, under) {
  drawPaper(ctx, page);
  under?.();
  for (const s of ordered(page.strokes)) {
    if (hide?.has(s)) continue;
    if (view) {
      const b = boxOf(s);
      if (b[2] < view[0] || b[0] > view[2] || b[3] < view[1] || b[1] > view[3]) continue;
    }
    paint(ctx, s);
  }
}
