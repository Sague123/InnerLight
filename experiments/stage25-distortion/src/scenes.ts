/**
 * Синтетические HDR-сцены для приёмки. Всё детерминировано (mulberry32 с seed), без Math.random/Date.now.
 * Слой — premultiplied RGBA в ЛИНЕЙНОМ свете (значения > 1 — HDR); фон `backdrop` — «видеокадр» (непрозрачный, линейный).
 * Дизайн-координаты — 1920×1080; сцена масштабируется на любую ширину (s = w/1920), поэтому одна и та же сцена
 * строится в 480×270, 1920×1080 и 3840×2160, а радиус в px@1080 даёт сопоставимые картинки.
 */
import { srgbEncode, type Vec3 } from './color.js';
import { newImg, type Img } from './image.js';

export type SceneName = 'text' | 'neon' | 'hdr' | 'particles' | 'lines' | 'transparent';
export const SCENES: SceneName[] = ['text', 'neon', 'hdr', 'particles', 'lines', 'transparent'];

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const clamp01 = (x: number): number => Math.min(Math.max(x, 0), 1);
const ss = (a: number, b: number, x: number): number => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

/** Добавить излучающий элемент поверх (premultiplied «over»): cov — покрытие, rgb — ЛИНЕЙНЫЙ цвет (может быть > 1), alpha — непрозрачность материала. */
function over(layer: Img, i: number, cov: number, rgb: Vec3, alpha = 1): void {
  const a = clamp01(cov * alpha);
  if (a <= 0) return;
  const d = layer.data;
  for (let c = 0; c < 3; c++) d[i * 4 + c] = rgb[c]! * a + d[i * 4 + c]! * (1 - a);
  d[i * 4 + 3] = a + d[i * 4 + 3]! * (1 - a);
}

/** Расстояние от точки до отрезка. */
function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax, vy = by - ay, wx = px - ax, wy = py - ay;
  const t = clamp01((wx * vx + wy * vy) / (vx * vx + vy * vy || 1));
  return Math.hypot(px - (ax + vx * t), py - (ay + vy * t));
}

type Stroke = { pts: [number, number][]; rad: number; color: (d: number) => Vec3; alpha?: number };

/** Растеризация набора штрихов: для каждого пикселя ближайшее расстояние до ломаных (дизайн-единицы) → покрытие и цвет. */
function strokes(layer: Img, s: number, list: Stroke[]): void {
  const { w, h } = layer;
  for (const st of list) {
    const pad = st.rad + 3;
    const xs = st.pts.map((p) => p[0]), ys = st.pts.map((p) => p[1]);
    const x0 = Math.max(0, Math.floor((Math.min(...xs) - pad) * s)), x1 = Math.min(w - 1, Math.ceil((Math.max(...xs) + pad) * s));
    const y0 = Math.max(0, Math.floor((Math.min(...ys) - pad) * s)), y1 = Math.min(h - 1, Math.ceil((Math.max(...ys) + pad) * s));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const dx = (x + 0.5) / s, dy = (y + 0.5) / s;
      let d = Infinity;
      for (let k = 0; k + 1 < st.pts.length; k++) d = Math.min(d, segDist(dx, dy, st.pts[k]![0], st.pts[k]![1], st.pts[k + 1]![0], st.pts[k + 1]![1]));
      const dpx = (d - st.rad) * s;
      const cov = clamp01(0.5 - dpx);
      if (cov > 0) over(layer, y * w + x, cov, st.color(d / Math.max(st.rad, 1e-6)), st.alpha ?? 1);
    }
  }
}

