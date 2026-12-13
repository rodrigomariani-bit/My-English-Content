// Ferramentas de EDIÇÃO: Ajustes, Filtros, Fundo, Cortar.
import { HDR, FS_XFORM, FS_COPY } from './gl.js';
import { UserError, hexToRgb, clamp, refineMask } from './tools-base.js';

// ---------------- Ajustes / filtros ----------------
const FS_ADJ = HDR + `
uniform sampler2D uImg, uSm, uLg; uniform vec2 uOut;
uniform float uExp, uBri, uCon, uHi, uSh, uSat, uVib, uTemp, uTint, uSharp, uClar, uVig, uFade, uGrain, uBW, uSplit;
uniform vec3 uSC, uHC;
void main(){
  vec2 uv = gl_FragCoord.xy / uOut; vec3 c = texture(uImg, uv).rgb;
  vec3 sm = texture(uSm, uv).rgb, lg = texture(uLg, uv).rgb;
  c += (c - sm) * uSharp * 1.6;
  float L0 = luma(c); c += (c - lg) * uClar * 0.7 * (1. - abs(L0 * 2. - 1.));
  c = max(c, 0.);
  c *= exp2(uExp * 1.5);
  c *= vec3(1. + 0.1 * uTemp, 1. - 0.07 * uTint + 0.01 * uTemp, 1. - 0.12 * uTemp);
  float L = luma(c), Lb = luma(lg) * exp2(uExp * 1.5);
  float ws = 1. - smoothstep(0.0, 0.55, Lb), wh = smoothstep(0.45, 1.0, Lb);
  float dL = uSh * 0.3 * ws * (uSh > 0. ? (1. - L) : L) + uHi * 0.3 * wh * (uHi > 0. ? (1. - L) : L);
  c = setLum(clamp(c, 0., 1.4), clamp(L + dL, 0., 1.));
  c = clamp(c, 0., 1.);
  c = pow(c, vec3(1. - uBri * 0.35));
  c = clamp((c - 0.45) * (1. + uCon * 0.55) + 0.45, 0., 1.);
  float l = luma(c); float s = max(max(c.r, c.g), c.b) - min(min(c.r, c.g), c.b);
  c = mix(vec3(l), c, (1. + uSat) * (1. + uVib * (1. - s) * 1.1));
  c = clamp(c, 0., 1.);
  l = luma(c);
  c += ((uSC - 0.5) * (1. - l) + (uHC - 0.5) * l) * uSplit * 0.35;
  c = mix(c, vec3(dot(c, vec3(0.3, 0.6, 0.1))), uBW);
  c = mix(c, 0.1 + c * 0.86, uFade * 0.6);
  vec2 q = (uv - 0.5) * vec2(uOut.x / max(uOut.x, uOut.y), uOut.y / max(uOut.x, uOut.y)) * 2.;
  float v = smoothstep(0.35, 1.25, length(q));
  if (uVig > 0.) c *= 1. - uVig * 0.6 * v; else c = mix(c, vec3(1.), -uVig * 0.4 * v);
  c += (hash12(gl_FragCoord.xy) - 0.5) * uGrain * 0.09;
  outColor = vec4(clamp(c, 0., 1.), 1.);
}`;

const ADJ = [
  { id: 'exp', label: 'Exposição', min: -100, max: 100 }, { id: 'bri', label: 'Brilho', min: -100, max: 100 },
  { id: 'con', label: 'Contraste', min: -100, max: 100 }, { id: 'hi', label: 'Realces', min: -100, max: 100 },
  { id: 'sh', label: 'Sombras', min: -100, max: 100 }, { id: 'sat', label: 'Saturação', min: -100, max: 100 },
  { id: 'vib', label: 'Vibração', min: -100, max: 100 }, { id: 'temp', label: 'Temperatura', min: -100, max: 100 },
  { id: 'tint', label: 'Matiz', min: -100, max: 100 }, { id: 'sharp', label: 'Nitidez', min: 0, max: 100 },
  { id: 'clar', label: 'Clareza', min: -100, max: 100 }, { id: 'vig', label: 'Vinheta', min: -100, max: 100 },
  { id: 'fade', label: 'Desbotar', min: 0, max: 100 }, { id: 'grain', label: 'Granulado', min: 0, max: 100 },
];

