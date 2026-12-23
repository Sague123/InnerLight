/**
 * Аниматоры: раскладка + посчитанные параметры + моменты событий → кадр текста (TextFrame) — готовые матрицы, цвета и маски.
 * Чистая функция: один и тот же вход даёт один и тот же кадр. Рендеру остаётся залить контуры.
 *
 * Аниматоры складываются сверху вниз по стеку: первый двигает буквы внутри, следующий — уже сдвинутое, вокруг мест из раскладки.
 */
import { lerpValue, noise1 } from '../evaluate.js';
import type { TextClock } from './clock.js';
import { textEase } from './ease.js';
import type { Face, FontBook } from './font.js';
import { clusters, layoutText, textStyle, type Placed, type TextLayout } from './layout.js';
import { mix, permutation, rand01, randSigned } from './rand.js';
import { isTextAnimator } from './specs.js';

/** Матрица [a b c d e f] как у canvas: x' = a·x + c·y + e, y' = b·x + d·y + f. */
export type Mat = [number, number, number, number, number, number];
export const mul = (m: Mat, k: Mat): Mat => [
  m[0] * k[0] + m[2] * k[1], m[1] * k[0] + m[3] * k[1], m[0] * k[2] + m[2] * k[3], m[1] * k[2] + m[3] * k[3],
  m[0] * k[4] + m[2] * k[5] + m[4], m[1] * k[4] + m[3] * k[5] + m[5],
];
export const apply = (m: Mat, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

export interface Paint { color: string; alpha: number }
export interface GlyphDraw {
  face: Face;
  gid: number;
  weight: number;
  /** Контур в кеглях (y вверх) → пиксели слоя (y вниз). */
  m: Mat;
  fill: Paint | null;
  /** width — в кеглях: толщина тянется вместе с буквой. */
  stroke: (Paint & { width: number; align: 'center' | 'inside' | 'outside'; join: 'miter' | 'round' | 'bevel' }) | null;
  opacity: number;
  /** σ размытия, px слоя. */
  blur: number;
  /** Маски: видно только внутри всех прямоугольников (каждый — со своей матрицей, уже в пикселях слоя). */
  clips: { rect: [number, number, number, number]; m: Mat }[];
  /** Какая это буква раскладки (для замеров и тестов). */
  letter: number;
  word: number;
  line: number;
}
export interface TextFrame {
  glyphs: GlyphDraw[];
  /** Преобразование всего слоя: пиксели композиции от центра кадра, y вверх, градусы. */
  place: { x: number; y: number; rotation: number; scale: number; opacity: number };
  missing: string[];
  layout: TextLayout;
}

export interface AnimatorInput { id: string; type: string; params: Record<string, unknown> }

const num = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
const str = (x: unknown, d: string) => (typeof x === 'string' ? x : d);
const vec = (x: unknown, d: [number, number]): [number, number] => (Array.isArray(x) ? [num(x[0], d[0]), num(x[1], d[1])] : d);
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const rad = (d: number) => (d * Math.PI) / 180;
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

type Unit = 'letter' | 'word' | 'line' | 'all';
interface Piece { i: number; /** Рамка места фрагмента. */ x0: number; x1: number; y0: number; y1: number; baseline: number; cap: number; size: number; line: number; word: number }

/** Фрагменты текста и к какому относится каждая буква. */
function pieces(L: TextLayout, unit: Unit, only: string): { of: number[]; list: Piece[] } {
  const list: Piece[] = [], ids = new Map<number, number>();
  const of = L.glyphs.map((g) => {
    if ((only === 'accent' && !g.accent) || (only === 'plain' && g.accent)) return -1;
    const key = unit === 'letter' ? g.letter : unit === 'word' ? g.word : unit === 'line' ? g.line : 0;
    const box = L.lines[g.line]!;
    let i = ids.get(key);
    if (i === undefined) {
      ids.set(key, (i = list.length));
      list.push({ i, x0: g.x, x1: g.x + g.advance, y0: box.y0, y1: box.y1, baseline: box.baseline, cap: box.cap, size: g.size, line: g.line, word: g.word });
    } else {
      const p = list[i]!;
      p.x0 = Math.min(p.x0, g.x); p.x1 = Math.max(p.x1, g.x + g.advance);
      p.y0 = Math.min(p.y0, box.y0); p.y1 = Math.max(p.y1, box.y1);
      // у блока из нескольких строк центр — середина между верхом первой и низом последней
      if (box.baseline > p.baseline) { p.cap += box.baseline - p.baseline; p.baseline = box.baseline; }
    }
    return i;
  });
  return { of, list };
}

/** Место фрагмента i из n в очереди: 0 — первый. От центра и от краёв пары идут одновременно. */
export function rankOf(order: string, i: number, n: number, perm: () => number[]): number {
  const c = (n - 1) / 2;
  switch (order) {
    case 'backward': return n - 1 - i;
    case 'center': return Math.abs(i - c) - (n % 2 ? 0 : 0.5);
    case 'edges': return c - Math.abs(i - c);
    case 'random': return perm()[i]!;
    default: return i;
  }
}
/** Сколько мест в очереди (для перевода места в долю текста). */
const ranks = (order: string, n: number) => (order === 'center' || order === 'edges' ? Math.ceil(n / 2) : n);

/** Последнее событие не позже t. */
function lastAt(ev: readonly number[], t: number): number {
  let lo = 0, hi = ev.length - 1, ans = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (ev[m]! <= t + 1e-9) { ans = m; lo = m + 1; } else hi = m - 1; }
  return ans;
}

