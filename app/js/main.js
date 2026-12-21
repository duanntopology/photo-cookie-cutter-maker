// Page glue: photo in -> analysis -> live rebuild on every setting change -> previews -> 3MF out.

import { loadModels, findFaces, analyze } from './detect.js';
import { findPet, petFrame, analyzePet, petModelLoaded, snapDot, onPet } from './pet.js';
import { analyzeWordText, analyzeWordImage, wordLines, FONTS } from './word.js';
import { initManifold, build, DEFAULTS } from './cutter.js';
import { make3mf } from './threemf.js';
import { View3D } from './view3d.js';

const $ = id => document.getElementById(id);
const STORE = 'photo-cookie-cutter-maker:v1';
const SAMPLE = { url: 'samples/ginsburg.jpg', name: 'Sample', note: 'Sample photo: Ruth Bader Ginsburg, 2016 portrait by Steve Petteway, Supreme Court of the United States (public domain). Drop in your own to replace it.' };

// ---- settings spec (ids are stable: they are also the keys in saved settings) -----------------
const mm = v => `${(+v).toFixed(v % 1 ? 1 : 0)} mm`;
const mm2 = v => `${(+v).toFixed(2)} mm`;
const pct = v => `${Math.round(v * 100)} %`;
const signed = f => v => `${v > 0 ? '+' : ''}${f(v)}`;
// who: only for that kind of cookie; not: for every kind but that one; src: only for that word source;
// on(p, kind): greyed out when false
const SPEC = {
  'c-photo': [
    { id: 'framing', type: 'range', label: 'Framing around the face', min: 1.8, max: 4.2, step: 0.1, fmt: v => `${(+v).toFixed(1)} ×`, hint: 'Widen it if long hair or a hat is cut off.', petHint: 'Widen it if the ears are cut off.', not: 'word', reanalyze: true },
    { id: 'petWhole', type: 'check', label: 'Whole pet, not just the head', who: 'pet', reanalyze: true },
    { id: 'wordSource', type: 'select', label: 'Make the word from', options: [['text', 'Typed words'], ['image', 'The picture']], who: 'word', reanalyze: true },
    { id: 'wordText', type: 'text', label: 'Words', placeholder: 'Type a word', hint: 'Press Return to start a new line.', who: 'word', src: 'text', reanalyze: true },
  ],
  'c-letter': [
    { id: 'wordFont', type: 'select', label: 'Lettering', options: FONTS.map(f => [f[0], f[1]]), src: 'text', reanalyze: true },
    { id: 'wordAlign', type: 'select', label: 'Lines line up', options: [['center', 'In the middle'], ['left', 'On the left'], ['right', 'On the right']], src: 'text', reanalyze: true },
    { id: 'lineGap', type: 'range', label: 'Line spacing', min: 0.6, max: 2.2, step: 0.02, fmt: pct, hint: 'How far apart the lines sit. 100 % is the height of the lettering.', src: 'text', reanalyze: true },
    { id: 'letterGap', type: 'range', label: 'Letter spacing', min: -0.12, max: 0.6, step: 0.01, fmt: signed(pct), hint: 'Extra space between letters. Below zero pushes them together until they join.', src: 'text', reanalyze: true },
    { id: 'wordInk', type: 'select', label: 'The writing is', options: [['auto', 'Auto'], ['dark', 'Dark on light'], ['light', 'Light on dark']], src: 'image', reanalyze: true },
    { id: 'wordT', type: 'range', label: 'Ink threshold', min: 0.08, max: 0.9, step: 0.01, fmt: pct, hint: 'Lower picks up fainter writing, higher keeps only the darkest.', src: 'image', reanalyze: true },
    { id: 'wordEdge', type: 'check', label: 'Ignore dark areas at the picture\'s edge', hint: 'Table edges, shadows and fingers. Turn off if a letter that touches the edge goes missing.', src: 'image', reanalyze: true },
    { id: 'wordWeight', type: 'range', label: 'Letter weight', min: -0.6, max: 1.5, step: 0.1, fmt: signed(mm), hint: 'Thickens or thins every stroke. Thicker prints and stamps more cleanly.' },
    { id: 'wordStyle', type: 'select', label: 'Letters are', options: [['solid', 'Pressed in, solid'], ['outline', 'Pressed in, outlines'], ['none', 'Not pressed in']] },
  ],
  'c-size': [
    { id: 'size', type: 'range', label: 'Size, longest side', min: 40, max: 160, step: 1, fmt: mm },
    { id: 'depth', type: 'range', label: 'Cutter depth', min: 8, max: 25, step: 0.5, fmt: mm, hint: 'How tall the cutting wall stands above the back plate.' },
    { id: 'dough', type: 'range', label: 'Cookie thickness', min: 3, max: 12, step: 0.5, fmt: mm, hint: 'How thick you roll the dough.' },
    { id: 'imprint', type: 'range', label: 'Feature depth', min: 0.5, max: 8, step: 0.1, fmt: mm, hint: 'How deep the face lines or the letters press into the cookie.' },
    { id: 'line', type: 'range', label: 'Line width', min: 0.6, max: 2.4, step: 0.1, fmt: mm },
  ],
  'c-outline': [
    { id: 'wordShape', type: 'select', label: 'Cookie shape', options: [['hug', 'Follows the letters'], ['box', 'Rounded box'], ['oval', 'Oval']], who: 'word' },
    { id: 'wordMargin', type: 'range', label: 'Space around the letters', min: 1.5, max: 15, step: 0.5, fmt: mm, who: 'word' },
    { id: 'outlineT', type: 'range', label: 'Outline threshold', min: 0.15, max: 0.85, step: 0.01, fmt: pct, hint: 'Lower takes in more of the hair and edges, higher trims them.', not: 'word' },
    { id: 'smooth', type: 'range', label: 'Outline smoothing', min: 0, max: 4, step: 0.1, fmt: mm, hint: 'Rounds off wisps and notches too fine to cut.', on: (p, kind) => kind !== 'word' || p.wordShape === 'hug' },
    { id: 'neck', type: 'check', label: 'Include neck and shoulders', who: 'person' },
    { id: 'hats', type: 'check', label: 'Include hat, glasses, headphones', who: 'person' },
  ],
  'c-details': [
    { id: 'hairOn', type: 'check', label: 'Hairline', who: 'person' },
    { id: 'hairT', type: 'range', label: 'Hair threshold', min: 0.15, max: 0.85, step: 0.01, fmt: pct, sub: 'hairOn', hint: 'Lower counts more of the photo as hair.', who: 'person' },
    { id: 'eyesOn', type: 'check', label: 'Eyes' },
    { id: 'eyeStyle', type: 'select', label: 'Eye style', sub: 'eyesOn', options: [['solid', 'Solid'], ['outline', 'Outline and pupil'], ['lid', 'Lid line']] },
    { id: 'browsOn', type: 'check', label: 'Eyebrows', who: 'person' },
    { id: 'noseOn', type: 'check', label: 'Nose' },
    { id: 'noseStyle', type: 'select', label: 'Nose style', sub: 'noseOn', options: [['wings', 'Nostril wings'], ['nostrils', 'Nostrils only'], ['side', 'Bridge and wings'], ['base', 'Base line']], who: 'person' },
    { id: 'glasses', type: 'select', label: 'Glasses', options: [['auto', 'Auto'], ['on', 'Always'], ['off', 'Never']], who: 'person' },
    { id: 'glassesT', type: 'range', label: 'Glasses threshold', min: 0.15, max: 0.9, step: 0.01, fmt: pct, subIs: ['glasses', 'auto'], hint: 'Lower shows fainter frames.', who: 'person' },
    { id: 'glassesScale', type: 'range', label: 'Glasses size', min: 0.8, max: 1.3, step: 0.02, fmt: pct, subNot: ['glasses', 'off'], who: 'person' },
    { id: 'mouthOn', type: 'check', label: 'Mouth' },
    { id: 'mouthStyle', type: 'select', label: 'Mouth style', sub: 'mouthOn', options: [['line', 'Line'], ['lips', 'Lips outline'], ['solid', 'Solid lips']], who: 'person' },
    { id: 'featScale', type: 'range', label: 'Feature size', min: 0.8, max: 1.6, step: 0.02, fmt: pct, hint: 'Enlarges eyes, brows, nose and mouth so they print and stamp cleanly.' },
    { id: 'trace', type: 'select', label: 'Trace from photo', options: [['off', 'Off'], ['features', 'Eyes and mouth areas'], ['face', 'Whole face']], hint: 'Adds the dark detail found in the photo itself: glasses, lashes, beard edges.' },
    { id: 'traceT', type: 'range', label: 'Trace threshold', min: 0.04, max: 0.5, step: 0.01, fmt: pct, subNot: ['trace', 'off'], hint: 'Lower picks up fainter detail.' },
  ],
  'c-body': [
    { id: 'mirror', type: 'check', label: 'Mirror for stamping', hint: 'Keep on so the cookie reads the same way round as the photo.' },
    { id: 'holes', type: 'check', label: 'Push-out holes in the back plate' },
    { id: 'label', type: 'check', label: 'File name on the back', hint: 'Recessed into the back plate, so you can tell cutters apart.' },
  ],
  'c-adv': [
    { id: 'edge', type: 'range', label: 'Cutting edge', min: 0.45, max: 1.2, step: 0.05, fmt: mm2 },
    { id: 'wall', type: 'range', label: 'Wall thickness', min: 0.8, max: 2.4, step: 0.1, fmt: mm },
    { id: 'plate', type: 'range', label: 'Back plate', min: 0.8, max: 3, step: 0.2, fmt: mm },
    { id: 'flange', type: 'range', label: 'Grip rim', min: 0, max: 8, step: 0.5, fmt: mm },
  ],
};
const ALL = Object.values(SPEC).flat();
const BASE = { ...DEFAULTS, framing: 2.6, petWhole: false, wordSource: 'text', wordText: 'Happy\nBirthday', wordFont: 'round', wordAlign: 'center', letterGap: 0, lineGap: 1, wordInk: 'auto', wordT: 0.4, wordEdge: true };
const META0 = { name: '', version: 1, material: 'PETG', designer: '', printer: '' };

