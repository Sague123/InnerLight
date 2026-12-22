/**
 * GLSL ES 1.00 (WebGL1-синтаксис; проверено в WebGL2) — только шейдеры. Параметры и порядок проходов — в plan.ts,
 * эталонная математика — в cpu.ts (написана независимо; тесты сравнивают попиксельно).
 *
 * Условности (общие для всех проходов):
 *  • Цвет — ЛИНЕЙНЫЙ свет, HDR, PREMULTIPLIED RGBA. Искажение только ВЫБИРАЕТ пиксели (взвешенная билинейная выборка = линейная
 *    операция над premultiplied-значениями): нет clamp цвета, нет «развода» альфы, нет деления на альфу — тёмных ореолов на
 *    прозрачных краях и сжатия HDR нет по построению. Исключение — Displacement Map: карта читается «над нейтральным серым»
 *    (premultiplied-значение + mid·(1 − α)), тоже без деления.
 *  • Координаты в пикселях цели, начало внизу слева (как gl_FragCoord): q = floor(gl_FragCoord.xy) + 0.5. Размер источника = размер цели.
 *  • Нет времени и нет состояния: время и сид приходят уже свёрнутыми в uniform-ы (plan.ts); случайности нет — шум строится из
 *    целочисленной хэш-перестановки mod 289 (точна во float32, одинакова на CPU и GPU).
 *  • Все проходы — ОДИН полноразмерный проход «обратного отображения»: src(q − d(q)). d — на сколько СДВИГАЕТСЯ содержимое.
 *  • Антиалиасинг (uAA = 1…3): сетка uAA×uAA подвыборок внутри пикселя, поле искажения считается в каждой (при сжатии — Pinch,
 *    сильная воронка — иначе мелкие детали мерцают). Превью и черновик берут 1, финал 2–3.
 *  • Края: clamp, mirror (отражение), transparent (бокс-покрытие: альфа плавно уходит в 0 на полутексель), wrap (плитка).
 */
export const FX_HEAD = /* glsl */ `
uniform sampler2D tex; uniform vec2 res; varying vec2 vUv;
`;

const COMMON = /* glsl */ `
uniform float uEdge, uAA;
// sin/cos встроенные в GLSL ES не гарантируют точность (на SwiftShader ≈1e-4): свои, Тейлор на [−π/2, π/2] после приведения.
void mSC(float a, out float c, out float s) {
  a = a - 6.283185307179586 * floor(a / 6.283185307179586 + 0.5);
  float sg = 1.0;
  if (a > 1.5707963267948966) { a = 3.141592653589793 - a; sg = -1.0; }
  else if (a < -1.5707963267948966) { a = -3.141592653589793 - a; sg = -1.0; }
  float x2 = a * a;
  s = a * (1.0 + x2 * (-0.16666666666666666 + x2 * (0.008333333333333333 + x2 * (-0.0001984126984126984 + x2 * (2.7557319223985893e-6 + x2 * (-2.505210838544172e-8 + x2 * 1.6059043836821613e-10))))));
  c = sg * (1.0 + x2 * (-0.5 + x2 * (0.041666666666666664 + x2 * (-0.001388888888888889 + x2 * (2.48015873015873e-5 + x2 * (-2.755731922398589e-7 + x2 * 2.08767569878681e-9))))));
}
float dSS(float e0, float e1, float x) { float t = clamp((x - e0) / max(e1 - e0, 1e-6), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
vec2 mFold(vec2 p) {
  if (uEdge > 0.5 && uEdge < 1.5) return res - abs(mod(p, 2.0 * res) - res);
  if (uEdge > 2.5) return mod(p, res);
  return p;
}
float mCov(vec2 p) {
  if (uEdge < 1.5 || uEdge > 2.5) return 1.0;
  vec2 c = clamp(p + 0.5, 0.0, 1.0) * clamp(res + 0.5 - p, 0.0, 1.0);
  return c.x * c.y;
}
// Ручная билинейная выборка по четырём ТОЧНЫМ текселям (NEAREST, центры): результат не зависит от точности фильтра GPU.
vec2 mIdx(vec2 i, vec2 size) { return uEdge > 2.5 ? mod(i, size) : clamp(i, vec2(0.0), size - 1.0); }
vec4 mFetch(vec2 p) {
  vec2 q = p - 0.5, f0 = floor(q), fr = q - f0;
  vec2 i0 = mIdx(f0, res), i1 = mIdx(f0 + 1.0, res);
  vec4 a = texture2D(tex, (vec2(i0.x, i0.y) + 0.5) / res), b = texture2D(tex, (vec2(i1.x, i0.y) + 0.5) / res);
  vec4 c = texture2D(tex, (vec2(i0.x, i1.y) + 0.5) / res), d = texture2D(tex, (vec2(i1.x, i1.y) + 0.5) / res);
  return mix(mix(a, b, fr.x), mix(c, d, fr.x), fr.y);
}
vec2 srcPos(vec2 q);              // положение источника для пикселя цели (текселях); у каждого эффекта своё
void main() {
  vec2 q = floor(gl_FragCoord.xy) + 0.5;
  vec4 acc = vec4(0.0); float cnt = 0.0;
  for (int j = 0; j < 3; j++) {
    if (float(j) >= uAA) break;
    for (int i = 0; i < 3; i++) {
      if (float(i) >= uAA) break;
      vec2 o = (vec2(float(i), float(j)) + 0.5) / uAA - 0.5;
      vec2 p = srcPos(q + o);
      acc += mCov(p) * mFetch(mFold(p));
      cnt += 1.0;
    }
  }
  gl_FragColor = acc / cnt;
}`;

