/** Второй вход на стыке 25A/D с HLAE и композициями: источники и владельцы новых типов, маска записи, разрез, сборка в композицию. */
import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { dataSources, drawOrder } from '../src/core/draw-order.js';
import { evaluate, frameShot } from '../src/core/evaluate.js';
import { secondInputStatusAt } from '../src/core/second-input.js';
import { Store } from '../src/core/store.js';
import { ByteCache } from '../src/app/renderer/render/byte-cache.js';

const send = (s: Store, ...commands: unknown[]) => s.dispatch({ author: 'user', commands: commands as never });
const ok = (s: Store, ...commands: unknown[]) => { const r = send(s, ...commands); if (!r.ok) throw new Error(r.error.message); };
/** Шот «s»: плашка, фигура, вложенная композиция, картинка и маска записи (role: matte). */
function project() {
  const s = new Store(createProject({ duration: 8, bpm: 120 }));
  ok(s, { type: 'add_media', media: { id: 'v', name: 'v', file: 'v.mp4', kind: 'video', w: 320, h: 180, dur: 8, fps: 30, alpha: false, audio: false } },
    { type: 'add_composition', id: 'c', name: 'К', kind: '2d', duration: 8 },
    { type: 'add_local_layer', comp: 'c', layer: { id: 'in', type: 'solid', name: 'Внутри' } },
    { type: 'add_shot', id: 's', name: 's', start: { s: 0 }, end: { s: 8 }, camera: false },
    { type: 'add_layer', shot: 's', layer: { id: 'plate', type: 'solid', name: 'Плашка', params: { space: 'frame' } } },
    { type: 'add_layer', shot: 's', layer: { id: 'fig', type: 'shape', name: 'Фигура', params: { space: 'frame' } } },
    { type: 'add_layer', shot: 's', layer: { id: 'nest', type: 'comp', name: 'Вложенная', source: 'comp:c', params: { space: 'frame' } } },
    { type: 'add_layer', shot: 's', layer: { id: 'pic', type: 'media', name: 'Картинка', source: 'media:v', params: { space: 'frame' } } },
    { type: 'add_layer', shot: 's', layer: { id: 'mask', type: 'media', name: 'Маска записи', source: 'media:v', params: { space: 'frame', role: 'matte' } } });
  return s;
}
const matte = (on: string, from: string, type = 'trackMatte') => ({ type: 'add_stack', target: `shots/s/layers/${on}`, item: { id: `${on}-m`, type, params: { reference: from } } });

describe('второй вход: новые слои', () => {
  it.each([['plate', 'fig'], ['fig', 'nest'], ['nest', 'plate'], ['pic', 'mask']])('%s читает %s — ссылка принята, эффект в цепочке', (on, from) => {
    for (const type of ['trackMatte', 'displacementMap', 'differenceMatte']) {
      const s = project();
      ok(s, matte(on, from, type));
      expect(secondInputStatusAt(s.doc, `shots/s/layers/${on}/stack/${on}-m`), type).toBe('ok');
      expect(drawOrder(frameShot(evaluate(s.doc, 1), 's')!.layers).items.find((i) => i.l.id === on)!.solo).toBe(true);
      s.undo(); expect(s.doc.shots[0]!.layers.find((l) => l.id === on)!.stack).toEqual([]);
    }
  });
  it('маска записи: в кадр не кладётся; рисуется отдельно, только если её читают', () => {
    const s = project(), order = () => { const l = frameShot(evaluate(s.doc, 1), 's')!.layers; return { data: [...dataSources(l)], item: drawOrder(l).items.find((i) => i.l.id === 'mask') }; };
    expect(order()).toEqual({ data: [], item: undefined });
    ok(s, matte('pic', 'mask'));
    expect(order().data).toEqual(['mask']);
    expect(order().item).toMatchObject({ guide: true, solo: true });
  });
});

describe('второй вход: слои переезжают', () => {
  it('разрез: эффекты второй половины (слоя и поста) читают копии своих слоёв, а не слои первой', () => {
    const s = project();
    ok(s, matte('pic', 'fig'), { type: 'add_stack', target: 'shots/s', item: { id: 'pm', type: 'displacementMap', params: { reference: 'plate' } } });
    const before = structuredClone(s.doc);
    ok(s, { type: 'split_shot', shot: 's', at: 4, newId: 's2' });
    const b = s.doc.shots.find((x) => x.id === 's2')!, name = (id: unknown) => b.layers.find((l) => l.id === id)?.name;
    const pic = b.layers.find((l) => l.name === 'Картинка')!;
    expect(name(pic.stack[0]!.params.reference!.value)).toBe('Фигура');
    expect(name(b.post[0]!.params.reference!.value)).toBe('Плашка');
    expect(secondInputStatusAt(s.doc, `shots/s2/layers/${pic.id}/stack/${pic.stack[0]!.id}`)).toBe('ok');
    expect(s.doc.shots.find((x) => x.id === 's')!.layers.find((l) => l.id === 'pic')!.stack[0]!.params.reference!.value).toBe('fig');
    s.undo(); expect(s.doc.shots).toEqual(before.shots);
  });
  it('прекомпозиция: эффект без своего источника — отказ с причиной; вместе — ссылка жива, Undo возвращает', () => {
    const s = project();
    ok(s, matte('pic', 'fig'));
    const before = structuredClone(s.doc);
    for (const layers of [['pic'], ['fig']]) {
      const r = send(s, { type: 'precompose', id: 'p', item: 'pre', shot: 's', layers });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.message).toContain('Track Matte');
    }
    ok(s, { type: 'precompose', id: 'p', item: 'pre', shot: 's', layers: ['fig', 'nest', 'pic'] });
    expect(secondInputStatusAt(s.doc, 'compositions/p/layers/pic/stack/pic-m')).toBe('ok');
    s.undo();
    expect(s.doc.shots).toEqual(before.shots); expect(s.doc.compositions).toEqual(before.compositions);
  });
});

it('ByteCache.keys — готовые кадры в порядке вытеснения', () => {
  const c = new ByteCache<number, string>(100, 3, () => {});
  c.set(1, 'a', 1); c.set(2, 'b', 1); c.set(3, 'c', 1); c.get(1); c.set(4, 'd', 1);
  expect(c.keys()).toEqual([3, 1, 4]);
});