/** Каналы: чем дрожат разные свойства — у каждого свой независимый шум. У остальных аниматоров вес один на всё. */
type Channel = 'x' | 'y' | 'rot' | 'scale' | 'mix' | 'skew' | 'fx' | 'fy' | 'blur' | 'track' | 'swap' | 'bold';
const CHANNELS: Channel[] = ['x', 'y', 'rot', 'scale', 'mix', 'skew', 'fx', 'fy', 'blur', 'track', 'swap', 'bold'];
type Weight = (i: number, ch: Channel) => number;

/** Когда начинается движение каждого фрагмента «По очереди» (в часах, по которым оно идёт). */
export function staggerStarts(p: Record<string, unknown>, list: readonly Piece[], clock: TextClock, events: readonly number[], seed: number): { t: number[]; now: number } {
  const n = list.length, order = str(p.order, 'forward'), step = Math.max(0, num(p.stagger, 0.04)), dur = Math.max(0.001, num(p.duration, 0.5));
  const shift = num(p.start, 0), sync = str(p.sync, 'start');
  let cache: number[] | null = null;
  const perm = () => (cache ??= permutation(n, seed));
  if (sync === 'start' || sync === 'end') {
    const r = list.map((x) => rankOf(order, x.i, n, perm) * step);
    // «к концу»: последний фрагмент заканчивает движение ровно в конце сцены
    const base = sync === 'end' ? clock.dur - dur - Math.max(0, ...r) : 0;
    return { t: r.map((x) => base + x + shift), now: clock.local };
  }
  const per = str(p.per, 'word');
  const groupOf = (x: Piece) => (per === 'word' ? x.word : per === 'line' ? x.line : per === 'all' ? 0 : x.i);
  const groups = new Map<number, number[]>();
  for (const x of list) { const g = groupOf(x); groups.set(g, [...(groups.get(g) ?? []), x.i]); }
  const land = clamp01(num(p.land, 0)) * dur;
  const from = clock.realStart + Math.min(0, shift) - 1e-6;
  const ev = events.filter((e) => e >= from);
  // событий меньше, чем слов: остальные идут следом тем же шагом, что между двумя последними; текст никогда не теряется
  const tail = ev.length > 1 ? Math.max(0.05, ev[ev.length - 1]! - ev[ev.length - 2]!) : dur;
  const at = (g: number) => (!ev.length ? clock.realStart + g * dur : g < ev.length ? ev[g]! : ev[ev.length - 1]! + (g - ev.length + 1) * tail);
  const t = new Array<number>(n).fill(0);
  [...groups.values()].forEach((ids, g) => {
    let gp: number[] | null = null;
    const gperm = () => (gp ??= permutation(ids.length, mix(seed, g)));
    ids.forEach((i, k) => { t[i] = at(g) + shift - land + rankOf(order, k, ids.length, gperm) * step; });
  });
  return { t, now: clock.real };
}

