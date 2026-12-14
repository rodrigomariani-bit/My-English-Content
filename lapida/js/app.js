// Lapida — app principal: visualizador, gestos, sessões de ferramenta, histórico e exportação.
import { Engine, FS_PLATE } from './gl.js';
import { detectFaces, detectPose, segment, warmup } from './detect.js';
import { faceInfo } from './face.js';
import { UserError, clamp, refineMask } from './tools-base.js';
import { buildPeople, ownerAt, personMask, fillMap } from './people.js';
import { BODY_TOOLS } from './tools-body.js';
import { FACE_TOOLS } from './tools-face.js';
import { SKIN_TOOLS } from './tools-skin.js';
import { EDIT_TOOLS } from './tools-edit.js';
import { icon } from './icons.js';
import * as store from './store.js';

const $ = (s, r = document) => r.querySelector(s);
const h = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const nextFrame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 20)));

const TABS = [['body', 'Corpo'], ['face', 'Rosto'], ['skin', 'Pele'], ['edit', 'Editar']];
const TOOLS = [...BODY_TOOLS, ...FACE_TOOLS, ...SKIN_TOOLS, ...EDIT_TOOLS];
const LS = 'lapida.settings';
const settings = Object.assign({ res: 2560, fmt: 'jpeg', tab: 'body', protect: true }, (() => { try { return JSON.parse(localStorage.getItem(LS)) || {}; } catch (e) { return {}; } })());
const saveSettings = () => { try { localStorage.setItem(LS, JSON.stringify(settings)); } catch (e) { /* sem armazenamento */ } };
const BUDGET = 380e6; // bytes de histórico

// ---------- estado ----------
const glc = $('#gl'), ov = $('#ov'), og = ov.getContext('2d');
let E = null, doc = null, cur = null, orig = null;
const HIST = { list: [], idx: -1 };
let S = null;
let view = { s: 1, cx: 0, cy: 0 }, anim = null, fitted = true, shown = { w: 0, h: 0 };
let out = null, dirty = true, comparing = false, raf = 0, sizePreview = false;
let area = { x: 0, y: 0, w: 1, h: 1 }, dpr = 1;
// pessoas: selPt = ponto dentro da pessoa escolhida (null = todas); prot = fundo travado pronto
let selPt = null, prot = null, flashUntil = 0, hintedPeople = false;

// ---------- contexto entregue às ferramentas ----------
const C = {
  get E() { return E; }, get doc() { return doc; }, get cur() { return cur; }, get view() { return view; },
  get params() { return S ? S.params : {}; }, get screenW() { return innerWidth; },
  cursor: null,
  pixels: () => HIST.list[HIST.idx].px,
  toScreen: (x, y) => [(x - shown.w / 2) * view.s + view.cx, (y - shown.h / 2) * view.s + view.cy],
  toImage: (sx, sy) => [(sx - view.cx) / view.s + shown.w / 2, (sy - view.cy) / view.s + shown.h / 2],
  invalidate() { dirty = true; schedule(); },
  redraw() { schedule(); },
  toast: m => toast(m),
  rebuildPanel: () => buildPanel(),
  brushR: () => (6 + (S?.params.size ?? 35) * 1.05) / view.s,
  pose: () => memo('pose', 'Encontrando o corpo…', () => detectPose(docCanvas())),
  faces: () => memo('faces', 'Encontrando o rosto…', async () => {
    let f = await detectFaces(docCanvas(), null);
    // sem rosto, ou com pessoas já encontradas: procura o rosto de cada corpo
    if (!f.length || entry().cache.pose) { const pose = await C.pose().catch(() => null); if (pose) f = await detectFaces(docCanvas(), pose, f); }
    return f.map(faceInfo);
  }),
  seg: () => memo('seg', 'Separando pele, cabelo e fundo…', () => segment(docCanvas())),
  // pessoas separadas (rótulos por pixel), cada uma com sua pose quando houver
  people: () => memo('people', 'Separando as pessoas…', async () => {
    const seg = await C.seg(); if (!seg) return null;
    let pose = null; try { pose = await C.pose(); } catch (e) { console.warn(e); }
    const pp = buildPeople(seg, pose, doc.w, doc.h); entry().cache.peopleV = pp; return pp;
  }),
  peopleNow: () => (entry() && entry().cache.peopleV) || null,
  // pose da pessoa escolhida (ou a principal)
  async bodyPose() {
    const pp = await C.people().catch(() => null); const id = selIdOf(pp);
    if (id) { const P = pp.list[id - 1]; return P.pts ? { pts: P.pts } : null; }
    return C.pose();
  },
  // rostos só da pessoa escolhida
  async facesSel() {
    const faces = await C.faces();
    if (faces.length < 2 && !selPt) return faces;
    const pp = await C.people().catch(() => null); const id = selIdOf(pp);
    if (!id) return faces;
    return faces.filter(fi => ownerAt(pp, fi.c[0], fi.c[1], doc.w, doc.h) === id);
  },
  // segmentação recortada na pessoa escolhida
  async segSel() {
    const seg = await C.seg(); if (!seg || !selPt) return seg;
    const pp = await C.people().catch(() => null); const id = selIdOf(pp); if (!id) return seg;
    const c = entry().cache, k = 'segSel' + id;
    if (!c[k]) c[k] = { ...seg, person: personMask(pp, seg, id), skin: personMask(pp, seg, id, seg.skin), hair: personMask(pp, seg, id, seg.hair) };
    return c[k];
  },
  // fundo travado ativo para a ferramenta aberta (ou null)
  prot: () => (settings.protect && S && S.def.protect && prot && !prot.none && prot.e === entry() && prot.key === selIdOf(C.peopleNow())) ? prot : null,
};

function selIdOf(pp) {
  if (!selPt || !pp || pp.list.length < 2) return 0;
  return ownerAt(pp, selPt[0], selPt[1], doc.w, doc.h);
}

