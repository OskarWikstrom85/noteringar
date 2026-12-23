// All notes live in IndexedDB on this device. Nothing in the app sends them anywhere.
//   folders { id, name, color, parent }            parent is null or another folder's id
//   notes   { id, title, folder, created, updated, deleted, pages: [pageId] }
//   strokes see ink.js; one record per stroke, so saving a line is a small write
//   thumbs  { id: noteId, updated, url }           can always be made again
const NAME = 'noteringar', VERSION = 1;
let opening = null;

function open() {
  return opening ||= new Promise((resolve, reject) => {
    const r = indexedDB.open(NAME, VERSION);
    r.onupgradeneeded = () => {
      const db = r.result;
      db.createObjectStore('folders', { keyPath: 'id' });
      db.createObjectStore('notes', { keyPath: 'id' });
      db.createObjectStore('strokes', { keyPath: 'id' }).createIndex('note', 'note');
      db.createObjectStore('thumbs', { keyPath: 'id' });
    };
    r.onsuccess = () => {
      const db = r.result;
      db.onclose = () => { opening = null; };
      db.onversionchange = () => { db.close(); opening = null; };
      resolve(db);
    };
    r.onerror = () => { opening = null; reject(r.error); };
  });
}

// Runs work(stores, done) in one transaction: all of it is saved, or none of it.
async function run(names, mode, work, again = true) {
  try {
    const db = await open();
    return await new Promise((resolve, reject) => {
      const t = db.transaction(names, mode), stores = {};
      for (const n of [names].flat()) stores[n] = t.objectStore(n);
      let result;
      t.oncomplete = () => resolve(result);
      t.onabort = () => reject(t.error || new Error('Sparningen avbröts'));
      try { work(stores, v => { result = v; }); } catch (e) { t.abort(); reject(e); }
    });
  } catch (e) {
    // iOS can drop the connection while the app rests in the background: open it again once
    if (!again || !['InvalidStateError', 'UnknownError'].includes(e?.name)) throw e;
    opening = null;
    return run(names, mode, work, false);
  }
}
const all = (source, query) => run(source, 'readonly', (s, done) => {
  const r = query ? query(s[source]) : s[source].getAll();
  r.onsuccess = () => done(r.result);
});

export const newId = () => crypto.randomUUID();
export const folders = () => all('folders');
export const notes = () => all('notes');
export const thumbs = () => all('thumbs');
export const note = id => all('notes', s => s.get(id));
export const strokesOf = async id => (await all('strokes', s => s.index('note').getAll(id))).sort((a, b) => a.n - b.n);
export const putFolder = f => run('folders', 'readwrite', s => { s.folders.put(f); });
export const putNote = n => run('notes', 'readwrite', s => { s.notes.put(n); });
export const putThumb = t => run('thumbs', 'readwrite', s => { s.thumbs.put(t); });

// Reads the note, changes it and writes it back, so that a change elsewhere is not lost.
const change = (store, id, patch) => {
  const r = store.get(id);
  r.onsuccess = () => { if (r.result) store.put({ ...r.result, ...patch }); };
};
export const patchNote = (id, patch) => run('notes', 'readwrite', s => change(s.notes, id, patch));

export const saveInk = (noteId, put, remove) => run(['strokes', 'notes'], 'readwrite', s => {
  for (const x of put) s.strokes.put(x);
  for (const x of remove) s.strokes.delete(x.id);
  change(s.notes, noteId, { updated: Date.now() });
});
export const dropStrokes = ids => run('strokes', 'readwrite', s => { for (const id of ids) s.strokes.delete(id); });

export const deleteNotes = ids => run(['notes', 'strokes', 'thumbs'], 'readwrite', s => {
  for (const id of ids) {
    s.notes.delete(id);
    s.thumbs.delete(id);
    const r = s.strokes.index('note').openKeyCursor(IDBKeyRange.only(id));
    r.onsuccess = () => { const c = r.result; if (c) { s.strokes.delete(c.primaryKey); c.continue(); } };
  }
});
// Deletes folders and leaves their notes without a folder.
export const deleteFolders = ids => run(['folders', 'notes'], 'readwrite', s => {
  for (const id of ids) s.folders.delete(id);
  const r = s.notes.openCursor();
  r.onsuccess = () => {
    const c = r.result;
    if (!c) return;
    if (ids.includes(c.value.folder)) c.update({ ...c.value, folder: null });
    c.continue();
  };
});
export const addAll = data => run(['folders', 'notes', 'strokes'], 'readwrite', s => {
  for (const k of ['folders', 'notes', 'strokes']) for (const x of data[k]) s[k].put(x);
});
