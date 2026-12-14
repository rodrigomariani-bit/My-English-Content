// Ferramentas de ROSTO: remodelar (deformação) e retoques de olhos, dentes, lábios e sobrancelhas.
import { HDR } from './gl.js';
import { Field, addBulge, addPushes } from './warp.js';
import { MaskCanvas } from './face.js';
import { fxTool, UserError, sampleMean, lumOf, hexToRgb, clamp } from './tools-base.js';

const NO_FACE = 'Não encontrei um rosto nesta foto. Tente uma foto com o rosto mais visível.';
async function needFaces(C) {
  let faces = [];
  try { faces = await C.facesSel(); } catch (e) { console.warn(e); throw new UserError('Não consegui carregar a detecção de rosto. Verifique a internet na primeira vez que usar.'); }
  return faces;
}
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k];

// ---------------- Remodelar ----------------
const RESHAPE = [
  { id: 'slim', label: 'Afinar rosto', min: -100, max: 100 },
  { id: 'jaw', label: 'Mandíbula', min: -100, max: 100 },
  { id: 'chin', label: 'Queixo', min: -100, max: 100 },
  { id: 'eyes', label: 'Olhos', min: -100, max: 100 },
  { id: 'nose', label: 'Nariz fino', min: -100, max: 100 },
  { id: 'nosesize', label: 'Nariz menor', min: -100, max: 100 },
  { id: 'lips', label: 'Lábios', min: -100, max: 100 },
  { id: 'smile', label: 'Sorriso', min: 0, max: 100 },
  { id: 'brows', label: 'Sobrancelha', min: -100, max: 100 },
  { id: 'forehead', label: 'Testa', min: -100, max: 100 },
];

