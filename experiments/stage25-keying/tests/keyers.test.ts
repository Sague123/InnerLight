import { describe, expect, it } from 'vitest';
import { chromaDistance, despillPixel, runPlanCpu, unmixPremul, solveAlphaPixel } from '../src/cpu.js';
import { decodeV, encodeV, hexToRgb, luma, type Vec3 } from '../src/color.js';
import { newImg, type Img } from '../src/image.js';
import { chromaGeometry, planKeyer, type PlanContext } from '../src/plan.js';
import { CTX } from './helpers.js';

const px1 = (rgb: Vec3, a = 1): Img => newImg(1, 1, [rgb[0], rgb[1], rgb[2], a]);
const alphaOf = (type: Parameters<typeof planKeyer>[0], params: Parameters<typeof planKeyer>[1], rgb: Vec3, ctx: PlanContext = CTX, inputs: Record<string, Img> = {}): number =>
  runPlanCpu(planKeyer(type, params, ctx), { src: px1(rgb), ...inputs }).data[3]!;

describe('Chroma Key: расстояние в плоскости цветности', () => {
  const g = chromaGeometry('#00B140', 'srgb');
  const d = (c: Vec3, shading = 0) => chromaDistance(c, g.axis, g.sk, g.vk, g.vFloor, shading);
  it('цвет фона → 0, нейтральные (чёрный, серый, белый) → 1', () => {
    expect(d(hexToRgb('#00B140'))).toBeCloseTo(0, 9);
    for (const c of [[0, 0, 0], [0.5, 0.5, 0.5], [1, 1, 1]] as Vec3[]) expect(d(c)).toBeCloseTo(1, 6);
  });
  it('тень на экране: при shading=1 — тот же фон, при 0 — часть объекта', () => {
    const shaded: Vec3 = [0, 0.69 * 0.5, 0.25 * 0.5];
    expect(d(shaded, 1)).toBeLessThan(0.02);
    expect(d(shaded, 0)).toBeGreaterThan(0.45);
  });
  it('ось выбирается по любому цвету: фон каждого оттенка даёт 0, дополнительный цвет — далеко', () => {
    for (let h = 0; h < 360; h += 30) {
      const hsv = (hh: number): Vec3 => { const k = (n: number) => (n + hh / 60) % 6; const f = (n: number) => 0.8 - 0.8 * 0.7 * Math.max(0, Math.min(k(n), 4 - k(n), 1)); return [f(5), f(3), f(1)]; };
      const key = hsv(h), opp = hsv(h + 180);
      const geo = chromaGeometry('#' + [...key].map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join(''), 'srgb');
      const dist = (c: Vec3) => chromaDistance(c, geo.axis, geo.sk, geo.vk, geo.vFloor, 0);
      expect(dist(key), `hue ${h}`).toBeLessThan(0.02);
      expect(dist(opp), `hue ${h}+180`).toBeGreaterThan(0.8);
    }
  });
  it('нейтральный цвет фона не взрывает расчёт (насыщенность ограничена снизу)', () => {
    const gn = chromaGeometry('#808080', 'srgb');
    expect(Number.isFinite(gn.sk)).toBe(true);
    expect(gn.sk).toBeGreaterThanOrEqual(0.05);
  });
});

