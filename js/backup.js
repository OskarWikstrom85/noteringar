import * as db from './db.js';
import { isPaper } from './page.js';
import { isKind } from './pens.js';

/*
The file is ordinary JSON, laid out with one folder list, one template and one note to a line. So it can be read a
line at a time, and a library full of PDF files never has to fit in the memory at once.
Points are whole numbers (x and y in hundredths, pressure in thousandths), each stored as the difference from the
point before, which keeps the file small. Pictures and PDF files are base64.
Format 1 (app version 1) had no templates, papers or files. Format 2 had only one kind of pen and no tables. Both can still be read.
*/
const UNIT = [100, 100, 1000];
function encode(f) {
  const out = [], last = [0, 0, 0];
  for (let i = 0; i < f.length; i++) {
    const k = i % 3, v = Math.round(f[i] * UNIT[k]);
    out.push(v - last[k]);
    last[k] = v;
  }
  return out;
}
function decode(a) {
  const out = new Float32Array(a.length), last = [0, 0, 0];
  for (let i = 0; i < a.length; i++) out[i] = (last[i % 3] += a[i]) / UNIT[i % 3];
  return out;
}
const toText = data => new Promise((ok, no) => {
  const r = new FileReader();
  r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1));
  r.onerror = () => no(r.error);
  r.readAsDataURL(new Blob([data], { type: 'application/octet-stream' }));
});
function toBytes(text) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(text).buffer;
  const s = atob(text), out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out.buffer;
}
const packItem = ({ note, ...s }) => s.pts ? { ...s, pts: encode(s.pts), lean: s.lean && Array.from(s.lean) } : s;
const unpackItem = s => s.pts ? { ...s, pts: decode(s.pts), ...s.lean && { lean: Uint8Array.from(s.lean) } } : s;
const packFile = async f => ({ id: f.id, type: f.type, data: await toText(f.data) });
const unpackFile = f => ({ id: f.id, type: f.type, data: toBytes(f.data) });

export async function makeBackup() {
  const notes = await db.notes(), folders = await db.folders(), templates = await db.templates();
  const parts = [`{"app":"noteringar","format":3,"created":${Date.now()},\n"folders":${JSON.stringify(folders)},\n"templates":[`];
  let first = true;
  const add = x => { parts.push(new Blob([(first ? '\n' : ',\n') + JSON.stringify(x)])); first = false; };
  for (const t of templates) add({ ...t, items: t.items.map(packItem), files: await Promise.all(t.files.map(packFile)) });
  parts.push('\n],\n"notes":[');
  first = true;
  for (const n of notes) {
    const strokes = (await db.strokesOf(n.id)).filter(s => n.pages.includes(s.page)), files = [];
    const used = new Set([...strokes, ...n.pages.map(p => n.papers?.[p])].map(x => x?.file).filter(Boolean));
    for (const id of used) { const f = await db.file(id); if (f) files.push(await packFile(f)); }
    add({ ...n, strokes: strokes.map(packItem), files });
  }
  parts.push('\n]}\n');
  const d = new Date(), two = n => String(n).padStart(2, '0');
  const name = `Noteringar ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}.json`;
  return { file: new File(parts, name, { type: 'application/json' }), count: notes.filter(n => !n.deleted).length };
}

/* ---------- Reading ---------- */
const str = v => typeof v === 'string', num = Number.isFinite, point = v => Array.isArray(v) && v.length === 2 && v.every(num);
const color = v => str(v) && /^#[0-9a-f]{6}$/i.test(v);
const okItem = s => {
  if (!s || !str(s.id) || !str(s.page) || !num(s.n)) return false;
  if (s.tool === 'image') return str(s.file) && num(s.x) && num(s.y) && s.w > 0 && s.h > 0;
  if (!color(s.color) || !(s.size > 0)) return false;
  if (s.tool === 'text') return str(s.text) && num(s.x) && num(s.y) && s.w > 0;
  if (s.tool === 'table') return num(s.x) && num(s.y) && [s.cols, s.rows].every(l => Array.isArray(l) && l.length > 0 && l.length <= 100 && l.every(v => num(v) && v > 0));
  if (s.tool === 'shape') return ['line', 'arrow', 'rect', 'ellipse'].includes(s.kind) && point(s.a) && point(s.b);
  return ['pen', 'marker'].includes(s.tool) && s.z > 0 &&
    (s.kind === undefined || isKind(s.kind)) && (s.lean === undefined || (Array.isArray(s.lean) && s.lean.length === s.pts?.length / 3 && s.lean.every(v => v >= 0 && v <= 100))) &&
    ['ball', 'ink', 'first'].includes(s.pen?.feel) && [s.pen.thinning, s.pen.full, s.pen.soft].every(num) &&
    Array.isArray(s.pts) && s.pts.length > 0 && s.pts.length % 3 === 0 && s.pts.every(num);
};
const okPaper = p => p == null || isPaper(p.type) || (p.type === 'pdf' && str(p.file) && Number.isInteger(p.nr) && p.nr > 0);
const okFiles = l => Array.isArray(l) && l.every(f => str(f.id) && str(f.type) && str(f.data));
const okFolder = f => str(f?.id) && str(f.name) && color(f.color);
const okNote = n => str(n?.id) && str(n.title) && num(n.created) && num(n.updated) && Array.isArray(n.pages) && n.pages.length && n.pages.every(str) &&
  Array.isArray(n.strokes) && n.strokes.every(okItem) && okFiles(n.files || []) && Object.values(n.papers || {}).every(okPaper);
