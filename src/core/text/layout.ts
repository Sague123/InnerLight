/**
 * Раскладка текста: строка + стиль → место каждой буквы в пикселях композиции. Чистая функция, без DOM.
 * Координаты: x вправо, y ВНИЗ, ноль — точка привязки слоя (та, что стоит в «Позиции»).
 *
 * Как у нынешнего 3D-текста (glyphs.ts, text.ts): строка — кегль × интерлиньяж, середина em-квадрата — на середине строки,
 * трекинг — в долях кегля, привязка по выравниванию (влево — левый край, вправо — правый). Добавлено: перенос, подгонка, регистр, акценты.
 */
import { DEFAULT_FONT } from './bundled.js';
import type { Face, FontBook, FontMatch } from './font.js';

export interface TextStyle {
  text: string;
  font: string;
  weight: number;
  italic: boolean;
  size: number;
  tracking: number;
  leading: number;
  align: 'left' | 'center' | 'right' | 'justify';
  valign: 'top' | 'middle' | 'bottom';
  wrap: 'none' | 'word' | 'char';
  boxWidth: number;
  fit: 'none' | 'block' | 'line';
  /** Предел кегля при подгонке, px; 0 — нет. */
  maxSize: number;
  letterCase: 'none' | 'upper' | 'lower';
  kerning: boolean;
}

export interface Placed {
  ch: string;
  face: Face;
  weight: number;
  gid: number;
  fauxItalic: boolean;
  /** Начало глифа на базовой линии. */
  x: number;
  y: number;
  /** Кегль этой буквы (после подгонки). */
  size: number;
  /** Ширина (без трекинга). */
  advance: number;
  /** Номера: буквы без пробелов, слова, строки. */
  letter: number;
  word: number;
  line: number;
  accent: boolean;
}
export interface LineBox { x0: number; x1: number; y0: number; y1: number; baseline: number; size: number; cap: number }
export interface TextLayout {
  glyphs: Placed[];
  lines: LineBox[];
  words: number;
  /** Рамка блока (по строкам и ширинам, не по чернилам). */
  box: { x0: number; y0: number; x1: number; y1: number };
  /** Чего не хватило: гарнитура или отдельные знаки. Пусто — всё своё. */
  missing: string[];
}

const str = (x: unknown, d: string) => (typeof x === 'string' ? x : d);
const num = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d);

/** Посчитанные параметры слоя (LayerFrame.params) → стиль. */
export function textStyle(p: Record<string, unknown>): TextStyle {
  return {
    text: str(p.text, ''), font: str(p.font, DEFAULT_FONT), weight: Math.max(1, Math.min(1000, num(p.weight, 800))), italic: p.italic === true,
    size: Math.max(0.01, num(p.size, 160)), tracking: num(p.tracking, 0), leading: Math.max(0.01, num(p.leading, 1.2)),
    align: str(p.align, 'center') as TextStyle['align'], valign: str(p.valign, 'middle') as TextStyle['valign'], wrap: str(p.wrap, 'none') as TextStyle['wrap'],
    boxWidth: Math.max(1, num(p.boxWidth, 1400)), fit: str(p.fit, 'none') as TextStyle['fit'], maxSize: Math.max(0, num(p.maxSize, 0)), letterCase: str(p.letterCase, 'none') as TextStyle['letterCase'],
    kerning: p.kerning !== false,
  };
}

interface Cluster { ch: string; accent: boolean; space: boolean; /** После этого знака строку можно перенести. */ breakAfter: boolean }