function weightOf(a: AnimatorInput, list: readonly Piece[], clock: TextClock, seed: number): Weight {
  const p = a.params, n = list.length, amount = num(p.amount, 1), order = str(p.order, 'forward');
  const events = clock.events[a.id] ?? [];
  let cache: number[] | null = null;
  const perm = () => (cache ??= permutation(n, seed));

  if (a.type === 'textStagger') {
    const { t, now } = staggerStarts(p, list, clock, events, seed), dur = Math.max(0.001, num(p.duration, 0.5)), out = p.phase === 'out';
    const w = t.map((s) => { const k = textEase(p.ease, (now - s) / dur); return amount * (out ? k : 1 - k); });
    return (i) => w[i]!;
  }
  if (a.type === 'textRange') {
    const o = num(p.offset, 0), s0 = num(p.start, 0) + o, e0 = num(p.end, 1) + o, a0 = Math.min(s0, e0), a1 = Math.max(s0, e0);
    const R = ranks(order, n), feather = Math.max(0, num(p.feather, 0)), shape = str(p.shape, 'square');
    const w = list.map((x) => {
      const r = Math.max(0, rankOf(order, x.i, n, perm)), lo = r / R, hi = (r + 1) / R, c = (lo + hi) / 2;
      let v: number;
      if (shape === 'square') {
        // доля фрагмента внутри диапазона: при движении края буквы включаются одна за другой, а не рывком
        v = feather > 1e-6 ? clamp01((c - a0) / feather + 0.5) * clamp01((a1 - c) / feather + 0.5) : clamp01((Math.min(hi, a1) - Math.max(lo, a0)) / (hi - lo));
      } else {
        const u = a1 - a0 > 1e-9 ? (c - a0) / (a1 - a0) : c < a0 ? -1 : 2;
        if (shape === 'rampUp') v = clamp01(u);
        else if (shape === 'rampDown') v = 1 - clamp01(u);
        else if (u <= 0 || u >= 1) v = 0;
        else v = shape === 'triangle' ? 1 - Math.abs(2 * u - 1) : shape === 'round' ? Math.sqrt(Math.max(0, 1 - (2 * u - 1) ** 2)) : 0.5 - 0.5 * Math.cos(2 * Math.PI * u);
      }
      v = textEase(p.ease, v);
      return amount * (p.invert === true ? 1 - v : v);
    });
    return (i) => w[i]!;
  }
  if (a.type === 'textPulse') {
    const attack = Math.max(0, num(p.attack, 0.015)), release = Math.max(0.001, num(p.release, 0.18)), step = Math.max(0, num(p.stagger, 0.015)), chance = clamp01(num(p.chance, 1));
    const env = (dt: number) => (dt < 0 ? 0 : dt < attack ? dt / attack : Math.exp(-(dt - attack) / release));
    const turn = p.hits === 'turn', first = turn ? lastAt(events, clock.realStart - 2e-6) + 1 : 0;
    const w = list.map((x) => {
      const r = rankOf(order, x.i, n, perm);
      if (turn) {
        // последнее событие, доставшееся этому фрагменту: r, r + n, r + 2n…
        const k = lastAt(events, clock.real) - first;
        const j = k < r ? -1 : r + Math.floor((k - r) / n) * n;
        return j < 0 || !Number.isInteger(r) ? 0 : amount * env(clock.real - events[first + j]!);
      }
      const t = clock.real - r * step, k = lastAt(events, t);
      let v = 0;
      // новый удар во время спада прошлого: берётся больший — без провала в начале атаки
      for (let j = k; j >= 0 && j > k - 3; j--) if (chance >= 1 || rand01(seed, j, x.i, 77) < chance) v = Math.max(v, env(t - events[j]!));
      return amount * v;
    });
    return (i) => w[i]!;
  }
  // дрожание
  const f = Math.max(0, num(p.freq, 2)), cor = clamp01(num(p.correlation, 0)), step = p.mode === 'step';
  const x = clock.local * f;
  return (i, ch) => {
    const c = CHANNELS.indexOf(ch) + 1;
    // «вместе с соседями»: соседи берут близкие места одного шума, при 100 % — одно и то же
    const own = (k: number) => (step ? randSigned(seed, c, k, Math.floor(x + 1e-6)) : noise1(x, (mix(seed, c, k) >>> 1) % 1_000_003));
    const all = step ? randSigned(seed, c, -1, Math.floor(x + 1e-6)) : noise1(x - (1 - cor) * i * 0.35, (mix(seed, c, -1) >>> 1) % 1_000_003);
    const v = cor <= 0 ? own(i) : cor >= 1 ? all : own(i) * (1 - cor) + all * cor;
    return amount * v;
  };
}

