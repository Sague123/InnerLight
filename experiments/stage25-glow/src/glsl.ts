/**
 * GLSL ES 1.00 (WebGL1-синтаксис; проверено в WebGL2) — только шейдеры. Параметры и порядок проходов — в plan.ts,
 * эталонная математика — в cpu.ts (написана независимо; тесты сравнивают попиксельно).
 *
 * Условности (общие для всех проходов):
 *  • Цвет — ЛИНЕЙНЫЙ свет, HDR (значения > 1 не обрезаются нигде, кроме явных `clamp` в screen-смешивании и альфе-покрытии).
 *  • Вход `tex` первого прохода — premultiplied RGBA; внутри пирамиды хранится только RGB (альфа не нужна: свечение — это
 *    излучённый свет, а он в premultiplied-виде равен самому rgb).
 *  • Координаты: vUv — центр пикселя цели, начало внизу слева (как в WebGL). Целочисленные тексели берутся из
 *    gl_FragCoord; выборки по целым координатам тексель-центров точны и не зависят от фильтрации.
 *  • Края: CLAMP_TO_EDGE — граничный пиксель продолжается за кадр (яркий объект у края обычно продолжается и за ним).
 *  • Фильтрация: LINEAR (bilinear) там, где это сказано; цели RGBA16F или RGBA32F (для 32F нужен OES_texture_float_linear).
 *  • `res` — размер ЦЕЛИ прохода; размер источника передаётся явно (uInv = 1/размер).
 */
export const GLOW_HEAD = /* glsl */ `
uniform sampler2D tex; uniform vec2 res; varying vec2 vUv;
`;

export const GLOW_COMMON = /* glsl */ `
float gMaxC(vec3 c) { return max(c.r, max(c.g, c.b)); }
// Порог с мягким коленом (форма Unreal / Jimenez): ниже T−K — 0, дальше квадратичный переход, выше T+K — линейный b−T.
vec3 gBright(vec3 c, float thr, float knee) {
  float b = gMaxC(c);
  float rq = clamp(b - thr + knee, 0.0, 2.0 * knee);
  rq = rq * rq / (4.0 * knee + 1e-5);
  float w = max(rq, b - thr) / max(b, 1e-5);
  return c * w;
}
// Tent-подобная повышающая выборка: 4 билинейные выборки со сдвигом ±0.5 тексель грубой текстуры.
vec3 gTent(sampler2D t, vec2 uv, vec2 inv) {
  vec2 o = 0.5 * inv;
  return 0.25 * (texture2D(t, uv + vec2(o.x, o.y)).rgb + texture2D(t, uv + vec2(-o.x, o.y)).rgb
               + texture2D(t, uv + vec2(o.x, -o.y)).rgb + texture2D(t, uv + vec2(-o.x, -o.y)).rgb);
}
`;

/** Сколько обращений к текстуре делает один пиксель прохода (для оценки стоимости; билинейная выборка считается за 1). */
export const SHADER_TAPS = { gPrefilter: 16, gDown: 13, gUp: 5, gComposite: 5, gOldBright: 1, gOldBlur: 17, gOldMix: 2, gBlur3: 3, gStreak: 4, gStreakSum: 5, gSweep: 1, gFlash: 1 } as const;

/**
 * Сэмплеры, которые шейдер читает строго по центрам текселей (целочисленные координаты). Их текстуру на время прохода
 * ставят в NEAREST: тогда чтение точное на любом GPU (у билинейной выборки веса подтекселя квантуются, на резком краю
 * это даёт 1e-5 ошибки в альфе, а Deep Glow/лучи обещают вернуть исходный цвет и альфу бит-в-бит).
 */
export const NEAREST_SAMPLERS: Record<string, string[]> = { gPrefilter: ['tex'], gComposite: ['tex'], gSweep: ['tex'], gFlash: ['tex'] };

