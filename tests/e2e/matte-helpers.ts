/** Общие помощники приёмки 25A Matte (Electron + SwiftShader — программный рендерер, не физический GPU). */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Page } from 'playwright-core';

export const ffmpeg = () => {
  let bin = process.env.INNERLIGHT_FFMPEG ?? 'ffmpeg';
  try { const p = createRequire(import.meta.url)('ffmpeg-static') as string | null; if (!process.env.INNERLIGHT_FFMPEG && p && existsSync(p)) bin = p; } catch { /* ffmpeg из PATH */ }
  return bin;
};
export const run = (...args: string[]) => execFileSync(ffmpeg(), ['-loglevel', 'error', '-y', ...args], { stdio: 'pipe' });
export const ENC = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '1', '-t', '2'];

/** Средняя абсолютная разница двух PNG/кадров (0…255 на канал). */
export const diffOf = (page: Page, a: string, b: string) => page.evaluate(async ({ a, b }) => {
  const load = (s: string) => new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = s.startsWith('data:') ? s : `data:image/png;base64,${s}`; });
  const [x, y] = await Promise.all([load(a), load(b)]);
  const c = document.createElement('canvas'); c.width = x.width; c.height = x.height; const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(x, 0, 0); const p = g.getImageData(0, 0, c.width, c.height).data; g.clearRect(0, 0, c.width, c.height); g.drawImage(y, 0, 0, c.width, c.height); const q = g.getImageData(0, 0, c.width, c.height).data;
  let sum = 0; for (let i = 0; i < p.length; i += 4) for (let k = 0; k < 3; k++) sum += Math.abs(p[i + k]! - q[i + k]!);
  return sum / (c.width * c.height * 3);
}, { a, b });

/**
 * Профиль «сколько картинки осталось»: для каждого столбца (axis x) или строки (axis y) в полосе band (доли кадра поперёк оси)
 * покрытие = проекция (кадр − фон) на (картинка − фон), усреднённая по пикселям, где картинка заметно отличается от фона. 1 — слой виден, 0 — вырезан.
 */
export const coverage = (page: Page, frame: string, base: string, bg: string, axis: 'x' | 'y', band: [number, number]) => page.evaluate(async ({ frame, base, bg, axis, band }) => {
  const load = (s: string) => new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = `data:image/png;base64,${s}`; });
  const px = async (s: string) => { const i = await load(s); const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(i, 0, 0); return { w: i.width, h: i.height, d: g.getImageData(0, 0, i.width, i.height).data }; };
  const [F, B, G] = await Promise.all([px(frame), px(base), px(bg)]);
  const n = axis === 'x' ? F.w : F.h, m = axis === 'x' ? F.h : F.w;
  const m0 = Math.round(m * band[0]), m1 = Math.round(m * band[1]);
  const out: number[] = [];
  for (let u = 0; u < n; u++) {
    let num = 0, den = 0;
    for (let v = m0; v < m1; v++) {
      const i = (axis === 'x' ? v * F.w + u : u * F.w + v) * 4;
      for (let k = 0; k < 3; k++) { const d = B.d[i + k]! - G.d[i + k]!; num += (F.d[i + k]! - G.d[i + k]!) * d; den += d * d; }
    }
    out.push(den > 0 ? num / den : NaN);
  }
  return out;
}, { frame, base, bg, axis, band });

/** Позиции пересечения уровня 0,5 (с линейной интерполяцией) — края вырезанной области в пикселях. NaN-столбцы (картинка = фон) пропускаются. */
export const edges = (cov: number[]): { x: number; rising: boolean }[] => {
  const pts: { x: number; rising: boolean }[] = [];
  let prev: number | null = null, prevI = 0;
  cov.forEach((c, i) => {
    if (!Number.isFinite(c)) return;
    if (prev !== null && (prev - 0.5) * (c - 0.5) < 0) pts.push({ x: prevI + ((0.5 - prev) / (c - prev)) * (i - prevI) + 0.5, rising: c > prev });
    prev = c; prevI = i;
  });
  return pts;
};
/** Медианный фильтр профиля покрытия: тонкие (1–2 px) полоски шума двух независимо зашумлённых дублей не считаются границей объекта. */
export const despeckle = (cov: number[], width = 7): number[] => cov.map((_, i) => {
  const w = cov.slice(Math.max(0, i - (width >> 1)), i + (width >> 1) + 1).filter(Number.isFinite).sort((a, b) => a - b);
  return w.length ? w[w.length >> 1]! : NaN;
});
export const mean = (a: number[], from: number, to: number) => { const s = a.slice(from, to).filter(Number.isFinite); return s.reduce((x, y) => x + y, 0) / Math.max(s.length, 1); };

