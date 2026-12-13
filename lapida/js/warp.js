// Campo de deslocamento (mapeamento reverso): o pixel de saída p mostra a
// imagem de origem em p + D(p). D é guardado numa grade e interpolado.

export class Field {
  constructor(W, H, maxNodes = 320) {
    this.W = W; this.H = H;
    this.cell = Math.max(W, H) / (maxNodes - 1);
    this.gw = Math.ceil(W / this.cell) + 2; this.gh = Math.ceil(H / this.cell) + 2;
    this.d = new Float32Array(this.gw * this.gh * 2);
    this.tex = null;
  }
  clear() { this.d.fill(0); }

  forBox(x0, y0, x1, y1, fn) {
    const c = this.cell, gw = this.gw;
    const i0 = Math.max(0, Math.floor(x0 / c)), i1 = Math.min(gw - 1, Math.ceil(x1 / c));
    const j0 = Math.max(0, Math.floor(y0 / c)), j1 = Math.min(this.gh - 1, Math.ceil(y1 / c));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) fn((j * gw + i) * 2, i * c, j * c);
  }

  sample(arr, x, y, out) {
    const gx = x / this.cell, gy = y / this.cell, gw = this.gw;
    const ix = Math.min(Math.max(Math.floor(gx), 0), gw - 2), iy = Math.min(Math.max(Math.floor(gy), 0), this.gh - 2);
    const fx = Math.min(Math.max(gx - ix, 0), 1), fy = Math.min(Math.max(gy - iy, 0), 1);
    const a = (iy * gw + ix) * 2, b = a + 2, c = a + gw * 2, d = c + 2;
    for (let k = 0; k < 2; k++) {
      const top = arr[a + k] + (arr[b + k] - arr[a + k]) * fx;
      const bot = arr[c + k] + (arr[d + k] - arr[c + k]) * fx;
      out[k] = top + (bot - top) * fy;
    }
    return out;
  }
}

const fall = r2 => { const w = 1 - r2; return w * w; };

// Afinar ao longo de um eixo A→B: comprime na direção perpendicular.
// R = raio de influência; s>0 afina, s<0 alarga. flat = trecho com força total.
export function addSlim(F, { ax, ay, bx, by, R, s, flat = 0 }) {
  if (!s) return;
  const mx = (ax + bx) / 2, my = (ay + by) / 2;
  let ux = bx - ax, uy = by - ay; const len = Math.hypot(ux, uy) || 1; const L = len / 2;
  ux /= len; uy /= len; const nx = -uy, ny = ux;
  const ex = Math.abs(ux) * L + Math.abs(nx) * R, ey = Math.abs(uy) * L + Math.abs(ny) * R;
  F.forBox(mx - ex, my - ey, mx + ex, my + ey, (k, x, y) => {
    const dx = x - mx, dy = y - my;
    const t = Math.abs((dx * ux + dy * uy) / L); if (t >= 1) return;
    const u = (dx * nx + dy * ny) / R; if (u <= -1 || u >= 1) return;
    let g; if (t <= flat) g = 1; else { const q = (t - flat) / (1 - flat); g = fall(q * q); }
    const w = 1 - u * u; const m = s * g * u * w * w * R;
    F.d[k] += nx * m; F.d[k + 1] += ny * m;
  });
}

// Ampliar (s>0) ou reduzir (s<0) uma elipse.
export function addBulge(F, { cx, cy, rx, ry, ang = 0, s }) {
  if (!s) return;
  const c = Math.cos(ang), sn = Math.sin(ang), R = Math.max(rx, ry);
  F.forBox(cx - R, cy - R, cx + R, cy + R, (k, x, y) => {
    const dx = x - cx, dy = y - cy;
    const lx = (dx * c + dy * sn) / rx, ly = (-dx * sn + dy * c) / ry;
    const r2 = lx * lx + ly * ly; if (r2 >= 1) return;
    const m = s * fall(r2);
    F.d[k] -= dx * m; F.d[k + 1] -= dy * m;
  });
}

// Vários empurrões locais, normalizados para não acumularem demais.
// pts: [{x, y, dx, dy}] (o conteúdo em x,y vai para x+dx, y+dy)
export function addPushes(F, pts, R) {
  if (!pts.length) return;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  const R2 = R * R;
  F.forBox(x0 - R, y0 - R, x1 + R, y1 + R, (k, x, y) => {
    let sx = 0, sy = 0, sw = 0;
    for (const p of pts) {
      const dx = x - p.x - p.dx, dy = y - p.y - p.dy; const r2 = (dx * dx + dy * dy) / R2;
      if (r2 >= 1) continue; const w = fall(r2); sx += w * p.dx; sy += w * p.dy; sw += w;
    }
    if (!sw) return; const n = Math.max(1, sw);
    F.d[k] -= sx / n; F.d[k + 1] -= sy / n;
  });
}

// Esticar uma faixa vertical [y1,y2] por k (0.2 = +20% da faixa). Muda a altura.
export function stretchField(W, H, y1, y2, k, maxNodes = 320) {
  const band = Math.max(4, y2 - y1), m = Math.max(2, band * 0.12);
  const ss = t => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
  const N = Math.ceil(H) + 1; const Y = new Float64Array(N + 1);
  for (let y = 0; y < N; y++) {
    const b = ss((y + 0.5 - (y1 - m)) / (2 * m)) * (1 - ss((y + 0.5 - (y2 - m)) / (2 * m)));
    Y[y + 1] = Y[y] + 1 + k * b;
  }
  const Hout = Math.max(8, Math.round(Y[Math.round(H)]));
  const F = new Field(W, Hout, maxNodes);
  // inverso: y_out -> y_src
  const col = new Float32Array(F.gh); let j = 0;
  for (let gy = 0; gy < F.gh; gy++) {
    const yo = gy * F.cell;
    while (j < N - 1 && Y[j + 1] < yo) j++;
    const seg = Y[j + 1] - Y[j] || 1; const ys = j + Math.min(1, Math.max(0, (yo - Y[j]) / seg));
    col[gy] = ys - yo;
  }
  for (let gy = 0; gy < F.gh; gy++) for (let gx = 0; gx < F.gw; gx++) F.d[(gy * F.gw + gx) * 2 + 1] = col[gy];
  return F;
}

// ---- Pincel de modelagem (liquify), com composição correta ----
const tmp = new Float32Array(2);
export function liquifyDab(F, old, mode, cx, cy, R, k, ddx = 0, ddy = 0) {
  const R2 = R * R;
  F.forBox(cx - R, cy - R, cx + R, cy + R, (i, x, y) => {
    const dx = x - cx, dy = y - cy; const r2 = (dx * dx + dy * dy) / R2; if (r2 >= 1) return;
    const w = fall(r2) * k;
    if (mode === 'restore') { F.d[i] = old[i] * (1 - w); F.d[i + 1] = old[i + 1] * (1 - w); return; }
    let qx, qy;
    if (mode === 'push') { qx = x - w * ddx; qy = y - w * ddy; }
    else { const f = mode === 'bloat' ? 1 - 0.12 * w : 1 + 0.12 * w; qx = cx + dx * f; qy = cy + dy * f; }
    F.sample(old, qx, qy, tmp);
    F.d[i] = tmp[0] + qx - x; F.d[i + 1] = tmp[1] + qy - y;
  });
}
