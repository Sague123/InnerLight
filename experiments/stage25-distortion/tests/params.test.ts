import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLOCK_PARAM, DISTORTION_SPECS, EFFECT_TYPES, defaultsOf, normalizeParams, type EffectType } from '../src/params.js';

/** Что ГОВОРИТ задание: параметры каждого эффекта. */
const REQUIRED: Record<string, string[]> = {
  turbulentDisplace: ['amount', 'scale', 'complexity', 'evolution', 'seed'],
  waveWarp: ['amplitude', 'wavelength', 'direction', 'phase', 'speed'],
  ripple: ['center', 'radius', 'frequency', 'decay'],
  bulgePinch: ['center', 'radius', 'strength'],
  twirl: ['center', 'radius', 'angle'],
  displacementMap: ['channelX', 'channelY', 'amount', 'reference', 'edge'],
};

describe('схема параметров', () => {
  it('шесть эффектов, обязательные параметры из задания на месте', () => {
    expect(EFFECT_TYPES).toEqual(Object.keys(REQUIRED));
    for (const [t, keys] of Object.entries(REQUIRED)) for (const k of keys) expect(DISTORTION_SPECS[t as EffectType].params[k], `${t}.${k}`).toBeTruthy();
  });
  it('у каждого параметра есть подпись и подсказка (hint), рабочий диапазон внутри допустимого', () => {
    for (const t of EFFECT_TYPES) for (const [k, s] of Object.entries(DISTORTION_SPECS[t].params)) {
      expect(s.label.length, `${t}.${k} label`).toBeGreaterThan(0);
      expect(s.hint && s.hint.length > 8, `${t}.${k} hint`).toBe(true);
      if (s.work) { expect(s.work[0]).toBeGreaterThanOrEqual(s.min ?? -Infinity); expect(s.work[1]).toBeLessThanOrEqual(s.max ?? Infinity); expect(s.work[0]).toBeLessThan(s.work[1]); }
      if (s.type === 'number') { expect(s.default as number).toBeGreaterThanOrEqual(s.min!); expect(s.default as number).toBeLessThanOrEqual(s.max!); }
      if (s.type === 'enum') expect(s.options).toContain(s.default);
    }
  });
  it('анимируемость: числа и векторы — да; enum, text и сид — нет', () => {
    for (const t of EFFECT_TYPES) for (const [k, s] of Object.entries(DISTORTION_SPECS[t].params)) {
      if (s.type === 'enum' || s.type === 'text') expect(s.animatable, `${t}.${k}`).toBe(false);
      else if (k === 'seed') expect(s.animatable).toBe(false);
      else expect(s.animatable, `${t}.${k}`).toBe(true);
    }
    expect(DISTORTION_SPECS.turbulentDisplace.params.evolution!.animatable).toBe(true);
    expect(DISTORTION_SPECS.ripple.params.radius!.animatable).toBe(true);
  });
  it('длины в px@1080 помечены единицей, углы в градусах', () => {
    for (const [t, k] of [['turbulentDisplace', 'amount'], ['turbulentDisplace', 'scale'], ['waveWarp', 'amplitude'], ['waveWarp', 'wavelength'], ['ripple', 'radius'], ['ripple', 'amplitude'], ['bulgePinch', 'radius'], ['twirl', 'radius'], ['displacementMap', 'amount']] as const)
      expect(DISTORTION_SPECS[t].params[k]!.unit, `${t}.${k}`).toBe('px @1080');
    expect(DISTORTION_SPECS.twirl.params.angle!.unit).toBe('°');
    expect(DISTORTION_SPECS.waveWarp.params.direction!.unit).toBe('°');
  });
  it('у каждого эффекта есть края, часы и главные параметры; Displacement Map хранит ссылку на слой как text', () => {
    for (const t of EFFECT_TYPES) {
      const p = DISTORTION_SPECS[t].params;
      expect(p.edge!.options).toEqual(['clamp', 'mirror', 'transparent', 'wrap']);
      expect(p.clock).toBe(CLOCK_PARAM);
      expect(Object.values(p).filter((s) => s.tier === 'main').length).toBeGreaterThanOrEqual(3);
    }
    expect(DISTORTION_SPECS.displacementMap.params.reference!.type).toBe('text');
  });
  it('defaults проходят нормализацию без изменений, мусор прижимается', () => {
    for (const t of EFFECT_TYPES) expect(normalizeParams(t, defaultsOf(t))).toEqual(defaultsOf(t));
    const p = normalizeParams('turbulentDisplace', { amount: -5, complexity: 99, seed: 12345.6, edge: 'nope', offset: [1e9, NaN] as never });
    expect(p.amount).toBe(0); expect(p.complexity).toBe(8); expect(p.seed).toBe(9999); expect(p.edge).toBe('clamp'); expect(p.offset).toEqual([20000, 0]);
    expect(normalizeParams('displacementMap', { channelX: 'luma', reference: 7 as never }).reference).toBe('');
  });
  it('не дублирует и не подменяет существующие effect-типы реестра (displace, goo, chromatic…)', () => {
    const reg = readFileSync(path.resolve(__dirname, '../../../src/core/registry.ts'), 'utf8');
    for (const t of EFFECT_TYPES) expect(reg.includes(`['${t}'`), t).toBe(false);
    for (const t of ['displace', 'goo', 'chromatic']) expect(EFFECT_TYPES as string[]).not.toContain(t);
  });
});
