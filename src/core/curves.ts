/**
 * Кривые между ключами: пресеты, ручки скорости (кубический Безье по времени, как cubic-bezier в CSS)
 * и пространственный путь (кубический Безье в пространстве значения, с равномерной скоростью по длине).
 */
import type { KeyT } from './schema.js';

export type Handle = [number, number];
type Ease = KeyT['ease'];

const C1 = 1.70158, C3 = C1 + 1;
/** Пресеты как функции — старые ключи считаются ровно как раньше. */
export const EASES: Record<Ease, (x: number) => number> = {
  linear: (x) => x,
  ease: (x) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2),
  'ease-in': (x) => x * x * x,
  'ease-out': (x) => 1 - (1 - x) ** 3,
  anticipate: (x) => C3 * x * x * x - C1 * x * x,
  overshoot: (x) => 1 + C3 * (x - 1) ** 3 + C1 * (x - 1) ** 2,
  hold: (x) => (x >= 1 ? 1 : 0),
  bezier: (x) => x,
};

/**
 * Пресет в виде ручек [out начального ключа, in конечного]. Для разгона, торможения, замаха и перелёта — точно
 * (это кубические многочлены), для «плавно» — близкое приближение. Нужно, когда начинают тянуть ручку у пресета.
 */
export const PRESET_HANDLES: Record<Exclude<Ease, 'hold'>, [Handle, Handle]> = {
  linear: [[1 / 3, 1 / 3], [2 / 3, 2 / 3]],
  ease: [[0.65, 0], [0.35, 1]],
  'ease-in': [[1 / 3, 0], [2 / 3, 0]],
  'ease-out': [[1 / 3, 1], [2 / 3, 1]],
  anticipate: [[1 / 3, 0], [2 / 3, -C1 / 3]],
  overshoot: [[1 / 3, 1 + C1 / 3], [2 / 3, 1]],
  bezier: [[1 / 3, 1 / 3], [2 / 3, 2 / 3]],
};

/** Ручки отрезка a → b (с подстановкой пресета, если своих нет). */
export function segmentHandles(a: Pick<KeyT, 'ease' | 'out'>, b: Pick<KeyT, 'in'>): [Handle, Handle] {
  const p = PRESET_HANDLES[a.ease === 'hold' ? 'linear' : a.ease];
  if (a.ease !== 'bezier') return p;
  return [(a.out as Handle | undefined) ?? p[0], (b.in as Handle | undefined) ?? p[1]];
}

/** Кубический Безье (0,0)–p1–p2–(1,1): y при данном x. x-ручки в 0…1, поэтому x(t) монотонна. */
export function cubicBezier(p1: Handle, p2: Handle, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const [x1, y1] = p1, [x2, y2] = p2;
  const bx = (t: number) => ((1 - 3 * x2 + 3 * x1) * t + (3 * x2 - 6 * x1)) * t * t + 3 * x1 * t;
  const dbx = (t: number) => 3 * (1 - 3 * x2 + 3 * x1) * t * t + 2 * (3 * x2 - 6 * x1) * t + 3 * x1;
  let t = x;
  for (let i = 0; i < 8; i++) {
    const d = dbx(t);
    if (Math.abs(d) < 1e-7) break;
    const nt = t - (bx(t) - x) / d;
    if (nt < 0 || nt > 1) break;
    t = nt;
  }
  // добить бисекцией, если Ньютон не сошёлся
  if (Math.abs(bx(t) - x) > 1e-6) {
    let lo = 0, hi = 1;
    for (let i = 0; i < 40; i++) { t = (lo + hi) / 2; if (bx(t) < x) lo = t; else hi = t; }
  }
  return ((1 - 3 * y2 + 3 * y1) * t + (3 * y2 - 6 * y1)) * t * t + 3 * y1 * t;
}

/** Доля пути отрезка a → b при доле времени u. */
export function segmentProgress(a: Pick<KeyT, 'ease' | 'out'>, b: Pick<KeyT, 'in'>, u: number): number {
  if (a.ease === 'hold') return u >= 1 ? 1 : 0;
  if (a.ease !== 'bezier') return EASES[a.ease](u);
  const [p1, p2] = segmentHandles(a, b);
  return cubicBezier(p1, p2, u);
}

/* ───────────── Пространственный путь ───────────── */

const bez3 = (p0: number[], p1: number[], p2: number[], p3: number[], t: number) =>
  p0.map((_, i) => { const s = 1 - t; return s * s * s * p0[i]! + 3 * s * s * t * p1[i]! + 3 * s * t * t * p2[i]! + t * t * t * p3[i]!; });

function arcLength(p0: number[], p1: number[], p2: number[], p3: number[]): number {
  let len = 0, prev = p0;
  for (let i = 1; i <= 24; i++) { const p = bez3(p0, p1, p2, p3, i / 24); len += Math.hypot(...p.map((x, j) => x - prev[j]!)); prev = p; }
  return len;
}

/**
 * Точка на пути от va до vb при доле пути s (0…1, по длине дуги — скорость задаёт только кривая по времени).
 * Есть ли у отрезка пространственные ручки — решает вызывающий (out у a или in у b).
 */
export function pathPoint(va: number[], vb: number[], sOut: number[] | undefined, sIn: number[] | undefined, s: number): number[] {
  const p1 = va.map((x, i) => x + (sOut?.[i] ?? 0)), p2 = vb.map((x, i) => x + (sIn?.[i] ?? 0));
  if (s === 0) return va;
  if (s === 1) return vb;
  // замах и перелёт: продолжаем путь по касательной за концы, с той же скоростью по длине
  if (s < 0 || s > 1) {
    const total = arcLength(va, p1, p2, vb);
    const end = s > 1, base = end ? vb : va;
    const dir = (end ? [vb.map((x, i) => x - p2[i]!), vb.map((x, i) => x - p1[i]!), vb.map((x, i) => x - va[i]!)]
      : [p1.map((x, i) => x - va[i]!), p2.map((x, i) => x - va[i]!), vb.map((x, i) => x - va[i]!)]).find((d) => Math.hypot(...d) > 1e-9);
    if (!dir) return base;
    const len = Math.hypot(...dir), k = (end ? s - 1 : s) * total / len;
    return base.map((x, i) => x + dir[i]! * k);
  }
  // таблица длин дуги — чтобы ручки меняли форму пути, а не скорость
  const N = 24, lens = [0];
  let prev = va;
  for (let i = 1; i <= N; i++) { const p = bez3(va, p1, p2, vb, i / N); lens.push(lens[i - 1]! + Math.hypot(...p.map((x, j) => x - prev[j]!))); prev = p; }
  const total = lens[N]!;
  if (total < 1e-9) return va;
  const target = s * total;
  let i = 1;
  while (i < N && lens[i]! < target) i++;
  const f = (target - lens[i - 1]!) / Math.max(1e-12, lens[i]! - lens[i - 1]!);
  return bez3(va, p1, p2, vb, (i - 1 + f) / N);
}