describe('Chroma Key: матте по одному пикселю', () => {
  const base = { keyColor: '#00B140', edgeSolve: 0 };
  it('зелёный фон → прозрачно, нейтральные и тёплые цвета → непрозрачно', () => {
    expect(alphaOf('chromaKey', base, hexToRgb('#00B140'))).toBeLessThan(0.01);
    for (const c of ['#000000', '#FFFFFF', '#808080', '#D9A184', '#7C2B30', '#FF2020']) expect(alphaOf('chromaKey', base, hexToRgb(c)), c).toBeGreaterThan(0.99);
  });
  it('синий фон: те же свойства', () => {
    const b = { keyColor: '#0047BB', edgeSolve: 0 };
    expect(alphaOf('chromaKey', b, hexToRgb('#0047BB'))).toBeLessThan(0.01);
    for (const c of ['#000000', '#FFFFFF', '#D9A184', '#B7D332']) expect(alphaOf('chromaKey', b, hexToRgb(c)), c).toBeGreaterThan(0.99);
  });
  it('допуск и мягкость: монотонно по расстоянию, Clip Black / White переопределяют края', () => {
    const mix = (t: number): Vec3 => { const a = hexToRgb('#00B140'), b = hexToRgb('#D9A184'); return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; };
    let prev = -1;
    for (let t = 0; t <= 1.0001; t += 0.1) { const a = alphaOf('chromaKey', { ...base, tolerance: 0.1, softness: 0.5 }, mix(t)); expect(a).toBeGreaterThanOrEqual(prev - 1e-9); prev = a; }
    const mid = mix(0.3);
    const raw = alphaOf('chromaKey', { ...base, tolerance: 0.1, softness: 0.5 }, mid);
    expect(raw).toBeGreaterThan(0.05); expect(raw).toBeLessThan(0.95);
    expect(alphaOf('chromaKey', { ...base, tolerance: 0.1, softness: 0.5, clipBlack: raw + 0.02 }, mid)).toBe(0);
    expect(alphaOf('chromaKey', { ...base, tolerance: 0.1, softness: 0.5, clipWhite: raw - 0.02 }, mid)).toBe(1);
  });
  it('исходная альфа множится на матте и не теряется; premultiplied-вход даёт то же, что straight', () => {
    const fg = hexToRgb('#D9A184');
    const straight = runPlanCpu(planKeyer('chromaKey', base, CTX), { src: px1(fg, 0.5) });
    expect(straight.data[3]).toBeCloseTo(0.5, 6);
    const pre = runPlanCpu(planKeyer('chromaKey', base, { ...CTX, premulIn: true }), { src: px1([fg[0] * 0.5, fg[1] * 0.5, fg[2] * 0.5], 0.5) });
    for (let c = 0; c < 4; c++) expect(pre.data[c]).toBeCloseTo(straight.data[c]!, 6);
    expect(runPlanCpu(planKeyer('chromaKey', base, CTX), { src: px1(hexToRgb('#00B140'), 0.5) }).data[3]).toBeLessThan(0.01);
    expect(runPlanCpu(planKeyer('chromaKey', base, CTX), { src: px1(fg, 0) }).data[3]).toBe(0);
  });
  it('Output: Alpha Matte — серое непрозрачное, Original — вход без изменений', () => {
    const fg = hexToRgb('#D9A184');
    const m = runPlanCpu(planKeyer('chromaKey', { ...base, output: 'alphaMatte' }, CTX), { src: px1(fg, 0.6) });
    expect([m.data[0], m.data[1], m.data[2]]).toEqual([m.data[3] === undefined ? 0 : m.data[0], m.data[0], m.data[0]]);
    expect(m.data[0]).toBeCloseTo(0.6, 6);
    const o = runPlanCpu(planKeyer('chromaKey', { ...base, output: 'original' }, CTX), { src: px1(fg, 0.6) });
    expect(Array.from(o.data)).toEqual(Array.from(px1(fg, 0.6).data));
    expect(planKeyer('chromaKey', { output: 'original' }, CTX)).toHaveLength(1);
  });
});

describe('Color Key: любой цвет', () => {
  const targets = ['#000000', '#FFFFFF', '#808080', '#FF0000', '#00FF00', '#0000FF', '#00FFFF', '#FF00FF', '#FFFF00', '#808000', '#102030', '#F0E0D0', '#00B140'];
  for (const sp of ['linear', 'srgb'] as const) {
    it(`цель → прозрачно, далёкие цвета → непрозрачно, инверсия — наоборот (${sp})`, () => {
      for (const t of targets) {
        const T = hexToRgb(t);
        const p = { keyColor: t, tolerance: 0.08, softness: 0.05, space: sp };
        expect(alphaOf('colorKey', p, T), t).toBeLessThan(0.01);
        expect(alphaOf('colorKey', { ...p, invert: true }, T), t + ' inv').toBeGreaterThan(0.99);
        // самый далёкий из набора по ΔE должен остаться
        const far = targets.filter((o) => o !== t).map((o) => ({ o, a: alphaOf('colorKey', p, hexToRgb(o)) })).sort((a, b) => b.a - a.a)[0]!;
        expect(far.a, `${t} vs ${far.o}`).toBeGreaterThan(0.99);
      }
    });
  }
  it('чёрный и белый различаются при любом допуске < 1; вес яркости 0 склеивает серые', () => {
    const p = { keyColor: '#000000', tolerance: 0.5, softness: 0.1 };
    expect(alphaOf('colorKey', p, [1, 1, 1])).toBeGreaterThan(0.99);
    expect(alphaOf('colorKey', { ...p, lightnessWeight: 0 }, [1, 1, 1])).toBeLessThan(0.01);
  });
  it('допуск монотонен: растёт расстояние — растёт α', () => {
    let prev = -1;
    for (let l = 0; l <= 1.0001; l += 0.1) { const a = alphaOf('colorKey', { keyColor: '#000000', tolerance: 0.05, softness: 0.4 }, [l, l, l]); expect(a).toBeGreaterThanOrEqual(prev - 1e-9); prev = a; }
  });
});

