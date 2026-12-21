import { describe, expect, it } from 'vitest';
import { runPlanCpu } from '../src/cpu.js';
import { newImg, type Img } from '../src/image.js';
import { dampingForOvershoot, punchCurve, punchMin, punchOverscan, punchPose } from '../src/motion.js';
import { analyzePlan, ctxOf, planZoomPunch, type PassDesc } from '../src/plan.js';
import type { ParamValues } from '../src/params.js';

/** Центр масс яркости (в пикселях, y вниз) — для проверки направления сдвига и поворота. */
function centroid(img: Img): [number, number, number] {
  let sx = 0, sy = 0, s = 0;
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) { const v = img.data[(y * img.w + x) * 4]!; sx += v * (x + 0.5); sy += v * (y + 0.5); s += v; }
  return [sx / s, sy / s, s];
}
const dot = (w: number, h: number, cx: number, cy: number, v = 5): Img => {
  const im = newImg(w, h, [0, 0, 0, 1]);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy); const a = Math.exp(-(d * d) / (2 * 2.2 * 2.2)) * v; im.data.set([a, a, a, 1], (y * w + x) * 4); }
  return im;
};

describe('Zoom Punch: кривая удара', () => {
  it('до удара 0; атака — S-кривая до 1; пик ровно 1 в конце атаки; непрерывна', () => {
    expect(punchCurve(-0.5, 0.05, 0.3, 0.3)).toBe(0); expect(punchCurve(0, 0.05, 0.3, 0.3)).toBe(0);
    expect(punchCurve(0.025, 0.05, 0.3, 0.3)).toBeCloseTo(0.5, 12); expect(punchCurve(0.05, 0.05, 0.3, 0.3)).toBeCloseTo(1, 12);
    expect(punchCurve(0, 0, 0.3, 0.3)).toBe(1);                              // мгновенный удар в кадре события
    for (const o of [0, 0.3, 0.6]) { const a = punchCurve(0.05 - 1e-9, 0.05, 0.3, o), b = punchCurve(0.05 + 1e-9, 0.05, 0.3, o); expect(Math.abs(a - b)).toBeLessThan(1e-6); }
  });
  it('C¹ в пике: скорость не рвётся на стыке атаки и пружины', () => {
    for (const o of [0, 0.25, 0.5]) {
      const h = 1e-6, vl = (punchCurve(0.05, 0.05, 0.3, o) - punchCurve(0.05 - h, 0.05, 0.3, o)) / h, vr = (punchCurve(0.05 + h, 0.05, 0.3, o) - punchCurve(0.05, 0.05, 0.3, o)) / h;
      expect(Math.abs(vl - vr)).toBeLessThan(5e-3);
    }
  });
  it('овершут задаёт глубину первого проскока: min p = −o (с точностью дискретизации)', () => {
    for (const o of [0.1, 0.25, 0.5, 0.8]) {
      let m = 0; for (let t = 0; t < 4; t += 1e-4) m = Math.min(m, punchCurve(t, 0.02, 0.3, o));
      expect(m).toBeCloseTo(-o, 3); expect(punchMin(o)).toBe(-o);
    }
    expect(dampingForOvershoot(0)).toBe(1); expect(dampingForOvershoot(0.25)).toBeCloseTo(0.4037, 3);
  });
  it('овершут 0: проскока нет (p ≥ 0 и монотонный спад), затем стремится к 0', () => {
    let prev = 1;
    for (let t = 0.02; t < 3; t += 1e-3) { const v = punchCurve(t, 0.02, 0.3, 0); expect(v).toBeGreaterThanOrEqual(-1e-12); expect(v).toBeLessThanOrEqual(prev + 1e-12); prev = v; }
    expect(Math.abs(punchCurve(3, 0.02, 0.3, 0))).toBeLessThan(1e-3);
  });
  it('затухание: огибающая колебаний спадает как e^(−τ/decay) (пики на расстоянии одного периода)', () => {
    const o = 0.4, z = dampingForOvershoot(o), sig = 1 / 0.25, wd = (sig / z) * Math.sqrt(1 - z * z), T = (2 * Math.PI) / wd;
    const p1 = punchCurve(0.02 + 2 * T, 0.02, 0.25, o), p0 = punchCurve(0.02 + T, 0.02, 0.25, o);
    expect(p1 / p0).toBeCloseTo(Math.exp(-sig * T), 3);
  });
  it('независимость от FPS: поза зависит только от времени', () => {
    const p = { strength: 0.3, attack: 0.03, decay: 0.3, overshoot: 0.3, rotation: 3 };
    for (let k = 0; k < 30; k++) expect(punchPose(p, k / 30)).toEqual(punchPose(p, (k * 4) / 120));
  });
});

