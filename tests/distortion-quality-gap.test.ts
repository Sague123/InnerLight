import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { frameQualityGap, gapSummary, previewGap } from '../src/core/distortion/quality.js';
import { evaluate } from '../src/core/evaluate.js';
import { Store } from '../src/core/store.js';

describe('Distortion: чем превью отличается от финала (метка во вьюпорте)', () => {
  it('шум с 8 октавами: превью — 4 октавы и сглаживание ×1, финал — 8 октав и ×2', () => {
    expect(previewGap('turbulentDisplace', { amount: 40, complexity: 8 }, 1920, 1080)).toEqual({ type: 'turbulentDisplace', aa: [1, 2], octaves: [4, 8] });
  });
  it('2 октавы шума: превью и финал отличаются только сглаживанием', () => {
    const g = previewGap('turbulentDisplace', { amount: 40, complexity: 2 }, 1920, 1080);
    expect(g).toEqual({ type: 'turbulentDisplace', aa: [1, 2] });
  });
  it('волна, рябь, линза, твист и карта смещения — сглаживание; жёсткое сжатие — до ×3 в финале', () => {
    for (const type of ['waveWarp', 'ripple', 'bulgePinch', 'twirl']) {
      const g = previewGap(type, { amount: 30, strength: 0.5, angle: 90, radius: 0.5 } as never, 1920, 1080);
      expect(g?.aa[0], type).toBe(1); expect(g?.aa[1], type).toBeGreaterThanOrEqual(2);
    }
  });
  it('нулевая сила — эффект тождествен, метки нет; чужие эффекты не считаются', () => {
    expect(previewGap('turbulentDisplace', { amount: 0 }, 1920, 1080)).toBeNull();
    expect(previewGap('blur', { amount: 0.5 }, 1920, 1080)).toBeNull();
    expect(previewGap('chromaKey', {}, 1920, 1080)).toBeNull();
  });
  it('кадр: считаются только включённые эффекты видимых шотов; сводка называет, что проще', () => {
    const s = new Store(createProject({ duration: 4, w: 1920, h: 1080 }));
    expect(s.dispatch({ author: 'user', commands: [
      { type: 'add_shot', id: 's', name: 's', start: { s: 0 }, end: { s: 4 }, camera: false },
      { type: 'add_layer', shot: 's', layer: { id: 'a', name: 'a', type: 'text3d' } },
      { type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'w', type: 'waveWarp', params: {} } },
      { type: 'add_stack', target: 'shots/s/layers/a', item: { id: 't', type: 'turbulentDisplace', params: { complexity: 8 } } },
      { type: 'set_stack', target: 'shots/s/layers/a', item: 't', enabled: false },
      { type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'b', type: 'blur', params: {} } },
    ] as never }).ok).toBe(true);
    let gap = frameQualityGap(evaluate(s.doc, 1), 1920, 1080);
    expect(gap.effects).toBe(1);                                    // волна; выключенный шум и blur — нет
    expect(gapSummary(gap)).toBe('сглаживание ×1 вместо ×2');
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_stack', target: 'shots/s/layers/a', item: 't', enabled: true }] as never }).ok).toBe(true);
    gap = frameQualityGap(evaluate(s.doc, 1), 1920, 1080);
    expect(gap.effects).toBe(2);
    expect(gapSummary(gap)).toBe('сглаживание ×1 вместо ×2, 4 из 8 октав шума');
    expect(frameQualityGap(evaluate(s.doc, 5), 1920, 1080).effects).toBe(0);    // за пределами клипа кадра с эффектами нет
  });
});
