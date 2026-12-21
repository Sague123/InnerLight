import { describe, expect, it } from 'vitest';
import { encodedToOklab, hexToRgb, linearToOklab, luma, oklabDistance, ramp, rgbToHex, srgbDecode, srgbEncode, ss } from '../src/color.js';

describe('цвет', () => {
  it('sRGB туда-обратно, включая HDR и отрицательные значения', () => {
    for (const x of [-0.5, 0, 0.001, 0.0031308, 0.04, 0.2, 0.5, 1, 2.5]) expect(srgbDecode(srgbEncode(x))).toBeCloseTo(x, 9);
    expect(srgbEncode(1)).toBeCloseTo(1, 9);
    expect(srgbEncode(0.2140411)).toBeCloseTo(0.5, 5);
  });
  it('hex ↔ RGB, плохая строка → fallback', () => {
    expect(hexToRgb('#FF8000')[1]).toBeCloseTo(128 / 255, 9);
    expect(rgbToHex(hexToRgb('#00B140'))).toBe('#00B140');
    expect(hexToRgb('zzz', [1, 0, 0])).toEqual([1, 0, 0]);
  });
  it('Oklab: белый L=1, чёрный L=0, серые без цветности; расстояние чёрный↔белый = 1', () => {
    const w = linearToOklab([1, 1, 1]), k = linearToOklab([0, 0, 0]), g = linearToOklab([0.2, 0.2, 0.2]);
    expect(w[0]).toBeCloseTo(1, 4); expect(Math.abs(w[1])).toBeLessThan(1e-4); expect(Math.abs(w[2])).toBeLessThan(1e-4);
    expect(k[0]).toBeCloseTo(0, 6);
    expect(Math.abs(g[1])).toBeLessThan(1e-4);
    expect(oklabDistance(w, k, 1)).toBeCloseTo(1, 4);
    expect(oklabDistance(w, k, 0.5)).toBeCloseTo(0.5, 4);
  });
  it('известные значения Oklab (Ottosson): красный sRGB', () => {
    const r = linearToOklab([1, 0, 0]);
    expect(r[0]).toBeCloseTo(0.6279554, 4); expect(r[1]).toBeCloseTo(0.2248630, 4); expect(r[2]).toBeCloseTo(0.1258463, 4);
    expect(encodedToOklab([1, 0, 0])[0]).toBeCloseTo(0.6279554, 4);
  });
  it('luma Rec.709, smoothstep и рампа безопасны при равных краях', () => {
    expect(luma([1, 1, 1])).toBeCloseTo(1, 9);
    expect(ss(0.5, 0.5, 0.6)).toBe(1); expect(ss(0.5, 0.5, 0.4)).toBe(0);
    expect(ramp(0.2, 0.2, 0.3)).toBe(1);
    expect(ss(0, 1, 0.5)).toBeCloseTo(0.5, 9);
  });
});