/** Максимум октав Turbulent Displace (длина цикла в GLSL ES 1.00 — константа). */
export const MAX_OCTAVES = 8;

const NOISE = /* glsl */ `
uniform vec2 uSeed;
// Перестановка mod 289 (Gustavson): все промежуточные < 2^24 → точна во float32. Хэш клетки решётки → два независимых градиента.
float dPerm(float x) { x = mod(x, 289.0); return mod((34.0 * x + 1.0) * x, 289.0); }
// возвращает (nx, ny): два независимых поля градиентного шума на ОДНОЙ решётке (хэш клетки считается один раз)
vec2 dCorner(vec3 c, vec3 f) {
  float h = dPerm(dPerm(dPerm(c.x + uSeed.x) + c.y + 7.0 * uSeed.y) + c.z);
  vec3 g1 = vec3(dPerm(h + 31.0), dPerm(h + 97.0), dPerm(h + 211.0)) / 144.0 - 1.0;
  vec3 g2 = vec3(dPerm(h + 53.0), dPerm(h + 139.0), dPerm(h + 251.0)) / 144.0 - 1.0;
  return vec2(dot(g1, f), dot(g2, f));
}
vec2 dNoise(vec3 p) {
  vec3 i = floor(p), f = p - i;
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 n000 = dCorner(i, f), n100 = dCorner(i + vec3(1.0, 0.0, 0.0), f - vec3(1.0, 0.0, 0.0));
  vec2 n010 = dCorner(i + vec3(0.0, 1.0, 0.0), f - vec3(0.0, 1.0, 0.0)), n110 = dCorner(i + vec3(1.0, 1.0, 0.0), f - vec3(1.0, 1.0, 0.0));
  vec2 n001 = dCorner(i + vec3(0.0, 0.0, 1.0), f - vec3(0.0, 0.0, 1.0)), n101 = dCorner(i + vec3(1.0, 0.0, 1.0), f - vec3(1.0, 0.0, 1.0));
  vec2 n011 = dCorner(i + vec3(0.0, 1.0, 1.0), f - vec3(0.0, 1.0, 1.0)), n111 = dCorner(i + vec3(1.0, 1.0, 1.0), f - vec3(1.0, 1.0, 1.0));
  return mix(mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y), mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y), u.z);
}`;

