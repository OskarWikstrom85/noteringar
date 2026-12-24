// The pens besides the ball pen: pencil, fountain pen, dashed and dotted.
import { resample, blur, soften, pressed, spine, trace, closed } from './smooth.js';

export const KINDS = [['ball', 'Kulspetspenna'], ['pencil', 'Blyertspenna'], ['fountain', 'Reservoarpenna'], ['dash', 'Streckad penna'], ['dot', 'Prickad penna']];
export const isKind = k => KINDS.some(x => x[0] === k);

// The middle of the stroke in screen pixels: x, y, pressure and lean at even steps
function centre(s, pts) {
  const line = resample(pts.map(p => [p[0] * s.z, p[1] * s.z, p[2], p[3]])), sigma = s.pen.soft / 100 * 7;
  const get = k => line.map(p => p[k] || 0), smooth = v => sigma && line.length > 3 ? soften(v, sigma) : v;
  return { n: line.length, x: smooth(get(0)), y: smooth(get(1)), p: blur(get(2), 5, false), l: blur(get(3), 8, false) };
}
function circle(path, x, y, r) { path.moveTo(x + r, y); path.arc(x, y, r, 0, 2 * Math.PI); }

/* ---------- Fountain pen ---------- */
// A flat nib held at 45 degrees: thin on the way up to the right, broad on the way down to the right.
const C = Math.SQRT1_2;
function fountain(s, pts) {
  // Every other point is enough for a smooth edge, and halves the work
  const all = centre(s, pts), [x, y, p] = [all.x, all.y, all.p].map(v => v.filter((_, i) => i % 2 === 0 || i === v.length - 1)), n = x.length, path = new Path2D(), z = s.z, feel = s.pen.thinning / 100;
  const nib = i => { const f = s.size * z * (s.sim ? 1 : 1 + feel * 0.7 * (pressed(p[i], s.pen) - 0.5)); return [0.72 * f, 0.15 * f]; };
  const stamp = i => {
    const [a, b] = nib(i);
    path.moveTo((x[i] + a * C) / z, (y[i] - a * C) / z);
    path.ellipse(x[i] / z, y[i] / z, a / z, b / z, -Math.PI / 4, 0, 2 * Math.PI);
  };
  // Where the edge of the nib is when it moves in the direction dx, dy
  const edge = (i, dx, dy) => {
    const d = Math.hypot(dx, dy) || 1, [a, b] = nib(i), nu = (-dy - dx) / d * C, nv = (dx - dy) / d * C, w = Math.hypot(a * nu, b * nv);
    const u = a * a * nu / w, v = b * b * nv / w;
    return [(u + v) * C, (v - u) * C];
  };
  stamp(0);
  let last = null, turned = null;
  for (let i = 1; i < n; i++) {
    const h = i + 1 < n ? i + 1 : i, dx = x[h] - x[i - 1], dy = y[h] - y[i - 1], e = edge(i, dx, dy), at = Math.atan2(dy, dx);
    const f = last || edge(i - 1, dx, dy);
    const q = [[x[i - 1] + f[0], y[i - 1] + f[1]], [x[i] + e[0], y[i] + e[1]], [x[i] - e[0], y[i] - e[1]], [x[i - 1] - f[0], y[i - 1] - f[1]]];
    // Every piece goes round the same way, so that no holes appear where they overlap
    if (q.reduce((sum, a, k) => { const b = q[(k + 1) % 4]; return sum + a[0] * b[1] - b[0] * a[1]; }, 0) < 0) q.reverse();
    q.forEach((c, k) => path[k ? 'lineTo' : 'moveTo'](c[0] / z, c[1] / z));
    path.closePath();
    if (turned === null) turned = at;
    if (Math.abs(Math.atan2(Math.sin(at - turned), Math.cos(at - turned))) > 0.35) { stamp(i - 1); turned = at; }
    last = e;
  }
  stamp(n - 1);
  return ctx => { ctx.fillStyle = s.color; ctx.fill(path); };
}

/* ---------- Dashed and dotted ---------- */
function dash(s, pts) {
  const { n, x, y } = centre(s, pts), path = new Path2D(), z = s.z;
  path.moveTo(x[0] / z, y[0] / z);
  for (let i = 1; i < n; i++) path.lineTo(x[i] / z, y[i] / z);
  return ctx => {
    ctx.save();
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.size * 0.8;
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.setLineDash([s.size * 3, s.size * 2.4]);
    ctx.stroke(path);
    ctx.restore();
  };
}
function dot(s, pts) {
  const { n, x, y } = centre(s, pts), path = new Path2D(), z = s.z, gap = s.size * z * 2.1, r = s.size * 0.55;
  circle(path, x[0] / z, y[0] / z, r);
  let left = gap;
  for (let i = 1; i < n; i++) {
    let d = Math.hypot(x[i] - x[i - 1], y[i] - y[i - 1]), from = 0;
    const all = d;
    while (d >= left) {
      from += left;
      d -= left;
      const t = from / all;
      circle(path, (x[i - 1] + (x[i] - x[i - 1]) * t) / z, (y[i - 1] + (y[i] - y[i - 1]) * t) / z, r);
      left = gap;
    }
    left -= d;
  }
  return ctx => { ctx.fillStyle = s.color; ctx.fill(path); };
}