/** Цвет пикселя PNG (x, y в долях кадра), 0…255. */
export const pixelAt = (page: Page, png: string, fx: number, fy: number) => page.evaluate(async ({ png, fx, fy }) => {
  const i = await new Promise<HTMLImageElement>((ok, bad) => { const im = new Image(); im.onload = () => ok(im); im.onerror = bad; im.src = `data:image/png;base64,${png}`; });
  const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(i, 0, 0);
  return [...g.getImageData(Math.round((i.width - 1) * fx), Math.round((i.height - 1) * fy), 1, 1).data] as number[];
}, { png, fx, fy });

/** Лучший горизонтальный сдвиг (px): displaced(x) ≈ base(x − s) в области region = [x0, x1, y0, y1] (доли кадра). */
export const shiftOf = (page: Page, displaced: string, base: string, region: [number, number, number, number]) => page.evaluate(async ({ displaced, base, region }) => {
  const load = (s: string) => new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = `data:image/png;base64,${s}`; });
  const px = async (s: string) => { const i = await load(s); const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(i, 0, 0); return { w: i.width, h: i.height, d: g.getImageData(0, 0, i.width, i.height).data }; };
  const A = await px(displaced), B = await px(base);
  const [fx0, fx1, fy0, fy1] = region, x0 = Math.round(A.w * fx0), x1 = Math.round(A.w * fx1), y0 = Math.round(A.h * fy0), y1 = Math.round(A.h * fy1);
  let best = 0, bestErr = Infinity, zeroErr = 0;
  for (let s = -50; s <= 50; s++) {
    let sum = 0, n = 0;
    for (let y = y0; y < y1; y += 2) for (let x = Math.max(x0, 60); x < Math.min(x1, A.w - 60); x += 2) {
      const i = (y * A.w + x) * 4, j = (y * A.w + x - s) * 4;
      sum += Math.abs(A.d[i]! - B.d[j]!) + Math.abs(A.d[i + 1]! - B.d[j + 1]!) + Math.abs(A.d[i + 2]! - B.d[j + 2]!); n += 3;
    }
    const e = sum / n; if (s === 0) zeroErr = e;
    if (e < bestErr) { bestErr = e; best = s; }
  }
  return { shift: best, err: +bestErr.toFixed(2), zeroErr: +zeroErr.toFixed(2) };
}, { displaced, base, region });

/** Взвешенное среднее нескольких PNG (кадры в base64) → PNG base64. */
export const averageOf = (page: Page, frames: string[], weights: number[]) => page.evaluate(async ({ frames, weights }) => {
  const load = (s: string) => new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = `data:image/png;base64,${s}`; });
  const imgs = await Promise.all(frames.map(load));
  const c = document.createElement('canvas'); c.width = imgs[0]!.width; c.height = imgs[0]!.height; const g = c.getContext('2d', { willReadFrequently: true })!;
  const acc = new Float64Array(c.width * c.height * 4); const sum = weights.reduce((a, b) => a + b, 0);
  imgs.forEach((im, k) => { g.clearRect(0, 0, c.width, c.height); g.drawImage(im, 0, 0); const d = g.getImageData(0, 0, c.width, c.height).data; for (let i = 0; i < d.length; i++) acc[i]! += d[i]! * weights[k]! / sum; });
  const out = g.createImageData(c.width, c.height); for (let i = 0; i < acc.length; i++) out.data[i] = Math.round(acc[i]!); g.putImageData(out, 0, 0);
  return c.toDataURL('image/png').split(',')[1]!;
}, { frames, weights });

