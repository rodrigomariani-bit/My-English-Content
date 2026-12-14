// Ferramentas de PELE: Mágica, Suavizar, Corretor, Matificar, Tom de pele, Blush, Cabelo.
import { HDR, FS_COPY } from './gl.js';
import { MaskCanvas, LM, pts } from './face.js';
import { fxTool, UserError, sampleMean, hexToRgb, clamp, refineMask, brushHandlers } from './tools-base.js';
import { FX } from './tools-face.js';
import { heal, putRect } from './heal.js';

const tryFaces = async C => { try { return await C.facesSel(); } catch (e) { console.warn(e); return []; } };
const trySeg = async C => { try { return await C.segSel(); } catch (e) { console.warn(e); return null; } };

// ---- máscara de pele (segmentação + rosto + cor) ----
const FS_SKIN = HDR + `
uniform sampler2D uImg, uSeg, uFeat, uOval; uniform vec2 uOut;
uniform float uHasSeg, uHasOval, uHasColor; uniform vec2 uCC, uStd;
void main(){
  vec2 uv = gl_FragCoord.xy / uOut; vec3 c = texture(uImg, uv).rgb; float s = 1.;
  if (uHasSeg > 0.5) s = smoothstep(0.2, 0.7, texture(uSeg, uv).r);
  else if (uHasOval > 0.5) s = texture(uOval, uv).r;
  if (uHasColor > 0.5) {
    vec3 y = toYCC(c); vec2 d = (y.yz - uCC) / uStd; float p = exp(-0.5 * dot(d, d) / 6.);
    float cf = smoothstep(0.01, 0.25, p) * smoothstep(0.04, 0.12, y.x);
    s *= uHasSeg > 0.5 ? mix(0.5, 1., cf) : cf;
  }
  s *= 1. - texture(uFeat, uv).r;
  outColor = vec4(s, s, s, 1.);
}`;

async function skinMask(C) {
  const [faces, seg] = await Promise.all([tryFaces(C), trySeg(C)]);
  const E = C.E, { w: W, h: H } = C.doc;
  if (!faces.length && !seg) return { mask: null, faces, seg };
  const feat = new MaskCanvas(W, H, 0.5); let oval = null, cc = null, fw = 0;
  for (const fi of faces) {
    fw = Math.max(fw, fi.w);
    for (const e of fi.eyes) feat.poly(e.poly, 1, { grow: 1.35 });
    for (const b of fi.brows) feat.poly(b, 1, { grow: 1.2 });
    feat.poly(fi.mouth.outer, 1, { grow: 1.08 });
    feat.poly(pts(fi.f, LM.nostrils[0]).filter((_, i) => i < 8), 1, { grow: 0.9 });
  }
  if (faces.length) {
    // amostras de pele: bochechas e testa
    const samp = []; for (const fi of faces) for (const i of [50, 280, 205, 425, 151, 108, 337, 117, 346]) samp.push([fi.f[i * 2], fi.f[i * 2 + 1]]);
    const px = C.pixels(); const ys = [];
    for (const p of samp) for (let j = -3; j <= 3; j += 2) for (let i = -3; i <= 3; i += 2) {
      const x = Math.round(p[0] + i), y = Math.round(p[1] + j); if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const k = (y * W + x) * 4; const r = px[k] / 255, g = px[k + 1] / 255, b = px[k + 2] / 255; const Y = r * 0.299 + g * 0.587 + b * 0.114;
      ys.push([(b - Y) * 0.5643, (r - Y) * 0.7133]);
    }
    const m = [0, 0], v = [0, 0]; ys.forEach(q => { m[0] += q[0]; m[1] += q[1]; }); m[0] /= ys.length; m[1] /= ys.length;
    ys.forEach(q => { v[0] += (q[0] - m[0]) ** 2; v[1] += (q[1] - m[1]) ** 2; });
    cc = { m, s: v.map(x => Math.max(0.018, Math.sqrt(x / ys.length))) };
    if (!seg) { const o = new MaskCanvas(W, H, 0.5); for (const fi of faces) o.poly(fi.oval, 1, { grow: 0.97 }); oval = o.texture(E, fw * 0.04); o.dispose(); }
  }
  const featT = feat.texture(E, Math.max(2, fw * 0.02)); feat.dispose();
  const segT = seg ? E.tex(seg.w, seg.h, 'r8', seg.skin) : null;
  const out = E.tex(Math.round(W * 0.5), Math.round(H * 0.5), 'r8');
  E.run(FS_SKIN, out, {
    uImg: C.cur, uSeg: segT || E.dummy, uFeat: featT, uOval: oval || E.dummy,
    uHasSeg: segT ? 1 : 0, uHasOval: oval ? 1 : 0, uHasColor: cc ? 1 : 0, uCC: cc ? cc.m : [0, 0], uStd: cc ? cc.s : [1, 1],
  });
  E.free(featT, segT, oval);
  const soft = E.blur(out, Math.max(2, (fw || Math.max(W, H) * 0.25) * 0.012) * 0.5); E.free(out);
  return { mask: soft, faces, seg, fw };
}

