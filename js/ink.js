// Turns pen samples into ink. The feel was tuned and approved on the pen test page:
// change the numbers in STANDARD only if Oskar asks for it.
const { getStroke, getStrokeOutlinePoints } = window.PerfectFreehand;

export const PAGE_W = 820, PAGE_H = 1160; // page units; 1 unit is 1 CSS px on a portrait iPad at normal zoom

export const FEELS = {
  ball: { thinning: 65, full: 55, soft: 50, taper: 0 },  // thicker when pressed, round ends
  ink: { thinning: 100, full: 55, soft: 60, taper: 1 },  // strongest pressure effect, narrow ends
  first: { thinning: 60, full: 55, soft: 0, taper: 0 }   // perfect-freehand's own smoothing
};
export const STANDARD = { feel: 'ball', thinning: 65, full: 55, soft: 50 };

/*
A stroke never changes once it is written:
{ id, note, page, n, tool: 'pen' | 'marker', color, size, z, sim, pen: {feel, thinning, full, soft}, pts: Float32Array }
pts is x, y, pressure, x, y, pressure ... in page units. z is the zoom it was written at: smoothing works in
screen pixels, so small letters written zoomed in keep their detail. sim means there was no real pressure.
*/

const STEP = 1;
function resample(pts) {
  // A curve through the samples, cut into even steps, so that fast strokes don't turn into straight pieces.
  const fine = [pts[0]];
  for (let i = 0; i < pts.length - 1; i++) {
    const b = pts[i], c = pts[i + 1], d = Math.hypot(c[0] - b[0], c[1] - b[1]);
    const n = Math.ceil(d / STEP);
    if (n > 1) {
      const a = pts[i - 1] || b, e = pts[i + 2] || c;
      const da = Math.hypot(b[0] - a[0], b[1] - a[1]), de = Math.hypot(e[0] - c[0], e[1] - c[1]);
      const m = k => (c[k] - a[k]) * d / (da + d), w = k => (e[k] - b[k]) * d / (d + de);
      const mx = m(0), my = m(1), wx = w(0), wy = w(1);
      for (let j = 1; j < n; j++) {
        const t = j / n, t2 = t * t, t3 = t2 * t;
        const h0 = 2 * t3 - 3 * t2 + 1, h1 = t3 - 2 * t2 + t, h2 = 3 * t2 - 2 * t3, h3 = t3 - t2;
        fine.push([h0 * b[0] + h1 * mx + h2 * c[0] + h3 * wx, h0 * b[1] + h1 * my + h2 * c[1] + h3 * wy, b[2] + (c[2] - b[2]) * t]);
      }
    }
    fine.push(c);
  }
  const out = [fine[0]];
  let need = STEP;
  for (let i = 1; i < fine.length; i++) {
    let a = fine[i - 1];
    const b = fine[i];
    let d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    while (d >= need) {
      const t = need / d;
      a = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
      out.push(a);
      d -= need;
      need = STEP;
    }
    need -= d;
  }
  const end = fine[fine.length - 1], tip = out[out.length - 1];
  if (out.length > 1 && Math.hypot(end[0] - tip[0], end[1] - tip[1]) < STEP / 2) out[out.length - 1] = end;
  else out.push(end);
  return out;
}
// Gaussian average. With pin, the window shrinks towards the ends so the line still starts and stops at the pen.
function blur(v, sigma, pin) {
  const R = Math.ceil(sigma * 2.5), g = [], n = v.length, out = new Array(n);
  for (let j = 0; j <= R; j++) g.push(Math.exp(-j * j / (2 * sigma * sigma)));
  for (let i = 0; i < n; i++) {
    const r = pin ? Math.min(R, i, n - 1 - i) : R;
    let sum = v[i], w = 1;
    for (let j = 1; j <= r; j++) {
      if (i - j >= 0) { sum += v[i - j] * g[j]; w += g[j]; }
      if (i + j < n) { sum += v[i + j] * g[j]; w += g[j]; }
    }
    out[i] = sum / w;
  }
  return out;
}
function soften(v, sigma) {
  const a = blur(v, sigma, true), rest = blur(v.map((x, i) => x - a[i]), sigma, true);
  return a.map((x, i) => x + rest[i]); // the second pass gives back the size the first one took
}
// Pressure -> width, as a share of the chosen size. The S-curve puts most of the change in the
// middle of the range up to `full`, since normal writing only uses the lower part of the pen's scale.
function widthAt(p, pen) {
  const t = Math.max(0, Math.min(1, (p - 0.03) / (pen.full / 100 - 0.03)));
  const e = t * t * (3 - 2 * t);
  return 1 + pen.thinning / 100 * (1.4 * e - 0.65);
}
const SCALE = 4; // perfect-freehand skips details under about 3 units, so it works on an enlarged stroke
function outlinePx(pts, width, pen, sim) {
  const thinning = pen.thinning / 100;
  const plain = () => getStroke(pts, { size: width, thinning, streamline: 0.35, smoothing: 0.5, simulatePressure: sim, last: true });
  if (pen.feel === 'first' || !pen.soft) return plain();
  const line = resample(pts);
  if (line.length < 4) return plain(); // a dot
  const sigma = pen.soft / 100 * 7;
  const xs = soften(line.map(p => p[0]), sigma), ys = soften(line.map(p => p[1]), sigma);
  // With thinning 1, perfect-freehand uses pressure as radius / size, so half the width goes in as pressure.
  const ps = blur(line.map(p => (sim ? 1 : widthAt(p[2], pen)) / 2), 5, false);
  const out = [];
  let run = 0;
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i] * SCALE, y = ys[i] * SCALE, q = out[out.length - 1];
    if (!q) { out.push({ point: [x, y], pressure: ps[i], vector: [1, 1], distance: 0, runningLength: 0 }); continue; }
    const dx = q.point[0] - x, dy = q.point[1] - y, d = Math.hypot(dx, dy);
    if (d < 0.01) continue;
    run += d;
    out.push({ point: [x, y], pressure: ps[i], vector: [dx / d, dy / d], distance: d, runningLength: run });
  }
  if (out.length < 2) return plain();
  out[0].vector = out[1].vector;
  const size = width * SCALE * 0.8;
  if (FEELS[pen.feel].taper) { // ease the width in and out, with ends that stay round
    const reach = Math.min(size * 5, run / 3);
    for (const p of out) p.pressure *= Math.min(1, 0.35 + p.runningLength / reach, 0.35 + (run - p.runningLength) / reach);
  }
  return getStrokeOutlinePoints(out, { size, thinning: 1, smoothing: 0.15, simulatePressure: false, last: true })
    .map(p => [p[0] / SCALE, p[1] / SCALE]);
}
const MARKER = { feel: 'ball', thinning: 0, full: 55, soft: 50 }; // even width

