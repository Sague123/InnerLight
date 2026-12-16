/**
 * Обратная тональная кривая ACES (как в three.js): медиа (фото, видео) рисуется в «обратном» цвете,
 * и после ACES в OutputPass выходит исходный цвет файла. Без этого фото в кадре теряло бы контраст и насыщенность.
 * Формулы на TS — для проверки в тестах; шейдер строится из тех же чисел.
 */

// матрицы three.js (по столбцам, как в GLSL mat3)
const IN = [0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777];
const OUT = [1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602];
const A = 0.0245786, B = 0.000090537, C = 0.983729, D = 0.4329510, E = 0.238081;

type V3 = [number, number, number];
/** m (по столбцам) × v */
const mul = (m: number[], v: V3): V3 => [
  m[0]! * v[0] + m[3]! * v[1] + m[6]! * v[2],
  m[1]! * v[0] + m[4]! * v[1] + m[7]! * v[2],
  m[2]! * v[0] + m[5]! * v[1] + m[8]! * v[2],
];
function inv3(m: number[]): number[] {
  const [a, b, c, d, e, f, g, h, i] = m as [number, number, number, number, number, number, number, number, number];
  // m по столбцам: [a d g; b e h; c f i]
  const A0 = e * i - h * f, A1 = -(b * i - h * c), A2 = b * f - e * c;
  const det = a * A0 + d * A1 + g * A2;
  const r = [A0, A1, A2, -(d * i - g * f), a * i - g * c, -(a * f - d * c), d * h - g * e, -(a * h - g * b), a * e - d * b];
  return r.map((x) => x / det);
}
export const IN_INV = inv3(IN), OUT_INV = inv3(OUT);
const fit = (v: number) => (v * (v + A) - B) / (v * (C * v + D) + E);
/** Корень RRTAndODTFit: y → v ≥ 0 (y до асимптоты 1/C). */
function fitInv(y: number): number {
  const yy = Math.min(Math.max(y, 0), 1 / C - 1e-4);
  const qa = yy * C - 1, qb = yy * D - A, qc = yy * E + B;
  return (-qb - Math.sqrt(qb * qb - 4 * qa * qc)) / (2 * qa);
}

/** ACES three.js: линейный цвет → линейный цвет на выходе (до перевода в sRGB). */
export function acesForward(c: V3, exposure = 1): V3 {
  const k = exposure / 0.6;
  const x = mul(IN, [c[0] * k, c[1] * k, c[2] * k]);
  const y = mul(OUT, [fit(x[0]), fit(x[1]), fit(x[2])]);
  return y.map((v) => Math.min(1, Math.max(0, v))) as V3;
}
/** Обратная: какой линейный цвет дать, чтобы после ACES вышел c. */
export function acesInverse(c: V3, exposure = 1): V3 {
  const r = mul(OUT_INV, c);
  const x = mul(IN_INV, [fitInv(r[0]), fitInv(r[1]), fitInv(r[2])]);
  const k = 0.6 / exposure;
  return [x[0] * k, x[1] * k, x[2] * k];
}

const m3 = (m: number[]) => `mat3(${m.map((x) => x.toPrecision(9)).join(', ')})`;
/** GLSL: vec3 ilAcesInverse(vec3 c) — то же, что acesInverse (экспозиция 1). */
export const ACES_INVERSE_GLSL = /* glsl */ `
vec3 ilFitInv(vec3 y) {
  y = clamp(y, 0.0, ${(1 / C - 1e-4).toPrecision(9)});
  vec3 qa = y * ${C} - 1.0, qb = y * ${D} - ${A}, qc = y * ${E} + ${B};
  return (-qb - sqrt(max(qb * qb - 4.0 * qa * qc, 0.0))) / (2.0 * qa);
}
vec3 ilAcesInverse(vec3 c) {
  vec3 r = ${m3(OUT_INV)} * clamp(c, 0.0, 1.0);
  return ${m3(IN_INV)} * ilFitInv(r) * 0.6;
}
`;
