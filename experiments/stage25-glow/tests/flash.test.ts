import { describe, expect, it } from 'vitest';
import { analyzePlan, ctxOf, planFlash } from '../src/plan.js';
import { runPlanCpu } from '../src/cpu.js';
import { newImg, type Img } from '../src/image.js';
import { makeScene } from '../src/scenes.js';
import type { ParamValues } from '../src/params.js';
import { decodeV, hexToRgb } from '../src/color.js';

const W = 160, H = 90;
const run = (src: Img, p: Partial<ParamValues>) => runPlanCpu(planFlash(p, ctxOf(src.w, src.h)).passes, { src });
const flat = (c: [number, number, number, number]) => newImg(W, H, c);
const px = (im: Img, ch = 0) => im.data[(40 * W + 70) * 4 + ch]!;

describe('Flash Pro', () => {
  it('интенсивность 0 → кадр идентичен входу бит-в-бит (любой режим)', () => {
    const src = makeScene('neon', W).layer;
    for (const blend of ['add', 'screen', 'mix']) { const o = run(src, { intensity: 0, blend }); for (let i = 0; i < src.data.length; i++) expect(o.data[i]).toBe(src.data[i]); }
  });
  it('add: s + C·I — линейно по интенсивности, без обрезания (HDR): 0.4 + 7 = 7.4', () => {
    const o = run(flat([0.4, 0.4, 0.4, 1]), { intensity: 7, color: '#FFFFFF', blend: 'add' });
    expect(px(o)).toBeCloseTo(7.4, 5);
    const a = run(flat([0.4, 0.4, 0.4, 1]), { intensity: 1 }), b = run(flat([0.4, 0.4, 0.4, 1]), { intensity: 3 });
    expect(px(b) - 0.4).toBeCloseTo(3 * (px(a) - 0.4), 5);
  });
  it('цвет: красный #FF2010 даёт линейные R=1, G≈decode(0x20), B≈decode(0x10) — множитель на интенсивность', () => {
    const o = run(flat([0, 0, 0, 1]), { intensity: 2, color: '#FF2010' }), lin = decodeV(hexToRgb('#FF2010', [1, 1, 1]));
    for (let c = 0; c < 3; c++) expect(px(o, c)).toBeCloseTo(2 * lin[c]!, 6);
    expect(px(o, 0)).toBeGreaterThan(50 * px(o, 1));
  });
  it('альфа не меняется; маска по альфе: на прозрачном света нет, без маски — есть; premultiplied — пропорционально альфе', () => {
    const t = flat([0, 0, 0, 0]);
    expect(px(run(t, { intensity: 1 }))).toBe(0); expect(px(run(t, { intensity: 1, maskByAlpha: false }))).toBe(1);
    expect(px(run(t, { intensity: 1, maskByAlpha: false }), 3)).toBe(0);
    expect(px(run(flat([0, 0, 0, 0.5]), { intensity: 1 }))).toBeCloseTo(0.5, 6);
  });
  it('screen: не больше add, на ярком (s ≥ 1) не добавляет ничего, на чёрном равен add', () => {
    expect(px(run(flat([2, 2, 2, 1]), { intensity: 3, blend: 'screen' }))).toBe(2);
    expect(px(run(flat([0, 0, 0, 1]), { intensity: 1.5, blend: 'screen' }))).toBeCloseTo(1.5, 6);
    const s = flat([0.5, 0.5, 0.5, 1]);
    expect(px(run(s, { intensity: 1, blend: 'screen' }))).toBeCloseTo(1, 6); expect(px(run(s, { intensity: 1, blend: 'add' }))).toBeCloseTo(1.5, 6);
  });
  it('mix: при интенсивности 1 весь кадр цвета вспышки, ниже — плавный переход, выше 1 — ещё ярче цели', () => {
    const s = flat([0.2, 0.6, 0.9, 1]);
    const one = run(s, { intensity: 1, color: '#FFFFFF', blend: 'mix' }); for (let c = 0; c < 3; c++) expect(px(one, c)).toBeCloseTo(1, 6);
    const half = run(s, { intensity: 0.5, color: '#FFFFFF', blend: 'mix' }); expect(px(half, 0)).toBeCloseTo(0.2 + 0.8 * 0.5, 6);
    expect(px(run(s, { intensity: 4, blend: 'mix' }))).toBeCloseTo(4, 5);
  });
  it('атака/затухание — только ключами: огибающая 0→2→0 даёт кадры, строго следующие за ней, без памяти между кадрами', () => {
    const src = flat([0.1, 0.1, 0.1, 1]), env = [0, 0.5, 2, 1.4, 0.9, 0.5, 0.2, 0], out = env.map((i) => px(run(src, { intensity: i })));
    out.forEach((v, k) => expect(v).toBeCloseTo(0.1 + env[k]!, 6));
    expect(px(run(src, { intensity: 2 }))).toBe(px(run(src, { intensity: 2 })));   // кадр — чистая функция параметров
  });
  it('нормализация параметров: интенсивность прижимается к 0…10, цвет и blend чинятся', () => {
    const p = planFlash({ intensity: 99, color: 'x', blend: 'z' as unknown as string }, ctxOf(W, H)).passes[0]!;
    expect(p.uniforms.uI).toBe(10); expect(p.uniforms.uMode).toBe(0); expect(p.uniforms.uColor).toEqual([10, 10, 10]);
  });
  it('стоимость: один проход, каждый тексель читается один раз, промежуточных текстур нет', () => {
    for (const [w, h] of [[1920, 1080], [3840, 2160]] as const) { const a = analyzePlan(planFlash({}, ctxOf(w, h)).passes); expect([a.passes, a.fullResPasses, a.textureReads, a.peakBytes]).toEqual([1, 1, w * h, 0]); }
  });
});
