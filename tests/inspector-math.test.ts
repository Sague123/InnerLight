/** Чистая логика инспектора: дБ, проценты, связь осей, перетаскивание по числу, строка о файле клипа. */
import { describe, expect, it } from 'vitest';
import { getSpec } from '../src/core/registry.js';
import {
  axisTicks, clipLine, clock, dbLabel, dbToGain, DB_FLOOR, editVec, extOf, fmt, fromShown, gainToDb, linkedByDefault, norm, scrubValue, shownStep, toShown, unitOf,
} from '../src/app/renderer/inspector-math.js';

describe('показ значений', () => {
  const pct = { display: 'percent' as const };
  it('проценты: в документе 0…1, в поле 0…100', () => {
    expect(toShown(pct, 1)).toBe(100);
    expect(toShown(pct, 3.2)).toBe(320);
    expect(fromShown(pct, 50)).toBe(0.5);
    expect(fromShown(pct, toShown(pct, 0.337))).toBeCloseTo(0.337, 6);
    expect(unitOf({ ...pct, unit: 'x' })).toBe('%');
    expect(shownStep(pct)).toBe(1);
  });
  it('без display число остаётся как есть, единица — из реестра', () => {
    expect(toShown({}, 0.12345)).toBe(0.1235);
    expect(fromShown({}, 2.5)).toBe(2.5);
    expect(unitOf({ unit: 'с' })).toBe('с');
    expect(shownStep({ step: 5 })).toBe(5);
  });
  it('прозрачность и масштаб слоя из реестра показываются в процентах, размер у света и формы частиц связывается', () => {
    expect(getSpec('layer', 'text3d')!.params.opacity!.display).toBe('percent');
    expect(getSpec('layer', 'text3d')!.params.scale!.display).toBe('percent');
    expect(getSpec('layer', 'light')!.params.size!.link).toBe(true);
    expect(getSpec('module', 'shape')!.params.size!.link).toBe(true);
  });
  it('подписи на осях без хвоста нулей', () => {
    expect(fmt(3.2)).toBe('3.2');
    expect(fmt(100, 1)).toBe('100');
    expect(fmt(0.12345, 0.001)).toBe('0.123');
  });
});

describe('громкость в дБ', () => {
  it('0 дБ — множитель 1, −6 дБ — около половины, +6 дБ — около двух', () => {
    expect(gainToDb(1)).toBe(0);
    expect(dbToGain(0)).toBe(1);
    expect(dbToGain(-6)).toBeCloseTo(0.5012, 3);
    expect(gainToDb(2)).toBeCloseTo(6.02, 2);
  });
  it('ноль и всё тише пола — тишина (−∞), туда и обратно', () => {
    expect(gainToDb(0)).toBe(DB_FLOOR);
    expect(dbToGain(DB_FLOOR)).toBe(0);
    expect(dbToGain(-90)).toBe(0);
    expect(dbLabel(0)).toBe('−∞ дБ');
    expect(dbLabel(1)).toBe('0 дБ');
    expect(dbLabel(0.5)).toBe('−6.02 дБ');
  });
  it('усиление не выше максимума клипа (×4)', () => {
    expect(dbToGain(40)).toBe(4);
  });
  it('туда и обратно без дрейфа', () => {
    for (const g of [0.1, 0.25, 0.7, 1, 1.5, 3.9]) expect(dbToGain(gainToDb(g))).toBeCloseTo(g, 2);
  });
});

describe('связь осей', () => {
  it('связанные оси растут пропорционально', () => {
    expect(editVec([1, 1], 0, 2, true)).toEqual([2, 2]);
    expect(editVec([1, 2], 1, 4, true)).toEqual([2, 4]);
    expect(editVec([1, 2, 3], 2, 6, true)).toEqual([2, 4, 6]);
  });
  it('несвязанные — каждая сама по себе', () => {
    expect(editVec([1, 2], 0, 5, false)).toEqual([5, 2]);
  });
  it('если у оси был ноль, пропорции нет — остальные берут то же значение', () => {
    expect(editVec([0, 3], 0, 2, true)).toEqual([2, 2]);
  });
  it('по умолчанию связаны только равные оси', () => {
    expect(linkedByDefault([1, 1])).toBe(true);
    expect(linkedByDefault([1, 1, 1])).toBe(true);
    expect(linkedByDefault([1, 2])).toBe(false);
  });
});

describe('перетаскивание по числу', () => {
  it('сдвиг на пиксель — один шаг; Shift точнее, Alt грубее', () => {
    expect(scrubValue(10, 5, 1)).toBe(15);
    expect(scrubValue(10, 5, 1, { shift: true })).toBeCloseTo(10.5, 6);
    expect(scrubValue(10, 5, 1, { alt: true })).toBe(60);
  });
  it('границы поля не пробиваются', () => {
    expect(scrubValue(95, 50, 1, { min: 0, max: 100 })).toBe(100);
    expect(scrubValue(5, -50, 1, { min: 0, max: 100 })).toBe(0);
    expect(scrubValue(1, -5, 0.01, { min: 0 })).toBe(0.95);
  });
  it('у поля с диапазоном полный ход около 300 пикселей', () => {
    expect(scrubValue(0, 300, 0.001, { min: 0, max: 1 })).toBeCloseTo(1, 2);
  });
  it('результат без хвоста плавающей точки', () => {
    expect(scrubValue(0.1, 2, 0.1)).toBe(0.3);
  });
});

describe('кривая и строка о файле', () => {
  it('деления оси: низ, середина, верх; положение значения', () => {
    expect(axisTicks(1, 3.2)).toEqual([1, 2.1, 3.2]);
    expect(norm(2, 0, 4)).toBe(0.5);
    expect(norm(5, 5, 5)).toBe(0.5);
  });
  it('время на оси: м:сс, до ближайшей секунды (0.9999 с — это секунда)', () => {
    expect(clock(0)).toBe('0:00');
    expect(clock(61.4)).toBe('1:01');
    expect(clock(0.99998)).toBe('0:01');
  });
  it('строка о файле: формат · частота · каналы · длина', () => {
    expect(clipLine({ ext: 'mp3', sampleRate: 44100, channels: 2, duration: 201 })).toBe('MP3 · 44,1 кГц · стерео · 3:21');
    expect(clipLine({ ext: 'wav', sampleRate: 48000, channels: 1, duration: 1 })).toBe('WAV · 48 кГц · моно · 0:01');
    expect(clipLine({ ext: 'flac' })).toBe('FLAC');
    expect(clipLine({ ext: '' })).toBe('ФАЙЛ');
  });
  it('расширение из пути внутри проекта', () => {
    expect(extOf('media/Мой трек (2).MP3')).toBe('mp3');
    expect(extOf(null)).toBe('');
    expect(extOf('media/noext')).toBe('');
  });
});
