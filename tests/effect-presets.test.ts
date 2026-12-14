import { describe, expect, it } from 'vitest';
import { BASE_FX_PRESETS } from '../src/core/effect-presets.js';
import { checkValue, getSpec, listSpecs } from '../src/core/registry.js';

describe('пресеты эффектов', () => {
  it('у каждого эффекта 2–4 базовых пресета', () => {
    for (const s of listSpecs('effect')) {
      const n = BASE_FX_PRESETS[s.type]?.length ?? 0;
      expect(n, s.type).toBeGreaterThanOrEqual(2);
      expect(n, s.type).toBeLessThanOrEqual(4);
    }
  });
  it('значения пресетов проходят проверку реестра', () => {
    const ids = new Set<string>();
    for (const list of Object.values(BASE_FX_PRESETS)) for (const p of list) {
      expect(ids.has(p.id), p.id).toBe(false);
      ids.add(p.id);
      for (const it of p.items) {
        const spec = getSpec('effect', it.type);
        expect(spec, it.type).toBeDefined();
        for (const [k, v] of Object.entries(it.params)) {
          expect(spec!.params[k], `${p.id}.${k}`).toBeDefined();
          expect(checkValue(spec!.params[k]!, v), `${p.id}.${k}`).toBeNull();
        }
      }
    }
  });
  it('новые эффекты и параметры в реестре', () => {
    for (const t of ['glitch', 'echo', 'mirror', 'pixelate']) expect(getSpec('effect', t), t).toBeDefined();
    expect(getSpec('effect', 'grade')!.params.lift).toBeDefined();
    expect(getSpec('effect', 'glow')!.params.blend!.options).toContain('screen');
    expect(getSpec('effect', 'letterbox')!.params.offset).toBeDefined();
  });
});

import { MATERIAL_PRESETS } from '../src/core/material-presets.js';
describe('пресеты материала', () => {
  it('все 8 есть и проходят проверку реестра', () => {
    expect(MATERIAL_PRESETS.map((p) => p.id)).toEqual(['chrome', 'gold', 'plastic', 'glass', 'water', 'neon', 'pearl', 'toon']);
    const spec = getSpec('material', 'material')!;
    for (const p of MATERIAL_PRESETS) for (const [k, v] of Object.entries(p.params)) {
      expect(spec.params[k], `${p.id}.${k}`).toBeDefined();
      expect(checkValue(spec.params[k]!, v), `${p.id}.${k}`).toBeNull();
    }
  });
});
