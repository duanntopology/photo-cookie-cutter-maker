// Cutter engine: analysis fields + settings -> 2D shapes (mm) -> printable solid.
// 2D booleans/offsets and the 3D union are done by Manifold (WASM), so the mesh is watertight.
//
// Print orientation: back plate on the bed (z = 0), cutting edge up. No overhangs.
//   z 0 .. plate                      back plate (outline + flange), optional push-out holes
//   z 0 .. plate + depth              cutting wall, inner face = cookie outline, thin at the tip
//   z 0 .. plate + depth - setback    detail ridges (hairline, eyes, mouth, letters ...), setback = dough - imprint

import Module from '../vendor/manifold/manifold.js';
import { blur, contours, polyArea, chaikin } from './contour.js';

let wasm = null, CrossSection = null, Manifold = null;

export async function initManifold() {
  if (wasm) return;
  wasm = await Module();
  wasm.setup();
  ({ CrossSection, Manifold } = wasm);
}

export const DEFAULTS = {
  size: 90, depth: 14, imprint: 2.5, dough: 6, line: 1.0,
  outlineT: 0.5, smooth: 1.5, neck: false, hats: false,
  hairOn: true, hairT: 0.5,
  eyesOn: true, eyeStyle: 'solid', browsOn: true, noseOn: true, noseStyle: 'wings',
  mouthOn: true, mouthStyle: 'line', featScale: 1.1,
  glasses: 'auto', glassesT: 0.35, glassesScale: 1,
  trace: 'off', traceT: 0.2,
  wordStyle: 'solid', wordWeight: 0, wordShape: 'hug', wordMargin: 4,
  mirror: true, holes: true, label: true,
  plate: 1.6, flange: 4, wall: 1.6, edge: 0.8,
};

// MediaPipe face-mesh landmark indices ("R" = subject's right = image left)
const R_UP = [33, 246, 161, 160, 159, 158, 157, 173, 133];
const R_LO = [33, 7, 163, 144, 145, 153, 154, 155, 133];
const L_UP = [263, 466, 388, 387, 386, 385, 384, 398, 362];
const L_LO = [263, 249, 390, 373, 374, 380, 381, 382, 362];
const R_IRIS = [468, 469, 470, 471, 472], L_IRIS = [473, 474, 475, 476, 477];
const R_BROW_UP = [70, 63, 105, 66, 107], R_BROW_LO = [46, 53, 52, 65, 55];
const L_BROW_UP = [300, 293, 334, 296, 336], L_BROW_LO = [276, 283, 282, 295, 285];
const NOSE_BASE = [64, 98, 97, 2, 326, 327, 294];
// base line plus a hook up and around each nostril wing: "( ‿ )"
const NOSE_WINGS = [131, 49, 129, 64, 98, 97, 2, 326, 327, 294, 358, 279, 360];
// one long line down the side of the bridge into the wings; the side depends on which way the nose points
const NOSE_SIDE_R = [174, 217, 198, 209, 49, 129, 64, 98, 97, 2, 326, 327, 294, 358, 279];
const NOSE_SIDE_L = [399, 437, 420, 429, 279, 358, 294, 327, 326, 2, 97, 98, 64, 129, 49];
// the two nostril openings, each from its outer end to its inner end (checked on a labelled zoom)
const NOSTRILS = [[75, 60, 20], [305, 290, 250]];
const LIP_UP_OUT = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291];
const LIP_LO_OUT = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291];
const LIP_UP_IN = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308];
const LIP_LO_IN = [78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308];
const OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377,
  152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
const JAW = [288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58];
const HAIR = 1, BODY = 2, FACE = 3, CLOTHES = 4, OTHER = 5;

// ---- WASM object bookkeeping: everything made during a build is freed at its end ------------
let scope = null;
const k = o => { scope.push(o); return o; };
const evenOdd = polys => k(CrossSection.evenOdd(polys));
const positive = polys => k(new CrossSection(polys));
const empty = () => k(new CrossSection([]));
const off = (cs, d) => (Math.abs(d) < 1e-6 ? cs : k(cs.offset(d, 'Round', 2, { minAngle: 18, minEdgeLength: 0.35 })));
const un = (a, b) => k(a.add(b));
const sub = (a, b) => k(a.subtract(b));
const inter = (a, b) => k(a.intersect(b));
const open = (cs, r) => off(off(cs, -r), r);
const close = (cs, r) => off(off(cs, r), -r);
const simp = (cs, t) => k(cs.simplify(t));
// marching-squares loops -> shape; simplified at once, since offsets cost per vertex
const fromLoops = (loops, map, tol = 0.04) => simp(evenOdd(loops.map(l => l.map(map))), tol);

function unionAll(list) {
  const l = list.filter(c => c && !c.isEmpty());
  if (!l.length) return empty();
  if (l.length === 1) return l[0];
  return k(CrossSection.union(l));
}

function largestOuter(cs) {
  const polys = cs.toPolygons();
  let best = null, bestA = 0;
  for (const p of polys) { const a = Math.abs(polyArea(p)); if (a > bestA) { bestA = a; best = p; } }
  return best ? evenOdd([best]) : empty();
}

function dropSmall(cs, minArea) {
  if (cs.isEmpty()) return cs;
  const parts = cs.decompose().map(k).filter(c => c.area() >= minArea);
  return unionAll(parts);
}

// Thick polyline as one shape: a quad per segment + a disc per vertex, unioned on construction.
function stroke(pts, width) {
  const r = width / 2, polys = [], N = 12;
  for (let i = 0; i < pts.length; i++) {
    const [x, y] = pts[i];
    const c = [];
    for (let j = 0; j < N; j++) { const a = (j / N) * 2 * Math.PI; c.push([x + r * Math.cos(a), y + r * Math.sin(a)]); }
    polys.push(c);
    if (i + 1 < pts.length) {
      const [x2, y2] = pts[i + 1];
      const dx = x2 - x, dy = y2 - y, L = Math.hypot(dx, dy);
      if (L < 1e-6) continue;
      const nx = (-dy / L) * r, ny = (dx / L) * r;
      polys.push([[x + nx, y + ny], [x - nx, y - ny], [x2 - nx, y2 - ny], [x2 + nx, y2 + ny]]);
    }
  }
  return positive(polys);
}

