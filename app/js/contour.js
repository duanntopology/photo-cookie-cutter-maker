// Raster helpers: separable Gaussian blur and marching squares.
// Fields are Float32Array(w*h), row-major. Contours come back in normalised 0..1 coordinates.

export function blur(src, w, h, sigma) {
  if (sigma <= 0.01) return Float32Array.from(src);
  const r = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float32Array(2 * r + 1);
  let sum = 0;
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); sum += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let a = 0;
      for (let i = -r; i <= r; i++) {
        const xx = x + i < 0 ? 0 : x + i >= w ? w - 1 : x + i;
        a += src[row + xx] * k[i + r];
      }
      tmp[row + x] = a;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let a = 0;
      for (let i = -r; i <= r; i++) {
        const yy = y + i < 0 ? 0 : y + i >= h ? h - 1 : y + i;
        a += tmp[yy * w + x] * k[i + r];
      }
      out[y * w + x] = a;
    }
  }
  return out;
}

// Closed iso-contours of field >= iso. Pixel centres sit at ((x+0.5)/w, (y+0.5)/h).
// The field is padded with a below-threshold border so every contour closes.
export function contours(field, w, h, iso) {
  const W = w + 2, H = h + 2;
  const f = new Float32Array(W * H).fill(iso - 1);
  for (let y = 0; y < h; y++) f.set(field.subarray(y * w, y * w + w), (y + 1) * W + 1);
  const next = new Map(), px = new Map();
  const hk = (x, y) => 2 * (y * W + x), vk = (x, y) => 2 * (y * W + x) + 1;
  const lerp = (a, b) => (iso - a) / (b - a);
  const add = (k1, k2) => next.set(k1, k2);
  for (let y = 0; y < H - 1; y++) {
    for (let x = 0; x < W - 1; x++) {
      const tl = f[y * W + x], tr = f[y * W + x + 1], bl = f[(y + 1) * W + x], br = f[(y + 1) * W + x + 1];
      const c = (tl >= iso ? 8 : 0) | (tr >= iso ? 4 : 0) | (br >= iso ? 2 : 0) | (bl >= iso ? 1 : 0);
      if (c === 0 || c === 15) continue;
      const T = hk(x, y), B = hk(x, y + 1), L = vk(x, y), R = vk(x + 1, y);
      if (!px.has(T) && (tl >= iso) !== (tr >= iso)) px.set(T, [x + lerp(tl, tr), y]);
      if (!px.has(B) && (bl >= iso) !== (br >= iso)) px.set(B, [x + lerp(bl, br), y + 1]);
      if (!px.has(L) && (tl >= iso) !== (bl >= iso)) px.set(L, [x, y + lerp(tl, bl)]);
      if (!px.has(R) && (tr >= iso) !== (br >= iso)) px.set(R, [x + 1, y + lerp(tr, br)]);
      switch (c) {
        case 1: add(L, B); break;
        case 2: add(B, R); break;
        case 3: add(L, R); break;
        case 4: add(R, T); break;
        case 6: add(B, T); break;
        case 7: add(L, T); break;
        case 8: add(T, L); break;
        case 9: add(T, B); break;
        case 11: add(T, R); break;
        case 12: add(R, L); break;
        case 13: add(R, B); break;
        case 14: add(B, L); break;
        case 5:
          if ((tl + tr + bl + br) / 4 >= iso) { add(L, T); add(R, B); } else { add(R, T); add(L, B); }
          break;
        case 10:
          if ((tl + tr + bl + br) / 4 >= iso) { add(T, R); add(B, L); } else { add(T, L); add(B, R); }
          break;
      }
    }
  }
  const loops = [];
  const seen = new Set();
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const loop = [];
    let k = start, guard = 0;
    while (k !== undefined && !seen.has(k) && guard++ < 1e6) {
      seen.add(k);
      const p = px.get(k);
      // padded index -> pixel centre -> normalised
      loop.push([(p[0] - 0.5) / w, (p[1] - 0.5) / h]);
      k = next.get(k);
    }
    if (k === start && loop.length >= 3) loops.push(loop);
  }
  return loops;
}

export function polyArea(p) {
  let a = 0;
  for (let i = 0, n = p.length; i < n; i++) {
    const q = p[(i + 1) % n];
    a += p[i][0] * q[1] - q[0] * p[i][1];
  }
  return a / 2;
}

// Chaikin corner cutting for an open or closed polyline.
export function chaikin(p, n = 2, closed = false) {
  let out = p;
  for (let it = 0; it < n; it++) {
    const q = [];
    const m = out.length;
    if (!closed) q.push(out[0]);
    for (let i = 0; i < (closed ? m : m - 1); i++) {
      const a = out[i], b = out[(i + 1) % m];
      q.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25]);
      q.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    if (!closed) q.push(out[m - 1]);
    out = q;
  }
  return out;
}
