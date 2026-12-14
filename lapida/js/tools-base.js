// Peças comuns das ferramentas: guias arrastáveis, combinação de máscaras, utilidades.
import { HDR, FS_COPY as FS_COPY_ } from './gl.js';
import { BrushMask } from './face.js';

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const hexToRgb = h => { const n = parseInt(h.slice(1), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; };

// ---------- Guias (caixa / elipse / linha) ----------
// shape: {kind:'box'|'ellipse', cx, cy, hw, hh, ang}  |  {kind:'hline', y, label}
const HANDLE = 26; // raio de toque (px de tela)

export class Gizmo {
  constructor(shapes, opts = {}) { this.shapes = shapes; this.drag = null; this.opts = opts; this.active = null; }
  axes(s) { const c = Math.cos(s.ang || 0), n = Math.sin(s.ang || 0); return { ex: [c, n], ey: [-n, c] }; }
  handles(C, s) {
    if (s.kind === 'hline') return [{ t: 'y', x: C.doc.w, y: s.y }];
    const { ex, ey } = this.axes(s); const k = 40 / C.view.s;
    const hs = [
      { t: 'w', x: s.cx + ex[0] * s.hw, y: s.cy + ex[1] * s.hw },
      { t: 'h', x: s.cx + ey[0] * s.hh, y: s.cy + ey[1] * s.hh },
    ];
    if (!this.opts.noRotate) hs.push({ t: 'r', x: s.cx - ey[0] * (s.hh + k), y: s.cy - ey[1] * (s.hh + k) });
    return hs;
  }
  inside(s, x, y) {
    const { ex, ey } = this.axes(s); const dx = x - s.cx, dy = y - s.cy;
    const u = (dx * ex[0] + dy * ex[1]) / s.hw, v = (dx * ey[0] + dy * ey[1]) / s.hh;
    return s.kind === 'ellipse' ? u * u + v * v <= 1.1 : Math.abs(u) <= 1.05 && Math.abs(v) <= 1.05;
  }
  down(C, p) {
    let best = null, bd = HANDLE;
    for (const s of this.shapes) {
      // o centro também concorre: em zoom pequeno as alças ficam perto dele
      const cands = s.kind === 'hline' ? this.handles(C, s) : [{ t: 'm', x: s.cx, y: s.cy }, ...this.handles(C, s)];
      for (const h of cands) {
        const q = C.toScreen(h.x, h.y); const d = Math.hypot(q[0] - p.sx, q[1] - p.sy);
        if (d < bd) { bd = d; best = { s, t: h.t }; }
      }
    }
    if (!best) for (const s of this.shapes) {
      if (s.kind === 'hline') { const q = C.toScreen(0, s.y); if (Math.abs(q[1] - p.sy) < 22) { best = { s, t: 'y' }; break; } }
      else if (this.inside(s, p.x, p.y)) { best = { s, t: 'm' }; break; }
    }
    if (!best) return false;
    this.drag = { ...best, x: p.x, y: p.y, cx: best.s.cx, cy: best.s.cy };
    this.active = best.s; C.redraw();
    return true;
  }
  move(C, p) {
    const d = this.drag; if (!d) return; const s = d.s; const min = 6 / C.view.s + 4;
    if (d.t === 'm') { s.cx = d.cx + p.x - d.x; s.cy = d.cy + p.y - d.y; }
    else if (d.t === 'y') { s.y = clamp(p.y, 0, C.doc.h); }
    else {
      const { ex, ey } = this.axes(s); const dx = p.x - s.cx, dy = p.y - s.cy;
      if (d.t === 'w') s.hw = Math.max(min, Math.abs(dx * ex[0] + dy * ex[1]));
      else if (d.t === 'h') s.hh = Math.max(min, Math.abs(dx * ey[0] + dy * ey[1]));
      else if (d.t === 'r') s.ang = Math.atan2(dy, dx) + Math.PI / 2;
    }
    this.opts.onChange?.(s); C.invalidate();
  }
  up(C) { this.drag = null; C.redraw(); }

  draw(C, g) {
    const acc = '#ff6b81';
    for (const s of this.shapes) {
      const on = this.active === s;
      g.save();
      g.lineWidth = 1.6; g.shadowColor = 'rgba(0,0,0,.55)'; g.shadowBlur = 4;
      if (s.kind === 'hline') {
        const a = C.toScreen(0, s.y), b = C.toScreen(C.doc.w, s.y);
        g.strokeStyle = 'rgba(255,255,255,.9)'; g.setLineDash([8, 6]);
        g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); g.setLineDash([]);
        if (s.label) { g.fillStyle = '#fff'; g.font = '600 13px -apple-system, system-ui, sans-serif'; g.fillText(s.label, a[0] + 10, a[1] - 8); }
      } else {
        const { ex, ey } = this.axes(s);
        const P = (u, v) => C.toScreen(s.cx + ex[0] * u + ey[0] * v, s.cy + ex[1] * u + ey[1] * v);
        // área de influência (mais clara)
        if (s.kind === 'box' && this.opts.influence) {
          const R = s.hw / 0.45; g.strokeStyle = 'rgba(255,255,255,.22)'; g.setLineDash([3, 6]);
          g.beginPath(); [P(-R, -s.hh), P(R, -s.hh), P(R, s.hh), P(-R, s.hh)].forEach((q, i) => i ? g.lineTo(...q) : g.moveTo(...q)); g.closePath(); g.stroke();
          g.setLineDash([]);
        }
        g.strokeStyle = on ? acc : 'rgba(255,255,255,.92)';
        g.beginPath();
        if (s.kind === 'ellipse') { for (let i = 0; i <= 48; i++) { const a = i / 48 * Math.PI * 2; const q = P(Math.cos(a) * s.hw, Math.sin(a) * s.hh); i ? g.lineTo(...q) : g.moveTo(...q); } }
        else { [P(-s.hw, -s.hh), P(s.hw, -s.hh), P(s.hw, s.hh), P(-s.hw, s.hh)].forEach((q, i) => i ? g.lineTo(...q) : g.moveTo(...q)); g.closePath(); }
        g.stroke();
        if (s.kind === 'box' && this.opts.axis !== false) { g.setLineDash([2, 5]); g.beginPath(); g.moveTo(...P(0, -s.hh)); g.lineTo(...P(0, s.hh)); g.stroke(); g.setLineDash([]); }
        // ligação do botão de giro
        if (!this.opts.noRotate) { const r = this.handles(C, s)[2]; const a = P(0, -s.hh), b = C.toScreen(r.x, r.y); g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.stroke(); }
      }
      g.shadowBlur = 6;
      for (const h of this.handles(C, s)) {
        const q = C.toScreen(h.x, h.y); const hx = s.kind === 'hline' ? Math.min(q[0], C.screenW - 28) : q[0];
        g.fillStyle = '#fff'; g.beginPath(); g.arc(hx, q[1], h.t === 'r' ? 7 : 8.5, 0, Math.PI * 2); g.fill();
        g.shadowBlur = 0; g.fillStyle = h.t === 'r' ? '#222' : acc; g.beginPath(); g.arc(hx, q[1], h.t === 'r' ? 2.5 : 3.5, 0, Math.PI * 2); g.fill(); g.shadowBlur = 6;
      }
      g.restore();
    }
  }
}