// ---------- fundo travado ----------
function freeProt() { if (prot) { E.free(prot.mask, prot.plate); prot = null; } }
async function ensureProtection() {
  if (!settings.protect || !S || !S.def.protect || !doc) return null;
  const e = entry();
  let seg = null; try { seg = await C.seg(); } catch (er) { console.warn(er); }
  if (!seg || entry() !== e) return null;
  let pp = null; if (selPt) pp = await C.people().catch(() => null);
  const id = selIdOf(pp);
  if (prot && prot.e === e && prot.key === id) return prot;
  freeProt();
  const end = busy('Travando o fundo…');
  try {
    await nextFrame();
    const soft = id ? personMask(pp, seg, id) : seg.person;
    const fm = fillMap(soft, seg.w, seg.h);
    if (!fm) { prot = { e, key: id, none: true }; return prot; }
    const mask = refineMask(C, soft, seg.w, seg.h, 1);
    const mt = E.tex(seg.w, seg.h, 'rg32f', fm.map), wt = E.tex(seg.w, seg.h, 'r8', fm.wgt);
    const plate = E.run(FS_PLATE, E.tex(doc.w, doc.h), { uImg: cur, uMap: mt, uMask: mask, uWgt: wt });
    E.free(mt, wt);
    prot = { e, key: id, mask, plate };
  } finally { end(); }
  return prot;
}
function flash() { flashUntil = performance.now() + 900; schedule(); setTimeout(schedule, 950); }

async function toggleLock() {
  if (!S || !S.ready) return;
  settings.protect = !settings.protect; saveSettings();
  if (settings.protect) {
    toast('Fundo travado: só a pessoa se mexe.');
    try { await ensureProtection(); } catch (e) { console.warn(e); }
    if (C.prot()) flash(); else if (prot && prot.none) toast('Não encontrei uma pessoa para separar do fundo.');
  } else { freeProt(); toast('Fundo livre: a deformação também move o fundo.'); }
  dirty = true; buildPanel(); schedule();
}

// recria a ferramenta aberta (mesmos controles) para valer a nova pessoa
async function reinitTool() {
  const s = S; if (!s) return false;
  s.ready = false; renderDock();
  try { s.tool.dispose?.(C); } catch (e) { console.warn(e); }
  s.tool = s.def.make();
  try {
    await s.tool.init?.(C);
    if (s.def.protect) await ensureProtection();
    if (S !== s) { s.tool.dispose?.(C); return true; }
    s.ready = true; dirty = true; buildPanel(); schedule(); return true;
  } catch (e) {
    console.warn(e); try { s.tool.dispose?.(C); } catch (er) { /* */ }
    s.tool = s.def.make(); return false;
  }
}

async function choosePerson(id) {
  const pp = C.peopleNow(); if (!pp || !S || !S.ready) return;
  const before = selPt, s = S, oldId = selIdOf(pp);
  if (id && id === oldId) id = 0; // tocar de novo na mesma pessoa volta para "Todos"
  if (id === oldId) return;
  const P = id ? pp.list[id - 1] : null; if (id && !P) return;
  selPt = P ? P.pt.slice() : null;
  if (s.def.keepOnPeople) { if (s.def.protect) await ensureProtection(); }
  else if (!(await reinitTool())) {
    selPt = before;
    toast(id ? `Não achei ${s.def.tab === 'body' ? 'o corpo' : 'o rosto'} da pessoa ${id} para esta ferramenta.` : 'Não deu para aplicar em todos.');
    if (!(await reinitTool()) && S === s) { S = null; freeProt(); renderDock(); }
  }
  if (S === s && C.prot()) flash();
  dirty = true; if (S === s && s.ready) buildPanel(); schedule();
}

// números sobre cada pessoa
function badges() {
  const pp = S && S.ready && S.def.people && !comparing ? C.peopleNow() : null;
  if (!pp || pp.list.length < 2) return [];
  const id = selIdOf(pp);
  return pp.list.map(P => { const q = C.toScreen(P.top[0], P.top[1]); return { id: P.id, on: P.id === id, x: clamp(q[0], area.x + 16, area.x + area.w - 16), y: clamp(q[1] - 20, area.y + 16, area.y + area.h - 16) }; });
}
function badgeHit(p) { for (const b of badges()) if (Math.hypot(b.x - p.sx, b.y - p.sy) < 22) return b.id; return null; }

// ---------- detecção com cache por estado do histórico ----------
const entry = () => HIST.list[HIST.idx];
function docCanvas() {
  const e = entry();
  if (!e.cache.canvas) {
    for (const o of HIST.list) if (o !== e && o.cache.canvas) { o.cache.canvas.width = 0; delete o.cache.canvas; }
    const cv = document.createElement('canvas'); cv.width = e.w; cv.height = e.h;
    cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(e.px.buffer, e.px.byteOffset, e.px.length), e.w, e.h), 0, 0);
    e.cache.canvas = cv;
  }
  return e.cache.canvas;
}
function memo(key, msg, fn) {
  const c = entry().cache; if (c[key]) return c[key];
  let first = false; try { first = !localStorage.getItem('lapida.ai'); } catch (e) { /* */ }
  const p = c[key] = (async () => {
    const end = busy(first ? 'Preparando a IA no aparelho… (só na primeira vez)' : msg, true);
    try { await nextFrame(); const r = await fn(); try { localStorage.setItem('lapida.ai', '1'); } catch (e) { /* */ } return r; }
    finally { end(); }
  })();
  p.catch(() => { if (c[key] === p) delete c[key]; });
  return p;
}

// ---------- UI básica ----------
let toastT = 0;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 3400);
}
let busyN = 0, busyT = 0;
function busy(msg, now = false) {
  busyN++; $('#busyMsg').textContent = msg;
  if (busyN === 1) { clearTimeout(busyT); if (now) $('#busy').classList.add('on'); else busyT = setTimeout(() => $('#busy').classList.add('on'), 140); }
  let done = false;
  return () => { if (done) return; done = true; if (--busyN <= 0) { busyN = 0; clearTimeout(busyT); $('#busy').classList.remove('on'); } };
}

