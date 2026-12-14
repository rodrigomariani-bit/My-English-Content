// Detecção no aparelho (MediaPipe): rosto (478 pontos), corpo (33 pontos)
// e segmentação (cabelo, pele do corpo, pele do rosto, roupa, fundo).
// Nada sai do celular: modelos e runtime ficam junto do app.

const BASE = new URL('../', import.meta.url);
const url = p => new URL(p, BASE).href;
let visionP = null; const tasks = {};

function vision() {
  if (!visionP) {
    visionP = (async () => {
      const m = await import('../vendor/mediapipe/vision_bundle.mjs');
      const fs = await m.FilesetResolver.forVisionTasks(url('vendor/mediapipe/wasm'));
      return { m, fs };
    })();
    visionP.catch(() => { visionP = null; });
  }
  return visionP;
}

function task(name, make) {
  if (!tasks[name]) {
    tasks[name] = (async () => { const v = await vision(); return make(v.m, v.fs); })();
    tasks[name].catch(() => { delete tasks[name]; });
  }
  return tasks[name];
}

const faceTask = () => task('face', (m, fs) => m.FaceLandmarker.createFromOptions(fs, {
  baseOptions: { modelAssetPath: url('models/face_landmarker.task'), delegate: 'CPU' },
  runningMode: 'IMAGE', numFaces: 6,
  minFaceDetectionConfidence: 0.35, minFacePresenceConfidence: 0.35, minTrackingConfidence: 0.35,
}));
const poseTask = () => task('pose', (m, fs) => m.PoseLandmarker.createFromOptions(fs, {
  baseOptions: { modelAssetPath: url('models/pose_landmarker_full.task'), delegate: 'CPU' },
  runningMode: 'IMAGE', numPoses: 4, minPoseDetectionConfidence: 0.35, minPosePresenceConfidence: 0.35,
  outputSegmentationMasks: true,
}));
const segTask = () => task('seg', (m, fs) => m.ImageSegmenter.createFromOptions(fs, {
  baseOptions: { modelAssetPath: url('models/selfie_multiclass_256x256.tflite'), delegate: 'CPU' },
  runningMode: 'IMAGE', outputCategoryMask: false, outputConfidenceMasks: true,
}));

export function warmup(kind) {
  ({ face: faceTask, pose: poseTask, seg: segTask })[kind]?.().catch(() => {});
}

function scaled(src, max) {
  const s = Math.min(1, max / Math.max(src.width, src.height));
  if (s === 1) return { cv: src, s: 1 };
  const cv = document.createElement('canvas');
  cv.width = Math.round(src.width * s); cv.height = Math.round(src.height * s);
  const g = cv.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(src, 0, 0, cv.width, cv.height);
  return { cv, s };
}

function release(cv, src) { if (cv !== src) { cv.width = 0; cv.height = 0; } }

// Devolve rostos como Float32Array [x0,y0,x1,y1,...] em pixels da imagem.
// Com a pose, procura também (recortando a cabeça) o rosto de cada pessoa
// que ficou sem rosto na busca geral — rostos pequenos em fotos de corpo inteiro.
export async function detectFaces(src, pose, prior = null) {
  const fl = await faceTask();
  const W = src.width, H = src.height;
  const toPts = (lm, ox = 0, oy = 0, sw = W, sh = H) => {
    const a = new Float32Array(lm.length * 2);
    lm.forEach((p, i) => { a[i * 2] = ox + p.x * sw; a[i * 2 + 1] = oy + p.y * sh; });
    return a;
  };
  let faces = prior;
  if (!faces) { const { cv } = scaled(src, 1280); const res = fl.detect(cv); release(cv, src); faces = (res.faceLandmarks || []).map(lm => toPts(lm)); }
  faces = faces.slice();
  const center = f => { let x = 0, y = 0; const n = f.length / 2; for (let i = 0; i < f.length; i += 2) { x += f[i]; y += f[i + 1]; } return [x / n, y / n]; };
  for (const P of (pose && (pose.poses || [pose.pts])) || []) {
    const nose = P[0];
    if (!(nose && nose.v > 0.3)) continue;
    const sw = Math.hypot(P[11].x - P[12].x, P[11].y - P[12].y);
    const ew = Math.hypot(P[7].x - P[8].x, P[7].y - P[8].y);
    const size = Math.max(ew * 2.6, sw * 1.1, 64);
    if (faces.some(f => { const c = center(f); return Math.hypot(c[0] - nose.x, c[1] - nose.y) < size * 0.6; })) continue;
    const x0 = Math.max(0, nose.x - size), y0 = Math.max(0, nose.y - size);
    const x1 = Math.min(W, nose.x + size), y1 = Math.min(H, nose.y + size);
    const cw = x1 - x0, ch = y1 - y0;
    if (cw <= 16 || ch <= 16) continue;
    const k = Math.min(1, 768 / Math.max(cw, ch)) || 1;
    const c2 = document.createElement('canvas'); c2.width = Math.round(cw * k); c2.height = Math.round(ch * k);
    const g = c2.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(src, x0, y0, cw, ch, 0, 0, c2.width, c2.height);
    const res = fl.detect(c2); release(c2, null);
    for (const lm of res.faceLandmarks || []) {
      const f = toPts(lm, x0, y0, cw, ch); const c = center(f);
      if (!faces.some(o => { const d = center(o); return Math.hypot(c[0] - d[0], c[1] - d[1]) < size * 0.3; })) faces.push(f);
    }
  }
  return faces;
}