// ---- Suavizar ----
const FS_SMOOTH = HDR + `
uniform sampler2D uImg, uLow, uFine, uMask; uniform vec2 uOut; uniform float uAmt, uTex;
void main(){
  vec2 uv = gl_FragCoord.xy / uOut; vec3 c = texture(uImg, uv).rgb; float m = texture(uMask, uv).r * uAmt;
  if (m < 0.003) { outColor = vec4(c, 1.); return; }
  vec3 r = texture(uLow, uv).rgb + (c - texture(uFine, uv).rgb) * uTex;
  outColor = vec4(mix(c, clamp(r, 0., 1.), m * 0.92), 1.);
}`;
export const fxSmooth = {
  async prepare(C) {
    const st = await skinMask(C); const E = C.E;
    const sig = st.fw ? st.fw * 0.016 : Math.max(C.doc.w, C.doc.h) * 0.005;
    const a = E.blur(C.cur, sig, { bilateral: 0.07 }); st.low = E.blur(a, sig * 0.45, { bilateral: 0.05 }); E.free(a);
    st.fine = E.blur(C.cur, 1.1);
    return st;
  },
  apply(C, st, src, out, P, mask) { C.E.run(FS_SMOOTH, out, { uImg: src, uLow: st.low, uFine: st.fine, uMask: mask, uAmt: P.amt / 100, uTex: 0.35 + 0.65 * (P.texture ?? 50) / 100 }); },
  dispose(C, st) { C.E.free(st.mask, st.low, st.fine); },
};

// ---- Matificar ----
const FS_MATTE = HDR + `
uniform sampler2D uImg, uBlur, uMask; uniform vec2 uOut; uniform float uAmt;
void main(){
  vec2 uv = gl_FragCoord.xy / uOut; vec3 c = texture(uImg, uv).rgb; float m = texture(uMask, uv).r * uAmt;
  if (m < 0.003) { outColor = vec4(c, 1.); return; }
  float Y = luma(c), B = luma(texture(uBlur, uv).rgb);
  float hl = smoothstep(0.5, 0.85, Y) * smoothstep(0.0, 0.07, Y - B);
  outColor = vec4(mix(c, setLum(c, mix(Y, B, 0.9)), m * hl), 1.);
}`;
const fxMatte = {
  async prepare(C) { const st = await skinMask(C); st.blur = C.E.blur(C.cur, st.fw ? st.fw * 0.05 : Math.max(C.doc.w, C.doc.h) * 0.012); return st; },
  apply(C, st, src, out, P, mask) { C.E.run(FS_MATTE, out, { uImg: src, uBlur: st.blur, uMask: mask, uAmt: P.amt / 100 }); },
  dispose(C, st) { C.E.free(st.mask, st.blur); },
};

