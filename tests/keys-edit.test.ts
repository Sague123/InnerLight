import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { evalContext, evaluateParam } from '../src/core/evaluate.js';
import { Store } from '../src/core/store.js';
import { resolveTime, timeContext } from '../src/core/time.js';
import { addKeyCommand, copyKeys, dragHandleCommands, easeCommands, findKeys, handleGeoms, moveKeysCommands, pasteCommands, scaleAround, shiftBy } from '../src/app/renderer/keys-edit.js';
import { paramRef } from '../src/app/renderer/params.js';

const OP = 'shots/a/layers/t/params/opacity', POS = 'shots/a/layers/t/params/position';
function store() {
  const s = new Store(createProject());
  const ok = s.dispatch({ author: 'user', commands: [
    { type: 'set_grid', bpm: 120, downbeat: 0 },
    { type: 'add_shot', id: 'a', name: 'A', start: { s: 0 }, end: { s: 4 } },
    { type: 'add_layer', shot: 'a', layer: { id: 't', type: 'text3d', name: 'Т' } },
    { type: 'add_layer', shot: 'a', layer: { id: 'u', type: 'text3d', name: 'У' } },
    { type: 'set_key', target: OP, key: { id: 'o1', time: { s: 0 }, v: 0, ease: 'linear' } },
    { type: 'set_key', target: OP, key: { id: 'o2', time: { beat: 2 }, v: 1, ease: 'linear' } },
    { type: 'set_key', target: OP, key: { id: 'o3', time: { s: 2 }, v: 0 } },
    { type: 'set_key', target: POS, key: { id: 'p1', time: { s: 0.5 }, v: [0, 0, 0] } },
  ] });
  expect(ok.ok).toBe(true);
  return s;
}
const run = (s: Store, cmds: unknown[]) => { const r = s.dispatch({ author: 'user', commands: cmds as never }); expect(r.ok, r.ok ? '' : r.error.message).toBe(true); };
const times = (s: Store, path: string) => { const tc = timeContext(s.doc); return paramRef(s.doc, path)!.param!.keys.map((k) => resolveTime(tc, k.time)); };

describe('правка ключей группой', () => {
  it('сдвиг группы сохраняет привязку (доли остаются долями), растяжение — от опорной точки', () => {
    const s = store();
    const refs = [{ path: OP, id: 'o1' }, { path: OP, id: 'o2' }, { path: POS, id: 'p1' }];
    run(s, moveKeysCommands(s.doc, refs, shiftBy(0.5)));
    expect(times(s, OP)).toEqual([0.5, 1.5, 2]);
    expect(paramRef(s.doc, OP)!.param!.keys.find((k) => k.id === 'o2')!.time).toEqual({ beat: 3 });
    expect(times(s, POS)).toEqual([1]);
    run(s, moveKeysCommands(s.doc, [{ path: OP, id: 'o1' }, { path: OP, id: 'o3' }], scaleAround(2, 0.5)));
    expect(times(s, OP)).toEqual([1.25, 1.5, 2]);
  });

  it('сдвиг по значению — только у ключей своего параметра и своей компоненты', () => {
    const s = store();
    run(s, moveKeysCommands(s.doc, [{ path: OP, id: 'o2' }, { path: POS, id: 'p1' }], shiftBy(0), { path: OP, ci: 0, dv: -0.25 }));
    expect(paramRef(s.doc, OP)!.param!.keys.find((k) => k.id === 'o2')!.v).toBe(0.75);
    expect(paramRef(s.doc, POS)!.param!.keys[0]!.v).toEqual([0, 0, 0]);
  });

  it('двойной клик: ключ со значением кривой в этот момент', () => {
    const s = store();
    run(s, [addKeyCommand(s.doc, OP, 0.5)!]);
    const k = paramRef(s.doc, OP)!.param!.keys.find((x) => resolveTime(timeContext(s.doc), x.time) === 0.5)!;
    expect(k.v).toBeCloseTo(0.5, 6);
  });

  it('копировать/вставить: со сдвигом от плейхеда, на другой выделенный слой', () => {
    const s = store();
    const clip = copyKeys(s.doc, [{ path: OP, id: 'o1' }, { path: OP, id: 'o2' }])!;
    run(s, pasteCommands(s.doc, clip, 3));
    expect(times(s, OP)).toEqual([0, 1, 2, 3, 4]);
    run(s, pasteCommands(s.doc, clip, 0.25, { shot: 'a', layer: 'u' }));
    expect(times(s, 'shots/a/layers/u/params/opacity')).toEqual([0.25, 1.25]);
  });

  it('пресет на группу убирает ручки отрезка', () => {
    const s = store();
    run(s, [{ type: 'set_key', target: OP, key: { id: 'o1', time: { s: 0 }, v: 0, ease: 'bezier', out: [0.8, 0] } }, { type: 'set_key', target: OP, key: { id: 'o2', time: { beat: 2 }, v: 1, in: [0.2, 1] } }]);
    run(s, easeCommands(s.doc, [{ path: OP, id: 'o1' }], 'ease-out'));
    const ks = paramRef(s.doc, OP)!.param!.keys;
    expect(ks[0]!.ease).toBe('ease-out');
    expect(ks[0]!.out).toBeUndefined();
    expect(ks[1]!.in).toBeUndefined();
  });

  it('ручка: отрезок становится bezier, связанные ручки дают гладкий переход через ключ', () => {
    const s = store();
    // o2 в середине: тянем его out
    const f = findKeys(s.doc, [{ path: OP, id: 'o2' }])[0]!;
    const g = handleGeoms(f, 0).find((h) => h.kind === 'out')!;
    run(s, dragHandleCommands(s.doc, g, 0, 1.2, 0.9, false));
    const o2 = paramRef(s.doc, OP)!.param!.keys.find((k) => k.id === 'o2')!;
    expect(o2.ease).toBe('bezier');
    expect(o2.out![0]).toBeCloseTo(0.2, 4);
    // гладкость: наклон слева и справа от ключа почти равен
    const p = paramRef(s.doc, OP)!.param!, ctx = evalContext(s.doc), e = 1e-3;
    const v = (t: number) => evaluateParam(ctx, p, t, OP) as number;
    const left = (v(1) - v(1 - e)) / e, right = (v(1 + e) - v(1)) / e;
    expect(Math.abs(left - right)).toBeLessThan(Math.abs(left) * 0.05 + 0.02);
    // Alt — разорвать: левая сторона не меняется
    const before = paramRef(s.doc, OP)!.param!.keys.find((k) => k.id === 'o2')!.in;
    const g2 = handleGeoms(findKeys(s.doc, [{ path: OP, id: 'o2' }])[0]!, 0).find((h) => h.kind === 'out')!;
    run(s, dragHandleCommands(s.doc, g2, 0, 1.5, 0.2, true));
    const o2b = paramRef(s.doc, OP)!.param!.keys.find((k) => k.id === 'o2')!;
    expect(o2b.in).toEqual(before);
    expect(o2b.broken).toBe(true);
  });
});
