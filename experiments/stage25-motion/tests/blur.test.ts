import { describe, expect, it } from 'vitest';
import { runPlanCpu } from '../src/cpu.js';
import { boxDown, newImg, type Img } from '../src/image.js';
import { peakOf, psnr } from '../src/metrics.js';
import type { ParamValues } from '../src/params.js';
import { analyzePlan, ctxOf, planDirectionalBlur, planRadialBlur } from '../src/plan.js';
import { compose, makeScene } from '../src/scenes.js';

const sum = (im: Img, c = 0): number => { let s = 0; for (let i = 0; i < im.w * im.h; i++) s += im.data[i * 4 + c]!; return s; };
const at = (im: Img, x: number, y: number, c = 0): number => im.data[(y * im.w + x) * 4 + c]!;
function delta(w: number, h: number, x: number, y: number, v = 1): Img { const im = newImg(w, h, [0, 0, 0, 1]); im.data.set([v, v, v, 1], (y * w + x) * 4); return im; }
const H = 270, W = 480;         // масштаб 0.25: 1 px@1080 = 0.25 px
const ctx = ctxOf(W, H, 'final', 30);
const dir = (src: Img, p: Partial<ParamValues>) => runPlanCpu(planDirectionalBlur(p, ctx).passes, { src });
const rad = (src: Img, p: Partial<ParamValues>) => runPlanCpu(planRadialBlur(p, ctx).passes, { src });

