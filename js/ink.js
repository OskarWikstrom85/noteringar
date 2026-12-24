// Turns pen samples into ink. The feel was tuned and approved on the pen test page:
// change the numbers in STANDARD only if Oskar asks for it.
import { resample, blur, soften, pressed, spine, trace, closed } from './smooth.js';
import { paintKind } from './pens.js';
const { getStroke } = window.PerfectFreehand;

export const FEELS = {
  ball: { thinning: 65, full: 55, soft: 50, taper: 0 },  // thicker when pressed, round ends
  ink: { thinning: 100, full: 55, soft: 60, taper: 1 },  // strongest pressure effect, narrow ends
  first: { thinning: 60, full: 55, soft: 0, taper: 0 }   // perfect-freehand's own smoothing
};
export const STANDARD = { feel: 'ball', thinning: 65, full: 55, soft: 50 };

/*
A stroke never changes once it is written:
{ id, note, page, n, tool: 'pen' | 'marker', kind, color, size, z, sim, pen: {feel, thinning, full, soft}, pts: Float32Array, lean }
pts is x, y, pressure, x, y, pressure ... in page units. z is the zoom it was written at: smoothing works in
screen pixels, so small letters written zoomed in keep their detail. sim means there was no real pressure.
kind is one of KINDS in pens.js, and strokes from before version 3 have none: they are 'ball'. lean is only there
for a pencil that leaned: a Uint8Array with 0 (as when writing) to 100 (nearly flat) for each point.
*/

// Pressure -> width, as a share of the chosen size. thinning goes up to 200, where a light touch would give no width at all.
const widthAt = (p, pen) => Math.max(0.12, 1 + pen.thinning / 100 * (1.4 * pressed(p, pen) - 0.65));
function outlinePx(pts, width, pen, sim) {
  const thinning = Math.min(1, pen.thinning / 100);
  const plain = () => getStroke(pts, { size: width, thinning, streamline: 0.35, smoothing: 0.5, simulatePressure: sim, last: true });
  if (pen.feel === 'first' || !pen.soft) return plain();
  const line = resample(pts);
  if (line.length < 4) return plain(); // a dot
  const sigma = pen.soft / 100 * 7;
  const xs = soften(line.map(p => p[0]), sigma), ys = soften(line.map(p => p[1]), sigma);
  // With thinning 1, perfect-freehand uses pressure as radius / size, so half the width goes in as pressure.
  const ps = blur(line.map(p => (sim ? 1 : widthAt(p[2], pen)) / 2), 5, false);
  const out = spine(xs, ys, ps);
  if (out.length < 2) return plain();
  const size = width * 0.8;
  if (FEELS[pen.feel].taper) { // ease the width in and out, with ends that stay round
    const run = out[out.length - 1].runningLength, reach = Math.min(size * 4 * 5, run / 3);
    for (const p of out) p.pressure *= Math.min(1, 0.35 + p.runningLength / reach, 0.35 + (run - p.runningLength) / reach);
  }
  return trace(out, size);
}
const MARKER = { feel: 'ball', thinning: 0, full: 55, soft: 50 }; // even width

// s is a stroke or the settings of one being written; pts is [[x, y, pressure], ...] in page units.
export function makePath(s, pts) {
  const z = s.z, marker = s.tool === 'marker';
  const o = outlinePx(pts.map(p => [p[0] * z, p[1] * z, p[2]]), s.size * z, marker ? MARKER : s.pen, marker || s.sim);
  return closed(o, z);
}
export const pack = pts => Float32Array.from(pts.flatMap(p => [p[0], p[1], p[2]]));
// How far the pencil leaned, in whole percent. An upright pencil needs none of it.
export const packLean = pts => pts.some(p => p[3]) ? Uint8Array.from(pts, p => Math.round((p[3] || 0) * 100)) : undefined;
function unpack({ pts: f, lean }) {
  const out = [];
  for (let i = 0; i < f.length; i += 3) out.push(lean ? [f[i], f[i + 1], f[i + 2], lean[i / 3] / 100] : [f[i], f[i + 1], f[i + 2]]);
  return out;
}

// Gives a function that draws the stroke. Working out the shape is slow, drawing it is quick.
const plainPen = s => !s.kind || s.kind === 'ball';
function shapeInk(s, pts) {
  if (!plainPen(s)) return paintKind(s, pts);
  const path = makePath(s, pts);
  return ctx => { ctx.fillStyle = s.color; ctx.fill(path); };
}
export const paintLive = (ctx, s, pts) => shapeInk(s, pts)(ctx);

const inks = new WeakMap(), boxes = new WeakMap();
function inkOf(s) {
  let p = inks.get(s);
  if (!p) inks.set(s, p = shapeInk(s, unpack(s)));
  return p;
}
export function boxOf(s) {
  let b = boxes.get(s);
  if (!b) {
    b = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i < s.pts.length; i += 3) {
      b[0] = Math.min(b[0], s.pts[i]); b[1] = Math.min(b[1], s.pts[i + 1]);
      b[2] = Math.max(b[2], s.pts[i]); b[3] = Math.max(b[3], s.pts[i + 1]);
    }
    const m = s.size * (s.lean ? 2.4 : s.kind === 'fountain' ? 1.3 : 1) + 2; // a leaning pencil is broader
    boxes.set(s, b = [b[0] - m, b[1] - m, b[2] + m, b[3] + m]);
  }
  return b;
}

export function paintStroke(ctx, s) {
  ctx.globalCompositeOperation = s.tool === 'marker' ? 'multiply' : 'source-over'; // the text shows through a marker
  inkOf(s)(ctx);
  ctx.globalCompositeOperation = 'source-over';
}

/* ---------- Eraser ---------- */
const toSeg = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
};
const side = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
// Does an eraser of this radius, moved from a to b, touch the stroke?
export function touches(s, a, b, radius) {
  const box = boxOf(s);
  if (Math.max(a[0], b[0]) + radius < box[0] || Math.min(a[0], b[0]) - radius > box[2] ||
      Math.max(a[1], b[1]) + radius < box[1] || Math.min(a[1], b[1]) - radius > box[3]) return false;
  const r = radius + s.size * (s.lean ? 1.2 : 0.5), f = s.pts;
  for (let i = 0; i < f.length; i += 3) {
    const j = i + 3 < f.length ? i + 3 : i;
    const px = f[i], py = f[i + 1], qx = f[j], qy = f[j + 1];
    if (toSeg(px, py, a[0], a[1], b[0], b[1]) < r || toSeg(a[0], a[1], px, py, qx, qy) < r || toSeg(b[0], b[1], px, py, qx, qy) < r ||
        (side(a[0], a[1], b[0], b[1], px, py) * side(a[0], a[1], b[0], b[1], qx, qy) < 0 &&
         side(px, py, qx, qy, a[0], a[1]) * side(px, py, qx, qy, b[0], b[1]) < 0)) return true;
  }
  return false;
}
