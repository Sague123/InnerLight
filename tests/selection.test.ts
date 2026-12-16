import { describe, expect, it } from 'vitest';
import { clear, EMPTY, has, invert, keysOf, objectsOf, pick, prune, refKey, selectAll, selectOne, setKeys, type ObjectRef, type SelectionSet } from '../src/app/renderer/selection.js';

const L = (id: string, shot = 's'): ObjectRef => ({ kind: 'layer', shot, id });
const order = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => L(id));
const ids = (s: SelectionSet) => objectsOf(s).map((r) => (r as { id: string }).id);

describe('выделение: множество с активным', () => {
  it('обычный клик заменяет, Ctrl добавляет и убирает, активный — последний кликнутый', () => {
    let s = pick(EMPTY, L('b'), 'replace', order);
    s = pick(s, L('d'), 'toggle', order);
    s = pick(s, L('f'), 'toggle', order);
    expect(ids(s)).toEqual(['b', 'd', 'f']);
    expect(s.active).toEqual(L('f'));
    s = pick(s, L('f'), 'toggle', order); // убрали активный — активным станет предыдущий
    expect(ids(s)).toEqual(['b', 'd']);
    expect(s.active).toEqual(L('d'));
    s = pick(s, L('a'), 'replace', order);
    expect(ids(s)).toEqual(['a']);
  });

  it('Shift-клик — диапазон от якоря, в любую сторону; якорь не уезжает', () => {
    let s = pick(EMPTY, L('b'), 'replace', order);
    s = pick(s, L('e'), 'range', order);
    expect(ids(s)).toEqual(['b', 'c', 'd', 'e']);
    expect(s.active).toEqual(L('e'));
    s = pick(s, L('a'), 'range', order); // от того же якоря «b», но в другую сторону
    expect(ids(s)).toEqual(['a', 'b']);
    // без якоря — просто выделение
    expect(ids(pick(EMPTY, L('c'), 'range', order))).toEqual(['c']);
    // якорь из другой панели (его нет в этом порядке) — тоже просто выделение
    const other = pick(EMPTY, { kind: 'audio', id: 'x' }, 'replace', []);
    expect(ids(pick(other, L('c'), 'range', order))).toEqual(['c']);
  });

  it('смешанное выделение: слои, клипы, метки лежат вместе, ключи — отдельно от объектов', () => {
    let s = pick(EMPTY, L('a'), 'replace', order);
    s = pick(s, { kind: 'audio', id: 'clip1' }, 'toggle', []);
    s = pick(s, { kind: 'marker', id: 'm1' }, 'toggle', []);
    expect(objectsOf(s).map(refKey)).toEqual(['layer:s/a', 'audio:clip1', 'marker:m1']);
    s = setKeys(s, [{ path: 'shots/s/layers/a/params/opacity', id: 'k1' }]);
    expect(keysOf(s)).toEqual([{ path: 'shots/s/layers/a/params/opacity', id: 'k1' }]);
    expect(objectsOf(s)).toHaveLength(3);
    // обычный клик меняет объекты, ключи остаются (как и раньше)
    s = selectOne(s, L('c'));
    expect(ids(s)).toEqual(['c']);
    expect(keysOf(s)).toHaveLength(1);
    expect(s.active).toEqual(L('c'));
    // клик по пустому месту — снять объекты
    expect(selectOne(s, null).active).toBeNull();
  });

  it('слои одного id в разных шотах — разные объекты', () => {
    const s = pick(EMPTY, L('x', 's1'), 'toggle', []);
    expect(has(s, L('x', 's2'))).toBe(false);
    expect(refKey(L('x', 's1'))).not.toBe(refKey(L('x', 's2')));
  });

  it('выделить всё и инверсия', () => {
    let s = pick(EMPTY, L('c'), 'replace', order);
    const all = selectAll(s, order);
    expect(ids(all)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(all.active).toEqual(L('c')); // активный остался
    s = pick(pick(EMPTY, L('a'), 'replace', order), L('c'), 'toggle', order);
    const inv = invert(s, order);
    expect(ids(inv)).toEqual(['b', 'd', 'e', 'f']);
    expect(ids(invert(inv, order))).toEqual(['a', 'c']);
    expect(ids(invert(all, order))).toEqual([]);
    expect(clear()).toEqual(EMPTY);
  });

  it('prune: удалённое пропадает, активный переходит на оставшийся', () => {
    const s = pick(pick(EMPTY, L('a'), 'replace', order), L('b'), 'toggle', order);
    const p = prune(s, (r) => !(r.kind === 'layer' && r.id === 'b'));
    expect(ids(p)).toEqual(['a']);
    expect(p.active).toEqual(L('a'));
    expect(prune(s, () => true)).toBe(s); // ничего не пропало — тот же объект, лишних перерисовок нет
  });
});
