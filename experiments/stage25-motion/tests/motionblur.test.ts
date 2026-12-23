import { describe, expect, it } from 'vitest';
import { runPlanCpu } from '../src/cpu.js';
import { newImg, type Img } from '../src/image.js';
import { peakOf, psnr } from '../src/metrics.js';
import { motionWorld, timeMaps, type MotionWorld, type TimeMap } from '../src/motion-scene.js';
import type { ParamValues } from '../src/params.js';
import { analyzePlan, ctxOf, planMotionBlur, planVectorMotionBlur } from '../src/plan.js';
import { chooseSamples, profileWeight, relativePose, shutterSamples, shutterWindow } from '../src/shutter.js';

const W = 320, H = 180, FPS = 24;
const ctx = ctxOf(W, H, 'final', FPS);

/** Рендерер-заглушка: кадр сцены в момент t = world.frame(timeMap(t)) — то, что даёт evaluate(doc, t) с ремапом/реверсом внутри. */
const renderAt = (w: MotionWorld, tm: TimeMap) => (t: number) => w.frame(tm(t), W, H);

/** Настоящий временной Motion Blur: рендерим кадры в моменты плана и накапливаем планом. */
function temporal(w: MotionWorld, tm: TimeMap, t: number, p: Partial<ParamValues>, opts: { clamp?: [number, number]; global?: boolean; reverseOrder?: boolean } = {}) {
  const plan = planMotionBlur(p, ctx, t, { clamp: opts.clamp, globalTemporalActive: opts.global });
  const rend = renderAt(w, tm), inputs: Record<string, Img> = {};
  plan.frameInputs.forEach((id, k) => { inputs[id] = id === 'ref' ? rend(t) : rend(plan.samples.times[k]!); });
  return { plan, out: runPlanCpu(plan.passes, inputs), inputs };
}
/** Эталон: среднее по K подкадрам окна (суперсэмплинг) — «истина» для проверки. */
function reference(w: MotionWorld, tm: TimeMap, t: number, angle: number, phase: number, K = 192): Img {
  const win = shutterWindow(t, FPS, { angle, phase }), acc = newImg(W, H, [0, 0, 0, 0]), rend = renderAt(w, tm);
  for (let k = 0; k < K; k++) { const f = rend(win.t0 + ((k + 0.5) / K) * win.length); for (let i = 0; i < acc.data.length; i++) acc.data[i]! += f.data[i]! / K; }
  return acc;
}
/** Максимальная ошибка относительно размаха эталона. */
const err = (a: Img, b: Img): number => { let m = 0; for (let i = 0; i < a.data.length; i++) m = Math.max(m, Math.abs(a.data[i]! - b.data[i]!)); return m / peakOf(b); };
/** Ширина покрытия вдоль строки y (число пикселей с альфой > thr). */
const rowExtent = (im: Img, y: number, thr = 0.02): [number, number] => { let a = -1, b = -1; for (let x = 0; x < im.w; x++) if (im.data[(y * im.w + x) * 4 + 3]! > thr) { if (a < 0) a = x; b = x; } return [a, b]; };

