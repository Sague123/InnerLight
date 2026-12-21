/**
 * Метрики качества против известной истины (scenes.ts) и сравнение двух изображений (CPU ↔ GPU).
 * Все цветовые ошибки — в кодированном sRGB 0…1 (умножьте на 255 — «уровни 8 бит»).
 */
import { luma, srgbDecode, type Vec3 } from './color.js';
import { overPremulLinear, type Img } from './image.js';
import { truthOver, type Scene } from './scenes.js';

export interface Diff { max: number; mean: number; rmse: number; count: number; worst: { x: number; y: number; c: number } }

/** Разница двух изображений по выбранным каналам (по умолчанию RGBA). */
export function diffImages(a: Img, b: Img, channels = [0, 1, 2, 3]): Diff {
  let max = 0, sum = 0, sq = 0, n = 0;
  const worst = { x: 0, y: 0, c: 0 };
  for (let i = 0; i < a.w * a.h; i++) for (const c of channels) {
    const d = Math.abs(a.data[i * 4 + c]! - b.data[i * 4 + c]!);
    if (d > max) { max = d; worst.x = i % a.w; worst.y = Math.floor(i / a.w); worst.c = c; }
    sum += d; sq += d * d; n++;
  }
  return { max, mean: sum / n, rmse: Math.sqrt(sq / n), count: n, worst };
}

export function psnr(a: Img, b: Img): number {
  const d = diffImages(a, b, [0, 1, 2]);
  return d.rmse === 0 ? Infinity : 20 * Math.log10(1 / d.rmse);
}

export type Region = 'bg' | 'edge' | 'core';
export const regionOf = (a: number): Region => (a <= 0.002 ? 'bg' : a >= 0.998 ? 'core' : 'edge');

export interface SceneMetrics {
  /** Средняя ошибка |α_ключа − α_истина| по областям. */
  alphaErr: Record<Region, number>;
  /** Утечка фона: доля пикселей фона (α_истина ≈ 0) с α_ключа > 0,05. */
  bgLeak: number;
  /** Потеря объекта: доля пикселей ядра (α_истина ≈ 1) с α_ключа < 0,95. */
  coreLoss: number;
  /** По фонам: ошибка композита против эталона (кодированные единицы) и знаковая ошибка яркости на краю (+ светлый ореол, − тёмный). */
  composite: Record<string, { edgeMae: number; edgeHalo: number; allMae: number; coreMae: number }>;
  /** Ошибка цвета straight-цвета ключа против чистого цвета в ядре. */
  coreColorMae: number;
  /** Полупрозрачные края: средняя ошибка α на пикселях, где истина 0,05…0,95. */
  softAlphaErr: number;
}

/**
 * out — premultiplied-результат (кодированный sRGB). backgrounds — фоны для проверки ореолов.
 */
/** Элементы с собственной полупрозрачностью: их α — не «край», считаются отдельно (rampAlphaErr, glassAlpha). */
export const INTRINSIC_SOFT = ['glass', 'alphaRamp', 'glowBlob', 'blueFog', 'inkBlob', 'smoke'];

export function evaluateScene(scene: Scene, out: Img, backgrounds: Record<string, Img>): SceneMetrics {
  const { w, h } = scene;
  const skip = new Uint8Array(scene.names.length);
  for (const n of INTRINSIC_SOFT) { const i = scene.names.indexOf(n); if (i >= 0) skip[i] = 1; }
  const aErr: Record<Region, [number, number]> = { bg: [0, 0], edge: [0, 0], core: [0, 0] };
  let leakN = 0, bgN = 0, lossN = 0, coreN = 0, colSum = 0, colN = 0, softSum = 0, softN = 0;
  for (let i = 0; i < w * h; i++) {
    if (skip[scene.ids[i]!]) continue;
    const at = scene.alpha[i]!, ak = out.data[i * 4 + 3]!;
    const r = regionOf(at);
    aErr[r][0] += Math.abs(ak - at); aErr[r][1]++;
    if (r === 'bg') { bgN++; if (ak > 0.05) leakN++; }
    if (r === 'core') {
      coreN++; if (ak < 0.95) lossN++;
      if (ak > 0.05) for (let c = 0; c < 3; c++) { colSum += Math.abs(out.data[i * 4 + c]! / ak - scene.clean.data[i * 4 + c]!); colN++; }
    }
    if (at > 0.05 && at < 0.95) { softSum += Math.abs(ak - at); softN++; }
  }
  const composite: SceneMetrics['composite'] = {};
  for (const [name, bg] of Object.entries(backgrounds)) {
    const truth = truthOver(scene, bg);
    const got = overPremulLinear(out, bg, srgbDecode);
    let eS = 0, eN = 0, hS = 0, aS = 0, cS = 0, cN = 0, allN = 0;
    for (let i = 0; i < w * h; i++) {
      if (skip[scene.ids[i]!]) continue;
      const rg = regionOf(scene.alpha[i]!);
      let d = 0;
      for (let c = 0; c < 3; c++) d += Math.abs(got.data[i * 4 + c]! - truth.data[i * 4 + c]!) / 3;
      aS += d; allN++;
      const ly = luma([got.data[i * 4]!, got.data[i * 4 + 1]!, got.data[i * 4 + 2]!] as Vec3) - luma([truth.data[i * 4]!, truth.data[i * 4 + 1]!, truth.data[i * 4 + 2]!] as Vec3);
      if (rg === 'edge') { eS += d; hS += ly; eN++; }
      if (rg === 'core') { cS += d; cN++; }
    }
    composite[name] = { edgeMae: eS / Math.max(eN, 1), edgeHalo: hS / Math.max(eN, 1), allMae: aS / Math.max(allN, 1), coreMae: cS / Math.max(cN, 1) };
  }
  const mean = (p: [number, number]) => (p[1] ? p[0] / p[1] : 0);
  return {
    alphaErr: { bg: mean(aErr.bg), edge: mean(aErr.edge), core: mean(aErr.core) },
    bgLeak: bgN ? leakN / bgN : 0, coreLoss: coreN ? lossN / coreN : 0, composite,
    coreColorMae: colN ? colSum / colN : 0, softAlphaErr: softN ? softSum / softN : 0,
  };
}