describe('Luma Key', () => {
  const lum = (l: number): Vec3 => [l, l, l];
  it('нижний порог: ≤ low прозрачно, ≥ low+softness непрозрачно, переход монотонен', () => {
    const p = { low: 0.2, high: 1, softness: 0.2, space: 'srgb' };
    expect(alphaOf('lumaKey', p, lum(0.2))).toBeCloseTo(0, 9); expect(alphaOf('lumaKey', p, lum(0.1))).toBe(0);
    expect(alphaOf('lumaKey', p, lum(0.4))).toBeCloseTo(1, 9); expect(alphaOf('lumaKey', p, lum(1))).toBe(1);
    const a = alphaOf('lumaKey', p, lum(0.3)); expect(a).toBeCloseTo(0.5, 6);
  });
  it('верхний порог и срезы «выключено» при low=0 / high=1', () => {
    const p = { low: 0, high: 0.8, softness: 0.2, space: 'srgb' };
    expect(alphaOf('lumaKey', p, lum(0.8))).toBeCloseTo(0, 9); expect(alphaOf('lumaKey', p, lum(1))).toBe(0);
    expect(alphaOf('lumaKey', p, lum(0.6))).toBe(1); expect(alphaOf('lumaKey', p, lum(0))).toBe(1);
    expect(alphaOf('lumaKey', p, lum(0.7))).toBeCloseTo(0.5, 6);
  });
  it('инверсия — дополнение; яркость берётся по Rec.709 (зелёный светлее синего)', () => {
    const p = { low: 0.3, high: 1, softness: 0.1, space: 'srgb' };
    for (const l of [0.1, 0.32, 0.5]) expect(alphaOf('lumaKey', p, lum(l)) + alphaOf('lumaKey', { ...p, invert: true }, lum(l))).toBeCloseTo(1, 6);
    expect(alphaOf('lumaKey', p, [0, 0.5, 0])).toBeGreaterThan(alphaOf('lumaKey', p, [0, 0, 0.5]));
    expect(luma([0, 1, 0])).toBeGreaterThan(luma([0, 0, 1]));
  });
  it('Remove Black / White: цвет не темнеет на краю (unmultiply), premul ≤ α', () => {
    const color: Vec3 = [0.3, 0.12, 0.02];
    const out = runPlanCpu(planKeyer('lumaKey', { low: 0.04, softness: 0.25, edgeClean: 1, space: 'srgb' }, CTX), { src: px1(color) });
    const a = out.data[3]!;
    expect(a).toBeGreaterThan(0.05); expect(a).toBeLessThan(0.95);
    for (let c = 0; c < 3; c++) { expect(out.data[c]!).toBeLessThanOrEqual(a + 1e-9); expect(out.data[c]!).toBeCloseTo(Math.min(color[c]!, a * Math.max(color[c]!, 1)), 6); }
    const plain = runPlanCpu(planKeyer('lumaKey', { low: 0.04, softness: 0.25, edgeClean: 0, space: 'srgb' }, CTX), { src: px1(color) });
    expect(plain.data[0]).toBeCloseTo(color[0]! * a, 6);
    expect(out.data[0]!).toBeGreaterThan(plain.data[0]!);
  });
});