function sheet(html, { onClose } = {}) {
  const sh = $('#sheet'); sh.innerHTML = `<div class="sh-bg"></div><div class="sh-card" role="dialog" aria-modal="true"><div class="sh-grab"></div>${html}</div>`;
  sh.classList.add('on');
  const close = () => { sh.classList.remove('on'); onClose?.(); setTimeout(() => { if (!sh.classList.contains('on')) sh.innerHTML = ''; }, 300); };
  $('.sh-bg', sh).onclick = close;
  sh.querySelectorAll('[data-close]').forEach(b => { b.onclick = close; });
  return { el: $('.sh-card', sh), close };
}
function confirmSheet(title, text, ok, cancel = 'Cancelar') {
  return new Promise(res => {
    const s = sheet(`<h2>${esc(title)}</h2><p class="muted">${esc(text)}</p><div class="sh-row"><button class="btn" data-close>${esc(cancel)}</button><button class="btn danger" id="cfOk">${esc(ok)}</button></div>`, { onClose: () => res(false) });
    $('#cfOk').onclick = () => { res(true); s.close(); };
  });
}

// ---------- layout e visualização ----------
function layout() {
  if (!E) return;
  dpr = Math.min(window.devicePixelRatio || 1, 3);
  const W = innerWidth, Hh = innerHeight;
  E.resize(W, Hh, dpr);
  ov.width = Math.round(W * dpr); ov.height = Math.round(Hh * dpr); og.setTransform(dpr, 0, 0, dpr, 0, 0);
  const t = $('#top').getBoundingClientRect().bottom, b = $('#dock').getBoundingClientRect().top;
  area = { x: 0, y: t, w: W, h: Math.max(80, b - t) };
  if (fitted) fit(!!doc && shown.w > 0);
  schedule();
}
function fitView(w, hh) { const pad = 14; return { s: Math.min((area.w - pad * 2) / w, (area.h - pad * 2) / hh), cx: area.x + area.w / 2, cy: area.y + area.h / 2 }; }
function fit(animate = true) {
  if (!shown.w) return; const v = fitView(shown.w, shown.h); fitted = true;
  if (animate) anim = v; else { view = v; anim = null; }
  schedule();
}
function clampView() {
  const mx = Math.max(0, (shown.w * view.s - area.w) / 2) + area.w * 0.35, my = Math.max(0, (shown.h * view.s - area.h) / 2) + area.h * 0.35;
  const ax = area.x + area.w / 2, ay = area.y + area.h / 2;
  view.cx = clamp(view.cx, ax - mx, ax + mx); view.cy = clamp(view.cy, ay - my, ay + my);
}
function zoomAt(sx, sy, s) {
  const f = fitView(shown.w, shown.h).s; s = clamp(s, f * 0.6, Math.max(f * 14, 6));
  view.cx = sx - (sx - view.cx) * (s / view.s); view.cy = sy - (sy - view.cy) * (s / view.s); view.s = s;
  fitted = false; anim = null; clampView(); schedule();
}

function schedule() { if (!raf) raf = requestAnimationFrame(frame); }
function frame() {
  raf = 0; if (!doc || !E) return;
  if (S && S.ready) {
    if (dirty) { try { out = S.tool.render(C); } catch (e) { console.error(e); toast('Erro ao desenhar: ' + e.message); out = cur; } dirty = false; }
  } else out = cur;
  const show = comparing ? (S ? cur : orig) : out;
  if (show.w !== shown.w || show.h !== shown.h) {
    const first = !shown.w; shown = { w: show.w, h: show.h };
    if (fitted || first) fit(!first);
  }
  if (anim) {
    const k = 0.28; view.s += (anim.s - view.s) * k; view.cx += (anim.cx - view.cx) * k; view.cy += (anim.cy - view.cy) * k;
    if (Math.abs(anim.s - view.s) < view.s * 0.002 && Math.abs(anim.cx - view.cx) < 0.5 && Math.abs(anim.cy - view.cy) < 0.5) { view = { ...anim }; anim = null; }
    else schedule();
  }
  let mo = !comparing && S && S.ready && S.tool.maskOverlay ? S.tool.maskOverlay(C) : null;
  if (!mo && !comparing && flashUntil > performance.now() && C.prot()) mo = C.prot().mask;
  E.present(show, view, mo);
  drawOverlay();
  updateButtons();
}

function drawOverlay() {
  const W = innerWidth, Hh = innerHeight; og.clearRect(0, 0, W, Hh);
  if (comparing) return;
  if (S && S.ready && S.tool.overlay) { og.save(); S.tool.overlay(C, og); og.restore(); }
  for (const b of badges()) {
    og.save(); og.beginPath(); og.arc(b.x, b.y, 14, 0, Math.PI * 2);
    og.fillStyle = b.on ? '#ff6b81' : 'rgba(18,16,22,.82)'; og.fill();
    og.lineWidth = 2; og.strokeStyle = b.on ? '#fff' : 'rgba(255,255,255,.75)'; og.stroke();
    og.fillStyle = '#fff'; og.font = '700 14px -apple-system, system-ui, sans-serif'; og.textAlign = 'center'; og.textBaseline = 'middle';
    og.fillText(String(b.id), b.x, b.y + 0.5); og.restore();
  }
  let c = null;
  if (C.cursor) { const q = C.toScreen(C.cursor.x, C.cursor.y); c = [q[0], q[1]]; }
  else if (sizePreview) c = [area.x + area.w / 2, area.y + area.h / 2];
  if (c && S) {
    const r = C.brushR() * view.s; og.save();
    og.lineWidth = 1.5; og.strokeStyle = 'rgba(0,0,0,.5)'; og.beginPath(); og.arc(c[0], c[1], r + 1, 0, Math.PI * 2); og.stroke();
    og.strokeStyle = 'rgba(255,255,255,.95)'; og.beginPath(); og.arc(c[0], c[1], r, 0, Math.PI * 2); og.stroke();
    og.restore();
  }
}