const okTemplate = t => str(t?.id) && str(t.name) && num(t.created) && okPaper(t.paper) && Array.isArray(t.items) && t.items.every(okItem) && okFiles(t.files);

const NOT_OURS = 'Det här är inte en säkerhetskopia från Noteringar.', BROKEN = 'Kopian är skadad, så inget har lästs in.';
const NEWER = 'Kopian är gjord med en nyare version av appen. Uppdatera appen först.';
async function* lines(file) {
  const read = new TextDecoder(), size = 4 << 20;
  let parts = [];
  for (let at = 0; at < file.size; at += size) {
    const text = read.decode(await file.slice(at, at + size).arrayBuffer(), { stream: true }).split('\n');
    for (let i = 0; i < text.length - 1; i++) { parts.push(text[i]); yield parts.join(''); parts = []; }
    parts.push(text[text.length - 1]);
  }
  const rest = parts.join('') + read.decode();
  if (rest) yield rest;
}
const parse = (text, why) => { try { return JSON.parse(text); } catch { throw new Error(why); } };
// Gives ['folders', [...]], ['template', {...}] and ['note', {...}] in turn
async function* entries(file) {
  let at = 'head', ended = false;
  for await (const l of lines(file)) {
    if (at === 'head') { at = 'folders'; continue; }
    if (at === 'folders') { yield ['folders', parse(l.slice('"folders":'.length, -1), BROKEN)]; at = 'template'; continue; }
    if (l === ']}') { ended = true; continue; }
    if (l === '"templates":[' || l === '],') continue;
    if (l === '"notes":[') { at = 'note'; continue; }
    yield [at, parse(l.replace(/,$/, ''), BROKEN)];
  }
  if (!ended) throw new Error(BROKEN); // cut off
}
// Checks the whole file before anything is written. Gives { created, count, each } where each() goes through it again.
export async function readBackup(file) {
  const start = await file.slice(0, 200).text(), head = /^\{"app":"noteringar","format":(\d+),"created":(\d+),\n/.exec(start);
  let created, each;
  if (head && head[1] !== '1') {
    if (head[1] !== '2' && head[1] !== '3') throw new Error(NEWER);
    created = +head[2];
    each = () => entries(file);
  } else {
    const data = parse(await file.text(), 'Filen går inte att läsa. Den är skadad eller inte en säkerhetskopia.');
    if (data?.app !== 'noteringar' || !Array.isArray(data.notes) || !Array.isArray(data.folders)) throw new Error(NOT_OURS);
    if (data.format !== 1) throw new Error(data.format === 2 || data.format === 3 ? BROKEN : NEWER);
    created = data.created;
    each = async function* () { yield ['folders', data.folders]; for (const n of data.notes) yield ['note', structuredClone(n)]; };
  }
  let count = 0;
  for await (const [kind, x] of each()) {
    if (!(kind === 'folders' ? Array.isArray(x) && x.every(okFolder) : kind === 'note' ? okNote(x) : okTemplate(x))) throw new Error(BROKEN);
    if (kind === 'note') count++;
  }
  return { created, count, each };
}

// Never writes over anything: a note that differs from the one on the device comes in as a copy.
// Each note is saved whole or not at all, and reading the same file again skips what is already there.
export async function restore({ created, each }) {
  const have = new Map((await db.notes()).map(n => [n.id, n])), known = new Set((await db.folders()).map(f => f.id));
  const haveTemplates = new Set((await db.templates()).map(t => t.id));
  const day = new Date(created).toLocaleDateString('sv-SE', { day: 'numeric', month: 'short' });
  const sum = { added: 0, copies: 0, same: 0 };
  for await (const [kind, x] of each()) {
    if (kind === 'folders') {
      await db.addAll({ folders: x.filter(f => !known.has(f.id)) });
      for (const f of x) known.add(f.id);
      continue;
    }
    if (kind === 'template') {
      if (!haveTemplates.has(x.id)) await db.putTemplate({ ...x, items: x.items.map(unpackItem), files: x.files.map(unpackFile) });
      continue;
    }
    const { strokes, files = [], ...n } = x, mine = have.get(n.id);
    n.folder = known.has(n.folder) ? n.folder : null;
    n.deleted ||= null;
    if (mine && mine.updated === n.updated) {
      if (mine.deleted && !n.deleted) { await db.putNote({ ...mine, deleted: null }); sum.added++; } else sum.same++;
      continue;
    }
    if (mine) {
      const pages = new Map(n.pages.map(p => [p, db.newId()])), names = new Map(files.map(f => [f.id, db.newId()]));
      const swap = o => o?.file ? { ...o, file: names.get(o.file) || o.file } : o;
      n.id = db.newId();
      n.title += ` (kopia från ${day})`;
      n.pages = [...pages.values()];
      n.papers = Object.fromEntries(Object.entries(n.papers || {}).filter(([p]) => pages.has(p)).map(([p, v]) => [pages.get(p), swap(v)]));
      strokes.forEach((s, i) => { strokes[i] = { ...swap(s), id: db.newId(), page: pages.get(s.page) }; });
      for (const f of files) f.id = names.get(f.id);
      sum.copies++;
    } else sum.added++;
    await db.addAll({
      files: files.map(f => ({ ...unpackFile(f), note: n.id })), notes: [n],
      strokes: strokes.filter(s => s.page).map(s => ({ ...unpackItem(s), note: n.id }))
    });
  }
  return sum;
}
