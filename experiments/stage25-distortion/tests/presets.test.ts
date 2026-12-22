import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkExpr, evalExpr, type ExprScope } from '../../../src/core/expr.js';
import { evalKeys, type Anchor, type TimeRef } from '../src/bind.js';
import { DISTORTION_SPECS, EFFECT_TYPES, normalizeParams, type EffectType } from '../src/params.js';
import { ctxOf, planChain } from '../src/plan.js';
import { buildPreset, launchOps, paramsAt, PRESET_DEFAULTS, PRESET_IDS, toFxPresets } from '../src/presets.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const scope = (t: number, value: number | number[] = 0): ExprScope => ({ value, t, real: t, local: t, dur: 10, bpm: 120, downbeat: 0, beatsPerBar: 4, fps: 30, seed: 0, events: () => [], marker: () => NaN, noise: () => 0 });
const ev = (expr: string, t: number, value: unknown) => evalExpr(expr, scope(t, value as number | number[]));
const ctx = ctxOf(1920, 1080, 'final');
const chainOf = (items: { type: string; params: Record<string, unknown> }[]) => planChain(items as never, ctx);

describe('набор пресетов', () => {
  it('пять заявленных пресетов с точными названиями', () => {
    expect(PRESET_IDS).toEqual(['heat-haze', 'shockwave', 'liquid-warp', 'beat-distortion', 'lens-warp']);
    expect(PRESET_IDS.map((id) => buildPreset(id).preset.name)).toEqual(['Heat Haze', 'Shockwave', 'Liquid Warp', 'Beat Distortion', 'Lens Warp']);
  });
  it('форма реестра пресетов; id с префиксом distortion- не пересекаются с существующими', () => {
    const reg = readFileSync(path.join(here, '../../../src/core/effect-presets.ts'), 'utf8');
    for (const id of PRESET_IDS) { const p = buildPreset(id).preset; expect(p.id).toBe(`distortion-${id}`); expect(reg.includes(`'${p.id}'`)).toBe(false); expect(p.items.length).toBeGreaterThan(0); }
    const f = toFxPresets();
    expect(Object.keys(f).sort()).toEqual(['bulgePinch', 'ripple', 'turbulentDisplace', 'waveWarp']);
    expect(Object.values(f).flat().length).toBe(5);
  });
  it('все параметры известны схеме и лежат в её диапазонах (нормализация ничего не меняет)', () => {
    for (const id of PRESET_IDS) for (const intensity of [0.25, 1, 3, 1e6]) for (const it of buildPreset(id, { intensity }).preset.items) {
      expect(EFFECT_TYPES).toContain(it.type);
      const norm = normalizeParams(it.type as EffectType, it.params as never);
      for (const k of Object.keys(it.params)) { expect(DISTORTION_SPECS[it.type as EffectType].params[k], `${id}.${it.type}.${k}`).toBeTruthy(); expect(norm[k]).toEqual(it.params[k]); }
    }
  });
  it('привязки ссылаются на существующие эффекты и АНИМИРУЕМЫЕ параметры, выражения компилируются', () => {
    for (const id of PRESET_IDS) {
      const b = buildPreset(id);
      for (const bd of b.bindings) {
        const it = b.preset.items[bd.item]!, spec = DISTORTION_SPECS[it.type as EffectType].params[bd.param]!;
        expect(spec, `${id}.${bd.param}`).toBeTruthy(); expect(spec.animatable).toBe(true);
        if (bd.kind === 'expr') expect(checkExpr(bd.expr), bd.expr).toBeNull();
      }
    }
  });
});

