import type { GridT, MarkerT, ProjectDoc, TimeRefT } from './schema.js';

export interface BeatGrid {
  bpm: number;
  downbeat: number;
}

export const beatLength = (bpm: number) => 60 / bpm;

/** Абсолютная доля (0 = downbeat) → секунды. */
export const beatToSec = (g: BeatGrid, beat: number) => g.downbeat + beat * beatLength(g.bpm);
export const secToBeat = (g: BeatGrid, sec: number) => (sec - g.downbeat) / beatLength(g.bpm);

/** «такт 4, доля 2» → абсолютная доля (такты и доли считаются с 1). */
export const barBeat = (bar: number, beatInBar: number, beatsPerBar = 4) => (bar - 1) * beatsPerBar + (beatInBar - 1);

/** Ближайшая доля (или её часть) к времени — для снапа и «приземлить на долю». */
export function snapToBeat(g: BeatGrid, sec: number, division = 1): number {
  const step = beatLength(g.bpm) / division;
  return g.downbeat + Math.round((sec - g.downbeat) / step) * step;
}

export interface TimeContext {
  grid: GridT;
  markers: ReadonlyMap<string, MarkerT>;
}

export const timeContext = (doc: Pick<ProjectDoc, 'grid' | 'markers'>): TimeContext => ({
  grid: doc.grid,
  markers: new Map(doc.markers.map((m) => [m.id, m])),
});

/** Сдвинуть момент на delta секунд, не меняя привязки: секунды остаются секундами, доли — долями, метка — меткой со сдвигом. */
export function shiftTime(ctx: TimeContext, r: TimeRefT, delta: number): TimeRefT {
  const q = (x: number) => Math.round(x * 10000) / 10000;
  if ('s' in r) return { s: q(Math.max(0, r.s + delta)) };
  if ('beat' in r) return { beat: q(r.beat + delta / beatLength(ctx.grid.bpm)) };
  return { marker: r.marker, offset: q(r.offset + delta) };
}

/** Ссылка на время → секунды. Несуществующая метка → NaN (документ с такой ссылкой не проходит проверку). */
export function resolveTime(ctx: TimeContext, r: TimeRefT): number {
  if ('s' in r) return r.s;
  if ('beat' in r) return beatToSec(ctx.grid, r.beat);
  const m = ctx.markers.get(r.marker);
  return m ? resolveTime(ctx, m.time) + r.offset : NaN;
}
