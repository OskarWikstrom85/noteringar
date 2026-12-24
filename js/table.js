// Tables: { x, y, cols: [width], rows: [height], color, size }. A table is only its lines. What is written in it lies
// on the page as usual, and counts as belonging to the cell its middle (or, for text, its first line) is in, so it comes along when the table changes.
import { PAGE_W, PAGE_H, boxOf, moved } from './page.js';
import { newId } from './db.js';

export const PAD = 6; // room between the lines and the text in a cell
export const MOST = { rows: 40, cols: 12 }, LEAST = { rows: 24, cols: 30 };
const steps = (from, sizes) => sizes.reduce((a, s) => [...a, a[a.length - 1] + s], [from]);
export const linesOf = t => ({ cols: steps(t.x, t.cols), rows: steps(t.y, t.rows) });
const sum = a => a.reduce((x, y) => x + y, 0);
export const tableBox = t => [t.x, t.y, t.x + sum(t.cols), t.y + sum(t.rows)];
export function paintTable(ctx, t) {
  const [x0, y0, x1, y1] = tableBox(t), { cols, rows } = linesOf(t);
  ctx.beginPath();
  for (const x of cols) { ctx.moveTo(x, y0); ctx.lineTo(x, y1); }
  for (const y of rows) { ctx.moveTo(x0, y); ctx.lineTo(x1, y); }
  ctx.strokeStyle = t.color;
  ctx.lineWidth = t.size;
  ctx.lineCap = 'square';
  ctx.stroke();
}
export function cellAt(t, x, y) {
  const { cols, rows } = linesOf(t), find = (l, v) => l.findIndex((from, i) => v >= from && v < l[i + 1]);
  const r = find(rows, y), c = find(cols, x);
  return r < 0 || c < 0 ? null : [r, c];
}
export function cellBox(t, [r, c]) {
  const { cols, rows } = linesOf(t);
  return [cols[c], rows[r], cols[c + 1], rows[r + 1]];
}
export function cellOf(t, s) {
  const b = boxOf(s);
  return s.tool === 'text' ? cellAt(t, s.x + 1, s.y + s.size / 2) : cellAt(t, (b[0] + b[2]) / 2, (b[1] + b[3]) / 2); // text can be taller than its cell
}
export const contentsOf = (t, items) => items.filter(s => s.tool !== 'table' && cellOf(t, s));

// Gives the table a new layout and moves what is in it. rowTo and colTo say where a row or column has gone, or -1
// if it was taken away. Gives { table, items, add, del }; items is everything in the table afterwards.
export function relayout(t, all, next, rowTo = i => i, colTo = i => i) {
  const table = { ...t, ...next, id: newId() }, was = linesOf(t), now = linesOf(table), items = [table], add = [table], del = [t];
  for (const s of contentsOf(t, all)) {
    const [r, c] = cellOf(t, s), r2 = rowTo(r), c2 = colTo(c);
    if (r2 < 0 || c2 < 0) { del.push(s); continue; }
    const dx = now.cols[c2] - was.cols[c], dy = now.rows[r2] - was.rows[r];
    const w = s.tool === 'text' && Math.abs(s.w - t.cols[c] + 2 * PAD) < 1 ? table.cols[c2] - 2 * PAD : s.w; // text that fills its cell
    if (!dx && !dy && w === s.w) { items.push(s); continue; }
    const m = moved(s, { k: 1, ox: 0, oy: 0, dx, dy });
    if (s.tool === 'text') m.w = w;
    items.push(m); add.push(m); del.push(s);
  }
  return { table, items, add, del };
}
// Makes everything smaller if it doesn't fit, or gives null if it would be too small to write in
function fit(sizes, room, least) {
  const k = room / sum(sizes);
  if (k >= 1) return sizes;
  const out = sizes.map(s => s * k);
  return out.every((s, i) => s >= Math.min(least, sizes[i] - 0.01)) ? out : null;
}
export const room = (t, key) => key === 'cols' ? PAGE_W - 4 - t.x : PAGE_H - 4 - t.y;
// key is 'rows' or 'cols'. The new one goes in at the place `at` and gets the size of `like`.
export function addLine(t, all, key, at, like) {
  if (t[key].length >= MOST[key]) return null;
  const sizes = fit([...t[key].slice(0, at), t[key][like], ...t[key].slice(at)], room(t, key), LEAST[key]);
  const to = i => i >= at ? i + 1 : i;
  return sizes && relayout(t, all, { [key]: sizes }, key === 'rows' ? to : undefined, key === 'cols' ? to : undefined);
}
export function dropLine(t, all, key, at) {
  const to = i => i === at ? -1 : i > at ? i - 1 : i;
  return relayout(t, all, { [key]: t[key].filter((_, i) => i !== at) }, key === 'rows' ? to : undefined, key === 'cols' ? to : undefined);
}
// Text that is taller than its row makes the row taller, as far as the page allows
export function growRow(t, all, text) {
  const cell = cellOf(t, text);
  if (!cell) return null;
  const need = boxOf(text)[3] + 2 - cellBox(t, cell)[3], left = room(t, 'rows') - sum(t.rows);
  return need > 0.5 && left > 0.5 ? relayout(t, all, { rows: t.rows.map((h, i) => i === cell[0] ? h + Math.min(need, left) : h) }) : null;
}
export function newTable(rows, cols, unit) { // unit is the size of the grid, if there is one
  let w = Math.min(180, 700 / cols), h = Math.min(36, 1040 / rows);
  if (unit) {
    w = Math.max(1, Math.floor(w / unit + 0.01)) * unit;
    h = Math.max(1, Math.round(h / unit)) * unit;
    if (w < LEAST.cols || w * cols > PAGE_W - 40) w = 700 / cols;
    if (h < LEAST.rows) h = Math.ceil(LEAST.rows / unit) * unit;
    if (h * rows > PAGE_H - 40) h = 1040 / rows;
  }
  return { tool: 'table', color: '#14203f', size: 1.5, x: 0, y: 0, cols: Array(cols).fill(w), rows: Array(rows).fill(h) };
}