/**
 * Среднее нескольких кадров в «сценовом» линейном свете, как копит Motion Blur: sRGB → линейный → обратная ACES (как у медиа в цепочке)
 * → взвешенное среднее → ACES → sRGB. Среднее по 8-битным значениям экрана даёт другие цифры на резких краях и для сравнения не годится.
 */
export const averageSceneLinear = (page: Page, frames: string[], weights: number[]) => page.evaluate(async ({ frames, weights }) => {
  const IN = [0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777], OUT = [1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602];
  const A = 0.0245786, B = 0.000090537, C = 0.983729, D = 0.4329510, E = 0.238081;
  const inv3 = (m: number[]) => { const [a, b, c, d, e, f, g, h, i] = m as [number, number, number, number, number, number, number, number, number]; const A0 = e * i - h * f, A1 = -(b * i - h * c), A2 = b * f - e * c; const det = a * A0 + d * A1 + g * A2; return [A0, A1, A2, -(d * i - g * f), a * i - g * c, -(a * f - d * c), d * h - g * e, -(a * h - g * b), a * e - d * b].map((x) => x / det); };
  const IN_INV = inv3(IN), OUT_INV = inv3(OUT);
  const mul = (m: number[], v: number[]) => [m[0]! * v[0]! + m[3]! * v[1]! + m[6]! * v[2]!, m[1]! * v[0]! + m[4]! * v[1]! + m[7]! * v[2]!, m[2]! * v[0]! + m[5]! * v[1]! + m[8]! * v[2]!];
  const fit = (v: number) => (v * (v + A) - B) / (v * (C * v + D) + E);
  const fitInv = (y: number) => { const yy = Math.min(Math.max(y, 0), 1 / C - 1e-4), qa = yy * C - 1, qb = yy * D - A, qc = yy * E + B; return (-qb - Math.sqrt(qb * qb - 4 * qa * qc)) / (2 * qa); };
  const dec = (x: number) => (x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)), enc = (x: number) => (x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055);
  const toScene = (c: number[]) => { const r = mul(OUT_INV, c.map(dec)); const x = mul(IN_INV, r.map(fitInv)); return x.map((v) => v * 0.6); };
  const fromScene = (c: number[]) => { const x = mul(IN, c.map((v) => v / 0.6)); const y = mul(OUT, x.map(fit)); return y.map((v) => enc(Math.min(1, Math.max(0, v)))); };
  const load = (s: string) => new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = `data:image/png;base64,${s}`; });
  const imgs = await Promise.all(frames.map(load));
  const c = document.createElement('canvas'); c.width = imgs[0]!.width; c.height = imgs[0]!.height; const g = c.getContext('2d', { willReadFrequently: true })!;
  const n = c.width * c.height, acc = new Float64Array(n * 3), sum = weights.reduce((a, b) => a + b, 0);
  const lut = new Map<number, number[]>();
  imgs.forEach((im, k) => {
    g.clearRect(0, 0, c.width, c.height); g.drawImage(im, 0, 0); const d = g.getImageData(0, 0, c.width, c.height).data;
    for (let p = 0; p < n; p++) {
      const key = (d[p * 4]! << 16) | (d[p * 4 + 1]! << 8) | d[p * 4 + 2]!;
      let s = lut.get(key); if (!s) { s = toScene([d[p * 4]! / 255, d[p * 4 + 1]! / 255, d[p * 4 + 2]! / 255]); lut.set(key, s); }
      const w = weights[k]! / sum; acc[p * 3]! += s[0]! * w; acc[p * 3 + 1]! += s[1]! * w; acc[p * 3 + 2]! += s[2]! * w;
    }
  });
  const out = g.createImageData(c.width, c.height);
  for (let p = 0; p < n; p++) { const r = fromScene([acc[p * 3]!, acc[p * 3 + 1]!, acc[p * 3 + 2]!]); out.data[p * 4] = Math.round(r[0]! * 255); out.data[p * 4 + 1] = Math.round(r[1]! * 255); out.data[p * 4 + 2] = Math.round(r[2]! * 255); out.data[p * 4 + 3] = 255; }
  g.putImageData(out, 0, 0);
  return c.toDataURL('image/png').split(',')[1]!;
}, { frames, weights });