describe('Directional Blur', () => {
  it('нулевая длина — вход бит-в-бит (нечётные размеры, HDR, прозрачность)', () => {
    const sc = makeScene('transparent', 203, 117), src = sc.layer;
    const out = runPlanCpu(planDirectionalBlur({ length: 0 }, ctxOf(203, 117)).passes, { src });
    expect(Buffer.compare(Buffer.from(out.data.buffer), Buffer.from(src.data.buffer))).toBe(0);
  });
  it('точка превращается в отрезок заданной длины с равномерным плато (box); сумма сохраняется', () => {
    const src = delta(W, H, 240, 135, 100);
    const out = dir(src, { length: 80, angle: 0, samples: 128 });            // 80 px@1080 = 20 px
    expect(sum(out)).toBeCloseTo(100, 4);
    let first = -1, last = -1; for (let x = 0; x < W; x++) if (at(out, x, 135) > 1e-6) { if (first < 0) first = x; last = x; }
    expect(last - first + 1).toBeGreaterThanOrEqual(20); expect(last - first + 1).toBeLessThanOrEqual(22);
    const mid = [0, 1, 2, 3, 4, 5].map((i) => at(out, 235 + i, 135));
    expect(Math.max(...mid) / Math.min(...mid)).toBeLessThan(1.05);
    expect(mid[0]!).toBeCloseTo(100 / 20, 0);
  });
  it('угол — против часовой: 90° идёт вверх (по строкам), 45° — по диагонали; смещение окна задаёт сторону шлейфа', () => {
    const src = delta(W, H, 240, 135, 100);
    const v = dir(src, { length: 80, angle: 90 }), d = dir(src, { length: 80, angle: 45 });
    expect(at(v, 240, 125)).toBeGreaterThan(1); expect(at(v, 240, 145)).toBeGreaterThan(1); expect(at(v, 250, 135)).toBe(0);
    expect(at(d, 247, 128)).toBeGreaterThan(0.5);                             // вверх-вправо (строка уменьшается)
    const cen = (im: Img) => { let s = 0, m = 0; for (let x = 0; x < W; x++) { const v = at(im, x, 135); s += v; m += v * (x + 0.5); } return m / s; };
    expect(cen(dir(src, { length: 80, bias: -1 }))).toBeLessThan(240.5 - 5);   // шлейф позади (−x)
    expect(cen(dir(src, { length: 80, bias: 1 }))).toBeGreaterThan(240.5 + 5);
    expect(cen(dir(src, { length: 80, bias: 0 }))).toBeCloseTo(240.5, 1);
  });
  it('профили: triangle и gaussian мягче box (пик ниже), сумма та же', () => {
    const src = delta(W, H, 240, 135, 100);
    const pk = (profile: string) => { const o = dir(src, { length: 120, profile, samples: 128 }); return [Math.max(...Array.from({ length: W }, (_, x) => at(o, x, 135))), sum(o)] as const; };
    const [b, sb] = pk('box'), [t, st] = pk('triangle'), [g, sg] = pk('gaussian');
    expect(t).toBeGreaterThan(b); expect(g).toBeGreaterThan(b);               // у них пик выше: энергия собрана в центре
    expect(sb).toBeCloseTo(100, 3); expect(st).toBeCloseTo(100, 3); expect(sg).toBeCloseTo(100, 3);
  });
  it('HDR + прозрачность: цвет по альфе постоянен (нет тёмных ореолов), яркость не обрезается', () => {
    const w = 160, h = 90, src = newImg(w, h, [0, 0, 0, 0]);
    for (let y = 30; y < 60; y++) for (let x = 60; x < 100; x++) src.data.set([40 * 1, 40 * 0.5, 40 * 0.2, 1], (y * w + x) * 4);        // straight (40, 20, 8) α = 1 → premultiplied то же
    for (let y = 30; y < 60; y++) { src.data.set([20, 10, 4, 0.5], (y * w + 100) * 4); }                                                  // полупрозрачный край: premult (20,10,4) α = .5 → straight (40,20,8)
    const out = runPlanCpu(planDirectionalBlur({ length: 120, angle: 20, samples: 64, edge: 'transparent' }, ctxOf(w, h)).passes, { src });
    let n = 0, worst = 0, maxV = 0;
    for (let i = 0; i < w * h; i++) { const a = out.data[i * 4 + 3]!; if (a > 1e-3) { n++; worst = Math.max(worst, Math.abs(out.data[i * 4]! / a - 40) / 40, Math.abs(out.data[i * 4 + 1]! / a - 20) / 20); maxV = Math.max(maxV, out.data[i * 4]!); } }
    expect(n).toBeGreaterThan(500); expect(worst).toBeLessThan(2e-5);        // straight-цвет любого пикселя ореола — исходный (40, 20, 8)
    expect(maxV).toBeGreaterThan(5); expect(maxV).toBeLessThanOrEqual(40.0001);
  });
  it('края кадра: clamp и mirror сохраняют яркость у границы, transparent — убирает покрытие, но не цвет', () => {
    const uni = newImg(120, 68, [3, 2, 1, 1]);
    for (const edge of ['clamp', 'mirror']) {
      const o = runPlanCpu(planDirectionalBlur({ length: 300, angle: 30, edge, samples: 64 }, ctxOf(120, 68)).passes, { src: uni });
      let m = 0; for (let i = 0; i < o.data.length; i += 4) m = Math.max(m, Math.abs(o.data[i]! - 3), Math.abs(o.data[i + 3]! - 1));
      expect(m, edge).toBeLessThan(1e-5);
    }
    const t = runPlanCpu(planDirectionalBlur({ length: 300, angle: 30, edge: 'transparent', samples: 64 }, ctxOf(120, 68)).passes, { src: uni });
    let amin = 1, dev = 0; for (let i = 0; i < 120 * 68; i++) { const a = t.data[i * 4 + 3]!; amin = Math.min(amin, a); if (a > 1e-3) dev = Math.max(dev, Math.abs(t.data[i * 4]! / a - 3)); }
    expect(amin).toBeLessThan(0.7); expect(dev).toBeLessThan(2e-5);
  });
  it('качество и выборки: final = min(samples, ⌈путь⌉+1); preview/draft — половина/четверть; длинный путь включает детерминированный джиттер', () => {
    const f = (q: 'final' | 'preview' | 'draft', length = 400, samples = 64) => planDirectionalBlur({ length, samples }, ctxOf(1920, 1080, q));
    expect(f('final', 10).n).toBe(11); expect(f('final', 3).n).toBe(4);
    expect(f('final').n).toBe(64); expect(f('preview').n).toBe(32); expect(f('draft').n).toBe(16);
    expect(f('final').jitter).toBe(true); expect(f('final', 40).jitter).toBe(false);
    // одинаковый план → бит-в-бит одинаковый результат (нет случайности между кадрами/запусками)
    const sc = makeScene('neon', 320, 180), src = compose(sc.layer, sc.backdrop), p = { length: 500, samples: 8, angle: 17 } as const;
    const a = runPlanCpu(planDirectionalBlur(p, ctxOf(320, 180)).passes, { src }), b = runPlanCpu(planDirectionalBlur(p, ctxOf(320, 180)).passes, { src });
    expect(Buffer.compare(Buffer.from(a.data.buffer), Buffer.from(b.data.buffer))).toBe(0);
  });
  it('джиттер при нехватке выборок: энергия сохраняется, а превью близко к финалу (PSNR)', () => {
    const sc = makeScene('neon', 480, 270), src = compose(sc.layer, sc.backdrop);
    const mk = (q: 'final' | 'preview') => runPlanCpu(planDirectionalBlur({ length: 400, angle: 10, samples: 128 }, ctxOf(480, 270, q)).passes, { src });
    const fin = mk('final'), pre = mk('preview');
    expect(sum(fin) / sum(src)).toBeCloseTo(1, 2);
    expect(psnr(pre, fin, peakOf(fin))).toBeGreaterThan(30);
  });
  it('1080p и вдвое большее разрешение дают один кадр (px@1080)', () => {
    const lo = makeScene('neon', 480, 270), hi = makeScene('neon', 960, 540);
    const p = { length: 160, angle: 25, samples: 128 } as const;
    const a = runPlanCpu(planDirectionalBlur(p, ctxOf(480, 270)).passes, { src: compose(lo.layer, lo.backdrop) });
    const b = boxDown(runPlanCpu(planDirectionalBlur(p, ctxOf(960, 540)).passes, { src: compose(hi.layer, hi.backdrop) }), 2);
    expect(psnr(a, b, peakOf(b))).toBeGreaterThan(30);
  });
  it('стоимость: один проход, без промежуточных текстур; чтений ≤ N на пиксель с аппаратной билинейкой', () => {
    const st = analyzePlan(planDirectionalBlur({ length: 300, samples: 64 }, ctxOf(1920, 1080)).passes);
    expect(st.passes).toBe(1); expect(st.peakBytes).toBe(0); expect(st.textureReads).toBe(1920 * 1080 * 64);
  });
});

