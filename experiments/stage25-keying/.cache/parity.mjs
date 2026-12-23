// experiments/stage25-keying/src/gpu-runner.ts
import { existsSync } from "node:fs";
import { createRequire } from "node:module";

// experiments/stage25-keying/src/glsl.ts
var KEYING_HEAD = (
  /* glsl */
  `
uniform sampler2D tex; uniform vec2 res;
varying vec2 vUv;
`
);
var KEYING_COMMON = (
  /* glsl */
  `
#define K_EPS 1e-5
uniform float uPremulIn;
uniform float uPremulOut;
uniform float uSrcLinear;
uniform float uWorkLinear;

float kEnc(float x) { float a = abs(x); float y = a <= 0.0031308 ? 12.92 * a : 1.055 * pow(a, 1.0 / 2.4) - 0.055; return x < 0.0 ? -y : y; }
float kDec(float x) { float a = abs(x); float y = a <= 0.04045 ? a / 12.92 : pow((a + 0.055) / 1.055, 2.4); return x < 0.0 ? -y : y; }
vec3 kEncV(vec3 c) { return vec3(kEnc(c.r), kEnc(c.g), kEnc(c.b)); }
vec3 kDecV(vec3 c) { return vec3(kDec(c.r), kDec(c.g), kDec(c.b)); }
float kSs(float e0, float e1, float x) { float t = clamp((x - e0) / max(e1 - e0, 1e-6), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
float kRamp(float e0, float e1, float x) { return clamp((x - e0) / max(e1 - e0, 1e-6), 0.0, 1.0); }
float kLuma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float kCbrt(float x) { return x < 0.0 ? -pow(-x, 1.0 / 3.0) : pow(x, 1.0 / 3.0); }

/* \u0432\u0445\u043E\u0434 \u2192 \u043F\u0440\u043E\u0441\u0442\u0440\u0430\u043D\u0441\u0442\u0432\u043E \u0440\u0430\u0441\u0447\u0451\u0442\u0430 \u0438 \u043E\u0431\u0440\u0430\u0442\u043D\u043E */
vec3 kToWork(vec3 c) { if (uSrcLinear > 0.5 && uWorkLinear < 0.5) return kEncV(c); if (uSrcLinear < 0.5 && uWorkLinear > 0.5) return kDecV(c); return c; }
vec3 kFromWork(vec3 c) { if (uSrcLinear > 0.5 && uWorkLinear < 0.5) return kDecV(c); if (uSrcLinear < 0.5 && uWorkLinear > 0.5) return kEncV(c); return c; }

/* straight-\u0446\u0432\u0435\u0442 \u0432 \u043F\u0440\u043E\u0441\u0442\u0440\u0430\u043D\u0441\u0442\u0432\u0435 \u0440\u0430\u0441\u0447\u0451\u0442\u0430 + \u0430\u043B\u044C\u0444\u0430 \u0438\u0441\u0442\u043E\u0447\u043D\u0438\u043A\u0430 */
vec4 kRead(sampler2D t, vec2 uv) {
  vec4 s = texture2D(t, uv);
  vec3 c = uPremulIn > 0.5 ? (s.a > K_EPS ? s.rgb / s.a : vec3(0.0)) : s.rgb;
  return vec4(kToWork(c), s.a);
}
/* straight-\u0446\u0432\u0435\u0442 \u0432 \u043F\u0440\u043E\u0441\u0442\u0440\u0430\u043D\u0441\u0442\u0432\u0435 \u0440\u0430\u0441\u0447\u0451\u0442\u0430 \u2192 \u0432\u044B\u0445\u043E\u0434 (\u0430\u043B\u044C\u0444\u0430 outA) \u0432 \u0444\u043E\u0440\u043C\u0430\u0442\u0435 uPremulOut */
vec4 kWrite(vec3 straightWork, float outA) {
  vec3 c = kFromWork(straightWork);
  return uPremulOut > 0.5 ? vec4(c * outA, outA) : vec4(c, outA);
}
/* Oklab (Ottosson) \u043E\u0442 \u041B\u0418\u041D\u0415\u0419\u041D\u041E\u0413\u041E sRGB */
vec3 kOklab(vec3 c) {
  float l = kCbrt(0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b);
  float m = kCbrt(0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b);
  float s = kCbrt(0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b);
  return vec3(0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
              1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
              0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s);
}
/* \u043F\u0438\u043A\u0441\u0435\u043B\u044C \u0432 \u043F\u0440\u043E\u0441\u0442\u0440\u0430\u043D\u0441\u0442\u0432\u0435 \u0440\u0430\u0441\u0447\u0451\u0442\u0430 \u2192 Oklab */
vec3 kOklabFromWork(vec3 c) { return kOklab(uWorkLinear > 0.5 ? c : kDecV(c)); }
float kOkDist(vec3 a, vec3 b, float lw) { vec3 d = a - b; d.x *= lw; return length(d); }
vec4 kMatte(float v) { return vec4(v, v, v, 1.0); }
`
);
var KEYING_DESPILL = (
  /* glsl */
  `
uniform vec3 uAxis; uniform float uDCuk, uDAmount, uDRange, uDBias, uDRestore;
vec3 kDespill(vec3 P) {
  float mean = (P.r + P.g + P.b) / 3.0;
  vec3 q = P - mean;
  float cu = dot(q, uAxis);
  float cv = length(q - cu * uAxis);
  float e = max(cu - uDBias * cv, 0.0);
  float en = e / max(uDCuk, 1e-4);
  float gate = 1.0 - kSs(uDRange * 0.75, uDRange, en);
  float f = uDAmount * gate;
  vec3 P1 = P - (e * f) * uAxis;
  float dy = kLuma(P) - kLuma(P1);
  P1 += uDRestore * dy;
  return max(P1, vec3(0.0));
}
`
);
var KEYING_PASSES = {
  /**
   * Chroma Key, шаг 1. Расстояние считается в кодированном sRGB (uMatteEnc=1, если пространство расчёта линейное): так оно
   * согласуется с восприятием «насколько цвет отличается от фона». Выход: R = грубое матте α0 (линейная рампа по расстоянию до цвета фона в плоскости цветности),
   * G = уверенность «это объект» (расстояние ≥ ~1, то есть не ближе, чем нейтральный серый), B = уверенность «это чистый фон».
   * G и B нужны шагам «точного края» (локальная оценка цвета объекта и фона).
   */
  matteChroma: (
    /* glsl */
    `
uniform vec3 uAxis; uniform float uSk, uVk, uVFloor, uTol, uSoft, uShading, uMatteEnc;
void main() {
  vec3 P = kRead(tex, vUv).rgb;
  if (uMatteEnc > 0.5) P = kEncV(P);
  float mean = (P.r + P.g + P.b) / 3.0;
  vec3 q = P - mean;
  float cu = dot(q, uAxis);
  float cv = length(q - cu * uAxis);
  float V = max(max(P.r, max(P.g, P.b)), uVFloor);
  float N = (1.0 - uShading) * uVk + uShading * V;
  float du = cu / N - uSk;
  float dv = cv / N;
  float dn = sqrt(du * du + dv * dv) / uSk;
  float a0 = kRamp(uTol, uTol + uSoft, dn);
  float cf = kSs(0.85, 1.05, dn);
  float cb = 1.0 - kSs(0.5 * uTol, uTol + 0.05, dn);
  gl_FragColor = vec4(a0, cf, cb, 1.0);
}`
  ),
  /** Веса для оценки: (c·цвет, c), где c — канал G (uChan=0, объект) или B (uChan=1, фон) шага matteChroma. */
  weighted: (
    /* glsl */
    `
uniform sampler2D conf; uniform float uChan;
void main() {
  vec3 c3 = texture2D(conf, vUv).rgb;
  float c = uChan > 0.5 ? c3.b : c3.g;
  gl_FragColor = vec4(c * kRead(tex, vUv).rgb, c);
}`
  ),
  /**
   * «Точный край»: α = <P−B, F−B> / |F−B|², где F и B — локальные средние цветов уверенного объекта и уверенного фона
   * (нормированная свёртка: суммы sf, sb). Пока свет смешивается линейно, это точная доля покрытия, и она не зависит от того,
   * насколько цвет объекта далёк от фона. Если рядом нет уверенного объекта (тонкая прядь) или F≈B — остаётся грубое α0.
   */
  solveAlpha: (
    /* glsl */
    `
uniform sampler2D t0; uniform sampler2D sf; uniform sampler2D sb;
uniform vec3 uKey; uniform float uSolve;
#define K_MINW 3.0
void main() {
  vec3 P = kRead(tex, vUv).rgb;
  vec4 c = texture2D(t0, vUv);
  vec4 f = texture2D(sf, vUv);
  vec4 b = texture2D(sb, vUv);
  vec3 Fl = f.a > K_EPS ? f.rgb / f.a : P;
  vec3 Bl = b.a > K_MINW ? b.rgb / b.a : uKey;
  vec3 d = Fl - Bl;
  float dd = dot(d, d);
  float rel = kSs(K_MINW, 2.0 * K_MINW, f.a) * kSs(0.0004, 0.004, dd);
  float a1 = clamp(dot(P - Bl, d) / max(dd, 1e-6), 0.0, 1.0);
  float a = mix(c.r, a1, rel * uSolve);
  a = mix(a, 1.0, c.g);
  gl_FragColor = kMatte(a);
}`
  ),
  /** Color Key: расстояние в Oklab до целевого цвета (любой цвет, включая серые). */
  matteColor: (
    /* glsl */
    `
uniform vec3 uKeyLab; uniform float uLw, uTol, uSoft, uInvert;
void main() {
  vec3 P = kRead(tex, vUv).rgb;
  float d = kOkDist(kOklabFromWork(P), uKeyLab, uLw);
  float a = kSs(uTol, uTol + uSoft, d);
  gl_FragColor = kMatte(uInvert > 0.5 ? 1.0 - a : a);
}`
  ),
  /**
   * Luma Key: яркость Rec.709 в пространстве расчёта (uChannel=0) или, для света на чёрном / тёмного на белом,
   * максимум каналов (нижний срез) и минимум каналов (верхний срез) — как «Unmult». low = 0 и high = 1 — срез выключен.
   */
  matteLuma: (
    /* glsl */
    `
uniform float uLow, uHigh, uSoft, uInvert, uChannel;
void main() {
  vec3 P = kRead(tex, vUv).rgb;
  float Y = kLuma(P);
  float Ylo = uChannel > 0.5 ? max(P.r, max(P.g, P.b)) : Y;
  float Yhi = uChannel > 0.5 ? min(P.r, min(P.g, P.b)) : Y;
  float aLo = uLow > 0.0 ? kSs(uLow, uLow + uSoft, Ylo) : 1.0;
  float aHi = uHigh < 1.0 ? 1.0 - kSs(uHigh - uSoft, uHigh, Yhi) : 1.0;
  float a = min(aLo, aHi);
  gl_FragColor = kMatte(uInvert > 0.5 ? 1.0 - a : a);
}`
  ),
  /** Difference Matte: Oklab-расстояние до эталонного кадра ref (тот же размер, непрозрачный, в кодировке источника). */
  matteDiff: (
    /* glsl */
    `
uniform sampler2D ref; uniform float uLw, uThr, uSoft;
void main() {
  vec3 P = kRead(tex, vUv).rgb;
  vec3 R = kToWork(texture2D(ref, vUv).rgb);
  float d = kOkDist(kOklabFromWork(P), kOklabFromWork(R), uLw);
  gl_FragColor = kMatte(kSs(uThr, uThr + uSoft, d));
}`
  ),
  /** Матте = альфа входа (для отдельного Matte Refine). */
  extractAlpha: (
    /* glsl */
    `
void main() { gl_FragColor = kMatte(texture2D(tex, vUv).a); }`
  ),
  /** Clip Black / Clip White над матте. */
  levels: (
    /* glsl */
    `
uniform float uClipB, uClipW;
void main() { float v = texture2D(tex, vUv).r; gl_FragColor = kMatte(kRamp(uClipB, max(uClipW, uClipB + 0.01), v)); }`
  ),
  /** Сжатие (erode, uOp=0) / расширение (dilate, uOp=1) по одной оси; радиус дробный. Квадратный структурный элемент. */
  morph: (
    /* glsl */
    `
uniform vec2 uDir; uniform float uRadius, uOp;
float kOp(float a, float b) { return uOp > 0.5 ? max(a, b) : min(a, b); }
void main() {
  vec2 st = uDir / res;
  float v = texture2D(tex, vUv).r;
  float ri = floor(uRadius);
  for (int i = 1; i <= 16; i++) {
    float o = float(i);
    if (o > ri) break;
    v = kOp(v, kOp(texture2D(tex, vUv + st * o).r, texture2D(tex, vUv - st * o).r));
  }
  float fr = uRadius - ri;
  if (fr > 0.0) {
    float o = ri + 1.0;
    float w = kOp(v, kOp(texture2D(tex, vUv + st * o).r, texture2D(tex, vUv - st * o).r));
    v = mix(v, w, fr);
  }
  gl_FragColor = kMatte(v);
}`
  ),
  /** Гауссово размытие матте по одной оси; σ в px, ядро до 3σ (не более 48 отсчётов в сторону). */
  blur: (
    /* glsl */
    `
uniform vec2 uDir; uniform float uSigma;
void main() {
  vec2 st = uDir / res;
  float s2 = 2.0 * uSigma * uSigma;
  float R = ceil(3.0 * uSigma);
  float acc = texture2D(tex, vUv).r;
  float ws = 1.0;
  for (int i = 1; i <= 48; i++) {
    float o = float(i);
    if (o > R) break;
    float w = exp(-o * o / s2);
    acc += w * (texture2D(tex, vUv + st * o).r + texture2D(tex, vUv - st * o).r);
    ws += 2.0 * w;
  }
  gl_FragColor = kMatte(acc / ws);
}`
  ),
  /** Исходник → premultiplied RGBA (в кодировке источника): вход для протяжки цвета. */
  premulSrc: (
    /* glsl */
    `
void main() { vec4 s = texture2D(tex, vUv); gl_FragColor = uPremulIn > 0.5 ? s : vec4(s.rgb * s.a, s.a); }`
  ),
  /** Сумма RGBA в окне ±uRadius по одной оси (радиус дробный → окно ±floor). Две оси = сумма по квадрату. */
  boxsum: (
    /* glsl */
    `
uniform vec2 uDir; uniform float uRadius;
void main() {
  vec2 st = uDir / res;
  vec4 acc = vec4(0.0);
  for (int i = -16; i <= 16; i++) {
    float o = float(i);
    if (abs(o) > uRadius) continue;
    acc += texture2D(tex, vUv + st * o);
  }
  gl_FragColor = acc;
}`
  ),
  /**
   * Финал ключера. tex = источник; matte = итоговое (уточнённое) матте; alphaS = α до уточнения (по ней считается цвет);
   * bsum / fsum = суммы для локального цвета фона / объекта (fsum подменяет цвет там, где α мала и деление на неё — шум); ref = эталон (Difference Matte).
   * uMode: 0 composite, 1 alphaMatte, 2 original.
   * uMatteMode: 0 цвет uMatteColor, 1 чёрный/белый по яркости, 2 пиксель ref, 3 локальный цвет фона из bsum (иначе uMatteColor).
   * Цвет: вычесть фон из полупрозрачных пикселей (сила uEdgeClean) → despill (если включён) → умножить на матте.
   * premul ≤ матте всегда (никакого «света» из полностью прозрачных пикселей).
   */
  resolve: (
    /* glsl */
    `
uniform sampler2D matte; uniform sampler2D alphaS; uniform sampler2D bsum; uniform sampler2D fsum; uniform sampler2D ref;
uniform float uMode, uDespillOn, uEdgeClean, uMatteMode, uFExt; uniform vec3 uMatteColor;
${KEYING_DESPILL}
#define K_MINW 3.0
void main() {
  vec4 raw = texture2D(tex, vUv);
  vec4 s = kRead(tex, vUv);
  float m = texture2D(matte, vUv).r;
  float outA = s.a * m;
  if (uMode > 1.5) { gl_FragColor = raw; return; }
  if (uMode > 0.5) { gl_FragColor = vec4(outA, outA, outA, 1.0); return; }
  float a = texture2D(alphaS, vUv).r;
  vec3 P = s.rgb;
  vec3 T = uMatteColor;
  if (uMatteMode > 2.5) { vec4 b = texture2D(bsum, vUv); if (b.a > K_MINW) T = b.rgb / b.a; }
  else if (uMatteMode > 1.5) T = kToWork(texture2D(ref, vUv).rgb);
  else if (uMatteMode > 0.5) T = vec3(kLuma(P) < 0.5 ? 0.0 : 1.0);
  vec3 up = a * max(P, vec3(1.0));
  vec3 pm = mix(a * P, clamp(P - (1.0 - a) * T, vec3(0.0), up), uEdgeClean);
  vec3 F = a > K_EPS ? pm / a : P;
  if (uFExt > 0.5) {
    vec4 fs = texture2D(fsum, vUv);
    if (fs.a > K_MINW) F = mix(F, fs.rgb / fs.a, uEdgeClean * (1.0 - kSs(0.05, 0.35, a)));
  }
  if (uDespillOn > 0.5) F = kDespill(F);
  gl_FragColor = kWrite(F, outA);
}`
  ),
  /** Отдельный Despill: цвет меняется, альфа входа — нет. */
  despillFx: (
    /* glsl */
    `
uniform float uMode;
${KEYING_DESPILL}
void main() {
  vec4 raw = texture2D(tex, vUv);
  if (uMode > 1.5) { gl_FragColor = raw; return; }
  vec4 s = kRead(tex, vUv);
  gl_FragColor = kWrite(kDespill(s.rgb), s.a);
}`
  ),
  /** Финал Matte Refine: матте из цепочки + цвет (свой или протянутый из соседей, если пиксель стал видимым). */
  refineApply: (
    /* glsl */
    `
uniform sampler2D matte; uniform sampler2D ext; uniform float uMode, uExtend;
void main() {
  vec4 raw = texture2D(tex, vUv);
  vec4 s = kRead(tex, vUv);
  float m = texture2D(matte, vUv).r;
  if (uMode > 1.5) { gl_FragColor = raw; return; }
  if (uMode > 0.5) { gl_FragColor = vec4(m, m, m, 1.0); return; }
  vec3 F = s.rgb;
  if (uExtend > 0.5) {
    vec4 e = texture2D(ext, vUv);
    if (e.a > K_EPS) {
      vec3 Fe = kToWork(e.rgb / e.a);
      F = mix(Fe, s.rgb, kSs(0.02, 0.2, s.a));
    }
  }
  gl_FragColor = kWrite(F, m);
}`
  )
};

