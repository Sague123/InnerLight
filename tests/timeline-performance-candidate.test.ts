/**
 * Дерево ключей и правка двойным кликом (таймлайн) поверх 2D-текста (типографика): привязка к метке и доле и часы таймлайна
 * не зависят от скорости шота — 400 %, speed ramp, реверс, стоп-кадр.
 */
import { describe, expect, it } from 'vitest';
import { layerTree, clipParams } from '../src/app/renderer/key-tree.js';
import { editOneKey } from '../src/app/renderer/keys-edit.js';
import { paramRef } from '../src/app/renderer/params.js';
import { createProject } from '../src/core/defaults.js';
import { Store } from '../src/core/store.js';
import { layerAt, run, type Cmd } from './text/kit.js';

const L = 'shots/a/layers/t', END = `${L}/stack/r/params/end`, HOLD = `${L}/stack/h/params/end`, GLOW = `${L}/stack/g/params/intensity`, SPEED = 'shots/a/params/speed';
const speedKeys = (...k: [number, number][]) => [{ type: 'set_keys', target: SPEED, keys: k.map(([s, v]) => ({ time: { s }, v, ease: 'hold' })) }];
const SPEEDS: [string, Cmd[]][] = [
  ['100 %', []],
  ['400 %', [{ type: 'set_param', target: SPEED, value: 400 }]],
  ['speed ramp 100→400→25 %', [{ type: 'set_keys', target: SPEED, keys: [{ time: { s: 0 }, v: 100 }, { time: { s: 2 }, v: 400 }, { time: { s: 6 }, v: 25 }] }]],
  ['реверс', speedKeys([0, 100], [1.5, -100])],
  ['стоп-кадр', speedKeys([0, 100], [1, 0])],
];
function project(speed: Cmd[]) {
  const s = new Store(createProject({ duration: 10, bpm: 120, fps: 60 }));
  run(s, [
    { type: 'add_marker', marker: { id: 'drop', name: 'Дроп', time: { s: 3 } } },
    { type: 'add_shot', id: 'a', name: 'A', start: { s: 0 }, end: { s: 8 } },
    { type: 'add_layer', shot: 'a', layer: { id: 't', type: 'text2d', name: 'Т', params: { text: 'ОДИН ДВА', font: 'bundled:russo-one' } } },
    { type: 'add_stack', target: L, item: { id: 'r', type: 'textRange', params: { clock: 'track' } } },
    { type: 'add_stack', target: L, item: { id: 'h', type: 'textRange', params: { clock: 'scene' } } },
    { type: 'add_stack', target: L, item: { id: 'g', type: 'deepGlow' } },
  ]);
  const keys = [{ id: 'k0', time: { s: 0 }, v: 0, ease: 'linear' }, { id: 'k1', time: { marker: 'drop', offset: 0 }, v: 1, ease: 'linear' }, { id: 'k2', time: { beat: 10 }, v: 0.5, ease: 'linear' }];
  run(s, [...[END, HOLD, GLOW].map((target) => ({ type: 'set_keys', target, keys })), ...speed]);
  return s;
}
const end = (s: Store, t: number, id = 'r') => layerAt(s.doc, t, 't')!.stack.find((i) => i.id === id)!.params.end as number;
const keysOf = (s: Store, path: string) => paramRef(s.doc, path)!.param!.keys;

describe.each(SPEEDS)('2D-текст, скорость шота: %s', (name, speed) => {
  it('часы таймлайна: значение ключа приходится на метку и на долю', () => {
    const s = project(speed);
    expect(end(s, 3)).toBeCloseTo(1, 6);
    expect(end(s, 5)).toBeCloseTo(0.5, 6);
    expect(end(s, 1.5)).toBeCloseTo(0.5, 6);
    // часы сцены идут вместе с шотом — контроль, что скорость вообще действует
    if (name !== '100 %') expect(Math.abs(end(s, 3, 'h') - 1)).toBeGreaterThan(0.01);
  });

  it('правка ключа из таймлайна меняет значение и сдвиг, а не вид привязки; один Undo; метка по-прежнему ведёт ключ', () => {
    const s = project(speed), before = structuredClone(keysOf(s, END)), seq = s.seq;
    const edit = (id: string, e: { v?: number; time?: number }) => { const r = editOneKey(s.doc, { path: END, id }, e); if ('error' in r) throw new Error(r.error); run(s, r.cmds as Cmd[]); };
    edit('k1', { v: 0.8, time: 3.25 });
    expect(s.seq).toBe(seq + 1);
    expect(keysOf(s, END)[1]).toMatchObject({ v: 0.8, time: { marker: 'drop', offset: 0.25 }, ease: 'linear' });
    expect(end(s, 3.25)).toBeCloseTo(0.8, 6);
    edit('k2', { time: 5.5 });
    expect(keysOf(s, END)[2]!.time).toEqual({ beat: 11 });
    run(s, [{ type: 'set_marker', marker: 'drop', time: { s: 2 } }]);
    expect(end(s, 2.25)).toBeCloseTo(0.8, 6);
    for (let i = 0; i < 3; i++) s.undo();
    expect(keysOf(s, END)).toEqual(before);
  });

  it('строки дерева те же при любой скорости', () => {
    const s = project(speed), rows = layerTree(L, s.doc.shots[0]!.layers.find((l) => l.id === 't')!, 0, { all: false, closed: new Set() });
    expect(rows.filter((r) => r.kind === 'param').map((r) => r.id)).toEqual([END, HOLD, GLOW]);
    expect(rows.filter((r) => r.kind === 'group').map((r) => r.label)).toEqual(['Аниматоры', 'Эффекты']);
    expect(clipParams(s.doc.shots[0]!).filter((p) => p.path.startsWith(`${L}/stack/`) && p.keyed).map((p) => p.path)).toEqual([END, HOLD, GLOW]);
  });
});
