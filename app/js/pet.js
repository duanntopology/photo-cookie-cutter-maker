// Pets (dogs, cats, rabbits, birds, anything that is not a human face), all in the browser.
//   outline  : MediaPipe's interactive segmenter ("Magic Touch": the thing at a point of the photo)
//   features : there is no landmark model for animals, and guessing eyes from spots in fur was wrong
//              far more often than right, so the user taps the eyes and the nose. Each tap snaps to
//              the spot under it, which also gives the feature its size.
// Nothing is uploaded. Coordinates: source pixels here; analyzePet() returns crop-normalised 0..1.

import { FilesetResolver, InteractiveSegmenter } from '../vendor/mediapipe/vision_bundle.mjs';
import { blur } from './contour.js';

// The model (30 MB) is fetched the first time a pet photo is used. A copy in models/ wins.
const REMOTE = 'https://storage.googleapis.com/mediapipe-models/interactive_segmenter_v2/magic_touch/int8/latest/interactive_segmentation.task';
const WORK = 480;      // long side of the grid the mask and the feature search use
const CROP = 640, TRACE = 448, FIELD = 320;
const HEAD_R = 0.4;    // radius of the head circle as a share of the crop: leaves room for ears that poke out

let seg = null, loading = null, segImage = null;

async function create() {
  const base = new URL('..', import.meta.url);
  const fileset = await FilesetResolver.forVisionTasks(new URL('vendor/mediapipe/wasm', base).href);
  const local = new URL('models/interactive_segmentation.task', base).href;
  let path = REMOTE;
  try { const r = await fetch(local, { method: 'HEAD' }); if (r.ok) path = local; } catch (e) { /* no local copy */ }
  return InteractiveSegmenter.createFromOptions(fileset, { baseOptions: { modelAssetPath: path, delegate: 'CPU' } });
}

export function loadPetModel() {
  if (!loading) loading = create().then(s => (seg = s)).catch(e => { loading = null; throw e; });
  return loading;
}
export const petModelLoaded = () => !!seg;

// Mask of the object under the given points ([x, y] normalised to the photo).
async function segmentAt(source, points) {
  const s = await loadPetModel();
  try {
    if (segImage !== source) { s.setImage(source); segImage = source; }
    const m = s.segment([{ isCompleted: true, brushMode: 1, point: points.map(([x, y]) => ({ x, y })) }]);
    const out = { f: Float32Array.from(m.getAsFloat32Array()), w: m.width, h: m.height };
    m.close?.();
    return out;
  } catch (e) {
    // a failed run leaves the engine unusable: drop it so the next photo starts a fresh one
    try { seg?.close(); } catch (e2) { /* already gone */ }
    seg = null; loading = null; segImage = null;
    throw e;
  }
}

// Average a full-size mask down to w x h.
function pool(m, w, h) {
  const out = new Float32Array(w * h), n = new Float32Array(w * h);
  for (let y = 0; y < m.h; y++) {
    const yy = Math.min(h - 1, ((y * h) / m.h) | 0), row = y * m.w;
    for (let x = 0; x < m.w; x++) {
      const i = yy * w + Math.min(w - 1, ((x * w) / m.w) | 0);
      out[i] += m.f[row + x]; n[i]++;
    }
  }
  for (let i = 0; i < out.length; i++) if (n[i]) out[i] /= n[i];
  return out;
}

