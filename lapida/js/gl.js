// Motor WebGL2: texturas, passes de shader, desfoque, warp e exibição.
// Convenção: a linha 0 de toda textura é o TOPO da imagem; gl_FragCoord.xy
// num framebuffer é a coordenada em pixels da imagem (y para baixo).

const VS = `#version 300 es
layout(location=0) in vec2 aPos;
void main(){ gl_Position = vec4(aPos, 0.0, 1.0); }`;

export const HDR = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
out vec4 outColor;
float luma(vec3 c){ return dot(c, vec3(0.299, 0.587, 0.114)); }
vec3 toYCC(vec3 c){ float y = luma(c); return vec3(y, (c.b - y) * 0.5643, (c.r - y) * 0.7133); }
vec3 fromYCC(vec3 v){ return vec3(v.x + 1.4020 * v.z, v.x - 0.3441 * v.y - 0.7141 * v.z, v.x + 1.7720 * v.y); }
vec3 rgb2hsv(vec3 c){
  vec4 K = vec4(0., -1. / 3., 2. / 3., -1.);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y); float e = 1.0e-10;
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}
vec3 hsv2rgb(vec3 c){
  vec4 K = vec4(1., 2. / 3., 1. / 3., 3.);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6. - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0., 1.), c.y);
}
vec3 setLum(vec3 c, float l){
  c += l - luma(c);
  float L = luma(c); float n = min(min(c.r, c.g), c.b); float x = max(max(c.r, c.g), c.b);
  if (n < 0.) c = L + (c - L) * L / (L - n + 1e-5);
  if (x > 1.) c = L + (c - L) * (1. - L) / (x - L + 1e-5);
  return c;
}
vec3 colorize(vec3 base, vec3 col){ return setLum(col, luma(base)); }
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec4 sampleCR(sampler2D tex, vec2 pos, vec2 size){
  vec2 t1 = floor(pos - 0.5) + 0.5; vec2 f = pos - t1;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2; vec2 o12 = w2 / w12;
  vec2 t0 = (t1 - 1.) / size; vec2 t3 = (t1 + 2.) / size; vec2 t12 = (t1 + o12) / size;
  vec4 r = vec4(0.);
  r += texture(tex, vec2(t0.x, t0.y)) * w0.x * w0.y;
  r += texture(tex, vec2(t12.x, t0.y)) * w12.x * w0.y;
  r += texture(tex, vec2(t3.x, t0.y)) * w3.x * w0.y;
  r += texture(tex, vec2(t0.x, t12.y)) * w0.x * w12.y;
  r += texture(tex, vec2(t12.x, t12.y)) * w12.x * w12.y;
  r += texture(tex, vec2(t3.x, t12.y)) * w3.x * w12.y;
  r += texture(tex, vec2(t0.x, t3.y)) * w0.x * w3.y;
  r += texture(tex, vec2(t12.x, t3.y)) * w12.x * w3.y;
  r += texture(tex, vec2(t3.x, t3.y)) * w3.x * w3.y;
  return clamp(r, 0., 1.);
}
`;

export const FS_COPY = HDR + `
uniform sampler2D uSrc; uniform vec2 uOut;
void main(){ outColor = texture(uSrc, gl_FragCoord.xy / uOut); }`;

const FS_DOWN2 = HDR + `
uniform sampler2D uSrc; uniform vec2 uSrcSize;
void main(){ vec2 p = gl_FragCoord.xy * 2.0; outColor = texture(uSrc, p / uSrcSize); }`;

const FS_GAUSS = HDR + `
uniform sampler2D uSrc; uniform vec2 uOut; uniform vec2 uDir; uniform float uSigma;
void main(){
  vec2 p = gl_FragCoord.xy; float R = min(24., ceil(uSigma * 2.6));
  vec4 acc = vec4(0.); float ws = 0.;
  for (int i = -24; i <= 24; i++) {
    float x = float(i); if (abs(x) > R) continue;
    float w = exp(-x * x / (2. * uSigma * uSigma));
    acc += texture(uSrc, (p + uDir * x) / uOut) * w; ws += w;
  }
  outColor = acc / ws;
}`;

const FS_BILAT = HDR + `
uniform sampler2D uSrc; uniform vec2 uOut; uniform vec2 uDir; uniform float uSigma; uniform float uSigmaR;
void main(){
  vec2 p = gl_FragCoord.xy; vec3 c0 = texture(uSrc, p / uOut).rgb;
  float R = min(20., ceil(uSigma * 2.4));
  vec3 acc = vec3(0.); float ws = 0.;
  for (int i = -20; i <= 20; i++) {
    float x = float(i); if (abs(x) > R) continue;
    vec3 c = texture(uSrc, (p + uDir * x) / uOut).rgb; vec3 d = c - c0;
    float w = exp(-x * x / (2. * uSigma * uSigma) - dot(d, d) / (2. * uSigmaR * uSigmaR));
    acc += c * w; ws += w;
  }
  outColor = vec4(acc / ws, 1.);
}`;

export const FS_WARP = HDR + `
uniform sampler2D uImg; uniform vec2 uImgSize;
uniform sampler2D uField; uniform vec2 uFieldSize; uniform float uCell;
vec2 fieldAt(vec2 p){
  vec2 g = p / uCell; vec2 gi = clamp(floor(g), vec2(0.), uFieldSize - 2.);
  vec2 f = clamp(g - gi, 0., 1.); ivec2 i = ivec2(gi);
  vec2 a = texelFetch(uField, i, 0).rg, b = texelFetch(uField, i + ivec2(1, 0), 0).rg;
  vec2 c = texelFetch(uField, i + ivec2(0, 1), 0).rg, d = texelFetch(uField, i + ivec2(1, 1), 0).rg;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
void main(){
  vec2 p = gl_FragCoord.xy; vec2 s = p + fieldAt(p);
  s = clamp(s, vec2(0.5), uImgSize - 0.5);
  outColor = vec4(sampleCR(uImg, s, uImgSize).rgb, 1.);
}`;

// Fundo travado: a pessoa (máscara uMask, amostrada na posição de origem) se
// deforma; o resto fica parado. Onde a pessoa encolhe aparece a "placa" de fundo.
export const FS_WARP_P = HDR + `
uniform sampler2D uImg; uniform vec2 uImgSize;
uniform sampler2D uField; uniform vec2 uFieldSize; uniform float uCell;
uniform sampler2D uMask; uniform sampler2D uPlate;
vec2 fieldAt(vec2 p){
  vec2 g = p / uCell; vec2 gi = clamp(floor(g), vec2(0.), uFieldSize - 2.);
  vec2 f = clamp(g - gi, 0., 1.); ivec2 i = ivec2(gi);
  vec2 a = texelFetch(uField, i, 0).rg, b = texelFetch(uField, i + ivec2(1, 0), 0).rg;
  vec2 c = texelFetch(uField, i + ivec2(0, 1), 0).rg, d = texelFetch(uField, i + ivec2(1, 1), 0).rg;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
void main(){
  vec2 p = gl_FragCoord.xy; vec2 dv = fieldAt(p);
  vec2 s = clamp(p + dv, vec2(0.5), uImgSize - 0.5);
  vec3 w = sampleCR(uImg, s, uImgSize).rgb;
  float k = smoothstep(0.08, 0.6, length(dv));
  if (k <= 0.) { outColor = vec4(w, 1.); return; }
  float m = texture(uMask, s / uImgSize).r;
  vec3 bg = texture(uPlate, p / uImgSize).rgb;
  outColor = vec4(mix(w, mix(bg, w, m), k), 1.);
}`;

// Placa de fundo: dentro da pessoa, copia o fundo espelhado (mapa uMap, em
// pixels da grade pequena); fora dela, a própria foto.
export const FS_PLATE = HDR + `
uniform sampler2D uImg; uniform vec2 uImgSize; uniform sampler2D uMap; uniform vec2 uMapSize; uniform sampler2D uMask, uWgt;
void main(){
  vec2 p = gl_FragCoord.xy; vec2 uv = p / uImgSize; vec3 c = texture(uImg, uv).rgb;
  float wgt = max(smoothstep(0.02, 0.4, texture(uMask, uv).r), texture(uWgt, uv).r);
  if (wgt <= 0.) { outColor = vec4(c, 1.); return; }
  vec2 g = uv * uMapSize - 0.5; vec2 gi = clamp(floor(g), vec2(0.), uMapSize - 2.); vec2 f = clamp(g - gi, 0., 1.); ivec2 i = ivec2(gi);
  vec2 a = texelFetch(uMap, i, 0).rg, b = texelFetch(uMap, i + ivec2(1, 0), 0).rg;
  vec2 cc = texelFetch(uMap, i + ivec2(0, 1), 0).rg, d = texelFetch(uMap, i + ivec2(1, 1), 0).rg;
  float spread = max(max(distance(a, b), distance(a, cc)), max(distance(a, d), distance(b, cc)));
  vec2 m = spread > 6. ? (f.y < 0.5 ? (f.x < 0.5 ? a : b) : (f.x < 0.5 ? cc : d)) : mix(mix(a, b, f.x), mix(cc, d, f.x), f.y);
  vec2 src = (m + 0.5) * uImgSize / uMapSize;
  vec3 fill = texture(uImg, clamp(src, vec2(0.5), uImgSize - 0.5) / uImgSize).rgb;
  outColor = vec4(mix(c, fill, wgt), 1.);
}`;

// Transformação afim (cortar/girar): pixel de saída -> pixel de entrada via mat3.
export const FS_XFORM = HDR + `
uniform sampler2D uImg; uniform vec2 uImgSize; uniform mat3 uM; uniform vec3 uBg;
void main(){
  vec2 s = (uM * vec3(gl_FragCoord.xy, 1.)).xy;
  if (s.x < -0.5 || s.y < -0.5 || s.x > uImgSize.x + 0.5 || s.y > uImgSize.y + 0.5) { outColor = vec4(uBg, 1.); return; }
  outColor = vec4(sampleCR(uImg, clamp(s, vec2(0.5), uImgSize - 0.5), uImgSize).rgb, 1.);
}`;

const FS_DISPLAY = HDR + `
uniform sampler2D uImg; uniform vec2 uImgSize; uniform float uScale; uniform vec2 uCenter;
uniform float uDpr; uniform vec2 uCanvas; uniform vec3 uBg;
uniform sampler2D uOv; uniform float uOvOn; uniform vec3 uOvColor;
void main(){
  vec2 q = vec2(gl_FragCoord.x, uCanvas.y - gl_FragCoord.y) / uDpr;
  vec2 p = (q - uCenter) / uScale + uImgSize * 0.5;
  if (p.x < 0. || p.y < 0. || p.x > uImgSize.x || p.y > uImgSize.y) { outColor = vec4(uBg, 1.); return; }
  float fp = 1. / (uScale * uDpr);
  vec3 c;
  if (fp > 1.2) {
    float o = fp * 0.25;
    c = (texture(uImg, (p + vec2(-o, -o)) / uImgSize).rgb + texture(uImg, (p + vec2(o, -o)) / uImgSize).rgb +
         texture(uImg, (p + vec2(-o, o)) / uImgSize).rgb + texture(uImg, (p + vec2(o, o)) / uImgSize).rgb) * 0.25;
  } else c = texture(uImg, p / uImgSize).rgb;
  if (uOvOn > 0.5) { float m = texture(uOv, p / uImgSize).r; c = mix(c, uOvColor, m * 0.45); }
  outColor = vec4(c, 1.);
}`;

const KINDS = {
  rgba: ['RGBA8', 'RGBA', 'UNSIGNED_BYTE', 'LINEAR'],
  r8: ['R8', 'RED', 'UNSIGNED_BYTE', 'LINEAR'],
  rg32f: ['RG32F', 'RG', 'FLOAT', 'NEAREST'],
};

export class Engine {
  constructor(canvas) {
    const gl = canvas.getContext('webgl2', {
      alpha: false, antialias: false, depth: false, stencil: false,
      premultipliedAlpha: false, preserveDrawingBuffer: false,
    });
    if (!gl) throw new Error('Seu navegador não suporta WebGL2.');
    this.gl = gl; this.canvas = canvas;
    this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.vs = this._shader(gl.VERTEX_SHADER, VS);
    this.progs = new Map();
    this.fbo = gl.createFramebuffer();
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    this.dummy = this.tex(1, 1, 'rgba', new Uint8Array([0, 0, 0, 255]));
  }

  _shader(type, src) {
    const gl = this.gl; const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s);
      console.error(log + '\n' + src.split('\n').map((l, i) => `${i + 1}: ${l}`).join('\n'));
      throw new Error('Erro de shader: ' + log);
    }
    return s;
  }

  prog(src) {
    let p = this.progs.get(src); if (p) return p;
    const gl = this.gl; const pr = gl.createProgram();
    gl.attachShader(pr, this.vs); gl.attachShader(pr, this._shader(gl.FRAGMENT_SHADER, src));
    gl.bindAttribLocation(pr, 0, 'aPos'); gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error('Link: ' + gl.getProgramInfoLog(pr));
    const u = new Map(); const n = gl.getProgramParameter(pr, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(pr, i);
      const name = info.name.replace(/\[0\]$/, '');
      u.set(name, { loc: gl.getUniformLocation(pr, info.name), type: info.type, size: info.size });
    }
    p = { p: pr, u }; this.progs.set(src, p); return p;
  }

  tex(w, h, kind = 'rgba', data = null) {
    const gl = this.gl; const [ifmt, fmt, type, filt] = KINDS[kind].map(k => gl[k]);
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filt);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filt);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (data && !ArrayBuffer.isView(data)) {
      gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, fmt, type, data);
      w = data.width; h = data.height;
    } else gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, type, data || null);
    return { tex: t, w, h, kind };
  }

  upload(t, data) {
    const gl = this.gl; const [, fmt, type] = KINDS[t.kind].map(k => gl[k]);
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    if (ArrayBuffer.isView(data)) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, t.w, t.h, fmt, type, data);
    else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, fmt, type, data);
  }

  uploadRect(t, x, y, w, h, data) {
    const gl = this.gl; const [, fmt, type] = KINDS[t.kind].map(k => gl[k]);
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, w, h, fmt, type, data);
  }

  free(...ts) { for (const t of ts) if (t && t.tex && t !== this.dummy) { this.gl.deleteTexture(t.tex); t.tex = null; } }

  run(src, out, u = {}) {
    const gl = this.gl; const p = this.prog(src); gl.useProgram(p.p);
    let W, H;
    if (out) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out.tex, 0);
      W = out.w; H = out.h;
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      W = gl.drawingBufferWidth; H = gl.drawingBufferHeight;
    }
    gl.viewport(0, 0, W, H);
    let unit = 0;
    for (const [name, info] of p.u) {
      let v = u[name];
      if (v === undefined) {
        if (name === 'uOut') v = [W, H];
        else if (name.endsWith('Size') && u[name.slice(0, -4)] && u[name.slice(0, -4)].tex) { const t = u[name.slice(0, -4)]; v = [t.w, t.h]; }
        else if (info.type === gl.SAMPLER_2D) v = this.dummy;
        else continue;
      }
      const L = info.loc;
      switch (info.type) {
        case gl.FLOAT: info.size > 1 ? gl.uniform1fv(L, v) : gl.uniform1f(L, v); break;
        case gl.FLOAT_VEC2: gl.uniform2fv(L, v); break;
        case gl.FLOAT_VEC3: gl.uniform3fv(L, v); break;
        case gl.FLOAT_VEC4: gl.uniform4fv(L, v); break;
        case gl.INT: case gl.BOOL: info.size > 1 ? gl.uniform1iv(L, v) : gl.uniform1i(L, +v); break;
        case gl.FLOAT_MAT3: gl.uniformMatrix3fv(L, false, v); break;
        case gl.SAMPLER_2D:
          gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, (v && v.tex) || this.dummy.tex);
          gl.uniform1i(L, unit); unit++; break;
      }
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // desliga as texturas para evitar laços de leitura/escrita no próximo passe
    for (let i = 0; i < unit; i++) { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, null); }
    return out;
  }

  read(t, out) {
    const gl = this.gl; out = out || new Uint8Array(t.w * t.h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.tex, 0);
    gl.readPixels(0, 0, t.w, t.h, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return out;
  }

  copy(src, kind = src.kind) { return this.run(FS_COPY, this.tex(src.w, src.h, kind), { uSrc: src }); }

  // Reduz pela metade (média 2x2 por amostragem bilinear)
  down2(src) {
    const w = Math.max(1, Math.ceil(src.w / 2)), h = Math.max(1, Math.ceil(src.h / 2));
    return this.run(FS_DOWN2, this.tex(w, h, src.kind), { uSrc: src });
  }

  // Desfoque gaussiano; pode devolver textura menor (amostrar por uv).
  blur(src, sigma, { bilateral = 0 } = {}) {
    let cur = src, owned = false, f = 1;
    const limit = bilateral ? 7 : 6;
    while (sigma / f > limit && cur.w > 8 && cur.h > 8) {
      const d = this.down2(cur); if (owned) this.free(cur); cur = d; owned = true; f *= 2;
    }
    const s = Math.max(0.5, sigma / f);
    const a = this.tex(cur.w, cur.h, cur.kind), b = this.tex(cur.w, cur.h, cur.kind);
    if (bilateral) {
      this.run(FS_BILAT, a, { uSrc: cur, uDir: [1, 0], uSigma: s, uSigmaR: bilateral });
      this.run(FS_BILAT, b, { uSrc: a, uDir: [0, 1], uSigma: s, uSigmaR: bilateral });
    } else {
      this.run(FS_GAUSS, a, { uSrc: cur, uDir: [1, 0], uSigma: s });
      this.run(FS_GAUSS, b, { uSrc: a, uDir: [0, 1], uSigma: s });
    }
    this.free(a); if (owned) this.free(cur);
    return b;
  }

  // prot = {mask, plate} (fundo travado) ou null
  warp(img, field, out, prot = null) {
    out = out && out.w === field.W && out.h === field.H ? out : (this.free(out), this.tex(field.W, field.H));
    if (!field.tex || field.tex.w !== field.gw || field.tex.h !== field.gh) {
      this.free(field.tex); field.tex = this.tex(field.gw, field.gh, 'rg32f', field.d);
    } else this.upload(field.tex, field.d);
    const u = { uImg: img, uField: field.tex, uFieldSize: [field.gw, field.gh], uCell: field.cell };
    if (prot && prot.mask && prot.plate && prot.plate.w === field.W && prot.plate.h === field.H) return this.run(FS_WARP_P, out, { ...u, uMask: prot.mask, uPlate: prot.plate });
    return this.run(FS_WARP, out, u);
  }

  resize(cssW, cssH, dpr) {
    const w = Math.round(cssW * dpr), h = Math.round(cssH * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    this.dpr = dpr;
  }

  present(img, view, overlay = null, ovColor = [1, 0.3, 0.4]) {
    this.run(FS_DISPLAY, null, {
      uImg: img, uImgSize: [img.w, img.h], uScale: view.s, uCenter: [view.cx, view.cy],
      uDpr: this.dpr, uCanvas: [this.canvas.width, this.canvas.height], uBg: [0.043, 0.043, 0.05],
      uOv: overlay || this.dummy, uOvOn: overlay ? 1 : 0, uOvColor: ovColor,
    });
  }
}
