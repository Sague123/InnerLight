/**
 * Контуры и ширина глифа вариативного TrueType-шрифта при заданных осях: свой разбор таблицы gvar.
 *
 * opentype.js 2.0.2 разбирает её с ошибками, заметными на кириллице: составной глиф без своей дельты остаётся в исходной
 * насыщенности (тонкая «О» в жирном слове), а если серия дельт X переходит в дельты Y, глиф рассыпается («ь» в Unbounded, «Г» в
 * JetBrains Mono). Из библиотеки берутся точки исходного контура, нормализация осей (avar) и ширины (HVAR).
 */
import type { Font, Glyph, PathCommand } from 'opentype.js';

export interface Pt { x: number; y: number; onCurve: boolean; lastPointOfContour: boolean }
interface Component { glyphIndex: number; xScale: number; scale01: number; scale10: number; yScale: number; dx: number; dy: number; matchedPoints?: [number, number] }
type TtGlyph = Glyph & { index: number; points?: Pt[]; isComposite?: boolean; components?: Component[]; advanceWidth?: number };
interface Process {
  getNormalizedCoords(coords: Record<string, number>): number[];
  getVariableAdjustment(gid: number, table: 'hvar', what: 'advanceWidth', coords: Record<string, number>): number;
}
type Coords = Record<string, number>;
interface Tuple { peak: number[]; start: number[] | null; end: number[] | null; /** null — дельты для всех точек. */ points: number[] | null; dx: number[]; dy: number[] }

export class Variation {
  readonly #font: Font;
  readonly #p: Process;
  readonly #gvar: Gvar;
  /** Исходные ширины: библиотека правит glyph.advanceWidth на месте. */
  readonly #adv = new Map<number, number>();
  constructor(font: Font, bytes: Uint8Array, gvar: { offset: number; length: number }) {
    this.#font = font;
    this.#p = (font.variation as unknown as { process: Process }).process;
    this.#gvar = new Gvar(new DataView(bytes.buffer, bytes.byteOffset + gvar.offset, gvar.length));
  }

  #glyph(gid: number): TtGlyph {
    const g = (this.#font as unknown as { glyphs: { get(i: number): TtGlyph } }).glyphs.get(gid);
    void g.path; // разбор ленивый: точки и компоненты появляются после обращения к контуру
    if (!this.#adv.has(gid)) this.#adv.set(gid, g.advanceWidth ?? 0);
    return g;
  }

  /** Сдвиги точек; за точками идут 4 фантомные: начало, конец ширины и две вертикальные. contours = false — точки независимы (компоненты). */
  #deltas(gid: number, pts: readonly Pt[], at: readonly number[], contours: boolean): { x: Float64Array; y: Float64Array } {
    const n = pts.length + 4, x = new Float64Array(n), y = new Float64Array(n);
    for (const t of this.#gvar.tuples(gid, n)) {
      const k = factor(t, at);
      if (!k) continue;
      if (!t.points) { for (let i = 0; i < n; i++) { x[i]! += t.dx[i]! * k; y[i]! += t.dy[i]! * k; } continue; }
      const px = new Float64Array(n), py = new Float64Array(n), set = new Uint8Array(n);
      t.points.forEach((p, i) => { if (p < n) { px[p] = t.dx[i]!; py[p] = t.dy[i]!; set[p] = 1; } });
      if (contours) infer(pts, px, py, set);
      for (let i = 0; i < n; i++) { x[i]! += px[i]! * k; y[i]! += py[i]! * k; }
    }
    return { x, y };
  }

