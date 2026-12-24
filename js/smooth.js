// Smoothing shared by all the pens. Points are [x, y, pressure] in screen pixels, with a fourth value for the pencil's lean.
const STEP = 1;
export function resample(pts) {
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
        fine.push([h0 * b[0] + h1 * mx + h2 * c[0] + h3 * wx, h0 * b[1] + h1 * my + h2 * c[1] + h3 * wy, b[2] + (c[2] - b[2]) * t, (b[3] || 0) + ((c[3] || 0) - (b[3] || 0)) * t]);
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
      a = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, (a[3] || 0) + ((b[3] || 0) - (a[3] || 0)) * t];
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
export function blur(v, sigma, pin) {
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
export function soften(v, sigma) {
  const a = blur(v, sigma, true), rest = blur(v.map((x, i) => x - a[i]), sigma, true);
  return a.map((x, i) => x + rest[i]); // the second pass gives back the size the first one took
}
// How hard the pen is pressed, 0 to 1. The S-curve puts most of the change in the middle of the range up to
// `full`, since normal writing only uses the lower part of the pen's scale.
export function pressed(p, pen) {
  const t = Math.max(0, Math.min(1, (p - 0.03) / (pen.full / 100 - 0.03)));
  return t * t * (3 - 2 * t);
}

const { getStrokeOutlinePoints } = window.PerfectFreehand;
const SCALE = 4; // perfect-freehand skips details under about 3 units, so it works on an enlarged stroke
// A smoothed line in the form perfect-freehand wants. ps is half the width at each point, as a share of the size.
export function spine(xs, ys, ps) {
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
  if (out.length > 1) out[0].vector = out[1].vector;
  return out;
}
export const trace = (line, size) => getStrokeOutlinePoints(line, { size: size * SCALE, thinning: 1, smoothing: 0.15, simulatePressure: false, last: true })
  .map(p => [p[0] / SCALE, p[1] / SCALE]);
// Draws round an outline with soft corners, and takes it from screen pixels back to page units
export function closed(o, z) {
  const path = new Path2D(), n = o.length;
  if (n < 3) return path;
  for (const p of o) { p[0] /= z; p[1] /= z; }
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  path.moveTo(...mid(o[n - 1], o[0]));
  for (let i = 0; i < n; i++) path.quadraticCurveTo(o[i][0], o[i][1], ...mid(o[i], o[(i + 1) % n]));
  path.closePath();
  return path;
}
