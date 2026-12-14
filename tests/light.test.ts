import { describe, expect, it } from 'vitest';
import { attenuation, influenceRadius, kelvinTint, spotFactor } from '../src/core/light.js';

describe('свет', () => {
  it('температура: 6500 K нейтрально, 2700 K теплее, 10000 K холоднее', () => {
    const n = kelvinTint(6500);
    for (const c of n) expect(c).toBeCloseTo(1, 2);
    const warm = kelvinTint(2700), cold = kelvinTint(10000);
    expect(warm[0]).toBeGreaterThan(warm[2]);
    expect(cold[2]).toBeGreaterThan(cold[0]);
  });
  it('затухание: падает с расстоянием, на краю дальности — ноль', () => {
    expect(attenuation(1, 0, 2)).toBeGreaterThan(attenuation(3, 0, 2));
    expect(attenuation(5, 5, 2)).toBe(0);
    expect(attenuation(2, 0, 0)).toBe(1);
  });
  it('конус: внутри 1, снаружи 0, на краю — мягко', () => {
    const c = (deg: number) => Math.cos((deg * Math.PI) / 180);
    expect(spotFactor(c(0), 40, 0.5)).toBe(1);
    expect(spotFactor(c(30), 40, 0.5)).toBe(0);
    const mid = spotFactor(c(15), 40, 0.5);
    expect(mid).toBeGreaterThan(0); expect(mid).toBeLessThan(1);
  });
  it('радиус влияния: дальность или 5 %', () => {
    expect(influenceRadius(1, 4, 2)).toBe(4);
    expect(influenceRadius(1, 0, 2)).toBeCloseTo(Math.sqrt(20), 5);
  });
});