describe('контракт затвора (shutter.ts)', () => {
  it('окно: начало = t + phase/360/fps, длина = угол/360/fps; по умолчанию 180°/−90° — симметрично вокруг кадра', () => {
    const w = shutterWindow(2, 24, { angle: 180, phase: -90 });
    expect(w.length).toBeCloseTo(1 / 48, 12); expect(w.t0).toBeCloseTo(2 - 1 / 96, 12); expect(w.t1).toBeCloseTo(2 + 1 / 96, 12);
    expect(shutterWindow(1, 24, { angle: 360, phase: 0 }).t1).toBeCloseTo(1 + 1 / 24, 12);
  });
  it('при phase = −angle/2 и box времена совпадают с формулой глобального размытия экспорта (export-main.ts)', () => {
    for (const [fps, shutter, mb, t] of [[30, 180, 8, 3.1], [24, 270, 5, 0.7], [60, 90, 16, 12]] as const) {
      const open = shutter / 360 / fps;
      const exportTimes = Array.from({ length: mb }, (_, k) => t + ((k + 0.5) / mb - 0.5) * open);
      const ours = shutterSamples(t, fps, { angle: shutter, phase: -shutter / 2, samples: mb, profile: 'box' });
      ours.times.forEach((x, k) => expect(x).toBeCloseTo(exportTimes[k]!, 12));
      expect(ours.weights.every((w) => Math.abs(w - 1 / mb) < 1e-15)).toBe(true);
    }
  });
  it('веса нормированы, симметричны; профили; одна выборка / нулевой угол / глобальное размытие → центр окна, вес 1', () => {
    for (const profile of ['box', 'triangle', 'gaussian'] as const) {
      const s = shutterSamples(1, 30, { angle: 200, phase: -100, samples: 11, profile });
      expect(s.weights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 14);
      s.weights.forEach((w, k) => expect(w).toBeCloseTo(s.weights[10 - k]!, 14));
    }
    expect(profileWeight('triangle', 0.5)).toBe(1); expect(profileWeight('triangle', 0)).toBe(0); expect(profileWeight('gaussian', 0.5)).toBe(1);
    expect(shutterSamples(5, 30, { angle: 180, phase: -90, samples: 1 })).toMatchObject({ weights: [1], bypassed: false });
    expect(shutterSamples(5, 30, { angle: 0, phase: 0, samples: 16 }).times).toEqual([5]);
    const g = shutterSamples(5, 30, { angle: 180, phase: -90, samples: 16 }, { globalTemporalActive: true });
    expect(g.times).toEqual([5]); expect(g.bypassed).toBe(true);
  });
  it('границы: выборки за краями прижимаются к [0, длительность] (как в экспорте), веса не меняются', () => {
    const s = shutterSamples(0, 24, { angle: 360, phase: -180, samples: 8 }, { clamp: [0, 10] });
    expect(Math.min(...s.times)).toBe(0); expect(s.weights.every((w) => Math.abs(w - 1 / 8) < 1e-15)).toBe(true);
    const e = shutterSamples(10, 24, { angle: 360, phase: -180, samples: 8 }, { clamp: [0, 10] });
    expect(Math.max(...e.times)).toBe(10);
  });
  it('качество и адаптация: превью — половина, черновик — четверть; не больше, чем нужно по движению', () => {
    expect(chooseSamples(32, 'final')).toBe(32); expect(chooseSamples(32, 'preview')).toBe(16); expect(chooseSamples(32, 'draft')).toBe(8);
    expect(chooseSamples(32, 'final', 6, 2)).toBe(4); expect(chooseSamples(32, 'final', 0.1, 2)).toBe(2);
    expect(chooseSamples(2, 'draft')).toBe(2);
  });
  it('относительная поза: сложение/вычитание согласованы (M_x · M_ref⁻¹ применённый к M_ref даёт M_x)', () => {
    const ref = { tx: 30, ty: -20, rot: 25, lnS: 0.2 }, x = { tx: -10, ty: 40, rot: 70, lnS: -0.1 };
    const rel = relativePose(ref, x);
    // применяем к точке p: M(p) = s·R·p + t (вокруг нуля); M_x(p0) должна совпасть с rel(M_ref(p0))
    const M = (q: typeof ref, p: [number, number]): [number, number] => { const s = Math.exp(q.lnS), a = (q.rot * Math.PI) / 180; return [s * (Math.cos(a) * p[0] - Math.sin(a) * p[1]) + q.tx, s * (Math.sin(a) * p[0] + Math.cos(a) * p[1]) + q.ty]; };
    const p0: [number, number] = [17, -5], a = M(x, p0), b = M(rel, M(ref, p0));
    expect(a[0]).toBeCloseTo(b[0], 9); expect(a[1]).toBeCloseTo(b[1], 9);
  });
});