function reshapeField(F, fi, P) {
  const f = fi.f, ex = fi.ex, down = fi.down; const v = k => (P[k] || 0) / 100;
  const pt = i => [f[i * 2], f[i * 2 + 1]];
  const side = q => (q[0] - fi.c[0]) * ex[0] + (q[1] - fi.c[1]) * ex[1];
  const vert = q => ((q[0] - fi.c[0]) * down[0] + (q[1] - fi.c[1]) * down[1]) / (fi.h / 2);
  const ss = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  // rosto e mandíbula: empurra o contorno em direção ao centro
  if (v('slim') || v('jaw')) {
    const ps = [];
    for (const i of [127, 234, 93, 132, 58, 172, 136, 150, 149, 176, 148, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377]) {
      const q = pt(i); const o = side(q); const t = vert(q);
      const wSlim = ss(-0.5, 0.25, t) * (1 - ss(0.7, 1.0, t) * 0.6);
      const wJaw = ss(0.25, 0.6, t) * (1 - ss(0.85, 1.05, t) * 0.5);
      const k = -(v('slim') * 0.1 * wSlim + v('jaw') * 0.11 * wJaw);
      if (k) ps.push({ x: q[0], y: q[1], dx: ex[0] * o * k, dy: ex[1] * o * k });
    }
    addPushes(F, ps, fi.w * 0.3);
  }
  if (v('chin')) {
    const ps = [152, 148, 176, 377, 400, 175, 199, 149, 378].map(i => { const q = pt(i); const w = i === 149 || i === 378 ? 0.4 : 1; return { x: q[0], y: q[1], dx: down[0] * fi.h * 0.07 * v('chin') * w, dy: down[1] * fi.h * 0.07 * v('chin') * w }; });
    addPushes(F, ps, fi.w * 0.3);
  }
  if (v('eyes')) for (const e of fi.eyes) addBulge(F, { cx: e.iris.c[0], cy: e.iris.c[1], rx: e.w * 0.85, ry: e.w * 0.75, ang: Math.atan2(ex[1], ex[0]), s: v('eyes') * 0.28 });
  if (v('nose')) {
    const nc = fi.nose.c; const ps = [129, 358, 98, 327, 64, 294, 48, 278, 49, 279, 102, 331].map(i => { const q = pt(i); const o = (q[0] - nc[0]) * ex[0] + (q[1] - nc[1]) * ex[1]; const k = -v('nose') * 0.22; return { x: q[0], y: q[1], dx: ex[0] * o * k, dy: ex[1] * o * k }; });
    addPushes(F, ps, fi.nose.w * 0.6);
  }
  if (v('nosesize')) addBulge(F, { cx: fi.nose.tip[0] - down[0] * fi.nose.w * 0.4, cy: fi.nose.tip[1] - down[1] * fi.nose.w * 0.4, rx: fi.nose.w * 1.1, ry: fi.nose.w * 1.5, ang: Math.atan2(ex[1], ex[0]), s: -v('nosesize') * 0.25 });
  if (v('lips')) addBulge(F, { cx: fi.mouth.c[0], cy: fi.mouth.c[1], rx: fi.mouth.w * 0.62, ry: fi.mouth.w * 0.42, ang: Math.atan2(ex[1], ex[0]), s: v('lips') * 0.28 });
  if (v('smile')) {
    const ps = [[61, -1], [291, 1], [146, -1], [375, 1], [185, -1], [409, 1]].map(([i, sg]) => {
      const q = pt(i); const o = side(q) > side(fi.mouth.c) ? 1 : -1; const w = i === 61 || i === 291 ? 1 : 0.45;
      const k = v('smile') * fi.mouth.w * w; const d = add([0, 0], down, -0.075 * k); const e = add(d, ex, 0.02 * k * o);
      return { x: q[0], y: q[1], dx: e[0], dy: e[1] };
    });
    addPushes(F, ps, fi.mouth.w * 0.42);
  }
  if (v('brows')) {
    const ps = []; for (const b of fi.brows) for (const q of b) ps.push({ x: q[0], y: q[1], dx: -down[0] * fi.eyes[0].w * 0.16 * v('brows'), dy: -down[1] * fi.eyes[0].w * 0.16 * v('brows') });
    addPushes(F, ps, fi.eyes[0].w * 0.75);
  }
  if (v('forehead')) {
    const ps = [10, 338, 109, 297, 67, 151].map(i => { const q = pt(i); return { x: q[0], y: q[1], dx: -down[0] * fi.h * 0.06 * v('forehead'), dy: -down[1] * fi.h * 0.06 * v('forehead') }; });
    addPushes(F, ps, fi.w * 0.38);
  }
}

const reshapeTool = {
  id: 'reshape', tab: 'face', label: 'Remodelar', icon: 'reshape', hint: 'Escolha a parte do rosto e deslize.', protect: true, people: true,
  controls: [{ type: 'multi', key: 'sub', items: RESHAPE }],
  make: () => ({
    async init(C) { this.faces = await needFaces(C); if (!this.faces.length) throw new UserError(NO_FACE); this.F = new Field(C.doc.w, C.doc.h, 360); },
    render(C) {
      this.F.clear(); for (const fi of this.faces) reshapeField(this.F, fi, C.params);
      return (this.out = C.E.warp(C.cur, this.F, this.out, C.prot()));
    },
    dispose(C) { C.E.free(this.out, this.F?.tex); },
  }),
};

