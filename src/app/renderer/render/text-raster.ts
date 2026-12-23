/**
 * Кадр текста → пиксели: заливка контуров на canvas 2D. Холст программный (willReadFrequently), поэтому сглаживание не зависит от
 * видеокарты: превью и экспорт — один и тот же код с разным `view` (пикселей картинки на пиксель композиции).
 */
import { mul, type GlyphDraw, type Mat, type TextFrame } from '../../../core/text/animate.js';
import type { Face } from '../../../core/text/font.js';
import { glyphBox } from '../../../core/text/geometry.js';

const paths = new WeakMap<Face, Map<string, Path2D>>();
function pathOf(g: GlyphDraw): Path2D {
  let m = paths.get(g.face);
  if (!m) paths.set(g.face, (m = new Map()));
  const key = `${g.gid}|${g.face.weightFor(g.weight)}`;
  let p = m.get(key);
  if (!p) {
    if (m.size > 4000) m.clear();
    p = new Path2D();
    for (const c of g.face.shape(g.gid, g.weight).path) {
      if (c[0] === 'M') p.moveTo(c[1], c[2]);
      else if (c[0] === 'L') p.lineTo(c[1], c[2]);
      else if (c[0] === 'Q') p.quadraticCurveTo(c[1], c[2], c[3], c[4]);
      else if (c[0] === 'C') p.bezierCurveTo(c[1], c[2], c[3], c[4], c[5], c[6]);
      else p.closePath();
    }
    m.set(key, p);
  }
  return p;
}

type Ctx = CanvasRenderingContext2D;
export const context = (c: HTMLCanvasElement): Ctx => c.getContext('2d', { willReadFrequently: true })!;
let scratch: HTMLCanvasElement | null = null;

/** Обводка и заливка одного глифа без прозрачности слоя. Сводятся сложением: на общем крае нет ни щели, ни каймы. */
function paint(c: Ctx, g: GlyphDraw, m: Mat, isolated: boolean) {
  const p = pathOf(g), s = g.stroke, f = g.fill;
  c.setTransform(...m);
  if (s) {
    c.lineJoin = s.join; c.miterLimit = 4;
    c.strokeStyle = s.color; c.globalAlpha = s.alpha;
    // «наружу» и «внутрь» — двойная толщина, лишняя половина убирается заливкой того же контура
    c.lineWidth = s.width * (s.align === 'center' ? 1 : 2);
    if (s.align === 'inside') {
      if (f) { c.globalAlpha = f.alpha; c.fillStyle = f.color; c.fill(p); c.globalAlpha = s.alpha; }
      c.save(); c.clip(p); c.stroke(p); c.restore();
      return;
    }
    if (s.align === 'center') {
      if (f) { c.globalAlpha = f.alpha; c.fillStyle = f.color; c.fill(p); c.globalAlpha = s.alpha; }
      c.stroke(p);
      return;
    }
    c.stroke(p);
    if (isolated) {
      c.globalCompositeOperation = 'destination-out'; c.globalAlpha = 1; c.fillStyle = '#000'; c.fill(p);
      c.globalCompositeOperation = 'lighter';
    }
  }
  if (f) { c.globalAlpha = f.alpha; c.fillStyle = f.color; c.fill(p); }
  c.globalCompositeOperation = 'source-over';
}

/** Холсты общие на все слои и растут под самый большой текст; сильно лишнее отдаётся (дорогой кадр не держит память до конца работы). */
let sheet: HTMLCanvasElement | null = null;
export function textSheet(w: number, h: number): Ctx {
  sheet ??= document.createElement('canvas');
  if (sheet.width < w || sheet.height < h || sheet.width * sheet.height > 4 * Math.max(w * h, 1 << 20)) { sheet.width = w; sheet.height = h; }
  if (scratch && scratch.width * scratch.height > 4 * Math.max(w * h, 1 << 20)) scratch = null;
  return context(sheet);
}

/** Нарисовать текст в левом верхнем углу холста, область cw × ch. L — матрица слоя: пиксели композиции → пиксели этой области. */
export function drawText(c: Ctx, f: TextFrame, L: Mat, cw: number, ch: number): void {
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalAlpha = 1; c.filter = 'none'; c.globalCompositeOperation = 'source-over';
  c.clearRect(0, 0, cw, ch);
  const k = Math.hypot(L[0], L[1]), layerA = f.place.opacity;
  if (k <= 0 || layerA < 0.002) return;
  for (const g of f.glyphs) {
    const alpha = g.opacity * layerA, blur = g.blur * k;
    const b = glyphBox(g, L);
    if (!b || alpha < 0.002) continue;
    const pad = Math.ceil(blur * 3) + 2;
    const x0 = Math.max(0, Math.floor(b[0]) - pad), y0 = Math.max(0, Math.floor(b[1]) - pad), x1 = Math.min(cw, Math.ceil(b[2]) + pad), y1 = Math.min(ch, Math.ceil(b[3]) + pad);
    if (x1 <= x0 || y1 <= y0) continue;
    c.save();
    for (const q of g.clips) {
      c.setTransform(...mul(L, q.m));
      c.beginPath(); c.rect(q.rect[0], q.rect[1], q.rect[2] - q.rect[0], q.rect[3] - q.rect[1]); c.clip();
    }
    const m = mul(L, g.m), f1 = g.fill, s1 = g.stroke;
    // просто: одна краска или непрозрачная заливка поверх обводки, без размытия — сразу на место
    const direct = blur < 0.05 && (!s1 ? true : alpha >= 0.999 && (s1.align !== 'outside' || (!!f1 && f1.alpha >= 0.999)));
    if (direct) {
      if (!s1 && f1) { c.setTransform(...m); c.globalAlpha = f1.alpha * alpha; c.fillStyle = f1.color; c.fill(pathOf(g)); }
      else paint(c, g, m, false);
    } else {
      // отдельный холст: прозрачность и размытие действуют на букву целиком, обводка не просвечивает сквозь заливку
      const ox = Math.floor(b[0]) - pad, oy = Math.floor(b[1]) - pad, w = Math.min(8192, Math.ceil(b[2]) + pad - ox), h = Math.min(8192, Math.ceil(b[3]) + pad - oy);
      // буква намного больше кадра (пролёт сквозь камеру) — берётся только видимая часть с запасом на размытие
      const bx = Math.max(ox, -pad), by = Math.max(oy, -pad), bw = Math.min(ox + w, cw + pad) - bx, bh = Math.min(oy + h, ch + pad) - by;
      if (bw > 0 && bh > 0) {
        scratch ??= document.createElement('canvas');
        if (scratch.width < bw || scratch.height < bh) { scratch.width = Math.max(scratch.width, bw); scratch.height = Math.max(scratch.height, bh); }
        const s = context(scratch);
        s.setTransform(1, 0, 0, 1, 0, 0);
        s.clearRect(0, 0, bw, bh);
        paint(s, g, mul([1, 0, 0, 1, -bx, -by], m), true);
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.globalAlpha = alpha;
        if (blur >= 0.05) c.filter = `blur(${blur.toFixed(3)}px)`;
        c.drawImage(scratch, 0, 0, bw, bh, bx, by, bw, bh);
      }
    }
    c.restore();
  }
}