export const GLOW_PASSES = {
  /**
   * Порог + первое сжатие вдвое, прямо с полного разрешения: 16 точных выборок (4×4 тексела вокруг пикселя цели, биномиальные
   * веса [1 3 3 1]⊗[1 3 3 1]/64), порог применяется К КАЖДОМУ ТЕКСЕЛЮ — тонкая яркая линия не «съедается» усреднением.
   * Никакого отдельного полноразмерного прохода порога нет.
   */
  gPrefilter: /* glsl */ `
uniform vec2 uInv; uniform float uThr, uKnee;
void main() {
  vec2 o = floor(gl_FragCoord.xy) * 2.0;
  vec3 acc = vec3(0.0);
  for (int j = 0; j < 4; j++) {
    float wy = (j == 0 || j == 3) ? 1.0 : 3.0;
    for (int i = 0; i < 4; i++) {
      float wx = (i == 0 || i == 3) ? 1.0 : 3.0;
      vec2 tc = o + vec2(float(i) - 1.0, float(j) - 1.0) + 0.5;
      acc += gBright(texture2D(tex, tc * uInv).rgb, uThr, uKnee) * (wx * wy);
    }
  }
  gl_FragColor = vec4(acc / 64.0, 1.0);
}`,

  /** Сжатие вдвое, 13 билинейных выборок (схема Jimenez, CoD:AW): гладкое ядро, сохраняет энергию, не мерцает. */
  gDown: /* glsl */ `
uniform vec2 uInv;
vec3 s(vec2 c) { return texture2D(tex, c * uInv).rgb; }
void main() {
  vec2 c = floor(gl_FragCoord.xy) * 2.0 + 1.0;
  vec3 e = s(c);
  vec3 a = s(c + vec2(-2.0, 2.0)), b = s(c + vec2(0.0, 2.0)), cc = s(c + vec2(2.0, 2.0));
  vec3 d = s(c + vec2(-2.0, 0.0)), f = s(c + vec2(2.0, 0.0));
  vec3 g = s(c + vec2(-2.0, -2.0)), h = s(c + vec2(0.0, -2.0)), i = s(c + vec2(2.0, -2.0));
  vec3 j = s(c + vec2(-1.0, 1.0)), k = s(c + vec2(1.0, 1.0)), l = s(c + vec2(-1.0, -1.0)), m = s(c + vec2(1.0, -1.0));
  gl_FragColor = vec4(e * 0.125 + (a + cc + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125, 1.0);
}`,

  /**
   * Подъём с накоплением: A_k = C_k·L_k + W·tent(A_{k+1}). tex = L_k (того же размера, что цель), acc = A_{k+1} (вдвое меньше).
   * C_k — цвет-вес уровня (энергия × градиент × оттенок), W — вес накопленного (1; у самого верхнего уровня — его собственный вес).
   */
  gUp: /* glsl */ `
uniform sampler2D acc; uniform vec2 uAccInv; uniform vec3 uC, uAccW;
void main() {
  vec3 L = texture2D(tex, vUv).rgb;
  gl_FragColor = vec4(uC * L + uAccW * gTent(acc, vUv, uAccInv), 1.0);
}`,

  /**
   * Финал на полном разрешении: ядро (неразмытый свет выше порога) + подъём A_0, матрица насыщенность·оттенок,
   * смешивание с исходным кадром, режим альфы, «только свечение». Читает исходник один раз.
   */
  gComposite: /* glsl */ `
uniform sampler2D acc; uniform vec2 uAccInv; uniform vec3 uCoreW, uM0, uM1, uM2;
uniform float uThr, uKnee, uMode, uAlphaMode, uGlowOnly;
void main() {
  // исходник читаем по точному центру тексела из gl_FragCoord (а не по интерполированному vUv): альфа и цвет вне свечения
  // возвращаются бит-в-бит; интерполяция varying в растеризаторе даёт ошибку порядка 1e-5 текселя, а на резком крае альфы это 3e-5.
  vec4 s = texture2D(tex, (floor(gl_FragCoord.xy) + 0.5) / res);
  vec3 gp = gTent(acc, vUv, uAccInv) + uCoreW * gBright(s.rgb, uThr, uKnee);
  vec3 g = max(vec3(dot(uM0, gp), dot(uM1, gp), dot(uM2, gp)), vec3(0.0));
  vec3 r;
  if (uMode < 0.5) r = s.rgb + g;
  else if (uMode < 1.5) r = s.rgb + g * (vec3(1.0) - clamp(s.rgb, 0.0, 1.0));
  else r = max(s.rgb, g);
  float cov = clamp(gMaxC(g), 0.0, 1.0);
  float a = uAlphaMode > 0.5 ? s.a + (1.0 - s.a) * cov : s.a;
  if (uGlowOnly > 0.5) { r = g; a = uAlphaMode > 0.5 ? cov : 0.0; }
  gl_FragColor = vec4(r, a);
}`,

  // ───── Старое свечение проекта (fx-chain.ts: bright / blur / glowMix), перенесено без изменений — только для сравнения кадров ─────
  gOldBright: /* glsl */ `
uniform float uThr; uniform vec3 uTint;
float oldLuma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
void main() { vec4 c = texture2D(tex, vUv); float k = smoothstep(uThr, uThr + 0.25, oldLuma(c.rgb)); gl_FragColor = vec4(c.rgb * k * uTint, oldLuma(c.rgb * k)); }`,
  gOldBlur: /* glsl */ `
uniform vec2 uDir; uniform float uRadius;
void main() {
  vec4 c = vec4(0.0); float ws = 0.0;
  for (int i = -8; i <= 8; i++) { float f = float(i) / 8.0; float w = exp(-f * f * 2.0); c += texture2D(tex, vUv + uDir * f * uRadius / res) * w; ws += w; }
  gl_FragColor = c / ws;
}`,
  gOldMix: /* glsl */ `
uniform sampler2D glow; uniform float uIntensity, uMode;
void main() {
  vec4 s = texture2D(tex, vUv); vec3 g = texture2D(glow, vUv).rgb * uIntensity;
  vec3 c = uMode < 0.5 ? s.rgb + g : uMode < 1.5 ? s.rgb + g - s.rgb * clamp(g, 0.0, 1.0) : max(s.rgb, g);
  gl_FragColor = vec4(c, s.a);
}`,

  // ───── Light Streaks ─────
  /** Трёхточечный блюр [a, 1−2a, a] вдоль uOff (в uv). Применяется для ширины луча (оси x и y). Сумма весов = 1. */
  gBlur3: /* glsl */ `
uniform vec2 uOff; uniform float uA;
void main() {
  vec3 c = texture2D(tex, vUv).rgb, p = texture2D(tex, vUv + uOff).rgb, m = texture2D(tex, vUv - uOff).rgb;
  gl_FragColor = vec4((1.0 - 2.0 * uA) * c + uA * (p + m), 1.0);
}`,
  /**
   * Шаг вложенной схемы Горнера по масштабам луча: out = uWb·base + uG·T(tex), T = [¼ ½ ¼] вдоль uOff (stride 2^j).
   * Результат цепочки (от крупного stride к мелкому) = Σ_k e_k·Δ_k(B) + e_core·B, где Δ_k — треугольное ядро полуширины 2^(k+1)−1
   * (каскад T со strides 1…2^k). Сумма треугольников с весами e_k ∝ 2^(−k·falloff) даёт кусочно-линейную непрерывную плотность
   * ≈ 1/r^(1+falloff) без пиков и гребёнки. Цель того же размера, что и tex/base.
   */
  gStreak: /* glsl */ `
uniform sampler2D base; uniform vec2 uOff; uniform float uWb, uG;
void main() {
  vec3 t = 0.5 * texture2D(tex, vUv).rgb + 0.25 * (texture2D(tex, vUv + uOff).rgb + texture2D(tex, vUv - uOff).rgb);
  gl_FragColor = vec4(uWb * texture2D(base, vUv).rgb + uG * t, 1.0);
}`,
  /** Последний шаг цепочки направления: тот же, плюс накопление предыдущих направлений. */
  gStreakSum: /* glsl */ `
uniform sampler2D base, acc; uniform vec2 uOff; uniform float uWb, uG;
void main() {
  vec3 t = 0.5 * texture2D(tex, vUv).rgb + 0.25 * (texture2D(tex, vUv + uOff).rgb + texture2D(tex, vUv - uOff).rgb);
  gl_FragColor = vec4(texture2D(acc, vUv).rgb + uWb * texture2D(base, vUv).rgb + uG * t, 1.0);
}`,

  // ───── Light Sweep ─────
  /**
   * Полоса света, один проход, без буферов. Координаты полосы — в px@1080 от центра кадра, ось y вверх (как gl_FragCoord);
   * t = dot(p, uDir) − uS — расстояние до центра полосы вдоль направления движения. Анимации внутри шейдера нет: uS (позиция),
   * угол, ширина, мягкость, яркость и цвет приходят из плана и задаются обычными ключами.
   *   band(t) = 1 − smoothstep(uHalf·(1−uSoft), uHalf, |t|)           — профиль полосы, 1 в центре
   *   mode 0 (highlight): rgb = src + цвет·band·(маска? src.a : 1),  a = src.a                       — блик поверх объекта
   *   mode 1 (reveal):    v = 1 − smoothstep(−rh, rh, t),  rh = max(uHalf·uSoft, 0.5 px)            — всё позади полосы (t<0) открыто
   *                       rgb = src.rgb·v + цвет·band·(маска? src.a : 1),  a = src.a·v               — «проявление» с яркой кромкой
   * Цвет uColor уже умножен на яркость, линейный HDR (не обрезается). Исходник читается по точному центру тексела (NEAREST).
   */
  gSweep: /* glsl */ `
uniform vec2 uDir; uniform vec3 uColor; uniform float uS, uHalf, uSoft, uMode, uMask, uScale;
void main() {
  vec2 fc = floor(gl_FragCoord.xy) + 0.5;
  vec4 s = texture2D(tex, fc / res);
  float t = dot((fc - 0.5 * res) / uScale, uDir) - uS;
  float inner = min(uHalf * (1.0 - uSoft), uHalf - 1e-3);
  float band = 1.0 - smoothstep(inner, uHalf, abs(t));
  vec3 add = uColor * (band * (uMask > 0.5 ? s.a : 1.0));
  if (uMode < 0.5) { gl_FragColor = vec4(s.rgb + add, s.a); return; }
  float rh = max(uHalf * uSoft, 0.5 / uScale);
  float v = 1.0 - smoothstep(-rh, rh, t);
  gl_FragColor = vec4(s.rgb * v + add, s.a * v);
}`,

  // ───── Flash ─────
  /**
   * Вспышка: один проход, без буферов и без времени. uColor — линейный цвет, УЖЕ умноженный на интенсивность (HDR, не обрезается); uTarget = цвет·max(I, 1) — цель режима mix;
   * сама интенсивность во времени (атака, затухание, реакция на звук) задаётся обычными ключами параметра `intensity`.
   *   m = маска по альфе слоя? s.a : 1
   *   mode 0 add:    rgb = s + C·I·m
   *   mode 1 screen: rgb = s + C·I·m·(1 − clamp(s, 0, 1))                  — не пережигает уже яркое (HDR-безопасная форма screen)
   *   mode 2 mix:    k = clamp(I, 0, 1)·m;  rgb = s + (C·max(I, 1) − s)·k   — перекрашивание: при I = 1 кадр целиком цвета C
   * Альфа не меняется. Исходник читается по точному центру тексела (NEAREST).
   */
  gFlash: /* glsl */ `
uniform vec3 uColor, uTarget; uniform float uI, uMode, uMask;
void main() {
  vec4 s = texture2D(tex, (floor(gl_FragCoord.xy) + 0.5) / res);
  float m = uMask > 0.5 ? s.a : 1.0;
  vec3 r;
  if (uMode < 0.5) r = s.rgb + uColor * m;
  else if (uMode < 1.5) r = s.rgb + uColor * m * (vec3(1.0) - clamp(s.rgb, 0.0, 1.0));
  else { float k = clamp(uI, 0.0, 1.0) * m; r = s.rgb + (uTarget - s.rgb) * k; }
  gl_FragColor = vec4(r, s.a);
}`,
} as const;

export type PassName = keyof typeof GLOW_PASSES;