// ---------------- Olhos ----------------
const FS_EYES = HDR + `
uniform sampler2D uImg, uScl, uIris, uUnder, uBlur; uniform vec2 uOut;
uniform float uWhite, uBright, uDark, uColAmt, uSclLum; uniform vec3 uCol, uGain;
void main(){
  vec2 uv = gl_FragCoord.xy / uOut; vec3 c = texture(uImg, uv).rgb;
  float ms = texture(uScl, uv).r, mi = texture(uIris, uv).r, mu = texture(uUnder, uv).r;
  if (ms + mi + mu < 0.003) { outColor = vec4(c, 1.); return; }
  c = clamp(c * mix(vec3(1.), uGain, mu * uDark), 0., 1.);
  vec3 bl = texture(uBlur, uv).rgb;
  c = mix(c, c + (1. - c) * 0.12 * (1. - luma(bl)), mu * uDark * 0.6);
  vec3 y = toYCC(c); float w = ms * uWhite * smoothstep(uSclLum * 0.4, uSclLum * 0.85, y.x);
  y.z = mix(y.z, min(y.z, 0.005), w * 0.9); y.y = mix(y.y, 0.004, w * 0.55); y.x += (1. - y.x) * 0.3 * w;
  c = clamp(fromYCC(y), 0., 1.);
  float b = mi * uBright; c = clamp(c + (c - bl) * 1.8 * b + 0.045 * b, 0., 1.);
  vec3 hsv = rgb2hsv(c); hsv.y = clamp(hsv.y * (1. + 0.45 * b), 0., 1.); c = hsv2rgb(hsv);
  if (uColAmt > 0.) { vec3 t = setLum(uCol, luma(c) * 1.25 + 0.05); c = mix(c, t, mi * uColAmt * 0.85); }
  outColor = vec4(c, 1.);
}`;

export const fxEyes = {
  async prepare(C) {
    const faces = await needFaces(C); if (!faces.length) return { mask: null };
    const { w: W, h: H } = C.doc; const scl = new MaskCanvas(W, H, 0.5), iris = new MaskCanvas(W, H, 0.5), under = new MaskCanvas(W, H, 0.5);
    let gs = [0, 0, 0], gn = 0, sl = 0, sn = 0, fe = 1e9;
    for (const fi of faces) for (const e of fi.eyes) {
      fe = Math.min(fe, e.w);
      scl.poly(e.poly, 1, { grow: 0.98 }); scl.circle(e.iris.c[0], e.iris.c[1], e.iris.r * 1.04, 0);
      const g = iris.g; g.save(); iris._path(e.poly); g.clip(); iris.circle(e.iris.c[0], e.iris.c[1], e.iris.r * 0.98, 1); iris.circle(e.iris.c[0], e.iris.c[1], e.iris.r * 0.36, 0); g.restore();
      const top = e.low.map(q => add(q, fi.down, e.w * 0.1)), bot = e.low.map(q => add(q, fi.down, e.w * 0.62)).reverse();
      under.poly([...top, ...bot], 1);
      const um = sampleMean(C, e.low.map(q => add(q, fi.down, e.w * 0.33)), 2), cm = sampleMean(C, e.low.map(q => add(q, fi.down, e.w * 0.95)), 3);
      if (um && cm) { for (let k = 0; k < 3; k++) gs[k] += clamp(cm[k] / Math.max(0.02, um[k]), 0.95, 1.45); gn++; }
      const sp = [e.poly[0], e.poly[8]].map(q => [e.iris.c[0] + (q[0] - e.iris.c[0]) * 0.62, e.iris.c[1] + (q[1] - e.iris.c[1]) * 0.62]);
      const sm = sampleMean(C, sp, 1); if (sm) { sl += lumOf(sm); sn++; }
    }
    const st = {
      faces, mask: true,
      scl: scl.texture(C.E, fe * 0.05), iris: iris.texture(C.E, fe * 0.025), under: under.texture(C.E, fe * 0.2),
      blur: C.E.blur(C.cur, Math.max(1.2, fe * 0.04)),
      gain: gn ? gs.map(v => v / gn) : [1.1, 1.1, 1.1], sclLum: sn ? clamp(sl / sn, 0.25, 0.95) : 0.6,
    };
    [scl, iris, under].forEach(m => m.dispose());
    return st;
  },
  apply(C, st, src, out, P) {
    C.E.run(FS_EYES, out, {
      uImg: src, uScl: st.scl, uIris: st.iris, uUnder: st.under, uBlur: st.blur,
      uWhite: (P.white ?? 0) / 100, uBright: (P.bright ?? 0) / 100, uDark: (P.dark ?? 0) / 100,
      uColAmt: (P.color ?? 0) / 100, uCol: hexToRgb(P.irisColor || '#4a8fd6'), uGain: st.gain, uSclLum: st.sclLum,
    });
  },
  dispose(C, st) { C.E.free(st.scl, st.iris, st.under, st.blur); },
};