function scaleAbout(pts, s) {
  if (s === 1) return pts;
  let cx = 0, cy = 0;
  for (const [x, y] of pts) { cx += x; cy += y; }
  cx /= pts.length; cy /= pts.length;
  return pts.map(([x, y]) => [cx + (x - cx) * s, cy + (y - cy) * s]);
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// ---- file name, recessed into the bed face of the back plate ---------------------------------
// Letters are drawn on a canvas and traced, so no font file is needed. Shapes are cached in mm,
// centred on 0,0 and already flipped left-right so they read correctly when the cutter is turned over.
const LABEL_FONT = 'Arial, Helvetica, sans-serif';
const LABEL_PPM = 10;                       // raster pixels per mm
const labelCache = new Map();
let labelCv = null;
function labelCtx(wpx = 8, hpx = 8) {
  if (!labelCv) labelCv = document.createElement('canvas');
  labelCv.width = wpx; labelCv.height = hpx;
  return labelCv.getContext('2d', { willReadFrequently: true });
}

// Best split of the name into n lines at its underscores (smallest widest line).
function labelLayouts(text, measure) {
  const tok = text.split('_').filter(Boolean);
  const out = [];
  const join = (a, b) => tok.slice(a, b).join('_');
  if (!tok.length) return out;
  out.push([join(0, tok.length)]);
  let best = null;
  for (let i = 1; i < tok.length; i++) {
    const l = [join(0, i), join(i, tok.length)], m = Math.max(...l.map(measure));
    if (!best || m < best.m) best = { l, m };
  }
  if (best) out.push(best.l);
  best = null;
  for (let i = 1; i < tok.length; i++) for (let j = i + 1; j < tok.length; j++) {
    const l = [join(0, i), join(i, j), join(j, tok.length)], m = Math.max(...l.map(measure));
    if (!best || m < best.m) best = { l, m };
  }
  if (best) out.push(best.l);
  return out;
}

// Largest text that fits inside `region` (a shape in mm). Returns { lines, capH, cx, top, boxes } or null.
function fitLabel(text, region) {
  const ctx = labelCtx();
  ctx.font = `700 100px ${LABEL_FONT}`;
  const capPx = ctx.measureText('H').actualBoundingBoxAscent || 72;
  const measure = t => ctx.measureText(t).width;
  const layouts = labelLayouts(text, measure).map(l => ({ l, wpx: l.map(measure) }));
  const b = region.bounds(), bw = b.max[0] - b.min[0], bh = b.max[1] - b.min[1];
  for (const capH of [6, 5.5, 5, 4.5, 4, 3.5]) {
    const s = capH / capPx, lh = capH * 1.6, desc = capH * 0.28, pad = 0.5;
    for (const { l, wpx } of layouts) {
      const ws = wpx.map(v => v * s);
      if (Math.max(...ws) + 2 * pad > bw) continue;
      const H = capH + (l.length - 1) * lh + desc;
      for (const fy of [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74, 0.18, 0.82]) {
        for (const fx of [0.5, 0.44, 0.56]) {
          const cx = b.min[0] + fx * bw, top = b.min[1] + fy * bh + H / 2;
          const boxes = ws.map((wv, i) => {
            const y1 = top - i * lh + pad, y0 = top - i * lh - capH - desc - pad;
            return [[cx - wv / 2 - pad, y0], [cx + wv / 2 + pad, y0], [cx + wv / 2 + pad, y1], [cx - wv / 2 - pad, y1]];
          });
          if (sub(positive(boxes), region).area() < 0.02) return { lines: l, capH, lh, cx, top, boxes };
        }
      }
    }
  }
  return null;
}

// Traced letter outlines for a fitted label: polygons in mm about (0, 0) = centre of the top line's cap top.
function labelPolys(fit) {
  const key = `${fit.lines.join('|')}@${fit.capH}`;
  if (labelCache.has(key)) return labelCache.get(key);
  const ctx0 = labelCtx();
  ctx0.font = `700 100px ${LABEL_FONT}`;
  const capPx = ctx0.measureText('H').actualBoundingBoxAscent || 72;
  const fpx = (100 * fit.capH * LABEL_PPM) / capPx;
  ctx0.font = `700 ${fpx}px ${LABEL_FONT}`;
  const wmax = Math.max(...fit.lines.map(t => ctx0.measureText(t).width));
  const m = 6, capP = fit.capH * LABEL_PPM, lhP = fit.lh * LABEL_PPM;
  const W = Math.ceil(wmax) + 2 * m, H = Math.ceil(capP + (fit.lines.length - 1) * lhP + capP * 0.4) + 2 * m;
  const ctx = labelCtx(W, H);
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#fff'; ctx.font = `700 ${fpx}px ${LABEL_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  fit.lines.forEach((t, i) => ctx.fillText(t, W / 2, m + capP + i * lhP));
  const px = ctx.getImageData(0, 0, W, H).data, field = new Float32Array(W * H);
  for (let i = 0; i < field.length; i++) field[i] = px[4 * i] / 255;
  // x is negated: the label is read from underneath
  const polys = contours(field, W, H, 0.5).map(loop => loop.map(([u, v]) => [-(u * W - W / 2) / LABEL_PPM, -(v * H - m) / LABEL_PPM]));
  if (labelCache.size > 12) labelCache.clear();
  labelCache.set(key, polys);
  return polys;
}

// ---- glasses --------------------------------------------------------------------------------
// Frames show up as dark lines around the eyes. Two identical lens shapes (superellipses: round
// through to boxy) are fitted to the "darker than surroundings" field, one per eye, sharing size
// and shape. `ev` is how much of the lower rim and sides is backed by a dark line in the photo
// (0..1): the top rim is left out of it because eyebrows sit there on every face.
const GL_N = [2, 2.6, 3.5, 5], GL_M = 48, GL_CAP = 0.15;
const GL_SHAPES = GL_N.map(n => {
  const xs = new Float32Array(GL_M), ys = new Float32Array(GL_M), px = new Float32Array(GL_M), py = new Float32Array(GL_M);
  const wt = new Float32Array(GL_M), lower = new Uint8Array(GL_M);
  for (let i = 0; i < GL_M; i++) {
    const t = ((i + 0.5) / GL_M) * 2 * Math.PI, cs = Math.cos(t), sn = Math.sin(t);
    xs[i] = Math.sign(cs) * Math.abs(cs) ** (2 / n); ys[i] = Math.sign(sn) * Math.abs(sn) ** (2 / n);
    px[i] = Math.sign(xs[i]) * Math.abs(xs[i]) ** (n - 1); py[i] = Math.sign(ys[i]) * Math.abs(ys[i]) ** (n - 1);   // outward normal, before scaling
    lower[i] = ys[i] > -0.35 ? 1 : 0; wt[i] = lower[i] ? 1 : 0.25;
  }
  return { n, xs, ys, px, py, wt, lower };
});
const GL_DEFAULT = { A: 0.95, B: 0.62, CX: 0.08, CY: 0.1, si: 1 };

function fitGlasses(an, g) {
  const { gw, gh, pts } = an;
  const px = i => [pts[i][0] * gw, pts[i][1] * gh];
  // eyes[0] is on the image left (outer corner 33, inner 133), eyes[1] on the right (263, 362)
  const eyes = [[33, 133, 127], [263, 362, 356]].map(([o, i, side]) => { const O = px(o), I = px(i); return { c: [(O[0] + I[0]) / 2, (O[1] + I[1]) / 2], ew: dist(O, I), side: px(side) }; });
  const L = dist(eyes[0].c, eyes[1].c), ewm = (eyes[0].ew + eyes[1].ew) / 2;
  if (L < 10 || ewm < 6) return null;
  const X = [(eyes[1].c[0] - eyes[0].c[0]) / L, (eyes[1].c[1] - eyes[0].c[1]) / L], Y = [-X[1], X[0]];
  // how far the frame may reach sideways: a little past the edge of the face
  for (const E of eyes) E.reach = 1.1 * Math.abs((E.side[0] - E.c[0]) * X[0] + (E.side[1] - E.c[1]) * X[1]);
  const d = Math.max(2.5, 0.16 * ewm);            // a rim is darker than the skin this far to either side of it
  const at = (x, y) => { const xi = x | 0, yi = y | 0; return xi >= 0 && yi >= 0 && xi < gw && yi < gh ? g[yi * gw + xi] : -1; };

  const score = (A, B, CX, CY, si) => {
    const { xs, ys, px: nxs, py: nys, wt, lower } = GL_SHAPES[si];
    let fit = 0, fw = 0, ev = 0, en = 0;
    for (let e = 0; e < 2; e++) {
      const E = eyes[e], o = e ? 1 : -1, a = A * E.ew, b = B * ewm;
      const cx = E.c[0] + o * CX * E.ew * X[0] + CY * ewm * Y[0], cy = E.c[1] + o * CX * E.ew * X[1] + CY * ewm * Y[1];
      for (let i = 0; i < GL_M; i++) {
        let nx = nxs[i] / a, ny = nys[i] / b;
        const nl = Math.hypot(nx, ny) || 1; nx = (o * nx) / nl; ny /= nl;
        const x = cx + o * a * xs[i] * X[0] + b * ys[i] * Y[0], y = cy + o * a * xs[i] * X[1] + b * ys[i] * Y[1];
        const ox = (nx * X[0] + ny * Y[0]) * d, oy = (nx * X[1] + ny * Y[1]) * d;
        const rim = at(x, y), a1 = at(x + ox, y + oy), a2 = at(x - ox, y - oy);
        let v = 0;
        if (rim >= 0 && a1 >= 0 && a2 >= 0) { const side = Math.min(a1, a2); v = (side - rim) / (side + 0.1) / GL_CAP; v = v < 0 ? 0 : v > 1 ? 1 : v; }
        fit += wt[i] * v; fw += wt[i];
        if (lower[i]) { ev += v; en++; }
      }
    }
    return { fit: fit / fw, ev: ev / en };
  };
  // plausible spectacles only: clear of the lashes and lid creases, inside the face, room for a bridge
  const ok = (A, B, CX, CY) => CY + B >= 0.45 && B - CY >= 0.35 && A - CX >= 0.68 && A + CX >= 0.8 && B <= 1.05 * A
    && (A + CX) * eyes[0].ew <= eyes[0].reach && (A + CX) * eyes[1].ew <= eyes[1].reach
    && L - (A - CX) * (eyes[0].ew + eyes[1].ew) >= 0.15 * ewm;
  let best = { fit: -1 };
  for (let si = 0; si < GL_SHAPES.length; si++) {
    for (let A = 0.7; A <= 1.301; A += 0.05) for (let B = 0.4; B <= 1.001; B += 0.05)
      for (let CX = -0.1; CX <= 0.351; CX += 0.075) for (let CY = -0.1; CY <= 0.351; CY += 0.075) {
        if (!ok(A, B, CX, CY)) continue;
        const s = score(A, B, CX, CY, si);
        if (s.fit > best.fit) best = { ...s, A, B, CX, CY, si };
      }
  }
  const found = best.fit >= 0;                   // a turned head can leave no plausible fit: fall back to a stock pair
  if (!found) best = { ...GL_DEFAULT, fit: 0, ev: 0 };
  for (const h of found ? [0.025, 0.0125] : []) {              // refine around the best grid point
    const b0 = best;
    for (const dA of [-h, 0, h]) for (const dB of [-h, 0, h]) for (const dX of [-h, 0, h]) for (const dY of [-h, 0, h]) {
      const A = b0.A + dA, B = b0.B + dB, CX = b0.CX + dX, CY = b0.CY + dY;
      if (!ok(A, B, CX, CY)) continue;
      const s = score(A, B, CX, CY, b0.si);
      if (s.fit > best.fit) best = { ...s, A, B, CX, CY, si: b0.si };
    }
  }
  // shape in crop-normalised coordinates, for a given size factor
  const shape = (scale, useDefault) => {
    const q = useDefault ? GL_DEFAULT : best, n = GL_N[q.si], N = 72, yb = -0.3;
    const xin = (1 - Math.abs(yb) ** n) ** (1 / n);
    const lenses = [], inner = [], outer = [];
    for (let e = 0; e < 2; e++) {
      const E = eyes[e], o = e ? 1 : -1, a = q.A * E.ew * scale, b = q.B * ewm * scale;
      const cx = E.c[0] + o * q.CX * E.ew * X[0] + q.CY * ewm * Y[0], cy = E.c[1] + o * q.CX * E.ew * X[1] + q.CY * ewm * Y[1];
      const at = (lx, ly) => [(cx + o * a * lx * X[0] + b * ly * Y[0]) / gw, (cy + o * a * lx * X[1] + b * ly * Y[1]) / gh];
      const poly = [];
      for (let i = 0; i < N; i++) {
        const t = (i / N) * 2 * Math.PI, cs = Math.cos(t), sn = Math.sin(t);
        poly.push(at(Math.sign(cs) * Math.abs(cs) ** (2 / n), Math.sign(sn) * Math.abs(sn) ** (2 / n)));
      }
      lenses.push(poly); inner.push(at(-xin, yb)); outer.push(at(xin, yb));
    }
    const lift = (0.1 * ewm) / gw;
    const mid = [(inner[0][0] + inner[1][0]) / 2 - lift * Y[0], (inner[0][1] + inner[1][1]) / 2 - lift * Y[1]];
    return { lenses, bridge: [inner[0], mid, inner[1]], arms: [[outer[0], pts[127]], [outer[1], pts[356]]] };
  };
  return { ev: best.ev, fit: best.fit, best, shape };
}

// ---- cached, settings-independent fields ----------------------------------------------------
function prep(an) {
  if (an._prep) return an._prep;
  const { fields, fw, fh } = an;
  const b = f => blur(f, fw, fh, 1.0);
  let c;
  if (an.kind === 'pet') c = { mask: b(an.mask) };
  else {
    c = { hair: b(fields[HAIR]), face: b(fields[FACE]), other: b(fields[OTHER]) };
    const body = new Float32Array(fw * fh);
    for (let i = 0; i < body.length; i++) body[i] = fields[BODY][i] + fields[CLOTHES][i];
    c.body = b(body);
  }
  // "darker than its surroundings" field for tracing photo detail
  let faceW = 0.3;
  if (an.pts) faceW = Math.max(0.1, dist(an.pts[234], an.pts[454]));
  else if (an.pet) faceW = Math.min(0.6, Math.max(0.1, an.pet.eyes.length === 2 ? 2 * dist(an.pet.eyes[0].p, an.pet.eyes[1].p) : 0.4 * an.pet.size));
  const small = blur(an.gray, an.gw, an.gh, 0.9);
  const large = blur(an.gray, an.gw, an.gh, Math.max(3, faceW * an.gw * 0.11));
  const dog = new Float32Array(small.length);
  for (let i = 0; i < dog.length; i++) dog[i] = (large[i] - small[i]) / (large[i] + 0.12);
  c.dog = dog;
  c.glasses = an.pts ? fitGlasses(an, small) : null;
  an._prep = c;
  return c;
}

// ---- the build ------------------------------------------------------------------------------
// Returns { outline, details, hair (polygons in mm), toU(x,y), stats, mesh?, warnings }
export function build(an, p, wantMesh = true) {
  scope = [];
  try {
    return run(an, p, wantMesh);
  } finally {
    for (const o of scope) { try { o.delete(); } catch (e) { /* already freed */ } }
    scope = null;
  }
}

function run(an, p, wantMesh) {
  if (an.kind === 'word') return runWord(an, p, wantMesh);
  const c = prep(an);
  const { fw, fh } = an;
  const warnings = [];
  const sx = p.mirror ? -1 : 1;

  const pet = an.kind === 'pet';
  let head;
  if (pet) head = c.mask;
  else {
    head = new Float32Array(fw * fh);
    for (let i = 0; i < head.length; i++) {
      let v = an.hasFace ? c.hair[i] + c.face[i] : c.hair[i] + c.face[i] + c.body[i] + c.other[i];
      if (an.hasFace && p.hats) v += c.other[i];
      if (an.hasFace && p.neck) v += c.body[i];
      head[i] = v;
    }
  }
  const headLoops = contours(head, fw, fh, p.outlineT);
  const hairLoops = pet ? [] : contours(c.hair, fw, fh, p.hairT);
  let _h05 = null;
  const hairLoops05 = () => _h05 || (_h05 = contours(c.hair, fw, fh, 0.5));

  const silhouette = (map, smooth) => {
    let s = fromLoops(headLoops, map);
    if (an.hasFace && !p.neck) {
      // cut neck skin below the jaw line, but keep hair that hangs past it
      const faceH = dist(an.pts[10], an.pts[152]);
      const m = 0.02 * faceH;
      const arc = JAW.map(i => [an.pts[i][0], an.pts[i][1] + m]);
      const yL = arc[arc.length - 1][1], yR = arc[0][1];
      const below = evenOdd([[...arc, [-5, yL], [-5, 6], [6, 6], [6, yR]].map(map)]);
      const hair = fromLoops(p.hairT <= 0.5 ? hairLoops : hairLoops05(), map);
      s = sub(s, sub(below, hair));
      s = un(s, evenOdd([OVAL.map(i => map(an.pts[i]))]));
    } else if (pet && an.pet.head) {
      // head only: what lies inside a circle around the face, plus anything small that pokes out of
      // it (ears, tufts). The body is the one large piece outside, and is left behind.
      const { c: hc, r } = an.pet.head, ring = [];
      for (let i = 0; i < 72; i++) { const a = (i / 72) * 2 * Math.PI; ring.push(map([hc[0] + r * Math.cos(a), hc[1] + r * Math.sin(a)])); }
      const circ = evenOdd([ring]), core = inter(s, circ);
      if (!core.isEmpty()) {
        const eps = 0.012 * dist(map(hc), map([hc[0] + r, hc[1]])), lim = 0.3 * core.area();
        // a piece that runs on to the edge of the picture carries on beyond it: that is body, not an ear
        const sn = an.pet.seen, c0 = map([sn.x0, sn.y0]), c1 = map([sn.x1, sn.y1]), edge = 0.02 * dist(map([0, 0]), map([1, 0]));
        const lo = [Math.min(c0[0], c1[0]) + edge, Math.min(c0[1], c1[1]) + edge], hi = [Math.max(c0[0], c1[0]) - edge, Math.max(c0[1], c1[1]) - edge];
        const inside = q => { const bb = q.bounds(); return bb.min[0] > lo[0] && bb.min[1] > lo[1] && bb.max[0] < hi[0] && bb.max[1] < hi[1]; };
        const extra = sub(s, circ).decompose().map(k).filter(q => q.area() < lim && inside(q)).map(q => inter(off(q, eps), s));
        s = unionAll([core, ...extra]);
      }
    }
    s = largestOuter(s);
    if (smooth > 0.01) s = off(off(off(s, smooth), -2 * smooth), smooth);
    return simp(largestOuter(s), 0.03);
  };
  const mk = (K, cx, cy) => ([ux, uy]) => [sx * (ux - cx) * K, -(uy - cy) * K];

  // pass 1: find the scale; pass 2: smooth in real millimetres, then centre and trim the size
  const s0 = silhouette(mk(100, 0.5, 0.5), 0);
  if (s0.isEmpty()) return { empty: true, warnings: ['Nothing was recognised in this photo. Try another photo or lower the outline threshold.'] };
  const b0 = s0.bounds();
  const K1 = (p.size / Math.max(b0.max[0] - b0.min[0], b0.max[1] - b0.min[1])) * 100;
  const s1 = silhouette(mk(K1, 0.5, 0.5), p.smooth);
  if (s1.isEmpty()) return { empty: true, warnings: ['The outline vanished after smoothing. Lower "Outline smoothing".'] };
  const b1 = s1.bounds();
  const bx = (b1.min[0] + b1.max[0]) / 2, by = (b1.min[1] + b1.max[1]) / 2;
  const f = p.size / Math.max(b1.max[0] - b1.min[0], b1.max[1] - b1.min[1]);
  const K = K1 * f, cxu = 0.5 + (sx * bx) / K1, cyu = 0.5 - by / K1;
  const map = mk(K, cxu, cyu);
  const S = k(k(s1.translate(-bx, -by)).scale(f));
  const toU = (x, y) => [cxu + (sx * x) / K, cyu - y / K];
  const P = i => map(an.pts[i]);
  const w = p.line;

  const parts = [];
  let hairShape = empty(), faceRegion = S;

  // ---- hair + hairline ----
  if (!pet) {
    let hair = inter(fromLoops(hairLoops, map), S);
    hair = dropSmall(close(open(hair, 0.6), 0.6), 8);
    hairShape = hair;
    faceRegion = open(sub(S, hair), 1.2);
    if (p.hairOn && !hair.isEmpty() && !faceRegion.isEmpty()) {
      const band = inter(inter(off(hair, w / 2), off(faceRegion, w / 2)), S);
      parts.push(dropSmall(band, w * 5));
    }
  }

  // ---- glasses ----
  let glassesShape = null;
  const gl = c.glasses;
  const glassesInfo = gl ? { ev: gl.ev, shown: false } : null;
  if (an.hasFace && gl && p.glasses !== 'off' && (p.glasses === 'on' || gl.ev >= p.glassesT)) {
    const g = gl.shape(p.glassesScale, p.glasses === 'on' && gl.ev < 0.3);
    const lens = g.lenses.map(l => evenOdd([l.map(map)]));
    const bits = lens.map(l => sub(off(l, w / 2), off(l, -w / 2)));
    bits.push(stroke(chaikin(g.bridge.map(map), 2), w));
    const clear = sub(off(faceRegion, w / 2), unionAll(lens));
    for (const arm of g.arms) bits.push(inter(stroke(arm.map(map), w), clear));
    glassesShape = unionAll(bits);
    glassesInfo.shown = true;
  }

  // ---- landmark features ----
  let featureZone = empty();
  const featStart = parts.length;
  if (an.hasFace) {
    const fs = p.featScale;
    const eyes = [[R_UP, R_LO, R_IRIS], [L_UP, L_LO, L_IRIS]];
    const zone = [];
    for (const [UP, LO, IR] of eyes) {
      const poly = scaleAbout([...UP.map(P), ...LO.slice(1, -1).reverse().map(P)], fs);
      const eye = evenOdd([poly]);
      zone.push(off(eye, 2.2));
      if (!p.eyesOn) continue;
      const eb = eye.bounds(), eh = eb.max[1] - eb.min[1];
      if (p.eyeStyle === 'solid') {
        parts.push(off(eye, Math.max(0.25, (1.9 - eh) / 2)));
      } else if (p.eyeStyle === 'outline') {
        parts.push(sub(off(eye, w), eye));
        const ic = P(IR[0]);
        const ir = Math.max(0.7, 0.55 * fs * (IR.slice(1).reduce((a, i) => a + dist(P(i), ic), 0) / 4));
        parts.push(inter(stroke([ic], 2 * ir), off(eye, 0.2)));
      } else {
        parts.push(stroke(chaikin(scaleAbout(UP.map(P), fs), 2), w));
      }
    }
    for (const [UP, LO] of [[R_BROW_UP, R_BROW_LO], [L_BROW_UP, L_BROW_LO]]) {
      const mid = scaleAbout(UP.map((u, i) => { const a = P(u), b = P(LO[i]); return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; }), fs);
      const br = stroke(chaikin(mid, 2), w);
      zone.push(off(br, 1.2));
      if (p.browsOn) parts.push(br);
    }
    {
      let idx = NOSE_WINGS;
      if (p.noseStyle === 'base') idx = NOSE_BASE;
      else if (p.noseStyle === 'side') {
        // tip nearer the image-right wing = nose points right = draw the bridge on that side
        const tip = an.pts[4][0], mid = (an.pts[129][0] + an.pts[358][0]) / 2;
        idx = tip > mid ? NOSE_SIDE_L : NOSE_SIDE_R;
      }
      let nose;
      if (p.noseStyle === 'nostrils') {
        // two short ovals; scaled together about the nose centre so Feature size spreads them too
        const flat = scaleAbout(NOSTRILS.flat().map(P), fs);
        nose = unionAll([0, 1].map(s => {
          const [a, b, c2] = flat.slice(3 * s, 3 * s + 3);
          const pts = [[b[0] + 0.25 * (a[0] - b[0]), b[1] + 0.25 * (a[1] - b[1])], b, c2];
          const len = dist(pts[0], b) + dist(b, c2);
          return stroke(chaikin(pts, 2), Math.min(2.8, Math.max(1.3 * w, 0.62 * len)));
        }));
      } else nose = stroke(chaikin(scaleAbout(idx.map(P), fs), 2), w);
      zone.push(off(nose, 1.5));
      if (p.noseOn) parts.push(nose);
    }
    {
      const outer = scaleAbout([...LIP_UP_OUT.map(P), ...LIP_LO_OUT.slice(1, -1).reverse().map(P)], fs);
      const outerCS = evenOdd([outer]);
      zone.push(off(outerCS, 1.8));
      if (p.mouthOn) {
        const gap = dist(P(13), P(14)) / Math.max(1e-6, dist(P(78), P(308)));
        const inner = evenOdd([scaleAbout([...LIP_UP_IN.map(P), ...LIP_LO_IN.slice(1, -1).reverse().map(P)], fs)]);
        const lipLine = () => {
          if (gap > 0.12) return sub(off(inner, w / 2), off(inner, -w / 2));   // open mouth: draw the opening
          const mid = LIP_UP_IN.map((u, i) => { const a = P(u), b = P(LIP_LO_IN[i]); return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; });
          return stroke(chaikin(scaleAbout(mid, fs), 2), w);
        };
        if (p.mouthStyle === 'solid') parts.push(outerCS);
        else if (p.mouthStyle === 'lips') { parts.push(sub(off(outerCS, w / 2), off(outerCS, -w / 2))); parts.push(lipLine()); }
        else parts.push(lipLine());
      }
    }
    featureZone = unionAll(zone);
  } else if (pet && (an.pet.eyes.length || an.pet.nose)) {
    // ---- pet features: drawn at the dots the user tapped (up to two eyes, a nose) ----
    // A dot carries the size measured in the photo (r, 0 when nothing clear was under the tap).
    const q = an.pet, fs = p.featScale, zone = [];
    const mmPer = dist(map([0, 0]), map([1, 0]));           // mm per crop width
    const E = q.eyes.map(e => map(e.p)), Nn = q.nose ? map(q.nose.p) : null;
    const two = E.length === 2;
    const d = two ? Math.max(1e-3, dist(E[0], E[1])) : 0;   // mm between the eyes
    const body = q.size * mmPer;                            // mm, square root of the pet's area
    // "down the face": from between the eyes to the nose; without a nose, square to the eye line
    let dn = [0, -1];
    if (two) {
      const mid = [(E[0][0] + E[1][0]) / 2, (E[0][1] + E[1][1]) / 2];
      const sq = [(E[1][1] - E[0][1]) / d, -(E[1][0] - E[0][0]) / d];
      dn = sq[1] > 0 ? [-sq[0], -sq[1]] : sq;
      if (Nn) { const v = [Nn[0] - mid[0], Nn[1] - mid[1]], L = Math.hypot(v[0], v[1]); if (L > 0.15 * d) dn = [v[0] / L, v[1] / L]; }
    }
    const rt = [-dn[1], dn[0]];
    const at = (o, x, y) => [o[0] + x * rt[0] + y * dn[0], o[1] + x * rt[1] + y * dn[1]];
    // both eyes are cut the same size: the mean of the ones that could be measured
    const seen = q.eyes.filter(e => e.r), eyeR = seen.length ? seen.reduce((t, e) => t + e.r, 0) / seen.length * mmPer : 0;
    q.eyes.forEach((eye, i) => {
      const e = E[i];
      // kept in proportion to the face: a tap can catch just a highlight, or a whole dark patch
      const stock = two ? 0.1 * d : 0.028 * body, lo = two ? 0.07 * d : 0.015 * body, hi = two ? 0.16 * d : 0.06 * body;
      const er = Math.max(1.0, Math.min(hi, Math.max(lo, eyeR || stock)) * fs);
      const disc = stroke([e], 2 * er);
      zone.push(off(disc, 2.2));
      if (!p.eyesOn) return;
      if (p.eyeStyle === 'solid') parts.push(disc);
      else if (p.eyeStyle === 'outline') {
        const R = Math.max(er * 1.2, 1.4 + w / 2);
        parts.push(sub(stroke([e], 2 * R + w), stroke([e], Math.max(0.2, 2 * R - w))));
        parts.push(stroke([e], Math.max(1.4, er)));
      } else {
        const arc = [];
        for (let k = 0; k <= 12; k++) { const t = (k / 12) * Math.PI; arc.push(at(e, 1.25 * er * Math.cos(t), 0.7 * er * Math.sin(t))); }
        parts.push(stroke(arc, w));
      }
    });
    if (Nn) {
      const stock = two ? 0.3 * d : 0.07 * body, lo = two ? 0.18 * d : 0.03 * body, hi = two ? 0.6 * d : 0.16 * body;
      const nw = Math.max(2.6, Math.min(hi, Math.max(lo, q.nose.r ? 2.3 * q.nose.r * mmPer : stock)) * fs), nh = 0.74 * nw;
      const tri = evenOdd([[at(Nn, -nw / 2, -nh / 2), at(Nn, nw / 2, -nh / 2), at(Nn, 0, nh / 2)]]);
      const nose = off(off(tri, -0.15 * nw), 0.19 * nw);
      zone.push(off(nose, 1.5));
      if (p.noseOn) parts.push(nose);
      // mouth: a line down from the nose, then a curl out to each side
      const B = at(Nn, 0, 0.42 * nh), pl = Math.max(1.2, 0.55 * nh), Pm = at(B, 0, pl), mr = Math.max(1.6, 0.42 * nw);
      const bits = [stroke([B, Pm], w)];
      for (const side of [-1, 1]) {
        const curl = [];
        for (let k = 0; k <= 14; k++) { const t = (k / 14) * 0.8 * Math.PI; curl.push(at(Pm, side * mr * (1 - Math.cos(t)), 0.85 * mr * Math.sin(t))); }
        bits.push(stroke(curl, w));
      }
      const mouth = unionAll(bits);
      zone.push(off(mouth, 1.5));
      if (p.mouthOn) parts.push(mouth);
    }
    featureZone = unionAll(zone);
  }
  if (glassesShape) {
    // keep eyes and brows from fusing with the rims: cut them back where a rim crosses
    let feat = unionAll(parts.splice(featStart));
    if (!feat.isEmpty()) feat = dropSmall(sub(feat, off(glassesShape, 0.7)), 1.2);
    parts.push(feat, glassesShape);
  }

  // ---- traced photo detail (threshold) ----
  if (p.trace !== 'off') {
    let region;
    if (p.trace === 'features' && (an.hasFace || (pet && !featureZone.isEmpty()))) region = featureZone;
    else region = off(an.hasFace ? faceRegion : S, -(p.wall * 0 + 2.0));
    let tr = fromLoops(contours(c.dog, an.gw, an.gh, p.traceT), map, 0.03);
    tr = inter(tr, region);
    tr = off(off(tr, -0.2), 0.35);
    parts.push(dropSmall(tr, 1.2));
  }

  let D = inter(unionAll(parts), S);
  if (!D.isEmpty()) D = simp(close(D, 0.3), 0.03);
  return solidify(S, D, hairShape, toU, warnings, glassesInfo, p, wantMesh);
}

// ---- words ----------------------------------------------------------------------------------
// Nearest points of two closed polygons (vertex against edge, both ways).
function nearest(A, B) {
  let best = { d: Infinity, a: A[0], b: B[0] };
  const scan = (P, Q, flip) => {
    for (const [px, py] of P) {
      for (let i = 0, n = Q.length; i < n; i++) {
        const [x1, y1] = Q[i], [x2, y2] = Q[(i + 1) % n], dx = x2 - x1, dy = y2 - y1, L = dx * dx + dy * dy;
        let t = L > 0 ? ((px - x1) * dx + (py - y1) * dy) / L : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = x1 + t * dx, qy = y1 + t * dy, d = Math.hypot(px - qx, py - qy);
        if (d < best.d) best = flip ? { d, a: [qx, qy], b: [px, py] } : { d, a: [px, py], b: [qx, qy] };
      }
    }
  };
  scan(A, B, false); scan(B, A, true);
  return best;
}

// Separate pieces -> one shape. Largest piece first, then always the piece nearest to what is
// already joined. Each pair is joined across its shortest gap by a bar of the given width, plus
// the whole strip of dough that lies between the two (two lines of text join along their length,
// not by one thin neck).
function joinPieces(s, width, fill) {
  const parts = s.decompose().map(k).sort((a, b) => b.area() - a.area());
  if (parts.length <= 1) return s;
  if (parts.length > 80) return fill(close(s, 6));         // a noisy picture, not lettering
  const slim = parts.map(c => simp(c, 0.2));
  const ring = slim.map(c => { let best = null, A = 0; for (const q of c.toPolygons()) { const a = Math.abs(polyArea(q)); if (a > A) { A = a; best = q; } } return best; });
  const joined = [0], rest = parts.map((_, i) => i).slice(1).filter(i => ring[i]), add = [], memo = new Map();
  const gap = (i, j) => { const key = i * 1000 + j; if (!memo.has(key)) memo.set(key, nearest(ring[i], ring[j])); return memo.get(key); };
  const webs = parts.length <= 30;
  while (rest.length) {
    let pick = null;
    for (const r of rest) for (const j of joined) { const g = gap(j, r); if (!pick || g.d < pick.g.d) pick = { r, j, g }; }
    add.push(stroke([pick.g.a, pick.g.b], width));
    if (webs) {
      // what closing the pair fills, less what closing each one alone fills: only the strip between them
      // (reaching a little further than the shortest gap, since the facing edges are bumpy)
      const A = slim[pick.j], B = slim[pick.r], bb = B.bounds(), ba = A.bounds();
      const small = Math.min(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], ba.max[0] - ba.min[0], ba.max[1] - ba.min[1]);
      const r = pick.g.d / 2 + 1.5 + Math.min(12, 0.25 * small);
      const strip = dropSmall(off(sub(close(un(A, B), r), un(close(A, r), close(B, r))), -0.4), 3);
      if (!strip.isEmpty()) add.push(off(strip, 0.9));
    }
    joined.push(pick.r);
    rest.splice(rest.indexOf(pick.r), 1);
  }
  return fill(unionAll([...parts, ...add]));
}

