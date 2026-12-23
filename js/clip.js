// Items taken out of a note to be put in again: copied with the lasso, or kept as a template.
import * as db from './db.js';

const used = (items, paper) => [...new Set([...items.map(s => s.file), paper?.file].filter(Boolean))];
// The files come along, because the note they belong to may be changed or deleted before they are used.
export async function gather(items, paper) {
  const files = (await Promise.all(used(items, paper).map(db.file))).filter(Boolean);
  return { items, paper: paper || null, files };
}
// New copies for a page. nextN gives each its place in the drawing order.
export function plant(clip, note, page, nextN) {
  const names = new Map(clip.files.map(f => [f.id, db.newId()]));
  const swap = x => x?.file ? { ...x, file: names.get(x.file) || x.file } : x;
  return {
    items: clip.items.map(s => ({ ...swap(s), id: db.newId(), note, page, n: nextN() })),
    paper: swap(clip.paper),
    files: clip.files.map(f => ({ ...f, id: names.get(f.id), note }))
  };
}