// ---- dots ------------------------------------------------------------------------------------
// Grow a found spot out to its real edge (half way between its own tone and its surroundings), so
// the size and centre come from the photo rather than from the nearest search size.
function refine(g, w, h, spot, maxR, light, ringR = 2.6 * spot.r) {
  const x0 = Math.round(spot.x), y0 = Math.round(spot.y), sgn = light ? -1 : 1;
  const at = (x, y) => g[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
  let c = Infinity;
  const rc = Math.max(1, Math.round(0.4 * spot.r));
  for (let dy = -rc; dy <= rc; dy++) for (let dx = -rc; dx <= rc; dx++) c = Math.min(c, sgn * at(x0 + dx, y0 + dy));
  const ring = [];
  for (let j = 0; j < 16; j++) { const a = (j / 16) * 2 * Math.PI; ring.push(sgn * at(Math.round(x0 + ringR * Math.cos(a)), Math.round(y0 + ringR * Math.sin(a)))); }
  ring.sort((p, q) => p - q);
  const thr = c + 0.5 * (ring[8] - c);
  if (!(thr > c)) return spot;
  const R = Math.ceil(maxR), side = 2 * R + 1, seen = new Uint8Array(side * side), stack = [[x0, y0]];
  let n = 0, sx = 0, sy = 0;
  seen[R * side + R] = 1;
  while (stack.length) {
    const [x, y] = stack.pop();
    n++; sx += x; sy += y;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const xx = x + dx, yy = y + dy, lx = xx - x0 + R, ly = yy - y0 + R;
      if (lx < 0 || ly < 0 || lx >= side || ly >= side || seen[ly * side + lx]) continue;
      seen[ly * side + lx] = 1;
      if ((xx - x0) ** 2 + (yy - y0) ** 2 > maxR * maxR || xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      if (sgn * g[yy * w + xx] < thr) stack.push([xx, yy]);
    }
  }
  if (n < 4 || n > 0.75 * Math.PI * maxR * maxR) return spot;       // nothing, or it leaked into a larger dark area
  return { ...spot, x: sx / n, y: sy / n, r: Math.sqrt(n / Math.PI) };
}

// A tap at (x, y) in source pixels -> the feature under it: { x, y, r } in source pixels, r = null
// when no clear spot was found there (the cutter then uses a stock size).
export function snapDot(pet, x, y, kind) {
  const { mw: w, mh: h, k, soft } = pet;
  const D = Math.sqrt(Math.max(1, pet.area));
  const wx = x * k - 0.5, wy = y * k - 0.5;
  const at = (px, py) => soft[Math.min(h - 1, Math.max(0, Math.round(py))) * w + Math.min(w - 1, Math.max(0, Math.round(px)))];
  const r0 = (kind === 'nose' ? 0.03 : 0.018) * D, maxR = (kind === 'nose' ? 0.13 : 0.07) * D;
  // is the tapped spot lighter or darker than what is around it? (compared with a ring at the largest
  // size the feature could be, so the ring is outside it)
  let ring = 0;
  for (let j = 0; j < 12; j++) { const a = (j / 12) * 2 * Math.PI; ring += at(wx + maxR * Math.cos(a), wy + maxR * Math.sin(a)) / 12; }
  const seed = { x: wx, y: wy, r: r0 };
  const spot = refine(soft, w, h, seed, maxR, at(wx, wy) > ring, maxR);
  // no clear spot there, or its middle is far from the finger (so not what was meant): leave the dot where it was put
  if (spot === seed || Math.hypot(spot.x - wx, spot.y - wy) > Math.max(spot.r, 1.5 * r0)) return { x, y, r: null };
  return { x: (spot.x + 0.5) / k, y: (spot.y + 0.5) / k, r: spot.r / k };
}

// Is this source-pixel point on the pet?
export function onPet(pet, x, y) {
  const mx = Math.round(x * pet.k - 0.5), my = Math.round(y * pet.k - 0.5);
  return mx >= 0 && my >= 0 && mx < pet.mw && my < pet.mh && pet.mask[my * pet.mw + mx] > 0.5;
}

// The largest connected area that a mask leaves out, as a mask of its own; null when it is small,
// only one of several pieces, or lies along the edge of the photo.
function largestHole(m, w, h) {
  const id = new Int32Array(w * h), stack = [];
  let best = 0, bestN = 0, total = 0, next = 0;
  for (let i = 0; i < m.length; i++) {
    if (m[i] > 0.5 || id[i]) continue;
    next++; id[i] = next; stack.push(i);
    let n = 0;
    while (stack.length) {
      const j = stack.pop(), x = j % w, y = (j - x) / w;
      n++;
      if (x > 0 && m[j - 1] <= 0.5 && !id[j - 1]) { id[j - 1] = next; stack.push(j - 1); }
      if (x < w - 1 && m[j + 1] <= 0.5 && !id[j + 1]) { id[j + 1] = next; stack.push(j + 1); }
      if (y > 0 && m[j - w] <= 0.5 && !id[j - w]) { id[j - w] = next; stack.push(j - w); }
      if (y < h - 1 && m[j + w] <= 0.5 && !id[j + w]) { id[j + w] = next; stack.push(j + w); }
    }
    total += n;
    if (n > bestN) { bestN = n; best = next; }
  }
  if (bestN < 0.02 * w * h || bestN < 0.7 * total) return null;
  let rim = 0;
  for (let x = 0; x < w; x++) rim += (id[x] === best) + (id[(h - 1) * w + x] === best);
  for (let y = 0; y < h; y++) rim += (id[y * w] === best) + (id[y * w + w - 1] === best);
  if (rim > 1.5 * Math.sqrt(bestN)) return null;
  const out = new Float32Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = id[i] === best ? 1 : 0;
  return out;
}

// ---- once per photo --------------------------------------------------------------------------
// seed: [x, y] normalised, where the pet is (the middle of the photo when not given).
export async function findPet(source, seed = null) {
  const W = source.width, H = source.height;
  const k = WORK / Math.max(W, H), w = Math.max(8, Math.round(W * k)), h = Math.max(8, Math.round(H * k));
  const seeds = seed ? [seed] : [[0.5, 0.5], [0.5, 0.38], [0.5, 0.64], [0.36, 0.5], [0.64, 0.5]];
  let mask = null, used = seeds[0], backdrop = null;
  for (const sd of seeds) {
    const m = pool(await segmentAt(source, [sd]), w, h);
    let n = 0, rim = 0;
    for (let i = 0; i < m.length; i++) if (m[i] > 0.5) n++;
    for (let x = 0; x < w; x++) rim += (m[x] > 0.5) + (m[(h - 1) * w + x] > 0.5);
    for (let y = 0; y < h; y++) rim += (m[y * w] > 0.5) + (m[y * w + w - 1] > 0.5);
    const frac = n / m.length, edge = rim / (2 * (w + h));
    if (!mask) { mask = m; used = sd; }
    // a point on the backdrop selects nearly everything or nearly nothing, or a shape that runs
    // round the edge of the photo: try beside it
    if (frac > 0.03 && frac < 0.9 && edge < 0.75) { mask = m; used = sd; backdrop = null; break; }
    if (edge >= 0.75 && frac < 0.97 && !backdrop) backdrop = m;
  }
  // every point landed on the backdrop: the pet is what the backdrop leaves out, if that is one
  // solid shape (a pet that fills the photo leaves only scraps in the corners)
  if (backdrop && !seed) { const hole = largestHole(backdrop, w, h); if (hole) mask = hole; }
  let x0 = w, y0 = h, x1 = -1, y1 = -1, area = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x] > 0.5) { area++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  // soft grey copy of the photo, for snapping taps to the eye or nose under them
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(source, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data, gray = new Float32Array(w * h);
  for (let i = 0; i < gray.length; i++) gray[i] = (0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2]) / 255;
  return { mask, mw: w, mh: h, k, W, H, seed: used, area, soft: blur(gray, w, h, 1.0),
    eyes: [], nose: null, step: 0,                // dots: { x, y, r } in source pixels, tapped by the user; step 0-1 eyes, 2 nose, 3 done
    box: x1 < 0 ? { x: 0, y: 0, w: W, h: H } : { x: x0 / k, y: y0 / k, w: (x1 - x0 + 1) / k, h: (y1 - y0 + 1) / k } };
}

