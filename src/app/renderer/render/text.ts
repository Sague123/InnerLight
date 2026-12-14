import { EASES } from '../../../core/evaluate.js';
import type { InstanceFrame } from '../../../core/evaluate.js';

/** Высота шрифта в атласе, px. Кегль 1 = TEXT_PX пикселей атласа = 1 единица мира. */
export const TEXT_PX = 160;

export interface TextUnit {
  /** Место фрагмента в тексте (px, относительно начала блока). */
  x0: number; y0: number; x1: number; y1: number;
  /** Ячейка фрагмента в атласе (px): фрагменты разнесены, чтобы размытие через мипы не цепляло соседей. */
  ax: number; ay: number;
}
export interface TextLayout {
  canvas: HTMLCanvasElement;
  /** Атлас для GPU: R — резкий, G/B/A — размытые (σ = BLUR_LEVELS). Без премультипликации. */
  data: Uint8Array;
  units: TextUnit[];
  /** Поля вокруг фрагмента под размытие и свечение, px. */
  pad: number;
  /** Точка привязки блока (выравнивание), px в координатах текста. */
  anchorX: number;
  anchorY: number;
}

const num = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
const MAX_W = 4096;
/** σ размытых уровней атласа, px. Размытие между уровнями — интерполяция в шейдере (один отсчёт на пиксель). */
export const BLUR_LEVELS = [6, 16, 40] as const;

/** Резкий атлас и три размытых (фильтр canvas) → один RGBA-массив, строки снизу вверх (как ждёт WebGL). */
function packBlurLevels(src: HTMLCanvasElement): Uint8Array {
  const w = src.width, h = src.height;
  const alpha = (sigma: number) => {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    if (sigma > 0) g.filter = `blur(${sigma}px)`;
    g.drawImage(src, 0, 0);
    return g.getImageData(0, 0, w, h).data;
  };
  const levels = [alpha(0), ...BLUR_LEVELS.map(alpha)];
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const row = (h - 1 - y) * w * 4, srcRow = y * w * 4;
    for (let x = 0; x < w; x++) for (let k = 0; k < 4; k++) out[row + x * 4 + k] = levels[k]![srcRow + x * 4 + 3]!;
  }
  return out;
}

/**
 * Атлас текста: белые буквы на прозрачном (цвет задаётся в шейдере) и разбиение на фрагменты —
 * буквы, слова или строки (для «Появления»), либо один фрагмент на весь текст.
 * Каждый фрагмент лежит в своей ячейке атласа с полями pad со всех сторон.
 */
