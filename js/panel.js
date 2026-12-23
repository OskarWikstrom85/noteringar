// Settings: pen feel with a place to try it, writing with fingers, storage and backup
import { STANDARD, FEELS, makePath } from './ink.js';
import { $, h, box, askYes, tell, toast, saving } from './ui.js';
import { settings, saveSettings, penFeel } from './settings.js';
import { makeBackup, readBackup, restore } from './backup.js';

const canPredict = 'getPredictedEvents' in PointerEvent.prototype;

function tryPad() {
  const c = h('canvas', { class: 'try', 'aria-label': 'Provyta' }), x = c.getContext('2d');
  const out = h('small', {}, 'Skriv i rutan. Strecken ändras direkt när du drar i reglagen.');
  let strokes = [], cur = null;
  const at = e => { const r = c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top, e.pressure || 0]; };
  const draw = () => {
    const d = devicePixelRatio || 1;
    if (c.width !== Math.round(c.clientWidth * d)) { c.width = Math.round(c.clientWidth * d); c.height = Math.round(c.clientHeight * d); }
    x.setTransform(d, 0, 0, d, 0, 0);
    x.clearRect(0, 0, c.clientWidth, c.clientHeight);
    x.fillStyle = settings.penColor;
    for (const s of strokes) x.fill(makePath({ tool: 'pen', size: settings.penSize, z: 1, sim: s.sim, pen: penFeel() }, s.pts));
  };
  c.onpointerdown = e => {
    if (cur || (settings.penOnly && e.pointerType === 'touch')) return;
    c.setPointerCapture(e.pointerId);
    if (strokes.length > 60) strokes = [];
    strokes.push(cur = { id: e.pointerId, sim: e.pointerType !== 'pen', pts: [at(e)] });
    draw();
  };
  c.onpointermove = e => {
    if (e.pointerId !== cur?.id) return;
    const list = e.getCoalescedEvents?.() || [];
    for (const q of list.length ? list : [e]) cur.pts.push(at(q));
    draw();
  };
  c.onpointerup = c.onpointercancel = e => {
    if (e.pointerId !== cur?.id) return;
    const f = n => n.toFixed(2).replace('.', ','), p = cur.pts.map(q => q[2]).filter(Boolean);
    if (!cur.sim && p.length) out.textContent = `Trycket i senaste strecket gick från ${f(Math.min(...p))} till ${f(Math.max(...p))} av 1,00.`;
    cur = null;
  };
  for (const t of ['touchstart', 'touchmove', 'touchend']) c.addEventListener(t, e => e.preventDefault(), { passive: false });
  return { el: [c, out], draw };
}

export const openSettings = () => box('Inställningar', done => {
  const pad = tryPad(), all = [];
  const changed = () => { all.forEach(f => f()); saveSettings(); pad.draw(); };
  const slider = (key, label, note, min) => {
    const out = h('output'), input = h('input', { type: 'range', id: 'set-' + key, min, max: 100, step: 5 });
    input.oninput = () => { settings[key] = +input.value; changed(); };
    all.push(() => { input.value = settings[key]; out.textContent = settings[key] + ' %'; input.disabled = settings.feel === 'first'; });
    return h('label', { class: 'slider' }, h('span', {}, h('b', {}, label), out), input, h('small', {}, note));
  };
  const check = (key, label, note, disabled) => {
    const input = h('input', { type: 'checkbox', id: 'set-' + key, disabled });
    input.onchange = () => { settings[key] = input.checked; if (key === 'penOnly') settings.penSeen = true; changed(); };
    all.push(() => { input.checked = settings[key] && !disabled; });
    return h('label', { class: 'check' }, input, h('b', {}, label), h('small', {}, note));
  };
  const feels = h('div', { class: 'seg', role: 'group', 'aria-label': 'Penntyp' }, [['ball', 'Kulspets'], ['ink', 'Bläck'], ['first', 'Enkel']].map(([v, label]) => {
    const b = h('button', { onclick: () => { const { taper, ...f } = FEELS[v]; Object.assign(settings, f, { feel: v }); changed(); } }, label);
    all.push(() => b.setAttribute('aria-pressed', settings.feel === v));
    return b;
  }));
  const reset = h('button', { onclick: () => { Object.assign(settings, STANDARD); changed(); } }, 'Återställ till standard'), isStd = h('small');
  all.push(() => {
    const std = Object.keys(STANDARD).every(k => settings[k] === STANDARD[k]);
    reset.disabled = std;
    isStd.textContent = std ? 'Du använder standardpennan.' : 'Du har ändrat pennan från standard. Det gäller nya streck, det du redan har skrivit ändras inte.';
  });
  const kept = h('small');
  navigator.storage?.persisted?.().then(ok => {
    kept.textContent = ok ? 'Enheten har lovat att inte rensa appens lagring på egen hand.' : 'Enheten kan rensa appens lagring om den blir full. Gör säkerhetskopior.';
  });
  const content = [
    h('h3', {}, 'Pennkänsla'), feels, pad.el,
    slider('soft', 'Mjukhet', 'Högre ger rundare bokstäver, lägre följer handen mer exakt.', 5),
    slider('thinning', 'Tryckkänslighet', 'Hur mycket tjockare strecket blir när du trycker.', 0),
    slider('full', 'Tryck för tjockast streck', 'Lägre om du måste trycka för hårt, högre om det blir tjockt för lätt.', 25),
    isStd, reset,
    check('predict', 'Förutsäg strecket', canPredict ? 'Ritar en aning före pennan så att släpet märks mindre.' : 'Stöds inte i den här webbläsaren.', !canPredict),
    check('penOnly', 'Bara pennan ritar', 'Ett finger bläddrar i stället. Slås på när pennan används första gången.'),
    h('h3', {}, 'Dina anteckningar'),
    h('p', {}, 'Allt sparas bara på den här enheten. Anteckningar på iPad och telefon är skilda åt.'), kept,
    h('div', { class: 'row left' }, h('button', { onclick: () => { done(); backupBox(); } }, 'Säkerhetskopiera'), h('button', { onclick: () => { done(); pickRestore(); } }, 'Läs in en kopia')),
    h('div', { class: 'row' }, h('button', { class: 'main', onclick: () => done() }, 'Klar'))
  ];
  all.forEach(f => f());
  setTimeout(pad.draw); // needs its size on the screen first
  return content;
});

