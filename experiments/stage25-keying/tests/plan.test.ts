import { describe, expect, it } from 'vitest';
import { planCost, planKeyer, type PassDesc } from '../src/plan.js';
import { KEYING_PRESETS, LIMITS } from '../src/params.js';
import { CTX } from './helpers.js';

const radii = (plan: PassDesc[], shader: 'morph' | 'blur' | 'boxsum') => plan.filter((p) => p.shader === shader).map((p) => (shader === 'blur' ? p.uniforms.uSigma : p.uniforms.uRadius) as number);

describe('план проходов', () => {
  it('Output=Original — один проход, без вычислений', () => {
    for (const t of ['chromaKey', 'colorKey', 'lumaKey', 'differenceMatte', 'matteRefine'] as const) expect(planKeyer(t, { output: 'original' }, CTX).length, t).toBe(1);
  });
  it('минимальные планы: Color/Luma/Difference — 2 прохода (матте + resolve), Despill — 1', () => {
    expect(planKeyer('colorKey', {}, CTX).length).toBe(2);
    expect(planKeyer('lumaKey', {}, CTX).length).toBe(2);
    expect(planKeyer('differenceMatte', {}, CTX).length).toBe(2);
    expect(planKeyer('despill', {}, CTX).length).toBe(1);
  });
  it('Chroma без edge-solve и постобработки — 2 прохода; с edge-solve — около 9; предел с полной постобработкой фиксирован', () => {
    expect(planKeyer('chromaKey', { edgeSolve: 0 }, CTX).length).toBe(2);
    const d = planKeyer('chromaKey', {}, CTX).length;
    expect(d).toBeGreaterThanOrEqual(8);
    expect(d).toBeLessThanOrEqual(10);
    const heavy = planKeyer('chromaKey', { shrinkGrow: 3, feather: 3, despotWhite: 2, despotBlack: 2, clipBlack: 0.1 }, CTX);
    expect(heavy.length).toBeLessThanOrEqual(24);
  });
  it('последний проход всегда пишет в «out», промежуточные id уникальны', () => {
    for (const p of KEYING_PRESETS) {
      const plan = planKeyer(p.type, p.params, CTX);
      expect(plan[plan.length - 1]!.output, p.name).toBe('out');
      const outs = plan.map((x) => x.output);
      expect(new Set(outs).size, p.name).toBe(outs.length);
    }
  });
  it('каждый проход читает только то, что уже вычислено (или внешний вход src/ref)', () => {
    for (const p of KEYING_PRESETS) {
      const have = new Set(['src', 'ref']);
      for (const ps of planKeyer(p.type, p.params, CTX)) {
        for (const [s, id] of Object.entries(ps.inputs)) expect(have.has(id), `${p.name}: ${ps.shader}.${s}←${id}`).toBe(true);
        have.add(ps.output);
      }
    }
  });
  it('пиксельные параметры масштабируются высотой кадра, радиусы ограничены пределами реализации', () => {
    const p = { shrinkGrow: 2, feather: 2, despotWhite: 2 };
    const r1 = radii(planKeyer('chromaKey', p, { ...CTX, scale: 1 }), 'morph');
    const r2 = radii(planKeyer('chromaKey', p, { ...CTX, scale: 2 }), 'morph');
    expect(r1.length).toBe(r2.length);
    r1.forEach((r, i) => expect(r2[i]!).toBeCloseTo(Math.min(2 * r, LIMITS.morphRadius), 9));
    const huge = planKeyer('chromaKey', { shrinkGrow: 16, feather: 16, despotWhite: 8, despotBlack: 8, solveRadius: 16 }, { ...CTX, scale: 10 });
    for (const r of radii(huge, 'morph')) expect(r).toBeLessThanOrEqual(LIMITS.morphRadius);
    for (const s of radii(huge, 'blur')) expect(s).toBeLessThanOrEqual(LIMITS.featherSigma);
    for (const r of radii(huge, 'boxsum')) expect(r).toBeLessThanOrEqual(LIMITS.extendRadius);
  });
  it('детерминизм: одинаковые параметры → побитово одинаковый план; планы не делят изменяемые объекты', () => {
    const a = planKeyer('chromaKey', { keyColor: '#0047BB', feather: 1 }, CTX), b = planKeyer('chromaKey', { keyColor: '#0047BB', feather: 1 }, CTX);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    a[0]!.uniforms.uTol = 123;
    expect(JSON.stringify(planKeyer('chromaKey', { keyColor: '#0047BB', feather: 1 }, CTX))).toBe(JSON.stringify(b));
  });
  it('planCost: проходы и отсчёты растут с радиусами', () => {
    const c0 = planCost(planKeyer('chromaKey', {}, CTX)), c1 = planCost(planKeyer('chromaKey', { feather: 4, shrinkGrow: 4 }, CTX));
    expect(c1.passes).toBeGreaterThan(c0.passes);
    expect(c1.taps).toBeGreaterThan(c0.taps);
    expect(planCost(planKeyer('colorKey', {}, CTX))).toEqual({ passes: 2, taps: 5 });
  });
  it('все униформы — числа или массивы из 2–3 чисел (GLSL-раннер выбирает uniform2f/3f по длине)', () => {
    for (const p of KEYING_PRESETS) for (const ps of planKeyer(p.type, p.params, CTX)) for (const [k, v] of Object.entries(ps.uniforms)) {
      if (typeof v === 'number') expect(Number.isFinite(v), `${ps.shader}.${k}`).toBe(true);
      else { expect([2, 3]).toContain(v.length); v.forEach((x) => expect(Number.isFinite(x), `${ps.shader}.${k}`).toBe(true)); }
    }
  });
});
