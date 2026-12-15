/**
 * Медиа (фото, GIF, видео): какое время файла показывать в момент шота и какого размера картинка в кадре.
 * Чистые функции — их зовут превью, экспорт и замеры Claude, поэтому кадр видео везде один и тот же.
 */
import type { LayerT, MediaT, ProjectDoc, ValueT } from './schema.js';

/** id файла медиа у слоя («media:<id>») или null. */
export const mediaIdOf = (layer: Pick<LayerT, 'source'>): string | null => (layer.source?.startsWith('media:') ? layer.source.slice(6) : null);
export const mediaOf = (doc: Pick<ProjectDoc, 'media'>, layer: Pick<LayerT, 'source'>): MediaT | undefined => {
  const id = mediaIdOf(layer);
  return id ? doc.media.find((m) => m.id === id) : undefined;
};

/** Путь файла: 'media/…' — внутри проекта, иначе ссылка (путь ОС: /…, C:\\…, \\\\сервер\\…). */
export const isLinkedFile = (file: string) => /^([a-zA-Z]:[\\/]|[\\/])/.test(file);

const num = (v: ValueT | undefined, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const str = (v: ValueT | undefined, d: string) => (typeof v === 'string' ? v : d);

/** Сколько кадров в видео (по длительности и частоте). */
export const frameCountOf = (m: Pick<MediaT, 'dur' | 'fps'>) => Math.max(1, Math.round((m.dur ?? 0) * (m.fps ?? 0)));

/**
 * Что показать в момент файла t (его считает evaluate: начало в файле + скорость или ремап — `LayerFrame.time`).
 * До начала файла (реверс) — первый кадр; после конца: hold — последний кадр, loop — по кругу, stop — null (слой не виден).
 * У фото — всегда 0.
 */
export function mediaTime(m: Pick<MediaT, 'kind' | 'dur' | 'fps'>, params: Record<string, ValueT>, t: number | undefined): number | null {
  if (m.kind === 'image' || !m.dur) return 0;
  const end = str(params.end, m.kind === 'gif' ? 'loop' : 'hold');
  const tt = Number.isFinite(t) ? (t as number) : 0;
  // последний момент, который ещё показывает последний кадр
  const last = m.fps ? (frameCountOf(m) - 0.5) / m.fps : m.dur - 1e-6;
  if (end === 'loop' && (tt < 0 || tt >= m.dur - 1e-9)) return Math.min(((tt % m.dur) + m.dur) % m.dur, last);
  if (tt < 0) return 0;
  if (tt < m.dur - 1e-9) return Math.min(tt, last);
  if (end === 'stop') return null;
  return last;
}

/** Номер кадра видео (с нуля) для времени файла t: тот кадр, что идёт в этот момент. */
export function videoFrameIndex(m: Pick<MediaT, 'dur' | 'fps'>, t: number): number {
  const fps = m.fps ?? 0;
  if (!fps) return 0;
  return Math.max(0, Math.min(frameCountOf(m) - 1, Math.floor(t * fps + 1e-6)));
}

/**
 * Размер картинки в кадре (пиксели кадра, до масштаба слоя): исходный, вписать, заполнить или растянуть.
 * Обрезка уменьшает видимую часть, но не меняет масштаб.
 */
export function mediaFrameSize(m: Pick<MediaT, 'w' | 'h'>, fit: string, comp: { w: number; h: number }): { w: number; h: number } {
  if (fit === 'stretch') return { w: comp.w, h: comp.h };
  const k = fit === 'fit' ? Math.min(comp.w / m.w, comp.h / m.h) : fit === 'fill' ? Math.max(comp.w / m.w, comp.h / m.h) : 1;
  return { w: m.w * k, h: m.h * k };
}