const FONT: Record<string, [number, number][][]> = {
  D: [[[0, 0], [0, 1], [0.35, 1], [0.6, 0.8], [0.6, 0.2], [0.35, 0], [0, 0]]],
  E: [[[0.55, 1], [0, 1], [0, 0], [0.55, 0]], [[0, 0.5], [0.45, 0.5]]],
  P: [[[0, 0], [0, 1], [0.45, 1], [0.6, 0.85], [0.6, 0.65], [0.45, 0.5], [0, 0.5]]],
  G: [[[0.6, 0.8], [0.45, 1], [0.15, 1], [0, 0.85], [0, 0.15], [0.15, 0], [0.45, 0], [0.6, 0.15], [0.6, 0.45], [0.35, 0.45]]],
  L: [[[0, 1], [0, 0], [0.55, 0]]],
  O: [[[0.15, 1], [0.45, 1], [0.6, 0.85], [0.6, 0.15], [0.45, 0], [0.15, 0], [0, 0.15], [0, 0.85], [0.15, 1]]],
  W: [[[0, 1], [0.15, 0], [0.3, 0.7], [0.45, 0], [0.6, 1]]],
};

function textStrokes(text: string, cx: number, cy: number, height: number, rad: number, gain: number, color: Vec3): Stroke[] {
  const adv = height * 0.82;
  const total = [...text].reduce((a, ch) => a + (ch === ' ' ? adv * 0.6 : adv), 0) - height * 0.2;
  let x = cx - total / 2;
  const out: Stroke[] = [];
  for (const ch of text) {
    if (ch === ' ') { x += adv * 0.6; continue; }
    for (const line of FONT[ch]!) out.push({ pts: line.map(([u, v]) => [x + u * height, cy + height / 2 - v * height] as [number, number]), rad, color: () => [color[0] * gain, color[1] * gain, color[2] * gain] });
    x += adv;
  }
  return out;
}

const mixc = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
/** Неоновая трубка: тело цвета col·peak, к оси — белое горячее ядро. d — расстояние/радиус (0 на оси). */
const tube = (col: Vec3, peak: number) => (d: number): Vec3 => { const core = Math.exp(-d * d * 6); return mixc([col[0] * peak, col[1] * peak, col[2] * peak], [peak * 1.15, peak * 1.15, peak * 1.15], core * 0.55); };

export interface Scene { name: SceneName; layer: Img; backdrop: Img }

/** Видеокадр-фон: закат, силуэты, огни, зерно. Линейный свет, максимум ≈ 0.6 (SDR-источник). */
export function makeBackdrop(w: number, h: number, seed = 7): Img {
  const img = newImg(w, h, [0, 0, 0, 1]);
  const r = rng(seed);
  const s = w / 1920;
  const hills = (x: number) => 0.74 + 0.06 * Math.sin(x * 2.1 + 0.6) + 0.03 * Math.sin(x * 5.7);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = y / h, u = x / w;
    const sky: Vec3 = mixc([0.012, 0.03, 0.09], [0.42, 0.2, 0.08], Math.pow(v / 0.75, 2.2));
    let c = sky;
    if (v > hills(u * 6)) c = mixc([0.004, 0.006, 0.01], [0.012, 0.014, 0.02], (v - 0.74) * 3);
    const n = (r() - 0.5) * 0.01;
    img.data.set([Math.max(0, c[0] + n), Math.max(0, c[1] + n), Math.max(0, c[2] + n), 1], (y * w + x) * 4);
  }
  // тусклые огни на берегу (не выше 0.5)
  for (let k = 0; k < 40; k++) {
    const cx = r() * w, cy = (0.8 + r() * 0.15) * h, rad = (1.5 + r() * 2) * s, val = 0.15 + r() * 0.35;
    for (let y = Math.max(0, Math.floor(cy - rad - 1)); y < Math.min(h, cy + rad + 2); y++) for (let x = Math.max(0, Math.floor(cx - rad - 1)); x < Math.min(w, cx + rad + 2); x++) {
      const a = clamp01(0.5 - (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) - rad));
      if (a > 0) for (let c = 0; c < 3; c++) img.data[(y * w + x) * 4 + c] = img.data[(y * w + x) * 4 + c]! * (1 - a) + val * [1, 0.85, 0.55][c]! * a;
    }
  }
  return img;
}