// s is a stroke or the settings of one being written; pts is [[x, y, pressure], ...] in page units.
export function makePath(s, pts) {
  const z = s.z, marker = s.tool === 'marker';
  const o = outlinePx(pts.map(p => [p[0] * z, p[1] * z, p[2]]), s.size * z, marker ? MARKER : s.pen, marker || s.sim);
  const path = new Path2D(), n = o.length;
  if (n < 3) return path;
  for (const p of o) { p[0] /= z; p[1] /= z; }
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  path.moveTo(...mid(o[n - 1], o[0]));
  for (let i = 0; i < n; i++) path.quadraticCurveTo(o[i][0], o[i][1], ...mid(o[i], o[(i + 1) % n]));
  path.closePath();
  return path;
}
export const pack = pts => Float32Array.from(pts.flat());
function unpack(f) {
  const out = [];
  for (let i = 0; i < f.length; i += 3) out.push([f[i], f[i + 1], f[i + 2]]);
  return out;
}

const paths = new WeakMap(), boxes = new WeakMap();
function pathOf(s) {
  let p = paths.get(s);
  if (!p) paths.set(s, p = makePath(s, unpack(s.pts)));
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
    const m = s.size + 2;
    boxes.set(s, b = [b[0] - m, b[1] - m, b[2] + m, b[3] + m]);
  }
  return b;
}

export function paint(ctx, s) {
  ctx.globalCompositeOperation = s.tool === 'marker' ? 'multiply' : 'source-over'; // the text shows through a marker
  ctx.fillStyle = s.color;
  ctx.fill(pathOf(s));
  ctx.globalCompositeOperation = 'source-over';
}
// Draws a page in page units. view = [x0, y0, x1, y1] leaves out strokes that lie outside it.
export function drawPage(ctx, strokes, view) {
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, PAGE_W, PAGE_H);
  ctx.fillStyle = '#cfdcf3';
  for (let y = 107; y < PAGE_H - 20; y += 36) ctx.fillRect(0, y, PAGE_W, 1);
  ctx.fillStyle = '#eb9aa5';
  ctx.fillRect(63, 0, 1, PAGE_H);
  for (const s of strokes) {
    if (view) {
      const b = boxOf(s);
      if (b[2] < view[0] || b[0] > view[2] || b[3] < view[1] || b[1] > view[3]) continue;
    }
    paint(ctx, s);
  }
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
  const r = radius + s.size / 2, f = s.pts;
  for (let i = 0; i < f.length; i += 3) {
    const j = i + 3 < f.length ? i + 3 : i;
    const px = f[i], py = f[i + 1], qx = f[j], qy = f[j + 1];
    if (toSeg(px, py, a[0], a[1], b[0], b[1]) < r || toSeg(a[0], a[1], px, py, qx, qy) < r || toSeg(b[0], b[1], px, py, qx, qy) < r ||
        (side(a[0], a[1], b[0], b[1], px, py) * side(a[0], a[1], b[0], b[1], qx, qy) < 0 &&
         side(px, py, qx, qy, a[0], a[1]) * side(px, py, qx, qy, b[0], b[1]) < 0)) return true;
  }
  return false;
}
