/**
 * GLSL-прототип (GLSL ES 1.00: тот же диалект, что у шейдеров `fx-chain.ts`; работает и в WebGL1, и в WebGL2).
 *
 * Каждый проход = KEYING_HEAD + KEYING_COMMON + тело из KEYING_PASSES[имя]. Имена функций начинаются с `k`,
 * чтобы не пересекаться с `HEAD` цепочки (hash, vnoise, luma). Uniform-ы `tex` и `res` те же, что в цепочке.
 *
 * Договорённости (подробно — README):
 *  • координаты: vUv ∈ [0,1], начало слева-снизу, центры текселей в (i+0.5)/res; смещения — в текселях: vUv + dir·n/res;
 *  • фильтрация текстур NEAREST, wrap CLAMP_TO_EDGE (края кадра — «повтор крайнего пикселя»);
 *  • матте живёт в канале R (G=B=R, A=1) текстуры RGBA16F/RGBA32F; 8 бит для матте не годятся (ступеньки растушёвки);
 *  • вход — straight или premultiplied (uPremulIn), в линейном свете или кодированном (uSrcLinear);
 *    расчёт идёт в пространстве uWorkLinear; выход — premultiplied или straight (uPremulOut) в пространстве входа.
 */

export const KEYING_HEAD = /* glsl */ `
uniform sampler2D tex; uniform vec2 res;
varying vec2 vUv;
`;

export const KEYING_COMMON = /* glsl */ `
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

/* вход → пространство расчёта и обратно */
vec3 kToWork(vec3 c) { if (uSrcLinear > 0.5 && uWorkLinear < 0.5) return kEncV(c); if (uSrcLinear < 0.5 && uWorkLinear > 0.5) return kDecV(c); return c; }
vec3 kFromWork(vec3 c) { if (uSrcLinear > 0.5 && uWorkLinear < 0.5) return kDecV(c); if (uSrcLinear < 0.5 && uWorkLinear > 0.5) return kEncV(c); return c; }

/* straight-цвет в пространстве расчёта + альфа источника */
vec4 kRead(sampler2D t, vec2 uv) {
  vec4 s = texture2D(t, uv);
  vec3 c = uPremulIn > 0.5 ? (s.a > K_EPS ? s.rgb / s.a : vec3(0.0)) : s.rgb;
  return vec4(kToWork(c), s.a);
}
/* straight-цвет в пространстве расчёта → выход (альфа outA) в формате uPremulOut */
vec4 kWrite(vec3 straightWork, float outA) {
  vec3 c = kFromWork(straightWork);
  return uPremulOut > 0.5 ? vec4(c * outA, outA) : vec4(c, outA);
}
/* Oklab (Ottosson) от ЛИНЕЙНОГО sRGB */
vec3 kOklab(vec3 c) {
  float l = kCbrt(0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b);
  float m = kCbrt(0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b);
  float s = kCbrt(0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b);
  return vec3(0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
              1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
              0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s);
}
/* пиксель в пространстве расчёта → Oklab */
vec3 kOklabFromWork(vec3 c) { return kOklab(uWorkLinear > 0.5 ? c : kDecV(c)); }
float kOkDist(vec3 a, vec3 b, float lw) { vec3 d = a - b; d.x *= lw; return length(d); }
vec4 kMatte(float v) { return vec4(v, v, v, 1.0); }
`;

/**
 * Despill straight-цвета объекта (в пространстве расчёта): общая функция ключера и отдельного эффекта.
 * Нужны uniform-ы uAxis, uDCuk, uDAmount, uDRange, uDBias, uDRestore.
 */
export const KEYING_DESPILL = /* glsl */ `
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
`;

