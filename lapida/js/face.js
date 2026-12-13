// Pontos do rosto (malha de 478 pontos do MediaPipe) e máscaras desenhadas.

export const LM = {
  oval: [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109],
  lipsOuter: [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185],
  lipsInner: [78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 415, 310, 311, 312, 13, 82, 81, 80, 191],
  eyeA: [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246],
  eyeB: [362, 382, 381, 380, 374, 373, 390, 249, 263, 466, 388, 387, 386, 385, 384, 398],
  lowA: [33, 7, 163, 144, 145, 153, 154, 155, 133],
  lowB: [362, 382, 381, 380, 374, 373, 390, 249, 263],
  browA: [70, 63, 105, 66, 107, 55, 65, 52, 53, 46],
  browB: [300, 293, 334, 296, 336, 285, 295, 282, 283, 276],
  irisA: [468, 469, 470, 471, 472], irisB: [473, 474, 475, 476, 477],
  nostrils: [[64, 98, 97, 2, 326, 327, 294, 278, 344, 440, 275, 4, 45, 220, 115, 48]],
  jawA: [127, 234, 93, 132, 58, 172, 136, 150, 149, 176, 148],
  jawB: [356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377],
  chin: [152, 148, 176, 377, 400, 175, 199],
  noseSides: [129, 358, 98, 327, 64, 294, 48, 278, 49, 279],
};

export const pt = (f, i) => [f[i * 2], f[i * 2 + 1]];
export const pts = (f, idx) => idx.map(i => pt(f, i));
const mean = a => { let x = 0, y = 0; for (const p of a) { x += p[0]; y += p[1]; } return [x / a.length, y / a.length]; };
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function faceInfo(f) {
  const a = pt(f, 33), b = pt(f, 263);
  let ex = [b[0] - a[0], b[1] - a[1]]; const el = Math.hypot(...ex) || 1; ex = [ex[0] / el, ex[1] / el];
  const down = [-ex[1], ex[0]];
  const eyes = [LM.eyeA, LM.eyeB].map((idx, k) => {
    const poly = pts(f, idx); const c = mean(poly);
    const w = dist(pt(f, idx[0]), pt(f, idx[8]));
    return { poly, c, w, low: pts(f, k ? LM.lowB : LM.lowA) };
  });
  const irises = [LM.irisA, LM.irisB].map(idx => {
    const c = pt(f, idx[0]); let r = 0; for (let i = 1; i < 5; i++) r += dist(c, pt(f, idx[i])); return { c, r: r / 4 };
  });
  // associa cada íris ao olho mais próximo
  if (dist(irises[0].c, eyes[0].c) > dist(irises[0].c, eyes[1].c)) irises.reverse();
  eyes.forEach((e, k) => { e.iris = irises[k]; });
  const oval = pts(f, LM.oval);
  return {
    f, ex, down, eyes, oval, c: mean(oval),
    w: dist(pt(f, 234), pt(f, 454)), h: dist(pt(f, 10), pt(f, 152)),
    mouth: { c: mean(pts(f, LM.lipsInner)), w: dist(pt(f, 61), pt(f, 291)), outer: pts(f, LM.lipsOuter), inner: pts(f, LM.lipsInner) },
    brows: [pts(f, LM.browA), pts(f, LM.browB)],
    nose: { tip: pt(f, 4), w: dist(pt(f, 129), pt(f, 358)), c: mean([pt(f, 4), pt(f, 6), pt(f, 2)]) },
  };
}