// ---- state --------------------------------------------------------------------------------------
const FOLDS = ['word', 'size', 'outline', 'details', 'body', 'file'];
// kind: what the cookie is of. 'person' uses face landmarks; 'pet' uses the pet outline and the dots the
// user taps; 'word' is lettering, typed or picked out of the picture.
const state = { p: { ...BASE }, meta: { ...META0 }, open: {}, view: 'photo', source: null, faces: [], faceIndex: 0, kind: 'person', pet: null, petFrame: null, an: null, result: null, photoName: '', photoNote: '' };

function loadSaved(extra) {
  let saved = extra;
  if (!saved) { try { saved = JSON.parse(localStorage.getItem(STORE) || 'null'); } catch (e) { saved = null; } }
  if (!saved) return;
  for (const c of ALL) if (saved.p && typeof saved.p[c.id] === typeof BASE[c.id]) state.p[c.id] = saved.p[c.id];
  for (const key of Object.keys(META0)) if (saved.meta && saved.meta[key] !== undefined) state.meta[key] = saved.meta[key];
  if (saved.view === 'cookie' || saved.view === 'photo') state.view = saved.view;
  if (saved.open && typeof saved.open === 'object') for (const f of FOLDS) if (f in saved.open) state.open[f] = !!saved.open[f];
}
function save() {
  try { localStorage.setItem(STORE, JSON.stringify({ p: state.p, meta: state.meta, view: state.view, open: state.open })); } catch (e) { /* storage unavailable */ }
}

// ---- controls -----------------------------------------------------------------------------------
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [key, v] of Object.entries(attrs)) { if (key === 'class') e.className = v; else if (key === 'text') e.textContent = v; else e.setAttribute(key, v); }
  for (const kid of kids) if (kid) e.append(kid);
  return e;
}

function renderControls() {
  for (const [host, items] of Object.entries(SPEC)) {
    const box = $(host);
    for (const c of items) {
      let row;
      if (c.type === 'range') {
        const input = el('input', { type: 'range', id: c.id, min: c.min, max: c.max, step: c.step });
        row = el('div', { class: 'row' }, el('label', { for: c.id, text: c.label }), el('output', { id: `${c.id}-out`, for: c.id }), input, c.hint && el('p', { class: 'fine', text: c.hint }));
        input.addEventListener('input', () => { state.p[c.id] = +input.value; changed(c); });
      } else if (c.type === 'text') {
        const input = el('textarea', { id: c.id, rows: 3, maxlength: 160, placeholder: c.placeholder || '', spellcheck: 'false', autocapitalize: 'off' });
        row = el('div', { class: 'field' }, el('label', { for: c.id, text: c.label }), input, c.hint && el('p', { class: 'fine', text: c.hint }));
        input.addEventListener('input', () => { state.p[c.id] = input.value; changed(c); });
      } else if (c.type === 'check') {
        const input = el('input', { type: 'checkbox', id: c.id });
        const label = el('label', { for: c.id, text: c.label });
        if (c.hint) label.append(el('span', { class: 'fine', text: c.hint }));
        row = el('div', { class: 'check' }, input, label);
        input.addEventListener('change', () => { state.p[c.id] = input.checked; changed(c); });
      } else {
        const input = el('select', { id: c.id });
        for (const [v, t] of c.options) input.append(el('option', { value: v, text: t }));
        row = el('div', { class: 'pick' }, el('label', { for: c.id, text: c.label }), input);
        if (c.hint) { row = el('div', {}, row, el('p', { class: 'fine', text: c.hint })); row.style.cssText = 'display:flex;flex-direction:column;gap:4px'; }
        input.addEventListener('change', () => { state.p[c.id] = input.value; changed(c); });
      }
      if (c.sub || c.subNot || c.subIs) row.classList.add('sub');
      row.dataset.ctl = c.id;
      box.append(row);
    }
  }
  for (const key of Object.keys(META0)) {
    $(`m-${key}`).addEventListener('input', e => {
      state.meta[key] = key === 'version' ? Math.max(1, Math.min(99, Math.round(+e.target.value || 1))) : e.target.value;
      save(); showFilename();
      if (key === 'name' || key === 'version') { clearTimeout(labelTimer); labelTimer = setTimeout(rebuild, 500); }
    });
  }
}

