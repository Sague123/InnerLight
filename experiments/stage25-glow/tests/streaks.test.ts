import { describe, expect, it } from 'vitest';
import { analyzePlan, ctxOf, planDeepGlow, planLightStreaks, streakShape } from '../src/plan.js';
import { runPlanCpu } from '../src/cpu.js';
import { newImg, type Img } from '../src/image.js';
import { makeScene } from '../src/scenes.js';
import type { ParamValues } from '../src/params.js';

const W = 960, H = 540, CX = 480, CY = 270;
const run = (src: Img, p: Partial<ParamValues>) => runPlanCpu(planLightStreaks(p, ctxOf(src.w, src.h)).passes, { src });
const disc = (r: number, v: number | number[], a = 1): Img => {
  const im = newImg(W, H, [0, 0, 0, 0]); const c = typeof v === 'number' ? [v, v, v] : v;
  for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (x * x + y * y <= r * r) im.data.set([c[0]! * a, c[1]! * a, c[2]! * a, a], ((CY + y) * W + CX + x) * 4);
  return im;
};
const at = (im: Img, dx: number, dy: number, ch = 0) => im.data[((CY + Math.round(dy)) * W + CX + Math.round(dx)) * 4 + ch]!;
const only = { glowOnly: true, threshold: 0.5, softness: 0, intensity: 1 };

describe('Light Streaks: форма луча (streakShape)', () => {
  it('энергии октав в сумме с ядром дают 1; убывают с falloff; длина обрезает старшие октавы', () => {
    for (const L of [2, 10, 75, 250]) for (const f of [0, 0.5, 1]) {
      const s = streakShape(L, f);
      expect(s.e.reduce((a, b) => a + b, 0) + s.eCore).toBeCloseTo(1, 12);
      for (const x of s.e) expect(x).toBeGreaterThanOrEqual(0);
      for (const st of s.strides) expect(2 * st - 1).toBeLessThan(Math.max(L, 1.0001) + 1e-9);
    }
    expect(streakShape(250, 0).strides.length).toBeGreaterThan(streakShape(20, 0).strides.length);
    const e0 = streakShape(100, 0).e, e1 = streakShape(100, 1).e;
    expect(e1[0]! / e1[3]!).toBeGreaterThan(e0[0]! / e0[3]!);   // больше затухание → энергия у источника
  });
  it('форма непрерывна по длине: перед появлением новой октавы её вес ≈ 0', () => {
    const a = streakShape(126.99, 0.3), b = streakShape(127.01, 0.3);
    expect(b.strides.length).toBe(a.strides.length + 1);
    expect(b.e[b.e.length - 1]!).toBeLessThan(1e-3);
    for (let k = 0; k < a.e.length; k++) expect(Math.abs(a.e[k]! - b.e[k]!)).toBeLessThan(1e-3);
  });
});