describe('Difference Matte', () => {
  const bg = hexToRgb('#3A6A4A');
  const run = (px: Vec3, extra = {}) => alphaOf('differenceMatte', { threshold: 0.05, softness: 0.05, ...extra }, px, CTX, { ref: px1(bg) });
  it('совпадает с эталоном → прозрачно; заметно другое → непрозрачно; между — плавно', () => {
    expect(run(bg)).toBeLessThan(0.01);
    expect(run(hexToRgb('#D9A184'))).toBeGreaterThan(0.99);
    const near: Vec3 = [bg[0] + 0.12, bg[1] + 0.04, bg[2] - 0.04];
    expect(run(near)).toBeGreaterThan(0.01); expect(run(near)).toBeLessThan(0.99);
  });
  it('шум эталона ниже порога не просачивается; вес яркости 0 игнорирует тень', () => {
    expect(run([bg[0] + 0.01, bg[1] - 0.01, bg[2] + 0.005])).toBeLessThan(0.01);
    const shadow: Vec3 = [bg[0] * 0.7, bg[1] * 0.7, bg[2] * 0.7];
    expect(run(shadow)).toBeGreaterThan(0.5);
    expect(run(shadow, { lightnessWeight: 0.1 })).toBeLessThan(0.5);
  });
  it('очистка краёв вычитает эталонный пиксель', () => {
    const half: Vec3 = [0.5 * bg[0] + 0.5 * 0.85, 0.5 * bg[1] + 0.5 * 0.6, 0.5 * bg[2] + 0.5 * 0.5];
    const lin = { space: 'srgb', threshold: 0.0, softness: 1 };
    const out = runPlanCpu(planKeyer('differenceMatte', { ...lin, edgeClean: 1 }, CTX), { src: px1(half), ref: px1(bg) });
    expect(out.data[3]).toBeGreaterThan(0); expect(out.data[3]).toBeLessThan(1);
  });
});

describe('Despill', () => {
  const g = chromaGeometry('#00B140', 'srgb');
  const dsp = (c: Vec3, over: Partial<{ amount: number; range: number; bias: number; restore: number }> = {}) => despillPixel(c, { axis: g.axis, cuk: g.cuk, amount: 1, range: 0.6, bias: 0, restore: 0, ...over });
  const cu = (c: Vec3) => { const m = (c[0] + c[1] + c[2]) / 3; return (c[0] - m) * g.axis[0] + (c[1] - m) * g.axis[1] + (c[2] - m) * g.axis[2]; };
  it('нейтральные и тёплые цвета не меняются', () => {
    for (const c of [[0, 0, 0], [0.5, 0.5, 0.5], [1, 1, 1], [0.8, 0.4, 0.3], [0.85, 0.63, 0.52]] as Vec3[]) expect(dsp(c)).toEqual(c);
  });
  it('зелёный рефлекс на коже снимается до нуля по оси фона, остальное сохраняется', () => {
    const spilled: Vec3 = [0.55, 0.75, 0.45];
    expect(cu(spilled)).toBeGreaterThan(0.03);
    const out = dsp(spilled);
    expect(Math.abs(cu(out))).toBeLessThan(1e-9);
    expect(out[0]).toBeGreaterThanOrEqual(spilled[0]); expect(out[1]).toBeLessThan(spilled[1]);
    expect((out[0] + out[1] + out[2]) / 3).toBeCloseTo((spilled[0] + spilled[1] + spilled[2]) / 3, 9);
  });
  it('защита цвета: насыщенный зелёный/лаймовый объект (избыток ≥ range·|фона|) не трогается', () => {
    for (const c of [hexToRgb('#B7D332'), hexToRgb('#1FB5A0'), hexToRgb('#00B140')]) expect(dsp(c, { range: 0.3 })).toEqual(c);
  });
  it('amount=0 ничего не меняет, amount растёт — результат монотонно ближе к нулевому избытку', () => {
    const s: Vec3 = [0.6, 0.7, 0.5];
    expect(dsp(s, { amount: 0 })).toEqual(s);
    let prev = Infinity;
    for (const a of [0.25, 0.5, 0.75, 1]) { const e = Math.abs(cu(dsp(s, { amount: a }))); expect(e).toBeLessThan(prev); prev = e; }
  });
  it('restore возвращает яркость (нейтральный оттенок), без него яркость падает', () => {
    const s: Vec3 = [0.5, 0.72, 0.45];
    expect(luma(dsp(s, { restore: 0 }))).toBeLessThan(luma(s));
    expect(luma(dsp(s, { restore: 1 }))).toBeCloseTo(luma(s), 9);
  });
  it('bias > 0 защищает жёлтое: при bias=0 жёлтый получает despill, при 1 — нет', () => {
    const yellow: Vec3 = [0.9, 0.85, 0.3];
    expect(dsp(yellow, { range: 1 })[1]).toBeLessThan(yellow[1]);
    expect(dsp(yellow, { range: 1, bias: 1 })).toEqual(yellow);
  });
  it('любой цвет рефлекса: ось строится по цвету (пурпурный, голубой)', () => {
    for (const key of ['#FF00FF', '#00C0FF', '#FFC000']) {
      const geo = chromaGeometry(key, 'srgb');
      const kc = hexToRgb(key);
      const tint: Vec3 = [0.5 + 0.1 * (kc[0] - 0.5), 0.5 + 0.1 * (kc[1] - 0.5), 0.5 + 0.1 * (kc[2] - 0.5)];
      const out = despillPixel(tint, { axis: geo.axis, cuk: geo.cuk, amount: 1, range: 1, bias: 0, restore: 0 });
      const m = (out[0] + out[1] + out[2]) / 3;
      expect(Math.abs((out[0] - m) * geo.axis[0] + (out[1] - m) * geo.axis[1] + (out[2] - m) * geo.axis[2]), key).toBeLessThan(1e-9);
    }
  });
});