/** Сдвиг строк при анимации трекинга: строки не переносятся заново, выравнивание сохраняется. */
function trackingShift(L: TextLayout, of: number[], w: (g: Placed, i: number) => number, tracking: number, align: string): number[] {
  const out = new Array<number>(L.glyphs.length).fill(0);
  for (let li = 0; li < L.lines.length; li++) {
    const ids = L.glyphs.map((_, k) => k).filter((k) => L.glyphs[k]!.line === li);
    let x = 0, prev = -1;
    const add = ids.map((k) => {
      const g = L.glyphs[k]!;
      if (prev >= 0 && L.glyphs[prev]!.letter !== g.letter) x += (of[prev]! < 0 ? 0 : w(L.glyphs[prev]!, of[prev]!)) * tracking * g.size * (g.word === L.glyphs[prev]!.word ? 1 : 2);
      prev = k;
      return x;
    });
    const back = align === 'right' ? x : align === 'left' ? 0 : x / 2;
    ids.forEach((k, j) => { out[k] = add[j]! - back; });
  }
  return out;
}

const HEX = /^#[0-9a-f]{6}$/i;
const mixColor = (a: string, b: string, k: number) => (k <= 0 || !HEX.test(b) ? a : (lerpValue(a, b, Math.min(1, k)) as string));