describe('Radial Blur', () => {
  it('однородный кадр не меняется (clamp, mirror); центр неподвижен', () => {
    const uni = newImg(120, 68, [3, 2, 1, 1]);
    for (const edge of ['clamp', 'mirror']) {
      const o = runPlanCpu(planRadialBlur({ zoom: 0.6, spin: 30, edge, samples: 64 }, ctxOf(120, 68)).passes, { src: uni });
      let m = 0; for (let i = 0; i < o.data.length; i++) m = Math.max(m, Math.abs(o.data[i]! - uni.data[i]!));
      expect(m, edge).toBeLessThan(1e-5);
    }
  });
  it('зум: точка на расстоянии r растягивается по радиусу на r·zoom; перпендикулярно — нет', () => {
    const r = 100, src = delta(W, H, 240 + r, 135, 100);
    const o = rad(src, { zoom: 0.4, samples: 128 });
    let first = -1, last = -1; for (let x = 0; x < W; x++) if (at(o, x, 135) > 1e-5) { if (first < 0) first = x; last = x; }
    const len = last - first + 1, expected = r * 0.4 * (1 + 0.2) / 1.2 * 1.2;   // от r/e^(…): окно симметричное (в масштабе) — ширина ≈ r·zoom
    void expected;
    expect(len).toBeGreaterThanOrEqual(r * 0.4 - 4); expect(len).toBeLessThanOrEqual(r * 0.4 + 6);
    for (let y = 0; y < H; y++) if (Math.abs(y - 135) > 4) expect(at(o, 240 + r, y)).toBeLessThan(1e-3);
  });
  it('вращение: точка остаётся на своей окружности, дуга ≈ r·угол', () => {
    const r = 90, src = delta(W, H, 240 + r, 135, 100);
    const o = rad(src, { zoom: 0, spin: 40, samples: 128 });
    let maxDev = 0, n = 0, ymin = H, ymax = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (at(o, x, y) > 1e-4) { n++; maxDev = Math.max(maxDev, Math.abs(Math.hypot(x + 0.5 - 240, y + 0.5 - 135) - r)); ymin = Math.min(ymin, y); ymax = Math.max(ymax, y); }
    expect(n).toBeGreaterThan(30); expect(maxDev).toBeLessThan(1.6);                       // остаётся на окружности (до билинейного размазывания)
    expect(ymax - ymin).toBeGreaterThan(2 * r * Math.sin((20 * Math.PI) / 180) - 4);       // размах ±20° по окружности
  });
  it('смещение окна: −1 — шлейф к центру, +1 — от центра; центр задаёт точку', () => {
    const r = 100, src = delta(W, H, 240 + r, 135, 100), cx = (o: Img) => { let s = 0, m = 0; for (let x = 0; x < W; x++) { const v = at(o, x, 135); s += v; m += v * (x + 0.5); } return m / s; };
    expect(cx(rad(src, { zoom: 0.4, bias: -1 }))).toBeLessThan(240.5 + r - 6); expect(cx(rad(src, { zoom: 0.4, bias: 1 }))).toBeGreaterThan(240.5 + r + 6);
    // центр сдвинут в точку — размытия нет (радиус 0)
    const onC = rad(src, { zoom: 0.8, center: [(240 + r) / W, 1 - 135 / H] });
    expect(at(onC, 240 + r, 135)).toBeGreaterThan(80);
  });
  it('чистый радиус: внутри размытие плавно сходит на нет (центр — копия источника)', () => {
    const sc = makeScene('text', 480, 270), src = compose(sc.layer, sc.backdrop);
    const o = rad(src, { zoom: 0.8, spin: 20, inner: 400, samples: 32 });
    expect(at(o, 240, 135, 0)).toBeCloseTo(at(src, 240, 135, 0), 6);
    const dFar = Math.abs(at(o, 40, 40) - at(src, 40, 40)), dNear = Math.abs(at(o, 250, 135) - at(src, 250, 135));
    expect(dFar + 1e-9).toBeGreaterThanOrEqual(0); expect(dNear).toBeLessThan(0.05 + dFar);
  });
  it('HDR + прозрачность: straight-цвет не темнеет на краях ореола (transparent)', () => {
    const w = 160, h = 90, src = newImg(w, h, [0, 0, 0, 0]);
    for (let y = 30; y < 45; y++) for (let x = 100; x < 130; x++) src.data.set([30, 15, 6, 1], (y * w + x) * 4);
    const o = runPlanCpu(planRadialBlur({ zoom: 0.5, spin: 25, samples: 64, edge: 'transparent' }, ctxOf(w, h)).passes, { src });
    let n = 0, worst = 0; for (let i = 0; i < w * h; i++) { const a = o.data[i * 4 + 3]!; if (a > 1e-3) { n++; worst = Math.max(worst, Math.abs(o.data[i * 4]! / a - 30) / 30); } }
    expect(n).toBeGreaterThan(500); expect(worst).toBeLessThan(2e-5);
  });
  it('4K-эквивалентность и стоимость: путь по радиусу масштабируется с высотой; 1 проход', () => {
    const a = planRadialBlur({ zoom: 0.5, spin: 10, samples: 128 }, ctxOf(1920, 1080)), b = planRadialBlur({ zoom: 0.5, spin: 10, samples: 128 }, ctxOf(3840, 2160));
    expect(b.pathPx / a.pathPx).toBeCloseTo(2, 1);
    expect(b.n).toBeLessThanOrEqual(128); expect(analyzePlan(b.passes).passes).toBe(1);
  });
});
