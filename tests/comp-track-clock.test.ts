/**
 * «Часы: track» (контракт 25C, docs/stage-25-fx.md ветки stage25-motion-integration) внутри композиций: параметры эффекта идут
 * по времени родительского таймлайна на любой глубине и при любой скорости экземпляра, сборка в композицию не двигает удар
 * и не отвязывает его от метки. Самих эффектов Motion в этой ветке нет — здесь эффект-пробник с тем же параметром `clock`.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { evaluate, scenesOf, type InstanceFrame } from '../src/core/evaluate.js';
import { getSpec, register } from '../src/core/registry.js';
import { Store } from '../src/core/store.js';

beforeAll(() => {
  if (getSpec('effect', 'clockProbe')) return;
  register({
    kind: 'effect', type: 'clockProbe', label: 'Пробник часов', fx: getSpec('effect', 'glow')!.fx, params: {
      clock: { type: 'enum', default: 'scene', options: ['scene', 'track'], animatable: false },
      age: { type: 'number', default: 0 }, amount: { type: 'number', default: 0 },
    },
  } as never);
});

type Cmd = Record<string, unknown>;
const run = (s: Store, ...commands: Cmd[]) => { const r = s.dispatch({ author: 'user', commands: commands as never }); if (!r.ok) throw new Error(r.error.message); };
const key = (time: unknown, v: number) => ({ time, v, ease: 'linear' });

/** Шот 2–8 с, метка k1 на 4 с; у плашки эффект на часах трека («возраст удара» от метки) и такой же на часах сцены. */
function project(): Store {
  const s = new Store(createProject({ duration: 20, bpm: 120 }));
  run(s,
    { type: 'add_marker', marker: { id: 'k1', time: { s: 4 }, name: 'удар' } },
    { type: 'add_shot', id: 'a', name: 'шот', start: { s: 2 }, end: { s: 8 }, camera: false },
    { type: 'add_layer', shot: 'a', layer: { id: 'p', type: 'solid', name: 'Плашка' } },
    { type: 'add_layer', shot: 'a', layer: { id: 'q', type: 'solid', name: 'Вторая' } },
    ...(['track', 'scene'] as const).flatMap((clock) => [
      { type: 'add_stack', target: 'shots/a/layers/p', item: { id: `fx-${clock}`, type: 'clockProbe', params: { clock } } },
      { type: 'set_keys', target: `shots/a/layers/p/stack/fx-${clock}/params/age`, keys: [key({ marker: 'k1', offset: 0 }, 0), key({ marker: 'k1', offset: 4 }, 4)] },
    ]),
    { type: 'set_expr', target: 'shots/a/layers/p/stack/fx-track/params/amount', expr: 't + 100*local' },
  );
  return s;
}
const fx = (s: Store, t: number, id = 'fx-track'): InstanceFrame => evaluate(s.doc, t).tracks.flatMap((x) => x.shots).flatMap((x) => [...scenesOf(x)]).flatMap((x) => [...x.layers.flatMap((l) => l.stack), ...x.post]).find((i) => i.id === id)!;
const age = (s: Store, t: number, id?: string) => Number(fx(s, t, id).params.age);
const collect = (s: Store) => run(s, { type: 'precompose', id: 'c', item: 'pre', shot: 'a', layers: ['p'] });

const TIMES = [4, 4.25, 5, 6.5];
const WARPS: [string, (p: string) => Cmd][] = [
  ['400 %', (p) => ({ type: 'set_param', target: `${p}/speed`, value: 400 })],
  ['speed ramp 100 → 500 %', (p) => ({ type: 'set_keys', target: `${p}/speed`, keys: [key({ s: 2 }, 100), key({ s: 8 }, 500)] })],
  ['реверс', (p) => ({ type: 'set_param', target: `${p}/speed`, value: -100 })],
  ['стоп-кадр', (p) => ({ type: 'set_param', target: `${p}/speed`, value: 0 })],
];

