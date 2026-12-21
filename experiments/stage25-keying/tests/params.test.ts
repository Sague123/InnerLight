import { describe, expect, it } from 'vitest';
import { KEYING_PRESETS, KEYING_SPECS, LIMITS, applyPreset, defaultsOf, normalizeParams, type KeyerType } from '../src/params.js';

const types = Object.keys(KEYING_SPECS) as KeyerType[];

describe('параметры', () => {
  it('умолчания лежат в допустимых и рабочих диапазонах', () => {
    for (const t of types) for (const [k, s] of Object.entries(KEYING_SPECS[t].params)) {
      if (s.type !== 'number') continue;
      const d = s.default as number;
      expect(d, `${t}.${k}`).toBeGreaterThanOrEqual(s.min!);
      expect(d, `${t}.${k}`).toBeLessThanOrEqual(s.max!);
      if (s.work) {
        expect(s.work[0], `${t}.${k} work`).toBeGreaterThanOrEqual(s.min!);
        expect(s.work[1], `${t}.${k} work`).toBeLessThanOrEqual(s.max!);
        expect(d, `${t}.${k} умолчание в рабочем диапазоне`).toBeGreaterThanOrEqual(s.work[0] - 1e-9);
        expect(d, `${t}.${k} умолчание в рабочем диапазоне`).toBeLessThanOrEqual(s.work[1] + 1e-9);
      }
    }
  });
  it('нормализация: клэмп, enum, цвет, мусор → умолчание', () => {
    const p = normalizeParams('chromaKey', { tolerance: 7, softness: -1, output: 'bogus', keyColor: 'red', feather: Number.NaN, shrinkGrow: -999, space: 'srgb' });
    expect(p.tolerance).toBe(1); expect(p.softness).toBe(0); expect(p.output).toBe('composite'); expect(p.keyColor).toBe('#00B140');
    expect(p.feather).toBe(0); expect(p.shrinkGrow).toBe(-LIMITS.morphRadius); expect(p.space).toBe('srgb');
    expect(Object.keys(normalizeParams('lumaKey', { bogus: 1 }))).not.toContain('bogus');
    expect(defaultsOf('colorKey').invert).toBe(false);
  });
  it('пределы реализации совпадают с границами циклов шейдеров', () => {
    expect(KEYING_SPECS.chromaKey.params.shrinkGrow!.max).toBe(16);
    expect(KEYING_SPECS.chromaKey.params.feather!.max).toBe(16);
    expect(LIMITS.blurTaps).toBe(3 * LIMITS.featherSigma);
  });
  it('пресеты: только существующие параметры, значения валидны, применяются к своему типу', () => {
    expect(KEYING_PRESETS.map((p) => p.name)).toEqual(['Green Screen', 'Blue Screen', 'Remove Black', 'Remove White', 'Clean Edges', 'Hair Detail']);
    for (const pr of KEYING_PRESETS) {
      for (const k of Object.keys(pr.params)) expect(KEYING_SPECS[pr.type].params, `${pr.name}.${k}`).toHaveProperty(k);
      const out = applyPreset(pr.type, {}, pr);
      for (const [k, v] of Object.entries(pr.params)) expect(out[k], `${pr.name}.${k}`).toBe(typeof v === 'string' && /^#/.test(v) ? v.toUpperCase() : v);
      expect(() => applyPreset(pr.type === 'chromaKey' ? 'lumaKey' : 'chromaKey', {}, pr)).toThrow();
    }
  });
  it('Clean Edges и Hair Detail не затирают цвет фона', () => {
    for (const id of ['clean-edges', 'hair-detail']) expect(KEYING_PRESETS.find((p) => p.id === id)!.params).not.toHaveProperty('keyColor');
    const cur = { keyColor: '#123456' };
    expect(applyPreset('chromaKey', cur, KEYING_PRESETS.find((p) => p.id === 'hair-detail')!).keyColor).toBe('#123456');
  });
});
