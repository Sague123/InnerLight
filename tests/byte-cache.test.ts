/** Кэш кадров последовательностей: предел в байтах (кадр 4K ≫ кадр 320×180), показанные кадры не вытесняются. */
import { describe, expect, it } from 'vitest';
import { ByteCache } from '../src/app/renderer/render/byte-cache.js';

describe('ByteCache', () => {
  it('держит не больше бюджета байт: большие кадры вытесняют старые раньше, чем кончится счётчик штук', () => {
    const freed: string[] = [];
    const c = new ByteCache<string, string>(100, 1000, (v) => freed.push(v));
    for (let i = 0; i < 10; i++) c.set(`k${i}`, `v${i}`, 30);
    expect(c.bytes).toBeLessThanOrEqual(100);
    expect(c.size).toBe(3);
    expect(freed).toEqual(['v0', 'v1', 'v2', 'v3', 'v4', 'v5', 'v6']);
    // маленькие — помещаются много
    const s = new ByteCache<number, number>(100, 1000, () => {});
    for (let i = 0; i < 50; i++) s.set(i, i, 2);
    expect(s.size).toBe(50);
  });

  it('недавно взятый — в конце очереди; показанный (keep) и только что положенный не вытесняются', () => {
    const freed: string[] = [];
    const c = new ByteCache<string, string>(90, 1000, (v) => freed.push(v));
    c.set('a', 'A', 30); c.set('b', 'B', 30); c.set('c', 'C', 30);
    c.get('a');
    c.set('d', 'D', 30, new Set(['B']));
    expect(freed).toEqual(['C']);
    expect(['a', 'b', 'd'].every((k) => c.has(k))).toBe(true);
    // кадр больше всего бюджета — всё равно кладётся (его показывают), остальное уходит
    c.set('huge', 'H', 500);
    expect(c.has('huge')).toBe(true);
    expect(c.size).toBe(1);
    expect(c.bytes).toBe(500);
  });

  it('предел штук — второй; замена того же ключа не считает байты дважды; clear освобождает всё', () => {
    const freed: number[] = [];
    const c = new ByteCache<number, number>(1e9, 4, (v) => freed.push(v));
    for (let i = 0; i < 6; i++) c.set(i, i, 1);
    expect(c.size).toBe(4);
    c.set(5, 50, 7);
    expect(c.bytes).toBe(3 + 7);
    expect(freed).toContain(5);
    c.deleteWhere((k) => k >= 4);
    expect(c.size).toBe(2);
    c.clear();
    expect(c.bytes).toBe(0);
  });
});