function adjUniforms(P, k = 1) {
  const g = id => (P[id] || 0) / 100 * k;
  return {
    uExp: g('exp'), uBri: g('bri'), uCon: g('con'), uHi: g('hi'), uSh: g('sh'), uSat: g('sat'), uVib: g('vib'),
    uTemp: g('temp'), uTint: g('tint'), uSharp: g('sharp'), uClar: g('clar'), uVig: g('vig'), uFade: g('fade'),
    uGrain: g('grain'), uBW: g('bw'), uSplit: g('split'), uSC: hexToRgb(P.sc || '#808080'), uHC: hexToRgb(P.hc || '#808080'),
  };
}

function adjPrep(C, src = C.cur) {
  return { sm: C.E.blur(src, 1.3), lg: C.E.blur(src, Math.max(src.w, src.h) * 0.018) };
}

function autoAdjust(C) {
  const px = C.pixels(); const n = px.length / 4; const step = Math.max(1, Math.floor(n / 60000)); const L = [];
  for (let i = 0; i < n; i += step) L.push((px[i * 4] * 0.299 + px[i * 4 + 1] * 0.587 + px[i * 4 + 2] * 0.114) / 255);
  L.sort((a, b) => a - b); const q = p => L[Math.floor((L.length - 1) * p)];
  const mean = L.reduce((a, b) => a + b, 0) / L.length;
  const P = {};
  P.exp = Math.round(clamp(Math.log2(0.47 / Math.max(0.04, mean)) / 1.5, -0.6, 0.6) * 100);
  const spread = q(0.98) - q(0.02);
  P.con = Math.round(clamp((0.82 - spread) * 90, -15, 30));
  P.sh = Math.round(clamp((0.12 - q(0.1)) * 220, 0, 35));
  P.hi = Math.round(clamp((q(0.9) - 0.88) * -300, -35, 0));
  P.vib = 18; P.clar = 8; P.sharp = 15;
  return P;
}

const adjustTool = {
  id: 'adjust', tab: 'edit', label: 'Ajustes', icon: 'adjust', hint: 'Luz e cor. Toque em Auto para um ponto de partida.',
  controls: [
    { type: 'buttons', options: [['auto', 'Auto', 'magic'], ['reset', 'Zerar', 'reset']] },
    { type: 'multi', key: 'sub', items: ADJ },
  ],
  make: () => ({
    init(C) { this.p = adjPrep(C); },
    action(C, a) { if (a === 'auto') Object.assign(C.params, autoAdjust(C)); else for (const it of ADJ) C.params[it.id] = 0; C.rebuildPanel(); C.invalidate(); },
    render(C) { if (!this.out) this.out = C.E.tex(C.doc.w, C.doc.h); return C.E.run(FS_ADJ, this.out, { uImg: C.cur, uSm: this.p.sm, uLg: this.p.lg, ...adjUniforms(C.params) }); },
    dispose(C) { C.E.free(this.p.sm, this.p.lg, this.out); },
  }),
};

