/**
 * Аудиоклип на таймлайне: где он звучит и где его удары.
 * Время файла переводится на таймлайн клипа сдвигом offset; звучит окно файла [in, in + dur].
 */
import type { AudioClipT, ProjectDoc } from './schema.js';

export type Band = 'kick' | 'snare' | 'hat' | 'bass';

/**
 * Где клип звучит на таймлайне: [a, b). fileDur — длина файла (если известна), чтобы у клипа «до конца файла» был конец;
 * без неё b = Infinity.
 */
export function clipSpan(c: Pick<AudioClipT, 'offset' | 'in' | 'dur'>, fileDur?: number): { a: number; b: number } {
  const a = c.offset + c.in;
  const len = c.dur ?? (fileDur !== undefined ? Math.max(0, fileDur - c.in) : Infinity);
  return { a, b: a + len };
}

/** Удары полосы во времени клипа — только те, что попадают в звучащее окно клипа. */
export function clipOnsets(c: AudioClipT, band: Band): number[] {
  const on = c.analysis?.onsets[band] ?? [];
  const end = c.dur === null ? Infinity : c.in + c.dur;
  return on.filter((x) => x >= c.in - 1e-9 && x < end - 1e-9).map((x) => x + c.offset);
}

/** Громкость клипа с учётом дорожки; 0 — клип или дорожка заглушены. */
export function clipGain(doc: Pick<ProjectDoc, 'audioTracks'>, c: AudioClipT): number {
  const tr = doc.audioTracks.find((t) => t.id === c.track);
  if (c.muted || !tr || tr.muted) return 0;
  return c.gain * tr.gain;
}
