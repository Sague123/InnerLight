/**
 * GLSL ES 1.00 (WebGL1-синтаксис; проверено в WebGL2) — только шейдеры. Параметры и порядок проходов — в plan.ts,
 * эталонная математика — в cpu.ts (написана независимо; тесты сравнивают попиксельно).
 *
 * Условности (общие для всех проходов):
 *  • Цвет — ЛИНЕЙНЫЙ свет, HDR, PREMULTIPLIED. Нигде нет clamp цвета и «развода» альфы: все проходы только взвешенно складывают
 *    premultiplied-значения (линейная операция), поэтому тёмных ореолов на прозрачных краях и сжатия HDR нет по построению.
 *  • Координаты в пикселях цели, начало внизу слева (как gl_FragCoord): q = floor(gl_FragCoord.xy) + 0.5. Размер источника = размер цели (`res`).
 *  • Нет времени и нет состояния: поза/путь приходят uniform-ами (их считают motion.ts / shutter.ts по `time` параметра).
 *  • Края: clamp (CLAMP_TO_EDGE), mirror (отражение от границы), transparent (бокс-покрытие: альфа плавно уходит в 0 на полутексельной полосе).
 */
export const FX_HEAD = /* glsl */ `
uniform sampler2D tex; uniform vec2 res; varying vec2 vUv;
`;

/** Максимум выборок прохода mWarp (длина цикла в GLSL ES 1.00 — константа). */
export const MAX_TAPS = 128;

const WARP_COMMON = /* glsl */ `
uniform vec4 uA, uC, uB;          // поза пути в s = 0, 0.5, 1: (смещение x, y — px, поворот — рад против часовой, масштаб S); путь — парабола через три точки
uniform vec2 uPivot;              // центр (px)
uniform float uN, uProfile, uJit, uEdge, uInner;
// sin/cos встроенные в GLSL ES не гарантируют точность (на SwiftShader ≈1e-4 → сдвиг ≈0.004 px на 60 px от центра): свои, Тейлор на [−π/2, π/2] с отражением, ошибка ~1e-8.
void mSC(float a, out float c, out float s) {
  a = a - 6.283185307179586 * floor(a / 6.283185307179586 + 0.5);
  float sg = 1.0;
  if (a > 1.5707963267948966) { a = 3.141592653589793 - a; sg = -1.0; }
  else if (a < -1.5707963267948966) { a = -3.141592653589793 - a; sg = -1.0; }
  float x2 = a * a;
  s = a * (1.0 + x2 * (-0.16666666666666666 + x2 * (0.008333333333333333 + x2 * (-0.0001984126984126984 + x2 * (2.7557319223985893e-6 + x2 * (-2.505210838544172e-8 + x2 * 1.6059043836821613e-10))))));
  c = sg * (1.0 + x2 * (-0.5 + x2 * (0.041666666666666664 + x2 * (-0.001388888888888889 + x2 * (2.48015873015873e-5 + x2 * (-2.755731922398589e-7 + x2 * 2.08767569878681e-9))))));
}
float mW(float s) {
  float u = 2.0 * s - 1.0;
  if (uProfile < 0.5) return 1.0;
  if (uProfile < 1.5) return 1.0 - abs(u);
  return exp(-4.5 * u * u);
}
vec2 mFold(vec2 p) {
  if (uEdge > 0.5 && uEdge < 1.5) return res - abs(mod(p, 2.0 * res) - res);
  return p;
}
float mCov(vec2 p) {
  if (uEdge < 1.5) return 1.0;
  vec2 c = clamp(p + 0.5, 0.0, 1.0) * clamp(res + 0.5 - p, 0.0, 1.0);
  return c.x * c.y;
}
vec4 mFetch(vec2 p);              // выборка источника в точке p (текселях, центры текселей — полуцелые)
void main() {
  vec2 q = floor(gl_FragCoord.xy) + 0.5;
  float k = 1.0;
  if (uInner > 0.0) k = smoothstep(0.0, uInner, length(q - uPivot));
  float jit = 0.5;
  if (uJit > 0.5 && uN > 1.5) jit = mod(floor(gl_FragCoord.x) * 387.0 + floor(gl_FragCoord.y) * 601.0, 1024.0) / 1024.0;
  vec4 acc = vec4(0.0); float ws = 0.0;
  for (int i = 0; i < ${MAX_TAPS}; i++) {
    if (float(i) >= uN) break;
    float s = (float(i) + jit) / uN;
    vec4 P = uA * ((1.0 - s) * (1.0 - 2.0 * s)) + uC * (4.0 * s * (1.0 - s)) + uB * (s * (2.0 * s - 1.0));
    P = vec4(k * P.xyz, 1.0 + k * (P.w - 1.0));
    float S = P.w, ct, st;
    mSC(P.z, ct, st);
    vec2 u = q - uPivot - P.xy;
    vec2 p = uPivot + vec2(ct * u.x + st * u.y, -st * u.x + ct * u.y) / S;
    float w = mW(s);
    acc += w * mCov(p) * mFetch(mFold(p));
    ws += w;
  }
  gl_FragColor = acc / ws;
}`;