// One-line summary of each folded section, so the current choices show without opening it.
function summaries() {
  const p = state.p, n = v => `${+(+v).toFixed(1)} mm`;
  $('s-size').textContent = `${Math.round(p.size)} mm cookie · features ${n(p.imprint)} deep`;
  const isPet = state.kind === 'pet', isWord = state.kind === 'word';
  const opt = (id, v) => (ALL.find(c => c.id === id).options.find(o => o[0] === v) || ['', ''])[1];
  $('s-word').textContent = [p.wordSource === 'text' ? opt('wordFont', p.wordFont) : 'From the picture',
    p.wordSource === 'text' ? `lines ${pct(p.lineGap)}` : '', p.wordSource === 'text' && p.letterGap ? `letters ${signed(pct)(p.letterGap)}` : '', opt('wordStyle', p.wordStyle).toLowerCase()].filter(Boolean).join(' · ');
  $('s-outline').textContent = (isWord ? [opt('wordShape', p.wordShape), `${n(p.wordMargin)} around the letters`]
    : isPet ? [p.petWhole ? 'Whole pet' : 'Head only', `smoothing ${n(p.smooth)}`]
    : [p.neck ? 'Head and shoulders' : 'Head only', p.hats ? 'with hat' : '', `smoothing ${n(p.smooth)}`]).filter(Boolean).join(' · ');
  const on = (isPet ? [p.eyesOn && 'eyes', p.noseOn && 'nose', p.mouthOn && 'mouth', p.trace !== 'off' && 'photo trace']
    : [p.hairOn && 'hairline', p.eyesOn && 'eyes', p.browsOn && 'eyebrows', p.noseOn && 'nose', p.mouthOn && 'mouth',
      p.glasses === 'on' ? 'glasses' : p.glasses === 'auto' ? 'glasses if worn' : '', p.trace !== 'off' && 'photo trace']).filter(Boolean).join(', ');
  $('s-details').textContent = on ? on[0].toUpperCase() + on.slice(1) : 'Outline only';
  $('s-body').textContent = [p.mirror ? 'Mirrored for stamping' : 'Not mirrored', p.holes ? 'push-out holes' : 'solid back', p.label ? 'name on the back' : ''].filter(Boolean).join(' · ');
}

// Side view: the cutter pressed down through the dough onto the bench, to scale.
function drawSide() {
  const p = state.p, W = 300, HT = 150, bench = 126, x0 = 72, x1 = 228;
  const sc = 96 / (Math.max(p.depth, p.dough) + p.plate);
  const wall = 5, top = bench - p.depth * sc, plateY = top - p.plate * sc, doughY = bench - p.dough * sc;
  const ridgeTip = Math.min(bench, bench - (p.dough - p.imprint) * sc), rx = 138, rw = 12;
  const mat = 'var(--accent)', f = v => v.toFixed(1), mm1 = v => `${+(+v).toFixed(1)} mm`;
  const dim = (x, ya, yb, l1, l2, anchor) => { const tx = anchor === 'end' ? x - 6 : x + 6, ty = (ya + yb) / 2; return `<path class="dim" d="M${x - 3} ${f(ya)}h6M${x} ${f(ya)}V${f(yb)}M${x - 3} ${f(yb)}h6"/><text text-anchor="${anchor}"><tspan x="${tx}" y="${f(ty - 2)}">${l1}</tspan><tspan x="${tx}" y="${f(ty + 9)}">${l2}</tspan></text>`; };
  $('side').innerHTML = `<svg viewBox="0 0 ${W} ${HT}" aria-hidden="true">
    <path d="M10 ${bench}H${W - 10}" stroke="var(--muted)" stroke-width="2"/>
    <path d="M${x0 + wall} ${bench}V${f(doughY)}H${rx}V${f(ridgeTip)}h${rw}V${f(doughY)}H${x1 - wall}V${bench}z" fill="var(--dough)" stroke="var(--dough-deep)" stroke-width="1"/>
    <rect x="${x0 - 14}" y="${f(plateY)}" width="${x1 - x0 + 28}" height="${f(p.plate * sc)}" fill="${mat}"/>
    <rect x="${x0}" y="${f(top)}" width="${wall}" height="${f(p.depth * sc)}" fill="${mat}"/>
    <rect x="${x1 - wall}" y="${f(top)}" width="${wall}" height="${f(p.depth * sc)}" fill="${mat}"/>
    <rect x="${rx}" y="${f(top)}" width="${rw}" height="${f(Math.max(0, ridgeTip - top))}" fill="${mat}"/>
    ${dim(x0 - 22, top, bench, 'cutter', mm1(p.depth), 'end')}
    ${dim(x1 + 22, doughY, bench, 'cookie', mm1(p.dough), 'start')}
    ${dim(rx + rw + 10, doughY, ridgeTip, mm1(Math.min(p.imprint, p.dough)), 'deep', 'start')}
  </svg>`;
  const ridge = Math.min(p.depth, Math.max(1, p.depth - Math.max(0, p.dough - p.imprint)));
  $('side-note').textContent = `Side view, pressed into the dough. The ${state.kind === 'word' ? 'letters' : 'face lines'} stand ${mm1(ridge)} tall on a ${mm1(p.depth)} cutter and press ${mm1(Math.min(p.imprint, p.dough))} into a ${mm1(p.dough)} cookie.`;
}