/** Кадр текста: раскладка L, параметры слоя, включённые аниматоры стека (сверху вниз) и часы. */
export function animateText(L: TextLayout, params: Record<string, unknown>, stack: readonly AnimatorInput[], time: TextClock, book: FontBook, tint: string | null = null): TextFrame {
  const q = params;
  const fillA = q.fill === false ? 0 : clamp01(num(q.fillOpacity, 1)), strokeW = q.stroke === true ? Math.max(0, num(q.strokeWidth, 6)) : 0;
  const fillC = str(q.fillColor, '#F4F5F7'), accentC = str(q.accentColor, '#FFB020'), strokeC = str(q.strokeColor, '#FFFFFF'), strokeA = clamp01(num(q.strokeOpacity, 1));
  const state = L.glyphs.map((g) => ({
    m: [1, 0, 0, 1, 0, 0] as Mat, color: tint ?? (g.accent ? accentC : fillC), fillA: 1, strokeA: 1, opacity: 1, blur2: 0, clips: [] as GlyphDraw['clips'], gid: g.gid, weight: g.weight, face: g.face, hidden: false, bold: 0,
  }));

  for (const a of stack) {
    if (!isTextAnimator(a.type) || a.type === 'textStep') continue;
    const p = a.params, clock = p.clock === 'track' ? { ...time, ...time.track } : time, seed = mix(clock.seed, hashStr(a.id), Math.floor(num(p.seed, 0)));
    const { of, list } = pieces(L, str(p.unit, 'letter') as Unit, str(p.only, 'all'));
    if (!list.length) continue;
    const W = weightOf(a, list, clock, seed);
    const pos = vec(p.position, [0, 0]), scale = vec(p.scale, [1, 1]), flip = vec(p.flip, [0, 0]), scatter = vec(p.scatter, [0, 0]);
    const rot = num(p.rotation, 0), spin = num(p.spin, 0), bold = num(p.weight, 0), skew = num(p.skew, 0), blur = Math.max(0, num(p.blur, 0)), track = num(p.tracking, 0);
    const op = clamp01(num(p.opacity, 1)), fo = clamp01(num(p.fillOpacity, 1)), so = clamp01(num(p.strokeOpacity, 1)), ca = clamp01(num(p.colorAmount, 0)), color = str(p.color, '#FFB020');
    const swap = clamp01(num(p.scramble, 0)), glyphs = Array.from(str(p.glyphs, '')).filter((c) => c.trim()), rate = Math.max(0.1, num(p.scrambleRate, 18));
    const pivot = str(p.pivot, 'center'), mask = str(p.mask, 'none');
    const shift = track ? trackingShift(L, of, (_, i) => W(i, 'track'), track, str(q.align, 'center')) : null;

    // дрожание качается в обе стороны и красит по размаху; перелёт кривой (вес < 0) двигает букву, но не красит и не гасит её
    const paint = (v: number) => (a.type === 'textWiggle' ? Math.abs(v) : Math.max(0, v));
    // матрица и краски фрагмента — одни на все его буквы
    const unit = list.map((x) => {
      const z = x.size, i = x.i;
      const cx = pivot === 'left' ? x.x0 : pivot === 'right' ? x.x1 : (x.x0 + x.x1) / 2;
      const cy = pivot === 'baseline' ? x.baseline : pivot === 'top' ? x.baseline - x.cap : x.baseline - x.cap / 2;
      const w = W(i, 'mix'), ws = W(i, 'scale');
      const tx = (pos[0] * W(i, 'x') + scatter[0] * randSigned(seed, i, 1) * W(i, 'x')) * z;
      const ty = (pos[1] * W(i, 'y') + scatter[1] * randSigned(seed, i, 2) * W(i, 'y')) * z;
      const sx = (1 + (scale[0] - 1) * ws) * Math.cos(rad(flip[1] * W(i, 'fy'))), sy = (1 + (scale[1] - 1) * ws) * Math.cos(rad(flip[0] * W(i, 'fx')));
      // y вниз: против часовой стрелки — минус угол
      const r = -rad(rot * W(i, 'rot') + spin * randSigned(seed, i, 3) * W(i, 'rot')), k = Math.tan(rad(Math.max(-80, Math.min(80, skew * W(i, 'skew')))));
      const c = Math.cos(r), s = Math.sin(r);
      const m = mul(mul([c, s, -s, c, cx + tx, cy - ty], [1, 0, -k, 1, 0, 0]), [sx, 0, 0, sy, -cx * sx, -cy * sy]);
      return { m, w: clamp01(paint(w)), blur: blur * z * paint(W(i, 'blur')), bold: bold ? bold * W(i, 'bold') : 0, swap: swap * clamp01(paint(W(i, 'swap'))) };
    });

    L.glyphs.forEach((g, k) => {
      const st = state[k]!, i = of[k]!;
      // трекинг раздвигает уже преобразованные буквы: их собственные центры поворота и масштаба не сбиваются
      const move: Mat = [1, 0, 0, 1, shift?.[k] ?? 0, 0];
      const all = i < 0 ? move : mul(move, unit[i]!.m);
      st.m = mul(all, st.m);
      for (const c of st.clips) c.m = mul(all, c.m);
      if (i < 0) return;
      const u = unit[i]!, x = list[i]!;
      if (mask !== 'none') {
        const pad = g.size * 10, line = L.lines[g.line]!;
        // место строки — не вся её высота с интерлиньяжем, а от верха диакритики до низа хвостов
        const y0 = line.baseline - Math.max(line.cap * 1.32, (line.y1 - line.y0) * 0.2), y1 = line.baseline + g.size * 0.27;
        st.clips.push({ rect: mask === 'line' ? [L.box.x0 - pad, y0, L.box.x1 + pad, y1] : [x.x0, y0, x.x1, y1], m: move });
      }
      st.opacity *= lerp(1, op, u.w); st.fillA *= lerp(1, fo, u.w); st.strokeA *= lerp(1, so, u.w);
      st.color = mixColor(st.color, color, u.w * ca);
      st.blur2 += u.blur * u.blur;
      st.bold += u.bold;
      if (u.swap > 0 && glyphs.length && g.ch) {
        const tick = Math.floor(clock.local * rate + 1e-6);
        if (rand01(seed, g.letter, 5) < u.swap) {
          const ch = glyphs[Math.floor(rand01(seed, g.letter, tick, 6) * glyphs.length)]!;
          const own = g.face.has(ch) ? { face: g.face, weight: g.weight } : book.fallbackFor(ch, g.weight, false);
          if (own) { st.face = own.face; st.weight = own.weight; st.gid = own.face.glyph(ch); }
        }
      } else if (u.swap > 0 && !g.ch) st.hidden = rand01(seed, g.letter, 5) < u.swap;
    });
  }

  const out: GlyphDraw[] = [];
  L.glyphs.forEach((g, k) => {
    const st = state[k]!, op = clamp01(st.opacity), fa = fillA * st.fillA, sa = strokeW > 0 ? strokeA * st.strokeA : 0;
    if (st.hidden || op < 0.002 || (fa < 0.002 && sa < 0.002)) return;
    // подменный знак стоит по центру места своей буквы
    // насыщенность — шагом 4: глазу не видно, а контуров в памяти в четыре раза меньше
    if (st.bold) st.weight = st.face.weightFor(Math.round((st.weight + st.bold) / 4) * 4);
    const cx = st.gid === g.gid && st.face === g.face && st.weight === g.weight ? 0 : (g.advance - st.face.shape(st.gid, st.weight).advance * g.size) / 2;
    const z = g.size, slant = g.fauxItalic ? Math.tan(rad(12)) : 0;
    const m = mul(st.m, [z, 0, slant * z, -z, g.x + cx, g.y]);
    if (Math.abs(m[0] * m[3] - m[1] * m[2]) < 1e-9) return; // повёрнут ребром
    out.push({
      face: st.face, gid: st.gid, weight: st.weight, m,
      fill: fa >= 0.002 ? { color: st.color, alpha: fa } : null,
      stroke: sa >= 0.002 ? { color: strokeC, alpha: sa, width: strokeW / z, align: str(q.strokeAlign, 'outside') as 'outside', join: str(q.strokeJoin, 'round') as 'round' } : null,
      opacity: op, blur: Math.sqrt(st.blur2), clips: st.clips, letter: g.letter, word: g.word, line: g.line,
    });
  });
  const P = Array.isArray(q.position) ? (q.position as number[]) : [0, 0, 0], R = Array.isArray(q.rotation) ? (q.rotation as number[]) : [0, 0, 0];
  return {
    glyphs: out, missing: L.missing, layout: L,
    place: { x: num(P[0], 0), y: num(P[1], 0), rotation: num(R[2], 0), scale: Math.max(0, num(q.scale, 1)), opacity: clamp01(num(q.opacity, 1)) },
  };
}