describe('Zoom Punch: кадр', () => {
  const W = 160, H = 90;
  const ctx = ctxOf(W, H, 'final', 30);
  const render = (src: Img, params: Partial<ParamValues>) => runPlanCpu(planZoomPunch(params, ctx).passes, { src });
  it('до удара кадр не меняется (бит-в-бит), в конце затухания — почти не меняется', () => {
    const src = dot(W, H, 100, 30);
    const out = render(src, { time: -0.2, strength: 0.5, attack: 0.05 });
    expect(Buffer.compare(Buffer.from(out.data.buffer), Buffer.from(src.data.buffer))).toBe(0);
    const late = render(src, { time: 6, strength: 0.5, attack: 0.05, decay: 0.3 });
    let m = 0; for (let i = 0; i < src.data.length; i++) m = Math.max(m, Math.abs(src.data[i]! - late.data[i]!));
    expect(m).toBeLessThan(1e-4);
  });
  it('центр масштабирования неподвижен; остальное разъезжается от него', () => {
    const cx = 0.3 * W, cy = (1 - 0.6) * H;                                    // center (vUv, y вверх) → строка сверху
    const src = dot(W, H, cx, cy);
    const out = render(src, { time: 0.05, strength: 0.6, attack: 0.05, center: [0.3, 0.6] });
    const [mx, my] = centroid(out);
    expect(Math.hypot(mx - cx, my - cy)).toBeLessThan(0.05);
    const far = dot(W, H, 100, 20), outFar = render(far, { time: 0.05, strength: 0.6, attack: 0.05, center: [0.3, 0.6] });
    const [fx, fy] = centroid(outFar);
    expect(fx - cx).toBeCloseTo((100 - cx) * 1.6, 0); expect(fy - cy).toBeCloseTo((20 - cy) * 1.6, 0);   // ×(1 + сила)
  });
  it('вращение положительное — против часовой на экране (верх уходит влево)', () => {
    const src = dot(W, H, W / 2, 15);
    const out = render(src, { time: 0.05, strength: 0, rotation: 20, attack: 0.05 });
    const [mx, my] = centroid(out);
    expect(mx).toBeLessThan(W / 2 - 5); expect(my).toBeGreaterThan(15);
    // угол и радиус сохраняются
    const r0 = W / 2 - 0, vx = mx - W / 2, vy = my - H / 2, r = Math.hypot(vx, vy), r1 = H / 2 - 15;
    expect(r).toBeCloseTo(r1, 0); void r0;
    expect((Math.atan2(-vx, -vy) * 180) / Math.PI).toBeCloseTo(20, 0);
  });
  it('овершут: после пика кадр на мгновение «отъезжает» дальше исходного (точка внутри исходного положения)', () => {
    const src = dot(W, H, 130, 45);
    const o = { strength: 0.4, attack: 0.02, decay: 0.2, overshoot: 0.5 };
    let minScale = 1, t = 0;
    for (; t < 1.5; t += 0.002) minScale = Math.min(minScale, Math.exp(punchPose(o, t).lnS));
    expect(minScale).toBeCloseTo(1 - 0.4 * 0.5, 2);
    const tMin = (() => { let bt = 0, bv = 1; for (let u = 0.02; u < 1; u += 0.001) { const v = punchCurve(u, 0.02, 0.2, 0.5); if (v < bv) { bv = v; bt = u; } } return bt; })();
    const out = render(src, { ...o, time: tMin });
    expect(centroid(out)[0] - W / 2).toBeLessThan(130 - W / 2);
  });
  it('overscan для отдаления: края не видны при любой позе кривой (прозрачность = 0)', () => {
    const solid = newImg(W, H, [1, 1, 1, 1]);
    const p = { strength: 0.5, overshoot: 0.6, rotation: 6, attack: 0.02, decay: 0.2, center: [0.35, 0.55], edge: 'overscan' };
    let minA = 1;
    for (let t = -0.1; t < 1.2; t += 0.011) {
      const plan = planZoomPunch({ ...p, time: t }, ctx);
      const passes: PassDesc[] = plan.passes.map((q) => ({ ...q, uniforms: { ...q.uniforms, uEdge: 2 } }));
      const out = runPlanCpu(passes, { src: solid });
      for (let i = 0; i < W * H; i++) minA = Math.min(minA, out.data[i * 4 + 3]!);
    }
    expect(minA).toBeGreaterThan(1 - 1e-3);
    expect(punchOverscan(W, H, [0.35 * W, 0.55 * H], 0.5, 6, 0.6)).toBeGreaterThan(1);
    expect(planZoomPunch({ ...p, strength: 0.5, overshoot: 0 }, ctx).overscan).toBe(1);   // без отдаления overscan не нужен
  });
  it('опциональное размытие: затвор 0 — одна выборка; затвор > 0 совпадает со средним по позам внутри окна (эталон-суперсэмплинг)', () => {
    expect(planZoomPunch({ time: 0.03, strength: 0.4 }, ctx).n).toBe(1);
    const src = dot(W, H, 118, 50);
    const base = { strength: 0.5, attack: 0.05, decay: 0.3, overshoot: 0, center: [0.4, 0.5], time: 0.03 };
    // путь внутри окна — парабола через три позы: ошибка ∝ (длина окна)³; типичные 180° при 60 fps — 8.3 мс; экстремальные 360° при 30 fps — 33 мс (оценка ошибки в README)
    for (const [fps, shutter, tol] of [[60, 180, 0.01], [30, 360, 0.2]] as const) {
      const c = ctxOf(W, H, 'final', fps), run = (p: Partial<ParamValues>) => runPlanCpu(planZoomPunch(p, c).passes, { src });
      const blur = run({ ...base, shutter, samples: 32 });
      const win = (shutter / 360) / fps, ref = newImg(W, H, [0, 0, 0, 0]), K = 129;
      for (let k = 0; k < K; k++) { const im = run({ ...base, time: base.time - win / 2 + ((k + 0.5) / K) * win }); for (let i = 0; i < ref.data.length; i++) ref.data[i]! += im.data[i]! / K; }
      const sharp = run(base);
      let eb = 0, es = 0, pk = 0;
      for (let i = 0; i < ref.data.length; i++) { eb = Math.max(eb, Math.abs(blur.data[i]! - ref.data[i]!)); es = Math.max(es, Math.abs(sharp.data[i]! - ref.data[i]!)); pk = Math.max(pk, ref.data[i]!); }
      expect(eb / pk, `fps ${fps}, затвор ${shutter}°`).toBeLessThan(tol);
      if (shutter === 180) expect(es).toBeGreaterThan(eb * 3);                 // размытие близко к эталону, чёткий кадр — заметно дальше
    }
  });
  it('стоимость и 4K: один проход, чтения = 4·W·H (без размытия); путь в px@1080 одинаков в 1080p и 4K', () => {
    const a = planZoomPunch({ time: 0.04, strength: 0.4, shutter: 180, samples: 32 }, ctxOf(1920, 1080)), b = planZoomPunch({ time: 0.04, strength: 0.4, shutter: 180, samples: 32 }, ctxOf(3840, 2160));
    expect(b.pathPx / a.pathPx).toBeCloseTo(2, 1);
    expect(analyzePlan(planZoomPunch({ time: 0.04 }, ctxOf(3840, 2160)).passes).passes).toBe(1);
  });
});
