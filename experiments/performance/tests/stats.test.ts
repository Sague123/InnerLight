import { expect, it } from 'vitest';
import { dist, isSoftwareRenderer, playback, seededTimes, slope, type Tick } from '../src/stats.js';

it('перцентили — ближайший ранг', () => {
  const d = dist(Array.from({ length: 20 }, (_, i) => i + 1));
  expect([d.p50, d.p95, d.max, d.avg]).toEqual([10, 19, 20, 10.5]);
});

it('ровная игра 60 fps: всё показано, ничего не пропущено', () => {
  const ticks: Tick[] = Array.from({ length: 60 }, (_, i) => [1000 + (i * 1000) / 60, (i + 0.5) / 60, 0]);
  const p = playback(ticks, 0, 1, 60);
  expect([p.presented, p.dropped, p.exact, p.interval.p50]).toEqual([60, 0, 60, 16.67]);
  expect(p.presentedFps).toBe(60);
  expect(p.clockRate).toBeCloseTo(1, 1);
});

it('цикл 120 Гц не даёт больше кадров, чем в клипе', () => {
  const ticks: Tick[] = Array.from({ length: 120 }, (_, i) => [(i * 1000) / 120, (i + 0.25) / 120, 0]);
  const p = playback(ticks, 0, 1, 60);
  expect([p.presented, p.dropped]).toEqual([60, 0]);
  expect(p.loopFps).toBeCloseTo(120, 0);
});

it('тормоза: пропуски и неточные кадры считаются отдельно', () => {
  // нарисован каждый четвёртый кадр, половина — со старой картинкой видео
  const ticks: Tick[] = Array.from({ length: 15 }, (_, i) => [(i * 1000) / 15, (i * 4 + 0.5) / 60, i % 2]);
  const p = playback(ticks, 0, 1, 60);
  expect([p.presented, p.dropped, p.droppedPct, p.exact]).toEqual([15, 45, 75, 8]);
  expect(p.presentedFps).toBe(15);
  expect(p.exactFps).toBe(8);
});

it('пустой замер не делит на ноль', () => {
  const p = playback([], 0, 1, 60);
  expect([p.presentedFps, p.dropped, p.longestMs]).toEqual([0, 60, 0]);
});

it('наклон роста памяти, программный рендер, одинаковые моменты seek', () => {
  expect(slope([[0, 100], [1, 110], [2, 120]])).toBeCloseTo(10);
  expect(isSoftwareRenderer('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device), SwiftShader driver)')).toBe(true);
  expect(isSoftwareRenderer('ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)')).toBe(false);
  expect(isSoftwareRenderer('ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)')).toBe(false);
  expect(seededTimes(5, 4, 2, 6)).toEqual(seededTimes(5, 4, 2, 6));
  expect(seededTimes(5, 100, 2, 6).every((t) => t >= 2 && t < 6)).toBe(true);
});