export const KEYING_PASSES = {
  /**
   * Chroma Key, шаг 1. Расстояние считается в кодированном sRGB (uMatteEnc=1, если пространство расчёта линейное): так оно
   * согласуется с восприятием «насколько цвет отличается от фона». Выход: R = грубое матте α0 (линейная рампа по расстоянию до цвета фона в плоскости цветности),
   * G = уверенность «это объект» (расстояние ≥ ~1, то есть не ближе, чем нейтральный серый), B = уверенность «это чистый фон».
   * G и B нужны шагам «точного края» (локальная оценка цвета объекта и фона).
   */
  matteChroma: /* glsl */ `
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
}`,

  /** Веса для оценки: (c·цвет, c), где c — канал G (uChan=0, объект) или B (uChan=1, фон) шага matteChroma. */
  weighted: /* glsl */ `
uniform sampler2D conf; uniform float uChan;
void main() {
  vec3 c3 = texture2D(conf, vUv).rgb;
  float c = uChan > 0.5 ? c3.b : c3.g;
  gl_FragColor = vec4(c * kRead(tex, vUv).rgb, c);
}`,

  /**
   * «Точный край»: α = <P−B, F−B> / |F−B|², где F и B — локальные средние цветов уверенного объекта и уверенного фона
   * (нормированная свёртка: суммы sf, sb). Пока свет смешивается линейно, это точная доля покрытия, и она не зависит от того,
   * насколько цвет объекта далёк от фона. Если рядом нет уверенного объекта (тонкая прядь) или F≈B — остаётся грубое α0.
   */
  solveAlpha: /* glsl */ `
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
}`,

  /** Color Key: расстояние в Oklab до целевого цвета (любой цвет, включая серые). */
  matteColor: /* glsl */ `
uniform vec3 uKeyLab; uniform float uLw, uTol, uSoft, uInvert;
void main() {
  vec3 P = kRead(tex, vUv).rgb;
  float d = kOkDist(kOklabFromWork(P), uKeyLab, uLw);
  float a = kSs(uTol, uTol + uSoft, d);
  gl_FragColor = kMatte(uInvert > 0.5 ? 1.0 - a : a);
}`,

  /**
   * Luma Key: яркость Rec.709 в пространстве расчёта (uChannel=0) или, для света на чёрном / тёмного на белом,
   * максимум каналов (нижний срез) и минимум каналов (верхний срез) — как «Unmult». low = 0 и high = 1 — срез выключен.
   */
  matteLuma: /* glsl */ `
uniform float uLow, uHigh, uSoft, uInvert, uChannel, uLinRamp;
void main() {
  vec3 P = kRead(tex, vUv).rgb;
  float Y = kLuma(P);
  float Ylo = uChannel > 0.5 ? max(P.r, max(P.g, P.b)) : Y;
  float Yhi = uChannel > 0.5 ? min(P.r, min(P.g, P.b)) : Y;
  float sw = max(uSoft, 1e-4);
  float aLo = uLow > 0.0 ? (uLinRamp > 0.5 ? clamp((Ylo - uLow) / sw, 0.0, 1.0) : kSs(uLow, uLow + uSoft, Ylo)) : 1.0;
  float aHi = uHigh < 1.0 ? 1.0 - (uLinRamp > 0.5 ? clamp((Yhi - (uHigh - sw)) / sw, 0.0, 1.0) : kSs(uHigh - uSoft, uHigh, Yhi)) : 1.0;
  float a = min(aLo, aHi);
  // G — какой срез сработал: 0 — нижний (вычитать чёрный), 1 — верхний (вычитать белый); читает resolve
  gl_FragColor = vec4(uInvert > 0.5 ? 1.0 - a : a, aLo <= aHi ? 0.0 : 1.0, 0.0, 1.0);
}`,

  /** Difference Matte: Oklab-расстояние до эталонного кадра ref (тот же размер, непрозрачный, в кодировке источника). */
  matteDiff: /* glsl */ `
uniform sampler2D ref; uniform float uLw, uThr, uSoft;
void main() {
  vec3 P = kRead(tex, vUv).rgb;
  vec3 R = kToWork(texture2D(ref, vUv).rgb);
  float d = kOkDist(kOklabFromWork(P), kOklabFromWork(R), uLw);
  gl_FragColor = kMatte(kSs(uThr, uThr + uSoft, d));
}`,

  /**
   * Track Matte: вход × матте слоя ref (premultiplied, второй вход в тех же координатах, времени и размере).
   * Матте: uMode 0 — альфа ref, 1 — яркость premultiplied RGB ref (= яркость ref поверх чёрного; ref уже «как на экране»).
   * Вывод: 0 — вход × матте целиком (RGB и альфа, без ограничения яркости — HDR сохраняется), 1 — матте чёрно-белым, 2 — вход без изменений.
   */
  trackMatte: /* glsl */ `
uniform sampler2D ref; uniform float uMode, uInvert, uOut;
void main() {
  vec4 s = texture2D(tex, vUv);
  if (uOut > 1.5) { gl_FragColor = s; return; }
  vec4 r = texture2D(ref, vUv);
  float m = uMode > 0.5 ? dot(r.rgb, vec3(0.2126, 0.7152, 0.0722)) : r.a;
  m = clamp(m, 0.0, 1.0);
  if (uInvert > 0.5) m = 1.0 - m;
  gl_FragColor = uOut > 0.5 ? kMatte(s.a * m) : s * m;
}`,

  /** Матте = альфа входа (для отдельного Matte Refine). */
  extractAlpha: /* glsl */ `
void main() { gl_FragColor = kMatte(texture2D(tex, vUv).a); }`,

  /** Clip Black / Clip White над матте. */
  levels: /* glsl */ `
uniform float uClipB, uClipW;
void main() { float v = texture2D(tex, vUv).r; gl_FragColor = kMatte(kRamp(uClipB, max(uClipW, uClipB + 0.01), v)); }`,

  /** Сжатие (erode, uOp=0) / расширение (dilate, uOp=1) по одной оси; радиус дробный. Квадратный структурный элемент. */
  morph: /* glsl */ `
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
}`,

  /** Гауссово размытие матте по одной оси; σ в px, ядро до 3σ (не более 48 отсчётов в сторону). */
  blur: /* glsl */ `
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
}`,

  /** Исходник → premultiplied RGBA (в кодировке источника): вход для протяжки цвета. */
  premulSrc: /* glsl */ `
void main() { vec4 s = texture2D(tex, vUv); gl_FragColor = uPremulIn > 0.5 ? s : vec4(s.rgb * s.a, s.a); }`,

  /** Сумма RGBA в окне ±uRadius по одной оси (радиус дробный → окно ±floor). Две оси = сумма по квадрату. */
  boxsum: /* glsl */ `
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
}`,

  /**
   * Финал ключера. tex = источник; matte = итоговое (уточнённое) матте; alphaS = α до уточнения (по ней считается цвет);
   * bsum / fsum = суммы для локального цвета фона / объекта (fsum подменяет цвет там, где α мала и деление на неё — шум); ref = эталон (Difference Matte).
   * uMode: 0 composite, 1 alphaMatte, 2 original.
   * uMatteMode: 0 цвет uMatteColor, 1 чёрный/белый по яркости, 2 пиксель ref, 3 локальный цвет фона из bsum (иначе uMatteColor).
   * Цвет: вычесть фон из полупрозрачных пикселей (сила uEdgeClean) → despill (если включён) → умножить на матте.
   * premul ≤ матте всегда (никакого «света» из полностью прозрачных пикселей).
   */
  resolve: /* glsl */ `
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
  else if (uMatteMode > 0.5) T = vec3(texture2D(matte, vUv).g); // Luma Key: цвет среза (0 — чёрный, 1 — белый) лежит в G матте
  vec3 up = a * max(P, vec3(1.0));
  vec3 pm = mix(a * P, clamp(P - (1.0 - a) * T, vec3(0.0), up), uEdgeClean);
  vec3 F = a > K_EPS ? pm / a : P;
  if (uFExt > 0.5) {
    vec4 fs = texture2D(fsum, vUv);
    if (fs.a > K_MINW) F = mix(F, fs.rgb / fs.a, uEdgeClean * (1.0 - kSs(0.05, 0.35, a)));
  }
  if (uDespillOn > 0.5) F = kDespill(F);
  gl_FragColor = kWrite(F, outA);
}`,

  /** Отдельный Despill: цвет меняется, альфа входа — нет. */
  despillFx: /* glsl */ `
uniform float uMode;
${KEYING_DESPILL}
void main() {
  vec4 raw = texture2D(tex, vUv);
  if (uMode > 1.5) { gl_FragColor = raw; return; }
  vec4 s = kRead(tex, vUv);
  gl_FragColor = kWrite(kDespill(s.rgb), s.a);
}`,

  /** Финал Matte Refine: матте из цепочки + цвет (свой или протянутый из соседей, если пиксель стал видимым). */
  refineApply: /* glsl */ `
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
}`,
} as const;

export type PassName = keyof typeof KEYING_PASSES;

/** Полный текст фрагментного шейдера прохода. */
export function fragmentSource(name: PassName): string {
  return KEYING_HEAD + KEYING_COMMON + KEYING_PASSES[name];
}