export const FX_PASSES = {
  /** Turbulent Displace: фрактальный (многооктавный) 3D градиентный шум; третья координата — эволюция. */
  dTurb: COMMON + NOISE + /* glsl */ `
uniform vec2 uAmp, uOff; uniform float uSize, uCx, uRough, uZ, uNorm;
vec2 srcPos(vec2 q) {
  vec3 p = vec3((q + uOff) / uSize, uZ);
  vec2 sum = vec2(0.0); float ws = 0.0, amp = 1.0, fr = 1.0;   // ws — сумма КВАДРАТОВ весов: нормировка по СКО поля
  for (int o = 0; o < ${MAX_OCTAVES}; o++) {
    float w = clamp(uCx - float(o), 0.0, 1.0) * amp;
    if (w <= 0.0) break;
    sum += w * dNoise(p * fr + vec3(37.1, 19.7, 7.3) * float(o));
    ws += w * w; amp *= uRough; fr *= 2.0;
  }
  return q - sum / max(sqrt(ws), 1e-6) * uNorm * uAmp;
}`,
  /** Wave Warp: плоская волна (sin / triangle), смещение поперёк или вдоль направления. */
  dWave: COMMON + /* glsl */ `
uniform vec2 uDir, uOrigin; uniform float uAmp, uLam, uPh, uShape, uLong;
vec2 srcPos(vec2 q) {
  float x = dot(q - uOrigin, uDir) / uLam + uPh;
  x = x - floor(x);
  float w;
  if (uShape > 0.5) w = 1.0 - 4.0 * abs(fract(x + 0.25) - 0.5);
  else { float c, s; mSC(6.283185307179586 * x, c, s); w = s; }
  vec2 ax = uLong > 0.5 ? uDir : vec2(-uDir.y, uDir.x);
  return q - uAmp * w * ax;
}`,
  /** Ripple: радиальные волны позади фронта радиуса uR; впереди фронта кадр не тронут. */
  dRipple: COMMON + /* glsl */ `
uniform vec2 uC; uniform float uR, uAmp, uLam, uDec, uW;
vec2 srcPos(vec2 q) {
  vec2 d = q - uC; float r = length(d), u = uR - r;
  if (u <= 0.0) return q;
  float x = u / uLam; x = x - floor(x);
  float c, s; mSC(6.283185307179586 * x, c, s);
  float k = uAmp * dSS(0.0, uW, u) * exp(-uDec * u) * dSS(0.0, 0.5 * uLam, r) * s;
  return q - k * d / max(r, 1e-3);
}`,
  /** Bulge / Pinch: радиальная линза r_src = r · (1 − S (1 − r/R)²) внутри радиуса. */
  dBulge: COMMON + /* glsl */ `
uniform vec2 uC; uniform float uR, uS;
vec2 srcPos(vec2 q) {
  vec2 d = q - uC; float r = length(d);
  if (r >= uR) return q;
  float t = 1.0 - r / uR;
  return uC + d * (1.0 - uS * t * t);
}`,
  /** Twirl: поворот содержимого на угол uAng · (1 − r/R)² (в центре — полный). */
  dTwirl: COMMON + /* glsl */ `
uniform vec2 uC; uniform float uR, uAng;
vec2 srcPos(vec2 q) {
  vec2 d = q - uC; float r = length(d);
  if (r >= uR) return q;
  float t = 1.0 - r / uR, c, s;
  mSC(uAng * t * t, c, s);
  return uC + vec2(c * d.x + s * d.y, -s * d.x + c * d.y);
}`,
  /** Displacement Map: второй вход `map` (premultiplied RGBA) двигает кадр по выбранным каналам. */
  dMap: COMMON + /* glsl */ `
uniform sampler2D map; uniform vec2 uAmp, uMapRes; uniform float uChX, uChY, uMid, uFit;
vec4 mMap(vec2 p) {
  vec2 q = p - 0.5, f0 = floor(q), fr = q - f0;
  vec2 i0 = uFit > 1.5 ? mod(f0, uMapRes) : clamp(f0, vec2(0.0), uMapRes - 1.0), i1 = uFit > 1.5 ? mod(f0 + 1.0, uMapRes) : clamp(f0 + 1.0, vec2(0.0), uMapRes - 1.0);
  vec4 a = texture2D(map, (vec2(i0.x, i0.y) + 0.5) / uMapRes), b = texture2D(map, (vec2(i1.x, i0.y) + 0.5) / uMapRes);
  vec4 c = texture2D(map, (vec2(i0.x, i1.y) + 0.5) / uMapRes), d = texture2D(map, (vec2(i1.x, i1.y) + 0.5) / uMapRes);
  return mix(mix(a, b, fr.x), mix(c, d, fr.x), fr.y);
}
float mChan(vec4 m, float code) {
  if (code > 4.5) return uMid;
  if (code > 3.5) return dot(m.rgb, vec3(0.2126, 0.7152, 0.0722)) + uMid * (1.0 - m.a);
  if (code > 2.5) return m.a;
  if (code > 1.5) return m.b + uMid * (1.0 - m.a);
  if (code > 0.5) return m.g + uMid * (1.0 - m.a);
  return m.r + uMid * (1.0 - m.a);
}
vec2 srcPos(vec2 q) {
  vec2 mp = q; float cov = 1.0;
  if (uFit < 0.5) mp = q / res * uMapRes;
  else if (uFit < 1.5) {
    mp = q - (res - uMapRes) * 0.5;
    vec2 c = clamp(mp + 0.5, 0.0, 1.0) * clamp(uMapRes + 0.5 - mp, 0.0, 1.0);
    cov = c.x * c.y;
  }
  vec4 m = mMap(mp);
  float vx = uMid + cov * (clamp(mChan(m, uChX), 0.0, 1.0) - uMid), vy = uMid + cov * (clamp(mChan(m, uChY), 0.0, 1.0) - uMid);
  return q - 2.0 * vec2(vx - uMid, vy - uMid) * uAmp;
}`,
} as const;

export type PassName = keyof typeof FX_PASSES;

/** Чтений текстуры источника на подвыборку (билинейка 4 текселя); у Displacement Map ещё 4 из карты. */
export const SHADER_TAPS_PER_SAMPLE: Record<PassName, number> = { dTurb: 4, dWave: 4, dRipple: 4, dBulge: 4, dTwirl: 4, dMap: 8 };

/** Сэмплеры, которые читаются строго по центрам текселей: ставятся в NEAREST на время прохода. */
export const NEAREST_SAMPLERS: Record<string, string[]> = { dTurb: ['tex'], dWave: ['tex'], dRipple: ['tex'], dBulge: ['tex'], dTwirl: ['tex'], dMap: ['tex', 'map'] };
