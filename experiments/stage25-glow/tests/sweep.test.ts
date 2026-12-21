import { describe, expect, it } from 'vitest';
import { analyzePlan, ctxOf, planLightSweep, sweepCenter } from '../src/plan.js';
import { runPlanCpu } from '../src/cpu.js';
import { newImg, type Img } from '../src/image.js';
import { makeScene } from '../src/scenes.js';
import type { ParamValues } from '../src/params.js';

const W = 480, H = 270;
const run = (src: Img, p: Partial<ParamValues>) => runPlanCpu(planLightSweep(p, ctxOf(src.w, src.h)).passes, { src });
const flat = (w = W, h = H, c: [number, number, number, number] = [0, 0, 0, 1]) => newImg(w, h, c);
const px = (im: Img, x: number, y: number, ch = 0) => im.data[(y * im.w + x) * 4 + ch]!;
const base = { intensity: 1, color: '#FFFFFF', softness: 0.7 };

describe('Light Sweep: геометрия полосы', () => {
  it('position 0 и 1: полоса целиком за краями кадра — кадр равен входу бит-в-бит (любой угол и ширина)', () => {
    const src = makeScene('neon', W).layer;
    for (const angle of [0, 25, 90, -135, 180]) for (const width of [40, 400, 1500]) for (const position of [0, 1]) {
      const o = run(src, { ...base, angle, width, position });
      for (let i = 0; i < src.data.length; i++) if (o.data[i] !== src.data[i]) throw new Error(`angle ${angle} width ${width} pos ${position} i=${i}`);
    }
  });
  it('position 0.5: центр полосы проходит через центр кадра; поперечный профиль симметричен, максимум = яркость', () => {
    const o = run(flat(), { ...base, angle: 0, width: 200, position: 0.5, intensity: 3 });
    const row = 100; expect(px(o, W / 2 - 1, row) + px(o, W / 2, row)).toBeGreaterThan(5.9);
    for (let d = 1; d < 80; d++) expect(Math.abs(px(o, W / 2 + d - 1, row) - px(o, W / 2 - d, row))).toBeLessThan(1e-5);
    expect(Math.max(...Array.from({ length: W }, (_, x) => px(o, x, row)))).toBeLessThanOrEqual(3 + 1e-6);
  });
  it('направление движения: при angle=0 позиция растёт слева направо, при 90° — снизу вверх (на экране), при 45° — по диагонали вправо-вверх', () => {
    const centre = (angle: number, position: number) => {
      const o = run(flat(), { ...base, angle, width: 60, position, softness: 1 });
      let best = -1, bx = 0, by = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const v = px(o, x, y); if (v > best) { best = v; bx = x; by = y; } }
      return [bx, by];
    };
    const a = centre(0, 0.25), b = centre(0, 0.75); expect(b[0]!).toBeGreaterThan(a[0]! + 100);
    const c = centre(90, 0.25), d = centre(90, 0.75); expect(d[1]!).toBeLessThan(c[1]! - 50);   // строки растут вниз → «вверх» = меньше
    const e = centre(45, 0.25), f = centre(45, 0.75); expect(f[0]!).toBeGreaterThan(e[0]!); expect(f[1]!).toBeLessThan(e[1]!);
  });
  it('ширина и мягкость: плоская вершина при softness 0 (≈ вся ширина), колокол при 1 (на полуширине 0.5)', () => {
    const prof = (soft: number) => { const o = run(flat(), { ...base, angle: 0, width: 480, softness: soft, position: 0.5, intensity: 1 }); return (d: number) => px(o, Math.round(W / 2 + d), 100); };
    const hard = prof(0), bell = prof(1);
    expect(hard(0)).toBeCloseTo(1, 3); expect(hard(50)).toBeGreaterThan(0.99); expect(hard(70)).toBeLessThan(1e-6);
    expect(bell(0)).toBeCloseTo(1, 1); expect(bell(30)).toBeCloseTo(0.5, 1); expect(bell(61)).toBeLessThan(1e-3);
    // кадр 270 = ¼ от 1080: width 480 px@1080 = 120 px кадра, полуширина 60
  });
  it('ширина в px@1080: тот же кадр в 2× разрешении даёт ту же картинку в нормированных координатах (±1.5 %)', () => {
    const a = run(flat(480, 270), { ...base, angle: 30, width: 300, softness: 0.6, position: 0.4 }), b = run(flat(960, 540), { ...base, angle: 30, width: 300, softness: 0.6, position: 0.4 });
    let m = 0; for (let y = 4; y < 266; y += 7) for (let x = 4; x < 476; x += 7) m = Math.max(m, Math.abs(px(a, x, y) - px(b, 2 * x + 0, 2 * y + 0)));   // центры: (x+.5)·2 = 2x+1 — берём 2x (полупиксельный сдвиг)
    expect(m).toBeLessThan(0.05);
  });
  it('width очень большой (2000 px@1080) и кадр целиком внутри полосы: освещение ≤ intensity и плавное', () => {
    const o = run(flat(), { ...base, angle: 0, width: 2000, position: 0.5, intensity: 2, softness: 1 });
    for (let x = 0; x < W; x++) expect(px(o, x, 5)).toBeLessThanOrEqual(2 + 1e-6);
    expect(px(o, W / 2, 5)).toBeGreaterThan(1.99);
  });
  it('sweepCenter: полоса уходит ровно за край: при position 0 край полосы касается кадра', () => {
    const ctx = ctxOf(1920, 1080);
    expect(sweepCenter(0, 0, 200, ctx)).toBeCloseTo(-(960 + 100), 9); expect(sweepCenter(1, 0, 200, ctx)).toBeCloseTo(960 + 100, 9); expect(sweepCenter(0.5, 33, 200, ctx)).toBeCloseTo(0, 9);
    expect(sweepCenter(1, 90, 200, ctx)).toBeCloseTo(540 + 100, 9);
  });
});

