/**
 * Геометрия слоёв «Плашка» и «Фигура»: параметры → пути → ломаные → сетка для рендера. Чистый TypeScript, без DOM и three.js.
 *
 * Единый промежуточный вид — ShapePath: узлы с ручками Безье, как у пера. Примитивы (прямоугольник, эллипс, звезда…)
 * — только генераторы таких путей, поэтому дальше всё общее:
 *  - Pen/Bezier — ещё один генератор: узлы берутся из параметра слоя, а не считаются из размеров;
 *  - Trim Paths — функция над ломаной между flattenPath и buildFillStroke (обрезанный контур становится открытым);
 *  - 3D-примитивы и выдавливание — свой построитель сетки из тех же ломаных (или отдельный тип слоя), остальное не трогается.
 *
 * Единицы: в кадре — пиксели композиции, ось y вверх; в 3D-сцене SHAPE_PX_PER_M таких пикселей = 1 м.
 */

export type Pt = readonly [number, number];
export interface PathNode {
  p: Pt;
  /** Ручки Безье — сдвиги от узла; нет — прямой отрезок. */
  in?: Pt;
  out?: Pt;
}
export interface ShapePath { closed: boolean; nodes: PathNode[] }
/** Ломаная: у замкнутой последняя точка не повторяет первую. Обход — против часовой стрелки. */
export interface Contour { closed: boolean; points: Pt[] }

export const SHAPE_KINDS = ['rect', 'roundRect', 'ellipse', 'polygon', 'star', 'line'] as const;
export type ShapeKind = (typeof SHAPE_KINDS)[number];
export const SHAPE_LABELS: Record<ShapeKind, string> = { rect: 'Прямоугольник', roundRect: 'Скруглённый прямоугольник', ellipse: 'Эллипс', polygon: 'Многоугольник', star: 'Звезда', line: 'Линия' };
/** Параметры фигуры, которых у этого вида нет, — инспектор их прячет. */
export const SHAPE_SKIP: Record<ShapeKind, readonly string[]> = {
  rect: ['radius', 'sides', 'inner', 'strokeCap'], roundRect: ['sides', 'inner', 'strokeCap'], ellipse: ['radius', 'sides', 'inner', 'strokeCap', 'strokeJoin'],
  polygon: ['radius', 'inner', 'strokeCap'], star: ['radius', 'strokeCap'], line: ['radius', 'sides', 'inner', 'strokeAlign', 'strokeJoin'],
};
export const STROKE_ALIGNS = ['center', 'inside', 'outside'] as const;
export const STROKE_JOINS = ['miter', 'round', 'bevel'] as const;
export const STROKE_CAPS = ['butt', 'round', 'square'] as const;
export type StrokeJoin = (typeof STROKE_JOINS)[number];
export type StrokeCap = (typeof STROKE_CAPS)[number];

/** Сколько пикселей фигуры в одном метре 3D-сцены (режим «в сцене»). */
export const SHAPE_PX_PER_M = 100;

/** Длина ручки кубической Безье для четверти окружности. */
const KAPPA = 0.5522847498307936;

const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const str = (v: unknown, d: string) => (typeof v === 'string' ? v : d);
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));

export interface PaintStyle { color: string; opacity: number }
/** Вид фигуры в данный момент: что рисовать. Собирается из посчитанных параметров слоя (LayerFrame.params). */
export interface ShapeStyle {
  kind: ShapeKind;
  w: number;
  h: number;
  radius: number;
  sides: number;
  inner: number;
  fill: PaintStyle | null;
  stroke: (PaintStyle & { width: number; align: (typeof STROKE_ALIGNS)[number]; join: StrokeJoin; cap: StrokeCap }) | null;
}

