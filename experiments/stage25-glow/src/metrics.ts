import type { Img } from './image.js';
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
