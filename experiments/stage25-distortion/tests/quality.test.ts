/** preview / final: что именно упрощает превью, насколько отличается результат, во что это обходится (оценка по плану). */
import { describe, expect, it } from 'vitest';
import { runPlanCpu } from '../src/cpu.js';
import { newImg, type Img } from '../src/image.js';
import { psnr } from '../src/metrics.js';
import type { EffectType, ParamValues } from '../src/params.js';
import { analyzePlan, ctxOf, octavesFor, planChain, planEffect, type Quality } from '../src/plan.js';
import { coordImage, srcAt, testFrame } from './helpers.js';

const W = 193, H = 107;
const plan = (t: EffectType, p: Partial<ParamValues>, q: Quality) => planEffect(t, p, ctxOf(W, H, q), { mapSize: [W, H] });

describe('что упрощает качество', () => {
  it('превью и черновик — без подвыборок (aa = 1), финал — 2, при сильном сжатии/сдвиге — 3', () => {
    for (const q of ['draft', 'preview'] as const) for (const t of ['turbulentDisplace', 'waveWarp', 'ripple', 'bulgePinch', 'twirl'] as const) expect(plan(t, {}, q).aa, `${t} ${q}`).toBe(1);
    expect(plan('turbulentDisplace', { amount: 40, scale: 200 }, 'final').aa).toBe(2);
    expect(plan('turbulentDisplace', { amount: 300, scale: 100 }, 'final').aa).toBe(3);
    expect(plan('bulgePinch', { strength: -1 }, 'final').aa).toBe(3);
    expect(plan('bulgePinch', { strength: 0.5 }, 'final').aa).toBe(2);
    expect(plan('twirl', { angle: 1000 }, 'final').aa).toBe(3);
    expect(plan('waveWarp', { amplitude: 100, wavelength: 100 }, 'final').aa).toBe(3);
  });
  it('октавы шума: финал — все, превью — не больше 4, черновик — не больше 2; дробная сложность сохраняется', () => {
    expect(octavesFor(8, 'final')).toBe(8); expect(octavesFor(8, 'preview')).toBe(4); expect(octavesFor(8, 'draft')).toBe(2);
    expect(octavesFor(2.5, 'preview')).toBe(2.5); expect(octavesFor(1, 'draft')).toBe(1);
    expect(plan('turbulentDisplace', { complexity: 7.3 }, 'preview').passes[0]!.uniforms.uCx).toBe(4);
  });
  it('нулевая сила — точная копия при любом качестве', () => {
    const src = testFrame(W, H);
    for (const q of ['draft', 'preview', 'final'] as const) expect(runPlanCpu(plan('twirl', { angle: 0 }, q).passes, { src }).data).toEqual(src.data);
  });
});

describe('насколько превью отличается от финала', () => {
  it('Turbulent 8 октав: поле смещения превью (4 октавы) отличается от финала не более чем на 10 % СКО', () => {
    const coord = coordImage(W, H), field = (q: Quality) => runPlanCpu(plan('turbulentDisplace', { amount: 80, scale: 400, complexity: 8, seed: 4 }, q).passes, { src: coord });
    const f = field('final'), p = field('preview');
    let sd = 0, sf = 0, n = 0;
    for (let y = 8; y < H - 8; y += 2) for (let x = 8; x < W - 8; x += 2) { const a = srcAt(f, x, y), b = srcAt(p, x, y); sd += (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2; sf += (a[0] - x - 0.5) ** 2 + (a[1] - y - 0.5) ** 2; n++; }
    const rel = Math.sqrt(sd / sf);
    process.stderr.write(`превью (4 октавы) против финала (8 октав): СКО-разница ${(rel * 100).toFixed(1)} % от СКО смещения\n`);
    expect(rel).toBeLessThan(0.1);
  });
  it('антиалиасинг: на мелкой решётке при Pinch финал ближе к эталону 8×8, чем превью', () => {
    const grid = newImg(W, H, [0, 0, 0, 1]);
    for (let row = 0; row < H; row++) for (let x = 0; x < W; x++) { const v = (x + row) % 2 === 0 ? 4 : 0.2; grid.data.set([v, v, v, 1], (row * W + x) * 4); }
    const p = { radius: 600, strength: -1 };
    const run = (q: Quality, aaForce?: number): Img => { const pl = plan('bulgePinch', p, q); if (aaForce) pl.passes[0]!.uniforms.uAA = aaForce; return runPlanCpu(pl.passes, { src: grid }); };
    const ref = run('final', 8), fin = run('final'), pre = run('preview');
    const eF = psnr(ref, fin, 4), eP = psnr(ref, pre, 4);
    process.stderr.write(`Pinch −1 на решётке 1 px: PSNR к эталону 8×8 — финал (aa=${plan('bulgePinch', p, 'final').aa}) ${eF.toFixed(1)} дБ, превью (aa=1) ${eP.toFixed(1)} дБ\n`);
    expect(eF).toBeGreaterThan(eP + 1);
  });
});

describe('стоимость (оценка по плану: чтения текстуры, не время на GPU)', () => {
  it('один проход, нет промежуточных текстур; чтения: финал ×aa², превью ×1', () => {
    for (const [w, h] of [[1920, 1080], [3840, 2160]] as const) {
      const fin = planEffect('bulgePinch', { strength: -1 }, ctxOf(w, h, 'final')), pre = planEffect('bulgePinch', { strength: -1 }, ctxOf(w, h, 'preview'));
      const sf = analyzePlan(fin.passes), sp = analyzePlan(pre.passes);
      expect(sf.passes).toBe(1); expect(sf.peakBytes).toBe(0);
      expect(sf.textureReads).toBe(sp.textureReads * 9);        // aa = 3 → 9 подвыборок
      expect(sp.textureReads).toBe(w * h * 4);
    }
    const map = analyzePlan(planEffect('displacementMap', { amount: 30 }, ctxOf(1920, 1080, 'preview'), { mapSize: [1920, 1080] }).passes);
    expect(map.textureReads).toBe(1920 * 1080 * 8);
  });
  it('цепочка из N эффектов — N проходов, живы только вход, выход и одна промежуточная', () => {
    const items = [{ type: 'waveWarp' as const, params: { amplitude: 20 } }, { type: 'turbulentDisplace' as const, params: { amount: 20 } }, { type: 'twirl' as const, params: { angle: 30 } }];
    const ch = planChain(items, ctxOf(1920, 1080, 'final')), st = analyzePlan(ch.passes);
    expect(st.passes).toBe(3); expect(st.peakBytes).toBeLessThanOrEqual(1920 * 1080 * 8 * 2);
  });
});
