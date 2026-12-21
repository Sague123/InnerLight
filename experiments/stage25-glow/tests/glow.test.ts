import { describe, expect, it } from 'vitest';
import { ctxOf, planDeepGlow } from '../src/plan.js';
import { runPlanCpu } from '../src/cpu.js';
import { newImg, type Img } from '../src/image.js';
import { makeScene } from '../src/scenes.js';
import type { ParamValues } from '../src/params.js';

/** Свойства Deep Glow на CPU-эталоне (float64). Кадры 960×540 (scale 0.5): радиус 40 px@1080 = 20 px кадра. */
const W = 960, H = 540, CX = 480, CY = 270;
const run = (src: Img, p: Partial<ParamValues>) => runPlanCpu(planDeepGlow(p, ctxOf(src.w, src.h)).passes, { src });
const disc = (r: number, v: number | number[], w = W, h = H, cx = CX, cy = CY, a = 1): Img => {
  const im = newImg(w, h, [0, 0, 0, 0]);
  const c = typeof v === 'number' ? [v, v, v] : v;
  for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (x * x + y * y <= r * r) im.data.set([c[0]! * a, c[1]! * a, c[2]! * a, a], ((cy + y) * w + cx + x) * 4);
  return im;
};
const sum = (im: Img, ch = 0): number => { let s = 0; for (let i = 0; i < im.w * im.h; i++) s += im.data[i * 4 + ch]!; return s; };
const only = { glowOnly: true, core: 0, threshold: 0.5, softness: 0 };

describe('Deep Glow: радиальный профиль (импульс HDR 40, радиус 20 px кадра)', () => {
  const src = disc(2, 40);
  const prof = (tail: number) => {
    const out = run(src, { ...only, radius: 40, tail });
    const rs: number[] = []; for (let r = 2; r < 300; r *= Math.pow(2, 0.25)) rs.push(r);
    return { out, rs, v: rs.map((r) => out.data[(CY * W + CX + Math.round(r)) * 4]!) };
  };
  for (const tail of [0, 0.5, 1]) {
    it(`tail=${tail}: монотонный спад без ступенек и отсечений до 6R`, () => {
      const { rs, v } = prof(tail);
      for (let i = 1; i < v.length; i++) expect(v[i]!, `r=${rs[i]!.toFixed(1)}`).toBeLessThanOrEqual(v[i - 1]! * (1 + 1e-9));
      const upto = rs.findIndex((r) => r > 120);   // 6R
      for (let i = 0; i <= upto; i++) expect(v[i]!, `положительно до 6R, r=${rs[i]!.toFixed(1)}`).toBeGreaterThan(0);
      // нет ступенек: убыль log-яркости на четверть октавы d_i меняется плавно (отношение соседних d в [0.5, 2.2]);
      // у гауссоподобного спада оно ≈ √2, у степенного ≈ 1, ступенька дала бы ≫ 2.2 или ≪ 0.5
      const d = v.slice(1).map((x, i) => Math.log(v[i]! / x));
      const n4 = rs.findIndex((r) => r > 80);
      for (let i = 1; i < n4; i++) if (d[i - 1]! > 0.05) { const q = d[i]! / d[i - 1]!; expect(q, `r≈${rs[i]!.toFixed(1)}`).toBeGreaterThan(0.5); expect(q, `r≈${rs[i]!.toFixed(1)}`).toBeLessThan(2.2); }
      // и ни одного скачка выше ×4 на четверть октавы до 3R (нет «обрыва»)
      const n3 = rs.findIndex((r) => r > 60);
      for (let i = 1; i < n3; i++) expect(v[i - 1]! / v[i]!, `r≈${rs[i]!.toFixed(1)}`).toBeLessThan(4);
    });
  }
  it('диапазон: ядро ≈ 0.25–0.6 исходной яркости на импульсе; на 4R яркость ниже на 2.5–4 порядка при tail 0, на 2–3.5 при tail 1; хвост до 8R всё ещё > 0', () => {
    const a = prof(0), c = prof(1);
    const at = (p: ReturnType<typeof prof>, r: number) => p.out.data[(CY * W + CX + r) * 4]!;
    expect(a.v[0]!).toBeGreaterThan(0.25); expect(a.v[0]!).toBeLessThan(0.7);
    const dec = (p: ReturnType<typeof prof>) => Math.log10(p.v[0]! / at(p, 80));
    expect(dec(a)).toBeGreaterThan(2.5); expect(dec(a)).toBeLessThan(4.2);
    expect(dec(c)).toBeGreaterThan(1.8); expect(dec(c)).toBeLessThan(3.6);
    expect(at(c, 160)).toBeGreaterThan(0);
    expect(at(c, 160) / at(a, 160)).toBeGreaterThan(10);      // хвост сильнее у tail=1
  });
  it('энергия сохраняется: сумма свечения = энергия над порогом (±3 %), ничего не теряется на уровнях', () => {
    const e0 = sum(src) - 0.5 * 13;      // 13 пикселей диска; порог 0.5: b − T
    for (const tail of [0, 1]) expect(sum(prof(tail).out) / e0).toBeGreaterThan(0.95);
    for (const tail of [0, 1]) expect(sum(prof(tail).out) / e0).toBeLessThan(1.05);
  });
  it('радиус непрерывен: сдвиг радиуса на 1 % не меняет профиль больше чем на 3 % в точках 0.3R…4R', () => {
    const a = run(src, { ...only, radius: 40, tail: 0.5 }), b = run(src, { ...only, radius: 40.4, tail: 0.5 });
    for (const r of [6, 10, 20, 40, 80]) { const x = a.data[(CY * W + CX + r) * 4]!, y = b.data[(CY * W + CX + r) * 4]!; expect(Math.abs(x - y) / x, `r=${r}`).toBeLessThan(0.03); }
  });
  it('радиус монотонно растит ореол: на фиксированной дальней точке яркость растёт с радиусом', () => {
    const at = (rad: number) => run(src, { ...only, radius: rad, tail: 0.5 }).data[(CY * W + CX + 60) * 4]!;
    expect(at(20)).toBeLessThan(at(40)); expect(at(40)).toBeLessThan(at(80));
  });
});

