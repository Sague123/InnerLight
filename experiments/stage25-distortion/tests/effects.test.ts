/** Математика эффектов на CPU-эталоне: изображение-«координаты» (preview-качество, aa = 1) возвращает положение источника точно. */
import { describe, expect, it } from 'vitest';
import { runPlanCpu } from '../src/cpu.js';
import { newImg, type Img } from '../src/image.js';
import { ctxOf, lensS, planEffect, planRipple, planWaveWarp, type PlanContext } from '../src/plan.js';
import type { EffectType, ParamValues } from '../src/params.js';
import { coordImage, flat, pix, srcAt } from './helpers.js';

const W = 193, H = 107, SC = H / 1080, ctx: PlanContext = ctxOf(W, H, 'preview');
const coord = coordImage(W, H);
const run = (t: EffectType, p: Partial<ParamValues>, src: Img = coord, map?: Img) => runPlanCpu(planEffect(t, p, ctx, { mapSize: map ? [map.w, map.h] : undefined }).passes, { src, ...(map ? { map } : {}) });
const near = (a: number, b: number, tol = 1e-4) => expect(Math.abs(a - b), `${a} vs ${b}`).toBeLessThan(tol);

describe('тождественность при нулевой силе', () => {
  const cases: [EffectType, Partial<ParamValues>][] = [['turbulentDisplace', { amount: 0 }], ['waveWarp', { amplitude: 0 }], ['ripple', { amplitude: 0 }], ['ripple', { radius: 0 }], ['bulgePinch', { strength: 0 }], ['twirl', { angle: 0 }], ['displacementMap', { amount: 0 }]];
  for (const [t, p] of cases) it(`${t} ${JSON.stringify(p)}`, () => {
    const pl = planEffect(t, p, ctxOf(W, H, 'final'), { mapSize: [W, H] });
    expect(pl.identity).toBe(true); expect(pl.aa).toBe(1);   // даже в финале: без подвыборок точная копия
    expect(run(t, p, coord, coord).data).toEqual(coord.data);
  });
});

describe('Wave Warp', () => {
  const A = 20, lam = 300;
  it('поперечная волна вдоль +x: смещение по y = A·sin(2π(x−x0)/λ)', () => {
    const out = run('waveWarp', { amplitude: A, wavelength: lam, direction: 0, speed: 0 });
    for (const x of [30, 70, 111, 150]) for (const y of [30, 55, 80]) {
      const p = srcAt(out, x, y);
      near(p[0], x + 0.5); near(p[1], y + 0.5 - A * SC * Math.sin((2 * Math.PI * (x + 0.5 - 0.5 * W)) / (lam * SC)));
    }
  });
  it('продольная волна двигает вдоль направления, форма triangle — пик ровно A', () => {
    const lon = run('waveWarp', { amplitude: A, wavelength: lam, direction: 0, displacement: 'longitudinal', speed: 0 });
    near(srcAt(lon, 60, 50)[1], 50.5);
    near(srcAt(lon, 60, 50)[0], 60.5 - A * SC * Math.sin((2 * Math.PI * (60.5 - 0.5 * W)) / (lam * SC)));
    const tri = run('waveWarp', { amplitude: A, wavelength: lam, shape: 'triangle', speed: 0 });
    let peak = 0; for (let x = 20; x < 170; x++) peak = Math.max(peak, Math.abs(srcAt(tri, x, 50)[1] - 50.5));
    expect(peak).toBeGreaterThan(A * SC * 0.97); expect(peak).toBeLessThanOrEqual(A * SC * 1.0001);
  });
  it('направление 90° — волна бежит вверх, смещение поперёк (по x)', () => {
    const out = run('waveWarp', { amplitude: A, wavelength: lam, direction: 90, speed: 0 });
    const y = 40, x = 100, p = srcAt(out, x, y);
    near(p[1], y + 0.5); near(p[0], x + 0.5 + A * SC * Math.sin((2 * Math.PI * (y + 0.5 - 0.5 * H)) / (lam * SC)));
  });
  it('время и фаза взаимозаменяемы: скорость·время = −фаза/360; стейтлесс и не зависит от fps', () => {
    const a = planWaveWarp({ amplitude: A, phase: 90, speed: 0 }, ctx), b = planWaveWarp({ amplitude: A, speed: 1, time: 0.25 }, ctx);
    expect(a.passes[0]!.uniforms.uPh).toBeCloseTo(b.passes[0]!.uniforms.uPh as number, 12);
    expect(planWaveWarp({ amplitude: A, speed: 0.5, time: 7.3 }, ctxOf(W, H, 'preview', 24)).passes).toEqual(planWaveWarp({ amplitude: A, speed: 0.5, time: 7.3 }, ctxOf(W, H, 'preview', 144)).passes);
    // огромное время не теряет точность: фаза сворачивается в [0,1) в double
    const big = planWaveWarp({ amplitude: A, speed: 0.37, time: 30000 }, ctx).passes[0]!.uniforms.uPh as number;
    expect(big).toBeGreaterThanOrEqual(0); expect(big).toBeLessThan(1);
  });
  it('масштаб относительно 1080p: тот же эффект в 2× кадре даёт вдвое большие пиксельные величины', () => {
    const a = planWaveWarp({ amplitude: A, wavelength: lam }, ctxOf(960, 540, 'final')).passes[0]!.uniforms, b = planWaveWarp({ amplitude: A, wavelength: lam }, ctxOf(1920, 1080, 'final')).passes[0]!.uniforms;
    near(b.uAmp as number, 2 * (a.uAmp as number), 1e-9); near(b.uLam as number, 2 * (a.uLam as number), 1e-9);
  });
});

