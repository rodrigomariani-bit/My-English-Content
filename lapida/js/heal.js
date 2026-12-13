// Corretor (remover manchas, espinhas, rugas, objetos pequenos).
// 1) preenche a área com uma membrana suave a partir da borda (push-pull + relaxamento)
// 2) busca ao redor um trecho de pele parecido e copia apenas a textura dele.

function pushPull(val, known, w, h) {
  // val: Float32Array(w*h*3); known: Float32Array(w*h) em [0,1]
  const levels = [{ w, h, c: new Float32Array(val.length), a: new Float32Array(known) }];
  for (let i = 0; i < w * h; i++) for (let k = 0; k < 3; k++) levels[0].c[i * 3 + k] = val[i * 3 + k] * known[i];
  while (levels[levels.length - 1].w > 1 || levels[levels.length - 1].h > 1) {
    const L = levels[levels.length - 1]; const w2 = Math.ceil(L.w / 2), h2 = Math.ceil(L.h / 2);
    const c = new Float32Array(w2 * h2 * 3), a = new Float32Array(w2 * h2);
    for (let y = 0; y < L.h; y++) for (let x = 0; x < L.w; x++) {
      const s = y * L.w + x, d = (y >> 1) * w2 + (x >> 1);
      a[d] += L.a[s]; c[d * 3] += L.c[s * 3]; c[d * 3 + 1] += L.c[s * 3 + 1]; c[d * 3 + 2] += L.c[s * 3 + 2];
    }
    for (let i = 0; i < w2 * h2; i++) if (a[i] > 1) { const f = 1 / a[i]; c[i * 3] *= f; c[i * 3 + 1] *= f; c[i * 3 + 2] *= f; a[i] = 1; }
    levels.push({ w: w2, h: h2, c, a });
  }
  for (let l = levels.length - 2; l >= 0; l--) {
    const L = levels[l], U = levels[l + 1];
    for (let y = 0; y < L.h; y++) for (let x = 0; x < L.w; x++) {
      const s = y * L.w + x; if (L.a[s] >= 1) continue;
      const ux = Math.min(U.w - 1, Math.max(0, (x + 0.5) / 2 - 0.5)), uy = Math.min(U.h - 1, Math.max(0, (y + 0.5) / 2 - 0.5));
      const x0 = Math.floor(ux), y0 = Math.floor(uy), x1 = Math.min(U.w - 1, x0 + 1), y1 = Math.min(U.h - 1, y0 + 1);
      const fx = ux - x0, fy = uy - y0; const m = 1 - L.a[s];
      for (let k = 0; k < 3; k++) {
        const v = (U.c[(y0 * U.w + x0) * 3 + k] * (1 - fx) + U.c[(y0 * U.w + x1) * 3 + k] * fx) * (1 - fy) +
          (U.c[(y1 * U.w + x0) * 3 + k] * (1 - fx) + U.c[(y1 * U.w + x1) * 3 + k] * fx) * fy;
        L.c[s * 3 + k] += m * v;
      }
      L.a[s] = 1;
    }
  }
  const out = levels[0].c;
  // relaxamento (membrana) só nos pixels desconhecidos
  const unk = []; for (let i = 0; i < w * h; i++) if (known[i] < 1) unk.push(i);
  const iters = Math.min(80, Math.max(10, Math.round(Math.sqrt(unk.length) * 1.5)));
  for (let it = 0; it < iters; it++) {
    for (const i of unk) {
      const x = i % w, y = (i / w) | 0;
      const a = x > 0 ? i - 1 : i, b = x < w - 1 ? i + 1 : i, c = y > 0 ? i - w : i, d = y < h - 1 ? i + w : i;
      const kw = known[i];
      for (let k = 0; k < 3; k++) {
        const avg = (out[a * 3 + k] + out[b * 3 + k] + out[c * 3 + k] + out[d * 3 + k]) * 0.25;
        out[i * 3 + k] = val[i * 3 + k] * kw + avg * (1 - kw);
      }
    }
  }
  return out;
}