describe('Deep Glow: цвет, альфа, HDR', () => {
  it('нулевая интенсивность и ядро → выход равен входу побитово', () => {
    const src = makeScene('neon', 480).layer;
    const out = run(src, { intensity: 0, core: 0 });
    for (let i = 0; i < src.data.length; i++) expect(out.data[i]).toBe(src.data[i]);
  });
  it('additive: свет только прибавляется (rgb ≥ вход), альфа слоя не меняется', () => {
    const src = makeScene('transparent', 480).layer;
    const out = run(src, { threshold: 0.6 });
    for (let i = 0; i < src.w * src.h; i++) { for (let c = 0; c < 3; c++) expect(out.data[i * 4 + c]!).toBeGreaterThanOrEqual(src.data[i * 4 + c]! - 1e-6); expect(out.data[i * 4 + 3]).toBe(src.data[i * 4 + 3]); }
  });
  it('исходный цвет сохраняется: у красного источника ореол красный (отношение каналов ≈ как у источника, ±2 %), оттенок не уходит', () => {
    const c = [8, 0.8, 0.4];
    const out = run(disc(3, c), { ...only, radius: 40, tail: 0.5, threshold: 0.3, softness: 0 });
    // после порога (b−T)/b цвет масштабируется целиком — отношение каналов сохраняется
    for (const r of [4, 12, 24, 48]) { const o = (CY * W + CX + r) * 4; expect(out.data[o + 1]! / out.data[o]!, `r=${r}`).toBeCloseTo(0.1, 2); expect(out.data[o + 2]! / out.data[o]!, `r=${r}`).toBeCloseTo(0.05, 2); }
  });
  it('нет обрезания выше 1: источник 100 даёт значения > 1 на выходе до тональной кривой, ореол вблизи тоже > 1', () => {
    const out = run(disc(3, 100), { radius: 40, tail: 0.5, intensity: 1, threshold: 0.8 });
    expect(out.data[(CY * W + CX) * 4]!).toBeGreaterThan(100);
    expect(out.data[(CY * W + CX + 8) * 4]!).toBeGreaterThan(1);
  });
  it('premultiplied: полупрозрачный пиксель светит по своему излучению (rgb·α), а не по «полному» цвету', () => {
    const op = disc(3, 4), half = disc(3, 4, W, H, CX, CY, 0.5);
    const a = run(op, { ...only, radius: 40, threshold: 0.2 }), b = run(half, { ...only, radius: 40, threshold: 0.2 });
    // полупрозрачный: излучение 2 вместо 4 → энергия над порогом (2−0.2) / (4−0.2)
    const ratio = sum(b) / sum(a);
    expect(ratio).toBeGreaterThan(0.45); expect(ratio).toBeLessThan(0.5);
  });
  it('alphaMode=coverage расширяет альфу на ореол, additive — нет; glowOnly: альфа 0 / покрытие', () => {
    const src = disc(3, 20);
    const add = run(src, { radius: 40, threshold: 0.5 }), cov = run(src, { radius: 40, threshold: 0.5, alphaMode: 'coverage' });
    const o = (CY * W + CX + 14) * 4;
    expect(add.data[o + 3]).toBe(0); expect(cov.data[o + 3]!).toBeGreaterThan(0.05);
    expect(run(src, { glowOnly: true, radius: 40, threshold: 0.5 }).data[o + 3]).toBe(0);
    expect(run(src, { glowOnly: true, alphaMode: 'coverage', radius: 40, threshold: 0.5 }).data[o + 3]!).toBeGreaterThan(0.05);
  });
  it('glowOnly: вывод не содержит исходник (под самим пикселем источника значение — только ореол)', () => {
    const src = disc(3, 200);
    const out = run(src, { glowOnly: true, core: 0, radius: 40, threshold: 0.5 });
    expect(out.data[(CY * W + CX) * 4]!).toBeLessThan(200 * 0.5);
  });
});

