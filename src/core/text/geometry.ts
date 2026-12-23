/** Замеры кадра текста: рамка, отпечаток геометрии. По отпечатку сверяются Node ↔ Chromium, превью ↔ экспорт, разные ОС. */
import { apply, mul, type GlyphDraw, type Mat, type TextFrame } from './animate.js';

/** Слой → пиксели кадра W×H (y вниз). view — пикселей картинки на пиксель композиции (превью меньше единицы). */
export function layerMatrix(f: TextFrame, W: number, H: number, view = 1): Mat {
  const p = f.place, r = (-p.rotation * Math.PI) / 180, s = p.scale * view, c = Math.cos(r) * s, n = Math.sin(r) * s;
  return [c, n, -n, c, (W / 2 + p.x) * view, (H / 2 - p.y) * view];
}

/** Рамка чернил глифа под матрицей (по опорным точкам контура — не меньше настоящей). */
export function glyphBox(g: GlyphDraw, m: Mat): [number, number, number, number] | null {
  const b = g.face.shape(g.gid, g.weight).box;
  if (!b) return null;
  const pad = g.stroke ? g.stroke.width * (g.stroke.align === 'outside' ? 1 : 0.5) * (g.stroke.join === 'miter' ? 4 : 1) : 0;
  const k = mul(m, g.m);
  const pts = [[b[0] - pad, b[1] - pad], [b[2] + pad, b[1] - pad], [b[0] - pad, b[3] + pad], [b[2] + pad, b[3] + pad]].map(([x, y]) => apply(k, x!, y!));
  return [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
}

/** Рамка всего текста в пикселях кадра; null — не видно. */
export const frameBox = (f: TextFrame, W: number, H: number, view = 1) => textBox(f, layerMatrix(f, W, H, view));
/** Рамка всего текста под матрицей слоя. blur — вместе с размытием (3σ). */
export function textBox(f: TextFrame, m: Mat, blur = false): [number, number, number, number] | null {
  const k = Math.hypot(m[0], m[1]);
  let out: [number, number, number, number] | null = null;
  for (const g of f.glyphs) {
    const b = glyphBox(g, m), pad = blur ? g.blur * k * 3 : 0;
    if (b && pad) { b[0] -= pad; b[1] -= pad; b[2] += pad; b[3] += pad; }
    if (b) out = out ? [Math.min(out[0], b[0]), Math.min(out[1], b[1]), Math.max(out[2], b[2]), Math.max(out[3], b[3])] : b;
  }
  return out;
}

/** Кадр как строка чисел с шагом 0.001 px: одинакова там, где одинакова картинка. */
export function geometryText(f: TextFrame): string {
  const q = (x: number) => { const r = Math.round(x * 1000) / 1000; return Object.is(r, -0) ? 0 : r; };
  return JSON.stringify([
    Object.values(f.place).map(q),
    f.glyphs.map((g) => [
      g.face.id, g.gid, g.weight, g.m.map(q), g.fill ? [g.fill.color, q(g.fill.alpha)] : 0, g.stroke ? [g.stroke.color, q(g.stroke.alpha), q(g.stroke.width), g.stroke.align, g.stroke.join] : 0,
      q(g.opacity), q(g.blur), g.clips.map((c) => [c.rect.map(q), c.m.map(q)]),
      // и сам контур: ширина и число команд отличат «другую версию шрифта с тем же именем»
      q(g.face.shape(g.gid, g.weight).advance), g.face.shape(g.gid, g.weight).path.length,
    ]),
  ]);
}
export function geometryHash(f: TextFrame): string {
  const s = geometryText(f);
  let a = 2166136261, b = 5381;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 16777619); b = (Math.imul(b, 33) ^ c) | 0; }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}
