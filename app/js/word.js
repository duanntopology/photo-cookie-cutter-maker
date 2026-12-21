// Words: a cookie in the shape of a word, with the letters pressed into it.
// The lettering comes from typed text (drawn with a web font, any number of lines) or from a
// picture of a word (the writing is picked out by how much darker it is than the paper).
// Either way the result has the same form as a photo analysis: a square view to draw the preview
// on, and the lettering as closed loops in 0..1 units of that square.

import { blur, contours } from './contour.js';

const FIELD = 720;        // raster the lettering is traced from
const VIEW = 900;         // preview picture
const FILL = 0.78;        // share of the square the lettering spans
const WIDE = 1.5;         // a picture's preview shows this much more than the square, for when the cookie is wider

// id, label, weight, CSS family list. The first family is a web font (Google Fonts, linked in
// index.html) so a word looks the same on every device; the rest are fallbacks if it cannot load.
export const FONTS = [
  ['round', 'Rounded', '700', '"Fredoka", "Arial Rounded MT Bold", "Varela Round", Arial, sans-serif'],
  ['script', 'Joined-up script', '400', '"Pacifico", "Brush Script MT", "Snell Roundhand", cursive'],
  ['block', 'Bold block', '400', '"Archivo Black", "Arial Black", Impact, sans-serif'],
  ['slab', 'Slab serif', '400', '"Alfa Slab One", Rockwell, Georgia, serif'],
  ['hand', 'Handwritten', '700', '"Caveat", "Comic Sans MS", "Chalkboard SE", cursive'],
];
const fontOf = id => FONTS.find(f => f[0] === id) || FONTS[0];
const fontCss = (f, px) => `${f[2]} ${px}px ${f[3]}`;

const loaded = new Set();
async function loadFont(f, text) {
  const key = f[0];
  if (loaded.has(key) || !document.fonts?.load) return;
  const first = `${f[2]} 48px ${f[3].split(',')[0]}`;
  try {
    await Promise.race([document.fonts.load(first, text || 'A'), new Promise(r => setTimeout(r, 4000))]);
    if (document.fonts.check(first, text || 'A')) loaded.add(key);
  } catch (e) { /* offline: the fallback family is used */ }
}

function canvas(w, h) {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  return cv;
}

export function wordLines(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n').map(l => l.replace(/\s+/g, ' ').trim());
  while (lines.length && !lines[0]) lines.shift();
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  return lines.slice(0, 8);
}

const glyphs = line => {
  if (typeof Intl !== 'undefined' && Intl.Segmenter) return [...new Intl.Segmenter().segment(line)].map(s => s.segment);
  return Array.from(line);
};

// Where every piece of text goes, at a font size of 100 px. With no extra letter spacing a line is
// drawn in one go (keeps the font's own joins exactly); otherwise letter by letter.
function layout(ctx, lines, f, gapEm, lineEm, align) {
  ctx.font = fontCss(f, 100);
  const gap = gapEm * 100;
  const rows = lines.map(line => {
    const chars = glyphs(line);
    if (Math.abs(gap) < 0.05 || chars.length < 2) return { w: ctx.measureText(line).width, runs: [{ t: line, x: 0 }] };
    const runs = [];
    let pre = '';
    chars.forEach((ch, i) => { runs.push({ t: ch, x: ctx.measureText(pre).width + i * gap }); pre += ch; });
    return { w: ctx.measureText(line).width + (chars.length - 1) * gap, runs };
  });
  const W = Math.max(1, ...rows.map(r => r.w)), runs = [];
  rows.forEach((r, i) => {
    const x0 = align === 'left' ? 0 : align === 'right' ? W - r.w : (W - r.w) / 2;
    for (const run of r.runs) runs.push({ t: run.t, x: x0 + run.x, y: i * lineEm * 100 });
  });
  return { runs, W, H: (rows.length - 1) * lineEm * 100 };
}

function paint(ctx, lay, f, colour) {
  ctx.font = fontCss(f, 100);
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = colour;
  for (const r of lay.runs) ctx.fillText(r.t, r.x, r.y);
}