describe('Ripple', () => {
  const R = 400, A = 30, freq = 14, c = [0.5, 0.5];
  const cx = c[0]! * W, cy = c[1]! * H;
  it('впереди фронта кадр не тронут, позади — радиальные волны с амплитудой ≤ A', () => {
    const out = run('ripple', { radius: R, amplitude: A, frequency: freq, decay: 0, width: 5 });
    let maxd = 0, behind = 0;
    for (let y = 2; y < H - 2; y += 3) for (let x = 2; x < W - 2; x += 3) {
      const r = Math.hypot(x + 0.5 - cx, y + 0.5 - cy), p = srcAt(out, x, y), d = Math.hypot(p[0] - x - 0.5, p[1] - y - 0.5);
      if (r > R * SC + 0.01) expect(d, `снаружи ${x},${y}`).toBeLessThan(1e-9);
      else { maxd = Math.max(maxd, d); behind++; }
    }
    expect(behind).toBeGreaterThan(100); expect(maxd).toBeLessThanOrEqual(A * SC * 1.0001); expect(maxd).toBeGreaterThan(A * SC * 0.5);
  });
  it('формула в точке: k = A·ss(0,w,u)·e^(−decay·u)·sin(2π·u/λ), направление — радиальное', () => {
    const p0 = { radius: R, amplitude: A, frequency: freq, decay: 1.5, width: 60 };
    const out = run('ripple', p0), x = 120, y = 70;
    const dx = x + 0.5 - cx, dy = y + 0.5 - cy, r = Math.hypot(dx, dy), u = R * SC - r, lam = (1000 / freq) * SC, w = 60 * SC;
    const t = Math.min(Math.max(u / w, 0), 1), ssu = t * t * (3 - 2 * t), r0 = Math.min(Math.max(r / (0.5 * lam), 0), 1), inner = r0 * r0 * (3 - 2 * r0);
    const k = A * SC * ssu * Math.exp((-1.5 / (100 * SC)) * u) * inner * Math.sin(2 * Math.PI * ((u / lam) - Math.floor(u / lam)));
    const p = srcAt(out, x, y);
    near(p[0], x + 0.5 - (k * dx) / r); near(p[1], y + 0.5 - (k * dy) / r);
  });
  it('затухание: амплитуда у фронта больше, чем глубоко позади', () => {
    const out = run('ripple', { radius: 700, amplitude: A, frequency: freq, decay: 4, width: 30 });
    const peakIn = (r0: number, r1: number) => { let m = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const r = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) / SC; if (r >= r0 && r < r1) { const p = srcAt(out, x, y); m = Math.max(m, Math.hypot(p[0] - x - 0.5, p[1] - y - 0.5)); } } return m; };
    const front = peakIn(560, 700), deep = peakIn(120, 260);
    expect(front).toBeGreaterThan(8 * deep);
  });
  it('радиус и скорость фронта: радиус + скорость·время', () => {
    const a = planRipple({ radius: 200, frontSpeed: 400, time: 0.5 }, ctx).passes[0]!.uniforms.uR, b = planRipple({ radius: 400 }, ctx).passes[0]!.uniforms.uR;
    expect(a).toBeCloseTo(b as number, 12);
    expect(planRipple({ radius: 100, frontSpeed: -400, time: 1 }, ctx).identity).toBe(true);   // фронт ушёл в центр
  });
  it('в самом центре нет шва: смещение стремится к нулю', () => {
    const out = run('ripple', { radius: 600, amplitude: 60, decay: 0 });
    const p = srcAt(out, Math.floor(cx), Math.floor(cy));
    expect(Math.hypot(p[0] - Math.floor(cx) - 0.5, p[1] - Math.floor(cy) - 0.5)).toBeLessThan(0.1);
  });
});