function syncControls() {
  summaries();
  drawSide();
  for (const c of ALL) {
    const input = $(c.id), v = state.p[c.id];
    if (c.type === 'check') input.checked = !!v;
    else if (input.value !== String(v)) input.value = v;
    if (c.type === 'range') $(`${c.id}-out`).textContent = c.fmt(v);
    const row = document.querySelector(`[data-ctl="${c.id}"]`);
    let on = true;
    if (c.sub) on = !!state.p[c.sub];
    if (c.subNot) on = state.p[c.subNot[0]] !== c.subNot[1];
    if (c.subIs) on = state.p[c.subIs[0]] === c.subIs[1];
    if (c.on) on = c.on(state.p, state.kind);
    row.classList.toggle('off', !on);
    for (const i of row.querySelectorAll('input,select')) i.disabled = !on;
    row.hidden = (!!c.who && c.who !== state.kind) || (!!c.not && c.not === state.kind) || (!!c.src && c.src !== state.p.wordSource);
    if (c.petHint) row.querySelector('.fine').textContent = state.kind === 'pet' ? c.petHint : c.hint;
  }
  $('k-person').setAttribute('aria-pressed', state.kind === 'person');
  $('k-pet').setAttribute('aria-pressed', state.kind === 'pet');
  $('k-word').setAttribute('aria-pressed', state.kind === 'word');
  $('kind').hidden = !state.source;
  $('g-word').hidden = state.kind !== 'word';
  $('g-details').hidden = state.kind === 'word';
  $('word-img-note').hidden = !(state.kind === 'word' && state.p.wordSource === 'image');
  for (const key of Object.keys(META0)) $(`m-${key}`).value = state.meta[key];
  $('v-photo').setAttribute('aria-pressed', state.view === 'photo');
  $('v-cookie').setAttribute('aria-pressed', state.view === 'cookie');
  showFilename();
}

let reTimer = 0;
function changed(c) {
  syncControls();
  save();
  if (c.reanalyze) { clearTimeout(reTimer); reTimer = setTimeout(() => { reTimer = 0; reanalyze(); }, 180); } else schedule();
}

// ---- status -------------------------------------------------------------------------------------
function status(text, kind = '') {
  const s = $('status');
  s.textContent = text;
  s.className = `status ${kind}`;
}

// ---- photo handling -----------------------------------------------------------------------------
async function decode(blob) {
  let bmp;
  try { bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' }); }
  catch (e) { bmp = await createImageBitmap(blob); }
  const max = 1600, s = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(bmp.width * s)); cv.height = Math.max(1, Math.round(bmp.height * s));
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, 0, 0, cv.width, cv.height);
  bmp.close?.();
  return cv;
}

function tidyName(raw) {
  const base = String(raw || '').replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9]+/g, ' ').trim().split(' ').filter(Boolean).slice(0, 3).join('_');
  if (!base) return 'Face';
  return base[0].toUpperCase() + base.slice(1).toLowerCase();
}

async function setPhoto(blob, name, note = '') {
  try {
    status('Reading the photo…', 'busy');
    await ready;
    state.source = await decode(blob);
    state.photoName = tidyName(name);
    state.photoNote = note;
    status('Looking for a face…', 'busy');
    await new Promise(r => setTimeout(r, 20));
    state.faces = await findFaces(state.source);
    state.faceIndex = 0;
    state.pet = null; state.petFrame = null;
    // a picture added while making a word from a picture is the next word; otherwise go by what is in it
    state.kind = state.kind === 'word' && state.p.wordSource === 'image' ? 'word' : state.faces.length ? 'person' : 'pet';
    if (state.kind === 'pet') await loadPet(true);
    renderFaces();
    syncControls();
    await reanalyze();
  } catch (e) {
    console.error(e);
    status(`That file could not be read as a photo (${e.message || e}). Try a JPEG or PNG.`, 'error');
  }
}

// Find the pet's outline in the current photo. Fails soft: without it the photo is still cut as a
// plain outline. The eyes and nose are tapped by the user afterwards (see "pet dots").
async function loadPet(fresh) {
  if (state.pet || !state.source) return;
  try {
    status(petModelLoaded() ? 'Looking for the pet…' : 'Loading the pet model (30 MB, first pet photo only)…', 'busy');
    await new Promise(r => setTimeout(r, 20));
    state.pet = await findPet(state.source);
    if (fresh && state.view !== 'photo') { state.view = 'photo'; save(); }     // the taps go on the photo
  } catch (e) {
    console.error(e);
    state.pet = null;
  }
}

async function setKind(kind) {
  if (!state.source || kind === state.kind) return;
  state.kind = kind;
  $('export').disabled = true;                       // until the cutter of the new kind is built
  if (kind === 'pet') await loadPet(true);
  renderFaces();
  syncControls();
  await reanalyze();
}

// The crop follows the dots, but small nudges of a dot should not make the picture jump.
function stablePetFrame() {
  // the whole animal stays in view until the taps are done, so nothing moves under the finger
  const p = state.p, whole = p.petWhole || state.pet.step < 3, key = `${p.framing}|${whole}`;
  const f = { ...petFrame(state.pet, p.framing, whole), key }, o = state.petFrame;
  if (o && o.key === key && f.head && Math.hypot(f.cx - o.cx, f.cy - o.cy) < 0.1 * o.side && Math.abs(f.side / o.side - 1) < 0.12) return o;
  state.petFrame = f;
  return f;
}

function renderFaces() {
  const box = $('faces');
  box.replaceChildren();
  box.hidden = state.kind !== 'person' || state.faces.length < 2;
  if (box.hidden) return;
  box.append(el('span', { text: `${state.faces.length} faces found:` }));
  state.faces.forEach((f, i) => {
    const b = el('button', { type: 'button', 'aria-pressed': i === state.faceIndex, text: `Face ${i + 1}` });
    b.addEventListener('click', () => { state.faceIndex = i; renderFaces(); reanalyze(); });
    box.append(b);
  });
}

// anRun is the analysis in flight, so that Save can wait for it instead of writing the cutter before it
let anSeq = 0, anRun = Promise.resolve();
function reanalyze() { anRun = analyzeNow(); return anRun; }
async function analyzeNow() {
  if (!state.source) return;
  const seq = ++anSeq;
  try {
    if (state.kind === 'word') {
      if (state.an?.kind !== 'word') { $('export').disabled = true; status('Drawing the letters…', 'busy'); }
      const an = state.p.wordSource === 'text' ? await analyzeWordText(state.p) : analyzeWordImage(state.source, state.p);
      if (seq !== anSeq) return;                       // typing went on while the lettering loaded
      state.an = an;
    } else if (state.kind === 'pet' && state.pet) {
      state.an = analyzePet(state.source, state.pet, stablePetFrame());
    } else {
      status('Finding hair, face and outline…', 'busy');
      await new Promise(r => setTimeout(r, 20));
      state.an = await analyze(state.source, state.kind === 'person' ? state.faces[state.faceIndex] || null : null, state.p.framing);
    }
    $('photo-note').textContent = state.an.kind === 'word' ? (state.an.from === 'image' ? (state.an.cut ? 'The picture has a see-through background: everything in it is taken as the writing.' : `Writing found as ${state.an.light ? 'light on dark' : 'dark on light'}.`) : '')
      : state.an.kind === 'pet' && petDots().length ? 'Drag a dot to move it.' : state.photoNote;
    petBar();
    showFilename();
    rebuild();
  } catch (e) {
    console.error(e);
    status(`Analysis failed: ${e.message || e}`, 'error');
  }
}