// Where to crop: around the head (needs both eyes), or the whole animal.
export function petFrame(pet, framing, whole) {
  if (whole || pet.eyes.length < 2) {
    const b = pet.box;
    return { cx: b.x + b.w / 2, cy: b.y + b.h / 2, side: Math.max(b.w, b.h) * 1.14, head: false };
  }
  const [a, b] = pet.eyes, d = Math.hypot(b.x - a.x, b.y - a.y);
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  // without a nose yet, assume it sits below the eyes, square to the line between them
  let n = pet.nose;
  if (!n) { let vx = -(b.y - a.y) / (d || 1), vy = (b.x - a.x) / (d || 1); if (vy < 0) { vx = -vx; vy = -vy; } n = { x: mx + 0.9 * d * vx, y: my + 0.9 * d * vy }; }
  const L = Math.hypot(n.x - mx, n.y - my);
  const cx = mx + 0.3 * (n.x - mx), cy = my + 0.3 * (n.y - my), unit = Math.max(d, 0.9 * L, 8);
  // Size of the head: widen a circle about the face until less than half of its rim is still on
  // the animal. Inside the head all of it is; past the head only the neck, ears and body are.
  const { mask, mw, mh, k } = pet;
  let r = 2.0 * unit;
  for (let t = 0.7; t <= 3.01; t += 0.05) {
    let on = 0;
    for (let j = 0; j < 72; j++) {
      const ang = (j / 72) * 2 * Math.PI;
      const x = Math.round((cx + t * unit * Math.cos(ang)) * k - 0.5), y = Math.round((cy + t * unit * Math.sin(ang)) * k - 0.5);
      if (x >= 0 && y >= 0 && x < mw && y < mh && mask[y * mw + x] > 0.5) on++;
    }
    if (on < 36) { r = t * unit; break; }
  }
  const R = Math.min(2.6 * unit, Math.max(1.0 * unit, r)) * (framing / 2.6);
  return { cx, cy, side: (2 * R) / (2 * HEAD_R), head: true };
}

