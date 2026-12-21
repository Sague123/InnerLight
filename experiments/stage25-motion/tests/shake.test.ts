import { describe, expect, it } from 'vitest';
import { runPlanCpu } from '../src/cpu.js';
import { boxDown, newImg } from '../src/image.js';
import { psnr, peakOf } from '../src/metrics.js';
import { fbm, hash1, impactEnvelope, noise1, shakeOverscan, shakePose } from '../src/motion.js';
import { analyzePlan, ctxOf, planShake, type PassDesc } from '../src/plan.js';
import { compose, makeScene } from '../src/scenes.js';

describe('Shake: детерминизм и плавность', () => {
  it('шум — чистая функция (одинаковые входы → одинаковый выход, независимо от порядка вызовов)', () => {
    const a = [0.1, 7.3, 2.2].map((t) => shakePose({ seed: 5 }, t));
    const b = [2.2, 7.3, 0.1].map((t) => shakePose({ seed: 5 }, t)).reverse();
    expect(a).toEqual(b);
    expect(hash1(3, 4, 5)).toBe(hash1(3, 4, 5));
  });
  it('|шум| ≤ 1, среднее ≈ 0, разные сиды и оси независимы', () => {
    let s = 0, m = 0, n = 0, same = 0;
    for (let i = 0; i < 4000; i++) { const x = i * 0.137; const v = fbm(x, 3, 0, 0.2); s += v; m = Math.max(m, Math.abs(v)); n++; if (Math.abs(v - fbm(x, 4, 0, 0.2)) < 1e-9) same++; }
    expect(m).toBeLessThanOrEqual(1); expect(Math.abs(s / n)).toBeLessThan(0.08); expect(same).toBe(0);
    expect(noise1(2, 1, 0)).not.toBe(noise1(2, 1, 1));
  });
  it('без скачков: значение непрерывно (липшицево), скорость непрерывна (ограниченное ускорение) — для любой плавности', () => {
    for (const sm of [0, 0.5, 1]) {
      const A = 100, f = 10, dt = 1e-4, p = { seed: 2, smoothness: sm, frequency: f, amount: A, rotation: 5, balance: -1 } as const;
      const x = (t: number) => shakePose(p, t).tx;
      let maxStep = 0, maxAcc = 0;
      for (let t = 0.01; t < 4; t += dt) { maxStep = Math.max(maxStep, Math.abs(x(t + dt) - x(t))); maxAcc = Math.max(maxAcc, Math.abs(x(t + dt) - 2 * x(t) + x(t - dt))); }
      expect(maxStep).toBeLessThanOrEqual(A * f * 7 * dt * 1.01);         // |dn/dx| ≤ 3.75 на октаву, с весами октав ≤ 7
      expect(maxAcc).toBeLessThanOrEqual(A * f * f * 54 * dt * dt * 1.01); // |d²n/dx²| ≤ 11.5 на октаву → ≤ 54: скорость не рвётся
    }
  });
  it('пиковое смещение ограничено амплитудой × вес оси, поворот — параметром', () => {
    let mx = 0, my = 0, mr = 0;
    for (let i = 0; i < 6000; i++) { const p = shakePose({ amount: 40, rotation: 3, balance: 0.5, seed: 9, smoothness: 0 }, i * 0.011); mx = Math.max(mx, Math.abs(p.tx)); my = Math.max(my, Math.abs(p.ty)); mr = Math.max(mr, Math.abs(p.rot)); }
    expect(mx).toBeLessThanOrEqual(40 * 0.5 + 1e-9); expect(my).toBeLessThanOrEqual(40 + 1e-9); expect(mr).toBeLessThanOrEqual(3 + 1e-9);
    expect(my).toBeGreaterThan(30); expect(mx).toBeGreaterThan(14);         // и правда доходит до пределов
  });
  it('баланс осей: −1 — только X, +1 — только Y', () => {
    for (let i = 0; i < 50; i++) { const t = i * 0.173; expect(Math.abs(shakePose({ balance: -1 }, t).ty)).toBe(0); expect(Math.abs(shakePose({ balance: 1 }, t).tx)).toBe(0); }
  });
  it('независимость от FPS: поза — функция времени, кадры любого fps дают те же значения в общих моментах', () => {
    const at = (fps: number, frame: number) => shakePose({ amount: 30, seed: 1 }, frame / fps);
    for (let k = 0; k < 24; k++) expect(at(24, k)).toEqual(at(120, k * 5));
    expect(at(60, 30)).toEqual(at(24, 12));
    // и в плане (без затвора) uniform-ы позы не зависят от fps
    const u = (fps: number) => planShake({ time: 0.5, amount: 30, edge: 'clamp' }, ctxOf(320, 180, 'final', fps)).passes[0]!.uniforms.uC;
    expect(u(24)).toEqual(u(144));
  });
});