export interface ElementStat { name: string; pixels: number; meanAlpha: number; minAlpha: number; recall: number; colorMae: number }

/** Статистика по названному элементу сцены: где «ядро» — истинная α внутри [aLo, aHi]. */
export function elementStat(scene: Scene, out: Img, name: string, aLo = 0.98, aHi = 1.001): ElementStat {
  const id = scene.names.indexOf(name);
  let n = 0, sum = 0, min = 1, hit = 0, col = 0, cn = 0;
  for (let i = 0; i < scene.w * scene.h; i++) {
    if (scene.ids[i] !== id) continue;
    const at = scene.alpha[i]!;
    if (at < aLo || at > aHi) continue;
    const ak = out.data[i * 4 + 3]!;
    n++; sum += ak; min = Math.min(min, ak);
    if (ak >= at * 0.9) hit++;
    if (ak > 0.05) for (let c = 0; c < 3; c++) { col += Math.abs(out.data[i * 4 + c]! / ak - scene.clean.data[i * 4 + c]!); cn++; }
  }
  return { name, pixels: n, meanAlpha: n ? sum / n : 0, minAlpha: n ? min : 0, recall: n ? hit / n : 0, colorMae: cn ? col / cn : 0 };
}

export interface BandStat { pixels: number; mae: number; halo: number; alphaMae: number; alphaBias: number }

/**
 * Край (0,02 < α_истина < 0,98) выбранных элементов: ошибка композита поверх bg в кодированных единицах,
 * знаковая ошибка яркости (+ светлый ореол, − тёмный) и ошибка/смещение α.
 */
export function edgeBand(scene: Scene, out: Img, bg: Img, names: string[]): BandStat {
  const ids = new Set(names.map((n) => scene.names.indexOf(n)).filter((i) => i > 0));
  const truth = truthOver(scene, bg);
  const got = overPremulLinear(out, bg, srgbDecode);
  let n = 0, mae = 0, halo = 0, am = 0, ab = 0;
  for (let i = 0; i < scene.w * scene.h; i++) {
    const at = scene.alpha[i]!;
    if (!ids.has(scene.ids[i]!) || at <= 0.02 || at >= 0.98) continue;
    let d = 0;
    for (let c = 0; c < 3; c++) d += Math.abs(got.data[i * 4 + c]! - truth.data[i * 4 + c]!) / 3;
    mae += d;
    halo += luma([got.data[i * 4]!, got.data[i * 4 + 1]!, got.data[i * 4 + 2]!] as Vec3) - luma([truth.data[i * 4]!, truth.data[i * 4 + 1]!, truth.data[i * 4 + 2]!] as Vec3);
    am += Math.abs(out.data[i * 4 + 3]! - at); ab += out.data[i * 4 + 3]! - at; n++;
  }
  return { pixels: n, mae: n ? mae / n : 0, halo: n ? halo / n : 0, alphaMae: n ? am / n : 0, alphaBias: n ? ab / n : 0 };
}

export const SOLID_ELEMENTS = ['torso', 'neck', 'head', 'closeHueA', 'closeHueB', 'whiteLogo', 'blackBar', 'blackDot', 'thinLine'];
export const HAIR_ELEMENTS = ['hairMass', 'hairDark', 'hairBlond'];
