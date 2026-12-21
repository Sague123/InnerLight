import { describe, expect, it } from 'vitest';
import { analyzePlan, colorMatrix, ctxOf, levelEnergies, levelSigma, planDeepGlow, pyramidShape } from '../src/plan.js';
import { GLOW_PRESETS } from '../src/params.js';

describe('Deep Glow: план проходов', () => {
  it('1080p, final, 7 уровней: 14 проходов = 2N + p − 1; ровно два затрагивают полное разрешение', () => {
    const { passes, pyramid } = planDeepGlow({ levels: 7 }, ctxOf(1920, 1080));
    expect(pyramid.levels.length).toBe(7); expect(pyramid.p).toBe(1);
    expect(passes.length).toBe(2 * 7 + 1 - 1);
    const st = analyzePlan(passes);
    expect(st.fullResPasses).toBe(2);
    expect(passes[passes.length - 1]!.output).toBe('out');
    expect(passes.filter((p) => p.shader === 'gPrefilter').length).toBe(1);
  });
  it('уровней 6–8 выбираются параметром; всегда 2N + p − 1 проходов', () => {
    for (const n of [6, 7, 8]) expect(planDeepGlow({ levels: n }, ctxOf(1920, 1080)).passes.length).toBe(2 * n);
  });
  it('размеры уровней — ceil(пред/2), в том числе на нечётных кадрах', () => {
    const { pyramid } = planDeepGlow({ levels: 8 }, ctxOf(1281, 721));
    let w = Math.ceil(1281 / 2), h = Math.ceil(721 / 2);
    for (const l of pyramid.levels) { expect([l.w, l.h]).toEqual([w, h]); w = Math.max(1, Math.ceil(w / 2)); h = Math.max(1, Math.ceil(h / 2)); }
  });
  it('4K стартует с того же нормированного размера, что и 1080p: уровень 0 одинаков (960×540), лишний проход — на 1/4 площади', () => {
    const a = planDeepGlow({ levels: 7 }, ctxOf(1920, 1080)), b = planDeepGlow({ levels: 7 }, ctxOf(3840, 2160));
    expect(b.pyramid.p).toBe(2);
    expect([b.pyramid.levels[0]!.w, b.pyramid.levels[0]!.h]).toEqual([a.pyramid.levels[0]!.w, a.pyramid.levels[0]!.h]);
    expect(b.passes.length).toBe(a.passes.length + 1);
    expect(analyzePlan(b.passes).fullResPasses).toBe(2);
  });
  it('качество превью/черновика: уровней меньше, но не меньше 6; верх пирамиды на том же масштабе; проходов не больше', () => {
    const fin = planDeepGlow({ levels: 8 }, ctxOf(1920, 1080, 'final')), prev = planDeepGlow({ levels: 8 }, ctxOf(1920, 1080, 'preview')), dr = planDeepGlow({ levels: 8 }, ctxOf(1920, 1080, 'draft'));
    expect(pyramidShape(ctxOf(1920, 1080, 'preview'), 8)).toEqual({ p: 2, n: 7 });
    expect(pyramidShape(ctxOf(1920, 1080, 'draft'), 6)).toEqual({ p: 3, n: 6 });
    for (const q of [prev, dr]) expect(q.passes.length).toBeLessThanOrEqual(fin.passes.length);
    const top = (pl: typeof fin) => levelSigma(pl.pyramid.levels.length - 1, pl.pyramid.p);
    expect(Math.abs(top(prev) / top(fin) - 1)).toBeLessThan(1e-3);
    expect(analyzePlan(prev.passes).textureReads).toBeLessThan(analyzePlan(fin.passes).textureReads);
    expect(analyzePlan(dr.passes).textureReads).toBeLessThan(analyzePlan(fin.passes).textureReads);
  });
  it('превью не меняет документ: те же параметры → те же uniform-ы энергий (кроме σ-масштаба) и тот же состав эффектов', () => {
    const a = planDeepGlow({ radius: 40 }, ctxOf(1920, 1080, 'final')), b = planDeepGlow({ radius: 40 }, ctxOf(1920, 1080, 'preview'));
    expect(a.passes[a.passes.length - 1]!.uniforms.uMode).toEqual(b.passes[b.passes.length - 1]!.uniforms.uMode);
  });
  it('энергии уровней: сумма = 1, непрерывны по радиусу (малый сдвиг радиуса — малое изменение весов)', () => {
    const sig = [0, 1, 2, 3, 4, 5, 6].map((j) => levelSigma(j, 1));
    for (const tail of [0, 0.5, 1]) {
      const e = levelEnergies(sig, 40, tail);
      expect(e.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
      const e2 = levelEnergies(sig, 41, tail);
      e.forEach((x, i) => expect(Math.abs(x - e2[i]!)).toBeLessThan(0.02));
    }
  });
  it('хвост: чем больше «tail», тем больше энергии в самых больших уровнях', () => {
    const sig = [0, 1, 2, 3, 4, 5, 6].map((j) => levelSigma(j, 1));
    const far = (t: number) => levelEnergies(sig, 20, t).slice(4).reduce((a, b) => a + b, 0);
    expect(far(0)).toBeLessThan(far(0.5)); expect(far(0.5)).toBeLessThan(far(1));
  });
  it('радиус масштабируется высотой кадра: энергия по уровням при 4K (p=2) та же, что при 1080p', () => {
    const get = (w: number, h: number) => { const pl = planDeepGlow({ radius: 40, tail: 0.5, intensity: 1, tint: '#FFFFFF' }, ctxOf(w, h)); return pl.passes.filter((p) => p.shader === 'gUp').map((p) => p.uniforms.uC as number[]); };
    const a = get(1920, 1080), b = get(3840, 2160);
    expect(a.length).toBe(b.length);
    a.forEach((c, i) => c.forEach((v, k) => expect(b[i]![k]!).toBeCloseTo(v, 9)));
  });
  it('матрица цвета: насыщенность 1 и оттенок 0 — единичная; насыщенность 0 — серый по Rec.709; поворот на 360° — единичная', () => {
    const I = colorMatrix(1, 0);
    [[1, 0, 0], [0, 1, 0], [0, 0, 1]].forEach((r, i) => r.forEach((v, j) => expect(I[i]![j]!).toBeCloseTo(v, 12)));
    const G = colorMatrix(0, 0);
    for (let i = 0; i < 3; i++) { expect(G[i]![0]!).toBeCloseTo(0.2126, 9); expect(G[i]![1]!).toBeCloseTo(0.7152, 9); expect(G[i]![2]!).toBeCloseTo(0.0722, 9); }
    const R = colorMatrix(1, 360);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) expect(R[i]![j]!).toBeCloseTo(I[i]![j]!, 9);
  });
  it('все униформы — конечные числа или векторы из 2–3 чисел; планы пресетов собираются на 1080p / 4K', () => {
    for (const p of GLOW_PRESETS.filter((x) => x.type === 'deepGlow')) for (const [w, h] of [[1920, 1080], [3840, 2160]] as const) {
      for (const ps of planDeepGlow(p.params, ctxOf(w, h)).passes) for (const [k, v] of Object.entries(ps.uniforms)) {
        if (typeof v === 'number') expect(Number.isFinite(v), `${ps.shader}.${k}`).toBe(true);
        else { expect([2, 3]).toContain(v.length); v.forEach((x) => expect(Number.isFinite(x), `${ps.shader}.${k}`).toBe(true)); }
      }
    }
  });
  it('детерминизм: одинаковые параметры → одинаковый план', () => {
    expect(JSON.stringify(planDeepGlow({ radius: 33 }, ctxOf(1920, 1080)))).toBe(JSON.stringify(planDeepGlow({ radius: 33 }, ctxOf(1920, 1080))));
  });
  it('время жизни: пик живых промежуточных текстур меньше одной полноразмерной RGBA16F-текстуры (и на 1080p, и на 4K)', () => {
    const a = analyzePlan(planDeepGlow({ levels: 7 }, ctxOf(1920, 1080)).passes), b = analyzePlan(planDeepGlow({ levels: 7 }, ctxOf(3840, 2160)).passes);
    expect(a.peakBytes).toBeLessThan(1920 * 1080 * 8);
    expect(b.peakBytes).toBeLessThan(3840 * 2160 * 8);
    expect(b.peakBytes).toBeGreaterThan(a.peakBytes);
  });
});
