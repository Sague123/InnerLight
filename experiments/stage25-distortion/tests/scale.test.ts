/**
 * Масштаб относительно 1080p и 4K на GLSL (SwiftShader). Сцена строится ПРОЦЕДУРНО в странице на любом размере
 * (гладкие HDR-детали, альфа), параметры в px@1080: кадр 960×540, 1920×1080 и 3840×2160 должен выглядеть одинаково.
 * 4K дополнительно сверяется с CPU-эталоном в контрольных точках.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { distortPixel, toTex } from '../src/cpu.js';
import { newImg, type Img } from '../src/image.js';
import { psnr } from '../src/metrics.js';
import type { EffectType, ParamValues } from '../src/params.js';
import { ctxOf, planEffect, type Quality } from '../src/plan.js';
import { closeGpu, gpu } from './helpers.js';

afterAll(closeGpu);
import { GEN } from './gen.js';

const CASES: [string, EffectType, Partial<ParamValues>][] = [
  ['Turbulent', 'turbulentDisplace', { amount: 40, scale: 260, complexity: 3, seed: 4, evolution: 2.5 }],
  ['Wave', 'waveWarp', { amplitude: 30, wavelength: 360, direction: 30, phase: 20 }],
  ['Ripple', 'ripple', { radius: 520, amplitude: 24, frequency: 8, decay: 1 }],
  ['Bulge', 'bulgePinch', { radius: 420, strength: 0.7, center: [0.4, 0.55] }],
  ['Pinch', 'bulgePinch', { radius: 420, strength: -0.7, center: [0.6, 0.45] }],
  ['Twirl', 'twirl', { radius: 500, angle: 200 }],
  ['Map (сам себе карта)', 'displacementMap', { amount: 50, channelX: 'red', channelY: 'blue' }],
];
const plan = (t: EffectType, p: Partial<ParamValues>, w: number, h: number, q: Quality = 'final') => {
  const pl = planEffect(t, p, ctxOf(w, h, q), { mapSize: [w, h] });
  for (const ps of pl.passes) if (ps.inputs.map) ps.inputs.map = 'src';
  return pl.passes;
};
const gen = (w: number, h: number): Img => { const data = new Function('w', 'h', GEN)(w, h) as Float32Array; return { w, h, data }; };

describe('одинаковый вид на 540p, 1080p и 4K', () => {
  const peak = 12;
  for (const [name, t, p] of CASES) it(name, async () => {
    const g = (await gpu())!;
    const at = async (w: number, h: number, down: number) => (await g.runLarge(plan(t, p, w, h), { w, h, code: GEN }, { downscale: down })).small!;
    const a540 = await at(960, 540, 1), a1080 = await at(1920, 1080, 2), a1080full = await at(1920, 1080, 1), a4k = await at(3840, 2160, 2);
    const p1 = psnr(a540, a1080, peak), p2 = psnr(a1080full, a4k, peak);
    process.stderr.write(`${name}: PSNR 540p↔1080p = ${p1.toFixed(1)} дБ, 1080p↔4K = ${p2.toFixed(1)} дБ\n`);
    expect(p1, '540p ↔ 1080p').toBeGreaterThan(45);
    expect(p2, '1080p ↔ 4K').toBeGreaterThan(45);
    // эффект действительно что-то делает: от исходника отличается заметно сильнее, чем кадры разных размеров между собой
    const orig = gen(960, 540);
    expect(psnr(orig, a540, peak), 'эффект заметен').toBeLessThan(p1 - 6);
  }, 240000);
});

describe('4K: GLSL = CPU-эталон в контрольных точках', () => {
  const peak = 12, w = 3840, h = 2160;
  const probes: [number, number][] = [];
  for (let i = 0; i < 40; i++) probes.push([Math.floor(((i * 0.6180339887) % 1) * (w - 2)) + 1, Math.floor(((i * 0.7548776662) % 1) * (h - 2)) + 1]);
  const img = gen(w, h), tex = toTex(img);
  for (const [name, t, p] of CASES) it(name, async () => {
    const g = (await gpu())!, passes = plan(t, p, w, h);
    const res = await g.runLarge(passes, { w, h, code: GEN }, { probes });
    let worst = 0, shown = 0;
    probes.forEach(([x, row], i) => {
      const c = distortPixel(passes[0]!, { src: tex, map: tex }, x, h - 1 - row);
      for (let k = 0; k < 4; k++) worst = Math.max(worst, Math.abs(c[k]! - res.probes[i]![k]!));
      shown++;
    });
    process.stderr.write(`${name}: 4K, ${shown} точек, max |GLSL − CPU| = ${worst.toExponential(2)}\n`);
    expect(worst / peak).toBeLessThan(5e-4);
  }, 240000);
});
void newImg;
