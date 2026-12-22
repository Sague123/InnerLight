import { afterAll, describe, expect, it } from 'vitest';
import { closeGpu, gpu, parity, testFrame } from './helpers.js';
import { ctxOf, planDirectionalBlur, planMotionBlur, planRadialBlur, planShake, planVectorMotionBlur, planZoomPunch } from '../src/plan.js';
import { FX_HEAD, FX_PASSES } from '../src/glsl.js';

afterAll(closeGpu);

describe('GLSL ↔ CPU: каждый проход', () => {
  it('все шейдеры компилируются', async () => {
    const g = await gpu();
    if (!g) return;
    expect(await g.compileAll()).toEqual([]);
    expect(Object.keys(FX_PASSES).length).toBe(4);
    expect(FX_HEAD).toContain('uniform sampler2D tex');
  });

  const W = 97, H = 61;    // нечётные размеры
  const src = testFrame(W, H);
  const ctx = ctxOf(W, H, 'final', 30);
  // допуск относительно размаха кадра: ручная билинейка — точная, аппаратная — до точности фильтра GPU
  const cases: [string, () => { passes: import('../src/plan.js').PassDesc[] }, number][] = [
    ['shake continuous (1 выборка)', () => planShake({ time: 1.234, amount: 18, rotation: 3, edge: 'clamp' }, ctx), 5e-5],
    ['shake overscan', () => planShake({ time: 0.37, amount: 30, rotation: 4, edge: 'overscan' }, ctx), 5e-5],
    ['shake impact + затвор', () => planShake({ mode: 'impact', time: 0.04, amount: 40, rotation: 3, shutter: 270, samples: 12, edge: 'mirror' }, ctx), 1e-4],
    ['shake transparent', () => planShake({ time: 0.8, amount: 30, rotation: 8, edge: 'transparent' }, ctx), 5e-5],
    ['zoom punch', () => planZoomPunch({ time: 0.06, strength: 0.4, rotation: 5, center: [0.3, 0.6] }, ctx), 5e-5],
    ['zoom punch + размытие', () => planZoomPunch({ time: 0.05, strength: 0.4, shutter: 360, samples: 16, center: [0.7, 0.4] }, ctx), 1e-4],
    ['directional box', () => planDirectionalBlur({ length: 40, angle: 33, samples: 64, edge: 'clamp' }, ctx), 1e-4],
    ['directional triangle mirror', () => planDirectionalBlur({ length: 25, angle: -70, bias: -1, profile: 'triangle', edge: 'mirror' }, ctx), 1e-4],
    ['directional transparent джиттер', () => planDirectionalBlur({ length: 300, angle: 10, samples: 8, edge: 'transparent' }, ctx), 1e-4],
    ['radial zoom + spin', () => planRadialBlur({ zoom: 0.3, spin: 20, center: [0.4, 0.55], samples: 48, profile: 'gaussian' }, ctx), 1e-4],
    ['radial inner', () => planRadialBlur({ zoom: 0.5, inner: 120, edge: 'mirror' }, ctx), 1e-4],
    ['vector motion blur', () => planVectorMotionBlur({ velocityX: 900, velocityY: -300, angularVelocity: 90, zoomVelocity: 0.8, shutterAngle: 270, shutterPhase: -135 }, ctx), 1e-4],
  ];
  for (const [name, mk, tol] of cases) {
    it(name, async () => {
      const g = await gpu();
      if (!g) return;
      const r = await parity(mk().passes, { src }, g);
      expect(r.diff.max / r.peak, `max=${r.diff.max} peak=${r.peak}`).toBeLessThan(tol);
    });
  }

  it('временное накопление (mAccFirst + mAcc), точно', async () => {
    const g = await gpu();
    if (!g) return;
    const frames = [0, 1, 2, 3, 4].map((k) => testFrame(W, H).data.map((v, i) => v * (1 + 0.1 * k) + (i % 7) * 0.01));
    const mb = planMotionBlur({ samples: 5, shutterAngle: 270, intensity: 0.7, profile: 'triangle' }, ctx, 1);
    const inputs: Record<string, import('../src/image.js').Img> = {};
    mb.frameInputs.forEach((id, k) => { inputs[id] = { w: W, h: H, data: frames[k % 5]! as Float32Array }; });
    const r = await parity(mb.passes, inputs, g);
    expect(r.diff.max / r.peak).toBeLessThan(2e-6);
  });
});