// ---- Tom de pele ----
const FS_TONE = HDR + `
uniform sampler2D uImg, uMask; uniform vec2 uOut; uniform float uV, uWarm;
void main(){
  vec2 uv = gl_FragCoord.xy / uOut; vec3 c = texture(uImg, uv).rgb; float m = texture(uMask, uv).r;
  if (m < 0.003) { outColor = vec4(c, 1.); return; }
  vec3 d = c;
  if (uV > 0.) { d = c + (1. - c) * 0.24 * uV; d = mix(vec3(luma(d)), d, 1. - 0.08 * uV); }
  else { float a = -uV; d = c * (1. - 0.2 * a); vec3 h = rgb2hsv(d); h.y = clamp(h.y * (1. + 0.3 * a), 0., 1.); d = hsv2rgb(h) * vec3(1.02, 0.985, 0.94); }
  d *= vec3(1. + 0.05 * uWarm, 1. + 0.01 * uWarm, 1. - 0.06 * uWarm);
  outColor = vec4(mix(c, clamp(d, 0., 1.), m), 1.);
}`;
const fxTone = {
  prepare: skinMask,
  apply(C, st, src, out, P, mask) { C.E.run(FS_TONE, out, { uImg: src, uMask: mask, uV: P.v / 100, uWarm: (P.warm ?? 0) / 100 }); },
  dispose(C, st) { C.E.free(st.mask); },
};

// ---- Blush ----
const FS_BLUSH = HDR + `
uniform sampler2D uImg, uMask; uniform vec2 uOut; uniform float uAmt; uniform vec3 uCol;
vec3 sl(vec3 a, vec3 b){ return mix(2. * a * b + a * a * (1. - 2. * b), sqrt(a) * (2. * b - 1.) + 2. * a * (1. - b), step(0.5, b)); }
void main(){
  vec2 uv = gl_FragCoord.xy / uOut; vec3 c = texture(uImg, uv).rgb; float m = texture(uMask, uv).r * uAmt;
  if (m < 0.003) { outColor = vec4(c, 1.); return; }
  outColor = vec4(mix(c, sl(c, uCol), m * 0.85), 1.);
}`;
const fxBlush = {
  async prepare(C) {
    const faces = await tryFaces(C); if (!faces.length) return { mask: null };
    const m = new MaskCanvas(C.doc.w, C.doc.h, 0.5); let fw = 1e9;
    for (const fi of faces) {
      fw = Math.min(fw, fi.w); const ang = Math.atan2(fi.ex[1], fi.ex[0]);
      for (const i of [50, 280]) { const x = fi.f[i * 2], y = fi.f[i * 2 + 1]; const o = (x - fi.c[0]) * fi.ex[0] + (y - fi.c[1]) * fi.ex[1] > 0 ? 1 : -1; m.ellipse(x + fi.ex[0] * fi.w * 0.04 * o, y + fi.ex[1] * fi.w * 0.04 * o, fi.w * 0.13, fi.w * 0.085, ang - 0.25 * o, 1); }
    }
    const st = { mask: m.texture(C.E, fw * 0.07) }; m.dispose(); return st;
  },
  apply(C, st, src, out, P, mask) { C.E.run(FS_BLUSH, out, { uImg: src, uMask: mask, uAmt: P.amt / 100, uCol: hexToRgb(P.color) }); },
  dispose(C, st) { C.E.free(st.mask); },
};
const BLUSH = [['#f08a9a', 'Rosa'], ['#f2a07b', 'Pêssego'], ['#e5737a', 'Coral'], ['#c96a7a', 'Malva'], ['#d98c6a', 'Bronze']];