export function layoutText(text: string, font: string, tracking: number, align: 'left' | 'center' | 'right', range: 'letter' | 'word' | 'line' | 'all'): TextLayout {
  const px = TEXT_PX, pad = Math.round(px * 0.7), lineH = Math.round(px * 1.2);
  const css = `800 ${px}px "${font}", "Inter", "Segoe UI", "Helvetica Neue", Arial, sans-serif`;
  const c = document.createElement('canvas');
  const g = c.getContext('2d')!;
  g.font = css;
  const letter = tracking * px;
  const lines = (text || ' ').split('\n');
  const xs = lines.map((ln) => {
    const out = [0];
    for (let i = 1; i <= ln.length; i++) out.push(g.measureText(ln.slice(0, i)).width + letter * i);
    return out;
  });
  const widths = xs.map((x, i) => Math.max(1, x[x.length - 1]! - (lines[i]!.length ? letter : 0)));
  const maxW = Math.max(...widths);
  const lineX = (i: number) => (align === 'left' ? 0 : align === 'right' ? maxW - widths[i]! : (maxW - widths[i]!) / 2);
  // фрагменты в координатах текста
  const spans: { li: number; a: number; b: number }[] = [];
  lines.forEach((ln, li) => {
    if (range === 'letter') { for (let i = 0; i < ln.length; i++) if (ln[i] !== ' ') spans.push({ li, a: i, b: i + 1 }); }
    else if (range === 'word') { const re = /\S+/g; let m; while ((m = re.exec(ln))) spans.push({ li, a: m.index, b: m.index + m[0].length }); }
    else spans.push({ li, a: 0, b: ln.length });
  });
  const blocks = range === 'all' || !spans.length ? [{ all: true as const }] : spans;
  // раскладка ячеек по строкам атласа
  const units: TextUnit[] = [];
  let ax = 0, ay = 0, rowH = 0, atlasW = 0;
  for (const bl of blocks) {
    let x0: number, x1: number, y0: number, y1: number;
    if ('all' in bl) { x0 = 0; x1 = maxW; y0 = 0; y1 = lineH * lines.length; }
    else {
      const lx = lineX(bl.li);
      x0 = lx + xs[bl.li]![bl.a]!; x1 = lx + xs[bl.li]![bl.b]! - (bl.b === lines[bl.li]!.length ? 0 : letter);
      y0 = lineH * bl.li; y1 = y0 + lineH;
    }
    const cw = Math.ceil(x1 - x0) + pad * 2, ch = Math.ceil(y1 - y0) + pad * 2;
    if (ax > 0 && ax + cw > MAX_W) { ax = 0; ay += rowH; rowH = 0; }
    units.push({ x0, y0, x1, y1, ax, ay });
    ax += cw; rowH = Math.max(rowH, ch); atlasW = Math.max(atlasW, ax);
  }
  c.width = Math.max(1, Math.min(MAX_W, atlasW));
  c.height = Math.max(1, ay + rowH);
  g.font = css;
  g.fillStyle = '#FFFFFF';
  g.textBaseline = 'middle';
  blocks.forEach((bl, k) => {
    const u = units[k]!;
    g.save();
    g.beginPath();
    g.rect(u.ax, u.ay, Math.ceil(u.x1 - u.x0) + pad * 2, Math.ceil(u.y1 - u.y0) + pad * 2);
    g.clip();
    // сдвиг: точка текста (x0, y0) → (ax + pad, ay + pad)
    const dx = u.ax + pad - u.x0, dy = u.ay + pad - u.y0;
    lines.forEach((ln, li) => {
      if (!('all' in bl) && li !== bl.li) return;
      for (let i = 0; i < ln.length; i++) {
        if (!('all' in bl) && (i < bl.a || i >= bl.b)) continue;
        g.fillText(ln[i]!, dx + lineX(li) + xs[li]![i]!, dy + lineH * (li + 0.5));
      }
    });
    g.restore();
  });
  const anchorX = align === 'left' ? 0 : align === 'right' ? maxW : maxW / 2;
  return { canvas: c, data: packBlurLevels(c), units, pad, anchorX, anchorY: (lineH * lines.length) / 2 };
}

/**
 * Точки внутри букв для формы частиц «Текст»: сетка с шагом 3 px атласа по непрозрачным пикселям,
 * в координатах слоя текста (как у его плоскостей). Порядок стабилен — частицы детерминированы.
 */
export function textPoints(text: string, font: string, tracking: number, align: 'left' | 'center' | 'right', size: number): Float32Array {
  const L = layoutText(text, font, tracking, align, 'all');
  const W = L.canvas.width, H = L.canvas.height, k = size / TEXT_PX, u = L.units[0]!;
  const out: number[] = [];
  for (let y = 0; y < H; y += 3) for (let x = 0; x < W; x += 3) {
    if (L.data[((H - 1 - y) * W + x) * 4]! < 128) continue;
    // пиксель атласа → координаты текста → мир слоя
    const tx = x - u.ax - L.pad + u.x0, ty = y - u.ay - L.pad + u.y0;
    out.push((tx - L.anchorX) * k, (L.anchorY - ty) * k, 0);
  }
  return new Float32Array(out);
}

/** Состояние фрагмента i из n под аниматором «Появление» в момент local (время шота). */
export function revealUnit(a: InstanceFrame, local: number, i: number, n: number) {
  const q = a.params;
  const start = num(q.start, 0) + i * num(q.stagger, 0.05);
  const u = Math.max(0, Math.min(1, (local - start) / Math.max(0.001, num(q.duration, 0.3))));
  const ease = EASES[(q.ease as keyof typeof EASES) ?? 'ease'] ?? EASES.ease;
  const k = ease(u);
  const from = Array.isArray(q.fromPosition) ? (q.fromPosition as number[]) : [0, -0.3, 0];
  const fs = num(q.fromScale, 1), fo = num(q.fromOpacity, 0), fb = num(q.fromBlur, 0.5);
  void n;
  return {
    offset: from.map((x) => x * (1 - k)) as [number, number, number],
    scale: fs + (1 - fs) * k,
    opacity: fo + (1 - fo) * Math.min(1, u * 1.5),
    blur: fb * (1 - Math.min(1, u * 1.2)),
  };
}
