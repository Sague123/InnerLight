/**
 * Отрезок вход/выход (`comp.range`) в секундах и кадрах.
 * Плеер крутит отрезок по кругу, экспорт берёт его кадры, если человек выбрал «отрезок».
 */
import type { ProjectDoc } from './schema.js';
import { resolveTime, timeContext } from './time.js';

export interface Span { a: number; b: number }

/** Кадров во всём клипе. */
export const clipFrames = (doc: Pick<ProjectDoc, 'comp'>) => Math.max(1, Math.round(doc.comp.duration * doc.comp.fps));

/** Отрезок в секундах, обрезанный по длине клипа; null — не задан или после обрезки пустой. */
export function rangeOf(doc: ProjectDoc): Span | null {
  const r = doc.comp.range;
  if (!r) return null;
  const tc = timeContext(doc);
  const a = Math.max(0, resolveTime(tc, r.in)), b = Math.min(doc.comp.duration, resolveTime(tc, r.out));
  return b > a + 1e-6 ? { a, b } : null;
}

/**
 * Кадры для экспорта: с first по first + count − 1 (номера кадров клипа, t = номер / fps).
 * useRange — взять отрезок вход/выход (если не задан — весь клип). Границы — по ближайшему кадру, минимум один кадр.
 */
export function exportFrames(doc: ProjectDoc, useRange: boolean): { first: number; count: number } {
  const total = clipFrames(doc);
  const r = useRange ? rangeOf(doc) : null;
  if (!r) return { first: 0, count: total };
  const fps = doc.comp.fps;
  const first = Math.min(total - 1, Math.round(r.a * fps + 1e-6));
  const last = Math.min(total, Math.round(r.b * fps + 1e-6));
  return { first, count: Math.max(1, last - first) };
}

/**
 * Куда плееру идти дальше при проигрывании: внутри отрезка — по кругу.
 * Возвращает время, на которое надо перескочить, или null, если играть дальше как есть.
 */
export function loopTarget(doc: ProjectDoc, t: number): number | null {
  const r = rangeOf(doc);
  if (!r) return null;
  return t >= r.b ? r.a : null;
}

/** С какого места начать воспроизведение: снаружи отрезка или в самом его конце — со входа. */
export function playStart(doc: ProjectDoc, t: number): number {
  const r = rangeOf(doc);
  if (r) return t < r.a - 1e-6 || t >= r.b - 0.01 ? r.a : t;
  return t >= doc.comp.duration - 0.01 ? 0 : t;
}
