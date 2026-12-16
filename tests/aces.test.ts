/** Этап 17: обратная кривая ACES — медиа после тональной кривой кадра остаётся в своих цветах. */
import { describe, expect, it } from 'vitest';
import { acesForward, acesInverse } from '../src/app/renderer/render/aces.js';

describe('обратная ACES', () => {
  it('ACES(обратная(c)) ≈ c для всех цветов sRGB-куба (шаг 1/20), ошибка меньше полшага 8 бит', () => {
    let worst = 0;
    for (let r = 0; r <= 20; r++) for (let g = 0; g <= 20; g++) for (let b = 0; b <= 20; b++) {
      const c: [number, number, number] = [r / 20, g / 20, b / 20];
      const f = acesForward(acesInverse(c));
      worst = Math.max(worst, ...f.map((x, i) => Math.abs(x - c[i]!)));
    }
    expect(worst).toBeLessThan(0.5 / 255);
  });
});