// ---- Cabelo ----
const FS_HAIR = HDR + `
uniform sampler2D uImg, uMask; uniform vec2 uOut; uniform float uAmt, uLift; uniform vec3 uCol;
void main(){
  vec2 uv = gl_FragCoord.xy / uOut; vec3 c = texture(uImg, uv).rgb; float m = texture(uMask, uv).r * uAmt;
  if (m < 0.003) { outColor = vec4(c, 1.); return; }
  float L = luma(c); float L2 = mix(L, luma(uCol), 0.25) + uLift * 0.12 * (1. - L);
  outColor = vec4(mix(c, setLum(uCol, L2), m * 0.85), 1.);
}`;
const fxHair = {
  async prepare(C) {
    const seg = await trySeg(C); if (!seg) return { mask: null };
    let any = 0; for (let i = 0; i < seg.hair.length; i += 7) if (seg.hair[i] > 128) { any = 1; break; }
    if (!any) return { mask: null };
    return { mask: refineMask(C, seg.hair, seg.w, seg.h, 0.5) };
  },
  apply(C, st, src, out, P, mask) { C.E.run(FS_HAIR, out, { uImg: src, uMask: mask, uAmt: P.amt / 100, uCol: hexToRgb(P.color), uLift: (P.lift ?? 0) / 100 }); },
  dispose(C, st) { C.E.free(st.mask); },
};
const HAIR = [['#2b1d16', 'Castanho esc.'], ['#6b4226', 'Castanho'], ['#a0642e', 'Caramelo'], ['#d4a55a', 'Loiro mel'], ['#e8cf8f', 'Loiro claro'], ['#8e2a2a', 'Ruivo vinho'], ['#c4532b', 'Acobreado'], ['#111111', 'Preto'], ['#7a6f8a', 'Grafite'], ['#b56b8e', 'Rosé']];

// ---- Corretor (manchas) ----
const healTool = {
  id: 'heal', tab: 'skin', label: 'Corretor', icon: 'heal', hint: 'Toque nas espinhas ou passe o dedo sobre marcas e rugas.',
  controls: [{ type: 'slider', key: 'size', label: 'Tamanho', min: 6, max: 100, def: 28, brush: true }],
  make: () => ({
    init(C) { this.px = C.pixels().slice(); this.tex = C.E.tex(C.doc.w, C.doc.h, 'rgba', this.px); this.hist = []; this.redo = []; this.dabs = null; this.mask = new MaskCanvas(C.doc.w, C.doc.h, 0.5); this.mt = null; },
    render() { return this.tex; },
    maskOverlay() { return this.dabs ? this.mt : null; },
    paint(C) { this.mask.clear(); for (const d of this.dabs) this.mask.circle(d.x, d.y, d.r, 1); C.E.free(this.mt); this.mt = this.mask.texture(C.E); },
    down(C, p) { this.dabs = [{ x: p.x, y: p.y, r: C.brushR() }]; C.cursor = p; this.paint(C); C.invalidate(); return true; },
    move(C, p) {
      if (!this.dabs) return; const l = this.dabs[this.dabs.length - 1]; const r = C.brushR();
      if (Math.hypot(p.x - l.x, p.y - l.y) > r * 0.35) { this.dabs.push({ x: p.x, y: p.y, r }); this.paint(C); }
      C.cursor = p; C.invalidate();
    },
    up(C) {
      const dabs = this.dabs; this.dabs = null; C.cursor = null; if (!dabs) return;
      const res = heal(this.px, C.doc.w, C.doc.h, dabs);
      if (res) { this.hist.push(res); this.redo = []; C.E.uploadRect(this.tex, res.x, res.y, res.w, res.h, res.after); }
      C.invalidate();
    },
    cancel(C) { this.dabs = null; C.cursor = null; C.invalidate(); },
    canUndo() { return this.hist.length > 0; }, canRedo() { return this.redo.length > 0; },
    undo(C) { const r = this.hist.pop(); if (!r) return; putRect(this.px, C.doc.w, r, r.before); C.E.uploadRect(this.tex, r.x, r.y, r.w, r.h, r.before); this.redo.push(r); C.invalidate(); },
    redoStep(C) { const r = this.redo.pop(); if (!r) return; putRect(this.px, C.doc.w, r, r.after); C.E.uploadRect(this.tex, r.x, r.y, r.w, r.h, r.after); this.hist.push(r); C.invalidate(); },
    dirty() { return this.hist.length > 0; },
    commitPixels() { return this.px; },
    dispose(C) { C.E.free(this.tex, this.mt); this.mask.dispose(); },
  }),
};

