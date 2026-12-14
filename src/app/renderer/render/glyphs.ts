import * as THREE from 'three';
import opentype, { type Font, type Glyph } from 'opentype.js';
import unbLatin from '@fontsource/unbounded/files/unbounded-latin-800-normal.woff?url';
import unbLatinExt from '@fontsource/unbounded/files/unbounded-latin-ext-800-normal.woff?url';
import unbCyr from '@fontsource/unbounded/files/unbounded-cyrillic-800-normal.woff?url';
import unbCyrExt from '@fontsource/unbounded/files/unbounded-cyrillic-ext-800-normal.woff?url';
import intLatin from '@fontsource/inter/files/inter-latin-800-normal.woff?url';
import intLatinExt from '@fontsource/inter/files/inter-latin-ext-800-normal.woff?url';
import intCyr from '@fontsource/inter/files/inter-cyrillic-800-normal.woff?url';
import intCyrExt from '@fontsource/inter/files/inter-cyrillic-ext-800-normal.woff?url';

/**
 * Объёмный текст: контуры букв из файлов шрифтов (те же, что в атласе) → выдавленная геометрия с фаской.
 * Раскладка — как у плоского текста (кегль 1 = 1 единица мира, строка 1.2, трекинг в долях кегля),
 * чтобы «Появление» по буквам, словам и строкам работало одинаково.
 */

const FILES: Record<string, string[]> = {
  Unbounded: [unbLatin, unbLatinExt, unbCyr, unbCyrExt],
  Inter: [intLatin, intLatinExt, intCyr, intCyrExt],
};

interface Family { fonts: Font[] }
const families = new Map<string, Family | null>();
const loading = new Map<string, Promise<void>>();

/** Загрузить шрифт для объёма (у неизвестных — Inter). Готово — когда промис выполнен. */
export function loadGlyphFont(name: string): Promise<void> {
  const key = FILES[name] ? name : 'Inter';
  if (families.has(key)) return Promise.resolve();
  const p = loading.get(key);
  if (p) return p;
  const job = (async () => {
    try {
      const fonts = await Promise.all(FILES[key]!.map(async (u) => opentype.parse(await bytesOf(u))));
      families.set(key, { fonts });
    } catch (e) {
      console.warn('шрифт для объёма не загрузился:', e);
      families.set(key, null);
    }
  })();
  loading.set(key, job);
  return job;
}

/** Мелкие файлы Vite встраивает как data: URL — их читаем сами (fetch data: запрещён политикой окна). */
async function bytesOf(url: string): Promise<ArrayBuffer> {
  if (url.startsWith('data:')) {
    const b64 = url.slice(url.indexOf(',') + 1);
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  }
  return (await fetch(url)).arrayBuffer();
}

/** Загрузка уже была (удачно или нет) — повторно не пробуем. */
export const glyphFontTried = (name: string) => families.has(FILES[name] ? name : 'Inter');
export const glyphFontReady = (name: string) => families.get(FILES[name] ? name : 'Inter') ?? null;

/** Контур глифа в координатах текста (em, y вверх). */
function pathOf(g: Glyph, x: number, baseline: number): THREE.ShapePath {
  const sp = new THREE.ShapePath();
  for (const c of g.getPath(x, baseline, 1).commands) {
    switch (c.type) {
      case 'M': sp.moveTo(c.x!, -c.y!); break;
      case 'L': sp.lineTo(c.x!, -c.y!); break;
      case 'Q': sp.quadraticCurveTo(c.x1!, -c.y1!, c.x!, -c.y!); break;
      case 'C': sp.bezierCurveTo(c.x1!, -c.y1!, c.x2!, -c.y2!, c.x!, -c.y!); break;
    }
  }
  return sp;
}

export interface Unit3D { geometry: THREE.ExtrudeGeometry; cx: number; cy: number }
export interface Text3D { units: Unit3D[]; anchorX: number; anchorY: number }

const geoCache = new Map<string, Text3D>();

/**
 * Геометрия объёмного текста по фрагментам. depth и bevel — в долях кегля.
 * Группы материалов: 0 — лицо и тыл, 1 — борта и фаска.
 */