// ---------- Máscara = (auto ∪ pincel) − borracha ----------
const FS_COMBINE = HDR + `
uniform sampler2D uAuto, uAdd, uErase; uniform float uHasAuto; uniform vec2 uOut;
void main(){ vec2 uv = gl_FragCoord.xy / uOut;
  float a = uHasAuto > 0.5 ? texture(uAuto, uv).r : 0.;
  float m = clamp(a + texture(uAdd, uv).r, 0., 1.) * (1. - texture(uErase, uv).r);
  outColor = vec4(m, m, m, 1.); }`;

export class PaintableMask {
  constructor(C) { this.C = C; this.add = null; this.erase = null; this.out = null; this.dirty = true; this.undo = []; }
  ensure() {
    const { E, doc } = this.C;
    if (!this.add) { this.add = new BrushMask(E, doc.w, doc.h, 0.5); this.erase = new BrushMask(E, doc.w, doc.h, 0.5); }
  }
  begin() { this.ensure(); this.undo.push([this.add.snapshot(), this.erase.snapshot()]); if (this.undo.length > 25) this.undo.shift(); }
  cancel() { const s = this.undo.pop(); if (s) { this.add.restore(s[0]); this.erase.restore(s[1]); this.dirty = true; } }
  stroke(mode, x0, y0, x1, y1, r) {
    this.ensure();
    if (mode === 'paint') { this.add.line(x0, y0, x1, y1, r, 1, 0.45); this.erase.line(x0, y0, x1, y1, r, -1, 0.45); }
    else { this.erase.line(x0, y0, x1, y1, r, 1, 0.45); this.add.line(x0, y0, x1, y1, r, -1, 0.45); }
    this.dirty = true;
  }
  dab(mode, x, y, r) { this.stroke(mode, x, y, x, y, r); }
  mask(auto) {
    if (!this.add) return auto;
    if (this.dirty || this._auto !== auto) {
      const { E } = this.C; const a = this.add.sync(), e = this.erase.sync();
      const w = a.w, h = a.h;
      if (!this.out) this.out = E.tex(w, h, 'rgba');
      E.run(FS_COMBINE, this.out, { uAuto: auto || E.dummy, uHasAuto: auto ? 1 : 0, uAdd: a, uErase: e });
      this.dirty = false; this._auto = auto;
    }
    return this.out;
  }
  dispose() { const { E } = this.C; this.add?.dispose(); this.erase?.dispose(); E.free(this.out); }
}

// Pincel genérico: traço com o dedo, cancelável quando entra o segundo dedo.
export function brushHandlers(get) {
  let last = null;
  return {
    down(C, p) { const pm = get(C); if (!pm) return false; pm.begin(); last = p; pm.dab(C.params.mode, p.x, p.y, C.brushR()); C.cursor = p; C.invalidate(); return true; },
    move(C, p) { const pm = get(C); if (!last || !pm) return; pm.stroke(C.params.mode, last.x, last.y, p.x, p.y, C.brushR()); last = p; C.cursor = p; C.invalidate(); },
    up(C) { last = null; C.cursor = null; C.redraw(); },
    cancel(C) { const pm = get(C); last = null; C.cursor = null; pm?.cancel(); C.invalidate(); },
  };
}