describe('Shake: удар', () => {
  it('до удара нет смещения; пик не выше амплитуды; спад ≈ e⁻¹ за decay', () => {
    const p = { mode: 'impact', amount: 50, rotation: 2, frequency: 10, smoothness: 1, decay: 0.3, attack: 0, seed: 1 } as const;
    expect(shakePose(p, -0.01)).toEqual({ tx: 0, ty: 0, rot: 0, lnS: 0 });
    let peak = 0;
    for (let i = 0; i < 400; i++) peak = Math.max(peak, Math.abs(shakePose(p, i * 0.0005).tx));
    expect(peak).toBeLessThanOrEqual(50 + 1e-9); expect(peak).toBeGreaterThan(49.5);
    expect(impactEnvelope(0.3, 0, 0.3)).toBeCloseTo(Math.exp(-1), 12);
    expect(impactEnvelope(0.6, 0, 0.3)).toBeCloseTo(Math.exp(-2), 12);
  });
  it('атака: S-кривая до единицы, непрерывна; attack = 0 — мгновенный удар ровно в age = 0', () => {
    expect(impactEnvelope(0, 0.1, 0.3)).toBe(0); expect(impactEnvelope(0.1, 0.1, 0.3)).toBe(1); expect(impactEnvelope(0.05, 0.1, 0.3)).toBe(0.5);
    expect(impactEnvelope(-1e-9, 0, 0.3)).toBe(0); expect(impactEnvelope(0, 0, 0.3)).toBe(1);
  });
  it('чистое колебание (smoothness = 1): нули через 1/(2f)', () => {
    const f = 8, p = { mode: 'impact', amount: 30, frequency: f, smoothness: 1, decay: 5, attack: 0, balance: -1, seed: 3 } as const;
    const x = (t: number) => shakePose(p, t).tx;
    expect(Math.abs(x(1 / (4 * f)))).toBeLessThan(1e-9 * 30 + 1e-6);       // cos(π/2) = 0
    expect(Math.abs(x(3 / (4 * f)))).toBeLessThan(1e-6);
    expect(Math.sign(x(0.0)) * Math.sign(x(1 / (2 * f) + 1e-4))).toBe(-1);
  });
  it('smoothness = 0: шумовой удар, а не синус (форма отличается), но огибающая та же', () => {
    const a = shakePose({ mode: 'impact', smoothness: 1, frequency: 8, attack: 0, seed: 3 }, 0.07).tx, b = shakePose({ mode: 'impact', smoothness: 0, frequency: 8, attack: 0, seed: 3 }, 0.07).tx;
    expect(a).not.toBeCloseTo(b, 3);
  });
});