// experiments/stage25-keying/src/gpu-runner.ts
var b64 = (f) => Buffer.from(f.buffer, f.byteOffset, f.byteLength).toString("base64");
var fromB64 = (s, w, h) => {
  const buf = Buffer.from(s, "base64");
  const data = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  return { w, h, data };
};
async function launchGpu() {
  let chromium;
  try {
    chromium = createRequire(import.meta.url)("playwright-core").chromium;
  } catch {
    return null;
  }
  const candidates = [process.env.KEYING_CHROMIUM, "/opt/pw-browsers/chromium", void 0].filter((x) => x === void 0 || typeof x === "string" && existsSync(x));
  for (const exe of candidates) {
    try {
      const browser = await chromium.launch({ ...exe ? { executablePath: exe } : {}, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--no-sandbox"] });
      const page = await browser.newPage();
      const shaders = {};
      for (const k of Object.keys(KEYING_PASSES)) shaders[k] = KEYING_HEAD + KEYING_COMMON + KEYING_PASSES[k];
      const info = await page.evaluate(`(() => {
        const gl = document.createElement('canvas').getContext('webgl2');
        if (!gl) return null;
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        return { renderer: dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : 'unknown', vendor: dbg ? String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL)) : 'unknown', version: String(gl.getParameter(gl.VERSION)), floatTargets: !!gl.getExtension('EXT_color_buffer_float') };
      })()`);
      if (!info || !info.floatTargets) {
        await browser.close();
        continue;
      }
      await page.evaluate(`window.__shaders = ${JSON.stringify(shaders)}; ${HARNESS}`);
      return {
        info,
        async run(plan, inputs, keep = []) {
          const w = Object.values(inputs)[0].w, h = Object.values(inputs)[0].h;
          const payload = { w, h, plan, keep, inputs: Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, b64(v.data)])) };
          const res = await page.evaluate(`window.__run(${JSON.stringify(payload)})`);
          if (res.error) throw new Error(res.error);
          const kept = {};
          for (const [k, v] of Object.entries(res.kept)) kept[k] = fromB64(v, w, h);
          return { out: fromB64(res.out, w, h), kept };
        },
        async compileAll() {
          return await page.evaluate("window.__compileAll()");
        },
        async close() {
          await browser.close();
        }
      };
    } catch {
    }
  }
  return null;
}
var HARNESS = (
  /* js */
  `
(() => {
  const gl = document.createElement('canvas').getContext('webgl2', { antialias: false, alpha: true, premultipliedAlpha: false, preserveDrawingBuffer: true });
  gl.getExtension('EXT_color_buffer_float');
  const VS = 'attribute vec2 p; varying vec2 vUv; void main(){ vUv = p*0.5+0.5; gl_Position = vec4(p,0.0,1.0); }';
  const progs = {};
  function compile(name) {
    if (progs[name]) return progs[name];
    const mk = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(name + ': ' + gl.getShaderInfoLog(s)); return s; };
    // vUv \u043E\u0431\u044A\u044F\u0432\u043B\u0435\u043D \u0432 VS \u0438 \u0432 HEAD \u0444\u0440\u0430\u0433\u043C\u0435\u043D\u0442\u043D\u043E\u0433\u043E \u043A\u0430\u043A varying \u2014 \u0434\u043B\u044F \u0432\u0435\u0440\u0448\u0438\u043D\u043D\u043E\u0433\u043E \u0434\u043E\u0431\u0430\u0432\u0438\u043C \u043E\u0431\u044A\u044F\u0432\u043B\u0435\u043D\u0438\u0435
    const vs = mk(gl.VERTEX_SHADER, 'precision highp float;\\n' + VS);
    const fs = mk(gl.FRAGMENT_SHADER, 'precision highp float;\\nprecision highp sampler2D;\\n' + window.__shaders[name]);
    const pr = gl.createProgram(); gl.attachShader(pr, vs); gl.attachShader(pr, fs);
    gl.bindAttribLocation(pr, 0, 'p'); gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(name + ' link: ' + gl.getProgramInfoLog(pr));
    progs[name] = pr; return pr;
  }
  window.__compileAll = () => { const errs = []; for (const k of Object.keys(window.__shaders)) { try { compile(k); } catch (e) { errs.push(String(e.message)); } } return errs; };
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, 1,1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const flip = (a, w, h) => { const o = new Float32Array(a.length); for (let y = 0; y < h; y++) o.set(a.subarray((h-1-y)*w*4, (h-y)*w*4), y*w*4); return o; };
  const unb64 = (s) => { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Float32Array(u.buffer); };
  const tob64 = (f) => { const u = new Uint8Array(f.buffer, f.byteOffset, f.byteLength); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
  function makeTex(w, h, data) {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, data);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  }
  function readTex(t, w, h) {
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    const out = new Float32Array(w*h*4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb);
    return flip(out, w, h);
  }
  window.__run = ({ w, h, plan, keep, inputs }) => {
    try {
      const tex = {};
      for (const [k, v] of Object.entries(inputs)) tex[k] = makeTex(w, h, flip(unb64(v), w, h));
      for (const ps of plan) {
        const pr = compile(ps.shader); gl.useProgram(pr);
        const out = makeTex(w, h, null);
        const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out, 0);
        gl.viewport(0, 0, w, h);
        let unit = 0;
        const bind = (name, id) => { const loc = gl.getUniformLocation(pr, name); if (!loc) return; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex[id]); gl.uniform1i(loc, unit++); };
        bind('tex', ps.inputs.tex);
        for (const [name, id] of Object.entries(ps.inputs)) if (name !== 'tex') bind(name, id);
        const r = gl.getUniformLocation(pr, 'res'); if (r) gl.uniform2f(r, w, h);
        for (const [k, v] of Object.entries(ps.uniforms)) {
          const loc = gl.getUniformLocation(pr, k); if (!loc) continue;
          if (Array.isArray(v)) { if (v.length === 2) gl.uniform2f(loc, v[0], v[1]); else gl.uniform3f(loc, v[0], v[1], v[2]); } else gl.uniform1f(loc, v);
        }
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        if (st !== gl.FRAMEBUFFER_COMPLETE) throw new Error('framebuffer incomplete ' + st);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb);
        tex[ps.output] = out;
      }
      const kept = {}; for (const k of keep) if (tex[k]) kept[k] = tob64(readTex(tex[k], w, h));
      const res = { out: tob64(readTex(tex.out, w, h)), kept };
      for (const t of Object.values(tex)) gl.deleteTexture(t);
      return res;
    } catch (e) { return { out: '', kept: {}, error: String(e && e.message || e) }; }
  };
})();
`
);