const IRIS = [['#4a8fd6', 'Azul'], ['#3fa86b', 'Verde'], ['#b07a3c', 'Mel'], ['#8a9aa8', 'Cinza'], ['#7d5bc9', 'Violeta'], ['#5a3a22', 'Castanho']];

// ---------------- Dentes ----------------
const FS_TEETH = HDR + `
uniform sampler2D uImg, uMask; uniform vec2 uOut; uniform float uAmt; uniform vec2 uLum;
void main(){
  vec2 uv = gl_FragCoord.xy / uOut; vec3 c = texture(uImg, uv).rgb; float m = texture(uMask, uv).r;
  if (m < 0.003) { outColor = vec4(c, 1.); return; }
  vec3 y = toYCC(c);
  float red = smoothstep(0.06, 0.2, c.r - c.g);
  float w = m * uAmt * smoothstep(uLum.x, uLum.y, y.x) * (1. - red * 0.9);
  vec3 t = y; t.y = mix(t.y, 0.012, 0.8); t.z = mix(t.z, -0.004, 0.7); t.x += (1. - t.x) * 0.25;
  outColor = vec4(mix(c, clamp(fromYCC(t), 0., 1.), w), 1.);
}`;

function polySample(C, poly, n = 400) {
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (const q of poly) { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]); }
  const inside = (x, y) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const a = poly[i], b = poly[j]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
  const px = C.pixels(), W = C.doc.w, L = []; const st = Math.max(1, Math.sqrt((x1 - x0) * (y1 - y0) / n));
  for (let y = y0; y <= y1; y += st) for (let x = x0; x <= x1; x += st) if (inside(x, y)) { const k = (Math.round(y) * W + Math.round(x)) * 4; L.push((px[k] * 0.299 + px[k + 1] * 0.587 + px[k + 2] * 0.114) / 255); }
  return L.sort((a, b) => a - b);
}

const fxTeeth = {
  async prepare(C) {
    const faces = await needFaces(C).catch(() => []); if (!faces.length) return { mask: null, lum: [0.25, 0.55] };
    const m = new MaskCanvas(C.doc.w, C.doc.h, 0.5); let L = [], fw = 1e9;
    for (const fi of faces) { m.poly(fi.mouth.inner, 1, { grow: 0.96 }); L = L.concat(polySample(C, fi.mouth.inner)); fw = Math.min(fw, fi.mouth.w); }
    L.sort((a, b) => a - b);
    const q = p => L.length ? L[Math.min(L.length - 1, Math.floor(L.length * p))] : 0.5;
    const st = { mask: m.texture(C.E, fw * 0.02), lum: [q(0.3) * 0.9, Math.max(q(0.3) + 0.05, q(0.8))] };
    m.dispose(); return st;
  },
  apply(C, st, src, out, P, mask) { C.E.run(FS_TEETH, out, { uImg: src, uMask: mask, uAmt: P.amt / 100, uLum: st.lum }); },
  dispose(C, st) { C.E.free(st.mask); },
};