// Typed words -> analysis. p: wordText, wordFont, wordAlign, letterGap (em), lineGap (em).
export async function analyzeWordText(p) {
  const lines = wordLines(p.wordText), f = fontOf(p.wordFont);
  const view = canvas(VIEW, VIEW), vg = view.getContext('2d');
  vg.fillStyle = '#f7f2e8'; vg.fillRect(0, 0, VIEW, VIEW);
  const an = { kind: 'word', from: 'text', view, paper: '#f7f2e8', span: 1, loops: [], hasFace: false, pts: null, text: lines.join(' ') };
  if (!lines.join('')) return an;
  await loadFont(f, lines.join(''));

  // trial drawing, to find the true extent of the ink (tails, flourishes and accents included)
  const probe = canvas(8, 8).getContext('2d');
  const lay = layout(probe, lines, f, p.letterGap, p.lineGap, p.wordAlign);
  const pad = 160, s0 = Math.min(1, 2400 / (lay.W + 2 * pad), 2400 / (lay.H + 2 * pad + 100));
  const tw = Math.ceil((lay.W + 2 * pad) * s0), th = Math.ceil((lay.H + 2 * pad + 100) * s0);
  const tc = canvas(tw, th), tg = tc.getContext('2d', { willReadFrequently: true });
  tg.setTransform(s0, 0, 0, s0, pad * s0, (pad + 100) * s0);
  paint(tg, lay, f, '#000');
  const a = tg.getImageData(0, 0, tw, th).data;
  let x0 = tw, y0 = th, x1 = -1, y1 = -1;
  for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
    if (a[4 * (y * tw + x) + 3] > 40) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 < 0) return an;
  // ink box in layout units
  const bx = x0 / s0 - pad, by = y0 / s0 - pad - 100, bw = (x1 - x0 + 1) / s0, bh = (y1 - y0 + 1) / s0;
  const draw = (g, size, colour) => {
    const s = (FILL * size) / Math.max(bw, bh);
    g.setTransform(s, 0, 0, s, size / 2 - s * (bx + bw / 2), size / 2 - s * (by + bh / 2));
    paint(g, lay, f, colour);
    g.setTransform(1, 0, 0, 1, 0, 0);
  };
  draw(vg, VIEW, '#3a2f26');
  const fc = canvas(FIELD, FIELD), fg = fc.getContext('2d', { willReadFrequently: true });
  fg.fillStyle = '#000'; fg.fillRect(0, 0, FIELD, FIELD);
  draw(fg, FIELD, '#fff');
  const d = fg.getImageData(0, 0, FIELD, FIELD).data, field = new Float32Array(FIELD * FIELD);
  for (let i = 0; i < field.length; i++) field[i] = d[4 * i] / 255;
  an.loops = contours(field, FIELD, FIELD, 0.5);
  return an;
}

// ---- a picture of a word -----------------------------------------------------------------------
// How much darker than the paper each pixel is, 0..1. The paper brightness is estimated per area
// (brightest value nearby), so a shadow across a photographed page does not count as ink.
function inkOf(px, w, h, light, cut) {
  const n = w * h, g = new Float32Array(n);
  if (cut) {
    // a cut-out (transparent background): whatever is there is the writing
    for (let i = 0; i < n; i++) g[i] = px[4 * i + 3] / 255;
    return g;
  }
  for (let i = 0; i < n; i++) {
    const v = (0.299 * px[4 * i] + 0.587 * px[4 * i + 1] + 0.114 * px[4 * i + 2]) / 255;
    g[i] = light ? 1 - v : v;
  }
  const B = Math.max(4, Math.ceil(Math.max(w, h) / 20)), bw = Math.ceil(w / B), bh = Math.ceil(h / B);
  let paper = new Float32Array(bw * bh);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const j = ((y / B) | 0) * bw + ((x / B) | 0);
    if (g[y * w + x] > paper[j]) paper[j] = g[y * w + x];
  }
  const sorted = Float32Array.from(paper).sort(), floor = 0.55 * sorted[Math.floor(0.9 * (sorted.length - 1))];
  for (let j = 0; j < paper.length; j++) if (paper[j] < floor) paper[j] = floor;   // a solid dark shape wider than a block
  paper = blur(paper, bw, bh, 1.0);
  const out = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(bh - 1, Math.max(0, (y + 0.5) / B - 0.5)), ya = Math.floor(fy), yb = Math.min(bh - 1, ya + 1), ty = fy - ya;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(bw - 1, Math.max(0, (x + 0.5) / B - 0.5)), xa = Math.floor(fx), xb = Math.min(bw - 1, xa + 1), tx = fx - xa;
      const pv = (paper[ya * bw + xa] * (1 - tx) + paper[ya * bw + xb] * tx) * (1 - ty) + (paper[yb * bw + xa] * (1 - tx) + paper[yb * bw + xb] * tx) * ty;
      out[y * w + x] = 1 - Math.min(1, g[y * w + x] / Math.max(0.05, pv));
    }
  }
  return out;
}