// experiments/stage25-keying/scripts/parity.ts
var g = await launchGpu();
console.log(g ? g.info : "GPU: null");
await g?.close();
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsiLi4vc3JjL2dwdS1ydW5uZXIudHMiLCAiLi4vc3JjL2dsc2wudHMiLCAiLi4vc2NyaXB0cy9wYXJpdHkudHMiXSwKICAic291cmNlc0NvbnRlbnQiOiBbIi8qKlxuICogXHUwNDE4XHUwNDQxXHUwNDNGXHUwNDNFXHUwNDNCXHUwNDNEXHUwNDM1XHUwNDNEXHUwNDM4XHUwNDM1IFx1MDQzRlx1MDQzQlx1MDQzMFx1MDQzRFx1MDQzMCBcdTA0M0RcdTA0MzAgXHUwNDNEXHUwNDMwXHUwNDQxXHUwNDQyXHUwNDNFXHUwNDRGXHUwNDQ5XHUwNDM1XHUwNDNDIEdMU0w6IFx1MDQzMVx1MDQzNVx1MDQzN1x1MDQzM1x1MDQzRVx1MDQzQlx1MDQzRVx1MDQzMlx1MDQ0Qlx1MDQzOSBDaHJvbWl1bSAoUGxheXdyaWdodCkgXHUyMTkyIFdlYkdMMiwgXHUwNDQ2XHUwNDM1XHUwNDNCXHUwNDM4IFJHQkEzMkYsIFx1MDQ0Mlx1MDQzNVx1MDQzQVx1MDQ0MVx1MDQ0Mlx1MDQ0M1x1MDQ0MFx1MDQ0QiBORUFSRVNUICsgQ0xBTVBfVE9fRURHRS5cbiAqIFx1MDQyMlx1MDQzRVx1MDQzQlx1MDQ0Q1x1MDQzQVx1MDQzRSBOb2RlOiBcdTA0NEZcdTA0MzRcdTA0NDBcdTA0M0UgKHNyYy9jb3JlKSBcdTA0M0VcdTA0NDIgXHUwNDREXHUwNDQyXHUwNDNFXHUwNDMzXHUwNDNFIFx1MDQ0NFx1MDQzMFx1MDQzOVx1MDQzQlx1MDQzMCBcdTA0M0RcdTA0MzUgXHUwNDM3XHUwNDMwXHUwNDMyXHUwNDM4XHUwNDQxXHUwNDM4XHUwNDQyIFx1MDQzOCBcdTA0MzIgXHUwNDNGXHUwNDQwXHUwNDM4XHUwNDNCXHUwNDNFXHUwNDM2XHUwNDM1XHUwNDNEXHUwNDM4XHUwNDM1IFx1MDQzRVx1MDQzRCBcdTA0M0RcdTA0MzUgXHUwNDNGXHUwNDNFXHUwNDNGXHUwNDMwXHUwNDM0XHUwNDMwXHUwNDM1XHUwNDQyLlxuICpcbiAqIENocm9taXVtIFx1MDQzMVx1MDQzNVx1MDQ0MFx1MDQ1MVx1MDQ0Mlx1MDQ0MVx1MDQ0RiBcdTA0MzhcdTA0MzcgS0VZSU5HX0NIUk9NSVVNLCBcdTA0MzhcdTA0M0RcdTA0MzBcdTA0NDdcdTA0MzUgXHUwNDM4XHUwNDM3IC9vcHQvcHctYnJvd3NlcnMvY2hyb21pdW0gKFx1MDQzRVx1MDQzMVx1MDQ0MFx1MDQzMFx1MDQzNyBcdTA0NDFcdTA0MzVcdTA0NDFcdTA0NDFcdTA0MzhcdTA0MzgpLCBcdTA0MzhcdTA0M0RcdTA0MzBcdTA0NDdcdTA0MzUgXHUwNDM4XHUwNDM3IHBsYXl3cmlnaHQtY29yZS5cbiAqIFx1MDQxNVx1MDQ0MVx1MDQzQlx1MDQzOCBcdTA0MzdcdTA0MzBcdTA0M0ZcdTA0NDNcdTA0NDFcdTA0NDJcdTA0MzhcdTA0NDJcdTA0NEMgXHUwNDNEXHUwNDM1XHUwNDNCXHUwNDRDXHUwNDM3XHUwNDRGIFx1MjAxNCBgbGF1bmNoR3B1KClgIFx1MDQzMlx1MDQzRVx1MDQzN1x1MDQzMlx1MDQ0MFx1MDQzMFx1MDQ0OVx1MDQzMFx1MDQzNVx1MDQ0MiBudWxsLCBcdTA0MzggR1BVLVx1MDQ0Mlx1MDQzNVx1MDQ0MVx1MDQ0Mlx1MDQ0QiBcdTA0M0ZcdTA0M0VcdTA0M0NcdTA0MzVcdTA0NDdcdTA0MzBcdTA0NEVcdTA0NDJcdTA0NDFcdTA0NEYgXHUwNDNGXHUwNDQwXHUwNDNFXHUwNDNGXHUwNDQzXHUwNDQ5XHUwNDM1XHUwNDNEXHUwNDNEXHUwNDRCXHUwNDNDXHUwNDM4IChcdTA0MzAgXHUwNDNEXHUwNDM1IFx1MDQzRlx1MDQ0MFx1MDQzRVx1MDQzOVx1MDQzNFx1MDQzNVx1MDQzRFx1MDQzRFx1MDQ0Qlx1MDQzQ1x1MDQzOCkuXG4gKi9cbmltcG9ydCB7IGV4aXN0c1N5bmMgfSBmcm9tICdub2RlOmZzJztcbmltcG9ydCB7IGNyZWF0ZVJlcXVpcmUgfSBmcm9tICdub2RlOm1vZHVsZSc7XG5pbXBvcnQgeyBLRVlJTkdfQ09NTU9OLCBLRVlJTkdfSEVBRCwgS0VZSU5HX1BBU1NFUywgdHlwZSBQYXNzTmFtZSB9IGZyb20gJy4vZ2xzbC5qcyc7XG5pbXBvcnQgdHlwZSB7IEltZyB9IGZyb20gJy4vaW1hZ2UuanMnO1xuaW1wb3J0IHR5cGUgeyBQYXNzRGVzYyB9IGZyb20gJy4vcGxhbi5qcyc7XG5cbmV4cG9ydCBpbnRlcmZhY2UgR3B1SW5mbyB7IHJlbmRlcmVyOiBzdHJpbmc7IHZlbmRvcjogc3RyaW5nOyB2ZXJzaW9uOiBzdHJpbmc7IGZsb2F0VGFyZ2V0czogYm9vbGVhbiB9XG5leHBvcnQgaW50ZXJmYWNlIEdwdVNlc3Npb24ge1xuICBpbmZvOiBHcHVJbmZvO1xuICBydW4ocGxhbjogUGFzc0Rlc2NbXSwgaW5wdXRzOiBSZWNvcmQ8c3RyaW5nLCBJbWc+LCBrZWVwPzogc3RyaW5nW10pOiBQcm9taXNlPHsgb3V0OiBJbWc7IGtlcHQ6IFJlY29yZDxzdHJpbmcsIEltZz4gfT47XG4gIC8qKiBcdTA0MjFcdTA0M0FcdTA0M0VcdTA0M0NcdTA0M0ZcdTA0MzhcdTA0M0JcdTA0MzhcdTA0NDBcdTA0M0VcdTA0MzJcdTA0MzBcdTA0NDJcdTA0NEMgXHUwNDMyXHUwNDQxXHUwNDM1IFx1MDQ0OFx1MDQzNVx1MDQzOVx1MDQzNFx1MDQzNVx1MDQ0MFx1MDQ0QjsgXHUwNDMyXHUwNDM1XHUwNDQwXHUwNDNEXHUwNDQzXHUwNDQyXHUwNDRDIFx1MDQzNlx1MDQ0M1x1MDQ0MFx1MDQzRFx1MDQzMFx1MDQzQiBcdTA0M0VcdTA0NDhcdTA0MzhcdTA0MzFcdTA0M0VcdTA0M0EgXHUwNDNBXHUwNDNFXHUwNDNDXHUwNDNGXHUwNDM4XHUwNDNCXHUwNDRGXHUwNDQ2XHUwNDM4XHUwNDM4IChcdTA0M0ZcdTA0NDNcdTA0NDFcdTA0NDJcdTA0M0UgXHUyMDE0IFx1MDQzMlx1MDQ0MVx1MDQ1MSBcdTA0NDVcdTA0M0VcdTA0NDBcdTA0M0VcdTA0NDhcdTA0M0UpLiAqL1xuICBjb21waWxlQWxsKCk6IFByb21pc2U8c3RyaW5nW10+O1xuICBjbG9zZSgpOiBQcm9taXNlPHZvaWQ+O1xufVxuXG5jb25zdCBiNjQgPSAoZjogRmxvYXQzMkFycmF5KTogc3RyaW5nID0+IEJ1ZmZlci5mcm9tKGYuYnVmZmVyLCBmLmJ5dGVPZmZzZXQsIGYuYnl0ZUxlbmd0aCkudG9TdHJpbmcoJ2Jhc2U2NCcpO1xuY29uc3QgZnJvbUI2NCA9IChzOiBzdHJpbmcsIHc6IG51bWJlciwgaDogbnVtYmVyKTogSW1nID0+IHsgY29uc3QgYnVmID0gQnVmZmVyLmZyb20ocywgJ2Jhc2U2NCcpOyBjb25zdCBkYXRhID0gbmV3IEZsb2F0MzJBcnJheShidWYuYnVmZmVyLnNsaWNlKGJ1Zi5ieXRlT2Zmc2V0LCBidWYuYnl0ZU9mZnNldCArIGJ1Zi5ieXRlTGVuZ3RoKSk7IHJldHVybiB7IHcsIGgsIGRhdGEgfTsgfTtcblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGxhdW5jaEdwdSgpOiBQcm9taXNlPEdwdVNlc3Npb24gfCBudWxsPiB7XG4gIGxldCBjaHJvbWl1bTogdHlwZW9mIGltcG9ydCgncGxheXdyaWdodC1jb3JlJykuY2hyb21pdW07XG4gIHRyeSB7IGNocm9taXVtID0gKGNyZWF0ZVJlcXVpcmUoaW1wb3J0Lm1ldGEudXJsKSgncGxheXdyaWdodC1jb3JlJykgYXMgdHlwZW9mIGltcG9ydCgncGxheXdyaWdodC1jb3JlJykpLmNocm9taXVtOyB9IGNhdGNoIHsgcmV0dXJuIG51bGw7IH1cbiAgY29uc3QgY2FuZGlkYXRlcyA9IFtwcm9jZXNzLmVudi5LRVlJTkdfQ0hST01JVU0sICcvb3B0L3B3LWJyb3dzZXJzL2Nocm9taXVtJywgdW5kZWZpbmVkXS5maWx0ZXIoKHgpID0+IHggPT09IHVuZGVmaW5lZCB8fCAodHlwZW9mIHggPT09ICdzdHJpbmcnICYmIGV4aXN0c1N5bmMoeCkpKTtcbiAgZm9yIChjb25zdCBleGUgb2YgY2FuZGlkYXRlcykge1xuICAgIHRyeSB7XG4gICAgICBjb25zdCBicm93c2VyID0gYXdhaXQgY2hyb21pdW0ubGF1bmNoKHsgLi4uKGV4ZSA/IHsgZXhlY3V0YWJsZVBhdGg6IGV4ZSB9IDoge30pLCBhcmdzOiBbJy0tdXNlLWdsPWFuZ2xlJywgJy0tdXNlLWFuZ2xlPXN3aWZ0c2hhZGVyJywgJy0tZW5hYmxlLXVuc2FmZS1zd2lmdHNoYWRlcicsICctLWlnbm9yZS1ncHUtYmxvY2tsaXN0JywgJy0tbm8tc2FuZGJveCddIH0pO1xuICAgICAgY29uc3QgcGFnZSA9IGF3YWl0IGJyb3dzZXIubmV3UGFnZSgpO1xuICAgICAgY29uc3Qgc2hhZGVyczogUmVjb3JkPHN0cmluZywgc3RyaW5nPiA9IHt9O1xuICAgICAgZm9yIChjb25zdCBrIG9mIE9iamVjdC5rZXlzKEtFWUlOR19QQVNTRVMpKSBzaGFkZXJzW2tdID0gS0VZSU5HX0hFQUQgKyBLRVlJTkdfQ09NTU9OICsgS0VZSU5HX1BBU1NFU1trIGFzIFBhc3NOYW1lXTtcbiAgICAgIGNvbnN0IGluZm8gPSAoYXdhaXQgcGFnZS5ldmFsdWF0ZShgKCgpID0+IHtcbiAgICAgICAgY29uc3QgZ2wgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdjYW52YXMnKS5nZXRDb250ZXh0KCd3ZWJnbDInKTtcbiAgICAgICAgaWYgKCFnbCkgcmV0dXJuIG51bGw7XG4gICAgICAgIGNvbnN0IGRiZyA9IGdsLmdldEV4dGVuc2lvbignV0VCR0xfZGVidWdfcmVuZGVyZXJfaW5mbycpO1xuICAgICAgICByZXR1cm4geyByZW5kZXJlcjogZGJnID8gU3RyaW5nKGdsLmdldFBhcmFtZXRlcihkYmcuVU5NQVNLRURfUkVOREVSRVJfV0VCR0wpKSA6ICd1bmtub3duJywgdmVuZG9yOiBkYmcgPyBTdHJpbmcoZ2wuZ2V0UGFyYW1ldGVyKGRiZy5VTk1BU0tFRF9WRU5ET1JfV0VCR0wpKSA6ICd1bmtub3duJywgdmVyc2lvbjogU3RyaW5nKGdsLmdldFBhcmFtZXRlcihnbC5WRVJTSU9OKSksIGZsb2F0VGFyZ2V0czogISFnbC5nZXRFeHRlbnNpb24oJ0VYVF9jb2xvcl9idWZmZXJfZmxvYXQnKSB9O1xuICAgICAgfSkoKWApKSBhcyBHcHVJbmZvIHwgbnVsbDtcbiAgICAgIGlmICghaW5mbyB8fCAhaW5mby5mbG9hdFRhcmdldHMpIHsgYXdhaXQgYnJvd3Nlci5jbG9zZSgpOyBjb250aW51ZTsgfVxuICAgICAgYXdhaXQgcGFnZS5ldmFsdWF0ZShgd2luZG93Ll9fc2hhZGVycyA9ICR7SlNPTi5zdHJpbmdpZnkoc2hhZGVycyl9OyAke0hBUk5FU1N9YCk7XG4gICAgICByZXR1cm4ge1xuICAgICAgICBpbmZvLFxuICAgICAgICBhc3luYyBydW4ocGxhbiwgaW5wdXRzLCBrZWVwID0gW10pIHtcbiAgICAgICAgICBjb25zdCB3ID0gT2JqZWN0LnZhbHVlcyhpbnB1dHMpWzBdIS53LCBoID0gT2JqZWN0LnZhbHVlcyhpbnB1dHMpWzBdIS5oO1xuICAgICAgICAgIGNvbnN0IHBheWxvYWQgPSB7IHcsIGgsIHBsYW4sIGtlZXAsIGlucHV0czogT2JqZWN0LmZyb21FbnRyaWVzKE9iamVjdC5lbnRyaWVzKGlucHV0cykubWFwKChbaywgdl0pID0+IFtrLCBiNjQodi5kYXRhKV0pKSB9O1xuICAgICAgICAgIGNvbnN0IHJlcyA9IChhd2FpdCBwYWdlLmV2YWx1YXRlKGB3aW5kb3cuX19ydW4oJHtKU09OLnN0cmluZ2lmeShwYXlsb2FkKX0pYCkpIGFzIHsgb3V0OiBzdHJpbmc7IGtlcHQ6IFJlY29yZDxzdHJpbmcsIHN0cmluZz47IGVycm9yPzogc3RyaW5nIH07XG4gICAgICAgICAgaWYgKHJlcy5lcnJvcikgdGhyb3cgbmV3IEVycm9yKHJlcy5lcnJvcik7XG4gICAgICAgICAgY29uc3Qga2VwdDogUmVjb3JkPHN0cmluZywgSW1nPiA9IHt9O1xuICAgICAgICAgIGZvciAoY29uc3QgW2ssIHZdIG9mIE9iamVjdC5lbnRyaWVzKHJlcy5rZXB0KSkga2VwdFtrXSA9IGZyb21CNjQodiwgdywgaCk7XG4gICAgICAgICAgcmV0dXJuIHsgb3V0OiBmcm9tQjY0KHJlcy5vdXQsIHcsIGgpLCBrZXB0IH07XG4gICAgICAgIH0sXG4gICAgICAgIGFzeW5jIGNvbXBpbGVBbGwoKSB7IHJldHVybiAoYXdhaXQgcGFnZS5ldmFsdWF0ZSgnd2luZG93Ll9fY29tcGlsZUFsbCgpJykpIGFzIHN0cmluZ1tdOyB9LFxuICAgICAgICBhc3luYyBjbG9zZSgpIHsgYXdhaXQgYnJvd3Nlci5jbG9zZSgpOyB9LFxuICAgICAgfTtcbiAgICB9IGNhdGNoIHsgLyogXHUwNDNGXHUwNDQwXHUwNDNFXHUwNDMxXHUwNDQzXHUwNDM1XHUwNDNDIFx1MDQ0MVx1MDQzQlx1MDQzNVx1MDQzNFx1MDQ0M1x1MDQ0RVx1MDQ0OVx1MDQzOFx1MDQzOSAqLyB9XG4gIH1cbiAgcmV0dXJuIG51bGw7XG59XG5cbi8qKiBcdTA0MUFcdTA0M0VcdTA0MzQgXHUwNDQxXHUwNDQyXHUwNDQwXHUwNDMwXHUwNDNEXHUwNDM4XHUwNDQ2XHUwNDRCIChcdTA0NDFcdTA0NDJcdTA0NDBcdTA0M0VcdTA0M0FcdTA0M0VcdTA0MzkgXHUyMDE0IFx1MDQzMlx1MDQ0Qlx1MDQzRlx1MDQzRVx1MDQzQlx1MDQzRFx1MDQ0Rlx1MDQzNVx1MDQ0Mlx1MDQ0MVx1MDQ0RiBcdTA0MzIgXHUwNDMxXHUwNDQwXHUwNDMwXHUwNDQzXHUwNDM3XHUwNDM1XHUwNDQwXHUwNDM1KS4gXHUwNDIxXHUwNDQyXHUwNDQwXHUwNDNFXHUwNDNBXHUwNDMwIDAgXHUwNDM4XHUwNDM3XHUwNDNFXHUwNDMxXHUwNDQwXHUwNDMwXHUwNDM2XHUwNDM1XHUwNDNEXHUwNDM4XHUwNDRGIFx1MjAxNCBcdTA0MzJcdTA0MzVcdTA0NDBcdTA0NDVcdTA0M0RcdTA0NEZcdTA0NEY7IFx1MDQzMiBHTCBcdTIwMTQgXHUwNDNEXHUwNDM4XHUwNDM2XHUwNDNEXHUwNDRGXHUwNDRGLCBcdTA0M0ZcdTA0M0VcdTA0NERcdTA0NDJcdTA0M0VcdTA0M0NcdTA0NDMgXHUwNDNGXHUwNDM1XHUwNDQwXHUwNDM1XHUwNDMyXHUwNDNFXHUwNDQwXHUwNDMwXHUwNDQ3XHUwNDM4XHUwNDMyXHUwNDMwXHUwNDM1XHUwNDNDIFx1MDQzRlx1MDQ0MFx1MDQzOCBcdTA0MzdcdTA0MzBcdTA0MzNcdTA0NDBcdTA0NDNcdTA0MzdcdTA0M0FcdTA0MzUgXHUwNDM4IFx1MDQ0N1x1MDQ0Mlx1MDQzNVx1MDQzRFx1MDQzOFx1MDQzOC4gKi9cbmNvbnN0IEhBUk5FU1MgPSAvKiBqcyAqLyBgXG4oKCkgPT4ge1xuICBjb25zdCBnbCA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2NhbnZhcycpLmdldENvbnRleHQoJ3dlYmdsMicsIHsgYW50aWFsaWFzOiBmYWxzZSwgYWxwaGE6IHRydWUsIHByZW11bHRpcGxpZWRBbHBoYTogZmFsc2UsIHByZXNlcnZlRHJhd2luZ0J1ZmZlcjogdHJ1ZSB9KTtcbiAgZ2wuZ2V0RXh0ZW5zaW9uKCdFWFRfY29sb3JfYnVmZmVyX2Zsb2F0Jyk7XG4gIGNvbnN0IFZTID0gJ2F0dHJpYnV0ZSB2ZWMyIHA7IHZhcnlpbmcgdmVjMiB2VXY7IHZvaWQgbWFpbigpeyB2VXYgPSBwKjAuNSswLjU7IGdsX1Bvc2l0aW9uID0gdmVjNChwLDAuMCwxLjApOyB9JztcbiAgY29uc3QgcHJvZ3MgPSB7fTtcbiAgZnVuY3Rpb24gY29tcGlsZShuYW1lKSB7XG4gICAgaWYgKHByb2dzW25hbWVdKSByZXR1cm4gcHJvZ3NbbmFtZV07XG4gICAgY29uc3QgbWsgPSAodHlwZSwgc3JjKSA9PiB7IGNvbnN0IHMgPSBnbC5jcmVhdGVTaGFkZXIodHlwZSk7IGdsLnNoYWRlclNvdXJjZShzLCBzcmMpOyBnbC5jb21waWxlU2hhZGVyKHMpOyBpZiAoIWdsLmdldFNoYWRlclBhcmFtZXRlcihzLCBnbC5DT01QSUxFX1NUQVRVUykpIHRocm93IG5ldyBFcnJvcihuYW1lICsgJzogJyArIGdsLmdldFNoYWRlckluZm9Mb2cocykpOyByZXR1cm4gczsgfTtcbiAgICAvLyB2VXYgXHUwNDNFXHUwNDMxXHUwNDRBXHUwNDRGXHUwNDMyXHUwNDNCXHUwNDM1XHUwNDNEIFx1MDQzMiBWUyBcdTA0MzggXHUwNDMyIEhFQUQgXHUwNDQ0XHUwNDQwXHUwNDMwXHUwNDMzXHUwNDNDXHUwNDM1XHUwNDNEXHUwNDQyXHUwNDNEXHUwNDNFXHUwNDMzXHUwNDNFIFx1MDQzQVx1MDQzMFx1MDQzQSB2YXJ5aW5nIFx1MjAxNCBcdTA0MzRcdTA0M0JcdTA0NEYgXHUwNDMyXHUwNDM1XHUwNDQwXHUwNDQ4XHUwNDM4XHUwNDNEXHUwNDNEXHUwNDNFXHUwNDMzXHUwNDNFIFx1MDQzNFx1MDQzRVx1MDQzMVx1MDQzMFx1MDQzMlx1MDQzOFx1MDQzQyBcdTA0M0VcdTA0MzFcdTA0NEFcdTA0NEZcdTA0MzJcdTA0M0JcdTA0MzVcdTA0M0RcdTA0MzhcdTA0MzVcbiAgICBjb25zdCB2cyA9IG1rKGdsLlZFUlRFWF9TSEFERVIsICdwcmVjaXNpb24gaGlnaHAgZmxvYXQ7XFxcXG4nICsgVlMpO1xuICAgIGNvbnN0IGZzID0gbWsoZ2wuRlJBR01FTlRfU0hBREVSLCAncHJlY2lzaW9uIGhpZ2hwIGZsb2F0O1xcXFxucHJlY2lzaW9uIGhpZ2hwIHNhbXBsZXIyRDtcXFxcbicgKyB3aW5kb3cuX19zaGFkZXJzW25hbWVdKTtcbiAgICBjb25zdCBwciA9IGdsLmNyZWF0ZVByb2dyYW0oKTsgZ2wuYXR0YWNoU2hhZGVyKHByLCB2cyk7IGdsLmF0dGFjaFNoYWRlcihwciwgZnMpO1xuICAgIGdsLmJpbmRBdHRyaWJMb2NhdGlvbihwciwgMCwgJ3AnKTsgZ2wubGlua1Byb2dyYW0ocHIpO1xuICAgIGlmICghZ2wuZ2V0UHJvZ3JhbVBhcmFtZXRlcihwciwgZ2wuTElOS19TVEFUVVMpKSB0aHJvdyBuZXcgRXJyb3IobmFtZSArICcgbGluazogJyArIGdsLmdldFByb2dyYW1JbmZvTG9nKHByKSk7XG4gICAgcHJvZ3NbbmFtZV0gPSBwcjsgcmV0dXJuIHByO1xuICB9XG4gIHdpbmRvdy5fX2NvbXBpbGVBbGwgPSAoKSA9PiB7IGNvbnN0IGVycnMgPSBbXTsgZm9yIChjb25zdCBrIG9mIE9iamVjdC5rZXlzKHdpbmRvdy5fX3NoYWRlcnMpKSB7IHRyeSB7IGNvbXBpbGUoayk7IH0gY2F0Y2ggKGUpIHsgZXJycy5wdXNoKFN0cmluZyhlLm1lc3NhZ2UpKTsgfSB9IHJldHVybiBlcnJzOyB9O1xuICBjb25zdCBidWYgPSBnbC5jcmVhdGVCdWZmZXIoKTsgZ2wuYmluZEJ1ZmZlcihnbC5BUlJBWV9CVUZGRVIsIGJ1Zik7XG4gIGdsLmJ1ZmZlckRhdGEoZ2wuQVJSQVlfQlVGRkVSLCBuZXcgRmxvYXQzMkFycmF5KFstMSwtMSwgMSwtMSwgLTEsMSwgMSwxXSksIGdsLlNUQVRJQ19EUkFXKTtcbiAgZ2wuZW5hYmxlVmVydGV4QXR0cmliQXJyYXkoMCk7IGdsLnZlcnRleEF0dHJpYlBvaW50ZXIoMCwgMiwgZ2wuRkxPQVQsIGZhbHNlLCAwLCAwKTtcbiAgY29uc3QgZmxpcCA9IChhLCB3LCBoKSA9PiB7IGNvbnN0IG8gPSBuZXcgRmxvYXQzMkFycmF5KGEubGVuZ3RoKTsgZm9yIChsZXQgeSA9IDA7IHkgPCBoOyB5KyspIG8uc2V0KGEuc3ViYXJyYXkoKGgtMS15KSp3KjQsIChoLXkpKncqNCksIHkqdyo0KTsgcmV0dXJuIG87IH07XG4gIGNvbnN0IHVuYjY0ID0gKHMpID0+IHsgY29uc3QgYmluID0gYXRvYihzKTsgY29uc3QgdSA9IG5ldyBVaW50OEFycmF5KGJpbi5sZW5ndGgpOyBmb3IgKGxldCBpID0gMDsgaSA8IGJpbi5sZW5ndGg7IGkrKykgdVtpXSA9IGJpbi5jaGFyQ29kZUF0KGkpOyByZXR1cm4gbmV3IEZsb2F0MzJBcnJheSh1LmJ1ZmZlcik7IH07XG4gIGNvbnN0IHRvYjY0ID0gKGYpID0+IHsgY29uc3QgdSA9IG5ldyBVaW50OEFycmF5KGYuYnVmZmVyLCBmLmJ5dGVPZmZzZXQsIGYuYnl0ZUxlbmd0aCk7IGxldCBzID0gJyc7IGZvciAobGV0IGkgPSAwOyBpIDwgdS5sZW5ndGg7IGkgKz0gMHg4MDAwKSBzICs9IFN0cmluZy5mcm9tQ2hhckNvZGUuYXBwbHkobnVsbCwgdS5zdWJhcnJheShpLCBpICsgMHg4MDAwKSk7IHJldHVybiBidG9hKHMpOyB9O1xuICBmdW5jdGlvbiBtYWtlVGV4KHcsIGgsIGRhdGEpIHtcbiAgICBjb25zdCB0ID0gZ2wuY3JlYXRlVGV4dHVyZSgpOyBnbC5iaW5kVGV4dHVyZShnbC5URVhUVVJFXzJELCB0KTtcbiAgICBnbC50ZXhJbWFnZTJEKGdsLlRFWFRVUkVfMkQsIDAsIGdsLlJHQkEzMkYsIHcsIGgsIDAsIGdsLlJHQkEsIGdsLkZMT0FULCBkYXRhKTtcbiAgICBmb3IgKGNvbnN0IFtrLCB2XSBvZiBbW2dsLlRFWFRVUkVfTUlOX0ZJTFRFUiwgZ2wuTkVBUkVTVF0sIFtnbC5URVhUVVJFX01BR19GSUxURVIsIGdsLk5FQVJFU1RdLCBbZ2wuVEVYVFVSRV9XUkFQX1MsIGdsLkNMQU1QX1RPX0VER0VdLCBbZ2wuVEVYVFVSRV9XUkFQX1QsIGdsLkNMQU1QX1RPX0VER0VdXSkgZ2wudGV4UGFyYW1ldGVyaShnbC5URVhUVVJFXzJELCBrLCB2KTtcbiAgICByZXR1cm4gdDtcbiAgfVxuICBmdW5jdGlvbiByZWFkVGV4KHQsIHcsIGgpIHtcbiAgICBjb25zdCBmYiA9IGdsLmNyZWF0ZUZyYW1lYnVmZmVyKCk7IGdsLmJpbmRGcmFtZWJ1ZmZlcihnbC5GUkFNRUJVRkZFUiwgZmIpO1xuICAgIGdsLmZyYW1lYnVmZmVyVGV4dHVyZTJEKGdsLkZSQU1FQlVGRkVSLCBnbC5DT0xPUl9BVFRBQ0hNRU5UMCwgZ2wuVEVYVFVSRV8yRCwgdCwgMCk7XG4gICAgY29uc3Qgb3V0ID0gbmV3IEZsb2F0MzJBcnJheSh3KmgqNCk7IGdsLnJlYWRQaXhlbHMoMCwgMCwgdywgaCwgZ2wuUkdCQSwgZ2wuRkxPQVQsIG91dCk7XG4gICAgZ2wuYmluZEZyYW1lYnVmZmVyKGdsLkZSQU1FQlVGRkVSLCBudWxsKTsgZ2wuZGVsZXRlRnJhbWVidWZmZXIoZmIpO1xuICAgIHJldHVybiBmbGlwKG91dCwgdywgaCk7XG4gIH1cbiAgd2luZG93Ll9fcnVuID0gKHsgdywgaCwgcGxhbiwga2VlcCwgaW5wdXRzIH0pID0+IHtcbiAgICB0cnkge1xuICAgICAgY29uc3QgdGV4ID0ge307XG4gICAgICBmb3IgKGNvbnN0IFtrLCB2XSBvZiBPYmplY3QuZW50cmllcyhpbnB1dHMpKSB0ZXhba10gPSBtYWtlVGV4KHcsIGgsIGZsaXAodW5iNjQodiksIHcsIGgpKTtcbiAgICAgIGZvciAoY29uc3QgcHMgb2YgcGxhbikge1xuICAgICAgICBjb25zdCBwciA9IGNvbXBpbGUocHMuc2hhZGVyKTsgZ2wudXNlUHJvZ3JhbShwcik7XG4gICAgICAgIGNvbnN0IG91dCA9IG1ha2VUZXgodywgaCwgbnVsbCk7XG4gICAgICAgIGNvbnN0IGZiID0gZ2wuY3JlYXRlRnJhbWVidWZmZXIoKTsgZ2wuYmluZEZyYW1lYnVmZmVyKGdsLkZSQU1FQlVGRkVSLCBmYik7XG4gICAgICAgIGdsLmZyYW1lYnVmZmVyVGV4dHVyZTJEKGdsLkZSQU1FQlVGRkVSLCBnbC5DT0xPUl9BVFRBQ0hNRU5UMCwgZ2wuVEVYVFVSRV8yRCwgb3V0LCAwKTtcbiAgICAgICAgZ2wudmlld3BvcnQoMCwgMCwgdywgaCk7XG4gICAgICAgIGxldCB1bml0ID0gMDtcbiAgICAgICAgY29uc3QgYmluZCA9IChuYW1lLCBpZCkgPT4geyBjb25zdCBsb2MgPSBnbC5nZXRVbmlmb3JtTG9jYXRpb24ocHIsIG5hbWUpOyBpZiAoIWxvYykgcmV0dXJuOyBnbC5hY3RpdmVUZXh0dXJlKGdsLlRFWFRVUkUwICsgdW5pdCk7IGdsLmJpbmRUZXh0dXJlKGdsLlRFWFRVUkVfMkQsIHRleFtpZF0pOyBnbC51bmlmb3JtMWkobG9jLCB1bml0KyspOyB9O1xuICAgICAgICBiaW5kKCd0ZXgnLCBwcy5pbnB1dHMudGV4KTtcbiAgICAgICAgZm9yIChjb25zdCBbbmFtZSwgaWRdIG9mIE9iamVjdC5lbnRyaWVzKHBzLmlucHV0cykpIGlmIChuYW1lICE9PSAndGV4JykgYmluZChuYW1lLCBpZCk7XG4gICAgICAgIGNvbnN0IHIgPSBnbC5nZXRVbmlmb3JtTG9jYXRpb24ocHIsICdyZXMnKTsgaWYgKHIpIGdsLnVuaWZvcm0yZihyLCB3LCBoKTtcbiAgICAgICAgZm9yIChjb25zdCBbaywgdl0gb2YgT2JqZWN0LmVudHJpZXMocHMudW5pZm9ybXMpKSB7XG4gICAgICAgICAgY29uc3QgbG9jID0gZ2wuZ2V0VW5pZm9ybUxvY2F0aW9uKHByLCBrKTsgaWYgKCFsb2MpIGNvbnRpbnVlO1xuICAgICAgICAgIGlmIChBcnJheS5pc0FycmF5KHYpKSB7IGlmICh2Lmxlbmd0aCA9PT0gMikgZ2wudW5pZm9ybTJmKGxvYywgdlswXSwgdlsxXSk7IGVsc2UgZ2wudW5pZm9ybTNmKGxvYywgdlswXSwgdlsxXSwgdlsyXSk7IH0gZWxzZSBnbC51bmlmb3JtMWYobG9jLCB2KTtcbiAgICAgICAgfVxuICAgICAgICBnbC5kcmF3QXJyYXlzKGdsLlRSSUFOR0xFX1NUUklQLCAwLCA0KTtcbiAgICAgICAgY29uc3Qgc3QgPSBnbC5jaGVja0ZyYW1lYnVmZmVyU3RhdHVzKGdsLkZSQU1FQlVGRkVSKTtcbiAgICAgICAgaWYgKHN0ICE9PSBnbC5GUkFNRUJVRkZFUl9DT01QTEVURSkgdGhyb3cgbmV3IEVycm9yKCdmcmFtZWJ1ZmZlciBpbmNvbXBsZXRlICcgKyBzdCk7XG4gICAgICAgIGdsLmJpbmRGcmFtZWJ1ZmZlcihnbC5GUkFNRUJVRkZFUiwgbnVsbCk7IGdsLmRlbGV0ZUZyYW1lYnVmZmVyKGZiKTtcbiAgICAgICAgdGV4W3BzLm91dHB1dF0gPSBvdXQ7XG4gICAgICB9XG4gICAgICBjb25zdCBrZXB0ID0ge307IGZvciAoY29uc3QgayBvZiBrZWVwKSBpZiAodGV4W2tdKSBrZXB0W2tdID0gdG9iNjQocmVhZFRleCh0ZXhba10sIHcsIGgpKTtcbiAgICAgIGNvbnN0IHJlcyA9IHsgb3V0OiB0b2I2NChyZWFkVGV4KHRleC5vdXQsIHcsIGgpKSwga2VwdCB9O1xuICAgICAgZm9yIChjb25zdCB0IG9mIE9iamVjdC52YWx1ZXModGV4KSkgZ2wuZGVsZXRlVGV4dHVyZSh0KTtcbiAgICAgIHJldHVybiByZXM7XG4gICAgfSBjYXRjaCAoZSkgeyByZXR1cm4geyBvdXQ6ICcnLCBrZXB0OiB7fSwgZXJyb3I6IFN0cmluZyhlICYmIGUubWVzc2FnZSB8fCBlKSB9OyB9XG4gIH07XG59KSgpO1xuYDtcbiIsICIvKipcbiAqIEdMU0wtXHUwNDNGXHUwNDQwXHUwNDNFXHUwNDQyXHUwNDNFXHUwNDQyXHUwNDM4XHUwNDNGIChHTFNMIEVTIDEuMDA6IFx1MDQ0Mlx1MDQzRVx1MDQ0MiBcdTA0MzZcdTA0MzUgXHUwNDM0XHUwNDM4XHUwNDMwXHUwNDNCXHUwNDM1XHUwNDNBXHUwNDQyLCBcdTA0NDdcdTA0NDJcdTA0M0UgXHUwNDQzIFx1MDQ0OFx1MDQzNVx1MDQzOVx1MDQzNFx1MDQzNVx1MDQ0MFx1MDQzRVx1MDQzMiBgZngtY2hhaW4udHNgOyBcdTA0NDBcdTA0MzBcdTA0MzFcdTA0M0VcdTA0NDJcdTA0MzBcdTA0MzVcdTA0NDIgXHUwNDM4IFx1MDQzMiBXZWJHTDEsIFx1MDQzOCBcdTA0MzIgV2ViR0wyKS5cbiAqXG4gKiBcdTA0MUFcdTA0MzBcdTA0MzZcdTA0MzRcdTA0NEJcdTA0MzkgXHUwNDNGXHUwNDQwXHUwNDNFXHUwNDQ1XHUwNDNFXHUwNDM0ID0gS0VZSU5HX0hFQUQgKyBLRVlJTkdfQ09NTU9OICsgXHUwNDQyXHUwNDM1XHUwNDNCXHUwNDNFIFx1MDQzOFx1MDQzNyBLRVlJTkdfUEFTU0VTW1x1MDQzOFx1MDQzQ1x1MDQ0Rl0uIFx1MDQxOFx1MDQzQ1x1MDQzNVx1MDQzRFx1MDQzMCBcdTA0NDRcdTA0NDNcdTA0M0RcdTA0M0FcdTA0NDZcdTA0MzhcdTA0MzkgXHUwNDNEXHUwNDMwXHUwNDQ3XHUwNDM4XHUwNDNEXHUwNDMwXHUwNDRFXHUwNDQyXHUwNDQxXHUwNDRGIFx1MDQ0MSBga2AsXG4gKiBcdTA0NDdcdTA0NDJcdTA0M0VcdTA0MzFcdTA0NEIgXHUwNDNEXHUwNDM1IFx1MDQzRlx1MDQzNVx1MDQ0MFx1MDQzNVx1MDQ0MVx1MDQzNVx1MDQzQVx1MDQzMFx1MDQ0Mlx1MDQ0Q1x1MDQ0MVx1MDQ0RiBcdTA0NDEgYEhFQURgIFx1MDQ0Nlx1MDQzNVx1MDQzRlx1MDQzRVx1MDQ0N1x1MDQzQVx1MDQzOCAoaGFzaCwgdm5vaXNlLCBsdW1hKS4gVW5pZm9ybS1cdTA0NEIgYHRleGAgXHUwNDM4IGByZXNgIFx1MDQ0Mlx1MDQzNSBcdTA0MzZcdTA0MzUsIFx1MDQ0N1x1MDQ0Mlx1MDQzRSBcdTA0MzIgXHUwNDQ2XHUwNDM1XHUwNDNGXHUwNDNFXHUwNDQ3XHUwNDNBXHUwNDM1LlxuICpcbiAqIFx1MDQxNFx1MDQzRVx1MDQzM1x1MDQzRVx1MDQzMlx1MDQzRVx1MDQ0MFx1MDQ1MVx1MDQzRFx1MDQzRFx1MDQzRVx1MDQ0MVx1MDQ0Mlx1MDQzOCAoXHUwNDNGXHUwNDNFXHUwNDM0XHUwNDQwXHUwNDNFXHUwNDMxXHUwNDNEXHUwNDNFIFx1MjAxNCBSRUFETUUpOlxuICogIFx1MjAyMiBcdTA0M0FcdTA0M0VcdTA0M0VcdTA0NDBcdTA0MzRcdTA0MzhcdTA0M0RcdTA0MzBcdTA0NDJcdTA0NEI6IHZVdiBcdTIyMDggWzAsMV0sIFx1MDQzRFx1MDQzMFx1MDQ0N1x1MDQzMFx1MDQzQlx1MDQzRSBcdTA0NDFcdTA0M0JcdTA0MzVcdTA0MzJcdTA0MzAtXHUwNDQxXHUwNDNEXHUwNDM4XHUwNDM3XHUwNDQzLCBcdTA0NDZcdTA0MzVcdTA0M0RcdTA0NDJcdTA0NDBcdTA0NEIgXHUwNDQyXHUwNDM1XHUwNDNBXHUwNDQxXHUwNDM1XHUwNDNCXHUwNDM1XHUwNDM5IFx1MDQzMiAoaSswLjUpL3JlczsgXHUwNDQxXHUwNDNDXHUwNDM1XHUwNDQ5XHUwNDM1XHUwNDNEXHUwNDM4XHUwNDRGIFx1MjAxNCBcdTA0MzIgXHUwNDQyXHUwNDM1XHUwNDNBXHUwNDQxXHUwNDM1XHUwNDNCXHUwNDRGXHUwNDQ1OiB2VXYgKyBkaXJcdTAwQjduL3JlcztcbiAqICBcdTIwMjIgXHUwNDQ0XHUwNDM4XHUwNDNCXHUwNDRDXHUwNDQyXHUwNDQwXHUwNDMwXHUwNDQ2XHUwNDM4XHUwNDRGIFx1MDQ0Mlx1MDQzNVx1MDQzQVx1MDQ0MVx1MDQ0Mlx1MDQ0M1x1MDQ0MCBORUFSRVNULCB3cmFwIENMQU1QX1RPX0VER0UgKFx1MDQzQVx1MDQ0MFx1MDQzMFx1MDQ0RiBcdTA0M0FcdTA0MzBcdTA0MzRcdTA0NDBcdTA0MzAgXHUyMDE0IFx1MDBBQlx1MDQzRlx1MDQzRVx1MDQzMlx1MDQ0Mlx1MDQzRVx1MDQ0MCBcdTA0M0FcdTA0NDBcdTA0MzBcdTA0MzlcdTA0M0RcdTA0MzVcdTA0MzNcdTA0M0UgXHUwNDNGXHUwNDM4XHUwNDNBXHUwNDQxXHUwNDM1XHUwNDNCXHUwNDRGXHUwMEJCKTtcbiAqICBcdTIwMjIgXHUwNDNDXHUwNDMwXHUwNDQyXHUwNDQyXHUwNDM1IFx1MDQzNlx1MDQzOFx1MDQzMlx1MDQ1MVx1MDQ0MiBcdTA0MzIgXHUwNDNBXHUwNDMwXHUwNDNEXHUwNDMwXHUwNDNCXHUwNDM1IFIgKEc9Qj1SLCBBPTEpIFx1MDQ0Mlx1MDQzNVx1MDQzQVx1MDQ0MVx1MDQ0Mlx1MDQ0M1x1MDQ0MFx1MDQ0QiBSR0JBMTZGL1JHQkEzMkY7IDggXHUwNDMxXHUwNDM4XHUwNDQyIFx1MDQzNFx1MDQzQlx1MDQ0RiBcdTA0M0NcdTA0MzBcdTA0NDJcdTA0NDJcdTA0MzUgXHUwNDNEXHUwNDM1IFx1MDQzM1x1MDQzRVx1MDQzNFx1MDQ0Rlx1MDQ0Mlx1MDQ0MVx1MDQ0RiAoXHUwNDQxXHUwNDQyXHUwNDQzXHUwNDNGXHUwNDM1XHUwNDNEXHUwNDRDXHUwNDNBXHUwNDM4IFx1MDQ0MFx1MDQzMFx1MDQ0MVx1MDQ0Mlx1MDQ0M1x1MDQ0OFx1MDQ1MVx1MDQzMlx1MDQzQVx1MDQzOCk7XG4gKiAgXHUyMDIyIFx1MDQzMlx1MDQ0NVx1MDQzRVx1MDQzNCBcdTIwMTQgc3RyYWlnaHQgXHUwNDM4XHUwNDNCXHUwNDM4IHByZW11bHRpcGxpZWQgKHVQcmVtdWxJbiksIFx1MDQzMiBcdTA0M0JcdTA0MzhcdTA0M0RcdTA0MzVcdTA0MzlcdTA0M0RcdTA0M0VcdTA0M0MgXHUwNDQxXHUwNDMyXHUwNDM1XHUwNDQyXHUwNDM1IFx1MDQzOFx1MDQzQlx1MDQzOCBcdTA0M0FcdTA0M0VcdTA0MzRcdTA0MzhcdTA0NDBcdTA0M0VcdTA0MzJcdTA0MzBcdTA0M0RcdTA0M0RcdTA0M0VcdTA0M0MgKHVTcmNMaW5lYXIpO1xuICogICAgXHUwNDQwXHUwNDMwXHUwNDQxXHUwNDQ3XHUwNDUxXHUwNDQyIFx1MDQzOFx1MDQzNFx1MDQ1MVx1MDQ0MiBcdTA0MzIgXHUwNDNGXHUwNDQwXHUwNDNFXHUwNDQxXHUwNDQyXHUwNDQwXHUwNDMwXHUwNDNEXHUwNDQxXHUwNDQyXHUwNDMyXHUwNDM1IHVXb3JrTGluZWFyOyBcdTA0MzJcdTA0NEJcdTA0NDVcdTA0M0VcdTA0MzQgXHUyMDE0IHByZW11bHRpcGxpZWQgXHUwNDM4XHUwNDNCXHUwNDM4IHN0cmFpZ2h0ICh1UHJlbXVsT3V0KSBcdTA0MzIgXHUwNDNGXHUwNDQwXHUwNDNFXHUwNDQxXHUwNDQyXHUwNDQwXHUwNDMwXHUwNDNEXHUwNDQxXHUwNDQyXHUwNDMyXHUwNDM1IFx1MDQzMlx1MDQ0NVx1MDQzRVx1MDQzNFx1MDQzMC5cbiAqL1xuXG5leHBvcnQgY29uc3QgS0VZSU5HX0hFQUQgPSAvKiBnbHNsICovIGBcbnVuaWZvcm0gc2FtcGxlcjJEIHRleDsgdW5pZm9ybSB2ZWMyIHJlcztcbnZhcnlpbmcgdmVjMiB2VXY7XG5gO1xuXG5leHBvcnQgY29uc3QgS0VZSU5HX0NPTU1PTiA9IC8qIGdsc2wgKi8gYFxuI2RlZmluZSBLX0VQUyAxZS01XG51bmlmb3JtIGZsb2F0IHVQcmVtdWxJbjtcbnVuaWZvcm0gZmxvYXQgdVByZW11bE91dDtcbnVuaWZvcm0gZmxvYXQgdVNyY0xpbmVhcjtcbnVuaWZvcm0gZmxvYXQgdVdvcmtMaW5lYXI7XG5cbmZsb2F0IGtFbmMoZmxvYXQgeCkgeyBmbG9hdCBhID0gYWJzKHgpOyBmbG9hdCB5ID0gYSA8PSAwLjAwMzEzMDggPyAxMi45MiAqIGEgOiAxLjA1NSAqIHBvdyhhLCAxLjAgLyAyLjQpIC0gMC4wNTU7IHJldHVybiB4IDwgMC4wID8gLXkgOiB5OyB9XG5mbG9hdCBrRGVjKGZsb2F0IHgpIHsgZmxvYXQgYSA9IGFicyh4KTsgZmxvYXQgeSA9IGEgPD0gMC4wNDA0NSA/IGEgLyAxMi45MiA6IHBvdygoYSArIDAuMDU1KSAvIDEuMDU1LCAyLjQpOyByZXR1cm4geCA8IDAuMCA/IC15IDogeTsgfVxudmVjMyBrRW5jVih2ZWMzIGMpIHsgcmV0dXJuIHZlYzMoa0VuYyhjLnIpLCBrRW5jKGMuZyksIGtFbmMoYy5iKSk7IH1cbnZlYzMga0RlY1YodmVjMyBjKSB7IHJldHVybiB2ZWMzKGtEZWMoYy5yKSwga0RlYyhjLmcpLCBrRGVjKGMuYikpOyB9XG5mbG9hdCBrU3MoZmxvYXQgZTAsIGZsb2F0IGUxLCBmbG9hdCB4KSB7IGZsb2F0IHQgPSBjbGFtcCgoeCAtIGUwKSAvIG1heChlMSAtIGUwLCAxZS02KSwgMC4wLCAxLjApOyByZXR1cm4gdCAqIHQgKiAoMy4wIC0gMi4wICogdCk7IH1cbmZsb2F0IGtSYW1wKGZsb2F0IGUwLCBmbG9hdCBlMSwgZmxvYXQgeCkgeyByZXR1cm4gY2xhbXAoKHggLSBlMCkgLyBtYXgoZTEgLSBlMCwgMWUtNiksIDAuMCwgMS4wKTsgfVxuZmxvYXQga0x1bWEodmVjMyBjKSB7IHJldHVybiBkb3QoYywgdmVjMygwLjIxMjYsIDAuNzE1MiwgMC4wNzIyKSk7IH1cbmZsb2F0IGtDYnJ0KGZsb2F0IHgpIHsgcmV0dXJuIHggPCAwLjAgPyAtcG93KC14LCAxLjAgLyAzLjApIDogcG93KHgsIDEuMCAvIDMuMCk7IH1cblxuLyogXHUwNDMyXHUwNDQ1XHUwNDNFXHUwNDM0IFx1MjE5MiBcdTA0M0ZcdTA0NDBcdTA0M0VcdTA0NDFcdTA0NDJcdTA0NDBcdTA0MzBcdTA0M0RcdTA0NDFcdTA0NDJcdTA0MzJcdTA0M0UgXHUwNDQwXHUwNDMwXHUwNDQxXHUwNDQ3XHUwNDUxXHUwNDQyXHUwNDMwIFx1MDQzOCBcdTA0M0VcdTA0MzFcdTA0NDBcdTA0MzBcdTA0NDJcdTA0M0RcdTA0M0UgKi9cbnZlYzMga1RvV29yayh2ZWMzIGMpIHsgaWYgKHVTcmNMaW5lYXIgPiAwLjUgJiYgdVdvcmtMaW5lYXIgPCAwLjUpIHJldHVybiBrRW5jVihjKTsgaWYgKHVTcmNMaW5lYXIgPCAwLjUgJiYgdVdvcmtMaW5lYXIgPiAwLjUpIHJldHVybiBrRGVjVihjKTsgcmV0dXJuIGM7IH1cbnZlYzMga0Zyb21Xb3JrKHZlYzMgYykgeyBpZiAodVNyY0xpbmVhciA+IDAuNSAmJiB1V29ya0xpbmVhciA8IDAuNSkgcmV0dXJuIGtEZWNWKGMpOyBpZiAodVNyY0xpbmVhciA8IDAuNSAmJiB1V29ya0xpbmVhciA+IDAuNSkgcmV0dXJuIGtFbmNWKGMpOyByZXR1cm4gYzsgfVxuXG4vKiBzdHJhaWdodC1cdTA0NDZcdTA0MzJcdTA0MzVcdTA0NDIgXHUwNDMyIFx1MDQzRlx1MDQ0MFx1MDQzRVx1MDQ0MVx1MDQ0Mlx1MDQ0MFx1MDQzMFx1MDQzRFx1MDQ0MVx1MDQ0Mlx1MDQzMlx1MDQzNSBcdTA0NDBcdTA0MzBcdTA0NDFcdTA0NDdcdTA0NTFcdTA0NDJcdTA0MzAgKyBcdTA0MzBcdTA0M0JcdTA0NENcdTA0NDRcdTA0MzAgXHUwNDM4XHUwNDQxXHUwNDQyXHUwNDNFXHUwNDQ3XHUwNDNEXHUwNDM4XHUwNDNBXHUwNDMwICovXG52ZWM0IGtSZWFkKHNhbXBsZXIyRCB0LCB2ZWMyIHV2KSB7XG4gIHZlYzQgcyA9IHRleHR1cmUyRCh0LCB1dik7XG4gIHZlYzMgYyA9IHVQcmVtdWxJbiA+IDAuNSA/IChzLmEgPiBLX0VQUyA/IHMucmdiIC8gcy5hIDogdmVjMygwLjApKSA6IHMucmdiO1xuICByZXR1cm4gdmVjNChrVG9Xb3JrKGMpLCBzLmEpO1xufVxuLyogc3RyYWlnaHQtXHUwNDQ2XHUwNDMyXHUwNDM1XHUwNDQyIFx1MDQzMiBcdTA0M0ZcdTA0NDBcdTA0M0VcdTA0NDFcdTA0NDJcdTA0NDBcdTA0MzBcdTA0M0RcdTA0NDFcdTA0NDJcdTA0MzJcdTA0MzUgXHUwNDQwXHUwNDMwXHUwNDQxXHUwNDQ3XHUwNDUxXHUwNDQyXHUwNDMwIFx1MjE5MiBcdTA0MzJcdTA0NEJcdTA0NDVcdTA0M0VcdTA0MzQgKFx1MDQzMFx1MDQzQlx1MDQ0Q1x1MDQ0NFx1MDQzMCBvdXRBKSBcdTA0MzIgXHUwNDQ0XHUwNDNFXHUwNDQwXHUwNDNDXHUwNDMwXHUwNDQyXHUwNDM1IHVQcmVtdWxPdXQgKi9cbnZlYzQga1dyaXRlKHZlYzMgc3RyYWlnaHRXb3JrLCBmbG9hdCBvdXRBKSB7XG4gIHZlYzMgYyA9IGtGcm9tV29yayhzdHJhaWdodFdvcmspO1xuICByZXR1cm4gdVByZW11bE91dCA+IDAuNSA/IHZlYzQoYyAqIG91dEEsIG91dEEpIDogdmVjNChjLCBvdXRBKTtcbn1cbi8qIE9rbGFiIChPdHRvc3NvbikgXHUwNDNFXHUwNDQyIFx1MDQxQlx1MDQxOFx1MDQxRFx1MDQxNVx1MDQxOVx1MDQxRFx1MDQxRVx1MDQxM1x1MDQxRSBzUkdCICovXG52ZWMzIGtPa2xhYih2ZWMzIGMpIHtcbiAgZmxvYXQgbCA9IGtDYnJ0KDAuNDEyMjIxNDcwOCAqIGMuciArIDAuNTM2MzMyNTM2MyAqIGMuZyArIDAuMDUxNDQ1OTkyOSAqIGMuYik7XG4gIGZsb2F0IG0gPSBrQ2JydCgwLjIxMTkwMzQ5ODIgKiBjLnIgKyAwLjY4MDY5OTU0NTEgKiBjLmcgKyAwLjEwNzM5Njk1NjYgKiBjLmIpO1xuICBmbG9hdCBzID0ga0NicnQoMC4wODgzMDI0NjE5ICogYy5yICsgMC4yODE3MTg4Mzc2ICogYy5nICsgMC42Mjk5Nzg3MDA1ICogYy5iKTtcbiAgcmV0dXJuIHZlYzMoMC4yMTA0NTQyNTUzICogbCArIDAuNzkzNjE3Nzg1MCAqIG0gLSAwLjAwNDA3MjA0NjggKiBzLFxuICAgICAgICAgICAgICAxLjk3Nzk5ODQ5NTEgKiBsIC0gMi40Mjg1OTIyMDUwICogbSArIDAuNDUwNTkzNzA5OSAqIHMsXG4gICAgICAgICAgICAgIDAuMDI1OTA0MDM3MSAqIGwgKyAwLjc4Mjc3MTc2NjIgKiBtIC0gMC44MDg2NzU3NjYwICogcyk7XG59XG4vKiBcdTA0M0ZcdTA0MzhcdTA0M0FcdTA0NDFcdTA0MzVcdTA0M0JcdTA0NEMgXHUwNDMyIFx1MDQzRlx1MDQ0MFx1MDQzRVx1MDQ0MVx1MDQ0Mlx1MDQ0MFx1MDQzMFx1MDQzRFx1MDQ0MVx1MDQ0Mlx1MDQzMlx1MDQzNSBcdTA0NDBcdTA0MzBcdTA0NDFcdTA0NDdcdTA0NTFcdTA0NDJcdTA0MzAgXHUyMTkyIE9rbGFiICovXG52ZWMzIGtPa2xhYkZyb21Xb3JrKHZlYzMgYykgeyByZXR1cm4ga09rbGFiKHVXb3JrTGluZWFyID4gMC41ID8gYyA6IGtEZWNWKGMpKTsgfVxuZmxvYXQga09rRGlzdCh2ZWMzIGEsIHZlYzMgYiwgZmxvYXQgbHcpIHsgdmVjMyBkID0gYSAtIGI7IGQueCAqPSBsdzsgcmV0dXJuIGxlbmd0aChkKTsgfVxudmVjNCBrTWF0dGUoZmxvYXQgdikgeyByZXR1cm4gdmVjNCh2LCB2LCB2LCAxLjApOyB9XG5gO1xuXG4vKipcbiAqIERlc3BpbGwgc3RyYWlnaHQtXHUwNDQ2XHUwNDMyXHUwNDM1XHUwNDQyXHUwNDMwIFx1MDQzRVx1MDQzMVx1MDQ0QVx1MDQzNVx1MDQzQVx1MDQ0Mlx1MDQzMCAoXHUwNDMyIFx1MDQzRlx1MDQ0MFx1MDQzRVx1MDQ0MVx1MDQ0Mlx1MDQ0MFx1MDQzMFx1MDQzRFx1MDQ0MVx1MDQ0Mlx1MDQzMlx1MDQzNSBcdTA0NDBcdTA0MzBcdTA0NDFcdTA0NDdcdTA0NTFcdTA0NDJcdTA0MzApOiBcdTA0M0VcdTA0MzFcdTA0NDlcdTA0MzBcdTA0NEYgXHUwNDQ0XHUwNDQzXHUwNDNEXHUwNDNBXHUwNDQ2XHUwNDM4XHUwNDRGIFx1MDQzQVx1MDQzQlx1MDQ0RVx1MDQ0N1x1MDQzNVx1MDQ0MFx1MDQzMCBcdTA0MzggXHUwNDNFXHUwNDQyXHUwNDM0XHUwNDM1XHUwNDNCXHUwNDRDXHUwNDNEXHUwNDNFXHUwNDMzXHUwNDNFIFx1MDQ0RFx1MDQ0NFx1MDQ0NFx1MDQzNVx1MDQzQVx1MDQ0Mlx1MDQzMC5cbiAqIFx1MDQxRFx1MDQ0M1x1MDQzNlx1MDQzRFx1MDQ0QiB1bmlmb3JtLVx1MDQ0QiB1QXhpcywgdURDdWssIHVEQW1vdW50LCB1RFJhbmdlLCB1REJpYXMsIHVEUmVzdG9yZS5cbiAqL1xuZXhwb3J0IGNvbnN0IEtFWUlOR19ERVNQSUxMID0gLyogZ2xzbCAqLyBgXG51bmlmb3JtIHZlYzMgdUF4aXM7IHVuaWZvcm0gZmxvYXQgdURDdWssIHVEQW1vdW50LCB1RFJhbmdlLCB1REJpYXMsIHVEUmVzdG9yZTtcbnZlYzMga0Rlc3BpbGwodmVjMyBQKSB7XG4gIGZsb2F0IG1lYW4gPSAoUC5yICsgUC5nICsgUC5iKSAvIDMuMDtcbiAgdmVjMyBxID0gUCAtIG1lYW47XG4gIGZsb2F0IGN1ID0gZG90KHEsIHVBeGlzKTtcbiAgZmxvYXQgY3YgPSBsZW5ndGgocSAtIGN1ICogdUF4aXMpO1xuICBmbG9hdCBlID0gbWF4KGN1IC0gdURCaWFzICogY3YsIDAuMCk7XG4gIGZsb2F0IGVuID0gZSAvIG1heCh1REN1aywgMWUtNCk7XG4gIGZsb2F0IGdhdGUgPSAxLjAgLSBrU3ModURSYW5nZSAqIDAuNzUsIHVEUmFuZ2UsIGVuKTtcbiAgZmxvYXQgZiA9IHVEQW1vdW50ICogZ2F0ZTtcbiAgdmVjMyBQMSA9IFAgLSAoZSAqIGYpICogdUF4aXM7XG4gIGZsb2F0IGR5ID0ga0x1bWEoUCkgLSBrTHVtYShQMSk7XG4gIFAxICs9IHVEUmVzdG9yZSAqIGR5O1xuICByZXR1cm4gbWF4KFAxLCB2ZWMzKDAuMCkpO1xufVxuYDtcblxuZXhwb3J0IGNvbnN0IEtFWUlOR19QQVNTRVMgPSB7XG4gIC8qKlxuICAgKiBDaHJvbWEgS2V5LCBcdTA0NDhcdTA0MzBcdTA0MzMgMS4gXHUwNDIwXHUwNDMwXHUwNDQxXHUwNDQxXHUwNDQyXHUwNDNFXHUwNDRGXHUwNDNEXHUwNDM4XHUwNDM1IFx1MDQ0MVx1MDQ0N1x1MDQzOFx1MDQ0Mlx1MDQzMFx1MDQzNVx1MDQ0Mlx1MDQ0MVx1MDQ0RiBcdTA0MzIgXHUwNDNBXHUwNDNFXHUwNDM0XHUwNDM4XHUwNDQwXHUwNDNFXHUwNDMyXHUwNDMwXHUwNDNEXHUwNDNEXHUwNDNFXHUwNDNDIHNSR0IgKHVNYXR0ZUVuYz0xLCBcdTA0MzVcdTA0NDFcdTA0M0JcdTA0MzggXHUwNDNGXHUwNDQwXHUwNDNFXHUwNDQxXHUwNDQyXHUwNDQwXHUwNDMwXHUwNDNEXHUwNDQxXHUwNDQyXHUwNDMyXHUwNDNFIFx1MDQ0MFx1MDQzMFx1MDQ0MVx1MDQ0N1x1MDQ1MVx1MDQ0Mlx1MDQzMCBcdTA0M0JcdTA0MzhcdTA0M0RcdTA0MzVcdTA0MzlcdTA0M0RcdTA0M0VcdTA0MzUpOiBcdTA0NDJcdTA0MzBcdTA0M0EgXHUwNDNFXHUwNDNEXHUwNDNFXG4gICAqIFx1MDQ0MVx1MDQzRVx1MDQzM1x1MDQzQlx1MDQzMFx1MDQ0MVx1MDQ0M1x1MDQzNVx1MDQ0Mlx1MDQ0MVx1MDQ0RiBcdTA0NDEgXHUwNDMyXHUwNDNFXHUwNDQxXHUwNDNGXHUwNDQwXHUwNDM4XHUwNDRGXHUwNDQyXHUwNDM4XHUwNDM1XHUwNDNDIFx1MDBBQlx1MDQzRFx1MDQzMFx1MDQ0MVx1MDQzQVx1MDQzRVx1MDQzQlx1MDQ0Q1x1MDQzQVx1MDQzRSBcdTA0NDZcdTA0MzJcdTA0MzVcdTA0NDIgXHUwNDNFXHUwNDQyXHUwNDNCXHUwNDM4XHUwNDQ3XHUwNDMwXHUwNDM1XHUwNDQyXHUwNDQxXHUwNDRGIFx1MDQzRVx1MDQ0MiBcdTA0NDRcdTA0M0VcdTA0M0RcdTA0MzBcdTAwQkIuIFx1MDQxMlx1MDQ0Qlx1MDQ0NVx1MDQzRVx1MDQzNDogUiA9IFx1MDQzM1x1MDQ0MFx1MDQ0M1x1MDQzMVx1MDQzRVx1MDQzNSBcdTA0M0NcdTA0MzBcdTA0NDJcdTA0NDJcdTA0MzUgXHUwM0IxMCAoXHUwNDNCXHUwNDM4XHUwNDNEXHUwNDM1XHUwNDM5XHUwNDNEXHUwNDMwXHUwNDRGIFx1MDQ0MFx1MDQzMFx1MDQzQ1x1MDQzRlx1MDQzMCBcdTA0M0ZcdTA0M0UgXHUwNDQwXHUwNDMwXHUwNDQxXHUwNDQxXHUwNDQyXHUwNDNFXHUwNDRGXHUwNDNEXHUwNDM4XHUwNDRFIFx1MDQzNFx1MDQzRSBcdTA0NDZcdTA0MzJcdTA0MzVcdTA0NDJcdTA0MzAgXHUwNDQ0XHUwNDNFXHUwNDNEXHUwNDMwIFx1MDQzMiBcdTA0M0ZcdTA0M0JcdTA0M0VcdTA0NDFcdTA0M0FcdTA0M0VcdTA0NDFcdTA0NDJcdTA0MzggXHUwNDQ2XHUwNDMyXHUwNDM1XHUwNDQyXHUwNDNEXHUwNDNFXHUwNDQxXHUwNDQyXHUwNDM4KSxcbiAgICogRyA9IFx1MDQ0M1x1MDQzMlx1MDQzNVx1MDQ0MFx1MDQzNVx1MDQzRFx1MDQzRFx1MDQzRVx1MDQ0MVx1MDQ0Mlx1MDQ0QyBcdTAwQUJcdTA0NERcdTA0NDJcdTA0M0UgXHUwNDNFXHUwNDMxXHUwNDRBXHUwNDM1XHUwNDNBXHUwNDQyXHUwMEJCIChcdTA0NDBcdTA0MzBcdTA0NDFcdTA0NDFcdTA0NDJcdTA0M0VcdTA0NEZcdTA0M0RcdTA0MzhcdTA0MzUgXHUyMjY1IH4xLCBcdTA0NDJcdTA0M0UgXHUwNDM1XHUwNDQxXHUwNDQyXHUwNDRDIFx1MDQzRFx1MDQzNSBcdTA0MzFcdTA0M0JcdTA0MzhcdTA0MzZcdTA0MzUsIFx1MDQ0N1x1MDQzNVx1MDQzQyBcdTA0M0RcdTA0MzVcdTA0MzlcdTA0NDJcdTA0NDBcdTA0MzBcdTA0M0JcdTA0NENcdTA0M0RcdTA0NEJcdTA0MzkgXHUwNDQxXHUwNDM1XHUwNDQwXHUwNDRCXHUwNDM5KSwgQiA9IFx1MDQ0M1x1MDQzMlx1MDQzNVx1MDQ0MFx1MDQzNVx1MDQzRFx1MDQzRFx1MDQzRVx1MDQ0MVx1MDQ0Mlx1MDQ0QyBcdTAwQUJcdTA0NERcdTA0NDJcdTA0M0UgXHUwNDQ3XHUwNDM4XHUwNDQxXHUwNDQyXHUwNDRCXHUwNDM5IFx1MDQ0NFx1MDQzRVx1MDQzRFx1MDBCQi5cbiAgICogRyBcdTA0MzggQiBcdTA0M0RcdTA0NDNcdTA0MzZcdTA0M0RcdTA0NEIgXHUwNDQ4XHUwNDMwXHUwNDMzXHUwNDMwXHUwNDNDIFx1MDBBQlx1MDQ0Mlx1MDQzRVx1MDQ0N1x1MDQzRFx1MDQzRVx1MDQzM1x1MDQzRSBcdTA0M0FcdTA0NDBcdTA0MzBcdTA0NEZcdTAwQkIgKFx1MDQzQlx1MDQzRVx1MDQzQVx1MDQzMFx1MDQzQlx1MDQ0Q1x1MDQzRFx1MDQzMFx1MDQ0RiBcdTA0M0VcdTA0NDZcdTA0MzVcdTA0M0RcdTA0M0FcdTA0MzAgXHUwNDQ2XHUwNDMyXHUwNDM1XHUwNDQyXHUwNDMwIFx1MDQzRVx1MDQzMVx1MDQ0QVx1MDQzNVx1MDQzQVx1MDQ0Mlx1MDQzMCBcdTA0MzggXHUwNDQ0XHUwNDNFXHUwNDNEXHUwNDMwKS5cbiAgICovXG4gIG1hdHRlQ2hyb21hOiAvKiBnbHNsICovIGBcbnVuaWZvcm0gdmVjMyB1QXhpczsgdW5pZm9ybSBmbG9hdCB1U2ssIHVWaywgdVZGbG9vciwgdVRvbCwgdVNvZnQsIHVTaGFkaW5nLCB1TWF0dGVFbmM7XG52b2lkIG1haW4oKSB7XG4gIHZlYzMgUCA9IGtSZWFkKHRleCwgdlV2KS5yZ2I7XG4gIGlmICh1TWF0dGVFbmMgPiAwLjUpIFAgPSBrRW5jVihQKTtcbiAgZmxvYXQgbWVhbiA9IChQLnIgKyBQLmcgKyBQLmIpIC8gMy4wO1xuICB2ZWMzIHEgPSBQIC0gbWVhbjtcbiAgZmxvYXQgY3UgPSBkb3QocSwgdUF4aXMpO1xuICBmbG9hdCBjdiA9IGxlbmd0aChxIC0gY3UgKiB1QXhpcyk7XG4gIGZsb2F0IFYgPSBtYXgobWF4KFAuciwgbWF4KFAuZywgUC5iKSksIHVWRmxvb3IpO1xuICBmbG9hdCBOID0gKDEuMCAtIHVTaGFkaW5nKSAqIHVWayArIHVTaGFkaW5nICogVjtcbiAgZmxvYXQgZHUgPSBjdSAvIE4gLSB1U2s7XG4gIGZsb2F0IGR2ID0gY3YgLyBOO1xuICBmbG9hdCBkbiA9IHNxcnQoZHUgKiBkdSArIGR2ICogZHYpIC8gdVNrO1xuICBmbG9hdCBhMCA9IGtSYW1wKHVUb2wsIHVUb2wgKyB1U29mdCwgZG4pO1xuICBmbG9hdCBjZiA9IGtTcygwLjg1LCAxLjA1LCBkbik7XG4gIGZsb2F0IGNiID0gMS4wIC0ga1NzKDAuNSAqIHVUb2wsIHVUb2wgKyAwLjA1LCBkbik7XG4gIGdsX0ZyYWdDb2xvciA9IHZlYzQoYTAsIGNmLCBjYiwgMS4wKTtcbn1gLFxuXG4gIC8qKiBcdTA0MTJcdTA0MzVcdTA0NDFcdTA0MzAgXHUwNDM0XHUwNDNCXHUwNDRGIFx1MDQzRVx1MDQ0Nlx1MDQzNVx1MDQzRFx1MDQzQVx1MDQzODogKGNcdTAwQjdcdTA0NDZcdTA0MzJcdTA0MzVcdTA0NDIsIGMpLCBcdTA0MzNcdTA0MzRcdTA0MzUgYyBcdTIwMTQgXHUwNDNBXHUwNDMwXHUwNDNEXHUwNDMwXHUwNDNCIEcgKHVDaGFuPTAsIFx1MDQzRVx1MDQzMVx1MDQ0QVx1MDQzNVx1MDQzQVx1MDQ0MikgXHUwNDM4XHUwNDNCXHUwNDM4IEIgKHVDaGFuPTEsIFx1MDQ0NFx1MDQzRVx1MDQzRCkgXHUwNDQ4XHUwNDMwXHUwNDMzXHUwNDMwIG1hdHRlQ2hyb21hLiAqL1xuICB3ZWlnaHRlZDogLyogZ2xzbCAqLyBgXG51bmlmb3JtIHNhbXBsZXIyRCBjb25mOyB1bmlmb3JtIGZsb2F0IHVDaGFuO1xudm9pZCBtYWluKCkge1xuICB2ZWMzIGMzID0gdGV4dHVyZTJEKGNvbmYsIHZVdikucmdiO1xuICBmbG9hdCBjID0gdUNoYW4gPiAwLjUgPyBjMy5iIDogYzMuZztcbiAgZ2xfRnJhZ0NvbG9yID0gdmVjNChjICoga1JlYWQodGV4LCB2VXYpLnJnYiwgYyk7XG59YCxcblxuICAvKipcbiAgICogXHUwMEFCXHUwNDIyXHUwNDNFXHUwNDQ3XHUwNDNEXHUwNDRCXHUwNDM5IFx1MDQzQVx1MDQ0MFx1MDQzMFx1MDQzOVx1MDBCQjogXHUwM0IxID0gPFBcdTIyMTJCLCBGXHUyMjEyQj4gLyB8Rlx1MjIxMkJ8XHUwMEIyLCBcdTA0MzNcdTA0MzRcdTA0MzUgRiBcdTA0MzggQiBcdTIwMTQgXHUwNDNCXHUwNDNFXHUwNDNBXHUwNDMwXHUwNDNCXHUwNDRDXHUwNDNEXHUwNDRCXHUwNDM1IFx1MDQ0MVx1MDQ0MFx1MDQzNVx1MDQzNFx1MDQzRFx1MDQzOFx1MDQzNSBcdTA0NDZcdTA0MzJcdTA0MzVcdTA0NDJcdTA0M0VcdTA0MzIgXHUwNDQzXHUwNDMyXHUwNDM1XHUwNDQwXHUwNDM1XHUwNDNEXHUwNDNEXHUwNDNFXHUwNDMzXHUwNDNFIFx1MDQzRVx1MDQzMVx1MDQ0QVx1MDQzNVx1MDQzQVx1MDQ0Mlx1MDQzMCBcdTA0MzggXHUwNDQzXHUwNDMyXHUwNDM1XHUwNDQwXHUwNDM1XHUwNDNEXHUwNDNEXHUwNDNFXHUwNDMzXHUwNDNFIFx1MDQ0NFx1MDQzRVx1MDQzRFx1MDQzMFxuICAgKiAoXHUwNDNEXHUwNDNFXHUwNDQwXHUwNDNDXHUwNDM4XHUwNDQwXHUwNDNFXHUwNDMyXHUwNDMwXHUwNDNEXHUwNDNEXHUwNDMwXHUwNDRGIFx1MDQ0MVx1MDQzMlx1MDQ1MVx1MDQ0MFx1MDQ0Mlx1MDQzQVx1MDQzMDogXHUwNDQxXHUwNDQzXHUwNDNDXHUwNDNDXHUwNDRCIHNmLCBzYikuIFx1MDQxRlx1MDQzRVx1MDQzQVx1MDQzMCBcdTA0NDFcdTA0MzJcdTA0MzVcdTA0NDIgXHUwNDQxXHUwNDNDXHUwNDM1XHUwNDQ4XHUwNDM4XHUwNDMyXHUwNDMwXHUwNDM1XHUwNDQyXHUwNDQxXHUwNDRGIFx1MDQzQlx1MDQzOFx1MDQzRFx1MDQzNVx1MDQzOVx1MDQzRFx1MDQzRSwgXHUwNDREXHUwNDQyXHUwNDNFIFx1MDQ0Mlx1MDQzRVx1MDQ0N1x1MDQzRFx1MDQzMFx1MDQ0RiBcdTA0MzRcdTA0M0VcdTA0M0JcdTA0NEYgXHUwNDNGXHUwNDNFXHUwNDNBXHUwNDQwXHUwNDRCXHUwNDQyXHUwNDM4XHUwNDRGLCBcdTA0MzggXHUwNDNFXHUwNDNEXHUwNDMwIFx1MDQzRFx1MDQzNSBcdTA0MzdcdTA0MzBcdTA0MzJcdTA0MzhcdTA0NDFcdTA0MzhcdTA0NDIgXHUwNDNFXHUwNDQyIFx1MDQ0Mlx1MDQzRVx1MDQzM1x1MDQzRSxcbiAgICogXHUwNDNEXHUwNDMwXHUwNDQxXHUwNDNBXHUwNDNFXHUwNDNCXHUwNDRDXHUwNDNBXHUwNDNFIFx1MDQ0Nlx1MDQzMlx1MDQzNVx1MDQ0MiBcdTA0M0VcdTA0MzFcdTA0NEFcdTA0MzVcdTA0M0FcdTA0NDJcdTA0MzAgXHUwNDM0XHUwNDMwXHUwNDNCXHUwNDUxXHUwNDNBIFx1MDQzRVx1MDQ0MiBcdTA0NDRcdTA0M0VcdTA0M0RcdTA0MzAuIFx1MDQxNVx1MDQ0MVx1MDQzQlx1MDQzOCBcdTA0NDBcdTA0NEZcdTA0MzRcdTA0M0VcdTA0M0MgXHUwNDNEXHUwNDM1XHUwNDQyIFx1MDQ0M1x1MDQzMlx1MDQzNVx1MDQ0MFx1MDQzNVx1MDQzRFx1MDQzRFx1MDQzRVx1MDQzM1x1MDQzRSBcdTA0M0VcdTA0MzFcdTA0NEFcdTA0MzVcdTA0M0FcdTA0NDJcdTA0MzAgKFx1MDQ0Mlx1MDQzRVx1MDQzRFx1MDQzQVx1MDQzMFx1MDQ0RiBcdTA0M0ZcdTA0NDBcdTA0NEZcdTA0MzRcdTA0NEMpIFx1MDQzOFx1MDQzQlx1MDQzOCBGXHUyMjQ4QiBcdTIwMTQgXHUwNDNFXHUwNDQxXHUwNDQyXHUwNDMwXHUwNDUxXHUwNDQyXHUwNDQxXHUwNDRGIFx1MDQzM1x1MDQ0MFx1MDQ0M1x1MDQzMVx1MDQzRVx1MDQzNSBcdTAzQjEwLlxuICAgKi9cbiAgc29sdmVBbHBoYTogLyogZ2xzbCAqLyBgXG51bmlmb3JtIHNhbXBsZXIyRCB0MDsgdW5pZm9ybSBzYW1wbGVyMkQgc2Y7IHVuaWZvcm0gc2FtcGxlcjJEIHNiO1xudW5pZm9ybSB2ZWMzIHVLZXk7IHVuaWZvcm0gZmxvYXQgdVNvbHZlO1xuI2RlZmluZSBLX01JTlcgMy4wXG52b2lkIG1haW4oKSB7XG4gIHZlYzMgUCA9IGtSZWFkKHRleCwgdlV2KS5yZ2I7XG4gIHZlYzQgYyA9IHRleHR1cmUyRCh0MCwgdlV2KTtcbiAgdmVjNCBmID0gdGV4dHVyZTJEKHNmLCB2VXYpO1xuICB2ZWM0IGIgPSB0ZXh0dXJlMkQoc2IsIHZVdik7XG4gIHZlYzMgRmwgPSBmLmEgPiBLX0VQUyA/IGYucmdiIC8gZi5hIDogUDtcbiAgdmVjMyBCbCA9IGIuYSA+IEtfTUlOVyA/IGIucmdiIC8gYi5hIDogdUtleTtcbiAgdmVjMyBkID0gRmwgLSBCbDtcbiAgZmxvYXQgZGQgPSBkb3QoZCwgZCk7XG4gIGZsb2F0IHJlbCA9IGtTcyhLX01JTlcsIDIuMCAqIEtfTUlOVywgZi5hKSAqIGtTcygwLjAwMDQsIDAuMDA0LCBkZCk7XG4gIGZsb2F0IGExID0gY2xhbXAoZG90KFAgLSBCbCwgZCkgLyBtYXgoZGQsIDFlLTYpLCAwLjAsIDEuMCk7XG4gIGZsb2F0IGEgPSBtaXgoYy5yLCBhMSwgcmVsICogdVNvbHZlKTtcbiAgYSA9IG1peChhLCAxLjAsIGMuZyk7XG4gIGdsX0ZyYWdDb2xvciA9IGtNYXR0ZShhKTtcbn1gLFxuXG4gIC8qKiBDb2xvciBLZXk6IFx1MDQ0MFx1MDQzMFx1MDQ0MVx1MDQ0MVx1MDQ0Mlx1MDQzRVx1MDQ0Rlx1MDQzRFx1MDQzOFx1MDQzNSBcdTA0MzIgT2tsYWIgXHUwNDM0XHUwNDNFIFx1MDQ0Nlx1MDQzNVx1MDQzQlx1MDQzNVx1MDQzMlx1MDQzRVx1MDQzM1x1MDQzRSBcdTA0NDZcdTA0MzJcdTA0MzVcdTA0NDJcdTA0MzAgKFx1MDQzQlx1MDQ0RVx1MDQzMVx1MDQzRVx1MDQzOSBcdTA0NDZcdTA0MzJcdTA0MzVcdTA0NDIsIFx1MDQzMlx1MDQzQVx1MDQzQlx1MDQ0RVx1MDQ0N1x1MDQzMFx1MDQ0RiBcdTA0NDFcdTA0MzVcdTA0NDBcdTA0NEJcdTA0MzUpLiAqL1xuICBtYXR0ZUNvbG9yOiAvKiBnbHNsICovIGBcbnVuaWZvcm0gdmVjMyB1S2V5TGFiOyB1bmlmb3JtIGZsb2F0IHVMdywgdVRvbCwgdVNvZnQsIHVJbnZlcnQ7XG52b2lkIG1haW4oKSB7XG4gIHZlYzMgUCA9IGtSZWFkKHRleCwgdlV2KS5yZ2I7XG4gIGZsb2F0IGQgPSBrT2tEaXN0KGtPa2xhYkZyb21Xb3JrKFApLCB1S2V5TGFiLCB1THcpO1xuICBmbG9hdCBhID0ga1NzKHVUb2wsIHVUb2wgKyB1U29mdCwgZCk7XG4gIGdsX0ZyYWdDb2xvciA9IGtNYXR0ZSh1SW52ZXJ0ID4gMC41ID8gMS4wIC0gYSA6IGEpO1xufWAsXG5cbiAgLyoqXG4gICAqIEx1bWEgS2V5OiBcdTA0NEZcdTA0NDBcdTA0M0FcdTA0M0VcdTA0NDFcdTA0NDJcdTA0NEMgUmVjLjcwOSBcdTA0MzIgXHUwNDNGXHUwNDQwXHUwNDNFXHUwNDQxXHUwNDQyXHUwNDQwXHUwNDMwXHUwNDNEXHUwNDQxXHUwNDQyXHUwNDMyXHUwNDM1IFx1MDQ0MFx1MDQzMFx1MDQ0MVx1MDQ0N1x1MDQ1MVx1MDQ0Mlx1MDQzMCAodUNoYW5uZWw9MCkgXHUwNDM4XHUwNDNCXHUwNDM4LCBcdTA0MzRcdTA0M0JcdTA0NEYgXHUwNDQxXHUwNDMyXHUwNDM1XHUwNDQyXHUwNDMwIFx1MDQzRFx1MDQzMCBcdTA0NDdcdTA0NTFcdTA0NDBcdTA0M0RcdTA0M0VcdTA0M0MgLyBcdTA0NDJcdTA0NTFcdTA0M0NcdTA0M0RcdTA0M0VcdTA0MzNcdTA0M0UgXHUwNDNEXHUwNDMwIFx1MDQzMVx1MDQzNVx1MDQzQlx1MDQzRVx1MDQzQyxcbiAgICogXHUwNDNDXHUwNDMwXHUwNDNBXHUwNDQxXHUwNDM4XHUwNDNDXHUwNDQzXHUwNDNDIFx1MDQzQVx1MDQzMFx1MDQzRFx1MDQzMFx1MDQzQlx1MDQzRVx1MDQzMiAoXHUwNDNEXHUwNDM4XHUwNDM2XHUwNDNEXHUwNDM4XHUwNDM5IFx1MDQ0MVx1MDQ0MFx1MDQzNVx1MDQzNykgXHUwNDM4IFx1MDQzQ1x1MDQzOFx1MDQzRFx1MDQzOFx1MDQzQ1x1MDQ0M1x1MDQzQyBcdTA0M0FcdTA0MzBcdTA0M0RcdTA0MzBcdTA0M0JcdTA0M0VcdTA0MzIgKFx1MDQzMlx1MDQzNVx1MDQ0MFx1MDQ0NVx1MDQzRFx1MDQzOFx1MDQzOSBcdTA0NDFcdTA0NDBcdTA0MzVcdTA0MzcpIFx1MjAxNCBcdTA0M0FcdTA0MzBcdTA0M0EgXHUwMEFCVW5tdWx0XHUwMEJCLiBsb3cgPSAwIFx1MDQzOCBoaWdoID0gMSBcdTIwMTQgXHUwNDQxXHUwNDQwXHUwNDM1XHUwNDM3IFx1MDQzMlx1MDQ0Qlx1MDQzQVx1MDQzQlx1MDQ0RVx1MDQ0N1x1MDQzNVx1MDQzRC5cbiAgICovXG4gIG1hdHRlTHVtYTogLyogZ2xzbCAqLyBgXG51bmlmb3JtIGZsb2F0IHVMb3csIHVIaWdoLCB1U29mdCwgdUludmVydCwgdUNoYW5uZWw7XG52b2lkIG1haW4oKSB7XG4gIHZlYzMgUCA9IGtSZWFkKHRleCwgdlV2KS5yZ2I7XG4gIGZsb2F0IFkgPSBrTHVtYShQKTtcbiAgZmxvYXQgWWxvID0gdUNoYW5uZWwgPiAwLjUgPyBtYXgoUC5yLCBtYXgoUC5nLCBQLmIpKSA6IFk7XG4gIGZsb2F0IFloaSA9IHVDaGFubmVsID4gMC41ID8gbWluKFAuciwgbWluKFAuZywgUC5iKSkgOiBZO1xuICBmbG9hdCBhTG8gPSB1TG93ID4gMC4wID8ga1NzKHVMb3csIHVMb3cgKyB1U29mdCwgWWxvKSA6IDEuMDtcbiAgZmxvYXQgYUhpID0gdUhpZ2ggPCAxLjAgPyAxLjAgLSBrU3ModUhpZ2ggLSB1U29mdCwgdUhpZ2gsIFloaSkgOiAxLjA7XG4gIGZsb2F0IGEgPSBtaW4oYUxvLCBhSGkpO1xuICBnbF9GcmFnQ29sb3IgPSBrTWF0dGUodUludmVydCA+IDAuNSA/IDEuMCAtIGEgOiBhKTtcbn1gLFxuXG4gIC8qKiBEaWZmZXJlbmNlIE1hdHRlOiBPa2xhYi1cdTA0NDBcdTA0MzBcdTA0NDFcdTA0NDFcdTA0NDJcdTA0M0VcdTA0NEZcdTA0M0RcdTA0MzhcdTA0MzUgXHUwNDM0XHUwNDNFIFx1MDQ0RFx1MDQ0Mlx1MDQzMFx1MDQzQlx1MDQzRVx1MDQzRFx1MDQzRFx1MDQzRVx1MDQzM1x1MDQzRSBcdTA0M0FcdTA0MzBcdTA0MzRcdTA0NDBcdTA0MzAgcmVmIChcdTA0NDJcdTA0M0VcdTA0NDIgXHUwNDM2XHUwNDM1IFx1MDQ0MFx1MDQzMFx1MDQzN1x1MDQzQ1x1MDQzNVx1MDQ0MCwgXHUwNDNEXHUwNDM1XHUwNDNGXHUwNDQwXHUwNDNFXHUwNDM3XHUwNDQwXHUwNDMwXHUwNDQ3XHUwNDNEXHUwNDRCXHUwNDM5LCBcdTA0MzIgXHUwNDNBXHUwNDNFXHUwNDM0XHUwNDM4XHUwNDQwXHUwNDNFXHUwNDMyXHUwNDNBXHUwNDM1IFx1MDQzOFx1MDQ0MVx1MDQ0Mlx1MDQzRVx1MDQ0N1x1MDQzRFx1MDQzOFx1MDQzQVx1MDQzMCkuICovXG4gIG1hdHRlRGlmZjogLyogZ2xzbCAqLyBgXG51bmlmb3JtIHNhbXBsZXIyRCByZWY7IHVuaWZvcm0gZmxvYXQgdUx3LCB1VGhyLCB1U29mdDtcbnZvaWQgbWFpbigpIHtcbiAgdmVjMyBQID0ga1JlYWQodGV4LCB2VXYpLnJnYjtcbiAgdmVjMyBSID0ga1RvV29yayh0ZXh0dXJlMkQocmVmLCB2VXYpLnJnYik7XG4gIGZsb2F0IGQgPSBrT2tEaXN0KGtPa2xhYkZyb21Xb3JrKFApLCBrT2tsYWJGcm9tV29yayhSKSwgdUx3KTtcbiAgZ2xfRnJhZ0NvbG9yID0ga01hdHRlKGtTcyh1VGhyLCB1VGhyICsgdVNvZnQsIGQpKTtcbn1gLFxuXG4gIC8qKiBcdTA0MUNcdTA0MzBcdTA0NDJcdTA0NDJcdTA0MzUgPSBcdTA0MzBcdTA0M0JcdTA0NENcdTA0NDRcdTA0MzAgXHUwNDMyXHUwNDQ1XHUwNDNFXHUwNDM0XHUwNDMwIChcdTA0MzRcdTA0M0JcdTA0NEYgXHUwNDNFXHUwNDQyXHUwNDM0XHUwNDM1XHUwNDNCXHUwNDRDXHUwNDNEXHUwNDNFXHUwNDMzXHUwNDNFIE1hdHRlIFJlZmluZSkuICovXG4gIGV4dHJhY3RBbHBoYTogLyogZ2xzbCAqLyBgXG52b2lkIG1haW4oKSB7IGdsX0ZyYWdDb2xvciA9IGtNYXR0ZSh0ZXh0dXJlMkQodGV4LCB2VXYpLmEpOyB9YCxcblxuICAvKiogQ2xpcCBCbGFjayAvIENsaXAgV2hpdGUgXHUwNDNEXHUwNDMwXHUwNDM0IFx1MDQzQ1x1MDQzMFx1MDQ0Mlx1MDQ0Mlx1MDQzNS4gKi9cbiAgbGV2ZWxzOiAvKiBnbHNsICovIGBcbnVuaWZvcm0gZmxvYXQgdUNsaXBCLCB1Q2xpcFc7XG52b2lkIG1haW4oKSB7IGZsb2F0IHYgPSB0ZXh0dXJlMkQodGV4LCB2VXYpLnI7IGdsX0ZyYWdDb2xvciA9IGtNYXR0ZShrUmFtcCh1Q2xpcEIsIG1heCh1Q2xpcFcsIHVDbGlwQiArIDAuMDEpLCB2KSk7IH1gLFxuXG4gIC8qKiBcdTA0MjFcdTA0MzZcdTA0MzBcdTA0NDJcdTA0MzhcdTA0MzUgKGVyb2RlLCB1T3A9MCkgLyBcdTA0NDBcdTA0MzBcdTA0NDFcdTA0NDhcdTA0MzhcdTA0NDBcdTA0MzVcdTA0M0RcdTA0MzhcdTA0MzUgKGRpbGF0ZSwgdU9wPTEpIFx1MDQzRlx1MDQzRSBcdTA0M0VcdTA0MzRcdTA0M0RcdTA0M0VcdTA0MzkgXHUwNDNFXHUwNDQxXHUwNDM4OyBcdTA0NDBcdTA0MzBcdTA0MzRcdTA0MzhcdTA0NDNcdTA0NDEgXHUwNDM0XHUwNDQwXHUwNDNFXHUwNDMxXHUwNDNEXHUwNDRCXHUwNDM5LiBcdTA0MUFcdTA0MzJcdTA0MzBcdTA0MzRcdTA0NDBcdTA0MzBcdTA0NDJcdTA0M0RcdTA0NEJcdTA0MzkgXHUwNDQxXHUwNDQyXHUwNDQwXHUwNDQzXHUwNDNBXHUwNDQyXHUwNDQzXHUwNDQwXHUwNDNEXHUwNDRCXHUwNDM5IFx1MDQ0RFx1MDQzQlx1MDQzNVx1MDQzQ1x1MDQzNVx1MDQzRFx1MDQ0Mi4gKi9cbiAgbW9ycGg6IC8qIGdsc2wgKi8gYFxudW5pZm9ybSB2ZWMyIHVEaXI7IHVuaWZvcm0gZmxvYXQgdVJhZGl1cywgdU9wO1xuZmxvYXQga09wKGZsb2F0IGEsIGZsb2F0IGIpIHsgcmV0dXJuIHVPcCA+IDAuNSA/IG1heChhLCBiKSA6IG1pbihhLCBiKTsgfVxudm9pZCBtYWluKCkge1xuICB2ZWMyIHN0ID0gdURpciAvIHJlcztcbiAgZmxvYXQgdiA9IHRleHR1cmUyRCh0ZXgsIHZVdikucjtcbiAgZmxvYXQgcmkgPSBmbG9vcih1UmFkaXVzKTtcbiAgZm9yIChpbnQgaSA9IDE7IGkgPD0gMTY7IGkrKykge1xuICAgIGZsb2F0IG8gPSBmbG9hdChpKTtcbiAgICBpZiAobyA+IHJpKSBicmVhaztcbiAgICB2ID0ga09wKHYsIGtPcCh0ZXh0dXJlMkQodGV4LCB2VXYgKyBzdCAqIG8pLnIsIHRleHR1cmUyRCh0ZXgsIHZVdiAtIHN0ICogbykucikpO1xuICB9XG4gIGZsb2F0IGZyID0gdVJhZGl1cyAtIHJpO1xuICBpZiAoZnIgPiAwLjApIHtcbiAgICBmbG9hdCBvID0gcmkgKyAxLjA7XG4gICAgZmxvYXQgdyA9IGtPcCh2LCBrT3AodGV4dHVyZTJEKHRleCwgdlV2ICsgc3QgKiBvKS5yLCB0ZXh0dXJlMkQodGV4LCB2VXYgLSBzdCAqIG8pLnIpKTtcbiAgICB2ID0gbWl4KHYsIHcsIGZyKTtcbiAgfVxuICBnbF9GcmFnQ29sb3IgPSBrTWF0dGUodik7XG59YCxcblxuICAvKiogXHUwNDEzXHUwNDMwXHUwNDQzXHUwNDQxXHUwNDQxXHUwNDNFXHUwNDMyXHUwNDNFIFx1MDQ0MFx1MDQzMFx1MDQzN1x1MDQzQ1x1MDQ0Qlx1MDQ0Mlx1MDQzOFx1MDQzNSBcdTA0M0NcdTA0MzBcdTA0NDJcdTA0NDJcdTA0MzUgXHUwNDNGXHUwNDNFIFx1MDQzRVx1MDQzNFx1MDQzRFx1MDQzRVx1MDQzOSBcdTA0M0VcdTA0NDFcdTA0Mzg7IFx1MDNDMyBcdTA0MzIgcHgsIFx1MDQ0Rlx1MDQzNFx1MDQ0MFx1MDQzRSBcdTA0MzRcdTA0M0UgM1x1MDNDMyAoXHUwNDNEXHUwNDM1IFx1MDQzMVx1MDQzRVx1MDQzQlx1MDQzNVx1MDQzNSA0OCBcdTA0M0VcdTA0NDJcdTA0NDFcdTA0NDdcdTA0NTFcdTA0NDJcdTA0M0VcdTA0MzIgXHUwNDMyIFx1MDQ0MVx1MDQ0Mlx1MDQzRVx1MDQ0MFx1MDQzRVx1MDQzRFx1MDQ0MykuICovXG4gIGJsdXI6IC8qIGdsc2wgKi8gYFxudW5pZm9ybSB2ZWMyIHVEaXI7IHVuaWZvcm0gZmxvYXQgdVNpZ21hO1xudm9pZCBtYWluKCkge1xuICB2ZWMyIHN0ID0gdURpciAvIHJlcztcbiAgZmxvYXQgczIgPSAyLjAgKiB1U2lnbWEgKiB1U2lnbWE7XG4gIGZsb2F0IFIgPSBjZWlsKDMuMCAqIHVTaWdtYSk7XG4gIGZsb2F0IGFjYyA9IHRleHR1cmUyRCh0ZXgsIHZVdikucjtcbiAgZmxvYXQgd3MgPSAxLjA7XG4gIGZvciAoaW50IGkgPSAxOyBpIDw9IDQ4OyBpKyspIHtcbiAgICBmbG9hdCBvID0gZmxvYXQoaSk7XG4gICAgaWYgKG8gPiBSKSBicmVhaztcbiAgICBmbG9hdCB3ID0gZXhwKC1vICogbyAvIHMyKTtcbiAgICBhY2MgKz0gdyAqICh0ZXh0dXJlMkQodGV4LCB2VXYgKyBzdCAqIG8pLnIgKyB0ZXh0dXJlMkQodGV4LCB2VXYgLSBzdCAqIG8pLnIpO1xuICAgIHdzICs9IDIuMCAqIHc7XG4gIH1cbiAgZ2xfRnJhZ0NvbG9yID0ga01hdHRlKGFjYyAvIHdzKTtcbn1gLFxuXG4gIC8qKiBcdTA0MThcdTA0NDFcdTA0NDVcdTA0M0VcdTA0MzRcdTA0M0RcdTA0MzhcdTA0M0EgXHUyMTkyIHByZW11bHRpcGxpZWQgUkdCQSAoXHUwNDMyIFx1MDQzQVx1MDQzRVx1MDQzNFx1MDQzOFx1MDQ0MFx1MDQzRVx1MDQzMlx1MDQzQVx1MDQzNSBcdTA0MzhcdTA0NDFcdTA0NDJcdTA0M0VcdTA0NDdcdTA0M0RcdTA0MzhcdTA0M0FcdTA0MzApOiBcdTA0MzJcdTA0NDVcdTA0M0VcdTA0MzQgXHUwNDM0XHUwNDNCXHUwNDRGIFx1MDQzRlx1MDQ0MFx1MDQzRVx1MDQ0Mlx1MDQ0Rlx1MDQzNlx1MDQzQVx1MDQzOCBcdTA0NDZcdTA0MzJcdTA0MzVcdTA0NDJcdTA0MzAuICovXG4gIHByZW11bFNyYzogLyogZ2xzbCAqLyBgXG52b2lkIG1haW4oKSB7IHZlYzQgcyA9IHRleHR1cmUyRCh0ZXgsIHZVdik7IGdsX0ZyYWdDb2xvciA9IHVQcmVtdWxJbiA+IDAuNSA/IHMgOiB2ZWM0KHMucmdiICogcy5hLCBzLmEpOyB9YCxcblxuICAvKiogXHUwNDIxXHUwNDQzXHUwNDNDXHUwNDNDXHUwNDMwIFJHQkEgXHUwNDMyIFx1MDQzRVx1MDQzQVx1MDQzRFx1MDQzNSBcdTAwQjF1UmFkaXVzIFx1MDQzRlx1MDQzRSBcdTA0M0VcdTA0MzRcdTA0M0RcdTA0M0VcdTA0MzkgXHUwNDNFXHUwNDQxXHUwNDM4IChcdTA0NDBcdTA0MzBcdTA0MzRcdTA0MzhcdTA0NDNcdTA0NDEgXHUwNDM0XHUwNDQwXHUwNDNFXHUwNDMxXHUwNDNEXHUwNDRCXHUwNDM5IFx1MjE5MiBcdTA0M0VcdTA0M0FcdTA0M0RcdTA0M0UgXHUwMEIxZmxvb3IpLiBcdTA0MTRcdTA0MzJcdTA0MzUgXHUwNDNFXHUwNDQxXHUwNDM4ID0gXHUwNDQxXHUwNDQzXHUwNDNDXHUwNDNDXHUwNDMwIFx1MDQzRlx1MDQzRSBcdTA0M0FcdTA0MzJcdTA0MzBcdTA0MzRcdTA0NDBcdTA0MzBcdTA0NDJcdTA0NDMuICovXG4gIGJveHN1bTogLyogZ2xzbCAqLyBgXG51bmlmb3JtIHZlYzIgdURpcjsgdW5pZm9ybSBmbG9hdCB1UmFkaXVzO1xudm9pZCBtYWluKCkge1xuICB2ZWMyIHN0ID0gdURpciAvIHJlcztcbiAgdmVjNCBhY2MgPSB2ZWM0KDAuMCk7XG4gIGZvciAoaW50IGkgPSAtMTY7IGkgPD0gMTY7IGkrKykge1xuICAgIGZsb2F0IG8gPSBmbG9hdChpKTtcbiAgICBpZiAoYWJzKG8pID4gdVJhZGl1cykgY29udGludWU7XG4gICAgYWNjICs9IHRleHR1cmUyRCh0ZXgsIHZVdiArIHN0ICogbyk7XG4gIH1cbiAgZ2xfRnJhZ0NvbG9yID0gYWNjO1xufWAsXG5cbiAgLyoqXG4gICAqIFx1MDQyNFx1MDQzOFx1MDQzRFx1MDQzMFx1MDQzQiBcdTA0M0FcdTA0M0JcdTA0NEVcdTA0NDdcdTA0MzVcdTA0NDBcdTA0MzAuIHRleCA9IFx1MDQzOFx1MDQ0MVx1MDQ0Mlx1MDQzRVx1MDQ0N1x1MDQzRFx1MDQzOFx1MDQzQTsgbWF0dGUgPSBcdTA0MzhcdTA0NDJcdTA0M0VcdTA0MzNcdTA0M0VcdTA0MzJcdTA0M0VcdTA0MzUgKFx1MDQ0M1x1MDQ0Mlx1MDQzRVx1MDQ0N1x1MDQzRFx1MDQ1MVx1MDQzRFx1MDQzRFx1MDQzRVx1MDQzNSkgXHUwNDNDXHUwNDMwXHUwNDQyXHUwNDQyXHUwNDM1OyBhbHBoYVMgPSBcdTAzQjEgXHUwNDM0XHUwNDNFIFx1MDQ0M1x1MDQ0Mlx1MDQzRVx1MDQ0N1x1MDQzRFx1MDQzNVx1MDQzRFx1MDQzOFx1MDQ0RiAoXHUwNDNGXHUwNDNFIFx1MDQzRFx1MDQzNVx1MDQzOSBcdTA0NDFcdTA0NDdcdTA0MzhcdTA0NDJcdTA0MzBcdTA0MzVcdTA0NDJcdTA0NDFcdTA0NEYgXHUwNDQ2XHUwNDMyXHUwNDM1XHUwNDQyKTtcbiAgICogYnN1bSAvIGZzdW0gPSBcdTA0NDFcdTA0NDNcdTA0M0NcdTA0M0NcdTA0NEIgXHUwNDM0XHUwNDNCXHUwNDRGIFx1MDQzQlx1MDQzRVx1MDQzQVx1MDQzMFx1MDQzQlx1MDQ0Q1x1MDQzRFx1MDQzRVx1MDQzM1x1MDQzRSBcdTA0NDZcdTA0MzJcdTA0MzVcdTA0NDJcdTA0MzAgXHUwNDQ0XHUwNDNFXHUwNDNEXHUwNDMwIC8gXHUwNDNFXHUwNDMxXHUwNDRBXHUwNDM1XHUwNDNBXHUwNDQyXHUwNDMwIChmc3VtIFx1MDQzRlx1MDQzRVx1MDQzNFx1MDQzQ1x1MDQzNVx1MDQzRFx1MDQ0Rlx1MDQzNVx1MDQ0MiBcdTA0NDZcdTA0MzJcdTA0MzVcdTA0NDIgXHUwNDQyXHUwNDMwXHUwNDNDLCBcdTA0MzNcdTA0MzRcdTA0MzUgXHUwM0IxIFx1MDQzQ1x1MDQzMFx1MDQzQlx1MDQzMCBcdTA0MzggXHUwNDM0XHUwNDM1XHUwNDNCXHUwNDM1XHUwNDNEXHUwNDM4XHUwNDM1IFx1MDQzRFx1MDQzMCBcdTA0M0RcdTA0MzVcdTA0NTEgXHUyMDE0IFx1MDQ0OFx1MDQ0M1x1MDQzQyk7IHJlZiA9IFx1MDQ0RFx1MDQ0Mlx1MDQzMFx1MDQzQlx1MDQzRVx1MDQzRCAoRGlmZmVyZW5jZSBNYXR0ZSkuXG4gICAqIHVNb2RlOiAwIGNvbXBvc2l0ZSwgMSBhbHBoYU1hdHRlLCAyIG9yaWdpbmFsLlxuICAgKiB1TWF0dGVNb2RlOiAwIFx1MDQ0Nlx1MDQzMlx1MDQzNVx1MDQ0MiB1TWF0dGVDb2xvciwgMSBcdTA0NDdcdTA0NTFcdTA0NDBcdTA0M0RcdTA0NEJcdTA0MzkvXHUwNDMxXHUwNDM1XHUwNDNCXHUwNDRCXHUwNDM5IFx1MDQzRlx1MDQzRSBcdTA0NEZcdTA0NDBcdTA0M0FcdTA0M0VcdTA0NDFcdTA0NDJcdTA0MzgsIDIgXHUwNDNGXHUwNDM4XHUwNDNBXHUwNDQxXHUwNDM1XHUwNDNCXHUwNDRDIHJlZiwgMyBcdTA0M0JcdTA0M0VcdTA0M0FcdTA0MzBcdTA0M0JcdTA0NENcdTA0M0RcdTA0NEJcdTA0MzkgXHUwNDQ2XHUwNDMyXHUwNDM1XHUwNDQyIFx1MDQ0NFx1MDQzRVx1MDQzRFx1MDQzMCBcdTA0MzhcdTA0MzcgYnN1bSAoXHUwNDM4XHUwNDNEXHUwNDMwXHUwNDQ3XHUwNDM1IHVNYXR0ZUNvbG9yKS5cbiAgICogXHUwNDI2XHUwNDMyXHUwNDM1XHUwNDQyOiBcdTA0MzJcdTA0NEJcdTA0NDdcdTA0MzVcdTA0NDFcdTA0NDJcdTA0NEMgXHUwNDQ0XHUwNDNFXHUwNDNEIFx1MDQzOFx1MDQzNyBcdTA0M0ZcdTA0M0VcdTA0M0JcdTA0NDNcdTA0M0ZcdTA0NDBcdTA0M0VcdTA0MzdcdTA0NDBcdTA0MzBcdTA0NDdcdTA0M0RcdTA0NEJcdTA0NDUgXHUwNDNGXHUwNDM4XHUwNDNBXHUwNDQxXHUwNDM1XHUwNDNCXHUwNDM1XHUwNDM5IChcdTA0NDFcdTA0MzhcdTA0M0JcdTA0MzAgdUVkZ2VDbGVhbikgXHUyMTkyIGRlc3BpbGwgKFx1MDQzNVx1MDQ0MVx1MDQzQlx1MDQzOCBcdTA0MzJcdTA0M0FcdTA0M0JcdTA0NEVcdTA0NDdcdTA0NTFcdTA0M0QpIFx1MjE5MiBcdTA0NDNcdTA0M0NcdTA0M0RcdTA0M0VcdTA0MzZcdTA0MzhcdTA0NDJcdTA0NEMgXHUwNDNEXHUwNDMwIFx1MDQzQ1x1MDQzMFx1MDQ0Mlx1MDQ0Mlx1MDQzNS5cbiAgICogcHJlbXVsIFx1MjI2NCBcdTA0M0NcdTA0MzBcdTA0NDJcdTA0NDJcdTA0MzUgXHUwNDMyXHUwNDQxXHUwNDM1XHUwNDMzXHUwNDM0XHUwNDMwIChcdTA0M0RcdTA0MzhcdTA0M0FcdTA0MzBcdTA0M0FcdTA0M0VcdTA0MzNcdTA0M0UgXHUwMEFCXHUwNDQxXHUwNDMyXHUwNDM1XHUwNDQyXHUwNDMwXHUwMEJCIFx1MDQzOFx1MDQzNyBcdTA0M0ZcdTA0M0VcdTA0M0JcdTA0M0RcdTA0M0VcdTA0NDFcdTA0NDJcdTA0NENcdTA0NEUgXHUwNDNGXHUwNDQwXHUwNDNFXHUwNDM3XHUwNDQwXHUwNDMwXHUwNDQ3XHUwNDNEXHUwNDRCXHUwNDQ1IFx1MDQzRlx1MDQzOFx1MDQzQVx1MDQ0MVx1MDQzNVx1MDQzQlx1MDQzNVx1MDQzOSkuXG4gICAqL1xuICByZXNvbHZlOiAvKiBnbHNsICovIGBcbnVuaWZvcm0gc2FtcGxlcjJEIG1hdHRlOyB1bmlmb3JtIHNhbXBsZXIyRCBhbHBoYVM7IHVuaWZvcm0gc2FtcGxlcjJEIGJzdW07IHVuaWZvcm0gc2FtcGxlcjJEIGZzdW07IHVuaWZvcm0gc2FtcGxlcjJEIHJlZjtcbnVuaWZvcm0gZmxvYXQgdU1vZGUsIHVEZXNwaWxsT24sIHVFZGdlQ2xlYW4sIHVNYXR0ZU1vZGUsIHVGRXh0OyB1bmlmb3JtIHZlYzMgdU1hdHRlQ29sb3I7XG4ke0tFWUlOR19ERVNQSUxMfVxuI2RlZmluZSBLX01JTlcgMy4wXG52b2lkIG1haW4oKSB7XG4gIHZlYzQgcmF3ID0gdGV4dHVyZTJEKHRleCwgdlV2KTtcbiAgdmVjNCBzID0ga1JlYWQodGV4LCB2VXYpO1xuICBmbG9hdCBtID0gdGV4dHVyZTJEKG1hdHRlLCB2VXYpLnI7XG4gIGZsb2F0IG91dEEgPSBzLmEgKiBtO1xuICBpZiAodU1vZGUgPiAxLjUpIHsgZ2xfRnJhZ0NvbG9yID0gcmF3OyByZXR1cm47IH1cbiAgaWYgKHVNb2RlID4gMC41KSB7IGdsX0ZyYWdDb2xvciA9IHZlYzQob3V0QSwgb3V0QSwgb3V0QSwgMS4wKTsgcmV0dXJuOyB9XG4gIGZsb2F0IGEgPSB0ZXh0dXJlMkQoYWxwaGFTLCB2VXYpLnI7XG4gIHZlYzMgUCA9IHMucmdiO1xuICB2ZWMzIFQgPSB1TWF0dGVDb2xvcjtcbiAgaWYgKHVNYXR0ZU1vZGUgPiAyLjUpIHsgdmVjNCBiID0gdGV4dHVyZTJEKGJzdW0sIHZVdik7IGlmIChiLmEgPiBLX01JTlcpIFQgPSBiLnJnYiAvIGIuYTsgfVxuICBlbHNlIGlmICh1TWF0dGVNb2RlID4gMS41KSBUID0ga1RvV29yayh0ZXh0dXJlMkQocmVmLCB2VXYpLnJnYik7XG4gIGVsc2UgaWYgKHVNYXR0ZU1vZGUgPiAwLjUpIFQgPSB2ZWMzKGtMdW1hKFApIDwgMC41ID8gMC4wIDogMS4wKTtcbiAgdmVjMyB1cCA9IGEgKiBtYXgoUCwgdmVjMygxLjApKTtcbiAgdmVjMyBwbSA9IG1peChhICogUCwgY2xhbXAoUCAtICgxLjAgLSBhKSAqIFQsIHZlYzMoMC4wKSwgdXApLCB1RWRnZUNsZWFuKTtcbiAgdmVjMyBGID0gYSA+IEtfRVBTID8gcG0gLyBhIDogUDtcbiAgaWYgKHVGRXh0ID4gMC41KSB7XG4gICAgdmVjNCBmcyA9IHRleHR1cmUyRChmc3VtLCB2VXYpO1xuICAgIGlmIChmcy5hID4gS19NSU5XKSBGID0gbWl4KEYsIGZzLnJnYiAvIGZzLmEsIHVFZGdlQ2xlYW4gKiAoMS4wIC0ga1NzKDAuMDUsIDAuMzUsIGEpKSk7XG4gIH1cbiAgaWYgKHVEZXNwaWxsT24gPiAwLjUpIEYgPSBrRGVzcGlsbChGKTtcbiAgZ2xfRnJhZ0NvbG9yID0ga1dyaXRlKEYsIG91dEEpO1xufWAsXG5cbiAgLyoqIFx1MDQxRVx1MDQ0Mlx1MDQzNFx1MDQzNVx1MDQzQlx1MDQ0Q1x1MDQzRFx1MDQ0Qlx1MDQzOSBEZXNwaWxsOiBcdTA0NDZcdTA0MzJcdTA0MzVcdTA0NDIgXHUwNDNDXHUwNDM1XHUwNDNEXHUwNDRGXHUwNDM1XHUwNDQyXHUwNDQxXHUwNDRGLCBcdTA0MzBcdTA0M0JcdTA0NENcdTA0NDRcdTA0MzAgXHUwNDMyXHUwNDQ1XHUwNDNFXHUwNDM0XHUwNDMwIFx1MjAxNCBcdTA0M0RcdTA0MzVcdTA0NDIuICovXG4gIGRlc3BpbGxGeDogLyogZ2xzbCAqLyBgXG51bmlmb3JtIGZsb2F0IHVNb2RlO1xuJHtLRVlJTkdfREVTUElMTH1cbnZvaWQgbWFpbigpIHtcbiAgdmVjNCByYXcgPSB0ZXh0dXJlMkQodGV4LCB2VXYpO1xuICBpZiAodU1vZGUgPiAxLjUpIHsgZ2xfRnJhZ0NvbG9yID0gcmF3OyByZXR1cm47IH1cbiAgdmVjNCBzID0ga1JlYWQodGV4LCB2VXYpO1xuICBnbF9GcmFnQ29sb3IgPSBrV3JpdGUoa0Rlc3BpbGwocy5yZ2IpLCBzLmEpO1xufWAsXG5cbiAgLyoqIFx1MDQyNFx1MDQzOFx1MDQzRFx1MDQzMFx1MDQzQiBNYXR0ZSBSZWZpbmU6IFx1MDQzQ1x1MDQzMFx1MDQ0Mlx1MDQ0Mlx1MDQzNSBcdTA0MzhcdTA0MzcgXHUwNDQ2XHUwNDM1XHUwNDNGXHUwNDNFXHUwNDQ3XHUwNDNBXHUwNDM4ICsgXHUwNDQ2XHUwNDMyXHUwNDM1XHUwNDQyIChcdTA0NDFcdTA0MzJcdTA0M0VcdTA0MzkgXHUwNDM4XHUwNDNCXHUwNDM4IFx1MDQzRlx1MDQ0MFx1MDQzRVx1MDQ0Mlx1MDQ0Rlx1MDQzRFx1MDQ0M1x1MDQ0Mlx1MDQ0Qlx1MDQzOSBcdTA0MzhcdTA0MzcgXHUwNDQxXHUwNDNFXHUwNDQxXHUwNDM1XHUwNDM0XHUwNDM1XHUwNDM5LCBcdTA0MzVcdTA0NDFcdTA0M0JcdTA0MzggXHUwNDNGXHUwNDM4XHUwNDNBXHUwNDQxXHUwNDM1XHUwNDNCXHUwNDRDIFx1MDQ0MVx1MDQ0Mlx1MDQzMFx1MDQzQiBcdTA0MzJcdTA0MzhcdTA0MzRcdTA0MzhcdTA0M0NcdTA0NEJcdTA0M0MpLiAqL1xuICByZWZpbmVBcHBseTogLyogZ2xzbCAqLyBgXG51bmlmb3JtIHNhbXBsZXIyRCBtYXR0ZTsgdW5pZm9ybSBzYW1wbGVyMkQgZXh0OyB1bmlmb3JtIGZsb2F0IHVNb2RlLCB1RXh0ZW5kO1xudm9pZCBtYWluKCkge1xuICB2ZWM0IHJhdyA9IHRleHR1cmUyRCh0ZXgsIHZVdik7XG4gIHZlYzQgcyA9IGtSZWFkKHRleCwgdlV2KTtcbiAgZmxvYXQgbSA9IHRleHR1cmUyRChtYXR0ZSwgdlV2KS5yO1xuICBpZiAodU1vZGUgPiAxLjUpIHsgZ2xfRnJhZ0NvbG9yID0gcmF3OyByZXR1cm47IH1cbiAgaWYgKHVNb2RlID4gMC41KSB7IGdsX0ZyYWdDb2xvciA9IHZlYzQobSwgbSwgbSwgMS4wKTsgcmV0dXJuOyB9XG4gIHZlYzMgRiA9IHMucmdiO1xuICBpZiAodUV4dGVuZCA+IDAuNSkge1xuICAgIHZlYzQgZSA9IHRleHR1cmUyRChleHQsIHZVdik7XG4gICAgaWYgKGUuYSA+IEtfRVBTKSB7XG4gICAgICB2ZWMzIEZlID0ga1RvV29yayhlLnJnYiAvIGUuYSk7XG4gICAgICBGID0gbWl4KEZlLCBzLnJnYiwga1NzKDAuMDIsIDAuMiwgcy5hKSk7XG4gICAgfVxuICB9XG4gIGdsX0ZyYWdDb2xvciA9IGtXcml0ZShGLCBtKTtcbn1gLFxufSBhcyBjb25zdDtcblxuZXhwb3J0IHR5cGUgUGFzc05hbWUgPSBrZXlvZiB0eXBlb2YgS0VZSU5HX1BBU1NFUztcblxuLyoqIFx1MDQxRlx1MDQzRVx1MDQzQlx1MDQzRFx1MDQ0Qlx1MDQzOSBcdTA0NDJcdTA0MzVcdTA0M0FcdTA0NDFcdTA0NDIgXHUwNDQ0XHUwNDQwXHUwNDMwXHUwNDMzXHUwNDNDXHUwNDM1XHUwNDNEXHUwNDQyXHUwNDNEXHUwNDNFXHUwNDMzXHUwNDNFIFx1MDQ0OFx1MDQzNVx1MDQzOVx1MDQzNFx1MDQzNVx1MDQ0MFx1MDQzMCBcdTA0M0ZcdTA0NDBcdTA0M0VcdTA0NDVcdTA0M0VcdTA0MzRcdTA0MzAuICovXG5leHBvcnQgZnVuY3Rpb24gZnJhZ21lbnRTb3VyY2UobmFtZTogUGFzc05hbWUpOiBzdHJpbmcge1xuICByZXR1cm4gS0VZSU5HX0hFQUQgKyBLRVlJTkdfQ09NTU9OICsgS0VZSU5HX1BBU1NFU1tuYW1lXTtcbn1cbiIsICJpbXBvcnQgeyBsYXVuY2hHcHUgfSBmcm9tICcuLi9zcmMvZ3B1LXJ1bm5lci5qcyc7XG5jb25zdCBnID0gYXdhaXQgbGF1bmNoR3B1KCk7XG5jb25zb2xlLmxvZyhnID8gZy5pbmZvIDogJ0dQVTogbnVsbCcpO1xuYXdhaXQgZz8uY2xvc2UoKTtcbiJdLAogICJtYXBwaW5ncyI6ICI7QUFPQSxTQUFTLGtCQUFrQjtBQUMzQixTQUFTLHFCQUFxQjs7O0FDTXZCLElBQU07QUFBQTtBQUFBLEVBQXlCO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFLL0IsSUFBTTtBQUFBO0FBQUEsRUFBMkI7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFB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
