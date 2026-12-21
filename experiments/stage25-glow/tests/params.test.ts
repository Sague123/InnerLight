import { describe, expect, it } from 'vitest';
import { GLOW_PRESETS, GLOW_SPECS, applyPreset, toFxPresets, defaultsOf, normalizeParams, type EffectType } from '../src/params.js';

describe('параметры', () => {
  it('у Deep Glow есть все нужные параметры с диапазонами и умолчаниями', () => {
    const need = ['intensity', 'radius', 'tail', 'threshold', 'softness', 'saturation', 'core', 'hue', 'tint', 'coreColor', 'tailColor', 'gradient', 'blend', 'alphaMode', 'glowOnly', 'levels'];
    for (const k of need) expect(GLOW_SPECS.deepGlow.params[k], k).toBeDefined();
    for (const [k, s] of Object.entries(GLOW_SPECS.deepGlow.params)) {
      expect(s.label, k).toBeTruthy();
      if (s.type === 'number') { expect(s.min, k).toBeDefined(); expect(s.max, k).toBeDefined(); expect(s.default as number, k).toBeGreaterThanOrEqual(s.min!); expect(s.default as number, k).toBeLessThanOrEqual(s.max!); if (s.work) { expect(s.work[0], k).toBeGreaterThanOrEqual(s.min!); expect(s.work[1], k).toBeLessThanOrEqual(s.max!); } }
    }
  });
  it('числа и цвета анимируемы, enum / bool / levels — нет', () => {
    for (const [type, spec] of Object.entries(GLOW_SPECS)) for (const [k, s] of Object.entries(spec.params)) {
      const anim = s.type === 'number' || s.type === 'color';
      if (k === 'levels' || k === 'directions') expect(s.animatable, `${type}.${k}`).toBe(false);
      else expect(!!s.animatable, `${type}.${k}`).toBe(anim);
    }
  });
  it('normalizeParams прижимает к диапазонам и чинит мусор', () => {
    const p = normalizeParams('deepGlow', { radius: 9999, intensity: -3, levels: 11.4, blend: 'nope', tint: 'red', threshold: NaN, glowOnly: 'x' as unknown as boolean });
    expect(p.radius).toBe(200); expect(p.intensity).toBe(0); expect(p.levels).toBe(8);
    expect(p.blend).toBe('add'); expect(p.tint).toBe('#FFFFFF'); expect(p.threshold).toBe(0.8); expect(p.glowOnly).toBe(false);
  });
  it('defaultsOf согласуется со схемой', () => {
    for (const t of Object.keys(GLOW_SPECS) as EffectType[]) expect(normalizeParams(t, defaultsOf(t))).toEqual(defaultsOf(t));
  });
  it('пресеты Deep Glow: Soft Glow, Neon, Deep Glow, White Hot, Cinematic Bloom; значения внутри диапазонов', () => {
    const dg = GLOW_PRESETS.filter((p) => p.type === 'deepGlow');
    expect(dg.map((p) => p.name)).toEqual(['Soft Glow', 'Neon', 'Deep Glow', 'White Hot', 'Cinematic Bloom']);
    for (const p of dg) for (const [k, v] of Object.entries(p.params)) {
      const s = GLOW_SPECS.deepGlow.params[k]!;
      expect(s, `${p.name}.${k}`).toBeDefined();
      expect(normalizeParams('deepGlow', { [k]: v })[k], `${p.name}.${k}`).toEqual(v);
    }
  });
  it('пресеты Light Streaks: Anamorphic, Starburst; значения внутри диапазонов', () => {
    const ls = GLOW_PRESETS.filter((p) => p.type === 'lightStreaks');
    expect(ls.map((p) => p.name)).toEqual(['Anamorphic', 'Starburst']);
    for (const p of ls) for (const [k, v] of Object.entries(p.params)) { expect(GLOW_SPECS.lightStreaks.params[k], `${p.name}.${k}`).toBeDefined(); expect(normalizeParams('lightStreaks', { [k]: v })[k], `${p.name}.${k}`).toEqual(v); }
  });
  it('Light Streaks: нужные параметры есть, directions округляется до целого 1–6', () => {
    for (const k of ['length', 'angle', 'width', 'intensity', 'directions', 'falloff', 'color']) expect(GLOW_SPECS.lightStreaks.params[k], k).toBeDefined();
    expect(normalizeParams('lightStreaks', { directions: 3.6 }).directions).toBe(4);
    expect(normalizeParams('lightStreaks', { directions: 99 }).directions).toBe(6);
  });
  it('Light Sweep: параметры и пресеты Metallic Sweep / Text Reveal; все числа и цвет анимируемы', () => {
    for (const k of ['position', 'angle', 'width', 'softness', 'intensity', 'color', 'mode', 'maskByAlpha']) expect(GLOW_SPECS.lightSweep.params[k], k).toBeDefined();
    for (const [k, sp] of Object.entries(GLOW_SPECS.lightSweep.params)) if (sp.type === 'number') expect(sp.animatable, k).toBe(true);
    const ls = GLOW_PRESETS.filter((p) => p.type === 'lightSweep');
    expect(ls.map((p) => p.name)).toEqual(['Metallic Sweep', 'Text Reveal']);
    for (const p of ls) for (const [k, v] of Object.entries(p.params)) { expect(GLOW_SPECS.lightSweep.params[k], `${p.name}.${k}`).toBeDefined(); expect(normalizeParams('lightSweep', { [k]: v })[k], `${p.name}.${k}`).toEqual(v); }
    expect(GLOW_PRESETS.find((p) => p.id === 'text-reveal')!.params.mode).toBe('reveal');
  });
  it('Flash Pro: параметры и пресеты White Hit / Red Impact; интенсивность и цвет анимируемы', () => {
    for (const k of ['intensity', 'color', 'blend', 'maskByAlpha']) expect(GLOW_SPECS.flashPro.params[k], k).toBeDefined();
    expect(GLOW_SPECS.flashPro.params.intensity!.animatable).toBe(true); expect(GLOW_SPECS.flashPro.params.color!.animatable).toBe(true);
    const fl = GLOW_PRESETS.filter((p) => p.type === 'flashPro');
    expect(fl.map((p) => p.name)).toEqual(['White Hit', 'Red Impact']);
    for (const p of fl) for (const [k, v] of Object.entries(p.params)) { expect(GLOW_SPECS.flashPro.params[k], `${p.name}.${k}`).toBeDefined(); expect(normalizeParams('flashPro', { [k]: v })[k], `${p.name}.${k}`).toEqual(v); }
  });
  it('пресеты в форме реестра проекта (FxPreset): id уникальны и не пересекаются со старыми, параметры — значения из схемы, типы — не старые glow/bloom/flash', () => {
    const reg = toFxPresets(), ids = Object.values(reg).flat().map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length); expect(ids.length).toBe(GLOW_PRESETS.length);
    expect(Object.keys(reg).sort()).toEqual(['deepGlow', 'flashPro', 'lightStreaks', 'lightSweep']);
    for (const [type, list] of Object.entries(reg)) for (const p of list) {
      expect(p.items).toHaveLength(1); expect(p.items[0]!.type).toBe(type);
      for (const [k, v] of Object.entries(p.items[0]!.params)) expect(normalizeParams(type as EffectType, { [k]: v as number })[k], `${p.id}.${k}`).toEqual(v);
    }
    for (const old of ['glow', 'bloom', 'flash']) expect(reg[old]).toBeUndefined();
  });
  it('applyPreset накладывает поверх текущих и не смешивает типы', () => {
    const r = applyPreset('deepGlow', { glowOnly: true, hue: 30 }, GLOW_PRESETS.find((p) => p.id === 'neon')!);
    expect(r.glowOnly).toBe(true); expect(r.radius).toBe(22);
    expect(() => applyPreset('flashPro', {}, GLOW_PRESETS.find((p) => p.id === 'neon')!)).toThrow();
  });
});
