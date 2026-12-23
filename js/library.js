import * as db from './db.js';
import { PAGE_W, PAGE_H, drawPage, paperOf } from './page.js';
import { prepare, dropBack, forget } from './files.js';
import { $, h, icon, askText, askYes, menu, tell, toast, saving } from './ui.js';
import { settings, saveSettings } from './settings.js';
import { openNote, isOpen, takePdf } from './editor.js';
import { openSettings, backupBox, hooks } from './panel.js';

const FOLDER_COLORS = ['#1b3b8f', '#d8344a', '#1c8a4c', '#e07a10', '#7a3fc4', '#0e8aa0'];
let folders = [], notes = [], thumbs = new Map();
const byName = (a, b) => a.name.localeCompare(b.name, 'sv', { numeric: true });
const roots = () => folders.filter(f => !folders.some(p => p.id === f.parent)).sort(byName);
const inside = id => folders.filter(f => f.parent === id).sort(byName);
const family = id => [id, ...inside(id).map(f => f.id)];
const folderName = id => folders.find(f => f.id === id)?.name;
const act = async promise => { try { await saving(promise); await show(); return true; } catch { return false; } };

export async function show() {
  const [f, n, t] = await Promise.all([db.folders(), db.notes(), db.thumbs()]);
  folders = f;
  notes = n;
  thumbs = new Map(t.map(x => [x.id, x]));
  if (!['all', 'none', 'trash'].includes(settings.folder) && !folders.some(x => x.id === settings.folder)) settings.folder = 'all';
  $('library').hidden = false;
  draw();
}
hooks.changed = () => { if (!$('library').hidden) show(); };

/* ---------- Folders ---------- */
function choose(id) {
  settings.folder = id;
  saveSettings();
  $('library').classList.remove('side');
  draw();
}
function drawFolders() {
  const alive = notes.filter(n => !n.deleted), count = ids => alive.filter(n => ids.includes(n.folder)).length;
  const row = (id, name, pic, n, color, sub) => {
    const i = icon(pic);
    if (color) i.style.color = color;
    const b = h('button', { class: 'pick', 'aria-current': settings.folder === id ? 'true' : null, onclick: () => choose(id) }, i, h('span', {}, name), h('small', {}, String(n)));
    const f = folders.find(x => x.id === id);
    return h('div', { class: 'folder' + (sub ? ' sub' : '') }, b, f && h('button', { class: 'dots', 'aria-label': `Mer för ${name}`, onclick: () => folderMenu(f) }, icon('more')));
  };
  const none = count([null]);
  $('folders').replaceChildren(
    row('all', 'Alla anteckningar', 'notes', alive.length),
    ...roots().flatMap(f => [row(f.id, f.name, 'folder', count(family(f.id)), f.color), ...inside(f.id).map(s => row(s.id, s.name, 'folder', count([s.id]), s.color, true))]),
    folders.length && none ? row('none', 'Utan mapp', 'folder', none) : '',
    row('trash', 'Papperskorg', 'trash', notes.length - alive.length)
  );
}
async function newFolder(parent) {
  const name = await askText(parent ? `Nytt ämne i ${parent.name}` : 'Ny mapp', '', 'Skapa');
  if (!name) return;
  const f = { id: db.newId(), name, color: parent?.color || FOLDER_COLORS[folders.length % FOLDER_COLORS.length], parent: parent?.id || null };
  settings.folder = f.id;
  saveSettings();
  act(db.putFolder(f));
}
const isRoot = f => !folders.some(p => p.id === f.parent);
const folderMenu = f => menu(f.name, [
  isRoot(f) && ['Nytt ämne i mappen', () => newFolder(f)],
  ['Byt namn', async () => { const name = await askText('Byt namn', f.name, 'Spara'); if (name) act(db.putFolder({ ...f, name })); }],
  ['Byt färg', () => act(db.putFolder({ ...f, color: FOLDER_COLORS[(FOLDER_COLORS.indexOf(f.color) + 1) % FOLDER_COLORS.length] }))],
  ['Ta bort', async () => {
    const ids = family(f.id), extra = ids.length > 1 ? ' Mappens ämnen tas också bort.' : '';
    if (await askYes(`Ta bort ${f.name}?`, `Anteckningarna finns kvar under Utan mapp.${extra}`, 'Ta bort')) act(db.deleteFolders(ids));
  }, true]
].filter(Boolean));