// Picture -> analysis. p: wordInk ('auto' | 'dark' | 'light'), wordT (how dark counts as ink),
// wordEdge (leave out ink that runs off the edge of the picture).
export function analyzeWordImage(source, p) {
  const view = canvas(VIEW, VIEW), vg = view.getContext('2d');
  const an = { kind: 'word', from: 'image', view, paper: null, span: 1, loops: [], hasFace: false, pts: null, text: '' };
  // 1. whole picture, small: which way round it is, and where the writing sits
  const k = Math.min(1, 512 / Math.max(source.width, source.height));
  const w = Math.max(8, Math.round(source.width * k)), h = Math.max(8, Math.round(source.height * k));
  const sc = canvas(w, h), sg = sc.getContext('2d', { willReadFrequently: true });
  sg.imageSmoothingQuality = 'high';
  sg.drawImage(source, 0, 0, w, h);
  const px = sg.getImageData(0, 0, w, h).data;
  let light = p.wordInk === 'light';
  if (p.wordInk === 'auto') {
    // the edge of the picture is background: dark there means light writing
    const m = Math.max(1, Math.round(0.04 * Math.min(w, h)));
    let sum = 0, cnt = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (x >= m && x < w - m && y >= m && y < h - m) continue;
      const i = 4 * (y * w + x);
      if (px[i + 3] < 128) continue;
      sum += (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) / 255; cnt++;
    }
    light = cnt > 0 && sum / cnt < 0.42;
  }
  an.light = light;
  const cut = hasAlpha(px), ink = inkOf(px, w, h, light, cut), T = p.wordT;
  an.cut = cut;
  // ink that runs off the edge of the picture is not the writing (a table edge, a shadow, a thumb),
  // unless that would leave next to nothing: then the word simply fills the picture
  let edge = new Uint8Array(w * h), nInk = 0, nEdge = 0;
  const stack = [];
  const seed = (x, y) => { const i = y * w + x; if (ink[i] > T && !edge[i]) { edge[i] = 1; stack.push(i); } };
  for (let x = 0; x < w; x++) { seed(x, 0); seed(x, h - 1); }
  for (let y = 0; y < h; y++) { seed(0, y); seed(w - 1, y); }
  while (stack.length) {
    const i = stack.pop(), x = i % w, y = (i - x) / w;
    if (x > 0) seed(x - 1, y); if (x < w - 1) seed(x + 1, y); if (y > 0) seed(x, y - 1); if (y < h - 1) seed(x, y + 1);
  }
  for (let i = 0; i < w * h; i++) { if (ink[i] > T) nInk++; if (edge[i]) nEdge++; }
  if (!p.wordEdge || !nEdge || nInk - nEdge < 40) edge = null;
  else for (let pass = 0; pass < 2; pass++) {       // a little wider, to cover its soft rim
    const e2 = Uint8Array.from(edge);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!edge[i] && (edge[i - 1] || edge[i + 1] || edge[i - w] || edge[i + w])) e2[i] = 1;
    }
    edge = e2;
  }
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    if (ink[y * w + x] <= T || (edge && edge[y * w + x])) continue;
    let c = 0;                                       // specks do not count
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (ink[(y + dy) * w + x + dx] > T) c++;
    if (c < 6) continue;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  const whole = () => { vg.drawImage(source, 0, 0, source.width, source.height, 0, 0, VIEW, VIEW); return an; };
  if (x1 < 0) return whole();
  // 2. a square around the writing, at full detail
  const side = (Math.max(x1 - x0 + 1, y1 - y0 + 1) / k) / FILL;
  const fx0 = ((x0 + x1 + 1) / 2) / k - side / 2, fy0 = ((y0 + y1 + 1) / 2) / k - side / 2;
  an.frame = { x0: fx0, y0: fy0, side };
  an.span = WIDE;
  const pad = (side * (WIDE - 1)) / 2;
  vg.imageSmoothingQuality = 'high';
  vg.drawImage(source, fx0 - pad, fy0 - pad, side * WIDE, side * WIDE, 0, 0, VIEW, VIEW);
  const fc = canvas(FIELD, FIELD), fg = fc.getContext('2d', { willReadFrequently: true });
  fg.imageSmoothingQuality = 'high';
  fg.drawImage(source, fx0, fy0, side, side, 0, 0, FIELD, FIELD);
  const fp = fg.getImageData(0, 0, FIELD, FIELD).data;
  // outside the picture counts as paper
  const bg = light ? 0 : 255;
  if (!cut) for (let i = 0; i < FIELD * FIELD; i++) {
    const al = fp[4 * i + 3] / 255;
    fp[4 * i] = fp[4 * i] * al + bg * (1 - al); fp[4 * i + 1] = fp[4 * i + 1] * al + bg * (1 - al); fp[4 * i + 2] = fp[4 * i + 2] * al + bg * (1 - al); fp[4 * i + 3] = 255;
  }
  const fine = inkOf(fp, FIELD, FIELD, light, cut), field = new Float32Array(FIELD * FIELD);
  for (let i = 0; i < field.length; i++) { const v = 0.5 + (fine[i] - T) * 4; field[i] = v < 0 ? 0 : v > 1 ? 1 : v; }
  if (edge) for (let y = 0; y < FIELD; y++) {
    const ly = Math.floor((fy0 + ((y + 0.5) / FIELD) * side) * k);
    if (ly < 0 || ly >= h) continue;
    for (let x = 0; x < FIELD; x++) {
      const lx = Math.floor((fx0 + ((x + 0.5) / FIELD) * side) * k);
      if (lx >= 0 && lx < w && edge[ly * w + lx]) field[y * FIELD + x] = 0;
    }
  }
  an.loops = contours(blur(field, FIELD, FIELD, 0.9), FIELD, FIELD, 0.5);
  return an;
}

// a cut-out: part of the picture is see-through
function hasAlpha(px) {
  let clear = 0;
  const n = px.length / 4;
  for (let i = 0; i < n; i++) if (px[4 * i + 3] < 128) clear++;
  return clear > 0.03 * n && clear < 0.999 * n;
}
