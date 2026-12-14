/**
 * Свет без three.js: цвет по температуре и затухание. Общие для рендера (освещение текста на CPU,
 * настройка ламп three.js) и для замеров Claude.
 */

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

/** Цвет чёрного тела (приближение Таннера Хелланда), 0…1. */
function blackbody(k: number): [number, number, number] {
  const t = Math.max(1000, Math.min(40000, k)) / 100;
  const r = t <= 66 ? 255 : 329.698727446 * Math.pow(t - 60, -0.1332047592);
  const g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * Math.pow(t - 60, -0.0755148492);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  return [clamp01(r / 255), clamp01(g / 255), clamp01(b / 255)];
}

const WHITE = blackbody(6500);

/** Множитель цвета для температуры в кельвинах: 6500 K — нейтрально (1, 1, 1), ниже — теплее, выше — холоднее. */
export function kelvinTint(k: number): [number, number, number] {
  const c = blackbody(k);
  const m = [c[0] / WHITE[0], c[1] / WHITE[1], c[2] / WHITE[2]];
  const max = Math.max(...m);
  return [m[0]! / max, m[1]! / max, m[2]! / max];
}

/**
 * Затухание точечного и прожектора: физическое 1/d^decay (с мягким ядром у самой лампы),
 * а при заданной дальности — плавно до нуля к её краю (как у three.js).
 */
export function attenuation(d: number, range: number, decay: number): number {
  let a = 1 / Math.pow(Math.max(d, 0.5), decay);
  if (range > 0) { const x = clamp01(1 - Math.pow(d / range, 4)); a *= x * x; }
  return a;
}

/** Ослабление по конусу прожектора: 1 внутри, 0 снаружи, мягкий край по softness (0…1). */
export function spotFactor(cosAngle: number, coneDeg: number, softness: number): number {
  const outer = Math.cos(((coneDeg / 2) * Math.PI) / 180);
  const inner = Math.cos((((coneDeg / 2) * (1 - clamp01(softness))) * Math.PI) / 180);
  if (inner - outer < 1e-6) return cosAngle >= outer ? 1 : 0;
  const x = clamp01((cosAngle - outer) / (inner - outer));
  return x * x * (3 - 2 * x);
}

/** Радиус, который вьюпорт показывает у точечного света: дальность или там, где свет слабеет до 5 %. */
export function influenceRadius(intensity: number, range: number, decay: number): number {
  if (range > 0) return range;
  if (decay <= 0) return 10;
  return Math.min(50, Math.pow(Math.max(0.05, intensity) / 0.05, 1 / decay));
}