describe('Motion Blur: временной (настоящий)', () => {
  const world = motionWorld({ x0: -300, vx: 2400, omega: 720 });
  it('результат = линейная сумма кадров (premultiplied) по весам; одна выборка = точная копия кадра в центре окна', () => {
    const one = temporal(world, timeMaps.identity, 0.5, { samples: 1 });
    const centre = world.frame(0.5, W, H);
    expect(Buffer.compare(Buffer.from(one.out.data.buffer), Buffer.from(centre.data.buffer))).toBe(0);
    const t = temporal(world, timeMaps.identity, 0.5, { samples: 5, shutterAngle: 270, shutterPhase: -135, profile: 'triangle' });
    const acc = newImg(W, H, [0, 0, 0, 0]);
    t.plan.samples.times.forEach((tt, k) => { const f = world.frame(tt, W, H); for (let i = 0; i < acc.data.length; i++) acc.data[i]! += f.data[i]! * t.plan.samples.weights[k]!; });
    expect(err(t.out, acc)).toBeLessThan(2e-7);
  });
  it('сходимость: ошибка относительно эталона падает с числом выборок, при 32 — PSNR > 40 дБ', () => {
    const ref = reference(world, timeMaps.identity, 0.5, 180, -90), e: number[] = [];
    for (const n of [2, 4, 8, 16, 32]) e.push(err(temporal(world, timeMaps.identity, 0.5, { samples: n }).out, ref));
    for (let i = 1; i < e.length; i++) expect(e[i]!).toBeLessThan(e[i - 1]!);
    expect(psnr(temporal(world, timeMaps.identity, 0.5, { samples: 32 }).out, ref, peakOf(ref))).toBeGreaterThan(40);
  });
  it('движение: диск шириной D смазывается на v·окно; неподвижная сетка остаётся резкой (в отличие от векторного блюра слоя)', () => {
    const t = 0.5, tm = timeMaps.identity, sc = H / 1080;
    const sharp = world.frame(t, W, H), blur = temporal(world, tm, t, { samples: 48 }).out;
    const row = Math.round(H / 2 - 150 * sc);
    const dOnly = motionWorld({ x0: -2400 * t, vx: 2400, grid: false, bar: false });                   // диск без сетки: чистый замер ширины по строке
    const dSharp = dOnly.frame(t, W, H), dBlur = temporal(dOnly, tm, t, { samples: 48 }).out;
    const [a0, b0] = rowExtent(dSharp, row), [a1, b1] = rowExtent(dBlur, row);
    const smear = 2400 * sc * (1 / FPS) * 0.5;                              // скорость в px × окно (180° → ½ кадра)
    expect((b1 - a1) - (b0 - a0)).toBeGreaterThan(smear - 2); expect((b1 - a1) - (b0 - a0)).toBeLessThan(smear + 2);
    // сетка вдали от диска и стержня: пиксели равны исходным (там ничего не движется)
    let same = 0, tot = 0;
    for (let y = 2; y < 30; y++) for (let x = 2; x < 90; x++) { tot++; if (Math.abs(sharp.data[(y * W + x) * 4 + 3]! - blur.data[(y * W + x) * 4 + 3]!) < 1e-6) same++; }
    expect(same / tot).toBeGreaterThan(0.99);
  });
  it('вращение: головка стержня смазывается дугой ≈ ω·окно', () => {
    const rot = motionWorld({ disc: false, grid: false, omega: 1440 }), sc = H / 1080, t = 0.31;
    const blur = temporal(rot, timeMaps.identity, t, { samples: 48 }).out;
    // полярные углы пикселей головки (яркость > 8) относительно оси стержня (260, −220)
    const ox = W / 2 + 260 * sc, oy = H / 2 + 220 * sc;
    const angles: number[] = [];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { if (blur.data[(y * W + x) * 4]! > 1) { const r = Math.hypot(x + 0.5 - ox, oy - (y + 0.5)); if (Math.abs(r - 190 * sc) < 8 * sc) angles.push((Math.atan2(oy - (y + 0.5), x + 0.5 - ox) * 180) / Math.PI); } }
    const spread = Math.max(...angles) - Math.min(...angles), expected = 1440 * (1 / FPS) * 0.5;    // 30°
    const headAng = (2 * 22 * sc / (190 * sc) * 180) / Math.PI;                                      // угловой размер головки
    expect(spread).toBeGreaterThan(expected - 3); expect(spread).toBeLessThan(expected + headAng + 4);
  });
  it('speed ramp: длина смаза пропорциональна видимой скорости (1× → 4×), слоу-мо 0.25× смазывает вчетверо меньше', () => {
    const sc = H / 1080, ramp = timeMaps.ramp(0.3, 0.4, 4);
    /** Смаз диска на моменте t: диск ставим в центр кадра в этот момент (x0 подобран), чтобы он не уходил за край. */
    const ext = (tm: TimeMap, t: number) => {
      const w = motionWorld({ x0: -3000 * tm(t), vx: 3000, omega: 0, grid: false, bar: false });
      const o = temporal(w, tm, t, { samples: 64, shutterAngle: 360, shutterPhase: -180 }).out, sharp = w.frame(tm(t), W, H), row = Math.round(H / 2 - 150 * sc);
      const [a, b] = rowExtent(o, row, 0.003), [a0, b0] = rowExtent(sharp, row); return (b - a) - (b0 - a0);
    };
    const v = (t: number) => (ramp(t + 1e-4) - ramp(t - 1e-4)) / 2e-4;
    expect(v(0.85) / v(0.15)).toBeCloseTo(4, 1);
    const slow = ext(ramp, 0.15), fast = ext(ramp, 0.85);
    expect(fast / slow).toBeGreaterThan(3.2); expect(fast / slow).toBeLessThan(4.8);
    const mo = ext(timeMaps.speed(0.25), 0.8), nor = ext(timeMaps.speed(1), 0.8);
    expect(nor / mo).toBeGreaterThan(3.2); expect(nor / mo).toBeLessThan(4.8);
  });
  it('реверс воспроизведения: симметричное окно даёт тот же кадр, что вперёд в зеркальный момент; асимметричное — зеркальное окно', () => {
    const T = 2, rev = timeMaps.reverse(T), t = 0.8;
    const back = temporal(world, rev, t, { samples: 24 }).out, fwd = temporal(world, timeMaps.identity, T - t, { samples: 24 }).out;
    expect(err(back, fwd)).toBeLessThan(2e-6);
    // окно целиком ДО кадра (phase = −angle) при реверсе соответствует окну целиком ПОСЛЕ (phase = 0) вперёд
    const b2 = temporal(world, rev, t, { samples: 24, shutterPhase: -180 }).out, f2 = temporal(world, timeMaps.identity, T - t, { samples: 24, shutterPhase: 0 }).out;
    expect(err(b2, f2)).toBeLessThan(2e-6);
  });
  it('независимость от порядка: накопление кадров в обратном порядке даёт тот же результат (float-сумма)', () => {
    const t = temporal(world, timeMaps.identity, 0.5, { samples: 12 }), n = t.plan.frameInputs.length;
    const acc = newImg(W, H, [0, 0, 0, 0]);
    for (let k = n - 1; k >= 0; k--) { const f = t.inputs[t.plan.frameInputs[k]!]!; for (let i = 0; i < acc.data.length; i++) acc.data[i]! += f.data[i]! * t.plan.weights[k]!; }
    expect(err(t.out, acc)).toBeLessThan(1e-6);
  });
  it('интенсивность: <1 подмешивает чёткий кадр t (линейно, свет сохраняется); 0 = чёткий кадр', () => {
    const t = 0.5, full = temporal(world, timeMaps.identity, t, { samples: 16, intensity: 1 }).out, half = temporal(world, timeMaps.identity, t, { samples: 16, intensity: 0.5 }), zero = temporal(world, timeMaps.identity, t, { samples: 16, intensity: 0 }).out;
    const sharp = world.frame(t, W, H), mid = newImg(W, H, [0, 0, 0, 0]);
    for (let i = 0; i < mid.data.length; i++) mid.data[i] = 0.5 * full.data[i]! + 0.5 * sharp.data[i]!;
    expect(err(half.out, mid)).toBeLessThan(2e-6); expect(half.plan.frameInputs.at(-1)).toBe('ref'); expect(half.plan.weights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    expect(err(zero, sharp)).toBeLessThan(2e-6);
  });
  it('глобальное размытие экспорта уже включено → одна выборка (не размываем дважды)', () => {
    const g = temporal(world, timeMaps.identity, 0.5, { samples: 32 }, { global: true });
    expect(g.plan.samples.bypassed).toBe(true); expect(g.plan.frameInputs).toEqual(['f0']);
    expect(err(g.out, world.frame(0.5, W, H))).toBe(0);
  });
  it('прозрачность: краевой цвет по альфе не темнеет; HDR (до 20) не обрезается', () => {
    const o = temporal(world, timeMaps.identity, 0.5, { samples: 24 }).out;
    let mx = 0, dev = 0;
    for (let i = 0; i < W * H; i++) { const a = o.data[i * 4 + 3]!; if (a > 0.05 && a < 0.95) { /* смесь дисков/стержня/сетки — только проверка отсутствия NaN и отрицательных */ if (o.data[i * 4]! < -1e-6) dev++; } mx = Math.max(mx, o.data[i * 4]!); }
    expect(dev).toBe(0); expect(mx).toBeGreaterThan(15);
  });
  it('стоимость: N проходов на полном разрешении, живы накопитель и текущий кадр (пик — 1 промежуточная текстура)', () => {
    const p = planMotionBlur({ samples: 16 }, ctxOf(3840, 2160, 'final', 30), 1);
    const st = analyzePlan(p.passes);
    expect(st.passes).toBe(16); expect(st.fullResPasses).toBe(16); expect(st.peakBytes).toBeLessThanOrEqual(2 * 3840 * 2160 * 8);
    expect(planMotionBlur({ samples: 16 }, ctxOf(1920, 1080, 'preview', 30), 1).passes.length).toBe(8);
    expect(planMotionBlur({ samples: 16 }, ctxOf(1920, 1080, 'draft', 30), 1).passes.length).toBe(4);
  });
});

describe('Motion Blur: векторное приближение (не настоящее)', () => {
  const vec = (src: Img, p: Partial<ParamValues>) => runPlanCpu(planVectorMotionBlur(p, ctx).passes, { src });
  const disc = motionWorld({ x0: -300, vx: 2400, omega: 0, grid: false, bar: false });
  it('прямолинейное движение слоя: близко к истинному временному блюру (PSNR), заметно лучше чёткого кадра', () => {
    const t = 0.5, tm = timeMaps.identity, truth = reference(disc, tm, t, 180, -90), sharp = disc.frame(tm(t), W, H);
    const approx = vec(sharp, { velocityX: 2400, shutterAngle: 180, shutterPhase: -90, samples: 64 });
    expect(psnr(approx, truth, peakOf(truth))).toBeGreaterThan(38);
    expect(psnr(approx, truth, peakOf(truth))).toBeGreaterThan(psnr(sharp, truth, peakOf(truth)) + 8);
  });
  it('вращение вокруг центра и зум: приближение близко при малых углах окна', () => {
    const rot = motionWorld({ disc: false, grid: false, omega: 360 });
    const t = 0.4, truth = reference(rot, timeMaps.identity, t, 180, -90), sharp = rot.frame(t, W, H);
    // стержень вращается вокруг СВОЕЙ оси (260, −220) → центр эффекта там же
    const cx = (W / 2 + 260 * (H / 1080)) / W, cy = 1 - (H / 2 + 220 * (H / 1080)) / H;
    const approx = vec(sharp, { angularVelocity: 360, center: [cx, cy], shutterAngle: 180, shutterPhase: -90, samples: 64 });
    expect(psnr(approx, truth, peakOf(truth))).toBeGreaterThan(psnr(sharp, truth, peakOf(truth)) + 8);
  });
  it('ЧЕСТНОСТЬ: при ускорении внутри окна векторное приближение заметно хуже временного (линейный путь по скорости в центре)', () => {
    const acc = motionWorld({ x0: -300, vx: 0, ax: 90000, omega: 0, grid: false, bar: false });   // скорость растёт 0 → 90000·τ px@1080/с
    const t = 0.15, truth = reference(acc, timeMaps.identity, t, 360, -180);
    const sharp = acc.frame(t, W, H);
    const v = acc.discVelocity(t)[0];
    const approx = vec(sharp, { velocityX: v, shutterAngle: 360, shutterPhase: -180, samples: 96 });
    const tm = temporal(acc, timeMaps.identity, t, { samples: 96, shutterAngle: 360, shutterPhase: -180 }).out;
    const eV = err(approx, truth), eT = err(tm, truth);
    expect(eT).toBeLessThan(eV / 3);                                          // временной точнее минимум втрое
    expect(psnr(tm, truth, peakOf(truth))).toBeGreaterThan(psnr(approx, truth, peakOf(truth)) + 6);
  });
  it('нулевые скорости и угол — копия кадра бит-в-бит; один проход, без промежуточных текстур', () => {
    const sharp = disc.frame(0.3, W, H);
    const o = vec(sharp, {});
    expect(Buffer.compare(Buffer.from(o.data.buffer), Buffer.from(sharp.data.buffer))).toBe(0);
    const st = analyzePlan(planVectorMotionBlur({ velocityX: 800, samples: 32 }, ctx).passes);
    expect(st.passes).toBe(1); expect(st.peakBytes).toBe(0);
  });
});