describe('Bulge / Pinch', () => {
  const R = 300, rpx = R * SC, cx = 0.5 * W, cy = 0.5 * H;
  it('формула: r_src = r·(1 − S(1 − r/R)²) внутри радиуса, снаружи — тождество', () => {
    for (const strength of [-1, -0.4, 0.3, 1]) {
      const out = run('bulgePinch', { radius: R, strength }), S = lensS(strength);
      for (const [x, y] of [[100, 54], [90, 50], [110, 60], [60, 54], [150, 20]] as const) {
        const dx = x + 0.5 - cx, dy = y + 0.5 - cy, r = Math.hypot(dx, dy), p = srcAt(out, x, y);
        const m = r >= rpx ? 1 : 1 - S * (1 - r / rpx) ** 2;
        near(p[0], cx + dx * m); near(p[1], cy + dy * m);
      }
    }
  });
  it('Bulge увеличивает центр (источник ближе к центру), Pinch сжимает; ×20 и ×0.29 на краях диапазона', () => {
    const rIn = (s: number) => { const o = run('bulgePinch', { radius: R, strength: s }), p = srcAt(o, 104, 58); return Math.hypot(p[0] - cx, p[1] - cy) / Math.hypot(104.5 - cx, 58.5 - cy); };
    expect(rIn(0.5)).toBeLessThan(1); expect(rIn(-0.5)).toBeGreaterThan(1);
    expect(1 / (1 - lensS(1))).toBeCloseTo(20, 6); expect(1 / (1 + 2.5)).toBeCloseTo(0.2857, 3);
  });
  it('монотонное отображение (нет складок) и гладкая стыковка на радиусе при любой силе', () => {
    for (let s = -1; s <= 1.0001; s += 0.25) {
      const S = lensS(s); let prev = -1;
      for (let i = 0; i <= 400; i++) { const t = i / 400, rs = t * (1 - S * (1 - t) ** 2); expect(rs, `s=${s} t=${t}`).toBeGreaterThan(prev - 1e-12); prev = rs; }
      const eps = 1e-3, slopeAtEdge = ((1 - eps) * (1 - S * eps * eps) - 1) / -eps;     // d r_src / d r при r → R
      near(slopeAtEdge, 1, 5e-3);
    }
  });
});

describe('Twirl', () => {
  const R = 300, rpx = R * SC, cx = 0.5 * W, cy = 0.5 * H, ang = 120;
  it('формула: источник = c + Rot(−θ)(q − c), θ = угол·(1 − r/R)²', () => {
    const out = run('twirl', { radius: R, angle: ang });
    for (const [x, y] of [[100, 54], [120, 70], [70, 40], [96, 53], [10, 5]] as const) {
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy, r = Math.hypot(dx, dy), p = srcAt(out, x, y);
      const th = r >= rpx ? 0 : ((ang * Math.PI) / 180) * (1 - r / rpx) ** 2;
      near(p[0], cx + Math.cos(th) * dx + Math.sin(th) * dy); near(p[1], cy - Math.sin(th) * dx + Math.cos(th) * dy);
    }
  });
  it('положительный угол вращает содержимое ПРОТИВ часовой (яркая точка уезжает вверх от оси +x)', () => {
    const src = newImg(W, H, [0, 0, 0, 1]);
    const r0 = 20, dotX = Math.round(cx + r0), dotY = Math.round(cy);
    for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) src.data.set([5, 5, 5, 1], ((H - 1 - (dotY + y)) * W + dotX + x) * 4);
    const out = run('twirl', { radius: 60 / SC, angle: 90 }, src);
    let best = 0, bx = 0, by = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const v = pix(out, x, y)[0]; if (v > best) { best = v; bx = x; by = y; } }
    const th = (Math.PI / 2) * (1 - 20 / 60) ** 2;
    expect(best).toBeGreaterThan(0.5);
    expect(by).toBeGreaterThan(Math.round(cy) + 5);                 // уехала вверх (y растёт вверх)
    near(Math.atan2(by - cy, bx - cx), th, 0.12);
  });
});

