// Pessoas na foto: separa cada pessoa (rótulo por pixel numa grade pequena)
// e prepara o "fundo travado": só a pessoa escolhida se deforma, e o espaço
// que ela deixa ao afinar é preenchido com o fundo espelhado ao redor.

// ---------- distância euclidiana exata com o ponto mais próximo ----------
function dt1(f, n, d, arg, v, z) {
  let k = 0; v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let p = v[k], s = ((f[q] + q * q) - (f[p] + p * p)) / (2 * q - 2 * p);
    while (s <= z[k]) { k--; p = v[k]; s = ((f[q] + q * q) - (f[p] + p * p)) / (2 * q - 2 * p); }
    k++; v[k] = q; z[k] = s; z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; const p = v[k]; d[q] = (q - p) * (q - p) + f[p]; arg[q] = p; }
}

// Para cada pixel: distância² até o pixel "aceso" mais próximo e o índice dele.
export function nearest(feat, w, h) {
  const n = w * h, INF = 1e20, N = Math.max(w, h);
  const colD = new Float64Array(n), colY = new Int32Array(n);
  const f = new Float64Array(N), d = new Float64Array(N), arg = new Int32Array(N), v = new Int32Array(N), z = new Float64Array(N + 1);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = feat[y * w + x] ? 0 : INF;
    dt1(f, h, d, arg, v, z);
    for (let y = 0; y < h; y++) { colD[y * w + x] = d[y]; colY[y * w + x] = arg[y]; }
  }
  const d2 = new Float32Array(n), idx = new Int32Array(n);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) f[x] = colD[o + x];
    dt1(f, w, d, arg, v, z);
    for (let x = 0; x < w; x++) { const xx = arg[x]; d2[o + x] = d[x]; idx[o + x] = colY[o + xx] * w + xx; }
  }
  return { d2, idx };
}

// ---------- separar as pessoas ----------
const UNSET = 254, OTHER = 255;

function sampleMask(m, x, y, w, h) {
  const mx = Math.min(m.w - 1, Math.floor((x + 0.5) / w * m.w)), my = Math.min(m.h - 1, Math.floor((y + 0.5) / h * m.h));
  return m.d[my * m.w + mx];
}

function seedBones(lab, on, w, h, P, id, W, H) {
  const g = p => [p.x / W * w, p.y / H * h];
  const ok = i => P[i] && P[i].v > 0.3;
  const sw = ok(11) && ok(12) ? Math.hypot(P[11].x - P[12].x, P[11].y - P[12].y) / W * w : 0;
  const ew = ok(7) && ok(8) ? Math.hypot(P[7].x - P[8].x, P[7].y - P[8].y) / W * w : 0;
  const r = Math.max(1.5, sw * 0.12, ew * 0.25);
  const bones = [[11, 12], [23, 24], [11, 23], [12, 24], [11, 24], [12, 23], [11, 13], [13, 15], [12, 14], [14, 16], [23, 25], [25, 27], [24, 26], [26, 28],
    [0, 11], [0, 12], [0, 7], [0, 8], [7, 8], [27, 31], [28, 32]];
  for (const [a, b] of bones) {
    if (!ok(a) || !ok(b)) continue;
    const A = g(P[a]), B = g(P[b]); const L = Math.hypot(B[0] - A[0], B[1] - A[1]); const n = Math.max(1, Math.ceil(L / Math.max(1, r * 0.7)));
    for (let s = 0; s <= n; s++) {
      const cx = A[0] + (B[0] - A[0]) * s / n, cy = A[1] + (B[1] - A[1]) * s / n;
      for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(h - 1, Math.ceil(cy + r)); y++)
        for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(w - 1, Math.ceil(cx + r)); x++) {
          const i = y * w + x; if (on[i] && lab[i] === UNSET && (x - cx) ** 2 + (y - cy) ** 2 <= r * r) lab[i] = id;
        }
    }
  }
}