/* ---------- Notes ---------- */
function when(t) {
  const d = new Date(t), now = new Date(), time = d.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return `I dag ${time}`;
  if (d.toDateString() === new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString()) return `I går ${time}`;
  return d.toLocaleDateString('sv-SE', { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}
const SORT = {
  updated: (a, b) => b.updated - a.updated, created: (a, b) => b.created - a.created,
  title: (a, b) => a.title.localeCompare(b.title, 'sv', { numeric: true })
};
function draw() {
  drawFolders();
  const at = settings.folder, q = $('search').value.trim().toLocaleLowerCase('sv'), trash = at === 'trash';
  const hit = n => q.split(/\s+/).every(w => `${n.title} ${folderName(n.folder) || ''} ${folderName(folders.find(f => f.id === n.folder)?.parent) || ''}`.toLocaleLowerCase('sv').includes(w));
  let list;
  if (q && !trash) list = notes.filter(n => !n.deleted && hit(n)); // a search looks in every folder
  else list = notes.filter(n => !!n.deleted === trash && (trash || at === 'all' || (at === 'none' ? !n.folder : family(at).includes(n.folder))) && (!q || hit(n)));
  list.sort(SORT[settings.sort]);
  $('heading').textContent = q && !trash ? 'Sökresultat' : { all: 'Alla anteckningar', none: 'Utan mapp', trash: 'Papperskorg' }[at] || folderName(at);
  $('sort').value = settings.sort;
  $('emptyTrash').hidden = !trash || !list.length;
  $('empty').hidden = list.length > 0;
  $('empty').firstElementChild.textContent = q ? 'Inget matchar din sökning.' : trash ? 'Papperskorgen är tom.' : 'Här finns inga anteckningar än.';
  $('emptyNew').hidden = !!q || trash;
  $('grid').replaceChildren(...list.map(card));
  drawNudge();
}
let covers = Promise.resolve(); // one at a time, since a PDF has to be opened to draw its cover
const seen = new IntersectionObserver(list => {
  for (const e of list) if (e.isIntersecting) { seen.unobserve(e.target); covers = covers.then(() => cover(e.target)).catch(err => console.warn(err)); }
}, { rootMargin: '300px' });
function card(n) {
  const c = h('div', { class: 'cover' }), t = thumbs.get(n.id), where = folderName(n.folder);
  if (t?.updated === n.updated) c.append(h('img', { src: t.url, alt: '' })); else { c.dataset.id = n.id; seen.observe(c); }
  return h('article', {},
    h('button', { class: 'open', onclick: () => n.deleted ? trashMenu(n) : open(n.id) }, c, h('b', {}, n.title),
      h('small', {}, `${when(n.updated)}, ${n.pages.length} ${n.pages.length === 1 ? 'sida' : 'sidor'}`), where && settings.folder !== n.folder && h('small', {}, where)),
    h('button', { class: 'dots', 'aria-label': `Mer för ${n.title}`, onclick: () => n.deleted ? trashMenu(n) : noteMenu(n) }, icon('more')));
}
// The picture of the first page, made when the card is first seen
async function cover(el) {
  const n = notes.find(x => x.id === el.dataset.id);
  if (!n || !el.isConnected || isOpen()) return;
  const strokes = (await db.strokesOf(n.id)).filter(s => s.page === n.pages[0]);
  const c = h('canvas', { width: 360, height: Math.round(360 * PAGE_H / PAGE_W) }), x = c.getContext('2d');
  const p = { strokes, paper: n.papers?.[n.pages[0]] };
  x.scale(360 / PAGE_W, 360 / PAGE_W);
  await prepare(p, 360 / PAGE_W);
  if (isOpen()) { dropBack(p); return; } // drawn next time the library shows
  drawPage(x, p);
  const failed = paperOf(p) === 'pdf' && !p.back?.c;
  dropBack(p);
  forget();
  if (failed) return;
  const t = { id: n.id, updated: n.updated, url: c.toDataURL('image/jpeg', 0.8) };
  c.width = c.height = 0;
  thumbs.set(n.id, t);
  el.replaceChildren(h('img', { src: t.url, alt: '' }));
  db.putThumb(t).catch(() => {}); // can always be made again
}
export async function open(id) {
  if (await openNote(id, show)) return true;
  await show();
  return false;
}
const blank = title => {
  const now = Date.now(), at = settings.folder;
  return { id: db.newId(), title, folder: folders.some(f => f.id === at) ? at : null, created: now, updated: now, deleted: null, pages: [], papers: {} };
};
async function newNote() {
  const d = new Date(), page = db.newId();
  const n = blank(`Anteckning ${d.toLocaleDateString('sv-SE', { day: 'numeric', month: 'short' })} ${d.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' })}`);
  n.pages = [page];
  n.papers = { [page]: { type: settings.paper } };
  try { await saving(db.putNote(n)); } catch { return; }
  open(n.id);
}
// A PDF becomes a note of its own, with one page for each of its pages
async function importPdf(file) {
  const n = blank(file.name.replace(/\.pdf$/i, '').slice(0, 120) || 'PDF');
  toast('Hämtar PDF-filen …');
  try {
    const list = await takePdf(file, n.id);
    n.pages = list.map(p => p.id);
    n.papers = Object.fromEntries(list.map(p => [p.id, p.paper]));
    await saving(db.putNote(n));
  } catch (e) { console.error(e); tell('Det gick inte', e.message); return; }
  open(n.id);
}
$('importPdf').onclick = () => {
  const input = $('pickFile');
  input.accept = 'application/pdf,.pdf';
  input.value = '';
  input.onchange = () => { if (input.files[0]) importPdf(input.files[0]); };
  input.click();
};
const noteMenu = n => menu(n.title, [
  ['Byt namn', async () => { const title = await askText('Byt namn', n.title, 'Spara'); if (title) act(db.patchNote(n.id, { title, updated: Date.now() })); }],
  ['Flytta till mapp', () => menu('Flytta till', [
    ['Utan mapp', () => act(db.patchNote(n.id, { folder: null }))],
    ...roots().flatMap(f => [f, ...inside(f.id)]).map(f => [isRoot(f) ? f.name : `${folderName(f.parent)} / ${f.name}`, () => act(db.patchNote(n.id, { folder: f.id }))])
  ])],
  ['Lägg i papperskorgen', async () => {
    if (await act(db.patchNote(n.id, { deleted: Date.now() }))) toast('Ligger i papperskorgen', 'Ångra', () => act(db.patchNote(n.id, { deleted: null })));
  }, true]
]);
const trashMenu = n => menu(n.title, [
  ['Lägg tillbaka', () => act(db.patchNote(n.id, { deleted: null }))],
  ['Ta bort för alltid', async () => { if (await askYes('Ta bort för alltid?', `${n.title} går inte att få tillbaka.`, 'Ta bort')) act(db.deleteNotes([n.id])); }, true]
]);
function drawNudge() {
  const alive = notes.filter(n => !n.deleted), last = settings.lastBackup, days = Math.floor((Date.now() - last) / 864e5);
  const fresh = alive.some(n => n.updated > last), first = Math.min(...alive.map(n => n.created));
  $('nudge').hidden = !fresh || (last ? days < 7 : Date.now() - first < 864e5);
  $('nudgeText').textContent = last ? `Senaste säkerhetskopian är ${days} dagar gammal.` : 'Du har ingen säkerhetskopia än. Anteckningarna finns bara på den här enheten.';
}

$('search').oninput = draw;
$('sort').onchange = e => { settings.sort = e.target.value; saveSettings(); draw(); };
$('newNote').onclick = $('emptyNew').onclick = newNote;
$('newFolder').onclick = () => newFolder();
$('libSettings').onclick = openSettings;
$('backup').onclick = $('nudgeButton').onclick = backupBox;
$('sideButton').onclick = () => $('library').classList.toggle('side');
$('emptyTrash').onclick = async () => {
  const ids = notes.filter(n => n.deleted).map(n => n.id);
  if (await askYes('Töm papperskorgen?', `${ids.length} ${ids.length === 1 ? 'anteckning' : 'anteckningar'} tas bort för alltid.`, 'Töm')) act(db.deleteNotes(ids));
};
