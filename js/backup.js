import * as db from './db.js';

// The file is ordinary JSON. Points are whole numbers (x and y in hundredths, pressure in
// thousandths), each stored as the difference from the point before, which keeps the file small.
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

export async function makeBackup() {
  const notes = await db.notes(), folders = await db.folders();
  const parts = [`{"app":"noteringar","format":1,"created":${Date.now()},\n"folders":${JSON.stringify(folders)},\n"notes":[`];
  // One note at a time, so that a big library doesn't fill the memory
  for (let i = 0; i < notes.length; i++) {
    const strokes = (await db.strokesOf(notes[i].id)).filter(s => notes[i].pages.includes(s.page));
    const text = JSON.stringify({ ...notes[i], strokes: strokes.map(({ note, pts, ...s }) => ({ ...s, pts: encode(pts) })) });
    parts.push(new Blob([(i ? ',\n' : '\n') + text]));
  }
  parts.push('\n]}\n');
  const d = new Date(), two = n => String(n).padStart(2, '0');
  const name = `Noteringar ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}.json`;
  return { file: new File(parts, name, { type: 'application/json' }), count: notes.filter(n => !n.deleted).length };
}

const str = v => typeof v === 'string', num = Number.isFinite;
const color = v => str(v) && /^#[0-9a-f]{6}$/i.test(v);
export async function readBackup(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch { throw new Error('Filen går inte att läsa. Den är skadad eller inte en säkerhetskopia.'); }
  if (data?.app !== 'noteringar' || !Array.isArray(data.notes) || !Array.isArray(data.folders)) throw new Error('Det här är inte en säkerhetskopia från Noteringar.');
  if (data.format !== 1) throw new Error('Kopian är gjord med en nyare version av appen. Uppdatera appen först.');
  const okStroke = s => str(s.id) && str(s.page) && num(s.n) && ['pen', 'marker'].includes(s.tool) && color(s.color) && s.size > 0 && s.z > 0 &&
    ['ball', 'ink', 'first'].includes(s.pen?.feel) && [s.pen.thinning, s.pen.full, s.pen.soft].every(num) &&
    Array.isArray(s.pts) && s.pts.length > 0 && s.pts.length % 3 === 0 && s.pts.every(num);
  const ok = data.folders.every(f => str(f.id) && str(f.name) && color(f.color)) && data.notes.every(n =>
    str(n.id) && str(n.title) && num(n.created) && num(n.updated) && Array.isArray(n.pages) && n.pages.length && n.pages.every(str) &&
    Array.isArray(n.strokes) && n.strokes.every(okStroke));
  if (!ok) throw new Error('Kopian är skadad, så inget har lästs in.');
  return data;
}

// Never writes over anything: a note that differs from the one on the device comes in as a copy.
export async function restore(data) {
  const have = new Map((await db.notes()).map(n => [n.id, n])), haveFolders = new Set((await db.folders()).map(f => f.id));
  const out = { folders: data.folders.filter(f => !haveFolders.has(f.id)), notes: [], strokes: [] };
  const known = new Set([...haveFolders, ...data.folders.map(f => f.id)]);
  const day = new Date(data.created).toLocaleDateString('sv-SE', { day: 'numeric', month: 'short' });
  const sum = { added: 0, copies: 0, same: 0 };
  for (const { strokes, ...n } of data.notes) {
    const mine = have.get(n.id);
    n.folder = known.has(n.folder) ? n.folder : null;
    n.deleted ||= null;
    if (mine && mine.updated === n.updated) {
      if (mine.deleted && !n.deleted) { out.notes.push({ ...mine, deleted: null }); sum.added++; } else sum.same++;
      continue;
    }
    if (mine) {
      const pages = new Map(n.pages.map(p => [p, db.newId()]));
      n.id = db.newId();
      n.title += ` (kopia från ${day})`;
      n.pages = [...pages.values()];
      for (const s of strokes) { s.id = db.newId(); s.page = pages.get(s.page); }
      sum.copies++;
    } else sum.added++;
    out.notes.push(n);
    for (const s of strokes) if (s.page) out.strokes.push({ ...s, note: n.id, pts: decode(s.pts) });
  }
  await db.addAll(out);
  return sum;
}