describe('поведение до и после запуска', () => {
  const hits: Anchor[] = [{ marker: 'k1', at: 1 }, { marker: 'k2', at: 2.5 }];
  const live = (id: string, marks: Record<string, number>) => { const b = buildPreset(id), l = launchOps(b, hits); return { b, l, at: (t: number) => paramsAt(b, l, t, (r: TimeRef) => ('s' in r ? r.s : 'marker' in r ? marks[r.marker]! + r.offset : NaN), ev) }; };
  const marks = { k1: 1, k2: 2.5 };

  it('непрерывные пресеты (Heat Haze, Liquid Warp, Lens Warp) искажают сразу, без ударов; ударные в покое — тождество', () => {
    for (const id of PRESET_IDS) {
      const b = buildPreset(id);
      expect(chainOf(b.preset.items).identity, `${id} в покое`).toBe(b.continuous ? false : true);
      expect(PRESET_DEFAULTS[id]!.continuous).toBe(b.continuous);
    }
    expect(buildPreset('lens-warp').bindings).toEqual([]);
    expect(launchOps(buildPreset('heat-haze'), []).keys).toEqual([]);                  // удары не нужны
  });
  it('Heat Haze: время и сдвиг шума — выражения; узор поднимается: сдвиг растёт вверх по времени', () => {
    const { l, at } = live('heat-haze', marks);
    expect(l.exprs.map((e) => e.param).sort()).toEqual(['offset', 'time']);
    expect(at(0).at(0)!.params.time).toBe(0); expect(at(2).at(0)!.params.time).toBe(2);
    expect(at(2).at(0)!.params.offset).toEqual([0, -180]);
  });
  it('Shockwave: радиус растёт на каждый удар и сбрасывается; амплитуда пиком в момент удара; затем всё гаснет', () => {
    const { at } = live('shockwave', marks);
    const r = (t: number) => at(t)[0]!.params.radius as number, amp = (t: number) => at(t)[0]!.params.amplitude as number;
    expect(r(0.5)).toBe(0); expect(r(1)).toBeCloseTo(0, 6); expect(r(1.35)).toBeCloseTo(850, 3); expect(r(1.7)).toBeCloseTo(1700, 3);
    expect(r(2.2)).toBeCloseTo(1700, 3);                                                // держится до следующего удара
    expect(r(2.5)).toBeCloseTo(0, 6); expect(r(2.85)).toBeCloseTo(850, 3);              // второй удар — снова с нуля
    expect(amp(0.9)).toBe(0); expect(amp(1.1)).toBeCloseTo(64, 6); expect(amp(1.2)).toBeCloseTo(64, 6); expect(amp(1.71)).toBeCloseTo(0, 6); expect(amp(1.5)).toBeLessThan(64); expect(amp(1.5)).toBeGreaterThan(0);
    expect(chainOf(at(1.1)).identity).toBe(false); expect(chainOf(at(2.2)).identity).toBe(true);   // амплитуда ушла в 0 раньше следующего удара
    expect(chainOf(at(0.5)).identity).toBe(true);
  });
  it('Beat Distortion: сила и линза бьют пиком ровно в момент удара и затухают; время — выражение', () => {
    const { at, l } = live('beat-distortion', marks);
    const amount = (t: number) => at(t)[0]!.params.amount as number;
    expect(amount(0.99)).toBeCloseTo(0, 1); expect(amount(1)).toBeCloseTo(46, 6); expect(amount(1.1)).toBeLessThan(46); expect(amount(1.1)).toBeGreaterThan(amount(1.3));
    expect(amount(1.5)).toBeLessThan(1e-6);
    expect(l.exprs).toEqual([{ item: 0, param: 'time', expr: 't' }]);
    expect(chainOf(at(1.02)).identity).toBe(false); expect(chainOf(at(2)).identity).toBe(true);
  });
  it('удар привязан к МЕТКЕ: сдвиг метки двигает пик; ключи идут по возрастанию времени, даже при близких ударах', () => {
    const b = buildPreset('beat-distortion'), near: Anchor[] = [{ marker: 'a', at: 1 }, { marker: 'b', at: 1.1 }, { s: 3 } as Anchor];
    const ops = launchOps(b, near);
    for (const op of ops.keys) {
      const abs = op.keys.map((k) => ('s' in k.time ? k.time.s : 'marker' in k.time ? (k.time.marker === 'a' ? 1 : 1.1) + k.time.offset : NaN));
      for (let i = 1; i < abs.length; i++) expect(abs[i]!, `${op.param}`).toBeGreaterThan(abs[i - 1]!);
    }
    const one = launchOps(b, [{ marker: 'k1', at: 1 }]).keys[0]!.keys;
    const at = (marker: number, t: number) => evalKeys(one, t, (r) => ('marker' in r ? marker + r.offset : 's' in r ? r.s : NaN));
    expect(at(1, 1)).toBeCloseTo(46, 6); expect(at(4, 4)).toBeCloseTo(46, 6); expect(at(4, 1)).toBeCloseTo(0, 6);
    expect(one.every((k) => 'marker' in k.time)).toBe(true);
  });
  it('интенсивность и затухание масштабируют силу и огибающую; значения прижимаются к схеме', () => {
    expect(buildPreset('beat-distortion', { intensity: 0.5 }).bindings.find((x) => x.item === 0 && x.param === 'amount' && x.kind === 'hit')).toMatchObject({ peak: 23 });
    const slow = buildPreset('beat-distortion', { decay: 0.7 }).bindings.find((x) => x.kind === 'hit')!;
    expect((slow as { release: number }).release).toBeCloseTo(0.7, 9);
    expect(buildPreset('heat-haze', { intensity: 1e6 }).preset.items[0]!.params.amount).toBe(DISTORTION_SPECS.turbulentDisplace.params.amount!.max);
  });
  it('в моменты предпросмотра каждый пресет заметно искажает кадр (не тождество)', () => {
    for (const id of PRESET_IDS) { const { at, b } = live(id, marks); const t = (b.continuous ? 0 : 1) + b.previewTime; expect(chainOf(at(t)).identity, id).toBe(false); }
  });
});
