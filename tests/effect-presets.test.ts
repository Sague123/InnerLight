import { describe, expect, it } from 'vitest';
import { BASE_FX_PRESETS } from '../src/core/effect-presets.js';
import { checkValue, getSpec, listSpecs } from '../src/core/registry.js';

describe('пресеты эффектов', () => {
  it('у каждого эффекта 2–4 базовых пресета', () => {
    for (const s of listSpecs('effect').filter((spec) => spec.fx?.pipeline === 'legacy-hybrid')) {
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

import { fxPresetCommands, listBuiltInFxPresets } from '../src/core/effect-presets.js';
import { createProject } from '../src/core/defaults.js';
import { Store } from '../src/core/store.js';

describe('контракт FX 25A', () => {
  it('метаданные относятся к существующим типам и не обещают общий mix', () => {
    for (const spec of listSpecs('effect')) {
      expect(spec.fx, spec.type).toMatchObject({ version: 1, category: expect.any(String), enabled: true, mix: false, requirements: { api: 'webgl2', intermediate: 'rgba16f', depth: 'effect-specific' } });
      if (spec.fx?.pipeline === 'keying-multipass' || spec.fx?.pipeline === 'glow-multipass' || spec.fx?.pipeline === 'hlae-composite') expect(spec.fx).toMatchObject({ targets: ['layer'], alpha: 'premultiplied' });
      else if (spec.fx?.pipeline === 'motion-multipass') expect(spec.fx).toMatchObject({ targets: spec.type === 'motionBlur' ? ['layer'] : ['layer', 'shot-post'], alpha: 'premultiplied' });   // временной Motion Blur — только слой
      else if (spec.fx?.pipeline === 'distortion-multipass') expect(spec.fx).toMatchObject({ targets: ['layer', 'shot-post'], alpha: 'premultiplied' });
      else expect(spec.fx).toMatchObject({ targets: ['layer', 'shot-post'], alpha: 'legacy-per-effect' });
    }
    expect(listBuiltInFxPresets().every((p) => p.version === 2 && p.keyColorEncoding === 'screen')).toBe(true);   // форма пресета v2: явная кодировка keyColor
    expect(fxPresetCommands('missing', 'shots/a')).toBeNull();
    expect(listBuiltInFxPresets().filter((p) => p.id.startsWith('keying-')).map((p) => p.id).sort()).toEqual(['keying-blue-screen','keying-clean-edges','keying-green-screen','keying-hair-detail','keying-remove-black','keying-remove-white']);
    expect(listBuiltInFxPresets().filter((p) => ['deepGlow', 'lightStreaks', 'lightSweep', 'flashPro'].includes(p.items[0]!.type))).toHaveLength(11);
  });
  it('пресет — одна транзакция, Undo/Redo; права агента не обходятся', () => {
    const s = new Store(createProject({ duration: 3 }));
    expect(s.dispatch({ author: 'user', commands: [
      { type: 'add_shot', id: 'a', name: 'Шот', start: { s: 0 }, end: { s: 3 }, camera: false },
      { type: 'add_layer', shot: 'a', layer: { id: 't', type: 'text3d', name: 'Текст' } },
    ] }).ok).toBe(true);
    const path = 'shots/a/layers/t';
    const commands = fxPresetCommands('glow-gentle-v1', path)!;
    expect(s.startTask({ prompt: 'FX', marks: [] }).ok).toBe(true);
    expect(s.dispatch({ author: 'claude', commands }).ok).toBe(false);
    expect(s.doc.shots[0]!.layers[0]!.stack).toHaveLength(0);
    expect(s.dispatch({ author: 'user', commands }).ok).toBe(true);
    expect(s.doc.shots[0]!.layers[0]!.stack[0]).toMatchObject({ type: 'glow', enabled: true, params: { intensity: { value: 0.45 } } });
    expect(s.undo().ok).toBe(true);
    expect(s.doc.shots[0]!.layers[0]!.stack).toHaveLength(0);
    expect(s.redo().ok).toBe(true);
    expect(s.doc.shots[0]!.layers[0]!.stack).toHaveLength(1);
  });
});

import { TOOLS } from '../src/app/shared/claude-tools.js';
it('FX MCP экспортирует список и применение пресета', () => {
  expect(TOOLS.map((tool) => tool.name)).toEqual(expect.arrayContaining(['list_fx_presets', 'apply_fx_preset']));
});