// pix: Uint8Array RGBA (W*H*4). dabs: [{x,y,r}]. Devolve {x,y,w,h,before} para desfazer.
export function heal(pix, W, H, dabs) {
  if (!dabs.length) return null;
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity, rmax = 0;
  for (const d of dabs) { bx0 = Math.min(bx0, d.x - d.r); by0 = Math.min(by0, d.y - d.r); bx1 = Math.max(bx1, d.x + d.r); by1 = Math.max(by1, d.y + d.r); rmax = Math.max(rmax, d.r); }
  const margin = Math.ceil(Math.max(3, rmax * 0.45));
  const x0 = Math.max(0, Math.floor(bx0) - margin), y0 = Math.max(0, Math.floor(by0) - margin);
  const x1 = Math.min(W, Math.ceil(bx1) + margin), y1 = Math.min(H, Math.ceil(by1) + margin);
  const w = x1 - x0, h = y1 - y0; if (w < 2 || h < 2) return null;
  const n = w * h;
  // máscara suave (alpha) e área desconhecida
  const alpha = new Float32Array(n);
  for (const d of dabs) {
    const r2 = d.r * d.r;
    const i0 = Math.max(0, Math.floor(d.x - d.r - x0)), i1 = Math.min(w - 1, Math.ceil(d.x + d.r - x0));
    const j0 = Math.max(0, Math.floor(d.y - d.r - y0)), j1 = Math.min(h - 1, Math.ceil(d.y + d.r - y0));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const q = ((x0 + i + 0.5 - d.x) ** 2 + (y0 + j + 0.5 - d.y) ** 2) / r2; if (q >= 1) continue;
      const t = Math.sqrt(q); const a = t < 0.7 ? 1 : 1 - (t - 0.7) / 0.3; const s = a * a * (3 - 2 * a);
      if (s > alpha[j * w + i]) alpha[j * w + i] = s;
    }
  }
  const known = new Float32Array(n); for (let i = 0; i < n; i++) known[i] = alpha[i] > 0.02 ? 0 : 1;
  const read = (ox, oy) => {
    const v = new Float32Array(n * 3);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const s = ((y0 + j + oy) * W + (x0 + i + ox)) * 4, d = (j * w + i) * 3;
      v[d] = pix[s]; v[d + 1] = pix[s + 1]; v[d + 2] = pix[s + 2];
    }
    return v;
  };
  const T = read(0, 0);
  // anel de contexto: pixels conhecidos perto da máscara
  const ring = []; const R = Math.max(2, Math.round(margin * 0.9));
  for (let j = 0; j < h; j += 2) for (let i = 0; i < w; i += 2) {
    const k = j * w + i; if (!known[k]) continue;
    let near = false;
    for (let dj = -R; dj <= R && !near; dj += Math.max(1, R >> 1)) for (let di = -R; di <= R; di += Math.max(1, R >> 1)) {
      const ii = i + di, jj = j + dj; if (ii < 0 || jj < 0 || ii >= w || jj >= h) continue;
      if (!known[jj * w + ii]) { near = true; break; }
    }
    if (near) ring.push(k);
  }
  // busca da melhor fonte
  const ext = Math.max(bx1 - bx0, by1 - by0);
  let best = null, bestCost = Infinity;
  for (const f of [1.15, 1.6, 2.2, 3]) for (let a = 0; a < 16; a++) {
    const ang = a / 16 * Math.PI * 2; const ox = Math.round(Math.cos(ang) * ext * f), oy = Math.round(Math.sin(ang) * ext * f);
    if (x0 + ox < 0 || y0 + oy < 0 || x1 + ox > W || y1 + oy > H) continue;
    let cost = 0, var2 = 0;
    for (const k of ring) {
      const i = k % w, j = (k / w) | 0;
      const s = ((y0 + j + oy) * W + (x0 + i + ox)) * 4, t = k * 3;
      const dr = pix[s] - T[t], dg = pix[s + 1] - T[t + 1], db = pix[s + 2] - T[t + 2];
      cost += dr * dr + dg * dg + db * db;
    }
    cost /= Math.max(1, ring.length);
    // evita copiar outra mancha: penaliza contraste dentro da fonte
    let m = 0, m2 = 0, c = 0;
    for (let j = 0; j < h; j += 3) for (let i = 0; i < w; i += 3) {
      const k = j * w + i; if (known[k]) continue;
      const s = ((y0 + j + oy) * W + (x0 + i + ox)) * 4; const L = pix[s] * 0.3 + pix[s + 1] * 0.59 + pix[s + 2] * 0.11;
      m += L; m2 += L * L; c++;
    }
    if (c) { m /= c; var2 = m2 / c - m * m; }
    cost += var2 * 0.6 + f * 4;
    if (cost < bestCost) { bestCost = cost; best = [ox, oy]; }
  }
  const fillT = pushPull(T, known, w, h);
  let out = fillT;
  if (best) {
    const S = read(best[0], best[1]); const fillS = pushPull(S, known, w, h);
    out = new Float32Array(n * 3);
    for (let i = 0; i < n * 3; i++) out[i] = fillT[i] + (S[i] - fillS[i]);
  }
  const before = new Uint8Array(w * h * 4); const after = new Uint8Array(w * h * 4);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const k = j * w + i, s = ((y0 + j) * W + x0 + i) * 4, a = alpha[k];
    for (let c = 0; c < 4; c++) before[k * 4 + c] = pix[s + c];
    if (a > 0) for (let c = 0; c < 3; c++) {
      const v = pix[s + c] * (1 - a) + out[k * 3 + c] * a; pix[s + c] = v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
    }
    for (let c = 0; c < 4; c++) after[k * 4 + c] = pix[s + c];
  }
  return { x: x0, y: y0, w, h, before, after };
}

export function putRect(pix, W, r, data) {
  for (let j = 0; j < r.h; j++) pix.set(data.subarray(j * r.w * 4, (j + 1) * r.w * 4), ((r.y + j) * W + r.x) * 4);
}