// ---- camera -------------------------------------------------------------------------------------
// Live preview from the computer's webcam or the phone's camera. Where the browser gives a page no
// camera stream (no HTTPS, in-app browsers), the button opens the device's own camera app instead.
const cam = { stream: null, devices: [], index: 0, busy: false };

function stopStream() {
  if (cam.stream) for (const t of cam.stream.getTracks()) t.stop();
  cam.stream = null;
  $('cam-video').srcObject = null;
}

async function startStream(deviceId) {
  stopStream();
  $('cam-shoot').disabled = true;
  $('cam-msg').textContent = 'Starting the camera…';
  try {
    const pick = deviceId ? { deviceId: { exact: deviceId } } : { facingMode: 'user' };
    const stream = await navigator.mediaDevices.getUserMedia({ video: { ...pick, width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false });
    if (!$('cam').open) { for (const t of stream.getTracks()) t.stop(); return; }
    cam.stream = stream;
    const v = $('cam-video');
    v.srcObject = stream;
    await v.play();
    const settings = stream.getVideoTracks()[0].getSettings?.() || {};
    v.classList.toggle('mirror', settings.facingMode !== 'environment');
    cam.devices = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
    cam.index = Math.max(0, cam.devices.findIndex(d => d.deviceId === settings.deviceId));
    $('cam-switch').hidden = cam.devices.length < 2;
    $('cam-msg').textContent = 'Face the camera, with a plain background behind you if you can.';
    $('cam-shoot').disabled = false;
  } catch (e) {
    console.error(e);
    $('cam-msg').textContent = e.name === 'NotAllowedError'
      ? 'Camera access is blocked for this page. Allow the camera in the browser\'s address bar and try again, or use Choose photo.'
      : e.name === 'NotFoundError' || e.name === 'OverconstrainedError'
        ? 'No camera was found on this device. Use Choose photo instead.'
        : `The camera could not start (${e.message || e.name}). Use Choose photo instead.`;
  }
}

function openCamera() {
  // Phones and tablets: hand over to the device's own camera app. It is full screen, has its own
  // shutter and flip buttons, and works where a page (or an embedded page) gets no live stream.
  const handheld = matchMedia('(hover: none) and (pointer: coarse)').matches;
  if (handheld || !navigator.mediaDevices?.getUserMedia || !window.isSecureContext || !$('cam').showModal) { $('capture-file').click(); return; }
  $('cam-count').hidden = true;
  $('cam').showModal();
  startStream();
}

async function shoot() {
  if (cam.busy || !cam.stream) return;
  cam.busy = true;
  try {
    if ($('cam-timer').checked) {
      const c = $('cam-count');
      c.hidden = false;
      for (let n = 3; n >= 1; n--) { c.textContent = n; await new Promise(r => setTimeout(r, 1000)); if (!$('cam').open) return; }
      c.hidden = true;
    }
    const v = $('cam-video');
    if (!v.videoWidth) throw new Error('the camera gave no picture');
    const cv = document.createElement('canvas');
    cv.width = v.videoWidth; cv.height = v.videoHeight;
    cv.getContext('2d').drawImage(v, 0, 0);
    const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.92));
    $('cam').close();
    state.meta.name = '';
    await setPhoto(blob, 'Camera');
  } catch (e) {
    console.error(e);
    $('cam-msg').textContent = `That shot did not work (${e.message || e}). Try again.`;
  } finally { cam.busy = false; $('cam-count').hidden = true; }
}

// ---- rebuild ------------------------------------------------------------------------------------
// Fast machines rebuild everything per frame. When the solid takes longer, the flat preview
// follows the slider at once and the 3D model catches up when the slider rests.
let queued = false, meshTimer = 0;
function schedule() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    if ((state.buildMs || 0) < 70) { rebuild(); return; }
    flatOnly();
    clearTimeout(meshTimer);
    meshTimer = setTimeout(rebuild, 160);
  });
}
function flatOnly() {
  if (!state.an) return;
  try {
    const res = build(state.an, state.p, false);
    if (res.empty) return;
    state.result = { ...res, mesh: null, stats: { ...(state.result?.stats || {}), ...res.stats } };
    drawFlat();
    glassesNote(res);
  } catch (e) { console.error(e); }
}

function glassesNote(res) {
  const note = document.querySelector('[data-ctl="glassesT"] .fine');
  if (!note) return;
  const g = res && res.glasses;
  note.textContent = !g ? 'Lower shows fainter frames.'
    : `Frame lines found around the eyes: ${Math.round(g.ev * 100)} %. Glasses are drawn when this reaches the threshold.`;
}

let view3d = null;
let labelTimer = 0;
function rebuild() {
  if (!state.an) return;
  clearTimeout(meshTimer);
  const t0 = performance.now();
  let res;
  try { res = build(state.an, { ...state.p, labelText: fileStem() }, true); }
  catch (e) { console.error(e); status(`Could not build the cutter: ${e.message || e}`, 'error'); return; }
  state.result = res;
  state.buildMs = performance.now() - t0;
  const warnings = [...(res.warnings || [])];
  if (res.empty) {
    $('export').disabled = true;
    view3d.clear();
    drawFlat();
    showStats(null, warnings);
    status(warnings[0] || 'Nothing to cut.', 'error');
    return;
  }
  const isPet = state.an.kind === 'pet', isWord = state.an.kind === 'word';
  if (!isPet && !isWord && !state.an.hasFace) warnings.unshift(state.kind === 'pet' ? 'The pet model could not be loaded, so this is a plain outline. Check the connection and add the photo again.'
    : 'No face was found, so this is an outline of the whole subject. Use "Trace from photo" for inner detail.');
  if (res.stats.pieces > 1) warnings.push('The model came out in more than one piece. Turn on a back plate thicker than 0.');
  drawFlat();
  glassesNote(res);
  view3d.setMesh(res.mesh.positions, res.mesh.indices, res.stats.label ? res.stats.label.depth : null);
  showStats(res.stats, warnings);
  $('export').disabled = false;
  status(isWord ? 'Ready. Adjust the settings, then save the 3MF.' : isPet ? (state.pet.step < 3 ? PET_ASK[state.pet.step] : 'Ready. Adjust the settings, then save the 3MF.') : state.an.hasFace ? 'Ready. Adjust the settings, then save the 3MF.' : 'Ready, outline only.', '');
}

