/** Чистые расчёты замеров (без Node и DOM) — проверяются tests/stats.test.ts. */

export interface Dist { n: number; avg: number; p50: number; p95: number; max: number }

/** Перцентиль методом «ближайшего ранга»: p95 из 20 замеров — 19-й по величине, не выдуманное среднее. */
export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;
}

export function dist(values: number[]): Dist {
  const s = [...values].sort((a, b) => a - b);
  const r = (x: number) => Math.round(x * 100) / 100;
  return { n: s.length, avg: r(s.reduce((a, x) => a + x, 0) / (s.length || 1)), p50: r(percentile(s, 50)), p95: r(percentile(s, 95)), max: r(s.at(-1) ?? 0) };
}

/** Один проход цикла превью во время игры: время стены (мс), время плеера (с), кадр «не тот» (видео ещё не встало). */
export type Tick = [wall: number, t: number, stale: number];

export interface Playback {
  /** Проходов цикла в секунду — это частота отрисовки, не частота кадров клипа. */
  loopFps: number;
  /** Разных кадров клипа показано за секунду стены. */
  presentedFps: number;
  /** То же, но только кадры с правильной картинкой (видео и кадры записи — того момента). */
  exactFps: number;
  expected: number;
  presented: number;
  exact: number;
  dropped: number;
  droppedPct: number;
  stalePct: number;
  /** Интервал между новыми кадрами на экране, мс. */
  interval: Dist;
  /** Самая длинная остановка картинки, мс. */
  longestMs: number;
  /** Насколько часы плеера (звука) идут в ногу с часами стены: 1 — ровно. */
  clockRate: number;
}

/**
 * Итог воспроизведения отрезка [a, b). Кадр клипа — floor(t·fps). Пропущенный — тот, что ни разу не был нарисован.
 * Неточный (stale) — нарисован, но с прежней картинкой видео или записи: для глаза это тоже потеря.
 */
export function playback(ticks: Tick[], a: number, b: number, fps: number): Playback {
  const inside = ticks.filter(([, t]) => t >= a - 1e-9 && t < b - 1e-9);
  const expected = Math.round((b - a) * fps);
  const first = new Map<number, number>(), exact = new Set<number>();
  for (const [wall, t, stale] of inside) {
    const i = Math.floor(t * fps + 1e-6);
    if (!first.has(i)) first.set(i, wall);
    if (!stale) exact.add(i);
  }
  const shown = [...first.values()].sort((x, y) => x - y);
  const gaps = shown.slice(1).map((x, i) => x - shown[i]!);
  const wall = inside.length > 1 ? (inside.at(-1)![0] - inside[0]![0]) / 1000 : 0;
  const clock = inside.length > 1 ? inside.at(-1)![1] - inside[0]![1] : 0;
  // длительность для FPS — по часам стены, но не меньше длины отрезка: иначе три кадра за миг дали бы «1000 fps»
  const span = Math.max(wall, b - a);
  const r = (x: number) => Math.round(x * 100) / 100;
  const presented = first.size, dropped = Math.max(0, expected - presented);
  const interval = dist(gaps);
  return {
    loopFps: r(wall ? (inside.length - 1) / wall : 0), presentedFps: r(presented / span), exactFps: r(exact.size / span),
    expected, presented, exact: exact.size, dropped, droppedPct: r((dropped / (expected || 1)) * 100),
    stalePct: r(((presented - exact.size) / (presented || 1)) * 100), interval, longestMs: interval.max, clockRate: r(wall ? clock / wall : 0),
  };
}

/** Наклон прямой по точкам (x, y) — рост памяти в МБ/мин и т. п. */
export function slope(points: [number, number][]): number {
  if (points.length < 2) return 0;
  const n = points.length, mx = points.reduce((a, p) => a + p[0], 0) / n, my = points.reduce((a, p) => a + p[1], 0) / n;
  let num = 0, den = 0;
  for (const [x, y] of points) { num += (x - mx) * (y - my); den += (x - mx) ** 2; }
  return den ? num / den : 0;
}

/** Программная отрисовка: такие цифры нельзя выдавать за производительность машины с видеокартой. */
export const isSoftwareRenderer = (s: string) => /swiftshader|llvmpipe|softpipe|software|basic render|warp\b/i.test(s);

/** Детерминированные «случайные» моменты: один и тот же набор seek на всех машинах и билдах. */
export function seededTimes(seed: number, n: number, a: number, b: number): number[] {
  let x = seed % 2147483647 || 1;
  return Array.from({ length: n }, () => { x = (x * 48271) % 2147483647; return a + ((x - 1) / 2147483646) * (b - a) * 0.999; });
}
