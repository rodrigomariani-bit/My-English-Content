// Ferramentas de CORPO: deformações paramétricas com guias e o pincel "Moldar".
import { Field, addSlim, addBulge, stretchField, liquifyDab } from './warp.js';
import { Gizmo, mid, dist, clamp } from './tools-base.js';

const ok = (p, ...i) => p && i.every(k => p.pts[k] && p.pts[k].v > 0.35);
function frame(pose) {
  const P = pose.pts; const S = mid(P[11], P[12]), Hm = mid(P[23], P[24]);
  const len = Math.max(1, dist(S, Hm)); const d = { x: (Hm.x - S.x) / len, y: (Hm.y - S.y) / len };
  return { P, S, H: Hm, len, d, ang: Math.atan2(-d.x, d.y), sw: dist(P[11], P[12]), hj: dist(P[23], P[24]) };
}
const box = (cx, cy, hw, hh, ang = 0) => ({ kind: 'box', cx, cy, hw, hh, ang });
const ell = (cx, cy, hw, hh, ang = 0) => ({ kind: 'ellipse', cx, cy, hw, hh, ang });

// fábrica das ferramentas com guias
function shapeTool({ id, label, icon, hint, place, apply, slider, influence = true, noRotate = false, needsFace = false }) {
  return {
    id, tab: 'body', label, icon, hint, protect: true, people: true,
    controls: [{ type: 'slider', key: 'v', label: slider.label, min: slider.min, max: slider.max, def: slider.def ?? 0 }],
    make: () => ({
      async init(C) {
        let pose = null, faces = null;
        try { pose = await C.bodyPose(); } catch (e) { console.warn(e); }
        if (needsFace) { try { faces = await C.facesSel(); } catch (e) { console.warn(e); } }
        const r = place({ pose, faces, W: C.doc.w, H: C.doc.h });
        this.shapes = r.shapes;
        if (!r.auto) C.toast('Não achei o corpo sozinho. Arraste a guia até o lugar certo.');
        this.giz = new Gizmo(this.shapes, { influence, noRotate });
        this.F = new Field(C.doc.w, C.doc.h, 300);
      },
      render(C) {
        this.F.clear(); apply(this.F, this.shapes, C.params.v / 100);
        return (this.out = C.E.warp(C.cur, this.F, this.out, C.prot()));
      },
      down(C, p) { return this.giz.down(C, p); },
      move(C, p) { this.giz.move(C, p); },
      up(C) { this.giz.up(C); },
      overlay(C, g) { this.giz.draw(C, g); },
      dispose(C) { C.E.free(this.out, this.F.tex); },
    }),
  };
}

const slimBoxes = (k, flat) => (F, shapes, v) => {
  for (const s of shapes) {
    const ey = [-Math.sin(s.ang), Math.cos(s.ang)];
    addSlim(F, { ax: s.cx - ey[0] * s.hh, ay: s.cy - ey[1] * s.hh, bx: s.cx + ey[0] * s.hh, by: s.cy + ey[1] * s.hh, R: s.hw / 0.45, s: v * k, flat });
  }
};
const bulges = k => (F, shapes, v) => { for (const s of shapes) addBulge(F, { cx: s.cx, cy: s.cy, rx: s.hw, ry: s.hh, ang: s.ang, s: v * k }); };

function legShapes(f, W, H) {
  const out = [];
  for (const [h, k, a] of [[23, 25, 27], [24, 26, 28]]) {
    const P = f.P; const top = P[h]; let bot = P[a];
    if (!(bot && bot.v > 0.3)) { const kn = P[k]; if (!(kn && kn.v > 0.3)) continue; bot = { x: kn.x + (kn.x - top.x) * 0.9, y: kn.y + (kn.y - top.y) * 0.9 }; }
    const c = mid(top, bot); const L = dist(top, bot) / 2 * 1.04;
    const ang = Math.atan2(-(bot.x - top.x), bot.y - top.y);
    out.push(box(c.x, Math.min(c.y, H), Math.max(8, f.hj * 0.42), L, ang));
  }
  return out;
}