export const FILTERS = [
  ['none', 'Original', {}],
  ['soft', 'Suave', { bri: 8, con: -12, sat: -6, fade: 22, hi: -12 }],
  ['gold', 'Dourado', { temp: 28, sat: 8, con: 10, split: 35, sc: '#5a4a8a', hc: '#ffd07a' }],
  ['peach', 'Pêssego', { temp: 12, tint: 10, bri: 8, con: -6, sat: -8, fade: 12 }],
  ['breeze', 'Brisa', { temp: -22, bri: 6, sat: -8, fade: 14, hi: -10 }],
  ['vivid', 'Vívido', { con: 18, sat: 22, vib: 25, clar: 15 }],
  ['cine', 'Cinema', { con: 16, sat: -12, split: 50, sc: '#1f6f8b', hc: '#ffb36b', fade: 8, vig: 25 }],
  ['retro', 'Retrô', { temp: 20, fade: 38, con: -10, sat: -22, grain: 30, vig: 22 }],
  ['rose', 'Rosé', { tint: 20, temp: 6, bri: 6, sat: -6, split: 25, sc: '#7a3d6b', hc: '#ffd1dc' }],
  ['summer', 'Verão', { temp: 16, sat: 18, bri: 8, hi: -18, sh: 12 }],
  ['noir', 'Noir', { bw: 100, con: 32, clar: 22, vig: 30 }],
  ['silver', 'Prata', { bw: 100, con: -6, fade: 22, bri: 6 }],
];

const filterTool = {
  id: 'filters', tab: 'edit', label: 'Filtros', icon: 'filter', hint: 'Escolha um filtro e ajuste a intensidade.',
  controls: [
    { type: 'thumbs', key: 'f', def: 'none' },
    { type: 'slider', key: 'amt', label: 'Intensidade', min: 0, max: 100, def: 80, show: p => p.f !== 'none' },
  ],
  make: () => ({
    init(C) {
      this.p = adjPrep(C);
      // miniaturas de cada filtro
      const E = C.E; let t = C.cur, owned = false;
      while (Math.max(t.w, t.h) > 320) { const d = E.down2(t); if (owned) E.free(t); t = d; owned = true; }
      const k = 132 / Math.max(t.w, t.h); const small = E.run(FS_COPY, E.tex(Math.max(1, Math.round(t.w * k)), Math.max(1, Math.round(t.h * k))), { uSrc: t });
      if (owned) E.free(t);
      const pp = adjPrep(C, small); const o = E.tex(small.w, small.h);
      const cv = document.createElement('canvas'); cv.width = small.w; cv.height = small.h; const g = cv.getContext('2d');
      this.thumbs = FILTERS.map(([id, label, P]) => {
        E.run(FS_ADJ, o, { uImg: small, uSm: pp.sm, uLg: pp.lg, ...adjUniforms(P) });
        const px = E.read(o); g.putImageData(new ImageData(new Uint8ClampedArray(px.buffer), small.w, small.h), 0, 0);
        return { v: id, label, url: cv.toDataURL('image/jpeg', 0.8) };
      });
      E.free(small, pp.sm, pp.lg, o); cv.width = 0;
    },
    render(C) {
      const f = FILTERS.find(x => x[0] === C.params.f) || FILTERS[0];
      if (f[0] === 'none') return C.cur;
      if (!this.out) this.out = C.E.tex(C.doc.w, C.doc.h);
      const P = f[2]; const U = adjUniforms(P, C.params.amt / 100);
      return C.E.run(FS_ADJ, this.out, { uImg: C.cur, uSm: this.p.sm, uLg: this.p.lg, ...U });
    },
    dispose(C) { C.E.free(this.p.sm, this.p.lg, this.out); },
  }),
};

