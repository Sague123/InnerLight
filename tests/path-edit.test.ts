import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { createProject } from '../src/core/defaults.js';
import { evaluate } from '../src/core/evaluate.js';
import { Store } from '../src/core/store.js';
import { handleCommand, handlePoint, keyMoveCommand, sortedKeys } from '../src/app/renderer/render/path-edit.js';

const POS = 'shots/a/layers/t/params/position';
function store() {
  const s = new Store(createProject());
  expect(s.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 'a', name: 'A', start: { s: 0 }, end: { s: 4 } },
    { type: 'add_layer', shot: 'a', layer: { id: 't', type: 'text3d', name: 'Т' } },
    { type: 'set_key', target: POS, key: { id: 'k1', time: { s: 0 }, v: [0, 0, 0], ease: 'linear' } },
    { type: 'set_key', target: POS, key: { id: 'k2', time: { s: 1 }, v: [3, 0, 0], ease: 'linear' } },
    { type: 'set_key', target: POS, key: { id: 'k3', time: { s: 2 }, v: [3, 3, 0], ease: 'linear' } },
  ] }).ok).toBe(true);
  return s;
}
const pos = (s: Store, t: number) => evaluate(s.doc, t).tracks[0]!.shots[0]!.layers.find((l) => l.id === 't')!.params.position as number[];

describe('правка пути во вьюпорте', () => {
  it('ручка без своих координат — на трети пути к соседу (путь пока прямой)', () => {
    const keys = sortedKeys(store().doc, POS);
    expect(handlePoint(keys, 1, 'in')!.toArray()).toEqual([2, 0, 0]);
    expect(handlePoint(keys, 1, 'out')!.toArray()).toEqual([3, 1, 0]);
    expect(handlePoint(keys, 0, 'in')).toBeNull();
  });

  it('тянем ручку выхода: путь изгибается, ручка входа зеркалится (связаны), с Alt — нет', () => {
    const s = store();
    const cmd = handleCommand(s.doc, { path: POS, keyId: 'k2', side: 'out' }, new Vector3(4, 1, 0), false)!;
    expect(s.dispatch({ author: 'user', commands: [cmd as never] }).ok).toBe(true);
    const k2 = sortedKeys(s.doc, POS)[1]!.key;
    expect(k2.sOut).toEqual([1, 1, 0]);
    expect(k2.sIn![0]).toBeCloseTo(-Math.SQRT1_2 * Math.SQRT2, 3); // зеркально, длина та же
    // путь между k2 и k3 ушёл вправо от прямой x = 3
    expect(pos(s, 1.5)[0]).toBeGreaterThan(3.05);
    const cmd2 = handleCommand(s.doc, { path: POS, keyId: 'k2', side: 'out' }, new Vector3(3, 2, 0), true)!;
    expect(s.dispatch({ author: 'user', commands: [cmd2 as never] }).ok).toBe(true);
    const k2b = sortedKeys(s.doc, POS)[1]!.key;
    expect(k2b.sIn).toEqual(k2.sIn);
    expect(k2b.broken).toBe(true);
  });

  it('ключ тянется во вьюпорте: новое значение, время и привязка те же', () => {
    const s = store();
    expect(s.dispatch({ author: 'user', commands: [keyMoveCommand(s.doc, { path: POS, keyId: 'k2' }, new Vector3(3, -1, 0.5)) as never] }).ok).toBe(true);
    expect(pos(s, 1)).toEqual([3, -1, 0.5]);
  });
});