// seg: {w,h,person}; pose: {poses, masks} (pode faltar). W,H: tamanho da foto.
export function buildPeople(seg, pose, W, H) {
  const { w, h, person } = seg; const n = w * h;
  const on = new Uint8Array(n); let total = 0;
  for (let i = 0; i < n; i++) if (person[i] >= 128) { on[i] = 1; total++; }
  const lab = new Uint8Array(n);
  for (let i = 0; i < n; i++) lab[i] = on[i] ? UNSET : 0;
  const poses = (pose && pose.poses) || [], masks = (pose && pose.masks) || [];
  const K = Math.min(poses.length, 200);
  // 1) sementes: máscara de cada pose (ou o esqueleto, se não houver máscara)
  if (K && masks.length === poses.length) {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x; if (!on[i]) continue;
      let best = 0, bv = 128;
      for (let k = 0; k < K; k++) { const v = sampleMask(masks[k], x, y, w, h); if (v > bv) { bv = v; best = k + 1; } }
      if (best) lab[i] = best;
    }
  }
  for (let k = 0; k < K; k++) seedBones(lab, on, w, h, poses[k], k + 1, W, H);
  // 2) cada pixel de pessoa ainda sem dono vai para a semente mais próxima por dentro da silhueta
  const q = new Int32Array(n); let qh = 0, qt = 0;
  for (let i = 0; i < n; i++) if (lab[i] >= 1 && lab[i] <= K) q[qt++] = i;
  while (qh < qt) {
    const i = q[qh++], x = i % w, l = lab[i];
    if (x > 0 && lab[i - 1] === UNSET) { lab[i - 1] = l; q[qt++] = i - 1; }
    if (x < w - 1 && lab[i + 1] === UNSET) { lab[i + 1] = l; q[qt++] = i + 1; }
    if (i >= w && lab[i - w] === UNSET) { lab[i - w] = l; q[qt++] = i - w; }
    if (i < n - w && lab[i + w] === UNSET) { lab[i + w] = l; q[qt++] = i + w; }
  }
  // 3) partes soltas sem pose: pessoa nova se for grande, senão "outros"
  let next = K + 1;
  for (let s = 0; s < n; s++) {
    if (lab[s] !== UNSET) continue;
    qh = 0; qt = 0; q[qt++] = s; lab[s] = 253;
    while (qh < qt) {
      const i = q[qh++], x = i % w;
      if (x > 0 && lab[i - 1] === UNSET) { lab[i - 1] = 253; q[qt++] = i - 1; }
      if (x < w - 1 && lab[i + 1] === UNSET) { lab[i + 1] = 253; q[qt++] = i + 1; }
      if (i >= w && lab[i - w] === UNSET) { lab[i - w] = 253; q[qt++] = i - w; }
      if (i < n - w && lab[i + w] === UNSET) { lab[i + w] = 253; q[qt++] = i + w; }
    }
    const id = qt >= n * 0.015 && next < 200 ? next++ : OTHER;
    for (let j = 0; j < qt; j++) lab[q[j]] = id;
  }
  // 4) estatísticas, descarta pessoas minúsculas, ordena da esquerda para a direita
  const st = [];
  for (let id = 1; id < next; id++) st[id] = { area: 0, sx: 0, sy: 0, x0: w, y0: h, x1: -1, y1: -1 };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const l = lab[y * w + x]; if (!l || l === OTHER) continue; const o = st[l];
    o.area++; o.sx += x; o.sy += y; if (x < o.x0) o.x0 = x; if (x > o.x1) o.x1 = x; if (y < o.y0) o.y0 = y; if (y > o.y1) o.y1 = y;
  }
  const keep = [];
  for (let id = 1; id < next; id++) { const o = st[id]; if (o.area >= Math.max(n * 0.004, total * 0.03)) keep.push(id); }
  keep.sort((a, b) => st[a].sx / st[a].area - st[b].sx / st[b].area);
  const map = new Uint8Array(256); map[OTHER] = OTHER;
  for (let id = 1; id < next; id++) map[id] = OTHER;
  keep.forEach((id, i) => { map[id] = i + 1; });
  for (let i = 0; i < n; i++) lab[i] = map[lab[i]];
  const sx = W / w, sy = H / h;
  const list = keep.map((id, i) => {
    const o = st[id], L = i + 1; const cx = o.sx / o.area, cy = o.sy / o.area;
    // ponto garantido dentro da pessoa (o mais perto do centro) e o alto da cabeça
    let bp = 0, bd = Infinity, tx = 0, tn = 0; const ty = o.y0 + Math.max(1, (o.y1 - o.y0) * 0.04);
    for (let y = o.y0; y <= o.y1; y++) for (let x = o.x0; x <= o.x1; x++) {
      if (lab[y * w + x] !== L) continue;
      const d = (x - cx) ** 2 + (y - cy) ** 2; if (d < bd) { bd = d; bp = y * w + x; }
      if (y <= ty) { tx += x; tn++; }
    }
    const P = id <= K ? poses[id - 1] : null;
    const top = [((tn ? tx / tn : (o.x0 + o.x1) / 2) + 0.5) * sx, o.y0 * sy];
    if (P && P[0] && P[0].v > 0.5) top[0] = P[0].x;
    return {
      id: L, area: o.area / n, c: [(cx + 0.5) * sx, (cy + 0.5) * sy], pt: [(bp % w + 0.5) * sx, (Math.floor(bp / w) + 0.5) * sy], top,
      box: [o.x0 * sx, o.y0 * sy, (o.x1 + 1) * sx, (o.y1 + 1) * sy], pts: P,
    };
  });
  return { w, h, lab, list, total: total / n };
}

