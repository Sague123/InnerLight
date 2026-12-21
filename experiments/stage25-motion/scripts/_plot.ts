import { newImg, type Img } from '../src/image.js';

/** Простой лог-лог график без шрифтов: ось X — радиус (px@1080) в точках rs, ось Y — значение (9 декад вниз от максимума). Подписи — в README. */
export function plot(rs: number[], curves: { v: number[]; col: [number, number, number] }[], ticksX = [10, 20, 40, 80, 160, 320, 640]): Img {
  const w = 900, h = 560, L = 70, B = 40, T = 20, R = 20, im = newImg(w, h, [0.97, 0.97, 0.97, 1]);
  const x0 = Math.log10(rs[0]!), x1 = Math.log10(rs[rs.length - 1]!), y1 = Math.log10(Math.max(...curves.flatMap((c) => c.v))), y0 = y1 - 9;
  const X = (r: number) => L + ((Math.log10(r) - x0) / (x1 - x0)) * (w - L - R), Y = (v: number) => T + (1 - (Math.log10(Math.max(v, 1e-12)) - y0) / (y1 - y0)) * (h - T - B);
  const dot = (x: number, y: number, c: [number, number, number], r = 1) => { for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const xx = Math.round(x + dx), yy = Math.round(y + dy); if (xx >= 0 && yy >= 0 && xx < w && yy < h) im.data.set([...c, 1], (yy * w + xx) * 4); } };
  const line = (ax: number, ay: number, bx: number, by: number, c: [number, number, number], r = 0) => { const n = Math.ceil(Math.hypot(bx - ax, by - ay)) + 1; for (let i = 0; i <= n; i++) dot(ax + ((bx - ax) * i) / n, ay + ((by - ay) * i) / n, c, r); };
  for (let d = Math.ceil(y0); d <= y1; d++) line(L, Y(10 ** d), w - R, Y(10 ** d), [0.85, 0.85, 0.85]);
  for (const r of ticksX) line(X(r), T, X(r), h - B, [0.85, 0.85, 0.85]);
  line(L, h - B, w - R, h - B, [0, 0, 0]); line(L, T, L, h - B, [0, 0, 0]);
  for (const c of curves) for (let i = 1; i < rs.length; i++) if (c.v[i]! > 1e-12) line(X(rs[i - 1]!), Y(c.v[i - 1]!), X(rs[i]!), Y(c.v[i]!), c.col, 1);
  return im;
}