describe('часы трека внутри композиции', () => {
  it('сборка не меняет ни удар, ни выражение; ключ остаётся на метке, обычные ключи переходят во время композиции', () => {
    const s = project(), before = TIMES.map((t) => [fx(s, t).params, fx(s, t, 'fx-scene').params]), doc = structuredClone(s.doc);
    collect(s);
    const round = (x: unknown) => JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v))) as unknown;
    expect(round(TIMES.map((t) => [fx(s, t).params, fx(s, t, 'fx-scene').params]))).toEqual(round(before));
    const stack = s.doc.compositions[0]!.layers[0]!.stack;
    expect(stack[0]!.params.age!.keys.map((k) => k.time)).toEqual([{ marker: 'k1', offset: 0 }, { marker: 'k1', offset: 4 }]);
    expect(stack[1]!.params.age!.keys.map((k) => k.time)).toEqual([{ s: 2 }, { s: 6 }]);
    s.undo();
    expect({ ...s.doc, meta: doc.meta }).toEqual(doc);
  });

  for (const [name, warp] of WARPS) it(`${name} у экземпляра, у клипа и на второй глубине: удар на метке`, () => {
    for (const where of ['экземпляр', 'клип', 'вложенность 2'] as const) {
      const s = project();
      collect(s);
      if (where === 'вложенность 2') run(s, { type: 'precompose', id: 'c2', item: 'pre2', comp: 'c', layers: ['p'] });
      run(s, warp(where === 'экземпляр' ? 'shots/a/layers/pre/params' : where === 'клип' ? 'shots/a/params' : 'compositions/c/layers/pre2/params'));
      for (const t of TIMES) expect(age(s, t), `${where} @${t}`).toBeCloseTo(t - 4, 6);
      // контроль: на часах сцены удар уезжает вместе со скоростью
      expect(Math.abs(age(s, 6.5, 'fx-scene') - 2.5), where).toBeGreaterThan(0.4);
    }
  });

  it('метка двигает удар и внутри композиции; удаление метки оставляет удар на месте', () => {
    const s = project();
    collect(s);
    run(s, { type: 'set_marker', marker: 'k1', time: { s: 5 } });
    expect(age(s, 6.5)).toBeCloseTo(1.5, 6);
    run(s, { type: 'remove_marker', marker: 'k1', detach: true });
    expect(age(s, 6.5)).toBeCloseTo(1.5, 6);
  });

  it('клип целиком и несколько клипов: пост с часами трека тоже остаётся на метке', () => {
    for (const shots of [['a'], ['a', 'b']]) {
      const s = project();
      run(s, { type: 'add_shot', id: 'b', name: 'второй', start: { s: 8 }, end: { s: 10 } },
        { type: 'add_stack', target: 'shots/a', item: { id: 'fx-post', type: 'clockProbe', params: { clock: 'track' } } },
        { type: 'set_keys', target: 'shots/a/post/fx-post/params/age', keys: [key({ s: 1 }, 0), key({ s: 9 }, 8)] });
      run(s, { type: 'precompose', id: 'c', item: 'n', shots });
      expect(s.doc.shots.find((x) => x.id === (shots.length > 1 ? 'n' : 'a'))!.params.timeOffset?.value ?? 0).toBe(0); // ранний ключ трека не сдвигает ноль композиции
      for (const t of TIMES) { expect(age(s, t)).toBeCloseTo(t - 4, 6); expect(age(s, t, 'fx-post')).toBeCloseTo(t - 1, 6); }
    }
  });

  it('слой внутри композиции едет и копируется, удар остаётся на метке', () => {
    const s = project();
    run(s, { type: 'remove_stack', target: 'shots/a/layers/p', item: 'fx-scene' }, { type: 'set_expr', target: 'shots/a/layers/p/stack/fx-track/params/amount', expr: null });
    collect(s);
    run(s, { type: 'set_local_layer_range', comp: 'c', layer: 'p', start: 0, end: 5 });
    run(s, { type: 'move_local_layer', comp: 'c', layer: 'p', delta: 1 });
    for (const t of TIMES) expect(age(s, t)).toBeCloseTo(t - 4, 6);
    run(s, { type: 'duplicate_local_layer', comp: 'c', layer: 'p' });
    const copy = s.doc.compositions[0]!.layers[1]!.stack[0]!;
    for (const t of TIMES) expect(age(s, t, copy.id)).toBeCloseTo(t - 4, 6);
  });
});