function updateButtons() {
  let u, r;
  if (S) { u = !!(S.ready && S.tool.canUndo?.()); r = !!(S.ready && S.tool.canRedo?.()); }
  else { u = HIST.idx > 0; r = HIST.idx < HIST.list.length - 1; }
  $('#bUndo').disabled = !u; $('#bRedo').disabled = !r;
}

// ---------- gestos ----------
const ptrs = new Map(); let gmode = null, pinch = null, panLast = null, lastTap = 0, tapPos = null;
function P(e) { const [x, y] = C.toImage(e.clientX, e.clientY); return { sx: e.clientX, sy: e.clientY, x, y }; }
ov.addEventListener('pointerdown', e => {
  if (!doc) return; e.preventDefault();
  try { ov.setPointerCapture(e.pointerId); } catch (er) { /* */ }
  ptrs.set(e.pointerId, P(e));
  if (ptrs.size === 1) {
    const p = P(e);
    const bh = S && S.ready && !comparing ? badgeHit(p) : null;
    if (bh != null) { gmode = 'badge'; choosePerson(bh); return; }
    if (S && S.ready && !comparing && S.tool.down && S.tool.down(C, p)) { gmode = 'tool'; return; }
    gmode = 'pan'; panLast = p;
    const now = performance.now();
    if (now - lastTap < 320 && tapPos && Math.hypot(p.sx - tapPos.sx, p.sy - tapPos.sy) < 30) {
      lastTap = 0; const f = fitView(shown.w, shown.h);
      if (view.s > f.s * 1.25) fit(true);
      else { const s = f.s * 2.6; anim = { s, cx: p.sx - (p.sx - view.cx) * (s / view.s), cy: p.sy - (p.sy - view.cy) * (s / view.s) }; fitted = false; schedule(); }
    } else { lastTap = now; tapPos = p; }
  } else if (ptrs.size === 2) {
    if (gmode === 'tool' && S) { S.tool.cancel ? S.tool.cancel(C) : S.tool.up?.(C); }
    gmode = 'pinch';
    const [a, b] = [...ptrs.values()];
    pinch = { d: Math.hypot(a.sx - b.sx, a.sy - b.sy) || 1, mx: (a.sx + b.sx) / 2, my: (a.sy + b.sy) / 2, s: view.s, cx: view.cx, cy: view.cy };
  }
});
ov.addEventListener('pointermove', e => {
  if (!ptrs.has(e.pointerId)) return;
  const p = P(e); ptrs.set(e.pointerId, p);
  if (gmode === 'tool') S?.tool.move?.(C, p);
  else if (gmode === 'pan') {
    const dx = p.sx - panLast.sx, dy = p.sy - panLast.sy;
    if (Math.abs(dx) + Math.abs(dy) > 0) { view.cx += dx; view.cy += dy; panLast = p; fitted = false; anim = null; clampView(); schedule(); }
  } else if (gmode === 'pinch' && ptrs.size >= 2) {
    const [a, b] = [...ptrs.values()]; const d = Math.hypot(a.sx - b.sx, a.sy - b.sy) || 1;
    const mx = (a.sx + b.sx) / 2, my = (a.sy + b.sy) / 2; const f = fitView(shown.w, shown.h).s;
    const s = clamp(pinch.s * d / pinch.d, f * 0.6, Math.max(f * 14, 6));
    view.s = s; view.cx = mx - (pinch.mx - pinch.cx) * (s / pinch.s); view.cy = my - (pinch.my - pinch.cy) * (s / pinch.s);
    fitted = false; anim = null; clampView(); schedule();
  }
});
function endPtr(e) {
  if (!ptrs.has(e.pointerId)) return;
  if (gmode === 'tool' && ptrs.size === 1) S?.tool.up?.(C, P(e));
  ptrs.delete(e.pointerId);
  if (!ptrs.size) { gmode = null; pinch = null; const f = fitView(shown.w, shown.h); if (view.s < f.s * 1.02 && !anim) fit(true); }
  else if (gmode === 'pinch') { gmode = 'pan'; panLast = [...ptrs.values()][0]; }
}
ov.addEventListener('pointerup', endPtr); ov.addEventListener('pointercancel', endPtr);
ov.addEventListener('wheel', e => { if (!doc) return; e.preventDefault(); zoomAt(e.clientX, e.clientY, view.s * Math.exp(-e.deltaY * 0.0018)); }, { passive: false });
document.addEventListener('gesturestart', e => e.preventDefault());

// ---------- histórico ----------
function pushHist(px, w, hh) {
  HIST.list.length = HIST.idx + 1; HIST.list.push({ px, w, h: hh, cache: {} }); HIST.idx++;
  let total = HIST.list.reduce((a, b) => a + b.px.length, 0);
  while (total > BUDGET && HIST.list.length > 3 && HIST.idx > 1) { const r = HIST.list.splice(1, 1)[0]; total -= r.px.length; HIST.idx--; }
  for (const o of HIST.list) if (o !== entry() && o.cache.canvas) { o.cache.canvas.width = 0; delete o.cache.canvas; }
  saveSoon();
}
function setCur(t) { E.free(cur); cur = t; doc = { w: t.w, h: t.h, version: (doc?.version || 0) + 1 }; dirty = true; schedule(); }
function commitTex(t) { const n = E.copy(t); const px = E.read(n); setCur(n); pushHist(px, n.w, n.h); }
function commitPixels(px, w, hh) { setCur(E.tex(w, hh, 'rgba', px)); pushHist(px, w, hh); }
function gotoHist(i) {
  if (i < 0 || i >= HIST.list.length) return; HIST.idx = i; const e = entry();
  setCur(E.tex(e.w, e.h, 'rgba', e.px)); saveSoon();
}