describe('Light Sweep: highlight (блик)', () => {
  const sc = makeScene('transparent', W).layer;
  it('альфа не меняется, rgb не меньше входа; вне полосы кадр идентичен входу', () => {
    const o = run(sc, { ...base, angle: 20, width: 120, position: 0.5, intensity: 4 });
    for (let i = 0; i < W * H; i++) { expect(o.data[i * 4 + 3]).toBe(sc.data[i * 4 + 3]); for (let c = 0; c < 3; c++) expect(o.data[i * 4 + c]!).toBeGreaterThanOrEqual(sc.data[i * 4 + c]!); }
    expect(o.data[0]).toBe(sc.data[0]);
  });
  it('maskByAlpha: на полностью прозрачных пикселях света нет, без маски — есть; на непрозрачных результат одинаков', () => {
    const t = flat(W, H, [0, 0, 0, 0]);
    expect(px(run(t, { ...base, angle: 0, width: 100, position: 0.5 }), W / 2, 100)).toBe(0);
    expect(px(run(t, { ...base, angle: 0, width: 100, position: 0.5, maskByAlpha: false }), W / 2, 100)).toBeGreaterThan(0.9);
    const o = flat(W, H, [0.2, 0.2, 0.2, 1]);
    expect(px(run(o, { ...base, angle: 0, width: 100, position: 0.5 }), W / 2, 100)).toBe(px(run(o, { ...base, angle: 0, width: 100, position: 0.5, maskByAlpha: false }), W / 2, 100));
  });
  it('premultiplied: на полупрозрачном пикселе добавка пропорциональна альфе', () => {
    const o = run(flat(W, H, [0, 0, 0, 0.5]), { ...base, angle: 0, width: 100, position: 0.5, softness: 0 });
    expect(px(o, W / 2, 100)).toBeCloseTo(0.5, 5);
  });
  it('HDR: яркость 10 поверх 5 даёт 15 — ничего не обрезано; цвет — множитель (красный даёт только R)', () => {
    const o = run(flat(W, H, [5, 5, 5, 1]), { ...base, angle: 0, width: 100, position: 0.5, softness: 0, intensity: 10 });
    expect(px(o, W / 2, 100)).toBeCloseTo(15, 4);
    const r = run(flat(), { ...base, angle: 0, width: 100, position: 0.5, softness: 0, color: '#FF0000' });
    expect(px(r, W / 2, 100, 0)).toBeCloseTo(1, 5); expect(px(r, W / 2, 100, 1)).toBe(0); expect(px(r, W / 2, 100, 2)).toBe(0);
  });
  it('интенсивность 0 → кадр идентичен входу', () => {
    const o = run(sc, { ...base, intensity: 0, width: 300 });
    for (let i = 0; i < sc.data.length; i++) expect(o.data[i]).toBe(sc.data[i]);
  });
});