/** Моменты событий, начиная с начала слоя. */
const since = (events: readonly number[], from: number) => events.filter((e) => e >= from - 2e-6);

/** Фрагмент текста для показа «по одному»: акценты и сами звёздочки сохраняются. */
function fragment(text: string, unit: string, k: number, after: string): string | null {
  const parts: { ch: string; accent: boolean }[][] = [];
  for (const para of clusters(text)) {
    let cur: { ch: string; accent: boolean }[] = [];
    const cut = () => { while (cur.length && !cur[cur.length - 1]!.ch.trim()) cur.pop(); if (cur.length) parts.push(cur); cur = []; };
    for (const c of para) {
      if (c.space && (unit !== 'line' || !cur.length)) { cut(); continue; }
      cur.push({ ch: c.ch, accent: c.accent });
      if (unit === 'letter') cut();
    }
    cut();
  }
  if (!parts.length) return '';
  if (k >= parts.length) { if (after === 'none') return ''; k = after === 'loop' ? k % parts.length : parts.length - 1; }
  let out = '', open = false;
  for (const c of parts[k]!) {
    if (c.accent !== open) { out += '*'; open = c.accent; }
    out += c.ch === '*' ? '\\*' : c.ch;
  }
  return open ? `${out}*` : out;
}

/**
 * Весь путь кадра текста: «по одному» выбирает фрагмент текущего текста → раскладка → остальные аниматоры.
 * Текст слоя при этом не меняется: пресет не запоминает слова, и правка текста сразу видна в анимации.
 */
export function textFrame(params: Record<string, unknown>, stack: readonly AnimatorInput[], time: TextClock, book: FontBook): TextFrame {
  let text = str(params.text, ''), tint: string | null = null;
  for (const a of stack) {
    if (a.type !== 'textStep') continue;
    const p = a.params, k = lastAt(since(time.events[a.id] ?? [], time.realStart), time.real);
    if (k < 0 && p.before === 'none') { text = ''; continue; }
    text = fragment(text, str(p.unit, 'word'), Math.max(0, k), str(p.after, 'hold')) ?? '';
    if (Math.max(0, k) % 2 && num(p.colorAmount, 0) > 0) tint = mixColor(str(params.fillColor, '#F4F5F7'), str(p.color, '#FFB020'), clamp01(num(p.colorAmount, 0)));
  }
  return animateText(layoutText(textStyle({ ...params, text }), book), params, stack, time, book, tint);
}

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h | 0;
}