// ---------- sessões de ferramenta ----------
function defaults(controls) {
  const p = {};
  for (const c of controls) {
    if (c.type === 'multi') { p[c.key] = c.items[0].id; for (const it of c.items) p[it.id] = it.def ?? 0; }
    else if (c.key) p[c.key] = c.def ?? (c.type === 'slider' ? 0 : c.options?.[0]?.[0]);
  }
  return p;
}
async function openTool(def) {
  if (!doc) return;
  if (S) await closeTool(false);
  const s = S = { def, tool: def.make(), params: defaults(def.controls), ready: false };
  renderDock();
  try {
    await nextFrame();
    await s.tool.init?.(C);
    if (S !== s) { s.tool.dispose?.(C); return; }
    if (def.protect) { try { await ensureProtection(); } catch (e) { console.warn(e); } if (S !== s) { s.tool.dispose?.(C); return; } }
    s.ready = true; dirty = true; buildPanel(); schedule();
    const pp = def.people ? C.peopleNow() : null;
    if (pp && pp.list.length > 1 && !hintedPeople) { hintedPeople = true; toast('Mais de uma pessoa na foto: toque no número para escolher em quem mexer.'); }
  } catch (e) {
    console.error(e);
    if (S === s) { try { s.tool.dispose?.(C); } catch (er) { /* */ } S = null; freeProt(); renderDock(); schedule(); }
    if (S === null && selPt && def.people && selIdOf(C.peopleNow())) {
      // a pessoa escolhida não serve para esta ferramenta: abre para todas
      selPt = null; toast('Não achei isso na pessoa escolhida. Abrindo para todas.');
      return openTool(def);
    }
    toast(e instanceof UserError ? e.message : 'Não deu para abrir a ferramenta: ' + (e.message || e));
  }
}
async function closeTool(apply) {
  const s = S; if (!s) return;
  if (!apply && s.ready && s.tool.dirty?.() && !(await confirmSheet('Descartar alterações?', 'As mudanças desta ferramenta serão perdidas.', 'Descartar'))) return;
  if (S !== s) return;
  if (apply && s.ready) {
    const end = busy('Aplicando…');
    try {
      await nextFrame();
      if (s.tool.commitPixels) { if (s.tool.dirty?.()) commitPixels(s.tool.commitPixels(C), doc.w, doc.h); }
      else if (s.tool.final) { const o = s.tool.final(C); commitTex(o); E.free(o); }
      else { if (dirty) { out = s.tool.render(C); dirty = false; } const o = out; if (o && o !== cur) commitTex(o); }
    } catch (e) { console.error(e); toast('Não foi possível aplicar: ' + e.message); }
    finally { end(); }
  }
  try { s.tool.dispose?.(C); } catch (e) { console.warn(e); }
  if (S === s) { S = null; freeProt(); }
  C.cursor = null; out = cur; dirty = true; renderDock(); schedule();
}

// ---------- painel / controles ----------
function renderDock() {
  const panel = $('#panel'), browser = $('#browser');
  if (S) {
    browser.hidden = true; panel.hidden = false;
    $('#ptitle').textContent = S.def.label; $('#phint').textContent = S.def.hint || '';
    if (!S.ready) $('#ctl').innerHTML = '<div class="ctl-wait"><span class="spin sm"></span></div>';
  } else {
    panel.hidden = true; browser.hidden = false;
    const tab = settings.tab;
    $('#tabs').innerHTML = TABS.map(([id, l]) => `<button class="tab${id === tab ? ' on' : ''}" data-tab="${id}">${icon(id)}<span>${l}</span></button>`).join('');
    $('#tools').innerHTML = TOOLS.filter(t => t.tab === tab).map(t => `<button class="tool" data-tool="${t.id}"><i>${icon(t.icon)}</i><span>${esc(t.label)}</span></button>`).join('');
  }
  updateButtons();
}

function onParam(key) { S?.tool.onParam?.(C, key); dirty = true; schedule(); }