// Canvas de máscara (branco = efeito). Escala reduzida para economizar memória.
export class MaskCanvas {
  constructor(W, H, scale = 0.5) {
    this.k = scale; this.cv = document.createElement('canvas');
    this.cv.width = Math.max(1, Math.round(W * scale)); this.cv.height = Math.max(1, Math.round(H * scale));
    this.g = this.cv.getContext('2d');
    this.clear();
  }
  clear() { const g = this.g; g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = '#000'; g.fillRect(0, 0, this.cv.width, this.cv.height); g.setTransform(this.k, 0, 0, this.k, 0, 0); }
  _path(p, smooth = true) {
    const g = this.g; g.beginPath();
    if (!smooth || p.length < 4) { p.forEach((q, i) => i ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1])); g.closePath(); return; }
    const n = p.length, mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    let m = mid(p[n - 1], p[0]); g.moveTo(m[0], m[1]);
    for (let i = 0; i < n; i++) { const q = p[i], m2 = mid(q, p[(i + 1) % n]); g.quadraticCurveTo(q[0], q[1], m2[0], m2[1]); }
    g.closePath();
  }
  poly(p, v = 1, { grow = 1, smooth = true } = {}) {
    if (grow !== 1) { const c = mean(p); p = p.map(q => [c[0] + (q[0] - c[0]) * grow, c[1] + (q[1] - c[1]) * grow]); }
    const c = Math.round(255 * v); this.g.fillStyle = `rgb(${c},${c},${c})`; this._path(p, smooth); this.g.fill();
  }
  circle(x, y, r, v = 1) { const c = Math.round(255 * v); const g = this.g; g.fillStyle = `rgb(${c},${c},${c})`; g.beginPath(); g.arc(x, y, Math.max(0.5, r), 0, Math.PI * 2); g.fill(); }
  ellipse(x, y, rx, ry, ang, v = 1) { const c = Math.round(255 * v); const g = this.g; g.fillStyle = `rgb(${c},${c},${c})`; g.beginPath(); g.ellipse(x, y, Math.max(0.5, rx), Math.max(0.5, ry), ang, 0, Math.PI * 2); g.fill(); }
  softCircle(x, y, r, v = 1) {
    const g = this.g; const c = Math.round(255 * v); const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, `rgba(${c},${c},${c},1)`); gr.addColorStop(1, `rgba(${c},${c},${c},0)`);
    g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  }
  texture(E, feather = 0) {
    const t = E.tex(0, 0, 'rgba', this.cv);
    if (feather > 0.5) { const b = E.blur(t, feather * this.k); E.free(t); return b; }
    return t;
  }
  dispose() { this.cv.width = 0; this.cv.height = 0; }
}

// Máscara pintada à mão (pincel suave), em resolução reduzida.
export class BrushMask {
  constructor(E, W, H, scale = 0.5) {
    this.E = E; this.k = scale;
    this.w = Math.max(1, Math.round(W * scale)); this.h = Math.max(1, Math.round(H * scale));
    this.a = new Uint8Array(this.w * this.h); this.tex = E.tex(this.w, this.h, 'r8', this.a);
    this.dirty = false; this.any = false;
  }
  dab(x, y, r, v = 1, hard = 0.5) {
    const k = this.k; x *= k; y *= k; r = Math.max(1, r * k);
    const x0 = Math.max(0, Math.floor(x - r)), x1 = Math.min(this.w - 1, Math.ceil(x + r));
    const y0 = Math.max(0, Math.floor(y - r)), y1 = Math.min(this.h - 1, Math.ceil(y + r));
    const a = this.a, W = this.w, r2 = r * r, hr = hard;
    for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) {
      const d2 = ((i + 0.5 - x) ** 2 + (j + 0.5 - y) ** 2) / r2; if (d2 >= 1) continue;
      const d = Math.sqrt(d2); const t = d <= hr ? 1 : 1 - (d - hr) / (1 - hr); const s = t * t * (3 - 2 * t);
      const idx = j * W + i;
      if (v > 0) { const nv = Math.round(255 * s * v); if (nv > a[idx]) a[idx] = nv; }
      else a[idx] = Math.round(a[idx] * (1 - s));
    }
    this.dirty = true; if (v > 0) this.any = true;
  }
  line(x0, y0, x1, y1, r, v, hard) {
    const d = Math.hypot(x1 - x0, y1 - y0), step = Math.max(1, r * 0.25), n = Math.ceil(d / step);
    if (!n) { this.dab(x1, y1, r, v, hard); return; }
    for (let i = 1; i <= n; i++) this.dab(x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n, r, v, hard);
  }
  sync() { if (this.dirty) { this.E.upload(this.tex, this.a); this.dirty = false; } return this.tex; }
  snapshot() { return this.a.slice(); }
  restore(s) { this.a.set(s); this.dirty = true; this.any = s.some(v => v > 0); }
  clear() { this.a.fill(0); this.dirty = true; this.any = false; }
  dispose() { this.E.free(this.tex); }
}