describe('Вычитание фона (unmix) и точный край', () => {
  it('точная смесь в линейном свете: premul = α·F, composite над другим фоном = эталон', () => {
    const F: Vec3 = [0.6, 0.2, 0.1], B: Vec3 = [0.02, 0.45, 0.06];
    for (const a of [0.1, 0.3, 0.5, 0.8]) {
      const P: Vec3 = [a * F[0] + (1 - a) * B[0], a * F[1] + (1 - a) * B[1], a * F[2] + (1 - a) * B[2]];
      const pm = unmixPremul(P, a, B, 1);
      for (let c = 0; c < 3; c++) expect(pm[c]).toBeCloseTo(a * F[c]!, 9);
    }
  });
  it('premul никогда не превышает матте (из прозрачных пикселей не выходит свет), сила 0 — обычное умножение', () => {
    const pm = unmixPremul([0.9, 0.9, 0.9], 0.2, [0, 0, 0], 1);
    expect(Math.max(...pm)).toBeLessThanOrEqual(0.2 + 1e-12);
    expect(unmixPremul([0.5, 0.4, 0.3], 0.5, [0.1, 0.1, 0.1], 0)).toEqual([0.25, 0.2, 0.15]);
    expect(unmixPremul([0.5, 0.4, 0.3], 1, [0.1, 0.1, 0.1], 1)).toEqual([0.5, 0.4, 0.3]);
  });
  it('проекция: для смеси α·F + (1−α)·B возвращает α (в линейном свете)', () => {
    const F: Vec3 = [0.7, 0.3, 0.2], B: Vec3 = [0.01, 0.45, 0.05];
    for (const a of [0.05, 0.25, 0.5, 0.75, 0.95]) {
      const P: Vec3 = [a * F[0] + (1 - a) * B[0], a * F[1] + (1 - a) * B[1], a * F[2] + (1 - a) * B[2]];
      const r = solveAlphaPixel(P, [0.9, 0, 0], [F[0] * 10, F[1] * 10, F[2] * 10, 10], [B[0] * 10, B[1] * 10, B[2] * 10, 10], B, 1);
      expect(r[0], `α=${a}`).toBeCloseTo(a, 9);
    }
  });
  it('нет уверенного объекта рядом или F≈B → остаётся грубое α0', () => {
    const r = solveAlphaPixel([0.3, 0.3, 0.3], [0.37, 0, 0], [0, 0, 0, 0], [3, 3, 3, 10], [0.2, 0.2, 0.2], 1);
    expect(r[0]).toBeCloseTo(0.37, 9);
  });
  it('в линейном и кодированном пространстве расчёта одинаковый вход (в разных кодировках) даёт согласованный матте', () => {
    const plate: Vec3 = hexToRgb('#4FA060');
    const a = runPlanCpu(planKeyer('chromaKey', { keyColor: '#00B140', space: 'linear', edgeSolve: 0 }, { ...CTX, srcLinear: false }), { src: px1(plate) });
    const lin = decodeV(plate);
    const b = runPlanCpu(planKeyer('chromaKey', { keyColor: '#00B140', space: 'linear', edgeSolve: 0 }, { ...CTX, srcLinear: true }), { src: px1(lin) });
    // вход одного и того же цвета, но заявлен линейным/кодированным: α одинаков, цвет на выходе — в кодировке входа
    expect(b.data[3]).toBeCloseTo(a.data[3]!, 6);
    const back = encodeV([b.data[0]! / b.data[3]!, b.data[1]! / b.data[3]!, b.data[2]! / b.data[3]!]);
    const ref = [a.data[0]! / a.data[3]!, a.data[1]! / a.data[3]!, a.data[2]! / a.data[3]!];
    for (let c = 0; c < 3; c++) expect(back[c]).toBeCloseTo(ref[c]!, 5);
  });
});