/* ---------- Backup ---------- */
export let hooks = { flush: async () => {}, changed: () => {} };
// iOS opens the share sheet only right after a tap, so the file is made first and saved with a tap of its own.
export const backupBox = () => box('Säkerhetskopia', done => {
  const text = h('p', {}, 'Gör i ordning filen …'), save = h('button', { class: 'main', disabled: true }, 'Spara i Filer');
  let ready;
  const finished = () => { settings.lastBackup = Date.now(); saveSettings(); hooks.changed(); done(); };
  const download = () => {
    const a = h('a', { href: URL.createObjectURL(ready.file), download: ready.file.name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    finished();
    toast('Filen är sparad bland dina hämtade filer');
  };
  save.onclick = async () => {
    const phone = matchMedia('(pointer: coarse)').matches; // on a computer an ordinary download is simpler
    if (!phone || !navigator.canShare?.({ files: [ready.file] })) return download();
    try {
      await navigator.share({ files: [ready.file] });
      finished();
      toast('Säkerhetskopian är lämnad till appen du valde');
    } catch (e) { if (e.name !== 'AbortError') download(); }
  };
  hooks.flush().then(makeBackup).then(r => {
    ready = r;
    const mb = r.file.size / 1048576;
    text.textContent = `${r.count} ${r.count === 1 ? 'anteckning' : 'anteckningar'}, ${mb < 0.1 ? 'under 0,1' : mb.toFixed(1).replace('.', ',')} MB. Välj ”Spara i Filer” i menyn som öppnas, och gärna en mapp utanför enheten.`;
    save.disabled = false;
  }).catch(e => { console.error(e); text.textContent = 'Det gick inte att göra kopian: ' + e.message; });
  return [text, h('p', { class: 'small' }, 'Filen är inte krypterad. Den som kommer åt filen kan läsa anteckningarna. Lägger du den i iCloud Drive eller en annan molnmapp lämnar kopian enheten.'),
    h('div', { class: 'row' }, h('button', { onclick: () => done() }, 'Avbryt'), save)];
});
export function pickRestore() {
  const input = $('restoreFile');
  input.value = '';
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    try {
      const data = await readBackup(file), day = new Date(data.created).toLocaleString('sv-SE', { dateStyle: 'long', timeStyle: 'short' });
      if (!await askYes('Läs in kopian?', `Kopian är från ${day} och har ${data.notes.length} anteckningar. Inget på enheten skrivs över. En anteckning som skiljer sig läggs in som en egen kopia.`, 'Läs in')) return;
      const r = await saving(restore(data));
      hooks.changed();
      await tell('Klart', `${r.added} tillagda, ${r.copies} inlagda som kopior och ${r.same} fanns redan.`);
    } catch (e) { console.error(e); tell('Det gick inte', e.message); }
  };
  input.click();
}