function showStats(s, warnings) {
  const dl = $('stats');
  dl.replaceChildren();
  if (s) {
    const item = (t, v, small) => {
      const dd = el('dd', { text: v });
      if (small) dd.append(' ', el('small', { text: small }));
      dl.append(el('div', {}, el('dt', { text: t }), dd));
    };
    item('Cookie', `${s.w.toFixed(0)} × ${s.h.toFixed(0)} mm`);
    const side = Math.max(s.fullW, s.fullH);
    item('Cutter overall', `${s.fullW.toFixed(0)} × ${s.fullH.toFixed(0)} × ${s.height.toFixed(1)} mm`,
      side <= 180 ? 'fits A1 mini and larger' : side <= 256 ? 'needs a 256 mm bed or larger' : 'needs an H2 size bed');
    item(state.kind === 'word' ? 'Letters' : 'Face lines', `${s.ridge.toFixed(1)} mm tall`, `${s.setback.toFixed(1)} mm below the edge`);
    item('Plastic', `≈ ${(s.volume / 1000 * 1.25).toFixed(0)} g`, `${Math.round(s.tris / 1000)}k triangles`);
  }
  const w = $('warnings');
  w.replaceChildren(...warnings.map(t => el('li', { text: t })));
  w.hidden = !warnings.length;
}

// ---- flat preview -------------------------------------------------------------------------------
function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }

function tracePolys(g, polys, toPx) {
  g.beginPath();
  for (const poly of polys) {
    poly.forEach(([x, y], i) => { const [px, py] = toPx(x, y); if (i) g.lineTo(px, py); else g.moveTo(px, py); });
    g.closePath();
  }
}

function drawFlat() {
  const cv = $('flat'), g = cv.getContext('2d'), N = cv.width;
  const res = state.result, an = state.an;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, N, N);
  if (!an) return;
  const accent = css('--accent'), ink = css('--ink'), mat = css('--mat'), panel = css('--panel');
  g.fillStyle = mat; g.fillRect(0, 0, N, N);
  // a word's cookie can be wider than the square its lettering was drawn in: zoom out to fit it
  let z = 1;
  if (an.kind === 'word' && res && !res.empty) {
    let half = 0;
    for (const poly of res.outline) for (const [x, y] of poly) { const [u, v] = res.toU(x, y); half = Math.max(half, Math.abs(u - 0.5), Math.abs(v - 0.5)); }
    z = Math.min(1, 0.44 / Math.max(half, 1e-6));
  }
  const showPhoto = state.view === 'photo' || !res || res.empty;
  if (showPhoto && an.paper) { g.fillStyle = an.paper; g.fillRect(0, 0, N, N); }
  if (showPhoto) { const sz = N * z * (an.span || 1); g.drawImage(an.view, (N - sz) / 2, (N - sz) / 2, sz, sz); }
  if (!res || res.empty) return;
  const toPx = (x, y) => { const [u, v] = res.toU(x, y); return [N / 2 + (u - 0.5) * N * z, N / 2 + (v - 0.5) * N * z]; };

  if (state.view === 'photo') {
    // veil everything outside the cookie, then draw cut line and imprint lines
    g.save();
    g.beginPath(); g.rect(0, 0, N, N);
    for (const poly of res.outline) { poly.forEach(([x, y], i) => { const [px, py] = toPx(x, y); if (i) g.lineTo(px, py); else g.moveTo(px, py); }); g.closePath(); }
    g.fillStyle = mat; g.globalAlpha = 0.72; g.fill('evenodd');
    g.restore();
    tracePolys(g, res.details, toPx);
    g.fillStyle = accent; g.globalAlpha = 0.88; g.fill('evenodd'); g.globalAlpha = 1;
    tracePolys(g, res.outline, toPx);
    g.lineWidth = N / 190; g.strokeStyle = accent; g.lineJoin = 'round'; g.stroke();
  } else {
    // baked look: dough shape, pressed-in lines
    g.save();
    g.shadowColor = 'rgba(0,0,0,0.28)'; g.shadowBlur = N / 45; g.shadowOffsetY = N / 110;
    tracePolys(g, res.outline, toPx); g.fillStyle = css('--dough'); g.fill('evenodd');
    g.restore();
    g.save();
    tracePolys(g, res.outline, toPx); g.clip('evenodd');
    g.lineWidth = N / 40; g.strokeStyle = 'rgba(150,95,30,0.35)'; tracePolys(g, res.outline, toPx); g.stroke();
    g.translate(0, N / 500);
    tracePolys(g, res.details, toPx); g.fillStyle = 'rgba(255,240,205,0.55)'; g.fill('evenodd');
    g.translate(0, -N / 500);
    tracePolys(g, res.details, toPx); g.fillStyle = css('--dough-deep'); g.fill('evenodd');
    g.restore();
  }

  // pet: the tapped dots (eyes white, nose filled)
  if (state.view === 'photo' && an.kind === 'pet') {
    const r = N / 62;
    petDots().forEach(({ ref: { p: [u, v] }, nose }, i) => {
      g.beginPath(); g.arc(u * N, v * N, r, 0, 2 * Math.PI);
      g.fillStyle = nose ? accent : '#fff'; g.fill();
      g.lineWidth = N / 210; g.strokeStyle = nose ? '#fff' : accent; g.stroke();
      if (dotDrag && dotDrag.i === i) { g.beginPath(); g.arc(u * N, v * N, r * 1.9, 0, 2 * Math.PI); g.lineWidth = N / 300; g.strokeStyle = '#fff'; g.stroke(); }
    });
  }

  // drawing-style dimension lines, true to the size setting
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const poly of res.outline) for (const [x, y] of poly) { const [px, py] = toPx(x, y); x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py); }
  const pad = N * 0.035, tick = N * 0.012;
  g.strokeStyle = ink; g.fillStyle = ink; g.lineWidth = Math.max(1.5, N / 600);
  g.font = `500 ${Math.round(N / 38)}px ${css('--font-mono') || 'monospace'}`;
  const label = (text, x, y, rot) => {
    g.save(); g.translate(x, y); if (rot) g.rotate(-Math.PI / 2);
    const wd = g.measureText(text).width + N * 0.02, hh = N / 30;
    g.fillStyle = panel; g.globalAlpha = 0.9; g.fillRect(-wd / 2, -hh / 2, wd, hh); g.globalAlpha = 1;
    g.fillStyle = ink; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 0, 1);
    g.restore();
  };
  const yb = Math.min(N - pad, y1 + pad), xr = Math.min(N - pad, x1 + pad);
  g.beginPath();
  g.moveTo(x0, yb); g.lineTo(x1, yb); g.moveTo(x0, yb - tick); g.lineTo(x0, yb + tick); g.moveTo(x1, yb - tick); g.lineTo(x1, yb + tick);
  g.moveTo(xr, y0); g.lineTo(xr, y1); g.moveTo(xr - tick, y0); g.lineTo(xr + tick, y0); g.moveTo(xr - tick, y1); g.lineTo(xr + tick, y1);
  g.stroke();
  label(`${res.stats.w.toFixed(0)} mm`, (x0 + x1) / 2, yb, false);
  label(`${res.stats.h.toFixed(0)} mm`, xr, (y0 + y1) / 2, true);
}