// ---- Mágica: retoque automático em um toque ----
const magicTool = {
  id: 'magic', tab: 'skin', label: 'Mágica', icon: 'magic', people: true, hint: 'Pele, olhos, olheiras e dentes de uma vez.',
  controls: [{ type: 'slider', key: 'amt', label: 'Intensidade', min: 0, max: 100, def: 60 }],
  make: () => ({
    async init(C) {
      this.sm = await fxSmooth.prepare(C);
      const faces = await tryFaces(C);
      if (!this.sm.mask && !faces.length) throw new UserError('Não encontrei rosto nem pele nesta foto. Use as ferramentas manuais (Suavizar com pincel).');
      if (faces.length) { this.ey = await FX.eyes.prepare(C); this.te = await FX.teeth.prepare(C); }
      const { w, h } = C.doc; this.a = C.E.tex(w, h); this.b = C.E.tex(w, h);
    },
    render(C) {
      const k = C.params.amt / 100; let src = C.cur; const E = C.E;
      if (this.sm.mask) { fxSmooth.apply(C, this.sm, src, this.a, { amt: 62 * k, texture: 60 }, this.sm.mask); src = this.a; }
      if (this.ey?.mask) { const dst = src === this.a ? this.b : this.a; FX.eyes.apply(C, this.ey, src, dst, { white: 45 * k, bright: 35 * k, dark: 55 * k, color: 0 }); src = dst; }
      if (this.te?.mask) { const dst = src === this.a ? this.b : this.a; FX.teeth.apply(C, this.te, src, dst, { amt: 45 * k }, this.te.mask); src = dst; }
      if (src === C.cur) E.run(FS_COPY, this.a, { uSrc: C.cur });
      return src === C.cur ? this.a : src;
    },
    dispose(C) { fxSmooth.dispose(C, this.sm || {}); if (this.ey?.mask) FX.eyes.dispose(C, this.ey); if (this.te?.mask) FX.teeth.dispose(C, this.te); C.E.free(this.a, this.b); },
  }),
};

export const SKIN_TOOLS = [
  magicTool,
  fxTool({ id: 'smooth', tab: 'skin', label: 'Suavizar', icon: 'smooth', hint: 'Suaviza a pele mantendo a textura natural.', fx: fxSmooth,
    controls: [{ type: 'multi', key: 'sub', items: [{ id: 'amt', label: 'Intensidade', min: 0, max: 100, def: 60 }, { id: 'texture', label: 'Textura', min: 0, max: 100, def: 50 }] }],
    noAuto: 'Não achei a pele automaticamente. Passe o dedo onde quer suavizar.' }),
  healTool,
  fxTool({ id: 'matte', tab: 'skin', label: 'Matificar', icon: 'matte', hint: 'Tira o brilho e a oleosidade da pele.', fx: fxMatte,
    controls: [{ type: 'slider', key: 'amt', label: 'Intensidade', min: 0, max: 100, def: 70 }] }),
  fxTool({ id: 'tone', tab: 'skin', label: 'Tom de pele', icon: 'tone', hint: 'Clareie ou bronzeie a pele.', fx: fxTone,
    controls: [{ type: 'multi', key: 'sub', items: [{ id: 'v', label: 'Bronzear ↔ Iluminar', min: -100, max: 100 }, { id: 'warm', label: 'Frio ↔ Quente', min: -100, max: 100 }] }] }),
  fxTool({ id: 'blush', tab: 'skin', label: 'Blush', icon: 'blush', hint: 'Cor saudável nas bochechas.', fx: fxBlush,
    controls: [{ type: 'swatches', key: 'color', def: BLUSH[0][0], options: BLUSH }, { type: 'slider', key: 'amt', label: 'Intensidade', min: 0, max: 100, def: 45 }], noAuto: 'Não achei o rosto. Pinte as bochechas com o dedo.' }),
  fxTool({ id: 'hair', tab: 'skin', label: 'Cabelo', icon: 'hair', hint: 'Muda a cor do cabelo. Ajuste com pincel/borracha.', fx: fxHair,
    controls: [{ type: 'swatches', key: 'color', def: HAIR[1][0], options: HAIR }, { type: 'multi', key: 'sub', items: [{ id: 'amt', label: 'Intensidade', min: 0, max: 100, def: 60 }, { id: 'lift', label: 'Clarear', min: 0, max: 100, def: 0 }] }],
    noAuto: 'Não achei o cabelo. Pinte com o dedo.' }),
];

export { brushHandlers, sampleMean, clamp };
