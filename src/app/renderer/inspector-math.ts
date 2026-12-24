/**
 * Чистая логика инспектора: как число выглядит для человека (проценты, дБ), связь осей X/Y/Z,
 * шаг при перетаскивании по числу, деления осей мини-кривой, строка о файле клипа.
 * Ничего не пишет в документ — только пересчитывает показ и ввод.
 */
import type { ParamSpec } from '../../core/registry.js';

/* ───────────── Показ значения ───────────── */

const round = (x: number, digits: number) => { const k = 10 ** digits; return Math.round(x * k) / k; };

/** Значение документа → число в поле (проценты: 1 → 100). */
export const toShown = (spec: Pick<ParamSpec, 'display'>, v: number) => (spec.display === 'percent' ? round(v * 100, 3) : round(v, 4));
/** Число из поля → значение документа. */
export const fromShown = (spec: Pick<ParamSpec, 'display'>, x: number) => (spec.display === 'percent' ? round(x / 100, 6) : x);
/** Подпись единицы рядом с числом. */
export const unitOf = (spec: Pick<ParamSpec, 'display' | 'unit'>) => (spec.display === 'percent' ? '%' : spec.unit ?? '');
/** Шаг поля в показываемых единицах. */
export const shownStep = (spec: Pick<ParamSpec, 'display' | 'step'>) => (spec.display === 'percent' ? 1 : spec.step ?? 0.01);

/** Короткая запись числа для делений кривой: без хвоста нулей. */
export function fmt(v: number, step = 0.01): string {
  const digits = step >= 1 ? 0 : Math.min(3, Math.max(0, Math.ceil(-Math.log10(step))));
  return String(round(v, digits));
}

/* ───────────── Громкость в дБ ───────────── */

/** Громкость ниже этой — тишина (−∞). */
export const DB_FLOOR = -60;
export const GAIN_MAX = 4;

/** Множитель громкости → дБ (0 и тише пола — пол). */
export const gainToDb = (g: number) => (g <= 10 ** (DB_FLOOR / 20) ? DB_FLOOR : round(20 * Math.log10(g), 2));
/** дБ → множитель; пол и ниже — ноль, потолок — максимум громкости клипа. */
export const dbToGain = (db: number) => (db <= DB_FLOOR ? 0 : Math.min(GAIN_MAX, round(10 ** (db / 20), 5)));
export const DB_MAX = gainToDb(GAIN_MAX);
/** «0 дБ», «−6 дБ», «−∞ дБ». */
export const dbLabel = (g: number) => { const d = gainToDb(g); return d <= DB_FLOOR ? '−∞ дБ' : `${String(d).replace('-', '−')} дБ`; };

/* ───────────── Связь осей ───────────── */

/**
 * Правка оси i до значения v. Связанные оси двигаются пропорционально: размер ×k (k = v / было).
 * Если у оси было 0 — пропорцию не из чего взять, остальные получают то же значение.
 */
export function editVec(arr: readonly number[], i: number, v: number, linked: boolean): number[] {
  const out = [...arr];
  if (!linked) { out[i] = v; return out; }
  const was = arr[i] ?? 0;
  if (Math.abs(was) < 1e-9) return out.map(() => v);
  const k = v / was;
  return arr.map((x, j) => (j === i ? v : round(x * k, 6)));
}

/** По умолчанию оси связаны, если они сейчас равны (как цепочка в AE у равномерного масштаба). */
export const linkedByDefault = (arr: readonly number[]) => arr.every((x) => Math.abs(x - arr[0]!) < 1e-9);

/* ───────────── Перетаскивание по числу ───────────── */

/**
 * Значение поля после сдвига мыши на dx пикселей. Shift — в десять раз точнее, Alt — в десять раз грубее.
 * Если у поля есть диапазон, полный ход ≈ 300 пикселей, но не грубее одного шага на пиксель.
 */
export function scrubValue(start: number, dx: number, step: number, opts: { min?: number; max?: number; shift?: boolean; alt?: boolean } = {}): number {
  const range = opts.min !== undefined && opts.max !== undefined ? (opts.max - opts.min) / 300 : 0;
  const perPx = Math.max(step, range) * (opts.shift ? 0.1 : opts.alt ? 10 : 1);
  let v = start + dx * perPx;
  if (opts.min !== undefined) v = Math.max(opts.min, v);
  if (opts.max !== undefined) v = Math.min(opts.max, v);
  const digits = Math.max(0, Math.min(6, Math.ceil(-Math.log10(perPx)) + 1));
  return round(v, digits);
}

/* ───────────── Мини-кривая ───────────── */

/** Три деления оси значений: нижнее, среднее, верхнее. */
export const axisTicks = (lo: number, hi: number): number[] => [lo, (lo + hi) / 2, hi];

/** Положение значения на оси (0 — низ, 1 — верх) при пределах lo…hi. */
export const norm = (v: number, lo: number, hi: number) => (hi - lo < 1e-12 ? 0.5 : (v - lo) / (hi - lo));

/** Время клипа «м:сс» для подписей оси. */
export const clock = (t: number) => { const r = Math.round(t); return `${Math.floor(r / 60)}:${String(r % 60).padStart(2, '0')}`; };

/* ───────────── Файл клипа ───────────── */

export interface FileFacts { ext: string; sampleRate?: number; channels?: number; duration?: number }

/** `MP3 · 44,1 кГц · стерео · 3:21` — что известно о файле. */
export function clipLine(f: FileFacts): string {
  const parts: string[] = [f.ext ? f.ext.toUpperCase() : 'ФАЙЛ'];
  if (f.sampleRate) parts.push(`${String(round(f.sampleRate / 1000, 1)).replace('.', ',')} кГц`);
  if (f.channels) parts.push(f.channels === 1 ? 'моно' : f.channels === 2 ? 'стерео' : `${f.channels} кан.`);
  if (f.duration) parts.push(clock(f.duration));
  return parts.join(' · ');
}

/** Расширение файла из пути внутри проекта (пути в документе всегда через «/»). */
export const extOf = (file: string | null) => { const m = /\.([A-Za-z0-9]+)$/.exec(file ?? ''); return m ? m[1]!.toLowerCase() : ''; };

/* ───────────── Цвет ───────────── */

/** '#RRGGBB' → [r, g, b] 0…255. */
export const rgbOf = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) || 0) as [number, number, number];
export const hexOf = (rgb: readonly number[]) => `#${rgb.map((x) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0')).join('')}`.toUpperCase();

/**
 * Цвет, набранный руками: #RRGGBB, RRGGBB, #RGB, «255, 128, 0» или rgb(255 128 0). Возвращает '#RRGGBB' — тот же вид,
 * что в документе; null — не разобрали (значение не меняется).
 */
export function parseColor(text: string): string | null {
  const s = text.trim().toLowerCase();
  const hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/.exec(s)?.[1];
  if (hex) return `#${hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex}`.toUpperCase();
  const m = /^(?:rgb\s*\()?\s*(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})\s*\)?$/.exec(s);
  if (!m) return null;
  const rgb = [Number(m[1]), Number(m[2]), Number(m[3])];
  return rgb.every((x) => x <= 255) ? hexOf(rgb) : null;
}