function sliderEl(c, key) {
  const p = S.params, min = c.min, max = c.max, step = c.step || 1, bip = min < 0, def = c.def ?? 0;
  const el = h('div', 'sl');
  el.innerHTML = `<div class="sl-top"><span>${esc(c.label)}</span><output></output></div><div class="sl-track" role="slider" tabindex="0" aria-label="${esc(c.label)}" aria-valuemin="${min}" aria-valuemax="${max}"><div class="sl-rail"></div>${bip ? '<div class="sl-zero"></div>' : ''}<div class="sl-fill"></div><div class="sl-knob"></div></div>`;
  const track = $('.sl-track', el), fill = $('.sl-fill', el), knob = $('.sl-knob', el), o = $('output', el);
  const frac = v => (v - min) / (max - min);
  const fmt = v => { const t = Math.abs(v - Math.round(v)) > 0.01 ? v.toFixed(1) : String(Math.round(v)); return (bip && v > 0 ? '+' : '') + t + (c.unit || ''); };
  const draw = () => {
    const v = p[key] ?? def, f = frac(v), z = bip ? frac(0) : 0;
    knob.style.left = f * 100 + '%'; fill.style.left = Math.min(f, z) * 100 + '%'; fill.style.width = Math.abs(f - z) * 100 + '%';
    o.textContent = fmt(v); track.setAttribute('aria-valuenow', v);
  };
  const set = v => {
    v = clamp(Math.round(v / step) * step, min, max); if (bip && Math.abs(v) < (max - min) * 0.012) v = 0;
    if (v === p[key]) return; p[key] = v; draw(); onParam(key); el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  let drag = null, lastDown = 0;
  track.addEventListener('pointerdown', e => {
    e.preventDefault(); track.setPointerCapture(e.pointerId);
    const now = performance.now(); if (now - lastDown < 300) { set(def); lastDown = 0; return; } lastDown = now;
    const r = track.getBoundingClientRect(); const kx = r.left + frac(p[key] ?? def) * r.width;
    if (Math.abs(e.clientX - kx) < 30) drag = { x0: e.clientX, v0: p[key] ?? def, w: r.width };
    else { const v = min + clamp((e.clientX - r.left) / r.width, 0, 1) * (max - min); drag = { x0: e.clientX, v0: v, w: r.width }; set(v); }
    el.classList.add('on'); if (c.brush) { sizePreview = true; schedule(); }
  });
  track.addEventListener('pointermove', e => { if (drag) set(drag.v0 + (e.clientX - drag.x0) / drag.w * (max - min)); });
  const end = () => { drag = null; el.classList.remove('on'); if (sizePreview) { sizePreview = false; schedule(); } };
  track.addEventListener('pointerup', end); track.addEventListener('pointercancel', end);
  track.addEventListener('keydown', e => { const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0; if (d) { e.preventDefault(); set((p[key] ?? def) + d * step * (e.shiftKey ? 10 : 1)); } });
  draw(); return el;
}

function peopleRow() {
  const def = S.def, pp = C.peopleNow(); const many = def.people && pp && pp.list.length > 1;
  const canLock = def.protect && !(prot && prot.none && prot.e === entry());
  if (!many && !canLock) return null;
  const id = selIdOf(pp); let html = '';
  if (canLock) html += `<button class="chip lock${settings.protect ? ' on' : ''}" data-act="lock" aria-pressed="${settings.protect}">${icon(settings.protect ? 'lock' : 'unlock')}<span>${settings.protect ? 'Fundo travado' : 'Fundo livre'}</span></button>`;
  if (many) {
    if (canLock) html += '<span class="psep" aria-hidden="true"></span>';
    html += `<button class="chip pp${id === 0 ? ' on' : ''}" data-p="0">Todos</button>` + pp.list.map(P => `<button class="chip pp num${id === P.id ? ' on' : ''}" data-p="${P.id}" aria-label="Pessoa ${P.id}">${P.id}</button>`).join('');
  }
  const row = h('div', 'chips prow scroll', html);
  row.onclick = ev => { const b = ev.target.closest('button'); if (!b) return; if (b.dataset.act === 'lock') toggleLock(); else choosePerson(+b.dataset.p); };
  return row;
}

function swatch(v, label, on) {
  const inner = v.startsWith('#') ? `<b style="background:${v}"></b>` : `<b class="nat">${icon('magic')}</b>`;
  return `<button class="sw${on ? ' on' : ''}" data-v="${esc(v)}" aria-label="${esc(label)}" title="${esc(label)}">${inner}</button>`;
}

function buildPanel() {
  const box = $('#ctl'); if (!S) return; box.innerHTML = '';
  const p = S.params;
  const pr = peopleRow(); if (pr) box.append(pr);
  for (const c of S.def.controls) {
    if (c.show && !c.show(p)) continue;
    if (c.type === 'slider') box.append(sliderEl(c, c.key));
    else if (c.type === 'seg') {
      const e = h('div', 'seg', c.options.map(([v, l]) => `<button data-v="${v}" class="${p[c.key] === v ? 'on' : ''}">${esc(l)}</button>`).join(''));
      e.onclick = ev => { const b = ev.target.closest('button'); if (!b) return; p[c.key] = b.dataset.v; onParam(c.key); buildPanel(); };
      box.append(e);
    } else if (c.type === 'multi') {
      const sel = p[c.key];
      const row = h('div', 'chips scroll', c.items.map(it => `<button data-v="${it.id}" class="chip${sel === it.id ? ' on' : ''}${(p[it.id] ?? 0) !== (it.def ?? 0) ? ' mod' : ''}">${esc(it.label)}</button>`).join(''));
      row.onclick = ev => { const b = ev.target.closest('button'); if (!b) return; p[c.key] = b.dataset.v; buildPanel(); };
      box.append(row);
      const it = c.items.find(i => i.id === sel) || c.items[0];
      const sl = sliderEl(it, it.id);
      sl.addEventListener('change', () => { const ch = row.querySelector(`[data-v="${it.id}"]`); ch?.classList.toggle('mod', (p[it.id] ?? 0) !== (it.def ?? 0)); });
      box.append(sl);
      requestAnimationFrame(() => row.querySelector('.on')?.scrollIntoView({ inline: 'center', block: 'nearest' }));
    } else if (c.type === 'swatches') {
      const cur2 = c.options.find(o => o[0] === p[c.key]);
      const e = h('div', 'swatches', `<div class="sw-row scroll">${c.options.map(([v, l]) => swatch(v, l, p[c.key] === v)).join('')}</div><div class="sw-name">${esc(cur2 ? cur2[1] : '')}</div>`);
      e.onclick = ev => { const b = ev.target.closest('button'); if (!b) return; p[c.key] = b.dataset.v; onParam(c.key); buildPanel(); };
      box.append(e);
    } else if (c.type === 'chips') {
      const e = h('div', 'chips scroll', c.options.map(([v, l]) => `<button data-v="${v}" class="chip${p[c.key] === v ? ' on' : ''}">${esc(l)}</button>`).join(''));
      e.onclick = ev => { const b = ev.target.closest('button'); if (!b) return; p[c.key] = b.dataset.v; onParam(c.key); buildPanel(); };
      box.append(e);
    } else if (c.type === 'buttons') {
      const e = h('div', 'acts', c.options.map(([v, l, ic]) => `<button data-v="${v}" class="act">${icon(ic)}<span>${esc(l)}</span></button>`).join(''));
      e.onclick = ev => { const b = ev.target.closest('button'); if (!b) return; S.tool.action?.(C, b.dataset.v); };
      box.append(e);
    } else if (c.type === 'thumbs') {
      const th = S.tool.thumbs || [];
      const e = h('div', 'thumbs scroll', th.map(t => `<button data-v="${t.v}" class="th${p[c.key] === t.v ? ' on' : ''}"><img src="${t.url}" alt=""><span>${esc(t.label)}</span></button>`).join(''));
      e.onclick = ev => { const b = ev.target.closest('button'); if (!b) return; p[c.key] = b.dataset.v; onParam(c.key); buildPanel(); };
      box.append(e);
      requestAnimationFrame(() => e.querySelector('.on')?.scrollIntoView({ inline: 'center', block: 'nearest' }));
    }
  }
}

// ---------- abrir / salvar ----------
async function openFile(file) {
  if (!file) return;
  const end = busy('Abrindo a foto…', true);
  try {
    await nextFrame();
    const url = URL.createObjectURL(file); const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('formato')); img.src = url; });
    const max = Math.min(settings.res, E.maxTex, 4096);
    let w = img.naturalWidth, hh = img.naturalHeight; const k = Math.min(1, max / Math.max(w, hh));
    w = Math.max(1, Math.round(w * k)); hh = Math.max(1, Math.round(hh * k));
    const cv = document.createElement('canvas'); cv.width = w; cv.height = hh;
    const g = cv.getContext('2d'); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, w, hh);
    const px = new Uint8Array(g.getImageData(0, 0, w, hh).data.buffer); cv.width = 0; URL.revokeObjectURL(url);
    await newDoc(px, w, hh);
    store.put('orig', { w, h: hh, px }).catch(() => {});
    store.del('cur').catch(() => {});
  } catch (e) { console.error(e); toast('Não consegui abrir esta imagem. Tente outra foto.'); }
  finally { end(); }
}

