import { describe, expect, it } from 'vitest';
import { applyPatch, applyPatches, getAt, overlaps, PatchError } from '../src/core/patch.js';

describe('патчи', () => {
  const base = () => ({ list: [{ id: 'a', v: 1 }, { id: 'b', v: 2 }], obj: { x: 1 }, vec: [1, 2, 3] });

  it('путь ищет элементы массива по id, а векторы — по индексу', () => {
    const d = base();
    expect(getAt(d, ['list', 'b', 'v'])).toBe(2);
    expect(getAt(d, ['vec', '1'])).toBe(2);
    expect(getAt(d, ['list', 'zzz'])).toBeUndefined();
  });

  it('каждый патч возвращает точный обратный', () => {
    const d = base();
    const before = structuredClone(d);
    const inv = applyPatches(d, [
      { op: 'set', path: ['obj', 'x'], value: 5 },
      { op: 'set', path: ['obj', 'y'], value: 7 },
      { op: 'unset', path: ['obj', 'x'] },
      { op: 'insert', path: ['list'], index: 1, value: { id: 'c', v: 3 } },
      { op: 'remove', path: ['list'], index: 0 },
      { op: 'set', path: ['list', 'b', 'v'], value: 9 },
      { op: 'set', path: ['vec', '2'], value: 30 },
    ]);
    expect(d).not.toEqual(before);
    applyPatches(d, inv);
    expect(d).toEqual(before);
  });

  it('при ошибке посреди списка уже применённое откатывается', () => {
    const d = base();
    const before = structuredClone(d);
    expect(() =>
      applyPatches(d, [
        { op: 'set', path: ['obj', 'x'], value: 5 },
        { op: 'remove', path: ['list'], index: 10 },
      ]),
    ).toThrow(PatchError);
    expect(d).toEqual(before);
  });

  it('значения копируются, а не связываются ссылкой', () => {
    const d = base();
    const value = { id: 'c', v: 3 };
    applyPatch(d, { op: 'insert', path: ['list'], index: 0, value });
    value.v = 100;
    expect(getAt(d, ['list', 'c', 'v'])).toBe(3);
  });

  it('запрещает __proto__ в пути', () => {
    expect(() => applyPatch(base(), { op: 'set', path: ['__proto__', 'x'], value: 1 })).toThrow(PatchError);
  });

  it('overlaps — равенство или префикс по сегментам', () => {
    expect(overlaps('shots/s1', 'shots/s1/layers/a')).toBe(true);
    expect(overlaps('shots/s1', 'shots/s10')).toBe(false);
  });
});