/** Текст → абзацы из букв. Буква — знак вместе с надстрочными (й из «и + ◌̆» собирается в один знак). */
export function clusters(text: string, letterCase: TextStyle['letterCase'] = 'none'): Cluster[][] {
  let s = text.normalize('NFC').replace(/\r\n?/g, '\n').replace(/\t/g, ' ');
  if (letterCase === 'upper') s = s.toLocaleUpperCase('ru'); else if (letterCase === 'lower') s = s.toLocaleLowerCase('ru');
  return s.split('\n').map((para) => {
    const cs = Array.from(para);
    // *слово* — акцент; одинокая звёздочка остаётся знаком
    const mark = new Array<boolean>(cs.length).fill(false), drop = new Set<number>();
    let open = -1;
    cs.forEach((c, i) => {
      if (c === '\\' && cs[i + 1] === '*') { drop.add(i); return; }
      if (c !== '*' || cs[i - 1] === '\\') return;
      if (open < 0) { open = i; return; }
      if (i > open + 1) { drop.add(open); drop.add(i); for (let k = open + 1; k < i; k++) mark[k] = true; }
      open = -1;
    });
    const out: Cluster[] = [];
    cs.forEach((c, i) => {
      if (drop.has(i)) return;
      const last = out[out.length - 1];
      if (last && !last.space && /^[\p{M}\u200d\ufe0f]$/u.test(c)) { last.ch += c; return; }
      out.push({ ch: c, accent: mark[i]!, space: /^[ \u2002-\u200a\u3000\u00a0\u202f]$/.test(c), breakAfter: /^[ \u2002-\u200a\u3000\-–—]$/.test(c) });
    });
    return out;
  });
}

interface Glyph1 { c: Cluster; m: FontMatch; gid: number; adv: number; marks: number[] }

/** Раскладки одинаковых стилей не считаются повторно: меняются они реже, чем кадры. */
const caches = new WeakMap<FontBook, { version: number; map: Map<string, TextLayout> }>();

export function layoutText(style: TextStyle, book: FontBook): TextLayout {
  let c = caches.get(book);
  if (!c || c.version !== book.version) caches.set(book, (c = { version: book.version, map: new Map() }));
  const key = JSON.stringify(style), hit = c.map.get(key);
  if (hit) return hit;
  const r = build(style, book);
  if (c.map.size >= 128) c.map.delete(c.map.keys().next().value!);
  c.map.set(key, r);
  return r;
}