// Dono de um ponto da foto (0 = ninguém).
export function ownerAt(pp, x, y, W, H) {
  const gx = Math.min(pp.w - 1, Math.max(0, Math.floor(x / W * pp.w))), gy = Math.min(pp.h - 1, Math.max(0, Math.floor(y / H * pp.h)));
  const l = pp.lab[gy * pp.w + gx];
  if (l >= 1 && l <= pp.list.length) return l;
  let best = 0, bd = Infinity;
  for (const p of pp.list) {
    const [x0, y0, x1, y1] = p.box; const dx = Math.max(x0 - x, 0, x - x1), dy = Math.max(y0 - y, 0, y - y1); const d = dx * dx + dy * dy;
    if (d < bd) { bd = d; best = p.id; }
  }
  return best;
}

function boxBlur(a, w, h, r) {
  const t = new Float32Array(a.length);
  for (let y = 0; y < h; y++) {
    let s = 0; const o = y * w;
    for (let x = -r; x <= r; x++) s += a[o + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) { t[o + x] = s / (2 * r + 1); s += a[o + Math.min(w - 1, x + r + 1)] - a[o + Math.max(0, x - r)]; }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let y = -r; y <= r; y++) s += t[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) { a[y * w + x] = s / (2 * r + 1); s += t[Math.min(h - 1, y + r + 1) * w + x] - t[Math.max(0, y - r) * w + x]; }
  }
}

// Máscara suave (0..255) de uma pessoa, recortada da segmentação.
export function personMask(pp, seg, id, src = seg.person) {
  const n = pp.w * pp.h; const ind = new Float32Array(n);
  for (let i = 0; i < n; i++) ind[i] = pp.lab[i] === id ? 1 : 0;
  boxBlur(ind, pp.w, pp.h, 1); boxBlur(ind, pp.w, pp.h, 1);
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.round(src[i] * Math.min(1, ind[i] * 1.6));
  return out;
}

