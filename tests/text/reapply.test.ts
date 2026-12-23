/** Повторное применение пресета: заменяется только его собственное, работа человека остаётся. */
import { describe, expect, it } from 'vitest';
import type { Store } from '../../src/core/store.js';
import { presetOf, textPresetCommands } from '../../src/core/text/presets.js';
import { geometryHash } from '../../src/core/text/geometry.js';
import { frame, must, project, run, T, type Cmd } from './kit.js';

const start = () => { const s = project({ text: 'МОЙ ТЕКСТ' }); run(s, [3, 4, 5].map((t, i) => ({ type: 'add_marker', marker: { id: `m${i + 1}`, time: { s: t } } }))); return s; };
const preset = (s: Store, id: string, o: object = {}) => { const r = textPresetCommands(s.doc, id, { scene: 'shots/s1', layer: 't1', markers: ['m1', 'm2', 'm3'], ...o })!; if (r.commands.length) run(s, r.commands as Cmd[]); return r; };
const layer = (s: Store) => s.doc.shots[0]!.layers.find((l) => l.id === 't1')!;
const part = (s: Store, p: string) => layer(s).stack.find((i) => i.preset?.endsWith(`/${p}`))!;

describe('повторное применение', () => {
  it('ручной аниматор, эффект, ключи слоя, ключи и выражения внутри аниматора пресета — на месте', () => {
    const s = start();
    preset(s, 'text-outline-sweep-v1');
    const empty = `${T}/stack/${part(s, 'empty').id}/params`;
    run(s, [
      { type: 'add_stack', target: T, item: { id: 'mine', type: 'textWiggle', params: { freq: 3 } }, index: 0 },
      { type: 'add_stack', target: T, item: { id: 'fx', type: 'glow' } },
      { type: 'set_key', target: `${T}/params/position`, key: { id: 'kp', time: { s: 3 }, v: [10, 0, 0] } },
      { type: 'set_key', target: `${empty}/feather`, key: { id: 'kf', time: { s: 3 }, v: 0.5 } },
      { type: 'set_key', target: `${empty}/offset`, key: { id: 'ko', time: { s: 3.5 }, v: 0.4 } },
      { type: 'set_expr', target: `${empty}/amount`, expr: '1 - 0.2' },
      { type: 'set_param', target: `${empty}/end`, value: 0.2 },
    ]);
    const before = structuredClone(s.doc);
    const r = preset(s, 'text-outline-sweep-v1', { markers: ['m2', 'm3'] });
    expect(r.lost).toBe(0);
    const l = layer(s), e = part(s, 'empty');
    expect(l.stack.map((i) => i.id)).toEqual(before.shots[0]!.layers.find((x) => x.id === 't1')!.stack.map((i) => i.id));
    expect(l.params.position!.keys.map((k) => k.id)).toEqual(['kp']);
    expect(e.params.feather!.keys.map((k) => k.id)).toEqual(['kf']);
    expect(e.params.offset!.keys.filter((k) => !k.id.startsWith('tpk')).map((k) => k.id)).toEqual(['ko']);
    // собственные ключи пресета встали на новые метки, старых не осталось; значение пресета вернулось
    expect(e.params.offset!.keys.filter((k) => k.id.startsWith('tpk')).map((k) => k.time)).toEqual([{ marker: 'm2', offset: 0 }, { marker: 'm3', offset: 0 }]);
    expect(e.params.end!.value).toBe(1.4);
    expect(e.params.amount!.expr).toBe('1 - 0.2');
    must(s.undo()); expect(s.doc).toEqual(before);
  });
  it('другой пресет: уходит только прежний; сколько ручных ключей ушло вместе с ним — известно', () => {
    const s = start();
    preset(s, 'text-kick-wave-v1');
    run(s, [{ type: 'add_stack', target: T, item: { id: 'mine', type: 'textRange' } }, { type: 'set_key', target: `${T}/stack/${part(s, 'wave').id}/params/amount`, key: { id: 'x', time: { s: 3 }, v: 0.5 } }]);
    const r = preset(s, 'text-mask-rise-v1');
    expect(r.lost).toBe(1);
    expect(layer(s).stack.map((i) => i.preset ?? i.id)).toEqual(['mine', 'text-mask-rise-v1/in']);
    expect(presetOf(layer(s))).toBe('text-mask-rise-v1');
  });
  it('вид меняется только по явному выбору; текст — никогда сам', () => {
    const s = start(), look = () => { const p = layer(s).params; return [p.font!.value, p.size!.value, p.text!.value]; }, was = look();
    preset(s, 'text-word-flash-v1'); expect(look()).toEqual(was);
    preset(s, 'text-word-flash-v1', { restyle: true }); expect(look()).toEqual(['bundled:russo-one', 300, 'МОЙ ТЕКСТ']);
  });
  it('уход добавляется и убирается отдельно; второй раз подряд менять нечего', () => {
    const s = start();
    preset(s, 'text-mask-rise-v1', { exit: true }); expect(layer(s).stack.map((i) => i.preset)).toEqual(['text-mask-rise-v1/in', 'text-mask-rise-v1/out']);
    expect(preset(s, 'text-mask-rise-v1', { exit: true }).commands).toEqual([]);
    preset(s, 'text-mask-rise-v1'); expect(layer(s).stack.map((i) => i.preset)).toEqual(['text-mask-rise-v1/in']);
  });
  it('пометка пресета сохраняется в файле, при разрезе шота и дублировании слоя: копия тоже обновляется', () => {
    const s = start();
    preset(s, 'text-cinema-tracking-v1');
    run(s, [{ type: 'split_shot', shot: 's1', at: 4, newId: 's2' }]);
    const right = s.doc.shots.find((x) => x.id === 's2')!.layers.find((l) => l.type === 'text2d')!;
    const r = textPresetCommands(s.doc, 'text-cinema-tracking-v1', { scene: 'shots/s2', layer: right.id, at: { s: 5 } })!;
    run(s, r.commands as Cmd[]);
    const drift = s.doc.shots.find((x) => x.id === 's2')!.layers.find((l) => l.type === 'text2d')!.stack.find((i) => i.preset?.endsWith('/drift'))!;
    expect(drift.params.amount!.keys.map((k) => k.time)).toEqual([{ s: 5 }, { s: 11 }]);
    // внутри композиции
    run(s, [{ type: 'precompose', id: 'c', item: 'pre', shot: 's1', layers: ['t1'] }, { type: 'duplicate_local_layer', comp: 'c', layer: 't1' }]);
    const copyId = s.doc.compositions[0]!.layers.find((l) => l.id !== 't1')!.id, copy = () => s.doc.compositions[0]!.layers.find((l) => l.id === copyId)!;
    run(s, textPresetCommands(s.doc, 'text-cinema-tracking-v1', { scene: 'compositions/c', layer: copyId, at: { s: 1 } })!.commands as Cmd[]);
    expect(copy().stack.find((i) => i.preset?.endsWith('/drift'))!.params.amount!.keys.map((k) => k.time)).toEqual([{ s: 1 }, { s: 7 }]);
  });
  it('пресет без меток встаёт на доли сетки; новый слой в композиции — по её размеру', () => {
    const s = start();
    run(s, [{ type: 'add_composition', id: 'c1', name: 'К', kind: '2d', duration: 6, w: 1080, h: 1920 }]);
    const r = textPresetCommands(s.doc, 'text-word-slam-v1', { scene: 'compositions/c1' })!;
    run(s, r.commands as Cmd[]);
    const l = s.doc.compositions[0]!.layers[0]!;
    expect(l.id).toBe(r.layer); expect(l.params.boxWidth!.value).toBe(842); expect(l.stack[0]!.params.sync!.value).toBe('beat');
  });
  it('разные кадры до и после: пресет действительно работает поверх ручного аниматора', () => {
    const s = start();
    run(s, [{ type: 'add_stack', target: T, item: { id: 'mine', type: 'textRange', params: { opacity: 1, position: [0, 1] } } }]);
    const a = geometryHash(frame(s.doc, 3.02));
    preset(s, 'text-word-slam-v1');
    expect(geometryHash(frame(s.doc, 3.02))).not.toBe(a);
    expect(frame(s.doc, 5.8).glyphs[0]!.m[5]).toBeCloseTo(frame(project({ text: 'МОЙ ТЕКСТ' }).doc, 3).glyphs[0]!.m[5] - 100, 1);
  });
});