// ---- pet dots -----------------------------------------------------------------------------------
// There is no eye finder for animals that is right often enough, so the user taps: one eye, the
// other eye, the nose. Each tap snaps to the spot under it. Afterwards the dots can be dragged.
const PET_ASK = ['Tap one of the pet\'s eyes on the photo.', 'Now tap the other eye.', 'Now tap the nose (or the beak).'];
let dotDrag = null, tapAt = null;
// the dots in view, in crop units; they are the same objects the cutter reads, so a drag is live
function petDots() {
  const q = state.an?.kind === 'pet' ? state.an.pet : null;
  return q ? [...q.eyes.map(ref => ({ ref, nose: false })), ...(q.nose ? [{ ref: q.nose, nose: true }] : [])] : [];
}
function petBar() {
  const pet = state.kind === 'pet' ? state.pet : null;
  $('petbar').hidden = !pet;
  if (!pet) return;
  $('pet-ask').textContent = pet.step < 3 ? PET_ASK[pet.step] : '';
  $('pet-skip').hidden = pet.step >= 3;
  $('pet-skip').textContent = pet.step === 0 ? 'No eyes showing' : pet.step === 1 ? 'Only one eye showing' : 'No nose';
  $('pet-again').hidden = !pet.eyes.length && !pet.nose && pet.step === 0;
}
function dotAt(e) {
  if (state.view !== 'photo' || state.an?.kind !== 'pet') return null;
  const cv = $('flat'), r = cv.getBoundingClientRect();
  const u = (e.clientX - r.left) / r.width, v = (e.clientY - r.top) / r.height;
  // while dots are still being placed a tap beside one is the next dot, not a grab (small faces)
  let best = null;
  const reach = state.pet && state.pet.step < 3 ? 10 : 26;
  petDots().forEach(({ ref: { p: pt } }, i) => {
    const dd = Math.hypot((pt[0] - u) * r.width, (pt[1] - v) * r.height);
    if (dd < reach && (!best || dd < best.dd)) best = { i, dd, du: pt[0] - u, dv: pt[1] - v };
  });
  return best;
}
// crop units -> source pixels
function toSource([u, v]) { const { x0, y0, side } = state.an.frame; return [x0 + u * side, y0 + v * side]; }

async function placeTap(u, v) {
  let pet = state.pet;
  if (!pet || pet.step >= 3 || busyTap) return;
  const [x, y] = toSource([u, v]);
  if (x < 0 || y < 0 || x >= pet.W || y >= pet.H) return;
  busyTap = true;
  try {
    // a first tap that is not on the outline means the outline is of something else: look again there
    if (pet.step === 0 && !onPet(pet, x, y)) {
      status('Looking for the pet there…', 'busy');
      await new Promise(r => setTimeout(r, 20));
      try {
        const again = await findPet(state.source, [x / pet.W, y / pet.H]);
        if (onPet(again, x, y) && again.area > 0.01 * again.mw * again.mh && again.area < 0.92 * again.mw * again.mh) { state.pet = pet = again; state.petFrame = null; }
      } catch (e) { console.error(e); }
    }
    const kind = pet.step < 2 ? 'eye' : 'nose', dot = snapDot(pet, x, y, kind);
    if (kind === 'eye') pet.eyes.push(dot); else pet.nose = dot;
    pet.step++;
    await reanalyze();
  } finally { busyTap = false; }
}
let busyTap = false;

function dotEvents() {
  const cv = $('flat');
  const clamp = v => Math.min(0.985, Math.max(0.015, v));
  const uv = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; };
  cv.addEventListener('pointerdown', e => {
    tapAt = null;
    if (state.view !== 'photo' || state.an?.kind !== 'pet') return;
    const hit = dotAt(e);
    if (!hit) { tapAt = { x: e.clientX, y: e.clientY }; return; }
    dotDrag = hit;
    try { cv.setPointerCapture(e.pointerId); } catch (err) { /* older browsers */ }
    e.preventDefault();
    drawFlat();
  });
  cv.addEventListener('pointermove', e => {
    if (!dotDrag) { cv.style.cursor = dotAt(e) ? 'grab' : state.kind === 'pet' && state.pet && state.pet.step < 3 && state.view === 'photo' ? 'crosshair' : ''; return; }
    const [u, v] = uv(e);
    petDots()[dotDrag.i].ref.p = [clamp(u + dotDrag.du), clamp(v + dotDrag.dv)];
    schedule();
  });
  cv.addEventListener('pointerup', e => {
    if (dotDrag) {
      // dropped: store against the photo, exactly where it was put (a drag is the fine adjustment,
      // so it is not snapped, and the size measured at the first tap is kept)
      const d = petDots()[dotDrag.i], pet = state.pet, [x, y] = toSource(d.ref.p);
      dotDrag = null;
      const old = d.nose ? pet.nose : pet.eyes[state.an.pet.eyes.indexOf(d.ref)];
      if (old) { old.x = x; old.y = y; }
      reanalyze();
    } else if (tapAt && Math.hypot(e.clientX - tapAt.x, e.clientY - tapAt.y) < 12) {
      const [u, v] = uv(e);
      placeTap(u, v);
    }
    tapAt = null;
  });
  cv.addEventListener('pointercancel', () => { tapAt = null; if (dotDrag) { dotDrag = null; reanalyze(); } });
  // on a touch screen, a finger that lands on a dot moves the dot, not the page
  cv.addEventListener('touchstart', e => { const t = e.touches[0]; if (t && dotAt(t)) e.preventDefault(); }, { passive: false });
  $('pet-skip').addEventListener('click', () => {
    const pet = state.pet;
    if (!pet || pet.step >= 3) return;
    pet.step = pet.step < 2 ? 2 : 3;                   // no (second) eye -> on to the nose; no nose -> done
    reanalyze();
  });
  $('pet-again').addEventListener('click', () => {
    const pet = state.pet;
    if (!pet) return;
    pet.eyes = []; pet.nose = null; pet.step = 0; state.petFrame = null;
    if (state.view !== 'photo') { state.view = 'photo'; syncControls(); save(); }
    reanalyze();
  });
}