// ---------------- Fundo ----------------
const FS_PRE = HDR + `
uniform sampler2D uImg, uMask; uniform vec2 uOut;
void main(){ vec2 uv = gl_FragCoord.xy / uOut; float b = 1. - texture(uMask, uv).r; outColor = vec4(texture(uImg, uv).rgb * b, b); }`;
const FS_BG = HDR + `
uniform sampler2D uImg, uMask, uBlur; uniform vec2 uOut; uniform float uHasBlur, uBW, uBri;
void main(){
  vec2 uv = gl_FragCoord.xy / uOut; vec3 c = texture(uImg, uv).rgb; float m = texture(uMask, uv).r;
  vec3 bg = c;
  if (uHasBlur > 0.5) { vec4 b = texture(uBlur, uv); if (b.a > 0.02) bg = mix(c, b.rgb / b.a, smoothstep(0.02, 0.25, b.a)); }
  bg = mix(bg, vec3(luma(bg)), uBW);
  bg = uBri < 0. ? bg * (1. + uBri * 0.7) : bg + (1. - bg) * uBri * 0.5;
  outColor = vec4(mix(bg, c, m), 1.);
}`;
const bgTool = {
  id: 'background', tab: 'edit', label: 'Fundo', icon: 'background', hint: 'Desfoque de retrato, P&B ou brilho só no fundo.',
  controls: [{ type: 'multi', key: 'sub', items: [
    { id: 'blur', label: 'Desfocar', min: 0, max: 100, def: 55 }, { id: 'bw', label: 'Preto e branco', min: 0, max: 100 }, { id: 'bri', label: 'Escurecer ↔ Clarear', min: -100, max: 100 },
  ] }],
  make: () => ({
    async init(C) {
      let seg = null; try { seg = await C.seg(); } catch (e) { console.warn(e); }
      if (!seg) throw new UserError('Não consegui separar a pessoa do fundo nesta foto.');
      let any = 0; for (let i = 0; i < seg.person.length; i += 5) if (seg.person[i] > 128) { any = 1; break; }
      if (!any) throw new UserError('Não encontrei uma pessoa nesta foto para separar do fundo.');
      this.mask = refineMask(C, seg.person, seg.w, seg.h, 1);
      this.pre = C.E.run(FS_PRE, C.E.tex(C.doc.w, C.doc.h), { uImg: C.cur, uMask: this.mask });
    },
    render(C) {
      const E = C.E; const b = C.params.blur || 0;
      if (b !== this.bk) { E.free(this.bt); this.bt = b ? E.blur(this.pre, b / 100 * Math.max(C.doc.w, C.doc.h) * 0.022 + 1) : null; this.bk = b; }
      if (!this.out) this.out = E.tex(C.doc.w, C.doc.h);
      return E.run(FS_BG, this.out, { uImg: C.cur, uMask: this.mask, uBlur: this.bt || E.dummy, uHasBlur: this.bt ? 1 : 0, uBW: (C.params.bw || 0) / 100, uBri: (C.params.bri || 0) / 100 });
    },
    dispose(C) { C.E.free(this.mask, this.pre, this.bt, this.out); },
  }),
};

// ---------------- Cortar e girar ----------------
const RATIOS = [['free', 'Livre'], ['orig', 'Original'], ['1:1', '1:1'], ['4:5', '4:5'], ['3:4', '3:4'], ['9:16', '9:16'], ['16:9', '16:9'], ['3:2', '3:2']];

function mat(C, st, ox = 0, oy = 0) {
  // pixel (espaço transformado T) -> pixel da imagem atual
  const W = C.doc.w, H = C.doc.h, T = tdims(C, st);
  const th = st.ang * Math.PI / 180, s = cover(T.w, T.h, th);
  const ct = Math.cos(-th), sn = Math.sin(-th);
  // passos: q = p + o - T/2 ; q = R(-th) q / s ; q = rot90^-k q ; flip ; + (W/2,H/2)
  const k = ((st.rot % 4) + 4) % 4;
  const r90 = [[1, 0, 0, 1], [0, 1, -1, 0], [-1, 0, 0, -1], [0, -1, 1, 0]][k]; // inverso de girar k*90° no sentido horário
  const A = [ct / s, -sn / s, sn / s, ct / s];
  const mul = (a, b) => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3]];
  let M = mul(r90, A); if (st.flip) M = [-M[0], -M[1], M[2], M[3]];
  const tx = ox - T.w / 2, ty = oy - T.h / 2;
  const bx = M[0] * tx + M[1] * ty + W / 2, by = M[2] * tx + M[3] * ty + H / 2;
  // mat3 em ordem de colunas
  return new Float32Array([M[0], M[2], 0, M[1], M[3], 0, bx, by, 1]);
}
const tdims = (C, st) => (st.rot % 2 ? { w: C.doc.h, h: C.doc.w } : { w: C.doc.w, h: C.doc.h });
function cover(w, h, th) { const c = Math.abs(Math.cos(th)), s = Math.abs(Math.sin(th)); return Math.max((w * c + h * s) / w, (w * s + h * c) / h); }