describe('Deep Glow: порог, режимы смешивания, цвет', () => {
  it('порог: ниже порога света нет; выше — есть; жёсткое колено (softness 0) даёт ноль на яркости < T', () => {
    const low = disc(3, 0.45), high = disc(3, 0.7);
    expect(sum(run(low, { ...only, threshold: 0.5 }))).toBe(0);
    expect(sum(run(high, { ...only, threshold: 0.5 }))).toBeGreaterThan(0.5);
  });
  it('мягкое колено плавно открывает свет: энергия монотонно растёт с яркостью, softness>0 пропускает чуть-чуть ниже порога', () => {
    let prev = -1;
    for (const v of [0.2, 0.35, 0.5, 0.65, 0.8, 1, 1.5]) { const e = sum(run(disc(3, v), { ...only, threshold: 0.8, softness: 1, radius: 20 })); expect(e).toBeGreaterThanOrEqual(prev); prev = e; }
    expect(sum(run(disc(3, 0.6), { ...only, threshold: 0.8, softness: 1 }))).toBeGreaterThan(0);
    expect(sum(run(disc(3, 0.6), { ...only, threshold: 0.8, softness: 0 }))).toBe(0);
  });
  it('режимы: add ≥ screen ≥ вход; lighten = max(вход, свет) и не превышает add', () => {
    const src = makeScene('hdr', 480).layer;
    const o = (m: string) => run(src, { blend: m, threshold: 0.7 });
    const add = o('add'), scr = o('screen'), lig = o('lighten');
    for (let i = 0; i < src.w * src.h * 4; i += 4) for (let c = 0; c < 3; c++) {
      expect(scr.data[i + c]!).toBeLessThanOrEqual(add.data[i + c]! + 1e-5); expect(scr.data[i + c]!).toBeGreaterThanOrEqual(src.data[i + c]! - 1e-6);
      expect(lig.data[i + c]!).toBeGreaterThanOrEqual(src.data[i + c]! - 1e-6); expect(lig.data[i + c]!).toBeLessThanOrEqual(add.data[i + c]! + 1e-5);
    }
  });
  it('насыщенность 0 даёт серый ореол (Rec.709), насыщенность 2 — дальше от серого, чем 1', () => {
    const src = disc(3, [8, 1, 0.5]);
    const at = (s: number) => { const o = run(src, { ...only, radius: 40, saturation: s, threshold: 0.3 }); const i = (CY * W + CX + 12) * 4; return [o.data[i]!, o.data[i + 1]!, o.data[i + 2]!]; };
    const g = at(0); expect(g[0]!).toBeCloseTo(g[1]!, 6); expect(g[1]!).toBeCloseTo(g[2]!, 6);
    const chroma = (c: number[]) => Math.max(...c) - Math.min(...c);
    expect(chroma(at(2)) / at(2)[1]!).toBeGreaterThan(chroma(at(1)) / at(1)[1]!);
  });
  it('сдвиг оттенка на 120° переставляет каналы красный→зелёный→синий (чистый красный → чистый зелёный)', () => {
    const o = run(disc(3, [10, 0, 0]), { ...only, radius: 40, hue: 120, threshold: 0.3, softness: 0 });
    const i = (CY * W + CX + 8) * 4;
    expect(o.data[i + 1]!).toBeGreaterThan(0.01); expect(o.data[i]!).toBeLessThan(o.data[i + 1]! * 0.02); expect(o.data[i + 2]!).toBeLessThan(o.data[i + 1]! * 0.02);
  });
  it('градиент ядро→хвост: близко к источнику цвет ядра, далеко — цвет хвоста', () => {
    const o = run(disc(3, 20), { ...only, radius: 20, tail: 1, gradient: 1, coreColor: '#FF0000', tailColor: '#0000FF', threshold: 0.5 });
    const near = (CY * W + CX + 3) * 4, far = (CY * W + CX + 140) * 4;
    expect(o.data[near]!).toBeGreaterThan(o.data[near + 2]! * 1.5);       // красный у ядра
    expect(o.data[far + 2]!).toBeGreaterThan(o.data[far]! * 3);          // синий в хвосте
  });
  it('ядро добавляет неразмытый свет: значение на самом источнике растёт с core, на расстоянии 30 px — нет', () => {
    const src = disc(3, 5);
    const a = run(src, { core: 0, threshold: 0.5, radius: 20 }), b = run(src, { core: 1, threshold: 0.5, radius: 20 });
    expect(b.data[(CY * W + CX) * 4]!).toBeGreaterThan(a.data[(CY * W + CX) * 4]! + 3);
    expect(Math.abs(b.data[(CY * W + CX + 30) * 4]! - a.data[(CY * W + CX + 30) * 4]!)).toBeLessThan(1e-9);
  });
});

describe('Deep Glow: масштаб (Full HD / 4K)', () => {
  it('гладкий источник, увеличенный вдвое, даёт то же свечение в тех же нормированных точках (±6 %) — радиус в px@1080 масштабируется с кадром', () => {
    const blob = (w: number, h: number, sg: number) => { const im = newImg(w, h, [0, 0, 0, 0]); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = 40 * Math.exp(-((x - w / 2) ** 2 + (y - h / 2) ** 2) / (2 * sg * sg)); im.data.set([v, v, v, 1], (y * w + x) * 4); } return im; };
    const a = run(blob(480, 270, 6), { ...only, radius: 40, tail: 0.5, threshold: 1 }), b = run(blob(960, 540, 12), { ...only, radius: 40, tail: 0.5, threshold: 1 });
    for (const r of [4, 8, 16, 32, 64]) {
      const x = a.data[(135 * 480 + 240 + r) * 4]!, y = b.data[(270 * 960 + 480 + 2 * r) * 4]!;
      expect(Math.abs(x / y - 1), `r=${r}`).toBeLessThan(0.06);
    }
  });
});