  #points(gid: number, at: readonly number[], depth: number): { points: Pt[]; advance: number } {
    const g = this.#glyph(gid), parts = g.isComposite ? g.components : undefined;
    const src: readonly Pt[] = parts ? parts.map((c) => ({ x: c.dx, y: c.dy, onCurve: true, lastPointOfContour: true })) : g.points ?? [];
    const d = this.#deltas(gid, src, at, !parts), n = src.length;
    const moved = src.map((p, i) => ({ ...p, x: p.x + d.x[i]!, y: p.y + d.y[i]! })), advance = this.#adv.get(gid)! + d.x[n + 1]! - d.x[n]!;
    if (!parts) return { points: moved, advance };
    const out: Pt[] = [];
    if (depth < 8) parts.forEach((c, i) => {
      const own = this.#points(c.glyphIndex, at, depth + 1).points.map((p) => ({ ...p, x: c.xScale * p.x + c.scale10 * p.y, y: c.scale01 * p.x + c.yScale * p.y }));
      let { x: dx, y: dy } = moved[i]!;
      const m = c.matchedPoints, a = m && out[m[0]], b = m && own[m[1]];
      if (a && b) { dx = a.x - b.x; dy = a.y - b.y; }
      for (const p of own) out.push({ ...p, x: p.x + dx, y: p.y + dy });
    });
    return { points: out, advance };
  }

  shape(gid: number, coords: Coords): { commands: PathCommand[]; advance: number } {
    const r = this.#points(gid, this.#p.getNormalizedCoords(coords), 0);
    const advance = this.#font.tables.hvar ? Math.round(this.#adv.get(gid)! + this.#p.getVariableAdjustment(gid, 'hvar', 'advanceWidth', coords)) : r.advance;
    return { commands: outline(r.points), advance };
  }
}

/** Вес набора дельт в точке пространства осей. */
function factor(t: Tuple, at: readonly number[]): number {
  let k = 1;
  for (let a = 0; a < t.peak.length; a++) {
    const p = t.peak[a]!, v = at[a] ?? 0;
    if (p === 0 || v === p) continue;
    const s = t.start ? t.start[a]! : Math.min(0, p), e = t.end ? t.end[a]! : Math.max(0, p);
    if (t.start && (s > p || p > e || (s < 0 && e > 0))) continue;
    if (v <= s || v >= e) return 0;
    k *= v < p ? (v - s) / (p - s) : (e - v) / (e - p);
  }
  return k;
}

/** Дельты незатронутых точек контура — по соседним затронутым (IUP из спецификации gvar), всегда от исходных координат. */
function infer(pts: readonly Pt[], dx: Float64Array, dy: Float64Array, set: Uint8Array) {
  for (let from = 0, i = 0; i < pts.length; i++) {
    if (!pts[i]!.lastPointOfContour) continue;
    const a = from, n = i - from + 1, refs: number[] = [];
    from = i + 1;
    for (let j = 0; j < n; j++) if (set[a + j]) refs.push(j);
    if (!refs.length || refs.length === n) continue;
    refs.forEach((r, q) => {
      const s = refs[(q + 1) % refs.length]!;
      for (let j = (r + 1) % n; j !== s; j = (j + 1) % n) {
        dx[a + j] = between(pts[a + j]!.x, pts[a + r]!.x, pts[a + s]!.x, dx[a + r]!, dx[a + s]!);
        dy[a + j] = between(pts[a + j]!.y, pts[a + r]!.y, pts[a + s]!.y, dy[a + r]!, dy[a + s]!);
      }
    });
  }
}
function between(v: number, a: number, b: number, da: number, db: number): number {
  if (a === b) return da === db ? da : 0;
  if (a > b) [a, b, da, db] = [b, a, db, da];
  return v <= a ? da : v >= b ? db : da + ((db - da) * (v - a)) / (b - a);
}

/** Чтение таблицы gvar. */
class Gvar {
  readonly #d: DataView;
  readonly #axes: number;
  readonly #shared: number[][] = [];
  readonly #count: number;
  #cache = new Map<number, Tuple[]>();
  constructor(d: DataView) {
    this.#d = d;
    this.#axes = d.getUint16(4);
    this.#count = d.getUint16(12);
    const n = d.getUint16(6), at = d.getUint32(8);
    for (let i = 0; i < n; i++) this.#shared.push(this.#coords(at + i * this.#axes * 2));
  }
  #coords(at: number): number[] { return Array.from({ length: this.#axes }, (_, i) => this.#d.getInt16(at + i * 2) / 16384); }

  /** Наборы дельт глифа. points — число точек с фантомными. */
  tuples(gid: number, points: number): Tuple[] {
    let r = this.#cache.get(gid);
    if (!r) this.#cache.set(gid, (r = this.#read(gid, points)));
    return r;
  }