const cropTool = {
  id: 'crop', tab: 'edit', label: 'Cortar', icon: 'crop', hint: 'Arraste os cantos. Dois dedos movem e dão zoom.',
  controls: [
    { type: 'buttons', options: [['rot', 'Girar', 'rotate'], ['flip', 'Espelhar', 'flip'], ['reset', 'Redefinir', 'reset']] },
    { type: 'chips', key: 'ratio', def: 'free', options: RATIOS },
    { type: 'slider', key: 'ang', label: 'Endireitar', min: -45, max: 45, def: 0, step: 0.5 },
  ],
  make: () => ({
    init(C) { this.st = { rot: 0, flip: false, ang: 0 }; this.fullRect(C); },
    fullRect(C) { const T = tdims(C, this.st); this.r = { x: 0, y: 0, w: T.w, h: T.h }; this.applyRatio(C); },
    ratio(C) {
      const v = C.params.ratio; if (v === 'free') return 0;
      if (v === 'orig') return C.doc.w / C.doc.h; const [a, b] = v.split(':').map(Number); return a / b;
    },
    applyRatio(C) {
      const k = this.ratio(C); if (!k) return; const T = tdims(C, this.st); const r = this.r;
      const cx = r.x + r.w / 2, cy = r.y + r.h / 2; let w = Math.min(r.w, T.w), h = w / k; if (h > Math.min(r.h, T.h) && r.h) { h = Math.min(r.h, T.h); w = h * k; }
      if (w > T.w) { w = T.w; h = w / k; } if (h > T.h) { h = T.h; w = h * k; }
      this.r = { x: clamp(cx - w / 2, 0, T.w - w), y: clamp(cy - h / 2, 0, T.h - h), w, h };
    },
    onParam(C, key) { if (key === 'ratio') { this.fullRect(C); } if (key === 'ang') this.st.ang = C.params.ang; },
    action(C, a) {
      if (a === 'rot') { this.st.rot = (this.st.rot + 1) % 4; this.fullRect(C); }
      else if (a === 'flip') this.st.flip = !this.st.flip;
      else { this.st = { rot: 0, flip: false, ang: 0 }; C.params.ang = 0; C.params.ratio = 'free'; C.rebuildPanel(); this.fullRect(C); }
      C.invalidate();
    },
    render(C) {
      const T = tdims(C, this.st); this.st.ang = C.params.ang || 0;
      if (!this.out || this.out.w !== T.w || this.out.h !== T.h) { C.E.free(this.out); this.out = C.E.tex(T.w, T.h); }
      return C.E.run(FS_XFORM, this.out, { uImg: C.cur, uM: mat(C, this.st), uBg: [0, 0, 0] });
    },
    final(C) {
      const r = this.r; const w = Math.max(1, Math.round(r.w)), h = Math.max(1, Math.round(r.h));
      const o = C.E.tex(w, h); C.E.run(FS_XFORM, o, { uImg: C.cur, uM: mat(C, this.st, Math.round(r.x), Math.round(r.y)), uBg: [0, 0, 0] });
      return o;
    },
    hit(C, p) {
      const r = this.r; const pts = { nw: [r.x, r.y], ne: [r.x + r.w, r.y], sw: [r.x, r.y + r.h], se: [r.x + r.w, r.y + r.h] };
      for (const [k, q] of Object.entries(pts)) { const s = C.toScreen(q[0], q[1]); if (Math.hypot(s[0] - p.sx, s[1] - p.sy) < 30) return k; }
      if (!this.ratio(C)) {
        const a = C.toScreen(r.x, r.y), b = C.toScreen(r.x + r.w, r.y + r.h);
        if (p.sx > a[0] && p.sx < b[0]) { if (Math.abs(p.sy - a[1]) < 20) return 'n'; if (Math.abs(p.sy - b[1]) < 20) return 's'; }
        if (p.sy > a[1] && p.sy < b[1]) { if (Math.abs(p.sx - a[0]) < 20) return 'w'; if (Math.abs(p.sx - b[0]) < 20) return 'e'; }
      }
      if (p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h) return 'move';
      return null;
    },
    down(C, p) { const h = this.hit(C, p); if (!h) return false; this.drag = { h, p, r: { ...this.r } }; return true; },
    move(C, p) {
      const d = this.drag; if (!d) return; const T = tdims(C, this.st); const k = this.ratio(C); const min = Math.max(24, 40 / C.view.s);
      const o = d.r; let x0 = o.x, y0 = o.y, x1 = o.x + o.w, y1 = o.y + o.h; const dx = p.x - d.p.x, dy = p.y - d.p.y;
      if (d.h === 'move') { const nx = clamp(o.x + dx, 0, T.w - o.w), ny = clamp(o.y + dy, 0, T.h - o.h); this.r = { ...o, x: nx, y: ny }; C.redraw(); return; }
      if (d.h.includes('w')) x0 = clamp(o.x + dx, 0, x1 - min); if (d.h.includes('e')) x1 = clamp(x1 + dx, x0 + min, T.w);
      if (d.h.includes('n')) y0 = clamp(o.y + dy, 0, y1 - min); if (d.h.includes('s')) y1 = clamp(y1 + dy, y0 + min, T.h);
      if (k && d.h.length === 2) {
        let w = x1 - x0, h = y1 - y0; if (w / h > k) w = h * k; else h = w / k;
        if (d.h.includes('w')) x0 = x1 - w; else x1 = x0 + w; if (d.h.includes('n')) y0 = y1 - h; else y1 = y0 + h;
      }
      this.r = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }; C.redraw();
    },
    up(C) { this.drag = null; C.redraw(); },
    overlay(C, g) {
      const r = this.r; const a = C.toScreen(r.x, r.y), b = C.toScreen(r.x + r.w, r.y + r.h);
      const T = tdims(C, this.st); const A = C.toScreen(0, 0), B = C.toScreen(T.w, T.h);
      g.save(); g.fillStyle = 'rgba(0,0,0,.58)'; g.beginPath(); g.rect(A[0], A[1], B[0] - A[0], B[1] - A[1]); g.rect(a[0], a[1], b[0] - a[0], b[1] - a[1]); g.fill('evenodd');
      g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 1;
      for (let i = 1; i < 3; i++) { const x = a[0] + (b[0] - a[0]) * i / 3, y = a[1] + (b[1] - a[1]) * i / 3; g.beginPath(); g.moveTo(x, a[1]); g.lineTo(x, b[1]); g.moveTo(a[0], y); g.lineTo(b[0], y); g.stroke(); }
      g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.strokeRect(a[0], a[1], b[0] - a[0], b[1] - a[1]);
      g.lineWidth = 4; g.lineCap = 'round'; const L = 18;
      for (const [x, y, sx, sy] of [[a[0], a[1], 1, 1], [b[0], a[1], -1, 1], [a[0], b[1], 1, -1], [b[0], b[1], -1, -1]]) { g.beginPath(); g.moveTo(x, y + sy * L); g.lineTo(x, y); g.lineTo(x + sx * L, y); g.stroke(); }
      g.restore();
    },
    dispose(C) { C.E.free(this.out); },
  }),
};

export const EDIT_TOOLS = [adjustTool, filterTool, bgTool, cropTool];