describe('Light Streaks: профиль и геометрия (CPU-эталон)', () => {
  const src = disc(4, 40);
  const o = run(src, { ...only, length: 600, angle: 0, width: 6, falloff: 0.5 });
  it('вдоль луча яркость монотонно убывает до конца без скачков, затем нули; дальность ≈ длина', () => {
    let prev = Infinity, worst = 0;
    for (let r = 12; r < 280; r++) { const v = at(o, r, 0); expect(v, `r=${r}`).toBeLessThanOrEqual(prev * 1.02); if (v > 1e-4 && prev < Infinity) worst = Math.max(worst, Math.log(prev / v)); prev = v; }
    expect(worst).toBeLessThan(0.35);        // ≤ 30 % на пиксель (в хвосте окна)
    expect(at(o, 8, 0)).toBeGreaterThan(1);
    expect(at(o, 40, 0)).toBeGreaterThan(at(o, 160, 0) * 3);
    expect(at(o, 400, 0)).toBeLessThan(1e-6);   // за пределом длины (600 px@1080 = 300 px кадра) — ноль
  });
  it('медленный спад без гребёнки: убыль lg-яркости на четверть октавы меняется в пределах [0.35×, 3×] до 0.3 длины (дальше — окно обрезки)', () => {
    const rs: number[] = []; for (let r = 10; r < 90; r *= Math.pow(2, 0.25)) rs.push(Math.round(r));
    const d = rs.slice(1).map((r, i) => Math.log(at(o, rs[i]!, 0) / at(o, r, 0)));
    for (let i = 1; i < d.length; i++) { expect(d[i]! / d[i - 1]!, `r=${rs[i]}`).toBeGreaterThan(0.35); expect(d[i]! / d[i - 1]!, `r=${rs[i]}`).toBeLessThan(3); }
  });
  it('симметричен в обе стороны (±12 %) и узок поперёк: на 4×ширину поперёк < 8 % осевой яркости', () => {
    for (const r of [20, 60, 120]) expect(Math.abs(at(o, r, 0) / at(o, -r, 0) - 1), `r=${r}`).toBeLessThan(0.12);
    for (const r of [40, 100]) expect(at(o, r, 12 * 4)).toBeLessThan(0.08 * at(o, r, 0));
  });
  it('угол: 90° даёт тот же луч вертикально; 45° — по диагонали', () => {
    const v = run(src, { ...only, length: 600, angle: 90, width: 6 }), d = run(src, { ...only, length: 600, angle: 45, width: 6 });
    for (const r of [20, 60, 120]) { expect(Math.abs(at(v, 0, r) / at(o, r, 0) - 1), `v r=${r}`).toBeLessThan(0.15); expect(Math.abs(at(d, r * Math.SQRT1_2, -r * Math.SQRT1_2) / at(o, r, 0) - 1), `d r=${r}`).toBeLessThan(0.25); }
    expect(at(d, 60, 0)).toBeLessThan(0.15 * at(d, 60 * Math.SQRT1_2, -60 * Math.SQRT1_2));
  });
  it('направления: 4 оси дают 8 лучей одинаковой яркости (±20 %); между лучами — заметно темнее; n=1 даёт ровно 2 луча', () => {
    const s = run(src, { ...only, length: 400, angle: 0, directions: 4, width: 6 });
    const ray = (a: number, r: number) => at(s, r * Math.cos(a), -r * Math.sin(a));
    for (const deg of [0, 45, 90, 135, 180, 225, 270, 315]) expect(Math.abs(ray((deg * Math.PI) / 180, 60) / ray(0, 60) - 1), `${deg}°`).toBeLessThan(0.2);
    expect(ray((22.5 * Math.PI) / 180, 80)).toBeLessThan(0.25 * ray(0, 80));
    expect(at(o, 0, 80)).toBeLessThan(0.01 * at(o, 80, 0));    // n=1: по вертикали лучей нет
  });
  it('длина: длиннее — дальше, но у источника яркость почти не меняется (энергия октав делится, но не более чем ×2)', () => {
    const a = run(src, { ...only, length: 150 }), b = run(src, { ...only, length: 600 });
    expect(at(a, 90, 0)).toBeLessThan(0.1 * at(b, 90, 0) + 1e-9);
    expect(at(b, 16, 0) / at(a, 16, 0)).toBeGreaterThan(0.4); expect(at(b, 16, 0) / at(a, 16, 0)).toBeLessThan(1.2);
  });
  it('ширина: толще — шире поперёк и слабее на оси', () => {
    const th = run(src, { ...only, length: 600, width: 3 }), wd = run(src, { ...only, length: 600, width: 30 });
    expect(at(wd, 60, 16)).toBeGreaterThan(2 * at(th, 60, 16)); expect(at(wd, 60, 0)).toBeLessThan(at(th, 60, 0));
  });
  it('непрерывность по параметрам: длина ±1 %, угол ±1°, ширина ±1 % меняют кадр немного (≤ 3 % осевой яркости)', () => {
    for (const [k, a, b] of [['length', 300, 303], ['angle', 20, 21], ['width', 10, 10.1], ['falloff', 0.5, 0.51]] as const) {
      const x = run(src, { ...only, [k]: a }), y = run(src, { ...only, [k]: b });
      let m = 0; for (let i = 0; i < x.data.length; i++) m = Math.max(m, Math.abs(x.data[i]! - y.data[i]!));
      expect(m, k).toBeLessThan(0.03 * at(x, 12, 0) + 0.03);
    }
  });
});