/** Ручная билинейная выборка по четырём ТОЧНЫМ текселям (NEAREST, центры): результат не зависит от точности фильтра GPU. */
const FETCH_MANUAL = /* glsl */ `
vec4 mFetch(vec2 p) {
  vec2 q = p - 0.5, f0 = floor(q), fr = q - f0;
  vec2 i0 = clamp(f0, vec2(0.0), res - 1.0), i1 = clamp(f0 + 1.0, vec2(0.0), res - 1.0);
  vec4 a = texture2D(tex, (vec2(i0.x, i0.y) + 0.5) / res), b = texture2D(tex, (vec2(i1.x, i0.y) + 0.5) / res);
  vec4 c = texture2D(tex, (vec2(i0.x, i1.y) + 0.5) / res), d = texture2D(tex, (vec2(i1.x, i1.y) + 0.5) / res);
  return mix(mix(a, b, fr.x), mix(c, d, fr.x), fr.y);
}`;
/** Аппаратная билинейная (LINEAR + CLAMP_TO_EDGE): 1 обращение вместо 4. Те же границы, точность — как у GPU. */
const FETCH_HW = /* glsl */ `
vec4 mFetch(vec2 p) { return texture2D(tex, p / res); }`;

export const FX_PASSES = {
  /** Один и тот же проход для Shake, Zoom Punch, Directional, Radial и векторного Motion Blur: усреднение выборок источника вдоль пути поз. Точная ручная билинейка. */
  mWarp: WARP_COMMON + FETCH_MANUAL,
  /** То же с аппаратной билинейной выборкой (для длинных путей: в 4 раза меньше чтений). */
  mWarpHw: WARP_COMMON + FETCH_HW,
  /** Накопление кадров времени: out = tex·uW + acc. Читает по центрам текселей, ничего не округляет. */
  mAcc: /* glsl */ `
uniform sampler2D acc; uniform float uW;
void main() {
  vec2 uv = (floor(gl_FragCoord.xy) + 0.5) / res;
  gl_FragColor = texture2D(tex, uv) * uW + texture2D(acc, uv);
}`,
  mAccFirst: /* glsl */ `
uniform float uW;
void main() { gl_FragColor = texture2D(tex, (floor(gl_FragCoord.xy) + 0.5) / res) * uW; }`,
} as const;

export type PassName = keyof typeof FX_PASSES;

/** Обращений к текстуре на пиксель при N выборках: для mWarp зависит от `uN` (analyzePlan подставляет). */
export const SHADER_TAPS_PER_SAMPLE: Record<PassName, number> = { mWarp: 4, mWarpHw: 1, mAcc: 2, mAccFirst: 1 };

/** Сэмплеры, которые читаются строго по центрам текселей: ставятся в NEAREST на время прохода. mWarpHw — LINEAR (по умолчанию). */
export const NEAREST_SAMPLERS: Record<string, string[]> = { mWarp: ['tex'], mAcc: ['tex', 'acc'], mAccFirst: ['tex'] };
