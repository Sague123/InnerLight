/** Чистые функции таймлайна — без DOM, покрыты тестами. */
import type { GridT, ProjectDoc, ShotT, TimeRefT } from '../../core/schema.js';
import { beatLength, resolveTime, timeContext } from '../../core/time.js';

export interface Tick { t: number; bar: number; beat: number; major: boolean }

/** Доли и такты сетки на отрезке [from, to]. Такты считаются с 1. */
export function gridTicks(grid: GridT, from: number, to: number): Tick[] {
  const P = beatLength(grid.bpm), out: Tick[] = [];
  const k0 = Math.ceil((from - grid.downbeat) / P - 1e-9), k1 = Math.floor((to - grid.downbeat) / P + 1e-9);
  for (let k = k0; k <= k1; k++) {
    const beatIdx = ((k % grid.beatsPerBar) + grid.beatsPerBar) % grid.beatsPerBar;
    out.push({ t: grid.downbeat + k * P, bar: Math.floor(k / grid.beatsPerBar) + 1, beat: beatIdx + 1, major: beatIdx === 0 });
  }
  return out;
}

/** Ближайшая доля (или её доля, division = 2 — восьмые). */
export function snapTime(grid: GridT, t: number, division = 1): number {
  const step = beatLength(grid.bpm) / division;
  return Math.max(0, grid.downbeat + Math.round((t - grid.downbeat) / step) * step);
}

export function formatTime(t: number): string {
  const s = Math.max(0, t), m = Math.floor(s / 60), r = s - m * 60;
  return `${String(m).padStart(2, '0')}:${r.toFixed(2).padStart(5, '0')}`;
}

/** «такт 4 · доля 2» (доля с дробной частью, если между долями). */
export function barBeatLabel(grid: GridT, t: number): string {
  const k = (t - grid.downbeat) / beatLength(grid.bpm);
  const bar = Math.floor(k / grid.beatsPerBar) + 1;
  const beat = k - (bar - 1) * grid.beatsPerBar + 1;
  return `такт ${bar} · доля ${Math.abs(beat - Math.round(beat)) < 0.05 ? Math.round(beat) : beat.toFixed(1)}`;
}

export interface ShotSpan { shot: ShotT; start: number; end: number }

export function shotSpans(doc: ProjectDoc): ShotSpan[] {
  const tc = timeContext(doc);
  return doc.shots.map((shot) => ({ shot, start: resolveTime(tc, shot.start), end: resolveTime(tc, shot.end) })).sort((a, b) => a.start - b.start);
}

export const shotAt = (doc: ProjectDoc, t: number) => shotSpans(doc).find((s) => t >= s.start && t < s.end);

/**
 * Где поставить новый шот от момента t: от t (со снапом) до следующего шота,
 * но не длиннее bars тактов и не за концом клипа. null — места нет.
 */
export function newShotRange(doc: ProjectDoc, t: number, bars = 1, snap = true): { start: number; end: number } | null {
  const start = snap ? snapTime(doc.grid, t) : t;
  const spans = shotSpans(doc);
  if (spans.some((s) => start >= s.start - 1e-6 && start < s.end - 1e-6)) return null;
  const next = spans.find((s) => s.start > start + 1e-6)?.start ?? doc.comp.duration;
  const end = Math.min(next, doc.comp.duration, start + bars * doc.grid.beatsPerBar * beatLength(doc.grid.bpm));
  return end - start > 0.05 ? { start: round(start), end: round(end) } : null;
}

const round = (x: number) => Math.round(x * 10000) / 10000;

/** Новый момент в той же привязке, что и исходный: секунды → секунды, доли → доли, метка → сдвиг от метки. */
export function retime(doc: ProjectDoc, orig: TimeRefT, sec: number): TimeRefT {
  const r = (x: number) => Math.round(x * 10000) / 10000;
  if ('beat' in orig) return { beat: r((sec - doc.grid.downbeat) / beatLength(doc.grid.bpm)) };
  if ('marker' in orig) {
    const m = doc.markers.find((x) => x.id === orig.marker);
    if (m) return { marker: orig.marker, offset: r(sec - resolveTime(timeContext(doc), m.time)) };
  }
  return { s: r(Math.max(0, sec)) };
}

/** Диапазон значений для graph editor (с полями), по набору чисел. */
export function valueRange(values: number[]): [number, number] {
  if (!values.length) return [0, 1];
  let lo = Math.min(...values), hi = Math.max(...values);
  if (hi - lo < 1e-6) { lo -= 0.5; hi += 0.5; }
  const pad = (hi - lo) * 0.12;
  return [lo - pad, hi + pad];
}