export function makeScene(name: SceneName, w: number, h = Math.round((w * 9) / 16)): Scene {
  const s = w / 1920;
  const layer = newImg(w, h, [0, 0, 0, 0]);
  const r = rng(name.length * 977 + 13);
  const W1: Vec3 = [1, 1, 1];
  switch (name) {
    case 'text': {
      strokes(layer, s, textStrokes('DEEP GLOW', 960, 430, 230, 16, 3, W1));
      // вторая строка почти на пороге (яркость 0.9): показывает работу порога
      strokes(layer, s, textStrokes('LOW', 960, 760, 120, 8, 0.9, [1, 0.85, 0.6]));
      break;
    }
    case 'neon': {
      const ring: [number, number][] = Array.from({ length: 49 }, (_, i) => [520 + 230 * Math.cos((i / 48) * 2 * Math.PI), 400 + 230 * Math.sin((i / 48) * 2 * Math.PI)]);
      const arc: [number, number][] = Array.from({ length: 33 }, (_, i) => [1280 + 260 * Math.cos(Math.PI * (1 + i / 32)), 760 + 200 * Math.sin(Math.PI * (1 + i / 32))]);
      strokes(layer, s, [
        { pts: ring, rad: 9, color: tube([1, 0.08, 0.6], 2.2) },
        { pts: [[900, 250], [1500, 250]], rad: 8, color: tube([0.05, 0.8, 1], 2.4) },
        { pts: [[900, 420], [1000, 330], [1100, 500], [1200, 360], [1300, 520], [1400, 400]], rad: 7, color: tube([1, 0.5, 0.02], 2.2) },
        { pts: arc, rad: 8, color: tube([0.1, 1, 0.2], 2.2) },
        { pts: [[300, 800], [800, 800]], rad: 7, color: tube([0.15, 0.2, 1], 2.6) },
        { pts: [[300, 880], [800, 880]], rad: 5, color: tube([1, 1, 1], 1.2) },
      ]);
      break;
    }
    case 'hdr': {
      const disc = (cx: number, cy: number, rad: number, col: Vec3, val: number, soft = 1) => {
        for (let y = Math.max(0, Math.floor((cy - rad - 3) * s)); y < Math.min(h, Math.ceil((cy + rad + 3) * s)); y++) for (let x = Math.max(0, Math.floor((cx - rad - 3) * s)); x < Math.min(w, Math.ceil((cx + rad + 3) * s)); x++) {
          const d = (Math.hypot((x + 0.5) / s - cx, (y + 0.5) / s - cy) - rad) * s;
          over(layer, y * w + x, clamp01(0.5 - d / soft), [col[0] * val, col[1] * val, col[2] * val]);
        }
      };
      disc(1400, 260, 26, [1, 0.95, 0.8], 60);              // солнце
      disc(420, 330, 10, [1, 0.55, 0.2], 6);                // лампы разной яркости
      disc(620, 330, 10, [0.4, 0.7, 1], 12);
      disc(820, 330, 10, [1, 1, 1], 25);
      disc(420, 620, 60, [0.9, 0.9, 0.9], 0.5);             // тусклый диск ниже порога
      for (let y = Math.floor(560 * s); y < Math.floor(780 * s); y++) for (let x = Math.floor(900 * s); x < Math.floor(1500 * s); x++) over(layer, y * w + x, 1, [1.6 * (0.5 + (x / s - 900) / 1200), 1.5, 1.2]);   // окно 1.5
      break;
    }
    case 'particles': {
      const pal: Vec3[] = [[1, 0.8, 0.4], [0.5, 0.8, 1], [1, 0.4, 0.6], [1, 1, 1], [0.6, 1, 0.5]];
      for (let k = 0; k < 260; k++) {
        const cx = 80 + r() * 1760, cy = 60 + r() * 960, rad = 0.7 + r() * r() * 3.5, val = 1.2 + r() * r() * 24, col = pal[Math.floor(r() * pal.length)]!;
        for (let y = Math.max(0, Math.floor((cy - rad - 2) * s)); y < Math.min(h, Math.ceil((cy + rad + 2) * s)); y++) for (let x = Math.max(0, Math.floor((cx - rad - 2) * s)); x < Math.min(w, Math.ceil((cx + rad + 2) * s)); x++) {
          const d = (Math.hypot((x + 0.5) / s - cx, (y + 0.5) / s - cy) - rad) * s;
          over(layer, y * w + x, clamp01(0.5 - d), [col[0] * val, col[1] * val, col[2] * val]);
        }
      }
      break;
    }
    case 'lines': {
      const list: Stroke[] = [];
      for (let k = 0; k < 22; k++) {
        const cx = 200 + r() * 1520, cy = 150 + r() * 780, a = r() * Math.PI, len = 120 + r() * 420;
        list.push({ pts: [[cx - Math.cos(a) * len / 2, cy - Math.sin(a) * len / 2], [cx + Math.cos(a) * len / 2, cy + Math.sin(a) * len / 2]], rad: 0.5, color: () => [3, 3, 3] });
      }
      list.push({ pts: [[200, 980], [1700, 980]], rad: 0.5, color: () => [0.4, 0.4, 0.4] });   // ниже порога
      list.push({ pts: [[200, 60], [1700, 60]], rad: 0.5, color: () => [0.8, 2.5, 3] });
      strokes(layer, s, list);
      break;
    }
    case 'transparent': {
      const cx = 960, cy = 540, R = 240;
      for (let y = Math.floor((cy - R - 12) * s); y < Math.ceil((cy + R + 12) * s); y++) for (let x = Math.floor((cx - R - 12) * s); x < Math.ceil((cx + R + 12) * s); x++) {
        const d = Math.hypot((x + 0.5) / s - cx, (y + 0.5) / s - cy);
        const i = y * w + x;
        const body = clamp01(0.5 - (d - R) * s);
        over(layer, i, body, [0.12, 0.3, 0.45], 0.32);                                    // стекло, α = 0.32
        const rim = clamp01(0.5 - (Math.abs(d - R) - 7) * s);
        over(layer, i, rim, [4 * 0.5, 4 * 0.9, 4], 1);                                    // яркий ободок, HDR 4
        const hi = clamp01(0.5 - (Math.hypot((x + 0.5) / s - (cx - 90), (y + 0.5) / s - (cy - 100)) - 30) * s);
        over(layer, i, hi * 0.9, [2.5, 2.5, 2.5], 1);                                     // блик
      }
      break;
    }
  }
  return { name, layer, backdrop: makeBackdrop(w, h) };
}

/** Premultiplied слой поверх линейного фона → непрозрачный линейный кадр. */
export function compose(layer: Img, backdrop: Img): Img {
  const o = newImg(layer.w, layer.h, [0, 0, 0, 1]);
  for (let i = 0; i < layer.w * layer.h; i++) { const a = clamp01(layer.data[i * 4 + 3]!); for (let c = 0; c < 3; c++) o.data[i * 4 + c] = layer.data[i * 4 + c]! + (1 - a) * backdrop.data[i * 4 + c]!; }
  return o;
}

/** Тональная кривая ACES (Narkowicz) + sRGB — как «линейный свет до ACES» в проекте; только для показа PNG. */
export function toDisplay(img: Img, exposure = 1): Img {
  const o = newImg(img.w, img.h, [0, 0, 0, 1]);
  const aces = (x: number) => { x *= exposure; return clamp01((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)); };
  for (let i = 0; i < img.w * img.h; i++) for (let c = 0; c < 3; c++) o.data[i * 4 + c] = srgbEncode(aces(Math.max(0, img.data[i * 4 + c]!)));
  return o;
}
export { ss };
