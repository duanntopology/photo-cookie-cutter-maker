// Photo analysis, all in the browser: face landmarks + hair/skin segmentation (MediaPipe).
// Nothing is uploaded. Output coordinates are normalised to the square crop (0..1, y down).

import { FilesetResolver, FaceLandmarker, ImageSegmenter } from '../vendor/mediapipe/vision_bundle.mjs';

let models = null;

export async function loadModels() {
  if (models) return models;
  const base = new URL('..', import.meta.url);
  const fileset = await FilesetResolver.forVisionTasks(new URL('vendor/mediapipe/wasm', base).href);
  const face = await FaceLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: new URL('models/face_landmarker.task', base).href, delegate: 'CPU' },
    runningMode: 'IMAGE', numFaces: 4,
  });
  const seg = await ImageSegmenter.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: new URL('models/selfie_multiclass_256x256.tflite', base).href, delegate: 'CPU' },
    runningMode: 'IMAGE', outputCategoryMask: false, outputConfidenceMasks: true,
  });
  models = { face, seg };
  return models;
}

// Segmentation classes of selfie_multiclass_256x256
export const CLS = { bg: 0, hair: 1, body: 2, face: 3, clothes: 4, other: 5 };

const CROP = 640;      // crop canvas side, px (display + tracing)
const TRACE = 448;     // grey field side for photo-detail tracing

// Find faces once per photo. Returns [{pts:[[x,y]..] in source px, box:{x,y,w,h}}], biggest first.
export async function findFaces(source) {
  const m = await loadModels();
  const res = m.face.detect(source);
  const W = source.width, H = source.height;
  const faces = (res.faceLandmarks || []).map(lm => {
    const pts = lm.map(p => [p.x * W, p.y * H]);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    return { pts, box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } };
  });
  faces.sort((a, b) => b.box.w * b.box.h - a.box.w * a.box.h);
  return faces;
}

// Crop around one face (or the whole photo when there is none), segment it, and return the
// fields the cutter engine needs.
export async function analyze(source, face, framing) {
  const m = await loadModels();
  const W = source.width, H = source.height;
  let cx, cy, side;
  if (face) {
    const b = face.box, s = Math.max(b.w, b.h);
    cx = b.x + b.w / 2; cy = b.y + b.h / 2 - 0.12 * s; side = s * framing;
  } else {
    cx = W / 2; cy = H / 2; side = Math.max(W, H);
  }
  const crop = document.createElement('canvas');
  crop.width = crop.height = CROP;
  const g = crop.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#808080';
  g.fillRect(0, 0, CROP, CROP);
  g.imageSmoothingQuality = 'high';
  g.drawImage(source, cx - side / 2, cy - side / 2, side, side, 0, 0, CROP, CROP);
  // same crop without the grey padding, for display
  const view = document.createElement('canvas');
  view.width = view.height = CROP;
  const vg = view.getContext('2d');
  vg.imageSmoothingQuality = 'high';
  vg.drawImage(source, cx - side / 2, cy - side / 2, side, side, 0, 0, CROP, CROP);

  const res = m.seg.segment(crop);
  const masks = res.confidenceMasks;
  const fw = masks[0].width, fh = masks[0].height;
  const fields = masks.map(mk => Float32Array.from(mk.getAsFloat32Array()));
  res.close?.();

  // grey field for tracing dark detail
  const t = document.createElement('canvas');
  t.width = t.height = TRACE;
  const tg = t.getContext('2d', { willReadFrequently: true });
  tg.imageSmoothingQuality = 'high';
  tg.drawImage(crop, 0, 0, TRACE, TRACE);
  const d = tg.getImageData(0, 0, TRACE, TRACE).data;
  const gray = new Float32Array(TRACE * TRACE);
  for (let i = 0; i < gray.length; i++) gray[i] = (0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2]) / 255;

  const pts = face ? face.pts.map(([x, y]) => [(x - (cx - side / 2)) / side, (y - (cy - side / 2)) / side]) : null;
  return { crop, view, fields, fw, fh, gray, gw: TRACE, gh: TRACE, pts, hasFace: !!face };
}