describe('Displacement Map', () => {
  const mapOf = (rgba: [number, number, number, number], w = W, h = H) => newImg(w, h, rgba);
  const A = 40, ap = A * SC;
  it('серая нейтральная карта и «ничего» — тождество', () => {
    expect(run('displacementMap', { amount: A }, coord, mapOf([0.5, 0.5, 0.5, 1])).data).toEqual(coord.data);
    expect(run('displacementMap', { amount: A, channelX: 'none', channelY: 'none' }, coord, mapOf([1, 1, 1, 1])).data).toEqual(coord.data);
  });
  it('red = 1 двигает содержимое на +x на «Силу», green = 0 — на +y (источник берётся с обратной стороны)', () => {
    const o = run('displacementMap', { amount: A }, coord, mapOf([1, 0, 0, 1])), p = srcAt(o, 100, 50);
    near(p[0], 100.5 - ap); near(p[1], 50.5 + ap);
  });
  it('каналы: blue/alpha/luma выбираются независимо; amount < 0 инвертирует; balance = 1 гасит X', () => {
    const m = mapOf([0.2, 0.4, 0.9, 1]);
    near(srcAt(run('displacementMap', { amount: A, channelX: 'blue', channelY: 'none' }, coord, m), 100, 50)[0], 100.5 - 2 * (0.9 - 0.5) * ap);
    near(srcAt(run('displacementMap', { amount: A, channelX: 'luma', channelY: 'none' }, coord, m), 100, 50)[0], 100.5 - 2 * (0.2126 * 0.2 + 0.7152 * 0.4 + 0.0722 * 0.9 - 0.5) * ap);
    const half = mapOf([0.1, 0.1, 0.1, 0.25]);
    half.data.fill(0); for (let i = 0; i < W * H; i++) half.data.set([0.01, 0.01, 0.01, 0.25], i * 4);   // premultiplied
    near(srcAt(run('displacementMap', { amount: A, channelX: 'alpha', channelY: 'none' }, coord, half), 100, 50)[0], 100.5 - 2 * (0.25 - 0.5) * ap);
    near(srcAt(run('displacementMap', { amount: -A, channelX: 'red', channelY: 'none' }, coord, mapOf([1, 0, 0, 1])), 100, 50)[0], 100.5 + ap);
    near(srcAt(run('displacementMap', { amount: A, balance: 1 }, coord, mapOf([1, 0, 0, 1])), 100, 50)[0], 100.5);
  });
  it('полупрозрачная карта читается над нейтральным серым: красный с α = 0.5 даёт половину смещения; α = 0 — нет смещения', () => {
    const half = mapOf([0.5, 0, 0, 0.5]);                 // premultiplied: straight red = 1, α = 0.5
    near(srcAt(run('displacementMap', { amount: A, channelY: 'none' }, coord, half), 100, 50)[0], 100.5 - 0.5 * ap);
    expect(run('displacementMap', { amount: A }, coord, mapOf([0, 0, 0, 0])).data).toEqual(coord.data);
  });
  it('размещение: center — вне карты смещения нет, tile — период карты, stretch — на весь кадр', () => {
    const mw = 61, mh = 41, m = newImg(mw, mh, [0, 0, 0, 1]);
    for (let row = 0; row < mh; row++) for (let x = 0; x < mw; x++) m.data.set([x / (mw - 1), 0.5, 0, 1], (row * mw + x) * 4);   // красный — рамп по x карты
    const sh = (fit: string, x: number) => srcAt(run('displacementMap', { amount: A, mapFit: fit, channelY: 'none' }, coord, m), x, 50)[0] - (x + 0.5);
    expect(sh('center', 5)).toBe(0); expect(sh('center', W - 5)).toBe(0);          // вне карты
    expect(Math.abs(sh('center', 110))).toBeGreaterThan(0.5);                           // внутри
    near(sh('tile', 20), sh('tile', 20 + mw), 1e-4);                                 // период
    expect(sh('stretch', 1)).toBeGreaterThan(ap * 0.9); expect(sh('stretch', W - 2)).toBeLessThan(-ap * 0.9);   // рамп карты растянут на весь кадр
    expect(Math.abs(sh('stretch', 96))).toBeLessThan(ap * 0.1);
  });
});

describe('Turbulent Displace', () => {
  it('смещение ограничено разумной границей, баланс осей работает, офсет сдвигает поле', () => {
    const o = run('turbulentDisplace', { amount: 100, scale: 80, complexity: 3, seed: 2 });
    let maxd = 0;
    for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) { const p = srcAt(o, x, y); maxd = Math.max(maxd, Math.abs(p[0] - x - 0.5), Math.abs(p[1] - y - 0.5)); }
    expect(maxd).toBeLessThan(100 * SC * 1.35); expect(maxd).toBeGreaterThan(100 * SC * 0.3);
    const v = run('turbulentDisplace', { amount: 100, scale: 80, balance: -1, seed: 2 }), hz = srcAt(v, 77, 50);
    near(hz[1], 50.5, 1e-9);                                                                    // −1: только горизонталь
    const sh = run('turbulentDisplace', { amount: 100, scale: 80, seed: 2, offset: [20 / SC, 0] });
    const base = run('turbulentDisplace', { amount: 100, scale: 80, seed: 2 });
    near(srcAt(sh, 50, 50)[0] - 50.5, srcAt(base, 50 + 20, 50)[0] - 70.5, 1e-4);                // поле сдвинуто на 20 px
  });
});
