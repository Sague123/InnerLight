/**
 * Слой «Световые дуги»: чистая математика кадра — где проходят полосы и где сейчас бегущий импульс.
 * Всё в пикселях композиции (y вверх), центр слоя — (0, 0). Отрисовка — app/renderer/render/light-arcs.ts.
 *
 * Время и значения параметров однозначно задают кадр: скраб, превью и экспорт совпадают.
 * Импульс повторяется без шва каждые 1/|speed| с.
 */

export const MAX_ARCS = 12;
/** Дуга с изгибом меньше этого (рад) считается прямой: радиус был бы слишком велик для точности шейдера. */
export const STRAIGHT = 0.02;
/** Ореол гаснет до нуля на этом расстоянии в «радиусах свечения». */
export const GLOW_REACH = 5;

export interface LightArcs {
  length: number;
  /** Изгиб, рад: 0 — прямая, ±2π — кольцо. Плюс — выпуклостью вверх. */
  bend: number;
  width: number;
  glow: number;
  glowStrength: number;
  intensity: number;
  base: number;
  tail: number;
  count: number;
  spacing: number;
  color: string;
  color2: string;
  gradient: 'length' | 'copies';
  /** Кольцо: импульс идёт по кругу, концы не сужаются. */
  closed: boolean;
  /** Мягкий передний край головы, в долях длины: не уже ореола, иначе поперёк свечения виден срез. */
  soft: number;
  /** Положение головы импульса у каждого повтора, в долях длины (у открытой дуги — от −soft до 1 + хвост: импульс входит и уходит целиком). */
  heads: number[];
}

const num = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
const str = (x: unknown, d: string) => (typeof x === 'string' ? x : d);
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));
const frac = (x: number) => x - Math.floor(x);

export function lightArcs(p: Record<string, unknown>, time: number): LightArcs {
  const bend = (clamp(num(p.curvature, 0), -360, 360) * Math.PI) / 180;
  const closed = Math.abs(bend) >= 2 * Math.PI - 1e-3;
  const tail = clamp(num(p.tail, 0.5), 0, 1);
  const count = Math.round(clamp(num(p.count, 1), 1, MAX_ARCS));
  const cycle = num(p.phase, 0) + num(p.speed, 0) * time, stagger = num(p.stagger, 0);
  const length = Math.max(1, num(p.length, 1200)), width = Math.max(0, num(p.width, 8)), glow = Math.max(0, num(p.glow, 40));
  const soft = clamp((glow * 6 + width) / length, 0.05, 0.3);
  return {
    length,
    bend,
    width,
    glow,
    soft,
    glowStrength: Math.max(0, num(p.glowStrength, 0.5)),
    intensity: Math.max(0, num(p.intensity, 3)),
    base: clamp(num(p.base, 0.15), 0, 1),
    tail,
    count,
    spacing: num(p.spacing, 40),
    color: str(p.color, '#29E0FF'),
    color2: str(p.color2, '#FF2BD6'),
    gradient: p.gradient === 'copies' ? 'copies' : 'length',
    closed,
    heads: Array.from({ length: count }, (_, i) => { const f = frac(cycle + i * stagger); return closed ? f : f * (1 + tail + soft) - soft; }),
  };
}

/** Точка осевой линии: u — доля длины 0…1. Дуга отцентрована по своей высоте: поворот и масштаб идут вокруг её середины. */
export function arcPoint(a: Pick<LightArcs, 'length' | 'bend'>, u: number): [number, number] {
  const th = Math.abs(a.bend);
  if (th < STRAIGHT) return [(u - 0.5) * a.length, 0];
  const R = a.length / th, phi = (u - 0.5) * th, sag = R * (1 - Math.cos(th / 2));
  return [R * Math.sin(phi), Math.sign(a.bend) * (R * Math.cos(phi) - R + sag / 2)];
}

/** Прямоугольник, за которым пикселей слоя нет: линия всех повторов плюс половина толщины и ореол. */
export function arcBounds(a: LightArcs): { x0: number; y0: number; x1: number; y1: number } {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i <= 128; i++) {
    const [x, y] = arcPoint(a, i / 128);
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  // +2 px на сглаживание края и на хорду между точками выборки
  const pad = a.width / 2 + a.glow * GLOW_REACH + 2 + a.length / 1000, stack = ((a.count - 1) / 2) * Math.abs(a.spacing);
  return { x0: x0 - pad, y0: y0 - pad - stack, x1: x1 + pad, y1: y1 + pad + stack };
}