describe('Light Streaks: цвет, альфа, HDR', () => {
  it('нулевая интенсивность → выход равен входу побитово', () => {
    const src = makeScene('neon', 480).layer, out = runPlanCpu(planLightStreaks({ intensity: 0 }, ctxOf(480, 270)).passes, { src });
    for (let i = 0; i < src.data.length; i++) expect(out.data[i]).toBe(src.data[i]);
  });
  it('additive: rgb ≥ вход, альфа неизменна (прозрачный объект); coverage расширяет альфу', () => {
    const src = makeScene('transparent', 480).layer, out = runPlanCpu(planLightStreaks({ threshold: 0.6 }, ctxOf(480, 270)).passes, { src });
    for (let i = 0; i < src.w * src.h; i++) { for (let c = 0; c < 3; c++) expect(out.data[i * 4 + c]!).toBeGreaterThanOrEqual(src.data[i * 4 + c]! - 1e-6); expect(out.data[i * 4 + 3]).toBe(src.data[i * 4 + 3]); }
    const s = disc(3, 20), cov = run(s, { threshold: 0.5, alphaMode: 'coverage', length: 400, intensity: 2 });
    expect(at(cov, 50, 0, 3)).toBeGreaterThan(0.05); expect(at(run(s, { threshold: 0.5, length: 400, intensity: 2 }), 50, 0, 3)).toBe(0);
  });
  it('цвет источника сохраняется, цвет луча — множитель: красный источник даёт красный луч; цвет #00FF00 оставляет только зелёный канал', () => {
    const red = run(disc(3, [8, 0.8, 0.4]), { ...only, threshold: 0.3, length: 400 });
    expect(at(red, 40, 0, 1) / at(red, 40, 0, 0)).toBeCloseTo(0.1, 2); expect(at(red, 40, 0, 2) / at(red, 40, 0, 0)).toBeCloseTo(0.05, 2);
    const g = run(disc(3, 20), { ...only, length: 400, color: '#00FF00' });
    expect(at(g, 40, 0, 0)).toBe(0); expect(at(g, 40, 0, 2)).toBe(0); expect(at(g, 40, 0, 1)).toBeGreaterThan(0.02);
  });
  it('HDR без обрезания: источник 400 даёт луч, значение которого растёт линейно с яркостью', () => {
    const a = run(disc(3, 40), { ...only, length: 400, threshold: 0 }), b = run(disc(3, 400), { ...only, length: 400, threshold: 0 });
    expect(at(b, 30, 0)).toBeGreaterThan(1); expect(at(b, 30, 0) / at(a, 30, 0)).toBeCloseTo(10, 5);
  });
  it('premultiplied: полупрозрачный источник светит по своему излучению', () => {
    const a = run(disc(3, 8), { ...only, threshold: 0.2, length: 300 }), b = run(disc(3, 8, 0.5), { ...only, threshold: 0.2, length: 300 });
    const r = at(b, 30, 0) / at(a, 30, 0);
    expect(r).toBeGreaterThan(0.4); expect(r).toBeLessThan(0.52);
  });
});

describe('Light Streaks: план, стоимость, повторное использование', () => {
  it('база — тот же уровень 1 пирамиды Deep Glow: при совпадении параметров 1+p проходов экономятся, результат тот же до бита', () => {
    const ctx = ctxOf(W, H), sp = { threshold: 0.9, softness: 0.4 };
    const glow = planDeepGlow({ ...sp, glowOnly: false }, ctx);
    const own = planLightStreaks({ ...sp, length: 200 }, ctx, { ns: 'S' }), shared = planLightStreaks({ ...sp, length: 200 }, ctx, { ns: 'S', reuse: glow.pyramid });
    expect(shared.reused).toBe(true); expect(own.reused).toBe(false);
    expect(own.passes.length - shared.passes.length).toBe(1 + glow.pyramid.p);
    const src = makeScene('hdr', W).layer;
    const run2 = (sPlan: typeof own) => { const keep: Record<string, Img> = {}; runPlanCpu([...glow.passes.map((p) => (p.output === 'out' ? { ...p, output: 'glowOut' } : p)), ...sPlan.passes], { src }, keep); return keep; };
    // runPlanCpu возвращает 'out' (стрим-композит) — сравниваем итог и промежуточный glowOut
    const a = runPlanCpu([...glow.passes.map((p) => (p.output === 'out' ? { ...p, output: 'glowOut' } : p)), ...own.passes], { src }), b = runPlanCpu([...glow.passes.map((p) => (p.output === 'out' ? { ...p, output: 'glowOut' } : p)), ...shared.passes], { src });
    expect(a.data).toEqual(b.data); void run2;
    // другой порог → пирамида не годится
    expect(planLightStreaks({ threshold: 0.5, softness: 0.4 }, ctx, { reuse: glow.pyramid }).reused).toBe(false);
    expect(planLightStreaks(sp, ctxOf(W, H, 'preview'), { reuse: glow.pyramid }).reused).toBe(false);
  });
  it('проходы: два полноразмерных (prefilter и composite); цепочки — на 1/16 площади; на 4K столько же проходов цепочек и чтений в них, как на 1080p', () => {
    const p = (w: number, h: number, dirs = 1) => planLightStreaks({ length: 300, directions: dirs }, ctxOf(w, h));
    for (const [w, h] of [[1920, 1080], [3840, 2160]] as const) {
      const a = analyzePlan(p(w, h).passes);
      expect(a.fullResPasses).toBe(2);
    }
    const a = p(1920, 1080), b = p(3840, 2160);
    const chain = (pl: typeof a) => pl.passes.filter((x) => x.shader === 'gStreak' || x.shader === 'gStreakSum' || x.shader === 'gBlur3');
    expect(chain(b).length).toBe(chain(a).length);
    expect(chain(b)[0]!.size).toEqual(chain(a)[0]!.size);
    expect(a.base.h).toBe(270); expect(b.base.h).toBe(270);
    const six = p(1920, 1080, 6);
    expect(chain(six).length).toBeGreaterThan(5 * chain(p(1920, 1080, 1)).length / 2);
  });
  it('время жизни: пик живых текстур у лучей меньше одной полноразмерной RGBA16F', () => {
    const a = analyzePlan(planLightStreaks({ directions: 6, length: 700 }, ctxOf(1920, 1080)).passes);
    expect(a.peakBytes).toBeLessThan(1920 * 1080 * 8);
  });
});
