/**
 * Шрифт как контуры: буквы, ширины и кернинг берутся из файла, а не у системы. Поэтому раскладка и форма букв одинаковы на Windows,
 * macOS и Linux, в превью и в экспорте — система не участвует ни в измерении, ни в хинтинге.
 */
import * as opentype from 'opentype.js';
import type { Font, Glyph } from 'opentype.js';
import { Variation } from './variation.js';
import { extractFace, FontError, readFaces, tableAt, type FaceInfo } from './sfnt.js';

/** Команда контура в кеглях (1 = кегль), y вверх. */
export type PathCmd = ['M' | 'L', number, number] | ['Q', number, number, number, number] | ['C', number, number, number, number, number, number] | ['Z'];
export interface GlyphShape { advance: number; path: PathCmd[]; /** Рамка контура в кеглях [x0, y0, x1, y1]; пустой знак — null. */ box: [number, number, number, number] | null }

export type FontOrigin = 'project' | 'bundled' | 'system';

/** Отпечаток содержимого (FNV-1a × 2): один и тот же файл — один id на любой машине. */
export function contentId(bytes: Uint8Array): string {
  let a = 2166136261, b = 0x9747b28c;
  for (let i = 0; i < bytes.length; i++) { a = Math.imul(a ^ bytes[i]!, 16777619); b = Math.imul(b ^ bytes[i]!, 0x5bd1e995) ^ (b >>> 13); }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

export class Face {
  readonly id: string;
  readonly info: FaceInfo;
  readonly origin: FontOrigin;
  readonly ascender: number;
  readonly descender: number;
  /** Высота прописных в кеглях: по ней считается оптический центр фрагмента. */
  readonly capHeight: number;
  #font: Font;
  #cache = new Map<number, Map<number, GlyphShape>>();
  #kern = new Map<number, number>();
  #variation: Variation | null = null;

  constructor(bytes: Uint8Array, index = 0, origin: FontOrigin = 'project') {
    const info = readFaces(bytes)[index];
    if (!info) throw new FontError(`в файле нет начертания № ${index}`);
    if (info.outlines !== 'glyf' && info.outlines !== 'cff') throw new FontError(info.outlines === 'cff2' ? 'контуры CFF2 не поддерживаются' : 'в шрифте нет контуров (растровый или цветной)');
    const one = extractFace(bytes, index);
    try {
      this.#font = opentype.parse(one.slice().buffer as ArrayBuffer);
    } catch (e) {
      throw new FontError(`шрифт не читается: ${e instanceof Error ? e.message : String(e)}`);
    }
    this.info = info;
    const gvar = info.wght && this.#font.variation ? tableAt(one, 'gvar') : null;
    if (gvar) this.#variation = new Variation(this.#font, one, gvar);
    this.origin = origin;
    this.id = `${contentId(bytes)}${index ? `-${index}` : ''}`;
    const upm = this.#font.unitsPerEm;
    this.ascender = this.#font.ascender / upm;
    this.descender = this.#font.descender / upm;
    const cap = this.#font.tables.os2?.sCapHeight;
    this.capHeight = cap ? cap / upm : this.shape(this.glyph('H'), info.weight).box?.[3] ?? 0.7;
  }

  has(ch: string): boolean { return this.#font.hasChar(ch); }
  /** Номер глифа; нет знака — 0 (.notdef, «пустой прямоугольник»). */
  glyph(ch: string): number { return this.#font.charToGlyph(ch).index; }
  /** Настоящая насыщенность для запрошенной: у вариативного — в пределах оси, у обычного — своя. */
  weightFor(w: number): number { const a = this.info.wght; return a ? Math.round(Math.max(a.min, Math.min(a.max, w))) : this.info.weight; }

  shape(gid: number, weight: number): GlyphShape {
    const w = this.weightFor(weight);
    let byW = this.#cache.get(w);
    if (!byW) {
      // анимация насыщенности перебирает сотни значений — держим последние
      if (this.#cache.size >= 48) this.#cache.delete(this.#cache.keys().next().value!);
      this.#cache.set(w, (byW = new Map()));
    }
    let s = byW.get(gid);
    if (!s) byW.set(gid, (s = this.#build(gid, w)));
    return s;
  }

  #glyphOf(gid: number): Glyph { return (this.#font as unknown as { glyphs: { get(i: number): Glyph } }).glyphs.get(gid); }

  #build(gid: number, w: number): GlyphShape {
    const upm = this.#font.unitsPerEm, base = this.#glyphOf(gid);
    const v = this.#variation?.shape(gid, { wght: w }), commands = v ? v.commands : base.path.commands, advance = v ? v.advance : base.advanceWidth ?? 0;
    const path: PathCmd[] = [], k = 1 / upm;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const see = (x: number, y: number) => { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; };
    for (const c of commands) {
      if (c.type === 'Z') { path.push(['Z']); continue; }
      const x = c.x! * k, y = c.y! * k;
      see(x, y);
      if (c.type === 'Q') { see(c.x1! * k, c.y1! * k); path.push(['Q', c.x1! * k, c.y1! * k, x, y]); }
      else if (c.type === 'C') { see(c.x1! * k, c.y1! * k); see(c.x2! * k, c.y2! * k); path.push(['C', c.x1! * k, c.y1! * k, c.x2! * k, c.y2! * k, x, y]); }
      else path.push([c.type, x, y]);
    }
    return { advance: advance * k, path, box: x1 >= x0 ? [x0, y0, x1, y1] : null };
  }

  kern(a: number, b: number): number {
    const key = a * 65536 + b;
    let v = this.#kern.get(key);
    if (v === undefined) {
      v = (this.#font.getKerningValue(this.#glyphOf(a), this.#glyphOf(b)) || 0) / this.#font.unitsPerEm;
      this.#kern.set(key, v);
    }
    return v;
  }
}

export interface FontMatch {
  face: Face;
  weight: number;
  /** У гарнитуры нет курсива — буквы наклоняются сами (12°). */
  fauxItalic: boolean;
  /** Гарнитуры нет: взята запасная. Рендер не молчит — имя уходит в TextFrame.missing. */
  missing: boolean;
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * Набор загруженных шрифтов. Порядок поиска гарнитуры: шрифты проекта → встроенные → системные; дальше — запасная.
 * Шрифты проекта первые, чтобы проект на другой машине выглядел так же, даже если там стоит другая версия шрифта.
 */
export class FontBook {
  #faces: Face[] = [];
  /** Растёт при добавлении — раскладки, посчитанные раньше, больше не годятся. */
  version = 0;

  constructor(readonly fallback: readonly string[] = ['Unbounded', 'Oswald', 'JetBrains Mono']) {}

  /** Добавить файл: все его начертания, контуры которых умеем читать. Тот же файл второй раз не добавляется. */
  add(bytes: Uint8Array, origin: FontOrigin = 'project'): Face[] {
    const out: Face[] = [];
    let last: unknown = null;
    const infos = readFaces(bytes);
    for (const f of infos) {
      try { out.push(new Face(bytes, f.index, origin)); } catch (e) { last = e; }
    }
    if (!out.length) throw last instanceof Error ? last : new FontError('в файле нет шрифтов');
    const fresh = out.filter((f) => !this.#faces.some((x) => x.id === f.id && x.origin === f.origin));
    if (fresh.length) { this.#faces.push(...fresh); this.version++; }
    return out;
  }

  get faces(): readonly Face[] { return this.#faces; }
  get families(): string[] { return [...new Set(this.#faces.map((f) => f.info.family))].sort((a, b) => a.localeCompare(b, 'ru')); }
  has(family: string): boolean { return this.#faces.some((f) => norm(f.info.family) === norm(family)); }

  #family(family: string): Face[] {
    const all = this.#faces.filter((f) => norm(f.info.family) === norm(family));
    for (const o of ['project', 'bundled', 'system'] as const) { const own = all.filter((f) => f.origin === o); if (own.length) return own; }
    return [];
  }

  /** Подобрать начертание по правилам CSS Fonts 4: курсив, потом насыщенность (вариативный шрифт накрывает диапазон). */
  resolve(family: string, weight: number, italic: boolean): FontMatch {
    let list = this.#family(family), missing = false;
    if (!list.length) {
      missing = true;
      for (const f of this.fallback) { list = this.#family(f); if (list.length) break; }
      if (!list.length) list = [...this.#faces];
      if (!list.length) throw new FontError('не загружено ни одного шрифта');
    }
    const styled = list.filter((f) => f.info.italic === italic), pool = styled.length ? styled : list;
    const cost = (f: Face): number => {
      const a = f.info.wght, w = f.info.weight;
      if (a) return weight >= a.min && weight <= a.max ? -1 : Math.min(Math.abs(weight - a.min), Math.abs(weight - a.max));
      const d = Math.abs(w - weight);
      // CSS: 400…500 ищут сначала внутри, тоньше 400 — сначала тоньше, жирнее 500 — сначала жирнее
      const good = weight >= 400 && weight <= 500 ? w >= weight && w <= 500 : weight < 400 ? w <= weight : w >= weight;
      return good ? d : d + 1000;
    };
    const face = pool.reduce((x, y) => (cost(y) < cost(x) ? y : x));
    return { face, weight: face.weightFor(weight), fauxItalic: italic && !face.info.italic, missing };
  }

  /** Знака нет в выбранном шрифте — первый, где он есть: запасные, затем любые. null — нигде. */
  fallbackFor(ch: string, weight: number, italic: boolean): FontMatch | null {
    for (const fam of [...this.fallback, ...this.families]) {
      const list = this.#family(fam);
      if (!list.some((f) => f.has(ch))) continue;
      const m = this.resolve(fam, weight, italic);
      if (m.face.has(ch)) return { ...m, missing: false };
    }
    return null;
  }
}
