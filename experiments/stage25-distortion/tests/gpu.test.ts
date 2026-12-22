/** GLSL ↔ CPU попиксельно (SwiftShader — программный рендерер, не физический GPU): все эффекты × края × качество, нечётные размеры. */
import { afterAll, describe, expect, it } from 'vitest';
import { closeGpu, gpu, parity, testFrame, testMap } from './helpers.js';
import { EDGES, type EffectType, type ParamValues } from '../src/params.js';
import { ctxOf, planChain, planEffect, type Quality } from '../src/plan.js';
import { FX_HEAD, FX_PASSES } from '../src/glsl.js';

afterAll(closeGpu);
const W = 193, H = 107, src = testFrame(W, H), map = testMap(101, 59);

describe('GLSL: компиляция', () => {
  it('все шейдеры компилируются без ошибок; один проход на эффект', async () => {
    const g = await gpu();
    expect(g, 'нужен безголовый Chromium (WebGL2, SwiftShader)').toBeTruthy();
    expect(await g!.compileAll()).toEqual([]);
    expect(Object.keys(FX_PASSES).sort()).toEqual(['dBulge', 'dMap', 'dRipple', 'dTurb', 'dTwirl', 'dWave']);
    expect(FX_HEAD).toContain('uniform sampler2D tex');
  });
});

const CASES: [string, EffectType, Partial<ParamValues>][] = [
  ['turbulent', 'turbulentDisplace', { amount: 60, scale: 120, complexity: 3.4, seed: 5, evolution: 1.3, speed: 0.5, time: 2.2, balance: 0.3, offset: [200, -90] }],
  ['turbulent 8 октав', 'turbulentDisplace', { amount: 30, scale: 40, complexity: 8, roughness: 0.65, seed: 777, evolution: -3.7 }],
  ['wave sine', 'waveWarp', { amplitude: 40, wavelength: 260, direction: 33, phase: 40, speed: 0.8, time: 1.3, origin: [0.3, 0.6] }],
  ['wave triangle продольная', 'waveWarp', { amplitude: 30, wavelength: 180, direction: -120, shape: 'triangle', displacement: 'longitudinal', time: 0.37 }],
  ['ripple', 'ripple', { radius: 650, amplitude: 36, frequency: 16, decay: 1.2, width: 80, center: [0.35, 0.55] }],
  ['ripple скорость фронта', 'ripple', { radius: 100, frontSpeed: 900, time: 0.6, amplitude: 50, decay: 0 }],
  ['bulge', 'bulgePinch', { radius: 520, strength: 0.8, center: [0.4, 0.5] }],
  ['pinch', 'bulgePinch', { radius: 700, strength: -1, center: [0.6, 0.4] }],
  ['twirl', 'twirl', { radius: 600, angle: 270, center: [0.45, 0.55] }],
  ['twirl сильный', 'twirl', { radius: 800, angle: -1200 }],
  ['map red/green', 'displacementMap', { amount: 70 }],
  ['map luma/alpha tile', 'displacementMap', { amount: -45, channelX: 'luma', channelY: 'alpha', mapFit: 'tile', mid: 0.4 }],
  ['map center blue', 'displacementMap', { amount: 55, channelX: 'blue', channelY: 'none', mapFit: 'center', balance: -0.4 }],
];

describe('GLSL ↔ CPU: каждый эффект, каждые края, превью и финал', () => {
  for (const [name, type, p] of CASES) for (const edge of EDGES) for (const q of ['preview', 'final'] as Quality[]) {
    it(`${name} · ${edge} · ${q}`, async () => {
      const g = (await gpu())!;
      const pl = planEffect(type, { ...p, edge }, ctxOf(W, H, q, 30), { mapSize: [map.w, map.h] });
      expect(pl.identity).toBe(false);
      const r = await parity(pl.passes, { src, map }, g);
      expect(r.diff.max / r.peak, `max=${r.diff.max} peak=${r.peak}`).toBeLessThan(2e-4);
    });
  }
});

describe('GLSL: цепочка, воспроизводимость', () => {
  it('цепочка из трёх эффектов (поток src → c0 → c1 → out) совпадает с CPU', async () => {
    const g = (await gpu())!;
    const ch = planChain([
      { type: 'waveWarp', params: { amplitude: 24, time: 0.7 } }, { type: 'turbulentDisplace', params: { amount: 20, seed: 2 } }, { type: 'bulgePinch', params: { strength: 0.5 } },
    ], ctxOf(W, H, 'final'));
    expect(ch.passes.length).toBe(3); expect(ch.passes.map((p) => p.output)).toEqual(['c0', 'c1', 'out']);
    const r = await parity(ch.passes, { src }, g);
    expect(r.diff.max / r.peak).toBeLessThan(3e-4);
  });
  it('тот же план дважды на GPU — побитово те же значения', async () => {
    const g = (await gpu())!, pl = planEffect('turbulentDisplace', { amount: 80, scale: 60, complexity: 5, seed: 12 }, ctxOf(W, H, 'final'));
    const a = await g.run(pl.passes, { src }), b = await g.run(pl.passes, { src });
    expect(Buffer.from(a.out.data.buffer).equals(Buffer.from(b.out.data.buffer))).toBe(true);
  });
  it('идентичный эффект на GPU даёт точную копию входа', async () => {
    const g = (await gpu())!;
    for (const [t, p] of [['bulgePinch', { strength: 0 }], ['waveWarp', { amplitude: 0 }], ['twirl', { angle: 0 }]] as const) {
      const pl = planEffect(t, p, ctxOf(W, H, 'final'));
      const o = (await g.run(pl.passes, { src })).out;
      let m = 0; for (let i = 0; i < o.data.length; i++) m = Math.max(m, Math.abs(o.data[i]! - src.data[i]!));
      expect(m, t).toBeLessThan(1e-30);              // побитово, кроме денормалов (GPU сбрасывает их в 0)
    }
  });
  it('половинная точность (RGBA16F-цели) тоже работает: отличие от float32 в пределах точности half', async () => {
    const { launchGpu } = await import('../src/gpu-runner.js');
    const h = await launchGpu({ half: true });
    if (!h) return;
    try {
      const g = (await gpu())!, pl = planEffect('waveWarp', { amplitude: 30, time: 0.4 }, ctxOf(W, H, 'final'));
      const a = (await g.run(pl.passes, { src })).out, b = (await h.run(pl.passes, { src })).out;
      let m = 0, peak = 0; for (let i = 0; i < a.data.length; i++) { m = Math.max(m, Math.abs(a.data[i]! - b.data[i]!)); peak = Math.max(peak, a.data[i]!); }
      expect(m / peak).toBeLessThan(2e-3);
    } finally { await h.close(); }
  });
});
