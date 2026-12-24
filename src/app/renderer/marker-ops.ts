/**
 * Метки на линейке: порядок, диапазон, ручные и авто, имя новой. Чистая логика — её читают модель, линейки и тесты.
 * Удаление идёт с detach: привязанное к метке остаётся на своих секундах, клипы и звук не двигаются.
 */
import type { MarkerT, ProjectDoc } from '../../core/schema.js';
import { resolveTime, timeContext } from '../../core/time.js';

export const isAutoMarker = (m: MarkerT) => m.kind === 'auto';

/** Метки по времени (порядок Shift-диапазона — как их видно на линейке, а не как их создавали). */
export function markersByTime(doc: ProjectDoc): { marker: MarkerT; t: number }[] {
  const tc = timeContext(doc);
  return doc.markers.map((marker) => ({ marker, t: resolveTime(tc, marker.time) })).sort((a, b) => a.t - b.t);
}

export function markersInRange(doc: ProjectDoc, a: number, b: number): string[] {
  const lo = Math.min(a, b), hi = Math.max(a, b);
  return markersByTime(doc).filter((x) => x.t >= lo - 1e-6 && x.t <= hi + 1e-6).map((x) => x.marker.id);
}

/** «Метка N»: следующий номер среди ручных — сотни авто-меток счёт не сбивают. */
export function nextMarkerName(doc: ProjectDoc): string {
  const used = doc.markers.filter((m) => !isAutoMarker(m)).map((m) => Number(/^Метка (\d+)$/.exec(m.name)?.[1] ?? 0));
  return `Метка ${Math.max(0, ...used) + 1}`;
}

export const removeMarkerCommands = (ids: readonly string[]) => ids.map((marker) => ({ type: 'remove_marker', marker, detach: true }));
