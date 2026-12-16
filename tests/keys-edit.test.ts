import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { evalContext, evaluateParam } from '../src/core/evaluate.js';
import { Store } from '../src/core/store.js';
import { resolveTime, timeContext } from '../src/core/time.js';
import { addKeyCommand, bezierCommands, copyKeys, dragHandleCommands, easeCommands, editKeyCommands, findKeys, handleGeoms, handleModeCommands, moveKeysCommands, pasteCommands, scaleAround, shiftBy } from '../src/app/renderer/keys-edit.js';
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

describe('быстрая строка ключа и независимые ручки', () => {
  const key = (s: Store, id: string) => paramRef(s.doc, OP)!.param!.keys.find((k) => k.id === id)!;
  /** Три ключа по Безье: у среднего есть и левая (in), и правая (out) ручка. */
  function bez() {
    const s = store();
    run(s, [
      { type: 'set_key', target: OP, key: { id: 'o1', time: { s: 0 }, v: 0, ease: 'bezier', out: [0.3, 0.1] } },
      { type: 'set_key', target: OP, key: { id: 'o2', time: { s: 1 }, v: 1, ease: 'bezier', in: [0.6, 0.9], out: [0.3, 0.4] } },
      { type: 'set_key', target: OP, key: { id: 'o3', time: { s: 2 }, v: 0, in: [0.7, 0.8] } },
    ]);
    return s;
  }
  const side = (s: Store, kind: 'in' | 'out') => handleGeoms(findKeys(s.doc, [{ path: OP, id: 'o2' }])[0]!, 0).find((h) => h.kind === kind)!;

  it('независимые ручки: левую тянем — правая не двигается (ни по времени, ни по наклону)', () => {
    const s = bez();
    run(s, handleModeCommands(s.doc, [{ path: OP, id: 'o2' }], true));
    expect(key(s, 'o2').broken).toBe(true);
    const outBefore = key(s, 'o2').out, nextIn = key(s, 'o3').in;
    run(s, dragHandleCommands(s.doc, side(s, 'in'), 0, 0.55, 0.3, false)); // даже без Alt: режим уже независимый
    const o2 = key(s, 'o2');
    expect(o2.in).not.toEqual([0.6, 0.9]);
    expect(o2.in![0]).toBeCloseTo(0.55, 3);
    expect(o2.out).toEqual(outBefore);
    expect(key(s, 'o3').in).toEqual(nextIn);
  });

  it('независимые ручки: правую тянем — левая не двигается', () => {
    const s = bez();
    run(s, handleModeCommands(s.doc, [{ path: OP, id: 'o2' }], true));
    const inBefore = key(s, 'o2').in;
    run(s, dragHandleCommands(s.doc, side(s, 'out'), 0, 1.4, 0.9, false));
    expect(key(s, 'o2').in).toEqual(inBefore);
    expect(key(s, 'o2').out).not.toEqual([0.3, 0.4]);
  });

  it('связанные ручки: левую тянем — правая поворачивается (контраст с независимыми)', () => {
    const s = bez();
    const outBefore = key(s, 'o2').out;
    run(s, dragHandleCommands(s.doc, side(s, 'in'), 0, 0.55, 0.3, false));
    expect(key(s, 'o2').out).not.toEqual(outBefore);
  });

  it('режим «связаны» снимает признак; режим применяется к нескольким ключам сразу', () => {
    const s = bez();
    const refs = [{ path: OP, id: 'o1' }, { path: OP, id: 'o2' }];
    run(s, handleModeCommands(s.doc, refs, true));
    expect(key(s, 'o1').broken && key(s, 'o2').broken).toBe(true);
    run(s, handleModeCommands(s.doc, refs, false));
    expect(key(s, 'o1').broken).toBeUndefined();
    expect(key(s, 'o2').broken).toBeUndefined();
  });

  it('тип «Безье» из меню сохраняет форму прежней кривой; уже Безье — без команд', () => {
    const s = store(); // o1 — linear, o2 — linear, o3 — ease
    const ctx = () => evalContext(s.doc), v = (t: number) => evaluateParam(ctx(), paramRef(s.doc, OP)!.param!, t, OP) as number;
    const before = [0.1, 0.4, 0.7, 1.2, 1.6].map(v);
    run(s, bezierCommands(s.doc, [{ path: OP, id: 'o1' }, { path: OP, id: 'o2' }]));
    expect(key(s, 'o1').ease).toBe('bezier');
    expect(key(s, 'o2').ease).toBe('bezier');
    [0.1, 0.4, 0.7, 1.2, 1.6].forEach((t, i) => expect(v(t)).toBeCloseTo(before[i]!, 4));
    expect(bezierCommands(s.doc, [{ path: OP, id: 'o1' }])).toEqual([]);
    expect(easeCommands(s.doc, [{ path: OP, id: 'o1' }], 'bezier')).toEqual([]);
    // и обратно в пресет: «Ступенька»
    run(s, easeCommands(s.doc, [{ path: OP, id: 'o1' }], 'hold'));
    expect(key(s, 'o1').ease).toBe('hold');
  });

  it('время и значение из строки: время сдвигает группу, значение — тот же параметр на ту же разность, привязка к долям держится', () => {
    const s = store();
    const refs = [{ path: OP, id: 'o1' }, { path: OP, id: 'o2' }];
    run(s, editKeyCommands(s.doc, refs, { path: OP, id: 'o2' }, { time: 1.5 })); // o2 был на beat 2 = 1 с
    expect(times(s, OP)).toEqual([0.5, 1.5, 2]);
    expect(key(s, 'o2').time).toEqual({ beat: 3 });
    const vrefs = [{ path: OP, id: 'o1' }, { path: OP, id: 'o3' }]; // оба на 0
    run(s, editKeyCommands(s.doc, vrefs, { path: OP, id: 'o3' }, { value: 0.5 }));
    expect(key(s, 'o3').v).toBe(0.5);
    expect(key(s, 'o1').v).toBe(0.5); // 0 + 0.5
    expect(key(s, 'o2').v).toBe(1); // не выделен
    expect(editKeyCommands(s.doc, refs, { path: OP, id: 'o2' }, { value: 1, time: 1.5 })).toEqual([]); // ничего не изменилось
    // значение вне диапазона параметра отклоняется схемой, документ не портится
    const r = s.dispatch({ author: 'user', commands: editKeyCommands(s.doc, refs, { path: OP, id: 'o2' }, { value: 3 }) as never });
    expect(r.ok).toBe(false);
    expect(key(s, 'o2').v).toBe(1);
  });
});