describe('Shake: overscan и края', () => {
  const W = 192, H = 108;
  const solid = newImg(W, H, [1, 1, 1, 1]);
  /** Кадр с покрытием: transparent-режим на ТОМ ЖЕ плане → альфа показывает, видны ли края. */
  const alphaMin = (plan: ReturnType<typeof planShake>, poses?: number[][]) => {
    const passes: PassDesc[] = plan.passes.map((p) => ({ ...p, uniforms: { ...p.uniforms, uEdge: 2 } }));
    if (poses) { const u = passes[0]!.uniforms; u.uA = poses[0] as [number, number, number, number]; u.uC = poses[1] as [number, number, number, number]; u.uB = poses[2] as [number, number, number, number]; u.uN = 1; }
    const out = runPlanCpu(passes, { src: solid });
    let m = 1; for (let i = 0; i < W * H; i++) m = Math.min(m, out.data[i * 4 + 3]!);
    return m;
  };
  it('overscan прячет края при любых позах в пределах амплитуды и поворота (300 моментов, 3 сида)', () => {
    for (const seed of [0, 1, 2]) for (let i = 0; i < 100; i++) {
      const plan = planShake({ time: i * 0.0731, seed, amount: 30, rotation: 6, smoothness: 0, edge: 'overscan', balance: 0.2 }, ctxOf(W, H));
      expect(alphaMin(plan)).toBeGreaterThan(1 - 1e-3);
    }
  });
  it('overscan строго покрывает крайние позы и не лишний (тесно: на 1.5 % меньше уже видны края)', () => {
    const sc = H / 1080, A = 40 * sc, R = 5, S = shakeOverscan(W, H, A, A, R);
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sr of [-1, 1]) {
      const pose = (s: number) => [sx * A, sy * A, (sr * R * Math.PI) / 180, s];
      const base = planShake({ edge: 'clamp' }, ctxOf(W, H));
      expect(alphaMin(base, [pose(S), pose(S), pose(S)])).toBeGreaterThan(1 - 1e-3);
    }
    const worst = [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([sx, sy]) => alphaMin(planShake({ edge: 'clamp' }, ctxOf(W, H)), [0, 1, 2].map(() => [sx! * A, sy! * A, (R * Math.PI) / 180, S * 0.985])));
    expect(Math.min(...worst)).toBeLessThan(0.95);
  });
  it('резерв overscan фиксируется параметром; при amount = 0 и rotation = 0 масштаб ровно 1 (кадр не трогается)', () => {
    const a = planShake({ amount: 10, rotation: 0, overscanLock: 0 }, ctxOf(W, H)), b = planShake({ amount: 10, rotation: 0, overscanLock: 50 }, ctxOf(W, H));
    expect(b.overscan).toBeGreaterThan(a.overscan);
    expect(planShake({ amount: 0, rotation: 0 }, ctxOf(W, H)).overscan).toBe(1);
  });
  it('impact + overscan: масштаб следует огибающей — до удара и после затухания ровно 1 (нет постоянной обрезки), на ударе покрывает кадр', () => {
    const p = { mode: 'impact', amount: 40, rotation: 3, attack: 0, decay: 0.2, edge: 'overscan', frequency: 9, seed: 4 } as const;
    const c = ctxOf(W, H);
    expect(planShake({ ...p, time: -0.5 }, c).overscan).toBe(1);
    expect(planShake({ ...p, time: 0 }, c).overscan).toBeGreaterThan(1.05);
    expect(planShake({ ...p, time: 2 }, c).overscan).toBeLessThan(1.001);
    for (let i = 0; i < 80; i++) expect(alphaMin(planShake({ ...p, time: i * 0.013 - 0.02, shutter: 180, samples: 8 }, c))).toBeGreaterThan(1 - 1e-3);
  });
  it('нулевая тряска возвращает вход бит-в-бит (нечётные размеры, HDR, прозрачность)', () => {
    const sc = makeScene('transparent', 203, 117), src = sc.layer;
    const out = runPlanCpu(planShake({ amount: 0, rotation: 0, edge: 'overscan' }, ctxOf(203, 117)).passes, { src });
    expect(Buffer.compare(Buffer.from(out.data.buffer), Buffer.from(src.data.buffer))).toBe(0);
  });
  it('transparent: краевые пиксели фона не темнеют, альфа плавно спадает; mirror — не пусто; clamp — альфа 1', () => {
    const sc = makeScene('transparent', 200, 113);
    const mk = (edge: string) => runPlanCpu(planShake({ time: 0.4, amount: 40, rotation: 5, seed: 1, edge }, ctxOf(200, 113)).passes, { src: compose(sc.layer, sc.backdrop) });
    const t = mk('transparent'), m = mk('mirror'), c = mk('clamp');
    let tmin = 1, mmin = 1, cmin = 1;
    for (let i = 0; i < 200 * 113; i++) { tmin = Math.min(tmin, t.data[i * 4 + 3]!); mmin = Math.min(mmin, m.data[i * 4 + 3]!); cmin = Math.min(cmin, c.data[i * 4 + 3]!); }
    expect(tmin).toBeLessThan(0.99); expect(mmin).toBeGreaterThan(1 - 1e-6); expect(cmin).toBeGreaterThan(1 - 1e-6);
  });
});

describe('Shake: разрешение и стоимость', () => {
  it('1080p и «4K» дают один кадр: поза в px@1080 масштабируется высотой (PSNR после усреднения)', () => {
    const lo = makeScene('text', 480, 270), hi = makeScene('text', 960, 540);
    const params = { time: 0.9, amount: 60, rotation: 3, seed: 2, edge: 'overscan' } as const;
    const a = runPlanCpu(planShake(params, ctxOf(480, 270)).passes, { src: compose(lo.layer, lo.backdrop) });
    const b = boxDown(runPlanCpu(planShake(params, ctxOf(960, 540)).passes, { src: compose(hi.layer, hi.backdrop) }), 2);
    const ref = boxDown(compose(hi.layer, hi.backdrop), 2);
    expect(psnr(a, b, peakOf(b))).toBeGreaterThan(30);
    expect(psnr(a, b, peakOf(b))).toBeGreaterThan(psnr(a, ref, peakOf(b)) + 6);   // поза реально сдвинула кадр, а совпадение — не от того, что ничего не произошло
  });
  it('стоимость: один проход, ни одной промежуточной текстуры, 4 чтения на пиксель без размытия', () => {
    const st = analyzePlan(planShake({ time: 1 }, ctxOf(3840, 2160)).passes);
    expect(st).toMatchObject({ passes: 1, fullResPasses: 1, peakBytes: 0, textureReads: 3840 * 2160 * 4 });
  });
  it('размытие по затвору: окно = угол/360/fps, число выборок по качеству и пути', () => {
    const f = (q: 'final' | 'preview' | 'draft', fps = 30) => planShake({ mode: 'impact', time: 0.01, amount: 80, shutter: 180, samples: 32, attack: 0, frequency: 14 }, ctxOf(1920, 1080, q, fps));
    expect(f('final').n).toBeGreaterThan(f('preview').n); expect(f('preview').n).toBeGreaterThan(f('draft').n);
    // окно в 24 fps в 2.5 раза длиннее, чем в 60 fps → длиннее путь
    expect(f('final', 24).pathPx).toBeGreaterThan(f('final', 60).pathPx);
  });
});
