import { copyParameters, pasteParameters, pasteStack } from '../src/app/renderer/animation-clipboard.js';
import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { evalContext, evaluateParam } from '../src/core/evaluate.js';
import { Store } from '../src/core/store.js';
import { resolveTime, timeContext } from '../src/core/time.js';
import { addKeyCommand, bezierCommands, copyKeys, dragHandleCommands, easeCommands, editKeyCommands, editOneKey, findKeys, handleGeoms, handleModeCommands, keySpan, keyOperationCommands, keyVisible, moveKeysCommands, pasteCommands, scaleAround, shiftBy } from '../src/app/renderer/keys-edit.js';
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

describe('групповые операции этапа 20', () => {
  const refs = ['o1', 'o2', 'o3'].map((id) => ({ path: OP, id }));

  it('отрицательный сдвиг сохраняет расстояния между ключами у начала проекта', () => {
    const s = store();
    const subset = refs.slice(1);
    run(s, keyOperationCommands(s.doc, subset, 'shift', -1.5));
    const keys = paramRef(s.doc, OP)!.param!.keys;
    expect(keys.find((key) => key.id === 'o2')!.time).toEqual({ beat: 0 });
    expect(keys.find((key) => key.id === 'o3')!.time).toEqual({ s: 1 });
  });

  it('реверс отражает ручки Безье, а повторы хранят оба конца цикла', () => {
    const s = store();
    run(s, [
      { type: 'set_key', target: OP, key: { id: 'o1', time: { s: 0 }, v: 0, ease: 'bezier', out: [0.2, 0.25] } },
      { type: 'set_key', target: OP, key: { id: 'o2', time: { beat: 2 }, v: 1, in: [0.7, 0.6] } },
    ]);
    const before = paramRef(s.doc, OP)!.param!;
    const context = evalContext(s.doc);
    run(s, keyOperationCommands(s.doc, refs, 'reverse', 0));
    const reversed = paramRef(s.doc, OP)!.param!;
    for (const t of [0.1, 0.3, 0.8, 1.1, 1.4]) {
      expect(evaluateParam(context, reversed, 2 - t, OP)).toBeCloseTo(evaluateParam(context, before, t, OP) as number, 5);
    }
    run(s, keyOperationCommands(s.doc, refs, 'repeat', 4));
    expect(times(s, OP)).toHaveLength(12);
    expect(times(s, OP)[3]).toBeCloseTo(2 + 1 / s.doc.comp.fps, 4);
    expect(s.undo().ok).toBe(true);
    expect(paramRef(s.doc, OP)!.param).toEqual(reversed);
  });

  it('вставляет все ключи, выражение и выключенное поведение без изменения базового значения', () => {
    const s = store();
    const target = 'shots/a/layers/u/params/opacity';
    run(s, [
      { type: 'set_param', target, value: 0.4 },
      { type: 'set_expr', target: OP, expr: 'value * 0.5' },
      { type: 'add_behavior', target: OP, behavior: { id: 'wiggle', type: 'wiggle', params: { freq: 2, amount: 0.1 } } },
      { type: 'set_behavior', target: OP, behavior: 'wiggle', enabled: false },
    ]);
    const clip = copyParameters(s.doc, [OP], false)!;
    expect(pasteParameters(s.doc, clip, [''], POS)).toEqual([]);
    run(s, pasteParameters(s.doc, clip, ['shots/a/layers/u']));
    const param = paramRef(s.doc, target)!.param!;
    expect(param.value).toBe(0.4);
    expect(param.expr).toBe('value * 0.5');
    expect(param.behaviors[0]?.enabled).toBe(false);
    expect(param.keys.map((key) => key.v)).toEqual([0, 1, 0]);
    expect(s.undo().ok).toBe(true);
    expect(paramRef(s.doc, target)!.param!.keys).toEqual([]);
  });

  it('вставляет стек с анимированным эффектом одной транзакцией', () => {
    const s = store();
    run(s, [
      { type: 'add_stack', target: 'shots/a', item: { type: 'bloom', id: 'bloom' } },
      { type: 'set_key', target: 'shots/a/post/bloom/params/intensity', key: { time: { s: 1 }, v: 0.5 } },
      { type: 'set_stack', target: 'shots/a', item: 'bloom', enabled: false },
    ]);
    run(s, pasteStack(s.doc, { kind: 'stack', start: 0, items: s.doc.shots[0]!.post }, 'shots/a'));
    const post = s.doc.shots[0]!.post;
    expect(post).toHaveLength(2);
    expect(post[1]!.id).not.toBe(post[0]!.id);
    expect(post[1]!.params.intensity?.keys[0]?.v).toBe(0.5);
    expect(post[1]!.enabled).toBe(false);
    expect(s.undo().ok).toBe(true);
    expect(s.doc.shots[0]!.post).toHaveLength(1);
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
  });
});

