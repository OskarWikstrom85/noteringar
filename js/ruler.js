// A ruler that lies on the screen, over the pages. Fingers move and turn it, and ink that starts at an edge follows it.
import { PAGE_W } from './page.js';
import { $ } from './ui.js';

const WIDE = 84, NEAR = 24;  // screen px: its breadth, and how far outside the edge the pen is still caught
const MM = PAGE_W / 210;     // a page is as wide as an A4 sheet, so the marks are right on paper
const el = $('ruler'), turn = $('rulerTurn');
let at = null; // { x, y, a }: its middle on the screen and its angle in degrees. It reaches past the screen both ways.
let hold = null;

export const rulerOn = () => !!at;
export function toggleRuler(w, h) {
  at = at ? null : { x: w / 2, y: h / 2, a: 0 };
  hold = null;
  el.hidden = !at;
}
export function drawRuler(z, w, h) {
  if (!at) return;
  at.x = Math.max(0, Math.min(w, at.x));
  at.y = Math.max(0, Math.min(h, at.y));
  el.style.width = 2 * Math.ceil(Math.hypot(w, h)) + 'px';
  el.style.setProperty('--mm', MM * z + 'px');
  el.classList.toggle('coarse', MM * z < 3);
  el.style.transform = `translate(${at.x}px, ${at.y}px) rotate(${at.a}deg) translate(-50%, -50%)`;
  const deg = Math.round(((-at.a % 180) + 180) % 180) % 180;
  turn.textContent = Math.min(deg, 180 - deg) + '°'; // the slope, whichever way it leans
}
const across = () => [-Math.sin(at.a * Math.PI / 180), Math.cos(at.a * Math.PI / 180)];
const offset = (x, y) => { const [nx, ny] = across(); return (x - at.x) * nx + (y - at.y) * ny; };
export const onRuler = (x, y) => !!at && Math.abs(offset(x, y)) <= WIDE / 2;
// For ink that starts on the ruler or just beside it: a function that puts a point on the nearest edge.
// half is half the width of the ink, so that the line lies against the edge and not under it.
export function edgeAt(x, y, half) {
  if (!at) return null;
  const d = offset(x, y), [nx, ny] = across(), to = (d < 0 ? -1 : 1) * (WIDE / 2 + half);
  if (Math.abs(d) > WIDE / 2 + NEAR) return null;
  return (px, py) => { const move = to - offset(px, py); return [px + nx * move, py + ny * move]; };
}

/* ---------- Moving it ---------- */
const middle = f => f.length < 2 ? [f[0].x, f[0].y] : [(f[0].x + f[1].x) / 2, (f[0].y + f[1].y) / 2];
const angle = f => f.length < 2 ? 0 : Math.atan2(f[1].y - f[0].y, f[1].x - f[0].x) * 180 / Math.PI;
export const holdingRuler = () => !!hold;
export function holdRuler(fingers, time) { // called again when a finger comes or goes; time is given only the first time
  hold = { from: { ...at }, mid: middle(fingers), angle: angle(fingers), first: hold?.first || { time, at: { ...at } } };
}
export function followRuler(fingers) {
  const [mx, my] = hold.mid, [x, y] = middle(fingers), by = angle(fingers) - hold.angle;
  let a = hold.from.a + by;
  if (fingers.length > 1) { const even = Math.round(a / 45) * 45; if (Math.abs(a - even) < 2) a = even; }
  const r = (a - hold.from.a) * Math.PI / 180, dx = hold.from.x - mx, dy = hold.from.y - my;
  at = { x: x + dx * Math.cos(r) - dy * Math.sin(r), y: y + dx * Math.sin(r) + dy * Math.cos(r), a };
}
// When the pen comes down, a push that the hand has only just given is taken back
export function dropRuler(time) {
  if (hold && time - hold.first.time < 400) at = hold.first.at;
  hold = null;
}
export function turnRuler(by) { at.a = Math.round(at.a + by); }