// ---- export -------------------------------------------------------------------------------------
function stamp() {
  const d = new Date();
  return `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}
function fileStem() {
  const typed = state.kind === 'word' && state.p.wordSource === 'text' ? wordLines(state.p.wordText).join(' ') : '';
  const name = tidyName(state.meta.name || typed || (state.kind === 'word' ? state.photoName || 'Word' : state.photoName) || 'Face');
  return `${name}_CC_${stamp()}_v${state.meta.version}`;
}
function showFilename() { $('filename').textContent = `Saves as ${fileStem()}.3mf`; $('s-file').textContent = `${fileStem()}.3mf`; }

async function exportBlob() {
  // catch up first: a change still waiting out its delay, or an analysis still running
  if (reTimer) { clearTimeout(reTimer); reTimer = 0; reanalyze(); }
  await anRun;
  if (state.result && !state.result.mesh) rebuild();
  const res = state.result;
  if (!res || !res.mesh) throw new Error('Nothing to export yet');
  const s = res.stats, p = state.p;
  const isWord = state.kind === 'word', lines = isWord ? 'Letters' : 'Face lines';
  const what = !isWord ? 'Cookie cutter with imprint details made from a photo.'
    : `Cookie cutter of ${p.wordSource === 'text' ? `the words "${wordLines(p.wordText).join(' / ')}"` : 'a word traced from a picture'}, ${p.wordStyle === 'none' ? 'cut around the lettering with no imprint' : 'with the letters as imprint ridges'}.`;
  const description = `${what} Cookie ${s.w.toFixed(0)} x ${s.h.toFixed(0)} mm, cutter overall ${s.fullW.toFixed(0)} x ${s.fullH.toFixed(0)} x ${s.height.toFixed(1)} mm. `
    + `Cutting edge ${Math.min(p.edge, p.wall).toFixed(2)} mm wide, ${p.depth} mm deep. ${isWord ? lines : `${lines} ${p.line} mm wide,`} stopping ${s.setback.toFixed(1)} mm below the edge for a ${p.imprint} mm imprint in ${p.dough} mm dough. `
    + `${p.mirror ? (isWord ? 'Mirrored so the cookie reads the right way round. ' : 'Mirrored so the cookie matches the photo. ') : ''}Print back plate down, cutting edge up, no supports, 0.4 mm nozzle, 0.2 mm layers, 2 walls.`;
  const blob = await make3mf(res.mesh.positions, res.mesh.indices, {
    title: fileStem(), designer: state.meta.designer.trim(), description,
    application: isWord ? 'Photo cookie cutter maker (Manifold, in the browser)' : 'Photo cookie cutter maker (MediaPipe + Manifold, in the browser)',
    project: 'COOKIE - Photo cookie cutters', materials: state.meta.material.trim(), printer: state.meta.printer.trim(),
    status: 'Design - not printed', version: `v${state.meta.version}`,
  });
  return { blob, filename: `${fileStem()}.3mf` };
}

async function saveFile() {
  const btn = $('export');
  btn.disabled = true;
  try {
    status('Writing the 3MF…', 'busy');
    const { blob, filename } = await exportBlob();
    let done = false;
    if (window.claude?.use) {
      const dl = await Promise.race([window.claude.use('downloads'), new Promise(r => setTimeout(() => r(null), 4000))]);
      if (dl) { await dl.save({ filename, data: blob }); done = true; }
    }
    if (!done) {
      const a = el('a', { href: URL.createObjectURL(blob), download: filename });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    }
    status(`Saved ${filename} (${(blob.size / 1024).toFixed(0)} KB).`, '');
  } catch (e) {
    console.error(e);
    status(`Could not save the file: ${e.message || e}`, 'error');
  } finally { btn.disabled = !state.result?.mesh; }
}

// ---- boot ---------------------------------------------------------------------------------------
let ready;
function themeColors() {
  view3d.setColors({ part: css('--accent'), bed: css('--mat'), grid: css('--line') });
  drawFlat();
}

function start(hot) {
  loadSaved(hot && hot.p ? hot : null);
  renderControls();
  for (const f of FOLDS) {
    const d = $(`g-${f}`);
    d.open = f === 'word' ? state.open[f] !== false : !!state.open[f];     // lettering starts open
    d.addEventListener('toggle', () => { state.open[f] = d.open; save(); });
  }
  syncControls();
  view3d = new View3D($('three'));
  themeColors();
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', themeColors);
  new MutationObserver(themeColors).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  $('file').addEventListener('change', e => { const f = e.target.files[0]; if (f) { state.meta.name = ''; setPhoto(f, f.name); } e.target.value = ''; });
  $('capture-file').addEventListener('change', e => { const f = e.target.files[0]; if (f) { state.meta.name = ''; setPhoto(f, 'Camera'); } e.target.value = ''; });
  $('k-person').addEventListener('click', () => setKind('person'));
  $('k-pet').addEventListener('click', () => setKind('pet'));
  $('k-word').addEventListener('click', () => setKind('word'));
  dotEvents();
  $('camera').addEventListener('click', openCamera);
  $('cam-shoot').addEventListener('click', shoot);
  $('cam-cancel').addEventListener('click', () => $('cam').close());
  $('cam-switch').addEventListener('click', () => { if (cam.devices.length > 1) startStream(cam.devices[(cam.index + 1) % cam.devices.length].deviceId); });
  $('cam').addEventListener('close', stopStream);
  const drop = $('drop');
  for (const ev of ['dragenter', 'dragover']) window.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); });
  for (const ev of ['dragleave', 'drop']) window.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); });
  window.addEventListener('drop', e => { const f = [...(e.dataTransfer?.files || [])].find(x => x.type.startsWith('image/')); if (f) { state.meta.name = ''; setPhoto(f, f.name); } });
  window.addEventListener('paste', e => { const f = [...(e.clipboardData?.files || [])].find(x => x.type.startsWith('image/')); if (f) setPhoto(f, 'Pasted'); });
  $('v-photo').addEventListener('click', () => { state.view = 'photo'; syncControls(); save(); drawFlat(); });
  $('v-cookie').addEventListener('click', () => { state.view = 'cookie'; syncControls(); save(); drawFlat(); });
  $('refit').addEventListener('click', () => view3d.refit());
  $('export').addEventListener('click', saveFile);
  $('reset').addEventListener('click', () => { state.p = { ...BASE }; syncControls(); save(); reanalyze(); });
  window.claude?.hot?.snapshot?.(() => ({ p: state.p, meta: state.meta, view: state.view }));

  status('Loading the face models (about 20 MB, first visit only)…', 'busy');
  ready = Promise.all([loadModels(), initManifold()]);
  ready.then(async () => {
    const params = new URLSearchParams(location.search), q = params.get('img'), typed = params.get('word');
    if (typed) { state.p.wordText = typed.slice(0, 160); state.p.wordSource = 'text'; }
    let url = SAMPLE.url, name = SAMPLE.name, note = SAMPLE.note;
    if (q) { const u = new URL(q, location.href); if (u.origin === location.origin) { url = u.href; name = u.pathname.split('/').pop(); note = ''; } }
    const r = await fetch(url);
    if (!r.ok) throw new Error(`could not load ${url}`);
    await setPhoto(await r.blob(), name, note);
    if (typed) await setKind('word');                 // ?word=Hello opens straight on a word
  }).catch(e => {
    console.error(e);
    status(`Could not start: ${e.message || e}. Reload the page; if it persists, try Chrome, Edge, Firefox or Safari 16.4+.`, 'error');
  });
}

// test hooks (also handy from the console)
window.cookieApp = { state, exportBlob, rebuild, setPhoto, setKind, reanalyze, sync: () => { syncControls(); schedule(); }, syncControls };

if (window.claude?.hot?.ready) window.claude.hot.ready(start); else start(window.claude?.hot?.data ?? null);