/** Параметры слоя 'solid' или 'shape' → вид фигуры. */
export function shapeStyle(type: string, p: Record<string, unknown>): ShapeStyle {
  const size = Array.isArray(p.size) ? (p.size as number[]) : [];
  const base = { w: Math.max(0, num(size[0], 0)), h: Math.max(0, num(size[1], 0)), radius: 0, sides: 4, inner: 0.5 };
  if (type === 'solid') return { ...base, kind: 'rect', fill: { color: str(p.color, '#FFFFFF'), opacity: 1 }, stroke: null };
  const kind = (SHAPE_KINDS as readonly string[]).includes(str(p.kind, '')) ? (p.kind as ShapeKind) : 'rect';
  const stroke = p.stroke === true;
  const width = Math.max(0, num(p.strokeWidth, 0));
  const pen = {
    width, align: str(p.strokeAlign, 'center') as 'center', join: str(p.strokeJoin, 'miter') as StrokeJoin, cap: str(p.strokeCap, 'butt') as StrokeCap,
    color: str(p.strokeColor, '#FFFFFF'), opacity: clamp(num(p.strokeOpacity, 1), 0, 1),
  };
  const fill = p.fill !== false ? { color: str(p.fillColor, '#FFFFFF'), opacity: clamp(num(p.fillOpacity, 1), 0, 1) } : null;
  const style = { ...base, kind, radius: Math.max(0, num(p.radius, 0)), sides: clamp(Math.round(num(p.sides, 5)), 3, 64), inner: clamp(num(p.inner, 0.5), 0, 1) };
  // у линии нет площади: она рисуется пером; без включённой обводки — цветом заливки, чтобы не пропадала
  if (kind === 'line') return { ...style, fill: null, stroke: stroke ? pen : fill ? { ...pen, ...fill } : null };
  return { ...style, fill, stroke: stroke && width > 0 ? pen : null };
}

/** Пути фигуры с центром в нуле. */
export function shapePaths(s: Pick<ShapeStyle, 'kind' | 'w' | 'h' | 'radius' | 'sides' | 'inner'>): ShapePath[] {
  const a = s.w / 2, b = s.h / 2;
  switch (s.kind) {
    case 'line': return a > 0 ? [{ closed: false, nodes: [{ p: [-a, 0] }, { p: [a, 0] }] }] : [];
    case 'ellipse': {
      if (a <= 0 || b <= 0) return [];
      const kx = a * KAPPA, ky = b * KAPPA;
      return [{ closed: true, nodes: [
        { p: [a, 0], in: [0, -ky], out: [0, ky] }, { p: [0, b], in: [kx, 0], out: [-kx, 0] },
        { p: [-a, 0], in: [0, ky], out: [0, -ky] }, { p: [0, -b], in: [-kx, 0], out: [kx, 0] },
      ] }];
    }
    case 'polygon':
    case 'star': {
      if (a <= 0 || b <= 0) return [];
      const n = s.kind === 'star' ? s.sides * 2 : s.sides;
      const nodes = Array.from({ length: n }, (_, i): PathNode => {
        const k = s.kind === 'star' && i % 2 ? Math.max(0.001, s.inner) : 1, ang = Math.PI / 2 + (i / n) * Math.PI * 2;
        return { p: [Math.cos(ang) * a * k, Math.sin(ang) * b * k] };
      });
      return [{ closed: true, nodes }];
    }
    default: {
      if (a <= 0 || b <= 0) return [];
      const r = s.kind === 'roundRect' ? Math.min(s.radius, a, b) : 0;
      if (r <= 1e-6) return [{ closed: true, nodes: [{ p: [-a, -b] }, { p: [a, -b] }, { p: [a, b] }, { p: [-a, b] }] }];
      const k = r * KAPPA;
      return [{ closed: true, nodes: [
        { p: [a - r, -b], out: [k, 0] }, { p: [a, -b + r], in: [0, -k] }, { p: [a, b - r], out: [0, k] }, { p: [a - r, b], in: [k, 0] },
        { p: [-a + r, b], out: [-k, 0] }, { p: [-a, b - r], in: [0, k] }, { p: [-a, -b + r], out: [0, -k] }, { p: [-a + r, -b], in: [-k, 0] },
      ] }];
    }
  }
}