export function buildText3D(text: string, font: string, tracking: number, align: 'left' | 'center' | 'right', range: 'letter' | 'word' | 'line' | 'all', depth: number, bevel: number, shape: string): Text3D | null {
  const fam = glyphFontReady(font);
  if (!fam) return null;
  const key = JSON.stringify([text, font, tracking, align, range, depth, bevel, shape]);
  const hit = geoCache.get(key);
  if (hit) return hit;
  const lineH = 1.2;
  const lines = (text || ' ').split('\n');
  const glyph = (ch: string) => { const f = fam.fonts.find((x) => x.hasChar(ch)) ?? fam.fonts[0]!; return { f, g: f.charToGlyph(ch) }; };
  // x-позиции символов как у атласа: накопленная ширина + трекинг
  const xs = lines.map((ln) => {
    const out = [0];
    let x = 0;
    for (let i = 0; i < ln.length; i++) {
      const a = glyph(ln[i]!);
      x += (a.g.advanceWidth ?? 0) / a.f.unitsPerEm;
      if (i + 1 < ln.length) { const b = glyph(ln[i + 1]!); if (b.f === a.f) x += a.f.getKerningValue(a.g, b.g) / a.f.unitsPerEm; }
      out.push(x + tracking * (i + 1));
    }
    return out;
  });
  const widths = xs.map((x, i) => Math.max(0.01, x[x.length - 1]! - (lines[i]!.length ? tracking : 0)));
  const maxW = Math.max(...widths);
  const lineX = (i: number) => (align === 'left' ? 0 : align === 'right' ? maxW - widths[i]! : (maxW - widths[i]!) / 2);
  const f0 = fam.fonts[0]!;
  // базовая линия: середина строки (как textBaseline = middle) + половина «высоты» шрифта
  const mid = (f0.ascender + f0.descender) / 2 / f0.unitsPerEm;
  const spans: { li: number; a: number; b: number }[] = [];
  lines.forEach((ln, li) => {
    if (range === 'letter') { for (let i = 0; i < ln.length; i++) if (ln[i] !== ' ') spans.push({ li, a: i, b: i + 1 }); }
    else if (range === 'word') { const re = /\S+/g; let m; while ((m = re.exec(ln))) spans.push({ li, a: m.index, b: m.index + m[0].length }); }
    else spans.push({ li, a: 0, b: ln.length });
  });
  const blocks = range === 'all' || !spans.length ? lines.map((ln, li) => ({ li, a: 0, b: ln.length, all: true })) : spans.map((s) => ({ ...s, all: false }));
  const bevelOn = shape !== 'none' && bevel > 0;
  const opts: THREE.ExtrudeGeometryOptions = {
    depth: Math.max(0.0001, depth), curveSegments: 6,
    bevelEnabled: bevelOn, bevelThickness: bevel, bevelSize: bevel * 0.8, bevelOffset: 0, bevelSegments: shape === 'chamfer' ? 1 : 4,
  };
  const build = (items: { li: number; a: number; b: number }[]): THREE.ExtrudeGeometry => {
    const shapes: THREE.Shape[] = [];
    for (const it of items) {
      const ln = lines[it.li]!;
      const base = (it.li + 0.5) * lineH + mid; // y вниз, em: середина em-квадрата — на середине строки
      for (let i = it.a; i < it.b; i++) if (ln[i] !== ' ') shapes.push(...pathOf(glyph(ln[i]!).g, lineX(it.li) + xs[it.li]![i]!, base).toShapes());
    }
    return new THREE.ExtrudeGeometry(shapes, opts);
  };
  const units: Unit3D[] = [];
  if (range === 'all' || !spans.length) {
    const geometry = build(blocks);
    units.push(center(geometry, maxW / 2, (lineH * lines.length) / 2, depth));
  } else {
    for (const bl of blocks) {
      const lx = lineX(bl.li);
      const x0 = lx + xs[bl.li]![bl.a]!, x1 = lx + xs[bl.li]![bl.b]! - (bl.b === lines[bl.li]!.length ? 0 : tracking);
      units.push(center(build([bl]), (x0 + x1) / 2, lineH * (bl.li + 0.5), depth));
    }
  }
  const anchorX = align === 'left' ? 0 : align === 'right' ? maxW : maxW / 2;
  const out = { units, anchorX, anchorY: (lineH * lines.length) / 2 };
  if (geoCache.size > 64) { for (const t of geoCache.values()) for (const u of t.units) u.geometry.dispose(); geoCache.clear(); }
  geoCache.set(key, out);
  return out;
}

/** Сдвинуть геометрию фрагмента так, чтобы его центр (cx, cy в координатах текста, y вниз) был в нуле, а толщина — по центру. */
function center(geometry: THREE.ExtrudeGeometry, cx: number, cy: number, depth: number): Unit3D {
  geometry.translate(-cx, cy, -depth / 2);
  return { geometry, cx, cy };
}