// Crop the photo to a frame and return the fields the cutter engine needs.
export function analyzePet(source, pet, frame) {
  const { cx, cy, side } = frame, x0 = cx - side / 2, y0 = cy - side / 2;
  const crop = document.createElement('canvas');
  crop.width = crop.height = CROP;
  const g = crop.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#808080';
  g.fillRect(0, 0, CROP, CROP);
  g.imageSmoothingQuality = 'high';
  g.drawImage(source, x0, y0, side, side, 0, 0, CROP, CROP);
  const view = document.createElement('canvas');
  view.width = view.height = CROP;
  const vg = view.getContext('2d');
  vg.imageSmoothingQuality = 'high';
  vg.drawImage(source, x0, y0, side, side, 0, 0, CROP, CROP);

  // outline field: the photo-wide mask resampled into the crop (nothing outside the photo)
  const mask = new Float32Array(FIELD * FIELD), { mw, mh, k } = pet;
  for (let y = 0; y < FIELD; y++) {
    const fy = (y0 + ((y + 0.5) / FIELD) * side) * k - 0.5;
    for (let x = 0; x < FIELD; x++) {
      const fx = (x0 + ((x + 0.5) / FIELD) * side) * k - 0.5;
      if (fx < -0.5 || fy < -0.5 || fx > mw - 0.5 || fy > mh - 0.5) continue;
      const xa = Math.max(0, Math.floor(fx)), ya = Math.max(0, Math.floor(fy)), xb = Math.min(mw - 1, xa + 1), yb = Math.min(mh - 1, ya + 1);
      const tx = Math.min(1, Math.max(0, fx - xa)), ty = Math.min(1, Math.max(0, fy - ya));
      mask[y * FIELD + x] = (pet.mask[ya * mw + xa] * (1 - tx) + pet.mask[ya * mw + xb] * tx) * (1 - ty) + (pet.mask[yb * mw + xa] * (1 - tx) + pet.mask[yb * mw + xb] * tx) * ty;
    }
  }

  const t = document.createElement('canvas');
  t.width = t.height = TRACE;
  const tg = t.getContext('2d', { willReadFrequently: true });
  tg.imageSmoothingQuality = 'high';
  tg.drawImage(crop, 0, 0, TRACE, TRACE);
  const d = tg.getImageData(0, 0, TRACE, TRACE).data;
  const gray = new Float32Array(TRACE * TRACE);
  for (let i = 0; i < gray.length; i++) gray[i] = (0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2]) / 255;

  const U = ([x, y]) => [(x - x0) / side, (y - y0) / side];
  // the part of the crop that is photo (the rest is padding), for telling "runs off the picture"
  const lo = U([0, 0]), hi = U([pet.W, pet.H]);
  const seen = { x0: Math.max(0, lo[0]), y0: Math.max(0, lo[1]), x1: Math.min(1, hi[0]), y1: Math.min(1, hi[1]) };
  // dots in crop units; a radius of 0 means "not measured, use a stock size"
  const dot = q => ({ p: U([q.x, q.y]), r: q.r ? q.r / side : 0 });
  const info = { eyes: pet.eyes.map(dot), nose: pet.nose ? dot(pet.nose) : null, size: Math.sqrt(Math.max(1, pet.area)) / pet.k / side,
    seen, head: frame.head ? { c: [0.5, 0.5], r: HEAD_R } : null };
  return { kind: 'pet', crop, view, mask, fields: null, fw: FIELD, fh: FIELD, gray, gw: TRACE, gh: TRACE, pts: null, hasFace: false, pet: info, frame: { x0, y0, side } };
}