// ---------------- Lábios ----------------
const FS_LIPS = HDR + `
uniform sampler2D uImg, uMask; uniform vec2 uOut; uniform float uAmt, uNatural; uniform vec3 uCol;
void main(){
  vec2 uv = gl_FragCoord.xy / uOut; vec3 c = texture(uImg, uv).rgb; float m = texture(uMask, uv).r * uAmt;
  if (m < 0.003) { outColor = vec4(c, 1.); return; }
  vec3 r;
  if (uNatural > 0.5) { vec3 h = rgb2hsv(c); h.y = clamp(h.y * (1. + 0.5 * m), 0., 1.); h.z = clamp(h.z * (1. + 0.05 * m), 0., 1.); r = hsv2rgb(h); }
  else { float L = luma(c); r = mix(c, setLum(uCol, mix(L, luma(uCol), 0.35)), 0.85 * m); }
  outColor = vec4(r, 1.);
}`;
const fxLips = {
  async prepare(C) {
    const faces = await needFaces(C).catch(() => []); if (!faces.length) return { mask: null };
    const m = new MaskCanvas(C.doc.w, C.doc.h, 0.5); let fw = 1e9;
    for (const fi of faces) { m.poly(fi.mouth.outer, 1, { grow: 1.0 }); m.poly(fi.mouth.inner, 0, { grow: 1.04 }); fw = Math.min(fw, fi.mouth.w); }
    const st = { mask: m.texture(C.E, fw * 0.03) }; m.dispose(); return st;
  },
  apply(C, st, src, out, P, mask) { const n = P.color === 'natural'; C.E.run(FS_LIPS, out, { uImg: src, uMask: mask, uAmt: P.amt / 100, uNatural: n ? 1 : 0, uCol: n ? [1, 0, 0] : hexToRgb(P.color) }); },
  dispose(C, st) { C.E.free(st.mask); },
};
const LIPS = [['natural', 'Realçar'], ['#c2185b', 'Framboesa'], ['#d63c4a', 'Vermelho'], ['#e07a6e', 'Coral'], ['#c97b84', 'Nude rosado'], ['#a8553f', 'Terracota'], ['#7b1f3a', 'Vinho'], ['#e88fb0', 'Rosa']];

// ---------------- Sobrancelhas ----------------
const FS_BROWS = HDR + `
uniform sampler2D uImg, uMask; uniform vec2 uOut; uniform float uAmt, uTint; uniform vec3 uCol;
void main(){
  vec2 uv = gl_FragCoord.xy / uOut; vec3 c = texture(uImg, uv).rgb; float m = texture(uMask, uv).r * uAmt;
  if (m < 0.003) { outColor = vec4(c, 1.); return; }
  float L = luma(c); float w = m * (0.55 + 0.45 * smoothstep(0.75, 0.25, L));
  vec3 d = c * (1. - 0.5 * w);
  if (uTint > 0.5) d = mix(d, setLum(uCol, luma(d)), 0.55 * m);
  outColor = vec4(d, 1.);
}`;
const fxBrows = {
  async prepare(C) {
    const faces = await needFaces(C).catch(() => []); if (!faces.length) return { mask: null };
    const m = new MaskCanvas(C.doc.w, C.doc.h, 0.5); let fe = 1e9;
    for (const fi of faces) { for (const b of fi.brows) m.poly(b, 1, { grow: 1.06 }); fe = Math.min(fe, fi.eyes[0].w); }
    const st = { mask: m.texture(C.E, fe * 0.06) }; m.dispose(); return st;
  },
  apply(C, st, src, out, P, mask) { const n = P.color === 'natural'; C.E.run(FS_BROWS, out, { uImg: src, uMask: mask, uAmt: P.amt / 100, uTint: n ? 0 : 1, uCol: n ? [0, 0, 0] : hexToRgb(P.color) }); },
  dispose(C, st) { C.E.free(st.mask); },
};
const BROWS = [['natural', 'Natural'], ['#1d1714', 'Preto'], ['#3b2a20', 'Castanho esc.'], ['#5e4330', 'Castanho'], ['#8a6a4a', 'Loiro esc.']];