/* ---------- Pencil ---------- */
// The paper has a grain: a light pencil only colours the tops, a hard one reaches further down. The stroke is
// drawn in three layers that colour one height each, and the harder layers are only as broad as the pressure allows.
const TILE = 256, GRAIN = 0.5; // tile pixels, and page units to a pixel
const HEIGHTS = [[0, 0.42], [0.4, 0.74], [0.72, 0.97]];
let grain = null;
function makeGrain() {
  let seed = 7;
  const rnd = () => { seed = seed * 16807 % 2147483647; return seed / 2147483647; };
  const noise = times => {
    let v = Float32Array.from({ length: TILE * TILE }, rnd);
    for (let t = 0; t < times; t++) {
      const o = new Float32Array(v.length);
      for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
        let sum = 0;
        for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) sum += v[(y + j & 255) * TILE + (x + i & 255)];
        o[y * TILE + x] = sum / 9;
      }
      v = o;
    }
    return v;
  };
  const fine = noise(0), coarse = noise(2), sum = fine.map((v, i) => v + 2.5 * coarse[i]);
  const order = Uint32Array.from(sum.keys()).sort((a, b) => sum[a] - sum[b]);
  grain = new Float32Array(sum.length);
  order.forEach((at, rank) => { grain[at] = rank / sum.length; }); // now 40 % of it lies under 0.4
}
const patterns = new Map();
function patternOf(ctx, color, layer) {
  const key = color + layer;
  let p = patterns.get(key);
  if (p) return p;
  if (!grain) makeGrain();
  if (patterns.size > 40) patterns.clear();
  const c = document.createElement('canvas'), x = c.getContext('2d'), rgb = parseInt(color.slice(1), 16), [lo, hi] = HEIGHTS[layer];
  c.width = c.height = TILE;
  const img = x.createImageData(TILE, TILE);
  for (let i = 0; i < grain.length; i++) {
    img.data[i * 4] = rgb >> 16;
    img.data[i * 4 + 1] = rgb >> 8 & 255;
    img.data[i * 4 + 2] = rgb & 255;
    const on = Math.max(0, Math.min(1, Math.min(lo ? (grain[i] - lo) / 0.3 + 0.5 : 1, (hi - grain[i]) / 0.3 + 0.5)));
    img.data[i * 4 + 3] = layer ? 165 * on : 45 + 130 * on; // the first layer also has a thin tone all over
  }
  x.putImageData(img, 0, 0);
  p = ctx.createPattern(c, 'repeat');
  p.setTransform(new DOMMatrix().scale(GRAIN));
  patterns.set(key, p);
  return p;
}
const ramp = (from, to, v) => { const t = Math.max(0, Math.min(1, (v - from) / (to - from))); return t * t * (3 - 2 * t); };
function pencil(s, pts) {
  const { n, x, y, p, l } = centre(s, pts), hard = p.map(v => s.sim ? 0.5 : pressed(v, s.pen));
  const wide = hard.map((e, i) => 0.75 * (0.8 + 0.4 * e) * (1 + 4.5 * l[i] ** 1.5)); // share of the size
  const dark = hard.map((e, i) => e * (1 - 0.5 * l[i]));
  const layers = [() => 1, d => ramp(0.08, 0.5, d), d => ramp(0.45, 0.95, d)].map(f => {
    const half = wide.map((w, i) => w * f(dark[i]) / 2);
    if (Math.max(...half) < 0.02) return null;
    const line = n > 3 ? spine(x, y, half) : [];
    if (line.length > 1) return closed(trace(line, s.size * s.z), s.z);
    const path = new Path2D();
    circle(path, x[0] / s.z, y[0] / s.z, Math.max(...half) * s.size);
    return path;
  });
  return ctx => layers.forEach((path, i) => { if (path) { ctx.fillStyle = patternOf(ctx, s.color, i); ctx.fill(path); } });
}
// 0 at the angle most people write at, 1 when the pencil lies almost flat
export function leanOf(e) {
  let up = e.altitudeAngle;
  if (e.tiltX || e.tiltY) { const t = v => Math.tan(v * Math.PI / 180); up = Math.atan(1 / Math.hypot(t(e.tiltX), t(e.tiltY))); }
  if (up === undefined) return 0;
  return Math.max(0, Math.min(1, (48 - up * 180 / Math.PI) / 25));
}

const MAKE = { pencil, fountain, dash, dot };
export const paintKind = (s, pts) => MAKE[s.kind](s, pts);