// an.loops is the lettering, as closed loops in 0..1 units of a square. The cookie is a shape
// around the lettering (hugging it, a rounded box or an oval) and the letters are the ridges.
function runWord(an, p, wantMesh) {
  const warnings = [];
  const none = () => ({ empty: true, warnings: [an.from === 'text' ? 'Type a word to make its cutter.'
    : 'No writing was found in this picture. Move "Ink threshold", or set whether the writing is dark or light.'] });
  if (!an.loops.length) return none();
  const sx = p.mirror ? -1 : 1, m = p.wordMargin, wt = p.wordWeight, oval = p.wordShape === 'oval';
  const mk = K => ([ux, uy]) => [sx * (ux - 0.5) * K, -(uy - 0.5) * K];
  const t0 = fromLoops(an.loops, mk(100), 0.01);
  if (t0.isEmpty()) return none();
  const b0 = t0.bounds(), d0 = Math.max(b0.max[0] - b0.min[0], b0.max[1] - b0.min[1]);
  // how wide the lettering may be, so that with its margin the cookie comes out at the size asked for
  const span = Math.max(8, (oval ? (p.size - 2 * m) / Math.SQRT2 : p.size - 2 * m) - 2 * wt);
  const K1 = (span / d0) * 100;
  let T = fromLoops(an.loops, mk(K1), 0.02);
  if (an.from === 'image') T = dropSmall(T, 0.003 * T.area());          // dust and specks
  if (Math.abs(wt) > 1e-6) T = off(T, wt);
  if (T.isEmpty()) return { empty: true, warnings: ['The letters are too thin at this size and vanished. Raise "Letter weight".'] };

  const tb = T.bounds(), tw = tb.max[0] - tb.min[0], th = tb.max[1] - tb.min[1];
  const tcx = (tb.min[0] + tb.max[0]) / 2, tcy = (tb.min[1] + tb.max[1]) / 2;
  // without the holes; offsets can leave slivers of no area behind, which are not pieces
  const fill = cs => dropSmall(unionAll(cs.toPolygons().map(q => evenOdd([q]))), 0.5);
  const count = cs => (cs.isEmpty() ? 0 : cs.decompose().map(k).length);
  let s;
  if (p.wordShape === 'box') {
    const W = tw + 2 * m, H = th + 2 * m, r = Math.min(0.25 * Math.min(W, H), 8, 2.4 * m);
    const rect = evenOdd([[[tcx - W / 2, tcy - H / 2], [tcx + W / 2, tcy - H / 2], [tcx + W / 2, tcy + H / 2], [tcx - W / 2, tcy + H / 2]]]);
    s = off(off(rect, -r), r);
  } else if (oval) {
    const a = (Math.SQRT2 * tw) / 2 + m, b = (Math.SQRT2 * th) / 2 + m, ring = [];
    for (let i = 0; i < 120; i++) { const t = (i / 120) * 2 * Math.PI; ring.push([tcx + a * Math.cos(t), tcy + b * Math.sin(t)]); }
    s = evenOdd([ring]);
  } else {
    // follow the letters at the margin; lines, far-apart letters and dots that are still separate
    // are then joined by the shortest bridges, so it is one cookie
    s = joinPieces(fill(off(T, m)), Math.max(5, Math.min(2 * m + 2, 12)), fill);
    const sm = p.smooth;
    if (sm > 0.01) {
      const closed = fill(close(s, sm)), opened = off(off(closed, -sm), sm);
      // rounding off must not shave the cookie back into a letter (thin tails), nor split it
      const safe = fill(un(opened, off(T, Math.min(m, 1.2))));
      s = count(safe) === 1 ? safe : closed;
    }
  }
  s = simp(s, 0.03);
  if (s.isEmpty()) return none();
  const b1 = s.bounds(), bx = (b1.min[0] + b1.max[0]) / 2, by = (b1.min[1] + b1.max[1]) / 2;
  const f = p.size / Math.max(b1.max[0] - b1.min[0], b1.max[1] - b1.min[1]);
  const K = K1 * f, cxu = 0.5 + (sx * bx) / K1, cyu = 0.5 - by / K1;
  const S = k(k(s.translate(-bx, -by)).scale(f));
  const L = k(k(T.translate(-bx, -by)).scale(f));
  const toU = (x, y) => [cxu + (sx * x) / K, cyu - y / K];

  let D = empty();
  if (p.wordStyle === 'solid') D = L;
  else if (p.wordStyle === 'outline') D = sub(off(L, p.line / 2), off(L, -p.line / 2));
  D = inter(D, S);
  if (!D.isEmpty()) D = simp(close(D, 0.3), 0.03);
  if (wantMesh && p.wordStyle === 'solid' && !L.isEmpty() && open(L, 0.3).area() < 0.85 * L.area()) {
    warnings.push('Some strokes are thinner than 0.6 mm and may not print. Raise "Letter weight" or the size, or pick a bolder font.');
  }
  return solidify(S, D, empty(), toU, warnings, null, p, wantMesh);
}