// ---------------- Olho vermelho ----------------
const FS_RED = HDR + `
uniform sampler2D uImg, uMask; uniform vec2 uOut; uniform float uAmt;
void main(){
  vec2 uv = gl_FragCoord.xy / uOut; vec3 c = texture(uImg, uv).rgb; float m = texture(uMask, uv).r;
  if (m < 0.003) { outColor = vec4(c, 1.); return; }
  float rr = c.r / max(0.04, (c.g + c.b) * 0.5);
  float w = m * uAmt * smoothstep(1.2, 1.8, rr) * smoothstep(0.08, 0.2, c.r);
  float gb = (c.g + c.b) * 0.5; vec3 f = vec3(gb, c.g, c.b) * 0.85;
  outColor = vec4(mix(c, f, w), 1.);
}`;
const fxRed = {
  async prepare(C) {
    const faces = await needFaces(C).catch(() => []); if (!faces.length) return { mask: null };
    const m = new MaskCanvas(C.doc.w, C.doc.h, 0.5); let r = 1e9;
    for (const fi of faces) for (const e of fi.eyes) { m.circle(e.iris.c[0], e.iris.c[1], e.iris.r * 1.25, 1); r = Math.min(r, e.iris.r); }
    const st = { mask: m.texture(C.E, r * 0.2) }; m.dispose(); return st;
  },
  apply(C, st, src, out, P, mask) { C.E.run(FS_RED, out, { uImg: src, uMask: mask, uAmt: P.amt / 100 }); },
  dispose(C, st) { C.E.free(st.mask); },
};

export const FACE_TOOLS = [
  reshapeTool,
  {
    id: 'eyes', tab: 'face', label: 'Olhos', icon: 'eye', hint: 'Clareie, dê brilho, tire olheiras ou mude a cor.', people: true,
    controls: [
      { type: 'multi', key: 'sub', items: [
        { id: 'white', label: 'Clarear', min: 0, max: 100 }, { id: 'bright', label: 'Brilho', min: 0, max: 100 },
        { id: 'dark', label: 'Olheiras', min: 0, max: 100 }, { id: 'color', label: 'Cor', min: 0, max: 100 },
      ] },
      { type: 'swatches', key: 'irisColor', def: IRIS[0][0], options: IRIS, show: p => p.sub === 'color' },
    ],
    make: () => ({
      async init(C) { this.st = await fxEyes.prepare(C); if (!this.st.mask) throw new UserError(NO_FACE); },
      render(C) { if (!this.out) this.out = C.E.tex(C.doc.w, C.doc.h); fxEyes.apply(C, this.st, C.cur, this.out, C.params); return this.out; },
      dispose(C) { if (this.st) fxEyes.dispose(C, this.st); C.E.free(this.out); },
    }),
  },
  fxTool({ id: 'teeth', tab: 'face', label: 'Dentes', icon: 'teeth', hint: 'Clareia só os dentes. Use o pincel se precisar.', fx: fxTeeth,
    controls: [{ type: 'slider', key: 'amt', label: 'Clarear', min: 0, max: 100, def: 60 }], noAuto: 'Não achei a boca. Pinte os dentes com o dedo.' }),
  fxTool({ id: 'lips', tab: 'face', label: 'Lábios', icon: 'lips', hint: 'Batom ou realce natural.', fx: fxLips,
    controls: [{ type: 'swatches', key: 'color', def: 'natural', options: LIPS }, { type: 'slider', key: 'amt', label: 'Intensidade', min: 0, max: 100, def: 55 }], noAuto: 'Não achei os lábios. Pinte com o dedo.' }),
  fxTool({ id: 'brows', tab: 'face', label: 'Sobrancelhas', icon: 'brow', hint: 'Preenche e define as sobrancelhas.', fx: fxBrows,
    controls: [{ type: 'swatches', key: 'color', def: 'natural', options: BROWS }, { type: 'slider', key: 'amt', label: 'Preencher', min: 0, max: 100, def: 45 }], noAuto: 'Não achei as sobrancelhas. Pinte com o dedo.' }),
  fxTool({ id: 'redeye', tab: 'face', label: 'Olho vermelho', icon: 'redeye', hint: 'Automático. Se faltar algum, toque no olho com o pincel.', fx: fxRed,
    controls: [{ type: 'slider', key: 'amt', label: 'Corrigir', min: 0, max: 100, def: 100 }], noAuto: 'Toque com o pincel sobre cada olho vermelho.' }),
];

export const FX = { eyes: fxEyes, teeth: fxTeeth };
