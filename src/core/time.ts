import type { KeyTimeT } from './schema.js';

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

export const keySec = (g: BeatGrid, time: KeyTimeT) => ('s' in time ? time.s : beatToSec(g, time.beat));

/** Ближайшая доля к времени — для снапа и «приземлить на долю». */
export function snapToBeat(g: BeatGrid, sec: number, division = 1): number {
  const step = beatLength(g.bpm) / division;
  return g.downbeat + Math.round((sec - g.downbeat) / step) * step;
}