describe('границы клипа для ключей', () => {
  it('ключ виден внутри своего шота (края включены), за краем скрыт; после раздвижения края — снова виден', () => {
    const s = store(); // шот a: 0…4 с
    expect(keySpan(s.doc, OP)).toEqual([0, 4]);
    expect(keyVisible(s.doc, { path: OP, t: 0 })).toBe(true);
    expect(keyVisible(s.doc, { path: OP, t: 4 })).toBe(true);
    expect(keyVisible(s.doc, { path: OP, t: 4.2 })).toBe(false);
    run(s, [{ type: 'set_shot', shot: 'a', end: { s: 6 } }]);
    expect(keyVisible(s.doc, { path: OP, t: 4.2 })).toBe(true);
  });
});

describe('правка одного ключа (окошко по двойному клику)', () => {
  const edit = (s: Store, path: string, id: string, e: Parameters<typeof editOneKey>[2]) => editOneKey(s.doc, { path, id }, e);
  it('значение и время — одна команда; доля остаётся долей, остальные поля ключа целы', () => {
    const s = store(), r = edit(s, OP, 'o2', { v: 0.4, time: 1.5 });
    expect('cmds' in r && r.cmds).toHaveLength(1);
    run(s, (r as { cmds: unknown[] }).cmds);
    expect(paramRef(s.doc, OP)!.param!.keys.find((k) => k.id === 'o2')).toMatchObject({ v: 0.4, time: { beat: 3 }, ease: 'linear' });
    s.undo();
    expect(paramRef(s.doc, OP)!.param!.keys.find((k) => k.id === 'o2')).toMatchObject({ v: 1, time: { beat: 2 } });
  });
  it('время не трогали — привязка не меняется ни на бит', () => {
    const s = store(), r = edit(s, OP, 'o2', { v: 0.2 });
    expect('cmds' in r && r.cmds[0]).toMatchObject({ key: { time: { beat: 2 }, v: 0.2 } });
  });
  it('ничего не изменили — команд нет', () => {
    expect(edit(store(), OP, 'o1', { v: 0, time: 0 })).toEqual({ cmds: [] });
  });
  it('ошибки: за краем клипа, на чужом ключе, значение не того вида, ключа уже нет', () => {
    const s = store();
    expect(edit(s, OP, 'o1', { time: 9 })).toHaveProperty('error');
    expect(edit(s, OP, 'o1', { time: 1 })).toHaveProperty('error');
    expect(edit(s, POS, 'p1', { v: 3 })).toHaveProperty('error');
    expect(edit(s, OP, 'нет', { v: 1 })).toHaveProperty('error');
  });
});

it('вставка ключей: выделен клип или слой, внутри которого лежит источник, — ключи идут в тот же параметр', () => {
  const s = store();
  run(s, [{ type: 'add_stack', target: 'shots/a/layers/t', item: { id: 'g', type: 'deepGlow' } }, { type: 'set_key', target: 'shots/a/layers/t/stack/g/params/radius', key: { id: 'r1', time: { s: 0 }, v: 20 } }]);
  const R = 'shots/a/layers/t/stack/g/params/radius';
  const fromLayer = copyKeys(s.doc, [{ path: OP, id: 'o1' }])!, fromFx = copyKeys(s.doc, [{ path: R, id: 'r1' }])!;
  expect(pasteCommands(s.doc, fromLayer, 3, ['shots/a']).map((c) => c.target)).toEqual([OP]);
  expect(pasteCommands(s.doc, fromFx, 3, ['shots/a']).map((c) => c.target)).toEqual([R]);
  expect(pasteCommands(s.doc, fromFx, 3, ['shots/a/layers/t']).map((c) => c.target)).toEqual([R]);
  // другой слой по-прежнему получает одноимённый параметр
  expect(pasteCommands(s.doc, fromLayer, 3, ['shots/a/layers/u']).map((c) => c.target)).toEqual(['shots/a/layers/u/params/opacity']);
});