// ---- shapes -> preview polygons and the printable solid ---------------------------------------
function solidify(S, D, hairShape, toU, warnings, glassesInfo, p, wantMesh) {
  const sb = S.bounds();
  const out = {
    outline: S.toPolygons(), details: D.toPolygons(), hair: hairShape.toPolygons(),
    toU, warnings, glasses: glassesInfo,
    stats: { w: sb.max[0] - sb.min[0], h: sb.max[1] - sb.min[1] },
  };
  if (!wantMesh) return out;

  // ---- solid ----
  const tb = p.plate, H = p.depth;
  const setback = Math.max(0, p.dough - p.imprint);
  const ridge = Math.min(H, Math.max(1, H - setback));
  if (p.imprint > p.dough) warnings.push('Imprint is deeper than the dough: the details will cut right through.');
  if (H < p.dough + 2) warnings.push('Cutter depth is close to the dough thickness: the back plate may squash the cookie.');
  const edge = Math.min(p.edge, p.wall);
  const tip = Math.min(3, H * 0.3);
  const plate2 = off(S, p.wall + p.flange);
  let plate = plate2;
  let holes = 0;
  // file name on the back: placed first, so the push-out holes keep clear of it
  let label = null, labelDepth = 0;
  const labelText = String(p.labelText || '').trim();
  if (p.label && labelText) {
    labelDepth = Math.min(0.6, tb - 0.8);
    if (labelDepth < 0.19) warnings.push('The back plate is too thin for the file name: make it 1 mm or thicker.');
    else {
      label = fitLabel(labelText, simp(off(plate2, -1.2), 0.15));
      if (!label) warnings.push('The file name does not fit on the back at this size, so it was left off.');
    }
  }
  if (p.holes) {
    const r = 3.5, pitch = 2 * r + 5.5;
    let allowed = sub(off(S, -(r + 1.6)), off(D, r + 1.0));
    if (label) allowed = sub(allowed, off(positive(label.boxes), r + 0.6));
    if (!allowed.isEmpty()) {
      const cand = [];
      for (let j = 0, y = sb.min[1]; y <= sb.max[1]; y += pitch * 0.866, j++) {
        for (let x = sb.min[0] + (j % 2 ? pitch / 2 : 0); x <= sb.max[0]; x += pitch) cand.push([x, y]);
      }
      const wn = allowed.windingNumber(cand);
      const circles = [];
      cand.forEach(([x, y], i) => {
        if (!wn[i]) return;
        const cpoly = [];
        for (let a = 0; a < 28; a++) cpoly.push([x + r * Math.cos((a / 28) * 2 * Math.PI), y + r * Math.sin((a / 28) * 2 * Math.PI)]);
        circles.push(cpoly);
      });
      holes = circles.length;
      if (holes) plate = sub(plate2, positive(circles));
    }
  }
  const solids = [k(plate.extrude(tb))];
  const thick = sub(off(S, p.wall), S);
  if (edge < p.wall - 1e-6) {
    solids.push(k(thick.extrude(tb + H - tip)));
    solids.push(k(sub(off(S, edge), S).extrude(tb + H)));
  } else {
    solids.push(k(thick.extrude(tb + H)));
  }
  if (!D.isEmpty()) solids.push(k(D.extrude(tb + ridge)));
  let solid = k(Manifold.union(solids));
  if (label) {
    const text = simp(evenOdd(labelPolys(label).map(l => l.map(([x, y]) => [x + label.cx, y + label.top]))), 0.02);
    if (!text.isEmpty()) solid = k(solid.subtract(k(k(text.extrude(labelDepth + 0.4)).translate([0, 0, -0.4]))));
  }
  const mesh = solid.getMesh();
  const np = mesh.numProp;
  let positions;
  if (np === 3) positions = Float32Array.from(mesh.vertProperties);
  else {
    const nv = mesh.vertProperties.length / np;
    positions = new Float32Array(nv * 3);
    for (let i = 0; i < nv; i++) for (let j = 0; j < 3; j++) positions[3 * i + j] = mesh.vertProperties[np * i + j];
  }
  const bb = solid.boundingBox();
  out.mesh = { positions, indices: Uint32Array.from(mesh.triVerts) };
  Object.assign(out.stats, {
    fullW: bb.max[0] - bb.min[0], fullH: bb.max[1] - bb.min[1], height: bb.max[2] - bb.min[2],
    volume: solid.volume(), tris: mesh.triVerts.length / 3, ridge, setback, holes, label: label ? { lines: label.lines, capH: label.capH, depth: labelDepth } : null, pieces: solid.decompose().map(k).length,
  });
  return out;
}