// Pose de até 4 pessoas: 33 pontos {x, y, v} em pixels cada, mais uma máscara
// pequena (0..255) por pessoa. `pts` é a pessoa principal (a maior).
export async function detectPose(src) {
  const pl = await poseTask();
  const { cv } = scaled(src, 1024);
  const res = pl.detect(cv);
  const W = src.width, H = src.height;
  const poses = (res.landmarks || []).map(lm => lm.map(p => ({ x: p.x * W, y: p.y * H, v: p.visibility ?? 1 })));
  let masks = [];
  try {
    masks = (res.segmentationMasks || []).map(m => {
      const f = m.getAsFloat32Array(), mw = m.width, mh = m.height;
      const k = Math.min(1, 384 / Math.max(mw, mh)), w = Math.max(1, Math.round(mw * k)), h = Math.max(1, Math.round(mh * k));
      const d = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) { const sy = Math.min(mh - 1, Math.floor((y + 0.5) / k)) * mw; for (let x = 0; x < w; x++) d[y * w + x] = Math.round(Math.min(1, Math.max(0, f[sy + Math.min(mw - 1, Math.floor((x + 0.5) / k))])) * 255); }
      return { w, h, d };
    });
  } catch (e) { masks = []; }
  try { res.segmentationMasks?.forEach(m => m.close?.()); res.close?.(); } catch (e) { /* já liberado */ }
  release(cv, src);
  if (!poses.length) return null;
  if (masks.length !== poses.length) masks = [];
  const size = P => { const v = P.filter(p => p.v > 0.3); if (v.length < 4) return 0; const xs = v.map(p => p.x), ys = v.map(p => p.y); return (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys)); };
  let main = 0; poses.forEach((P, i) => { if (size(P) > size(poses[main])) main = i; });
  return { pts: poses[main], poses, masks };
}

// Segmentação: máscaras 0..255 (pessoa, pele, cabelo) numa grade pequena.
export async function segment(src) {
  const sg = await segTask();
  const { cv } = scaled(src, 768);
  const res = sg.segment(cv);
  const masks = res.confidenceMasks || [];
  if (masks.length < 6) { res.close?.(); release(cv, src); return null; }
  const w = masks[0].width, h = masks[0].height, n = w * h;
  const get = i => masks[i].getAsFloat32Array();
  const bg = get(0), hair = get(1), body = get(2), face = get(3);
  const person = new Uint8Array(n), skin = new Uint8Array(n), hairM = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    person[i] = Math.round(Math.min(1, Math.max(0, 1 - bg[i])) * 255);
    skin[i] = Math.round(Math.min(1, body[i] + face[i]) * 255);
    hairM[i] = Math.round(Math.min(1, hair[i]) * 255);
  }
  try { masks.forEach(m => m.close?.()); res.close?.(); } catch (e) { /* já liberado */ }
  release(cv, src);
  return { w, h, person, skin, hair: hairM };
}