async function newDoc(px, w, hh, curState = null) {
  if (S) { try { S.tool.dispose?.(C); } catch (e) { /* */ } S = null; }
  E.free(cur, orig); cur = null; freeProt(); selPt = null;
  HIST.list = [{ px, w, h: hh, cache: {} }]; HIST.idx = 0;
  orig = E.tex(w, hh, 'rgba', px); doc = null;
  setCur(E.tex(w, hh, 'rgba', px));
  if (curState) { HIST.list.push({ px: curState.px, w: curState.w, h: curState.h, cache: {} }); HIST.idx = 1; setCur(E.tex(curState.w, curState.h, 'rgba', curState.px)); }
  shown = { w: 0, h: 0 }; fitted = true; anim = null;
  document.body.classList.add('editing'); $('#start').hidden = true;
  renderDock(); layout();
  setTimeout(() => { warmup('face'); }, 1500);
}

let saveT = 0;
function saveSoon() { clearTimeout(saveT); saveT = setTimeout(saveNow, 1500); }
function saveNow() {
  clearTimeout(saveT); if (!doc || HIST.idx < 0) return;
  const e = entry();
  if (HIST.idx === 0) store.del('cur').catch(() => {});
  else store.put('cur', { w: e.w, h: e.h, px: e.px, t: Date.now() }).catch(() => {});
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && saveT) saveNow(); });

function toBlob(fmt) {
  const e = entry(); const cv = document.createElement('canvas'); cv.width = e.w; cv.height = e.h;
  cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(e.px.buffer, e.px.byteOffset, e.px.length), e.w, e.h), 0, 0);
  return new Promise((res, rej) => cv.toBlob(b => { cv.width = 0; b ? res(b) : rej(new Error('blob')); }, fmt === 'png' ? 'image/png' : 'image/jpeg', 0.95));
}

async function openExport() {
  if (!doc) return;
  if (S) await closeTool(true);
  if (S) return;
  const e = entry();
  const s = sheet(`<h2>Salvar foto</h2>
    <div class="exp"><div class="exp-prev"><span class="spin"></span></div>
    <div class="exp-side"><div class="seg" id="fmt"><button data-v="jpeg">JPEG</button><button data-v="png">PNG</button></div>
    <p class="muted" id="expMeta">${e.w} × ${e.h} px</p></div></div>
    <button class="btn primary big" id="bShare" disabled>${icon('share')}<span>Salvar no Fotos / Compartilhar</span></button>
    <button class="btn big" id="bDown" disabled>${icon('download')}<span>Baixar arquivo</span></button>
    <p class="muted small">No iPhone, toque em <b>Salvar Imagem</b> na janela que abrir.</p>`);
  let file = null, url = null;
  const prep = async () => {
    $('#bShare').disabled = $('#bDown').disabled = true;
    s.el.querySelectorAll('#fmt button').forEach(b => b.classList.toggle('on', b.dataset.v === settings.fmt));
    const blob = await toBlob(settings.fmt);
    const d = new Date(); const pad = n => String(n).padStart(2, '0');
    const name = `lapida-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.${settings.fmt === 'png' ? 'png' : 'jpg'}`;
    file = new File([blob], name, { type: blob.type });
    if (url) URL.revokeObjectURL(url); url = URL.createObjectURL(blob);
    $('.exp-prev', s.el).innerHTML = `<img src="${url}" alt="Prévia">`;
    $('#expMeta').textContent = `${e.w} × ${e.h} px · ${(blob.size / 1048576).toFixed(1)} MB`;
    $('#bShare').disabled = $('#bDown').disabled = false;
  };
  $('#fmt').onclick = ev => { const b = ev.target.closest('button'); if (!b) return; settings.fmt = b.dataset.v; saveSettings(); prep(); };
  const download = () => { const a = document.createElement('a'); a.href = url; a.download = file.name; document.body.append(a); a.click(); a.remove(); };
  $('#bShare').onclick = async () => {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file] }); toast('Pronto!'); } catch (er) { if (er.name !== 'AbortError') download(); }
    } else download();
  };
  $('#bDown').onclick = download;
  prep().catch(er => { console.error(er); toast('Não consegui gerar o arquivo.'); });
}