// Amostra a média de cor (0..1) de pontos da imagem atual.
export function sampleMean(C, points, r = 2) {
  const px = C.pixels(), W = C.doc.w, H = C.doc.h; let s = [0, 0, 0], n = 0;
  for (const p of points) {
    const x0 = Math.round(p[0]), y0 = Math.round(p[1]);
    for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) {
      const x = x0 + i, y = y0 + j; if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const k = (y * W + x) * 4; s[0] += px[k]; s[1] += px[k + 1]; s[2] += px[k + 2]; n++;
    }
  }
  return n ? s.map(v => v / n / 255) : null;
}

export const lumOf = c => c[0] * 0.299 + c[1] * 0.587 + c[2] * 0.114;

export class UserError extends Error {}

// Ferramenta de efeito com máscara automática + pincel/borracha.
export function fxTool({ id, tab, label, icon, hint, fx, controls = [], paint = true, people = tab !== 'edit', noAuto = 'Não encontrei a área automaticamente. Pinte com o dedo.' }) {
  const ctl = paint ? [
    { type: 'seg', key: 'mode', def: 'auto', options: [['auto', 'Auto'], ['paint', 'Pincel'], ['erase', 'Borracha']] },
    ...controls,
    { type: 'slider', key: 'size', label: 'Tamanho do pincel', min: 8, max: 100, def: 35, brush: true, show: p => p.mode !== 'auto' },
  ] : controls;
  return {
    id, tab, label, icon, hint, controls: ctl, people,
    make() {
      const T = {
        async init(C) {
          this.st = await fx.prepare(C);
          if (paint) this.pm = new PaintableMask(C);
          if (!this.st.mask) {
            if (!paint) throw new UserError(noAuto);
            C.params.mode = 'paint'; C.rebuildPanel(); C.toast(noAuto);
          }
          this.brush = brushHandlers(C2 => C2.params.mode !== 'auto' ? this.pm : null);
        },
        render(C) {
          const m = this.pm ? this.pm.mask(this.st.mask) : this.st.mask;
          if (!m && !fx.noMask) return C.cur;
          if (!this.out || this.out.w !== C.doc.w || this.out.h !== C.doc.h) { C.E.free(this.out); this.out = C.E.tex(C.doc.w, C.doc.h); }
          fx.apply(C, this.st, C.cur, this.out, C.params, m);
          return this.out;
        },
        maskOverlay(C) { return paint && C.params.mode !== 'auto' ? this.pm.mask(this.st.mask) : null; },
        down(C, p) { return this.brush.down(C, p); },
        move(C, p) { this.brush.move(C, p); },
        up(C) { this.brush.up(C); },
        cancel(C) { this.brush.cancel(C); },
        canUndo() { return !!(this.pm && this.pm.undo.length); },
        undo(C) { this.pm.cancel(); C.invalidate(); },
        dispose(C) { fx.dispose?.(C, this.st); this.pm?.dispose(); C.E.free(this.out); },
      };
      return T;
    },
  };
}

// Refina uma máscara de baixa resolução seguindo as bordas da foto.
const FS_REFINE = HDR + `
uniform sampler2D uImg, uMask, uGuide; uniform vec2 uMaskSize; uniform vec2 uOut; uniform float uSig;
void main(){
  vec2 uv = gl_FragCoord.xy / uOut; vec3 c = texture(uImg, uv).rgb;
  vec2 mp = uv * uMaskSize - 0.5; vec2 b = floor(mp);
  float acc = 0., ws = 0.;
  for (int j = -2; j <= 3; j++) for (int i = -2; i <= 3; i++) {
    vec2 t = b + vec2(float(i), float(j)); vec2 tuv = (t + 0.5) / uMaskSize;
    float m = texture(uMask, tuv).r; vec3 g = texture(uGuide, tuv).rgb; vec2 d = t - mp; vec3 dc = g - c;
    float w = exp(-dot(d, d) / 3.0 - dot(dc, dc) / uSig); acc += m * w; ws += w;
  }
  float m = acc / max(ws, 1e-6); outColor = vec4(m, m, m, 1.);
}`;

export function refineMask(C, data, w, h, scale = 1) {
  const E = C.E; const low = E.tex(w, h, 'r8', data);
  let g = C.cur, owned = false;
  while (g.w > w * 2 && g.h > h * 2) { const d = E.down2(g); if (owned) E.free(g); g = d; owned = true; }
  const guide = E.run(FS_COPY_, E.tex(w, h), { uSrc: g }); if (owned) E.free(g);
  const out = E.tex(Math.round(C.doc.w * scale), Math.round(C.doc.h * scale), 'r8');
  E.run(FS_REFINE, out, { uImg: C.cur, uMask: low, uGuide: guide, uMaskSize: [w, h], uSig: 0.02 });
  E.free(low, guide);
  return out;
}
