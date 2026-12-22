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
export const mean = (a: number[], from: number, to: number) => { const s = a.slice(from, to).filter(Number.isFinite); return s.reduce((x, y) => x + y, 0) / Math.max(s.length, 1); };

/** Цвет пикселя PNG (x, y в долях кадра), 0…255. */
export const pixelAt = (page: Page, png: string, fx: number, fy: number) => page.evaluate(async ({ png, fx, fy }) => {
  const i = await new Promise<HTMLImageElement>((ok, bad) => { const im = new Image(); im.onload = () => ok(im); im.onerror = bad; im.src = `data:image/png;base64,${png}`; });
  const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(i, 0, 0);
  return [...g.getImageData(Math.round((i.width - 1) * fx), Math.round((i.height - 1) * fy), 1, 1).data] as number[];
}, { png, fx, fy });
