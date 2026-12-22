/** Шум Turbulent Displace: калибровка пика, независимость сидов и осей, периодичность, непрерывность по сложности/эволюции, детерминизм. */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runPlanCpu, turbulence } from '../src/cpu.js';
import { ctxOf, NOISE_NORM, NOISE_PERIOD, planChain, planTurbulent } from '../src/plan.js';
import { coordImage, srcAt } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const samples = (n: number): [number, number, number][] => Array.from({ length: n }, (_, i) => [(i * 0.6180339887) % 50, (i * 0.7548776662) % 50, (i * 0.5698402909) % 10]);
const field = (cx: number, seed: number[], rough = 0.5, n = 6000) => samples(n).map((p) => turbulence(p, cx, rough, seed));
const corr = (a: number[], b: number[]) => { const m = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length, ma = m(a), mb = m(b); let sab = 0, saa = 0, sbb = 0; a.forEach((x, i) => { sab += (x - ma) * (b[i]! - mb); saa += (x - ma) ** 2; sbb += (b[i]! - mb) ** 2; }); return sab / Math.sqrt(saa * sbb); };

describe('калибровка и независимость', () => {
  it('«Сила» = пик: 99,9-й перцентиль |шума|·NORM ≈ 1 при любой сложности', () => {
    for (const cx of [1, 2, 3, 5, 8]) {
      const v = field(cx, [3, 1], 0.5, 30000).flatMap(([x, y]) => [Math.abs(x) * NOISE_NORM, Math.abs(y) * NOISE_NORM]).sort((a, b) => a - b);
      const p999 = v[Math.floor(v.length * 0.999)]!;
      expect(p999, `cx=${cx}`).toBeGreaterThan(0.9); expect(p999).toBeLessThan(1.1);
    }
  });
  it('разные сиды и две оси — независимые поля (корреляция ≈ 0)', () => {
    const a = field(3, [0, 0]), b = field(3, [1, 0]), c = field(3, [0, 1]);
    expect(Math.abs(corr(a.map((v) => v[0]), b.map((v) => v[0])))).toBeLessThan(0.08);
    expect(Math.abs(corr(a.map((v) => v[0]), c.map((v) => v[0])))).toBeLessThan(0.08);
    expect(Math.abs(corr(a.map((v) => v[0]), a.map((v) => v[1])))).toBeLessThan(0.08);
  });
  it('поле одного сида побитово повторяется; z периодично с 289', () => {
    expect(field(4, [7, 2], 0.5, 500)).toEqual(field(4, [7, 2], 0.5, 500));
    const p: [number, number, number] = [3.3, 8.1, 2.4];
    const a = turbulence([p[0], p[1], p[2] + NOISE_PERIOD], 4, 0.5, [7, 2]), b = turbulence(p, 4, 0.5, [7, 2]);
    expect(Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1])).toBeLessThan(1e-9);
  });
  it('шум непрерывен: малый шаг эволюции/сложности/координаты — малое изменение', () => {
    const base = samples(400);
    const maxd = (f: (p: [number, number, number]) => [number, number]) => Math.max(...base.map((p) => { const a = turbulence(p, 3, 0.5, [0, 0]), b = f(p); return Math.hypot(a[0] - b[0], a[1] - b[1]); }));
    expect(maxd((p) => turbulence([p[0], p[1], p[2] + 0.01], 3, 0.5, [0, 0]))).toBeLessThan(0.05);
    expect(maxd((p) => turbulence(p, 3.01, 0.5, [0, 0]))).toBeLessThan(0.01);      // дробная сложность вводит октаву плавно
    expect(maxd((p) => turbulence([p[0] + 0.002, p[1], p[2]], 3, 0.5, [0, 0]))).toBeLessThan(0.05);
  });
});

describe('план: сид, время, эволюция', () => {
  const ctx = ctxOf(193, 107, 'final');
  const u = (p: object, o = {}) => planTurbulent(p, ctx, o).passes[0]!.uniforms;
  it('сид предсказуем: seed + comp.seed по модулю 10000, раскладывается на (mod 289, div 289)', () => {
    expect(u({ seed: 5 }, { compSeed: 7 })).toEqual(u({ seed: 12 }));
    expect(u({ seed: 9999 }, { compSeed: 3 })).toEqual(u({ seed: 2 }));
    expect(u({ seed: 300 }).uSeed).toEqual([11, 1]);
    expect(u({ seed: 1 }).uSeed).not.toEqual(u({ seed: 2 }).uSeed);
  });
  it('эволюция = эволюция + скорость·время; огромные значения сворачиваются в период', () => {
    expect(u({ evolution: 1, speed: 0, time: 0 }).uZ).toBeCloseTo(u({ evolution: 0, speed: 2, time: 0.5 }).uZ as number, 12);
    const z = u({ evolution: 9000, speed: 19.7, time: 31000 }).uZ as number;
    expect(z).toBeGreaterThanOrEqual(0); expect(z).toBeLessThan(NOISE_PERIOD);
    expect(u({ evolution: -5 }).uZ).toBeCloseTo(NOISE_PERIOD - 5, 12);
  });
  it('время и сид не меняются от fps и от порядка вызовов (чистая функция)', () => {
    const a = planTurbulent({ speed: 0.7, time: 3.21, seed: 4 }, ctxOf(193, 107, 'final', 24)).passes, b = planTurbulent({ speed: 0.7, time: 3.21, seed: 4 }, ctxOf(193, 107, 'final', 240)).passes;
    planTurbulent({ speed: 9, time: 99, seed: 1 }, ctx);
    expect(a).toEqual(b);
  });
});

describe('детерминизм', () => {
  it('в исходниках нет Math.random, Date.now, performance.now, new Date', () => {
    for (const f of readdirSync(path.join(here, '../src')).filter((x) => x.endsWith('.ts') && x !== 'gpu-runner.ts')) {      // gpu-runner — Node-инструмент замеров, в сцену не попадает
      const t = readFileSync(path.join(here, '../src', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(/Math\.random|Date\.now|performance\.now|new Date\b/.test(t), f).toBe(false);
    }
  });
  it('один и тот же кадр дважды — побитово тот же; цепочка и план сериализуются одинаково', () => {
    const ctx = ctxOf(97, 61, 'final'), src = coordImage(97, 61);
    const items = [{ type: 'turbulentDisplace' as const, params: { amount: 40, seed: 3, evolution: 2.2 } }, { type: 'bulgePinch' as const, params: { strength: 0.4 } }];
    const a = planChain(items, ctx), b = planChain(items, ctx);
    expect(JSON.stringify(a.passes)).toBe(JSON.stringify(b.passes));
    expect(runPlanCpu(a.passes, { src }).data).toEqual(runPlanCpu(b.passes, { src }).data);
    expect(srcAt(runPlanCpu(a.passes, { src }), 10, 10)).toEqual(srcAt(runPlanCpu(b.passes, { src }), 10, 10));
  });
  it('кадр не зависит от истории: t = 5 вычисленный сразу равен вычисленному после «пролистывания»', () => {
    const ctx = ctxOf(97, 61, 'final'), src = coordImage(97, 61), at = (t: number) => runPlanCpu(planTurbulent({ amount: 30, speed: 1.1, time: t, seed: 9 }, ctx).passes, { src });
    const direct = at(5); for (const t of [0, 1, 4.9, 9]) at(t);
    expect(at(5).data).toEqual(direct.data);
  });
});