export const BODY_TOOLS = [
  shapeTool({
    id: 'waist', label: 'Cintura', icon: 'waist', hint: 'Ajuste a guia na cintura e deslize.',
    slider: { label: 'Afinar', min: -100, max: 100 },
    place({ pose, W, H }) {
      if (ok(pose, 11, 12, 23, 24)) {
        const f = frame(pose); const c = { x: f.S.x + (f.H.x - f.S.x) * 0.6, y: f.S.y + (f.H.y - f.S.y) * 0.6 };
        return { auto: true, shapes: [box(c.x, c.y, 0.5 * Math.max(1.35 * f.hj, 0.72 * f.sw), 0.2 * f.len, f.ang)] };
      }
      return { shapes: [box(W / 2, H * 0.5, W * 0.16, H * 0.07)] };
    },
    apply: slimBoxes(0.5, 0.3),
  }),
  shapeTool({
    id: 'hips', label: 'Quadril', icon: 'hips', hint: 'Para a direita: mais curva. Para a esquerda: afina.',
    slider: { label: 'Afinar ↔ Mais curva', min: -100, max: 100 },
    place({ pose, W, H }) {
      if (ok(pose, 11, 12, 23, 24)) {
        const f = frame(pose);
        return { auto: true, shapes: [box(f.H.x + f.d.x * 0.05 * f.len, f.H.y + f.d.y * 0.05 * f.len, 0.5 * Math.max(1.95 * f.hj, 0.98 * f.sw), 0.22 * f.len, f.ang)] };
      }
      return { shapes: [box(W / 2, H * 0.6, W * 0.2, H * 0.08)] };
    },
    apply: (F, shapes, v) => slimBoxes(0.45, 0.25)(F, shapes, -v),
  }),
  shapeTool({
    id: 'legs', label: 'Pernas', icon: 'legs', hint: 'Afina cada perna ao longo do eixo.',
    slider: { label: 'Afinar', min: -100, max: 100 },
    place({ pose, W, H }) {
      if (ok(pose, 11, 12, 23, 24)) { const s = legShapes(frame(pose), W, H); if (s.length) return { auto: true, shapes: s }; }
      return { shapes: [box(W * 0.43, H * 0.75, W * 0.06, H * 0.2), box(W * 0.57, H * 0.75, W * 0.06, H * 0.2)] };
    },
    apply: slimBoxes(0.45, 0.5),
  }),
  {
    id: 'stretch', tab: 'body', label: 'Alongar', icon: 'stretch', people: true, hint: 'Escolha a faixa entre as linhas (ex.: quadril até os pés).',
    controls: [{ type: 'slider', key: 'v', label: 'Alongar', min: -50, max: 100, def: 0 }],
    make: () => ({
      async init(C) {
        let pose = null; try { pose = await C.bodyPose(); } catch (e) { console.warn(e); }
        const H = C.doc.h; let y1 = H * 0.5, y2 = H * 0.95;
        if (ok(pose, 23, 24)) {
          const P = pose.pts; y1 = (P[23].y + P[24].y) / 2;
          const an = [P[27], P[28]].filter(p => p.v > 0.3); if (an.length) y2 = Math.min(H * 0.99, Math.max(...an.map(p => p.y)));
          else y2 = Math.min(H * 0.99, y1 + (H - y1) * 0.85);
        } else C.toast('Arraste as linhas para marcar a faixa a alongar.');
        this.lines = [{ kind: 'hline', y: y1, label: 'Início' }, { kind: 'hline', y: y2, label: 'Fim' }];
        this.giz = new Gizmo(this.lines);
      },
      render(C) {
        const [a, b] = this.lines.map(l => l.y).sort((x, y) => x - y);
        const F = stretchField(C.doc.w, C.doc.h, a, b, C.params.v / 100 * 0.35, 300);
        F.tex = this.ftex || null; const out = C.E.warp(C.cur, F, this.out); this.ftex = F.tex;
        return (this.out = out);
      },
      down(C, p) {
        if (!C.params.v) return this.giz.down(C, p);
        if (!this.warned) { this.warned = true; C.toast('Para mover as linhas, volte o controle a 0.'); }
        return false;
      },
      move(C, p) { this.giz.move(C, p); }, up(C) { this.giz.up(C); },
      overlay(C, g) { if (!C.params.v) this.giz.draw(C, g); },
      dispose(C) { C.E.free(this.out, this.ftex); },
    }),
  },
  shapeTool({
    id: 'arms', label: 'Braços', icon: 'arms', hint: 'Afina a parte de cima dos braços.',
    slider: { label: 'Afinar', min: -100, max: 100 },
    place({ pose, W, H }) {
      if (ok(pose, 11, 12)) {
        const f = frame(pose); const out = [];
        for (const [a, b] of [[11, 13], [12, 14]]) {
          const A = f.P[a], B = f.P[b]; if (!(B && B.v > 0.3)) continue;
          const c = mid(A, B); out.push(box(c.x, c.y, Math.max(6, f.sw * 0.13), dist(A, B) / 2 * 1.05, Math.atan2(-(B.x - A.x), B.y - A.y)));
        }
        if (out.length) return { auto: true, shapes: out };
      }
      return { shapes: [box(W * 0.3, H * 0.4, W * 0.04, H * 0.1), box(W * 0.7, H * 0.4, W * 0.04, H * 0.1)] };
    },
    apply: slimBoxes(0.45, 0.4),
  }),
  shapeTool({
    id: 'shoulders', label: 'Ombros', icon: 'shoulders', hint: 'Estreita ou alarga os ombros.',
    slider: { label: 'Estreitar', min: -100, max: 100 },
    place({ pose, W, H }) {
      if (ok(pose, 11, 12)) { const P = pose.pts; const c = mid(P[11], P[12]); const sw = dist(P[11], P[12]); const tl = ok(pose, 23, 24) ? frame(pose).len : sw * 1.4;
        let a = Math.atan2(P[11].y - P[12].y, P[11].x - P[12].x); if (a > Math.PI / 2) a -= Math.PI; if (a < -Math.PI / 2) a += Math.PI;
        return { auto: true, shapes: [box(c.x, c.y + tl * 0.02, sw * 0.62, tl * 0.14, a)] }; }
      return { shapes: [box(W / 2, H * 0.3, W * 0.2, H * 0.06)] };
    },
    apply: slimBoxes(0.4, 0.3),
  }),
  shapeTool({
    id: 'bust', label: 'Busto', icon: 'bust', hint: 'Ajuste os dois círculos e deslize.', influence: false,
    slider: { label: 'Volume', min: -100, max: 100 },
    place({ pose, W, H }) {
      if (ok(pose, 11, 12, 23, 24)) {
        const f = frame(pose); const ex = { x: f.d.y, y: -f.d.x }; const out = [];
        for (const sg of [-1, 1]) { const cx = f.S.x + f.d.x * f.len * 0.34 + ex.x * f.sw * 0.24 * sg, cy = f.S.y + f.d.y * f.len * 0.34 + ex.y * f.sw * 0.24 * sg; out.push(ell(cx, cy, f.sw * 0.25, f.sw * 0.25, f.ang)); }
        return { auto: true, shapes: out };
      }
      return { shapes: [ell(W * 0.43, H * 0.38, W * 0.07, W * 0.07), ell(W * 0.57, H * 0.38, W * 0.07, W * 0.07)] };
    },
    apply: bulges(0.42),
  }),
  shapeTool({
    id: 'volume', label: 'Volume', icon: 'volume', hint: 'Bumbum, braço, quadril… posicione o círculo e deslize.', influence: false,
    slider: { label: 'Reduzir ↔ Ampliar', min: -100, max: 100 },
    place({ pose, W, H }) {
      if (ok(pose, 11, 12, 23, 24)) { const f = frame(pose); return { auto: true, shapes: [ell(f.H.x, f.H.y, f.sw * 0.35, f.sw * 0.35, f.ang)] }; }
      return { auto: true, shapes: [ell(W / 2, H / 2, Math.min(W, H) * 0.15, Math.min(W, H) * 0.15)] };
    },
    apply: bulges(0.42),
  }),
  shapeTool({
    id: 'head', label: 'Cabeça', icon: 'head', hint: 'Diminui (ou aumenta) a cabeça para equilibrar a proporção.', influence: false, needsFace: true,
    slider: { label: 'Diminuir ↔ Aumentar', min: -100, max: 100 },
    place({ pose, faces, W, H }) {
      if (faces && faces.length) {
        return { auto: true, shapes: faces.map(fi => { const ang = Math.atan2(fi.ex[1], fi.ex[0]); return ell(fi.c[0] - fi.down[0] * fi.h * 0.12, fi.c[1] - fi.down[1] * fi.h * 0.12, fi.w * 0.85, fi.h * 0.95, ang); }) };
      }
      if (ok(pose, 0, 7, 8)) { const P = pose.pts; const ew = dist(P[7], P[8]); return { auto: true, shapes: [ell(P[0].x, P[0].y - ew * 0.25, ew * 0.95, ew * 1.2)] }; }
      return { shapes: [ell(W / 2, H * 0.2, W * 0.12, W * 0.15)] };
    },
    apply: bulges(0.35),
  }),
  {
    id: 'liquify', tab: 'body', label: 'Moldar', icon: 'liquify', protect: true, people: true, keepOnPeople: true, hint: 'Arraste com um dedo para moldar. Dois dedos movem e dão zoom.',
    controls: [
      { type: 'seg', key: 'mode', def: 'push', options: [['push', 'Empurrar'], ['bloat', 'Ampliar'], ['pinch', 'Reduzir'], ['restore', 'Restaurar']] },
      { type: 'slider', key: 'size', label: 'Tamanho', min: 10, max: 100, def: 45, brush: true },
      { type: 'slider', key: 'force', label: 'Força', min: 5, max: 100, def: 55 },
    ],
    make: () => ({
      init(C) { this.F = new Field(C.doc.w, C.doc.h, 420); this.old = new Float32Array(this.F.d.length); this.hist = []; this.redo = []; },
      render(C) { return (this.out = C.E.warp(C.cur, this.F, this.out, C.prot())); },
      dab(C, p, dx = 0, dy = 0) {
        this.old.set(this.F.d);
        const k = C.params.force / 100; const mode = C.params.mode;
        liquifyDab(this.F, this.old, mode, p.x, p.y, C.brushR(), mode === 'push' ? 0.35 + 0.65 * k : mode === 'restore' ? 0.25 * k + 0.05 : 0.15 + 0.6 * k, dx, dy);
      },
      down(C, p) {
        this.hist.push(this.F.d.slice()); if (this.hist.length > 30) this.hist.shift(); this.redo = [];
        this.last = p; C.cursor = p;
        if (C.params.mode !== 'push') {
          const loop = () => { if (!this.last) return; this.dab(C, this.last); C.invalidate(); this.raf = requestAnimationFrame(loop); };
          loop();
        }
        C.redraw(); return true;
      },
      move(C, p) {
        if (!this.last) return; C.cursor = p;
        if (C.params.mode === 'push') {
          const dx = p.x - this.last.x, dy = p.y - this.last.y; const step = C.brushR() * 0.2; const n = Math.max(1, Math.ceil(Math.hypot(dx, dy) / step));
          for (let i = 1; i <= n; i++) this.dab(C, { x: this.last.x + dx * i / n, y: this.last.y + dy * i / n }, dx / n, dy / n);
        } else if (C.params.mode === 'restore') this.dab(C, p);
        this.last = p; C.invalidate();
      },
      up(C) { this.last = null; cancelAnimationFrame(this.raf); C.cursor = null; C.redraw(); },
      cancel(C) { this.up(C); const s = this.hist.pop(); if (s) this.F.d.set(s); C.invalidate(); },
      canUndo() { return this.hist.length > 0; }, canRedo() { return this.redo.length > 0; },
      undo(C) { const s = this.hist.pop(); if (s) { this.redo.push(this.F.d.slice()); this.F.d.set(s); C.invalidate(); } },
      redoStep(C) { const s = this.redo.pop(); if (s) { this.hist.push(this.F.d.slice()); this.F.d.set(s); C.invalidate(); } },
      dirty() { return this.hist.length > 0; },
      dispose(C) { this.up(C); C.E.free(this.out, this.F.tex); },
    }),
  },
];

export { clamp };