/** Путь → ломаная; tolerance — наибольшее отклонение от кривой в единицах фигуры. Совпавшие точки убираются. */
export function flattenPath(path: ShapePath, tolerance = 0.1): Contour {
  const pts: Pt[] = [];
  const push = (p: Pt) => { const l = pts[pts.length - 1]; if (!l || Math.hypot(l[0] - p[0], l[1] - p[1]) > 1e-6) pts.push(p); };
  const n = path.nodes.length;
  for (let i = 0; i < n; i++) {
    const A = path.nodes[i]!;
    push(A.p);
    if (i === n - 1 && !path.closed) break;
    const B = path.nodes[(i + 1) % n]!;
    if (!A.out && !B.in) continue;
    const p0 = A.p, p3 = B.p;
    const p1: Pt = A.out ? [p0[0] + A.out[0], p0[1] + A.out[1]] : p0, p2: Pt = B.in ? [p3[0] + B.in[0], p3[1] + B.in[1]] : p3;
    // формула Ванга: сколько отрезков хватает для заданного отклонения
    const dd = Math.max(Math.hypot(p0[0] - 2 * p1[0] + p2[0], p0[1] - 2 * p1[1] + p2[1]), Math.hypot(p1[0] - 2 * p2[0] + p3[0], p1[1] - 2 * p2[1] + p3[1]));
    const seg = clamp(Math.ceil(Math.sqrt((0.75 * dd) / Math.max(1e-6, tolerance))), 1, 256);
    for (let k = 1; k < seg; k++) {
      const t = k / seg, u = 1 - t, c0 = u * u * u, c1 = 3 * u * u * t, c2 = 3 * u * t * t, c3 = t * t * t;
      push([c0 * p0[0] + c1 * p1[0] + c2 * p2[0] + c3 * p3[0], c0 * p0[1] + c1 * p1[1] + c2 * p2[1] + c3 * p3[1]]);
    }
  }
  if (path.closed && pts.length > 1) { const a = pts[0]!, b = pts[pts.length - 1]!; if (Math.hypot(a[0] - b[0], a[1] - b[1]) <= 1e-6) pts.pop(); }
  return { closed: path.closed, points: pts };
}

const MITER_LIMIT = 8;
/** Нормаль наружу (обход против часовой) отрезка a→b. */
function normal(a: Pt, b: Pt): Pt { const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1; return [dy / l, -dx / l]; }
/** Общий сдвиг двух сходящихся рёбер: точка, отстоящая на 1 от обоих. */
function miter(n0: Pt, n1: Pt): Pt { const k = 1 + n0[0] * n1[0] + n0[1] * n1[1]; return k < 1e-4 ? n1 : [(n0[0] + n1[0]) / k, (n0[1] + n1[1]) / k]; }
/** Веер направлений снаружи угла: скос — два, круглое соединение — дуга. */
function fan(n0: Pt, n1: Pt, join: StrokeJoin): Pt[] {
  if (join !== 'round') return [n0, n1];
  const a0 = Math.atan2(n0[1], n0[0]);
  let d = Math.atan2(n1[1], n1[0]) - a0;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  const steps = Math.max(1, Math.ceil(Math.abs(d) / (Math.PI / 16)));
  return Array.from({ length: steps + 1 }, (_, i): Pt => [Math.cos(a0 + (d * i) / steps), Math.sin(a0 + (d * i) / steps)]);
}
const FLAT_TURN = Math.cos(Math.PI / 12);

/** Открытая линия с толщиной → замкнутый контур (концы и соединения уже в нём). Дальше он просто заливается цветом пера. */
export function outlineStroke(c: Contour, width: number, cap: StrokeCap, join: StrokeJoin): Contour {
  const p = c.points, r = width / 2;
  if (p.length < 2 || r <= 0) return { closed: true, points: [] };
  const side = (pts: readonly Pt[]): Pt[] => {
    const out: Pt[] = [];
    for (let i = 0; i < pts.length; i++) {
      const v = pts[i]!, n0 = i ? normal(pts[i - 1]!, v) : null, n1 = i < pts.length - 1 ? normal(v, pts[i + 1]!) : null;
      const dirs: Pt[] = !n0 ? [n1!] : !n1 ? [n0] : corner(n0, n1, join).pos;
      for (const d of dirs) out.push([v[0] + d[0] * r, v[1] + d[1] * r]);
    }
    return out;
  };
  const end = (v: Pt, n: Pt): Pt[] => {
    if (cap === 'butt') return [];
    const t: Pt = [-n[1], n[0]]; // вперёд по ходу
    if (cap === 'square') return [[v[0] + (n[0] + t[0]) * r, v[1] + (n[1] + t[1]) * r], [v[0] + (t[0] - n[0]) * r, v[1] + (t[1] - n[1]) * r]];
    return Array.from({ length: 23 }, (_, i): Pt => { const a = ((i + 1) / 24) * Math.PI; return [v[0] + (n[0] * Math.cos(a) + t[0] * Math.sin(a)) * r, v[1] + (n[1] * Math.cos(a) + t[1] * Math.sin(a)) * r]; });
  };
  const back = [...p].reverse();
  const last = p.length - 1;
  return { closed: true, points: [...side(p), ...end(p[last]!, normal(p[last - 1]!, p[last]!)), ...side(back), ...end(p[0]!, normal(p[1]!, p[0]!))] };
}