// Mapa de preenchimento: para cada pixel da pessoa (e da faixa de halo em volta),
// de onde copiar o fundo. Espelha o fundo do lado mais próximo NA MESMA LINHA
// (mantém retas as linhas horizontais: horizonte, chão, parede), um pouco
// afastado do contorno. Devolve {map (x,y em pixels da grade), wgt (0..255:
// quanto trocar pelo fundo)} ou null se não houver fundo para copiar.
export function fillMap(sel, w, h) {
  const n = w * h; const inP = new Uint8Array(n), outP = new Uint8Array(n); let ins = 0;
  for (let i = 0; i < n; i++) { if (sel[i] >= 90) { inP[i] = 1; ins++; } else outP[i] = 1; }
  if (!ins || ins === n) return null;
  const rd = Math.max(2, Math.max(w, h) * 0.004), rc = Math.max(1.5, rd * 0.6), rc2 = rc * rc;
  const toP = nearest(inP, w, h), edge = nearest(outP, w, h);
  const clean = new Uint8Array(n); let any = false;
  for (let i = 0; i < n; i++) if (outP[i] && toP.d2[i] >= rc2) { clean[i] = 1; any = true; }
  if (!any) return null;
  const map = new Float32Array(n * 2), wgt = new Uint8Array(n);
  const prevC = new Int32Array(w), nextC = new Int32Array(w), prevO = new Int32Array(w), nextO = new Int32Array(w);
  const pend = [];
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let pc = -1, po = -1;
    for (let x = 0; x < w; x++) { if (clean[o + x]) pc = x; if (outP[o + x]) po = x; prevC[x] = pc; prevO[x] = po; }
    let nc = -1, no = -1;
    for (let x = w - 1; x >= 0; x--) { if (clean[o + x]) nc = x; if (outP[o + x]) no = x; nextC[x] = nc; nextO[x] = no; }
    for (let x = 0; x < w; x++) {
      const i = o + x; map[i * 2] = x; map[i * 2 + 1] = y;
      if (clean[i]) continue;
      const v = outP[i] ? Math.sqrt(toP.d2[i]) : 0;
      wgt[i] = !outP[i] || v <= rd * 0.5 ? 255 : Math.max(0, Math.round(255 * (rd - v) / (rd * 0.5)));
      let sx = -1;
      if (inP[i]) {
        // espelho em torno da borda mais próxima da linha, afastado do halo
        const eL = prevO[x], eR = nextO[x];
        const cand = [];
        if (eL >= 0) cand.push([x - eL, 2 * eL - x - rd, -1]);
        if (eR >= 0) cand.push([eR - x, 2 * eR - x + rd, 1]);
        cand.sort((a, b) => a[0] - b[0]);
        for (const [, m, dir] of cand) {
          const mi = Math.round(m);
          if (mi >= 0 && mi < w && clean[o + mi]) { sx = m; break; }
          // não coube: o fundo limpo mais perto do ponto espelhado, desse lado da borda
          const e = dir < 0 ? eL : eR; let best = -1, bd = Infinity;
          for (let k = 0; k <= rd * 4 + 2; k++) for (const q of [mi + k, mi - k]) {
            if (q < 0 || q >= w || (dir < 0 ? q > e : q < e) || !clean[o + q]) continue;
            if (k < bd) { bd = k; best = q; }
          }
          if (best >= 0) { sx = best; break; }
          const c = dir < 0 ? prevC[e] : nextC[e];
          if (c >= 0 && Math.abs(c - e) <= rd * 3 + 2) { sx = c; break; }
        }
      } else {
        // halo: o primeiro fundo limpo do lado oposto à pessoa
        const leftP = (() => { for (let k = 1; k <= rd + 1; k++) { if (x - k < 0) break; if (inP[o + x - k]) return k; } return 0; })();
        const rightP = (() => { for (let k = 1; k <= rd + 1; k++) { if (x + k >= w) break; if (inP[o + x + k]) return k; } return 0; })();
        if (leftP && (!rightP || leftP <= rightP)) { if (nextC[x] >= 0) sx = nextC[x]; }
        else if (rightP) { if (prevC[x] >= 0) sx = prevC[x]; }
        else if (nextC[x] >= 0 || prevC[x] >= 0) sx = nextC[x] >= 0 && (prevC[x] < 0 || nextC[x] - x <= x - prevC[x]) ? nextC[x] : prevC[x];
      }
      if (sx >= 0) map[i * 2] = sx; else pend.push(i);
    }
  }
  // linhas sem fundo dos lados: usa o ponto de fundo mais próximo em 2D
  for (const i of pend) {
    const j = inP[i] ? edge.idx[i] : i; let jx = j % w, jy = (j - jx) / w;
    const x = i % w, y = (i - x) / w; let nx = jx - x, ny = jy - y; const L = Math.hypot(nx, ny) || 1; nx /= L; ny /= L;
    for (let t = 1; t <= 8; t++) { const ax = Math.round(jx + nx * rd * t), ay = Math.round(jy + ny * rd * t); if (ax >= 0 && ay >= 0 && ax < w && ay < h && clean[ay * w + ax]) { jx = ax; jy = ay; break; } }
    map[i * 2] = jx; map[i * 2 + 1] = jy;
  }
  // tira linhas isoladas (mediana de 5 na vertical) e suaviza o espelho
  const sx0 = new Float32Array(n); for (let i = 0; i < n; i++) sx0[i] = map[i * 2];
  const win = [];
  for (let y = 2; y < h - 2; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; if (clean[i] || map[i * 2 + 1] !== y) continue; win.length = 0;
    for (let k = -2; k <= 2; k++) { const j = i + k * w; if (!clean[j] && map[j * 2 + 1] === y + k) win.push(map[j * 2]); }
    if (win.length >= 3) { win.sort((a, b) => a - b); sx0[i] = win[win.length >> 1]; }
  }
  const wk = [1, 2, 3, 2, 1];
  for (let y = 2; y < h - 2; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; if (clean[i]) continue; const c = sx0[i]; let a = 0, ws = 0;
    for (let k = -2; k <= 2; k++) { const j = i + k * w; if (clean[j] || Math.abs(sx0[j] - c) > 4 || map[j * 2 + 1] !== y + k) continue; a += sx0[j] * wk[k + 2]; ws += wk[k + 2]; }
    if (ws) map[i * 2] = a / ws;
  }
  return { map, wgt };
}
