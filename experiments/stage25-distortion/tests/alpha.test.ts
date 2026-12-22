/** Прозрачность, HDR и края: premultiplied RGBA не портится ни одним эффектом, ни одним режимом краёв, ни одним качеством. */
import { describe, expect, it } from 'vitest';
import { runPlanCpu } from '../src/cpu.js';
import { newImg, type Img } from '../src/image.js';
import { EDGES, type EffectType, type ParamValues } from '../src/params.js';
import { ctxOf, planEffect, type Quality } from '../src/plan.js';
import { coordImage, flat, pix, srcAt, testMap } from './helpers.js';

const W = 97, H = 61, SC = H / 1080;
const COLOR: [number, number, number] = [4, 1.5, 0.25];          // straight HDR-цвет, пик 4

/** Слой: однородный straight-цвет, альфа меняется плавно и местами 0 (диск + рамка + полупрозрачный фон). */
function layer(): Img {
  const im = newImg(W, H);
  for (let row = 0; row < H; row++) for (let x = 0; x < W; x++) {
    const y = H - 1 - row, d = Math.hypot(x + 0.5 - W / 2, y + 0.5 - H / 2);
    const a = Math.min(1, Math.max(0, 1.2 - d / 18)) * 0.9 + (x < 8 || y > H - 9 ? 0.5 : 0);
    const al = Math.min(1, a);
    im.data.set([COLOR[0] * al, COLOR[1] * al, COLOR[2] * al, al], (row * W + x) * 4);
  }
  return im;
}
const CASES: [EffectType, Partial<ParamValues>][] = [
  ['turbulentDisplace', { amount: 160, scale: 90, complexity: 4, seed: 6 }],
  ['waveWarp', { amplitude: 90, wavelength: 220, direction: 35, phase: 30 }],
  ['ripple', { radius: 700, amplitude: 70, frequency: 12, decay: 1 }],
  ['bulgePinch', { radius: 500, strength: -0.8 }],
  ['twirl', { radius: 600, angle: 400 }],
  ['displacementMap', { amount: 120 }],
];
const run = (t: EffectType, p: Partial<ParamValues>, edge: string, q: Quality, src: Img) =>
  runPlanCpu(planEffect(t, { ...p, edge }, ctxOf(W, H, q), { mapSize: [53, 41] }).passes, { src, map: testMap(53, 41) });

describe('premultiplied + HDR: выборка не создаёт новых цветов', () => {
  const src = layer();
  for (const [t, p] of CASES) for (const edge of EDGES) for (const q of ['preview', 'final'] as const) it(`${t} · ${edge} · ${q}`, () => {
    const out = run(t, p, edge, q, src);
    let maxRgb = 0, maxA = 0, moved = 0;
    for (let i = 0; i < W * H; i++) {
      const [r, g, b, a] = [out.data[i * 4]!, out.data[i * 4 + 1]!, out.data[i * 4 + 2]!, out.data[i * 4 + 3]!];
      expect([r, g, b, a].every(Number.isFinite), 'NaN/Inf').toBe(true);
      expect(a).toBeGreaterThanOrEqual(-1e-6); expect(a).toBeLessThanOrEqual(1 + 1e-6);
      expect(Math.min(r, g, b)).toBeGreaterThanOrEqual(-1e-6);
      maxRgb = Math.max(maxRgb, r); maxA = Math.max(maxA, a);
      // цвет «straight» остаётся тем же там, где есть непрозрачность: нет тёмных/цветных ореолов
      if (a > 1e-3) { expect(r / a, `r/a @${i}`).toBeCloseTo(COLOR[0], 3); expect(g / a).toBeCloseTo(COLOR[1], 3); expect(b / a).toBeCloseTo(COLOR[2], 3); }
      if (Math.abs(a - src.data[i * 4 + 3]!) > 1e-3) moved++;
    }
    expect(maxRgb, 'HDR не зажат до 1').toBeGreaterThan(2.5);
    expect(maxRgb).toBeLessThanOrEqual(COLOR[0] + 1e-4);                 // новых пиков не появилось
    expect(moved, 'эффект что-то сделал').toBeGreaterThan(20);
  });
});

describe('края', () => {
  const ctx = ctxOf(W, H, 'preview'), A = 150, ap = A * SC;               // карта «всё красное»: содержимое сдвигается на +ap по x
  const red = newImg(W, H, [1, 0, 0, 1]);
  const shifted = (edge: string, src: Img) => runPlanCpu(planEffect('displacementMap', { amount: A, channelY: 'none', edge }, ctx, { mapSize: [W, H] }).passes, { src, map: red });
  const coord = coordImage(W, H);
  it('clamp: левая полоса получает крайний пиксель; mirror — отражение; wrap — с противоположного края', () => {
    near(srcAt(shifted('clamp', coord), 2, 30)[0], 0.5);
    near(srcAt(shifted('mirror', coord), 2, 30)[0], -(2.5 - ap) );          // fold(p) = −p для p ∈ (−W, 0)
    near(srcAt(shifted('wrap', coord), 2, 30)[0], 2.5 - ap + W);
    near(srcAt(shifted('wrap', coord), 50, 30)[0], 50.5 - ap);               // внутри кадра — без изменений
  });
  it('transparent: за кадром альфа плавно уходит в 0, цвет не чернеет и не мигает', () => {
    const out = shifted('transparent', flat(W, H, COLOR, 1));
    expect(pix(out, 0, 30)[3]).toBeCloseTo(0, 6);                             // p < −0.5: полностью за кадром
    expect(pix(out, 40, 30)[3]).toBeCloseTo(1, 6);
    let hasPartial = false;
    for (let x = 0; x < W; x++) { const q = pix(out, x, 30); if (q[3] > 0.02 && q[3] < 0.98) { hasPartial = true; expect(q[0] / q[3]).toBeCloseTo(COLOR[0], 4); } }
    expect(hasPartial, 'есть плавный переход (полутексель)').toBe(true);
  });
  it('clamp/mirror/wrap непрозрачный кадр оставляют непрозрачным везде', () => {
    for (const edge of ['clamp', 'mirror', 'wrap']) { const o = shifted(edge, flat(W, H, COLOR, 1)); for (let i = 0; i < W * H; i++) expect(o.data[i * 4 + 3]).toBeCloseTo(1, 6); }
  });
});
function near(a: number, b: number, tol = 1e-4) { expect(Math.abs(a - b), `${a} vs ${b}`).toBeLessThan(tol); }
