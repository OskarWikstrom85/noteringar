export const $ = id => document.getElementById(id);

// h('button', { class: 'x', onclick }, 'text', child): text is always text, never markup
export function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat().filter(x => x != null && x !== false));
  return e;
}
const SHAPES = {
  back: 'M15 5l-7 7 7 7', undo: 'M8 5L4 9l4 4M4 9h10a5 5 0 010 10H9', redo: 'M16 5l4 4-4 4M20 9H10a5 5 0 000 10h5',
  pen: 'M4 20l1-5L16 4l4 4L9 19zM13.500 6.500l4 4', marker: 'M8 14l8-10 4 3-7 10zM8 14l5 3-2 2H6zM3 21h12',
  eraser: 'M9 19l-5-5L14 4l6 6-9 9zM8 10l6 6M9 19h11', pages: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.500v5M9 14.500v5', more: 'M5.500 12h.01M12 12h.01M18.500 12h.01', plus: 'M12 5v14M5 12h14',
  folder: 'M3 6h6l2 2h10v11H3z', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13', notes: 'M6 3h9l4 4v14H6zM9 11h7M9 15h7',
  lasso: 'M8 15.500C4.500 14.500 3 12.500 3 10.200 3 6.800 7 4 12 4s9 2.800 9 6.200-4 6.200-9 6.200c-1 0-2-.1-2.900-.3M8 15.500a1.900 1.900 0 103 1.500c0-1-.9-1.900-3-1.500zM8.500 18.800c.3 1-.3 2-1.500 2.200',
  text: 'M5 7V5h14v2M12 5v14M9 19h6', shape: 'M4 4h10v10H4zM20 14.500a5.500 5.500 0 11-9.500-3.800', line: 'M5 19L19 5', arrow: 'M5 19L19 5M10 5h9v9',
  rect: 'M4 6h16v12H4z', ellipse: 'M12 5.500c5 0 8.500 2.900 8.500 6.500s-3.500 6.500-8.500 6.500S3.500 15.600 3.500 12 7 5.500 12 5.500z',
  share: 'M12 15V3M8 7l4-4 4 4M7 11H5v10h14V11h-2', pdf: 'M6 3h8l4 4v14H6zM14 3v4h4M12 10v7M9 14l3 3 3-3',
  ruler: 'M3 16.500L16.500 3 21 7.500 7.500 21zM7 12.500l2 2M10 9.500l3 3M13 6.500l2 2', minus: 'M5 12h14',
  snap: 'M4 9h16M4 15h16M9 4v16M15 4v16',
  left: 'M19 12H5M11 6l-6 6 6 6', right: 'M5 12h14M13 6l6 6-6 6', close: 'M6 6l12 12M18 6L6 18'
};
export function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS(s.namespaceURI, 'path');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  p.setAttribute('d', SHAPES[name]);
  s.append(p);
  return s;
}
for (const e of document.querySelectorAll('[data-icon]')) e.prepend(icon(e.dataset.icon));

// A dialog whose promise gives fn's value, or undefined if it is closed
export function box(title, build) {
  return new Promise(resolve => {
    let value;
    const d = h('dialog', { 'aria-label': title });
    const done = v => { value = v; d.close(); };
    d.append(h('h2', {}, title), ...[build(done, d)].flat(Infinity));
    d.onclose = () => { d.remove(); resolve(value); };
    // A tap outside closes it. It must also start outside, so that a pen stroke that slips out doesn't count.
    const outside = e => { const r = d.getBoundingClientRect(); return e.target === d && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom); };
    let began = false;
    d.onpointerdown = e => { began = outside(e); };
    d.onclick = e => { if (began && outside(e)) d.close(); };
    document.body.append(d);
    d.showModal();
  });
}
const cancel = done => h('button', { type: 'button', onclick: () => done() }, 'Avbryt');
export const askText = (title, value, ok) => box(title, done => {
  const input = h('input', { type: 'text', value, maxlength: 120, 'aria-label': title, autocomplete: 'off', enterkeyhint: 'done' });
  setTimeout(() => input.select());
  return h('form', { onsubmit: e => { e.preventDefault(); const v = input.value.trim(); if (v) done(v); } },
    input, h('div', { class: 'row' }, cancel(done), h('button', { class: 'main' }, ok)));
});
export const askYes = (title, text, ok) => box(title, done => [
  h('p', {}, text), h('div', { class: 'row' }, cancel(done), h('button', { class: 'danger', onclick: () => done(true) }, ok))
]);
export const tell = (title, text) => box(title, done => [
  h('p', {}, text), h('div', { class: 'row' }, h('button', { class: 'main', onclick: () => done() }, 'OK'))
]);
// items: [[label, action, danger]]
export const menu = async (title, items) => (await box(title, done => h('div', { class: 'menu' },
  items.map(([label, act, danger]) => h('button', { class: danger && 'red', onclick: () => done(act) }, label)))))?.();

let toastTimer;
export function toast(text, label, act) {
  const t = $('toast');
  clearTimeout(toastTimer);
  t.replaceChildren(h('span', {}, text), label ? h('button', { onclick: () => { t.hidden = true; act(); } }, label) : '');
  t.hidden = false;
  toastTimer = setTimeout(() => { t.hidden = true; }, label ? 8000 : 4000);
}
// Every write goes through here, so a failed one is always shown.
export async function saving(promise) {
  try { const v = await promise; $('fail').hidden = true; return v; }
  catch (e) {
    console.error(e);
    $('fail').hidden = false;
    $('failWhy').textContent = e?.name === 'QuotaExceededError' ? 'Lagringen på enheten är full.' : 'Stäng inte appen. Försök göra en säkerhetskopia.';
    throw e;
  }
}