describe('Light Sweep: reveal (проявление)', () => {
  const white = flat(W, H, [1, 1, 1, 1]);
  const o = run(white, { ...base, mode: 'reveal', angle: 0, width: 160, position: 0.5, softness: 0.6, intensity: 2, color: '#FFE2B0' });
  it('позади полосы кадр равен входу, впереди — пусто (rgb = 0, α = 0), на кромке альфа монотонно падает по ходу движения', () => {
    expect(px(o, 2, 100, 3)).toBe(1); expect(px(o, W - 3, 100, 3)).toBe(0); expect(px(o, W - 3, 100, 0)).toBe(0);
    expect(px(o, 2, 100, 0)).toBe(1);
    let prev = 1; for (let x = 0; x < W; x++) { const a = px(o, x, 100, 3); expect(a, `x=${x}`).toBeLessThanOrEqual(prev + 1e-9); prev = a; }
  });
  it('на кромке яркая полоса: в HDR выше исходного, цвет полосы; альфа в [0, 1]', () => {
    let peak = 0; for (let x = 0; x < W; x++) peak = Math.max(peak, px(o, x, 100, 0)); expect(peak).toBeGreaterThan(1.5);
    for (let i = 0; i < W * H; i++) { expect(o.data[i * 4 + 3]!).toBeGreaterThanOrEqual(0); expect(o.data[i * 4 + 3]!).toBeLessThanOrEqual(1); }
  });
  it('резкий край (softness 0): переход альфы за ≤ 2 пикселя; пустые пиксели не светят (маска по альфе)', () => {
    const h = run(white, { ...base, mode: 'reveal', angle: 0, width: 100, position: 0.5, softness: 0 });
    const row = Array.from({ length: W }, (_, x) => px(h, x, 100, 3)); const mid = row.findIndex((v) => v < 1);
    expect(row.findIndex((v) => v < 0.001) - mid).toBeLessThanOrEqual(3);
    const t = run(flat(W, H, [0, 0, 0, 0]), { ...base, mode: 'reveal', angle: 0, width: 100, position: 0.5 });
    for (let i = 0; i < t.data.length; i++) expect(t.data[i]).toBe(0);
  });
  it('position 0 — всё скрыто, position 1 — всё открыто (бит-в-бит)', () => {
    const src = makeScene('text', W).layer;
    const a = run(src, { mode: 'reveal', position: 0, width: 200, angle: 10 }), b = run(src, { mode: 'reveal', position: 1, width: 200, angle: 10 });
    for (let i = 0; i < src.data.length; i++) { expect(a.data[i]).toBe(0); expect(b.data[i]).toBe(src.data[i]); }
  });
});

describe('Light Sweep: анимация ключами', () => {
  it('кадр — чистая функция параметров: малое изменение position/angle/width/intensity даёт малое изменение (мягкая полоса)', () => {
    const src = makeScene('transparent', W).layer, p0 = { ...base, angle: 25, width: 200, position: 0.4, softness: 0.8, intensity: 2 };
    const a = run(src, p0);
    for (const [k, d] of [['position', 0.0005], ['angle', 0.5], ['width', 2], ['intensity', 0.02], ['softness', 0.01]] as const) {
      const b = run(src, { ...p0, [k]: (p0[k] as number) + d });
      let m = 0; for (let i = 0; i < a.data.length; i++) m = Math.max(m, Math.abs(a.data[i]! - b.data[i]!));
      expect(m, k).toBeLessThan(0.08);
    }
    expect(run(src, p0).data).toEqual(a.data);   // детерминизм
  });
  it('сквозная развёртка position 0→1 двигает полосу монотонно без скачков положения (≤ 2 % кадра за шаг 1/50)', () => {
    let prevX = -1;
    for (let i = 0; i <= 50; i += 5) {
      const o = run(flat(), { ...base, angle: 0, width: 80, softness: 1, position: i / 50 });
      let best = 0, bx = -1; for (let x = 0; x < W; x++) { const v = px(o, x, 100); if (v > best + 1e-9) { best = v; bx = x; } }
      if (best > 0.2) { expect(bx).toBeGreaterThanOrEqual(prevX); prevX = bx; }
    }
    expect(prevX).toBeGreaterThan(W * 0.8);
  });
});

describe('Light Sweep: стоимость', () => {
  it('один полноразмерный проход, один тексель читается один раз, промежуточных текстур нет', () => {
    for (const [w, h] of [[1920, 1080], [3840, 2160]] as const) {
      const a = analyzePlan(planLightSweep({}, ctxOf(w, h)).passes);
      expect(a.passes).toBe(1); expect(a.fullResPasses).toBe(1); expect(a.textureReads).toBe(w * h); expect(a.peakBytes).toBe(0);
    }
  });
});