function build(s: TextStyle, book: FontBook): TextLayout {
  const main = book.resolve(s.font, s.weight, s.italic);
  const missing = new Set<string>();
  if (main.missing) missing.add(s.font);
  const shape = (c: Cluster): Glyph1 => {
    const [base, ...rest] = Array.from(c.ch);
    let m = main;
    if (!c.space && !main.face.has(base!)) {
      const fb = book.fallbackFor(base!, s.weight, s.italic);
      if (fb) m = fb; else missing.add(base!);
    }
    // экзотические пробелы часто не нарисованы в шрифте — берём обычный
    const gid = m.face.glyph(c.space && !m.face.has(base!) ? ' ' : base!);
    return { c, m, gid, adv: m.face.shape(gid, m.weight).advance, marks: rest.filter((x) => /^\p{M}$/u.test(x) && m.face.has(x)).map((x) => m.face.glyph(x)) };
  };
  const kernOf = (a: Glyph1 | undefined, b: Glyph1) => (s.kerning && a && a.m.face === b.m.face ? a.m.face.kern(a.gid, b.gid) : 0);
  /** Ширина отрезка в кеглях: без пробелов в конце и без трекинга после последней буквы. */
  const measure = (g: Glyph1[]): { xs: number[]; width: number } => {
    const xs: number[] = [];
    let x = 0, width = 0;
    g.forEach((q, i) => {
      x += kernOf(g[i - 1], q);
      xs.push(x);
      x += q.adv;
      if (!q.c.space) width = x;
      x += s.tracking;
    });
    return { xs, width };
  };

  // ─── строки ───
  const maxEm = s.wrap === 'none' ? Infinity : s.boxWidth / s.size;
  const rows: { g: Glyph1[]; last: boolean }[] = [];
  for (const para of clusters(s.text, s.letterCase)) {
    const g = para.map(shape);
    let row: Glyph1[] = [];
    const flush = (last = false) => { while (row.length && row[row.length - 1]!.c.space) row.pop(); rows.push({ g: row, last }); row = []; };
    const push = (piece: Glyph1[]) => {
      if (measure([...row, ...piece]).width <= maxEm + 1e-9) { row.push(...piece); return; }
      if (row.some((q) => !q.c.space)) flush(); else row = [];
      if (measure(piece).width <= maxEm + 1e-9) { row = piece.slice(); return; }
      // слово длиннее блока — по буквам, хотя бы одна в строке
      for (const q of piece) { if (row.length && !q.c.space && measure([...row, q]).width > maxEm + 1e-9) flush(); row.push(q); }
    };
    if (s.wrap === 'none') row = g;
    else if (s.wrap === 'char') for (const q of g) push([q]);
    else {
      let piece: Glyph1[] = [];
      g.forEach((q, i) => { piece.push(q); if (q.c.breakAfter && !g[i + 1]?.c.space) { push(piece); piece = []; } });
      if (piece.length) push(piece);
    }
    // пробелы в начале абзаца человек поставил сам — остаются; в начале перенесённой строки их нет (см. push)
    flush(true);
  }

  // ─── размеры ───
  const ms = rows.map((r) => measure(r.g));
  const widest = Math.max(1e-6, ...ms.map((m) => m.width));
  const ks = ms.map((m) => (s.fit === 'line' ? (m.width > 1e-6 ? s.boxWidth / (m.width * s.size) : 1) : s.fit === 'block' ? s.boxWidth / (widest * s.size) : 1))
    .map((k) => (s.fit !== 'none' && s.maxSize > 0 ? Math.min(k, s.maxSize / s.size) : k));
  const sizes = ks.map((k) => k * s.size), heights = sizes.map((z) => z * s.leading), total = heights.reduce((a, h) => a + h, 0);
  const blockW = s.wrap !== 'none' || s.fit !== 'none' || s.align === 'justify' ? s.boxWidth : widest * s.size;
  const left = s.align === 'right' ? -blockW : s.align === 'center' || s.align === 'justify' ? -blockW / 2 : 0;
  const top = s.valign === 'top' ? 0 : s.valign === 'bottom' ? -total : -total / 2;

  const glyphs: Placed[] = [], lines: LineBox[] = [];
  let y = top, letter = 0, word = -1;
  rows.forEach((row, li) => {
    const { xs, width } = ms[li]!, z = sizes[li]!, w = width * z;
    const spaces = row.g.filter((q) => q.c.space).length;
    const gap = s.align === 'justify' && !row.last && spaces ? (blockW - w) / spaces : 0;
    const x0 = left + (s.align === 'center' ? (blockW - w) / 2 : s.align === 'right' ? blockW - w : 0);
    const mid = (main.face.ascender + main.face.descender) / 2, baseline = y + heights[li]! / 2 + mid * z;
    lines.push({ x0, x1: x0 + (gap ? blockW : w), y0: y, y1: y + heights[li]!, baseline, size: z, cap: main.face.capHeight * z });
    let extra = 0, inWord = false;
    row.g.forEach((q, i) => {
      if (q.c.space) { inWord = false; extra += gap; return; }
      if (!inWord) { word++; inWord = true; }
      const at = { ch: q.c.ch, face: q.m.face, weight: q.m.weight, fauxItalic: q.m.fauxItalic, x: x0 + xs[i]! * z + extra, y: baseline, size: z, letter, word, line: li, accent: q.c.accent };
      glyphs.push({ ...at, gid: q.gid, advance: q.adv * z });
      // надстрочный знак без готовой буквы: рисуется следом, тем же фрагментом
      for (const mk of q.marks) glyphs.push({ ...at, ch: '', gid: mk, x: at.x + (q.m.face.shape(mk, q.m.weight).advance > 0 ? 0 : q.adv * z), advance: 0 });
      letter++;
    });
    y += heights[li]!;
  });
  return { glyphs, lines, words: word + 1, box: { x0: left, y0: top, x1: left + blockW, y1: top + total }, missing: [...missing] };
}
