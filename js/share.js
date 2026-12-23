// Leaves files to another app through the share menu, and makes pictures and PDF files of pages.
import { h, box, toast } from './ui.js';
import { PAGE_W, PAGE_H, drawPage, paperOf } from './page.js';
import { prepare, dropBack, toBlob } from './files.js';

export function download(files) {
  for (const f of files) {
    const a = h('a', { href: URL.createObjectURL(f), download: f.name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
}
// iOS opens the share menu only right after a tap, so the files must be ready before the tap that calls this.
// Gives 'shared', 'saved', or null if the user closed the menu.
export async function handOver(files) {
  const touch = matchMedia('(pointer: coarse)').matches; // on a computer an ordinary download is simpler
  if (touch && navigator.canShare?.({ files })) {
    try { await navigator.share({ files }); return 'shared'; } catch (e) { if (e.name === 'AbortError') return null; }
  }
  download(files);
  return 'saved';
}

const SCALE = 2; // 1640 x 2320 pixels, about 200 to the inch on A4
async function picture(page, pdf) {
  const p = { strokes: page.strokes, paper: page.paper }; // of its own, so that the editor's pictures are left alone
  await prepare(p, SCALE);
  const c = document.createElement('canvas'), x = c.getContext('2d');
  c.width = PAGE_W * SCALE;
  c.height = PAGE_H * SCALE;
  x.scale(SCALE, SCALE);
  drawPage(x, p);
  dropBack(p);
  const photo = paperOf(p) === 'pdf' || p.strokes.some(s => s.tool === 'image');
  const out = await (pdf || photo ? toBlob(c, 'image/jpeg', 0.92) : toBlob(c, 'image/png'));
  const size = [c.width, c.height];
  c.width = c.height = 0;
  return { blob: out, size };
}
// The smallest PDF there is: each page holds one JPEG that fills it.
function makePdf(pics, title) {
  const parts = [], at = [], W = 595.28, H = Math.round(W * PAGE_H / PAGE_W * 100) / 100;
  let size = 0;
  const put = x => { parts.push(x); size += typeof x === 'string' ? x.length : x.size; }; // the text is all ASCII
  const obj = (n, ...body) => { at[n] = size; put(`${n} 0 obj\n`); body.forEach(put); put('\nendobj\n'); };
  const hex = 'FEFF' + [...Array(title.length).keys()].map(i => title.charCodeAt(i).toString(16).padStart(4, '0')).join('');
  put('%PDF-1.4\n');
  obj(1, '<</Type/Catalog/Pages 2 0 R>>');
  obj(2, `<</Type/Pages/Count ${pics.length}/Kids[${pics.map((_, i) => `${4 + i * 3} 0 R`).join(' ')}]>>`);
  obj(3, `<</Title<${hex}>>>`);
  pics.forEach(({ blob, size: [w, hh] }, i) => {
    const n = 4 + i * 3, draw = `q ${W} 0 0 ${H} 0 0 cm /P Do Q`;
    obj(n, `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${W} ${H}]/Resources<</XObject<</P ${n + 2} 0 R>>>>/Contents ${n + 1} 0 R>>`);
    obj(n + 1, `<</Length ${draw.length}>>stream\n${draw}\nendstream`);
    obj(n + 2, `<</Type/XObject/Subtype/Image/Width ${w}/Height ${hh}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${blob.size}>>stream\n`, blob, '\nendstream');
  });
  const start = size;
  put(`xref\n0 ${at.length}\n0000000000 65535 f \n${at.slice(1).map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}`);
  put(`trailer\n<</Size ${at.length}/Root 1 0 R/Info 3 0 R>>\nstartxref\n${start}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}

let format = 'image';
export const exportBox = (title, pages, here) => box('Exportera', done => {
  let which = 'one', turn = 0, files = null;
  const text = h('p', { role: 'status' }), go = h('button', { class: 'main' }, 'Exportera');
  const name = title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/^\.+/, '').trim().slice(0, 80) || 'Anteckning';
  const make = async () => {
    const mine = ++turn, list = which === 'one' ? [here] : pages.map((_, i) => i), pdf = format === 'pdf', pics = [];
    files = null;
    go.disabled = true;
    try {
      for (const i of list) {
        text.textContent = list.length > 1 ? `Gör i ordning sida ${pics.length + 1} av ${list.length} …` : 'Gör i ordning sidan …';
        pics.push(await picture(pages[i], pdf));
        if (mine !== turn || !go.isConnected) return; // another choice was made, or the box was closed
      }
      files = pdf ? [new File([makePdf(pics, title)], `${name}.pdf`, { type: 'application/pdf' })]
        : pics.map(({ blob }, k) => new File([blob], `${name}${pages.length > 1 ? `, sida ${list[k] + 1}` : ''}.${blob.type === 'image/png' ? 'png' : 'jpg'}`, { type: blob.type }));
      const mb = files.reduce((a, f) => a + f.size, 0) / 1048576;
      text.textContent = `${pdf ? 'PDF-filen är klar' : files.length > 1 ? `${files.length} bilder är klara` : 'Bilden är klar'}, ${mb < 0.1 ? 'under 0,1' : mb.toFixed(1).replace('.', ',')} MB. Tryck på Exportera och välj OneNote i menyn.`;
      go.disabled = false;
    } catch (e) {
      console.error(e);
      if (mine === turn) text.textContent = 'Det gick inte att göra i ordning sidan. Försök med färre sidor.';
    }
  };
  const seg = (label, options, get, set) => {
    const b = options.map(([v, t]) => h('button', { 'aria-pressed': String(get() === v), onclick: () => { set(v); b.forEach((x, i) => x.setAttribute('aria-pressed', options[i][0] === v)); make(); } }, t));
    return h('div', { class: 'seg two', role: 'group', 'aria-label': label }, b);
  };
  go.onclick = async () => {
    const how = await handOver(files);
    if (!how) return;
    done();
    toast(how === 'shared' ? 'Lämnad till appen du valde' : 'Sparad bland dina hämtade filer');
  };
  make();
  return [
    pages.length > 1 && seg('Sidor', [['one', `Sida ${here + 1}`], ['all', `Alla ${pages.length} sidor`]], () => which, v => { which = v; }),
    seg('Format', [['image', 'Bild'], ['pdf', 'PDF']], () => format, v => { format = v; }), text,
    h('p', { class: 'small' }, 'Det du exporterar lämnar enheten. Anteckningen i appen ändras inte.'),
    h('div', { class: 'row' }, h('button', { onclick: () => done() }, 'Avbryt'), go)
  ].filter(Boolean);
});