// ---------- menu ----------
function openMenu() {
  const s = sheet(`<h2>Lapida</h2>
    <button class="row" id="mOpen">${icon('photo')}<span>Abrir outra foto</span></button>
    <button class="row" id="mOrig" ${doc && HIST.idx > 0 ? '' : 'disabled'}>${icon('reset')}<span>Voltar à foto original</span></button>
    <div class="row static">${icon('settings')}<span>Qualidade de trabalho</span></div>
    <div class="seg" id="mRes"><button data-v="1600">Rápida</button><button data-v="2560">Alta</button><button data-v="4096">Máxima</button></div>
    <p class="muted small">Vale para a próxima foto aberta. "Máxima" usa mais memória e pode ficar lenta em iPhones antigos.</p>
    <button class="row" id="mInstall">${icon('plus')}<span>Instalar na tela de início</span></button>
    <button class="row" id="mAbout">${icon('lock')}<span>Privacidade e sobre</span></button>`);
  s.el.querySelectorAll('#mRes button').forEach(b => b.classList.toggle('on', +b.dataset.v === settings.res));
  $('#mRes').onclick = ev => { const b = ev.target.closest('button'); if (!b) return; settings.res = +b.dataset.v; saveSettings(); s.el.querySelectorAll('#mRes button').forEach(x => x.classList.toggle('on', x === b)); };
  $('#mOpen').onclick = () => { s.close(); $('#file').click(); };
  $('#mOrig').onclick = async () => { s.close(); if (S) await closeTool(false); const o = HIST.list[0]; commitPixels(o.px.slice(), o.w, o.h); toast('Voltou para a original. Dá para desfazer.'); };
  $('#mInstall').onclick = () => { s.close(); installHelp(); };
  $('#mAbout').onclick = () => { s.close(); sheet(`<h2>Privacidade</h2><p>Todas as edições acontecem no seu aparelho. A detecção de rosto, corpo e pele roda localmente; nenhuma foto é enviada para servidor algum.</p><p class="muted small">Detecção por MediaPipe (Google, licença Apache 2.0), incluída no app. Na primeira vez que usar as ferramentas automáticas, o app baixa os modelos (~45 MB) e depois funciona sem internet.</p><button class="btn" data-close>Fechar</button>`); };
}
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; });
function installHelp() {
  if (deferredInstall) { deferredInstall.prompt(); deferredInstall = null; return; }
  sheet(`<h2>Instalar no iPhone</h2><ol class="steps"><li>Abra este endereço no <b>Safari</b>.</li><li>Toque em <b>Compartilhar</b> ${icon('share')} na barra de baixo.</li><li>Escolha <b>Adicionar à Tela de Início</b> e confirme.</li></ol><p class="muted">O Lapida abre em tela cheia como um app e continua funcionando sem internet.</p><button class="btn" data-close>Entendi</button>`);
}

// ---------- ligações ----------
function bind() {
  $('#file').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; openFile(f); });
  $('#tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (!b) return; settings.tab = b.dataset.tab; saveSettings(); renderDock(); $('#tools').scrollLeft = 0; });
  $('#tools').addEventListener('click', e => { const b = e.target.closest('[data-tool]'); if (!b) return; openTool(TOOLS.find(t => t.id === b.dataset.tool)); });
  $('#bCancel').onclick = () => closeTool(false);
  $('#bApply').onclick = () => closeTool(true);
  $('#bUndo').onclick = () => { if (S) { if (S.ready && S.tool.canUndo?.()) S.tool.undo(C); } else gotoHist(HIST.idx - 1); schedule(); };
  $('#bRedo').onclick = () => { if (S) { if (S.ready && S.tool.canRedo?.()) S.tool.redoStep(C); } else gotoHist(HIST.idx + 1); schedule(); };
  $('#bSave').onclick = openExport;
  $('#bMenu').onclick = openMenu;
  const cmp = $('#bCmp');
  const on = e => { e.preventDefault(); if (!doc) return; comparing = true; $('#cmpTag').classList.add('on'); schedule(); };
  const off = () => { if (!comparing) return; comparing = false; $('#cmpTag').classList.remove('on'); schedule(); };
  cmp.addEventListener('pointerdown', on); cmp.addEventListener('pointerup', off); cmp.addEventListener('pointercancel', off); cmp.addEventListener('pointerleave', off);
  cmp.addEventListener('contextmenu', e => e.preventDefault());
  addEventListener('resize', () => requestAnimationFrame(layout));
  new ResizeObserver(() => layout()).observe($('#dock'));
  addEventListener('keydown', e => {
    if (e.target.closest('input')) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); (e.shiftKey ? $('#bRedo') : $('#bUndo')).click(); }
    else if (e.key === 'Escape' && S) closeTool(false);
    else if (e.key === 'Enter' && S && !e.target.closest('button')) closeTool(true);
    else if (e.key === ' ' && doc && !comparing) { comparing = true; $('#cmpTag').classList.add('on'); schedule(); }
  });
  addEventListener('keyup', e => { if (e.key === ' ') off(); });
  // arrastar e soltar (computador)
  addEventListener('dragover', e => e.preventDefault());
  addEventListener('drop', e => { e.preventDefault(); const f = [...(e.dataTransfer?.files || [])].find(x => x.type.startsWith('image/')); if (f) openFile(f); });
  $('#bResume').onclick = resume;
  $('#bInstallTip').onclick = installHelp;
}

async function resume() {
  const end = busy('Recuperando sua edição…', true);
  try {
    const [o, c] = await Promise.all([store.get('orig'), store.get('cur')]);
    if (!o) throw new Error('sem dados');
    await newDoc(new Uint8Array(o.px), o.w, o.h, c ? { px: new Uint8Array(c.px), w: c.w, h: c.h } : null);
  } catch (e) { console.error(e); toast('Não encontrei a edição anterior.'); $('#bResume').hidden = true; }
  finally { end(); }
}

async function boot() {
  try { E = new Engine(glc); }
  catch (e) { $('#startErr').hidden = false; $('#startErr').textContent = 'Este navegador não tem os recursos gráficos necessários (WebGL2). Atualize o iOS ou use o Safari.'; console.error(e); }
  bind(); layout();
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!standalone) $('#bInstallTip').hidden = false;
  if (ios && !standalone) $('#installNote').hidden = false;
  try { const c = await store.get('orig'); if (c) $('#bResume').hidden = false; } catch (e) { /* sem IndexedDB */ }
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('./sw.js').catch(() => {});
}

window.__lapida = { C, get S() { return S; }, openTool: id => openTool(TOOLS.find(t => t.id === id)), closeTool, openFile, newDoc, HIST, TOOLS };
boot();
