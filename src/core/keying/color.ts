/**
 * Цвет и числовые примитивы. Только чистый TypeScript, без Node и DOM (как src/core).
 * Каждая функция имеет близнеца в GLSL (glsl.ts) — тесты сравнивают их попиксельно.
 *
 * Условности: RGB — 0…1 (может выходить за границы в HDR); «encoded» — sRGB-кодированное (гамма),
 * «linear» — линейный свет; веса яркости — Rec.709 (как `luma()` в fx-chain.ts).
 */

import { acesForward, acesInverse } from '../aces.js';

export type Vec3 = [number, number, number];

export const clamp = (x: number, a: number, b: number): number => Math.min(Math.max(x, a), b);
export const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

/** smoothstep без неопределённости при e0 ≥ e1 (в GLSL так нельзя): ширина перехода не меньше 1e-6. */
export function ss(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / Math.max(e1 - e0, 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Линейная рампа 0→1 между e0 и e1 (та же защита ширины). */
export function ramp(e0: number, e1: number, x: number): number {
  return clamp((x - e0) / Math.max(e1 - e0, 1e-6), 0, 1);
}

export const LUMA709: Vec3 = [0.2126, 0.7152, 0.0722];
export const luma = (c: Vec3): number => LUMA709[0] * c[0] + LUMA709[1] * c[1] + LUMA709[2] * c[2];
export const mean3 = (c: Vec3): number => (c[0] + c[1] + c[2]) / 3;
export const dot3 = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const len3 = (a: Vec3): number => Math.sqrt(dot3(a, a));

/** Передаточная функция sRGB, продолженная за [0,1] (симметрично для отрицательных): HDR не режется. */
export function srgbEncode(x: number): number {
  const a = Math.abs(x);
  const y = a <= 0.0031308 ? 12.92 * a : 1.055 * Math.pow(a, 1 / 2.4) - 0.055;
  return x < 0 ? -y : y;
}
export function srgbDecode(x: number): number {
  const a = Math.abs(x);
  const y = a <= 0.04045 ? a / 12.92 : Math.pow((a + 0.055) / 1.055, 2.4);
  return x < 0 ? -y : y;
}
export const encodeV = (c: Vec3): Vec3 => [srgbEncode(c[0]), srgbEncode(c[1]), srgbEncode(c[2])];
export const decodeV = (c: Vec3): Vec3 => [srgbDecode(c[0]), srgbDecode(c[1]), srgbDecode(c[2])];

/** '#RRGGBB' → sRGB-кодированный RGB 0…1. Некорректная строка → fallback. */
export function hexToRgb(hex: string, fallback: Vec3 = [0, 0, 0]): Vec3 {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return fallback;
  const n = parseInt(m[1]!, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
/**
 * Цвет ключа «как на экране» ↔ значение в цепочке эффектов. Кейер сравнивает цвета в цепочке: медиа там лежит как
 * acesInverse(свет файла), чтобы после тональной кривой выйти цветом файла. Поэтому пипетка и #RRGGBB ключа — это цвет
 * на экране (sRGB после ACES), а кейеру он переводится обратной кривой; значения за пределами 0…1 (HDR) не режутся.
 */
export function screenToKeyer(hex: string, fallback: Vec3 = [0, 0, 0]): Vec3 {
  return encodeV(acesInverse(decodeV(hexToRgb(hex, fallback))));
}
/** Обратное: значение цепочки (sRGB-кодированное) → цвет на экране. */
export function keyerToScreen(c: Vec3): Vec3 {
  return encodeV(acesForward(decodeV(c)));
}

/** Эффекты, у которых `keyColor` — цвет ключа (смысл «как на экране» с формата v5 / пресетов v2). */
export const KEY_COLOR_EFFECTS: ReadonlySet<string> = new Set(['chromaKey', 'colorKey', 'despill']);

/** Прежний keyColor (значение в цепочке эффектов) → цвет «как на экране», чтобы ключ выглядел как раньше. Применяется ОДИН раз при миграции проекта v4→v5 и импорте пресета без пометки. */
export function legacyKeyColorToScreen(hex: string): string {
  return rgbToHex(keyerToScreen(hexToRgb(hex, [0, 0.69, 0.25])));
}

export function rgbToHex(c: Vec3): string {
  const h = (v: number) => Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, '0');
  return `#${h(c[0])}${h(c[1])}${h(c[2])}`.toUpperCase();
}

/**
 * Oklab (Björn Ottosson, 2020; свободные константы). Вход — ЛИНЕЙНЫЙ sRGB. L: 0 (чёрный) … 1 (белый).
 * Расстояние в Oklab примерно соответствует воспринимаемой разнице: чёрный↔белый = 1,0; «заметно другой» ≈ 0,05+.
 * Работает для любого цвета, включая серые, чёрный и белый (в отличие от хромы-расстояния).
 */
const cbrt = (x: number): number => (x < 0 ? -Math.pow(-x, 1 / 3) : Math.pow(x, 1 / 3));
export function linearToOklab(c: Vec3): Vec3 {
  const l = cbrt(0.4122214708 * c[0] + 0.5363325363 * c[1] + 0.0514459929 * c[2]);
  const m = cbrt(0.2119034982 * c[0] + 0.6806995451 * c[1] + 0.1073969566 * c[2]);
  const s = cbrt(0.0883024619 * c[0] + 0.2817188376 * c[1] + 0.6299787005 * c[2]);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** Oklab-расстояние с весом яркости: sqrt((w·ΔL)² + Δa² + Δb²). */
export function oklabDistance(a: Vec3, b: Vec3, lightnessWeight: number): number {
  const dl = (a[0] - b[0]) * lightnessWeight;
  const da = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt(dl * dl + da * da + db * db);
}

/** Кодированный sRGB → Oklab (через линейный свет). */
export const encodedToOklab = (c: Vec3): Vec3 => linearToOklab(decodeV(c));