/** Направления сдвига вершины наружу (pos) и внутрь (neg). */
function corner(n0: Pt, n1: Pt, join: StrokeJoin): { pos: Pt[]; neg: Pt[] } {
  const m = miter(n0, n1), dot = n0[0] * n1[0] + n0[1] * n1[1], convex = n0[0] * n1[1] - n0[1] * n1[0] >= 0;
  // почти прямой ход (точки кривой) — без веера; длинный острый угол — срезается
  if (dot > FLAT_TURN || (join === 'miter' && Math.hypot(m[0], m[1]) <= MITER_LIMIT)) return { pos: [m], neg: [m] };
  const f = fan(n0, n1, join);
  return convex ? { pos: f, neg: [m] } : { pos: [m], neg: f };
}

/**
 * Сетка фигуры: внутренность и полоса вдоль контура. Вершины полосы стоят на контуре и сдвигаются в шейдере вдоль dir
 * (внутренние — внутрь, внешние — наружу), поэтому толщина обводки и ширина сглаживания — uniform'ы: сетка от них не зависит,
 * а край сглажен на пиксель при любом масштабе. Полоса и внутренность не перекрываются — полупрозрачность не удваивается.
 */
export interface ShapeMesh { position: Float32Array; dir: Float32Array; side: Float32Array; index: Uint32Array; /** На сколько можно сдвинуть контур внутрь, не вывернув фигуру. */ inset: number }

export function buildShapeMesh(contours: readonly Contour[], join: StrokeJoin = 'miter'): ShapeMesh {
  const position: number[] = [], dir: number[] = [], side: number[] = [], index: number[] = [];
  let inset = Infinity;
  const vert = (p: Pt, d: Pt, s: number) => { position.push(p[0], p[1], 0); dir.push(d[0], d[1]); side.push(s); return side.length - 1; };
  for (const c of contours) {
    const p = c.points, n = p.length;
    if (!c.closed || n < 3) continue;
    const cx = p.reduce((a, x) => a + x[0], 0) / n, cy = p.reduce((a, x) => a + x[1], 0) / n;
    const loop: [number, number][] = [];
    for (let i = 0; i < n; i++) {
      const n0 = normal(p[(i + n - 1) % n]!, p[i]!), n1 = normal(p[i]!, p[(i + 1) % n]!);
      const { pos, neg } = corner(n0, n1, join);
      for (let k = 0; k < Math.max(pos.length, neg.length); k++) loop.push([vert(p[i]!, neg[Math.min(k, neg.length - 1)]!, 0), vert(p[i]!, pos[Math.min(k, pos.length - 1)]!, 1)]);
      inset = Math.min(inset, Math.abs((p[i]![0] - cx) * n1[0] + (p[i]![1] - cy) * n1[1]));
    }
    // все нынешние контуры видны из центра целиком — хватает веера; произвольный путь пера потребует триангуляции здесь
    const mid = vert([cx, cy], [0, 0], 0);
    for (let i = 0; i < loop.length; i++) {
      const [a0, a1] = loop[i]!, [b0, b1] = loop[(i + 1) % loop.length]!;
      index.push(mid, a0, b0, a0, a1, b1, a0, b1, b0);
    }
  }
  return { position: new Float32Array(position), dir: new Float32Array(dir), side: new Float32Array(side), index: new Uint32Array(index), inset: Number.isFinite(inset) ? inset * 0.999 : 0 };
}

/** Что залить и где обводка: расстояния от контура (минус — внутрь), px фигуры. */
export interface ShapeDraw { mesh: ShapeMesh; fill: PaintStyle | null; stroke: PaintStyle | null; from: number; to: number }

/** Фигура целиком: пути, ломаные и сетка. tolerance — как у flattenPath. */
export function buildShape(s: ShapeStyle, tolerance = 0.1): ShapeDraw {
  const contours = shapePaths(s).map((p) => flattenPath(p, tolerance));
  if (s.kind === 'line') {
    const st = s.stroke;
    return { mesh: buildShapeMesh(st ? contours.map((c) => outlineStroke(c, st.width, st.cap, st.join)) : []), fill: st ? { color: st.color, opacity: st.opacity } : null, stroke: null, from: 0, to: 0 };
  }
  const st = s.stroke, w = st?.width ?? 0;
  const from = !st ? 0 : st.align === 'outside' ? 0 : st.align === 'inside' ? -w : -w / 2;
  return { mesh: buildShapeMesh(contours, st?.join ?? 'miter'), fill: s.fill, stroke: st ? { color: st.color, opacity: st.opacity } : null, from, to: st ? from + w : 0 };
}
