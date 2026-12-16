/**
 * Чистая математика graph editor: какие кривые показывать, что считается «в границах», шкала значений,
 * зона захвата точек и вид «весь шот». Без DOM — покрыто тестами (tests/graph-math.test.ts).
 */
import { clampZoom } from './timeline-math.js';

/** Радиус захвата точки или ручки в пикселях: заметно больше самого значка (10 px). */
export const GRAB_RADIUS = 13;
/** Допуск «ключ на границе шота» — секунды. */
const EDGE_EPS = 1e-6;

/** Ключ виден на графике, если лежит внутри шота (границы включены). Остальные не рисуются, но и не удаляются. */
export const inSpan = (t: number, span: readonly [number, number]) => t >= span[0] - EDGE_EPS && t <= span[1] + EDGE_EPS;

/**
 * Какие параметры показывает график. Идёт за выделением: выделены ключи — кривые их параметров (в порядке выделения);
 * ничего не выделено — последнее показанное (remembered, если оно относится к graphPath), иначе graphPath.
 */
export function graphPaths(selected: { path: string }[], remembered: string[], graphPath: string | null): string[] {
  const sel = [...new Set(selected.map((r) => r.path))];
  if (sel.length) return sel;
  if (graphPath && remembered.includes(graphPath)) return remembered;
  return graphPath ? [graphPath] : [];
}

/** Цвета кривых, когда на графике несколько параметров (оси одного вектора — красный/зелёный/синий). */
export const CURVE_COLORS = ['#FFA23A', '#4CC3FF', '#9BE564', '#F472B6', '#C4A1FF', '#FFD84D', '#5EEAD4', '#FB7185'];
export const AXIS_COLORS = ['#FF6B6B', '#6BD66B', '#4C8DFF'];

export interface CurveId { path: string; ci: number }
export const curveKey = (c: CurveId) => `${c.path}#${c.ci}`;

/** Цвет кривой номер i из n; у одного вектора — цвета осей, у одного числа — светлый. */
export function curveColor(i: number, params: number, comps: number): string {
  if (params === 1) return comps === 1 ? '#E6E7EA' : AXIS_COLORS[i % AXIS_COLORS.length]!;
  return CURVE_COLORS[i % CURVE_COLORS.length]!;
}

/** Диапазон значений с полями. Ничем не обрезается: 320 % и −80 % помещаются так же, как 0…1. */
export function fitRange(values: number[]): [number, number] {
  const v = values.filter(Number.isFinite);
  if (!v.length) return [0, 1];
  let lo = Math.min(...v), hi = Math.max(...v);
  if (hi - lo < 1e-6) { lo -= 0.5; hi += 0.5; }
  const pad = (hi - lo) * 0.12;
  return [lo - pad, hi + pad];
}

/** «Круглые» деления шкалы: примерно n штук, шаг 1/2/5·10ᵏ. */
export function niceTicks(lo: number, hi: number, n = 5): number[] {
  const span = hi - lo;
  if (!(span > 0)) return [];
  const raw = span / n, mag = 10 ** Math.floor(Math.log10(raw)), f = raw / mag;
  const step = (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : Math.round(v / step) * step);
  return out;
}

/** Подпись деления шкалы без хвоста нулей. */
export const tickLabel = (v: number, step?: number) => {
  const a = Math.abs(v);
  const d = step !== undefined ? Math.max(0, Math.min(4, -Math.floor(Math.log10(step)))) : a >= 100 ? 0 : a >= 10 ? 1 : 2;
  return v.toFixed(d);
};

export interface Pt { x: number; y: number }

/**
 * Что под курсором: ближайшая цель в радиусе захвата. Ручка важнее ключа (они часто лежат рядом),
 * среди равных — ближайшая. Нет ничего в радиусе — null.
 */
export function pickPoint<T extends Pt & { kind: 'key' | 'handle' }>(points: T[], px: number, py: number, radius = GRAB_RADIUS): T | null {
  let best: T | null = null, bd = Infinity;
  for (const p of points) {
    const d = Math.hypot(p.x - px, p.y - py);
    if (d > radius) continue;
    // ручка «выигрывает» у ключа, если она в радиусе, пусть даже чуть дальше
    const score = d - (p.kind === 'handle' ? radius * 0.5 : 0);
    if (score < bd) { best = p; bd = score; }
  }
  return best;
}

/**
 * Куда встаёт ручка при перетаскивании: положение курсора минус смещение, с которым за неё взялись.
 * Без смещения ручка прыгала бы в центр курсора — а зона захвата теперь шире значка.
 */
export const dragTarget = (pointer: Pt, grab: Pt): Pt => ({ x: pointer.x - grab.x, y: pointer.y - grab.y });

/**
 * Вид «весь шот»: масштаб и прокрутка так, чтобы обе границы шота с запасом влезли в окно шириной width.
 * Это только вид: ключи и документ не трогаются.
 */
export function fitSpan(span: readonly [number, number], width: number, margin = 48): { zoom: number; scrollLeft: number } {
  const len = Math.max(0.05, span[1] - span[0]);
  const zoom = clampZoom(Math.max(20, width - margin * 2) / len);
  return { zoom, scrollLeft: Math.max(0, span[0] * zoom - margin) };
}

/** Масштабирование шкалы значений вокруг значения под курсором (колесо с Alt). factor > 1 — приблизить. */
export function zoomRange(range: [number, number], at: number, factor: number): [number, number] {
  const f = Math.min(50, Math.max(0.02, factor));
  return [at - (at - range[0]) / f, at + (range[1] - at) / f];
}

/** Тип ключа для быстрого меню: подпись и значение ease. */
export const KEY_TYPES: { ease: 'linear' | 'ease' | 'bezier' | 'hold'; label: string }[] = [
  { ease: 'linear', label: 'Линейный' },
  { ease: 'ease', label: 'Плавный' },
  { ease: 'bezier', label: 'Безье' },
  { ease: 'hold', label: 'Ступенька' },
];

/** «мм:сс.хх», «сс.хх» или «сс,хх» → секунды; нераспознанное → null. */
export function parseTime(s: string): number | null {
  const m = /^\s*(?:(\d+):)?(\d+(?:[.,]\d+)?)\s*$/.exec(s);
  if (!m) return null;
  return (m[1] ? Number(m[1]) * 60 : 0) + Number(m[2]!.replace(',', '.'));
}