  #read(gid: number, points: number): Tuple[] {
    const d = this.#d, long = d.getUint16(14) & 1, base = d.getUint32(16);
    if (gid >= this.#count) return [];
    const off = (i: number) => (long ? d.getUint32(20 + i * 4) : d.getUint16(20 + i * 2) * 2), start = base + off(gid);
    if (off(gid + 1) === off(gid)) return [];
    const head = d.getUint16(start), size = this.#axes * 2, out: Tuple[] = [];
    let h = start + 4, at = start + d.getUint16(start + 2), shared: number[] | null = null;
    if (head & 0x8000) { const p = this.#points(at); shared = p.points; at = p.at; }
    for (let i = 0; i < (head & 0x0fff); i++) {
      const length = d.getUint16(h), idx = d.getUint16(h + 2);
      h += 4;
      let peak = this.#shared[idx & 0x0fff], s: number[] | null = null, e: number[] | null = null;
      if (idx & 0x8000) { peak = this.#coords(h); h += size; }
      if (idx & 0x4000) { s = this.#coords(h); e = this.#coords(h + size); h += size * 2; }
      let p = at, use = shared;
      if (idx & 0x2000) { const own = this.#points(p); use = own.points; p = own.at; }
      const n = use ? use.length : points, all = this.#runs(p, n * 2); // X и Y — одним потоком: серия может переходить границу
      out.push({ peak: peak!, start: s, end: e, points: use, dx: all.slice(0, n), dy: all.slice(n) });
      at += length;
    }
    return out;
  }

  /** Номера точек; пустой список в файле значит «все точки» — null. */
  #points(at: number): { points: number[] | null; at: number } {
    const d = this.#d;
    let n = d.getUint8(at++);
    if (n & 0x80) n = ((n & 0x7f) << 8) | d.getUint8(at++);
    if (!n) return { points: null, at };
    const points: number[] = [];
    for (let last = 0; points.length < n;) {
      const c = d.getUint8(at++), words = c & 0x80;
      for (let i = 0; i <= (c & 0x7f) && points.length < n; i++) { last += words ? d.getUint16(at) : d.getUint8(at); at += words ? 2 : 1; points.push(last); }
    }
    return { points, at };
  }

  #runs(at: number, n: number): number[] {
    const d = this.#d, out: number[] = [];
    while (out.length < n) {
      const c = d.getUint8(at++), zero = c & 0x80, words = c & 0x40;
      for (let i = 0; i <= (c & 0x3f) && out.length < n; i++) {
        if (zero) out.push(0);
        else if (words) { out.push(d.getInt16(at)); at += 2; }
        else out.push(d.getInt8(at++));
      }
    }
    return out;
  }
}

/** Точки TrueType → команды: между двумя соседними управляющими точками стоит подразумеваемая точка кривой. */
export function outline(points: readonly Pt[]): PathCommand[] {
  const out: PathCommand[] = [];
  let from = 0;
  for (let i = 0; i < points.length; i++) {
    if (!points[i]!.lastPointOfContour) continue;
    const c = points.slice(from, i + 1), n = c.length;
    from = i + 1;
    if (n < 2) continue;
    const first = c.findIndex((p) => p.onCurve), mid = (a: Pt, b: Pt) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const start = first >= 0 ? c[first]! : mid(c[n - 1]!, c[0]!), base = first >= 0 ? first + 1 : 0, count = first >= 0 ? n - 1 : n;
    out.push({ type: 'M', x: start.x, y: start.y });
    for (let k = 0; k < count; k++) {
      const p = c[(base + k) % n]!;
      if (p.onCurve) { out.push({ type: 'L', x: p.x, y: p.y }); continue; }
      const next = k + 1 < count ? c[(base + k + 1) % n]! : null, to = next ? (next.onCurve ? next : mid(p, next)) : start;
      out.push({ type: 'Q', x1: p.x, y1: p.y, x: to.x, y: to.y });
      if (next?.onCurve) k++;
    }
    out.push({ type: 'Z' });
  }
  return out;
}
