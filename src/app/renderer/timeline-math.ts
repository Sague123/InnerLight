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
  // допуск 1 мс: границы шотов хранятся с округлением до 0.1 мс
  if (spans.some((s) => start >= s.start - 1e-3 && start < s.end - 1e-3)) return null;
  const next = spans.find((s) => s.start > start + 1e-3)?.start ?? doc.comp.duration;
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

export interface SpanPos { id: string; start: number; end: number }

/**
 * Куда встанут шоты, если тащить шот id так, чтобы он начинался в desired.
 * Шот свободно ездит в пустых местах, упирается в соседей, а если его середина
 * заходит за середину соседа — меняется с ним местами (сосед занимает его место).
 * Возвращает только изменившиеся шоты.
 */
export function arrangeShot(doc: ProjectDoc, id: string, desired: number): SpanPos[] {
  const spans = shotSpans(doc).map((s) => ({ id: s.shot.id, start: s.start, end: s.end }));
  const orig = new Map(spans.map((s) => [s.id, { start: s.start, end: s.end }]));
  let i = spans.findIndex((s) => s.id === id);
  if (i < 0) return [];
  const me = spans[i]!, len = me.end - me.start;
  const c = desired + len / 2, mid = (s: SpanPos) => (s.start + s.end) / 2;
  while (i + 1 < spans.length && c > mid(spans[i + 1]!)) {
    const n = spans[i + 1]!, nlen = n.end - n.start, a = me.start, nEnd = n.end;
    n.start = a; n.end = a + nlen;
    me.end = nEnd; me.start = nEnd - len;
    spans[i] = n; spans[i + 1] = me; i++;
  }
  while (i > 0 && c < mid(spans[i - 1]!)) {
    const p = spans[i - 1]!, plen = p.end - p.start, b = me.end, pStart = p.start;
    p.end = b; p.start = b - plen;
    me.start = pStart; me.end = pStart + len;
    spans[i] = p; spans[i - 1] = me; i--;
  }
  const lo = spans[i - 1]?.end ?? 0, hi = (spans[i + 1]?.start ?? Math.max(doc.comp.duration, me.end)) - len;
  if (hi >= lo - 1e-9) { me.start = Math.min(Math.max(desired, lo), Math.max(lo, hi)); me.end = me.start + len; }
  return spans
    .map((s) => ({ id: s.id, start: round(s.start), end: round(s.end) }))
    .filter((s) => { const o = orig.get(s.id)!; return Math.abs(o.start - s.start) > 1e-4 || Math.abs(o.end - s.end) > 1e-4; });
}

export const ZOOM_MIN = 10, ZOOM_MAX = 3000;
export const clampZoom = (z: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));

/** Масштаб колесом/щипком с точкой под курсором на месте: новый zoom и новая прокрутка. */
export function zoomAt(zoom: number, scrollLeft: number, cursorX: number, deltaY: number): { zoom: number; scrollLeft: number } {
  const t = (scrollLeft + cursorX) / zoom;
  const z = clampZoom(zoom * Math.exp(-deltaY * 0.01));
  return { zoom: z, scrollLeft: Math.max(0, t * z - cursorX) };
}

/* ───────────── Отрезок вход/выход ───────────── */

const r4 = (x: number) => Math.round(x * 10000) / 10000;

/**
 * I / O: новая граница отрезка в момент t. Со снапом граница привязывается к доле (едет вместе с BPM), без — секунды.
 * Вторая граница остаётся прежней (без отрезка — край клипа); если новая граница её перешла — та уходит на край клипа.
 */
export function rangeEdge(doc: ProjectDoc, edge: 'in' | 'out', t: number, snap: boolean): { in: TimeRefT; out: TimeRefT } | { error: string } {
  const tc = timeContext(doc), dur = doc.comp.duration;
  const at = Math.max(0, Math.min(dur, snap ? Math.min(dur, snapTime(doc.grid, t, 2)) : t));
  const ref: TimeRefT = snap ? { beat: r4((at - doc.grid.downbeat) / beatLength(doc.grid.bpm)) } : { s: r4(at) };
  const cur = doc.comp.range;
  let inRef: TimeRefT = cur?.in ?? { s: 0 }, outRef: TimeRefT = cur?.out ?? { s: r4(dur) };
  if (edge === 'in') {
    if (at >= dur - 1e-6) return { error: 'Вход не может стоять в самом конце клипа' };
    inRef = ref;
    if (resolveTime(tc, outRef) <= at + 1e-6) outRef = { s: r4(dur) };
  } else {
    if (at <= 1e-6) return { error: 'Выход не может стоять в самом начале клипа' };
    outRef = ref;
    if (resolveTime(tc, inRef) >= at - 1e-6) inRef = { s: 0 };
  }
  return { in: inRef, out: outRef };
}
