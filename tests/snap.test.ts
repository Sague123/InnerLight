import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { Store } from '../src/core/store.js';
import { snapTargets, snapTo, type SnapContext } from '../src/app/renderer/snap.js';

// 120 BPM: доля 0,5 с. Шот A 1…3 с, шот B 3,3…5; метка на 2,1 с; ключ слоя на 4,2 с
function setup() {
  const s = new Store(createProject({ duration: 10, bpm: 120 }));
  const r = s.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 'a', name: 'A', start: { s: 1 }, end: { s: 3 }, camera: false },
    { type: 'add_shot', id: 'b', name: 'B', start: { s: 3.3 }, end: { s: 5 }, camera: false },
    { type: 'add_layer', shot: 'b', layer: { id: 'tx', type: 'text3d', name: 'Текст' } },
    { type: 'set_keys', target: 'shots/b/layers/tx/params/scale', keys: [{ time: { s: 4.2 }, v: 1, ease: 'linear' }, { time: { s: 4.7 }, v: 2, ease: 'linear' }] },
    { type: 'add_marker', marker: { id: 'm', time: { s: 2.1 }, name: 'Дроп' } },
  ] as never });
  if (!r.ok) throw new Error(r.error.message);
  const ctx: SnapContext = { doc: s.doc, playhead: 7.77 };
  return { s, ctx };
}
const ZOOM = 100; // 8 px = 0,08 с

describe('единая служба привязок', () => {
  it('цели: метки, края шотов, ключи шота, плейхед, начало и конец', () => {
    const { ctx } = setup();
    const t = snapTargets(ctx, {}, 'b');
    const by = (kind: string) => t.filter((x) => x.kind === kind).map((x) => x.t).sort((a, b) => a - b);
    expect(by('marker')).toEqual([2.1]);
    expect(by('edge')).toEqual([1, 3, 3.3, 5]);
    expect(by('key').filter((x) => x > 4)).toEqual([4.2, 4.7]);
    expect(by('playhead')).toEqual([7.77]);
    expect(by('bounds')).toEqual([0, 10]);
    // без шота ключей нет (монтаж)
    expect(snapTargets(ctx).some((x) => x.kind === 'key')).toBe(false);
  });

  it('прилипает к метке, к краю клипа и к ключу в радиусе 8 px, иначе — к сетке', () => {
    const { ctx } = setup();
    const q = { zoom: ZOOM, division: 2, keysOfShot: 'b' };
    const m = snapTo(ctx, { ...q, t: 2.14 });
    expect(m.t).toBe(2.1);
    expect(m.hit?.kind).toBe('marker');
    const e = snapTo(ctx, { ...q, t: 3.27 });
    expect(e.t).toBe(3.3);
    expect(e.hit).toMatchObject({ kind: 'edge', label: 'начало «B»' });
    const k = snapTo(ctx, { ...q, t: 4.25 });
    expect(k.t).toBe(4.2);
    expect(k.hit?.kind).toBe('key');
    // далеко от объектов — восьмые (0,25 с)
    const g = snapTo(ctx, { ...q, t: 6.3 });
    expect(g.t).toBeCloseTo(6.25, 9);
    expect(g.hit?.kind).toBe('beat');
    // без сетки и без объектов рядом — свободно, с округлением до мс
    expect(snapTo(ctx, { t: 6.30049, zoom: ZOOM, division: 0 })).toEqual({ t: 6.3, hit: null });
  });

  it('при равном расстоянии метка важнее ключа; ближайшая цель важнее приоритета', () => {
    const { s } = setup();
    s.dispatch({ author: 'user', commands: [{ type: 'add_marker', marker: { id: 'm2', time: { s: 4.2 } } }] as never });
    const ctx: SnapContext = { doc: s.doc, playhead: 0.2 };
    expect(snapTo(ctx, { t: 4.2, zoom: ZOOM, division: 2, keysOfShot: 'b' }).hit?.kind).toBe('marker');
    // ключ 4.2 ближе к 4.23, чем плейхед 4.3 — берём ближайший
    const c2: SnapContext = { doc: s.doc, playhead: 4.3 };
    expect(snapTo(c2, { t: 4.24, zoom: ZOOM, division: 0, keysOfShot: 'b' }).t).toBe(4.2);
    // радиус зависит от масштаба: при zoom 20 px/с 8 px = 0,4 с — метка 2,1 тянет с 2,4
    expect(snapTo(ctx, { t: 2.4, zoom: 20, division: 2 }).t).toBe(2.1);
    expect(snapTo(ctx, { t: 2.4, zoom: 100, division: 0 }).hit).toBeNull();
  });

  it('перетаскиваемое не притягивает себя: исключённые шот, метка и ключи не цели', () => {
    const { ctx } = setup();
    const own = snapTo(ctx, { t: 3.32, zoom: ZOOM, division: 0, exclude: { shots: new Set(['b']) } });
    expect(own.hit).toBeNull(); // край собственного шота B не в счёт (в 3 с — A, это дальше радиуса)
    const mk = snapTo(ctx, { t: 2.12, zoom: ZOOM, division: 0, exclude: { markers: new Set(['m']) } });
    expect(mk.hit).toBeNull();
    const kid = ctx.doc.shots.find((x) => x.id === 'b')!.layers[0]!.params.scale!.keys[0]!.id;
    const q = { t: 4.2, zoom: ZOOM, division: 0, keysOfShot: 'b' };
    expect(snapTo(ctx, q).hit?.kind).toBe('key');
    expect(snapTo(ctx, { ...q, exclude: { keys: new Set([`shots/b/layers/tx/params/scale#${kid}`]) } }).hit).toBeNull(); // тянем этот ключ — он не цель
  });

  it('смещения: у перетаскиваемого клипа прилипает и конец (длина 0,8 с)', () => {
    const { ctx } = setup();
    // начало клипа в 2,25 → конец в 3,05; конец ближе к краю A (3 с), чем начало к чему-либо
    const r = snapTo(ctx, { t: 2.23, zoom: ZOOM, division: 0, offsets: [0, 0.8] });
    expect(r.hit).toMatchObject({ kind: 'edge', t: 3 });
    expect(r.t).toBeCloseTo(2.2, 9); // конец встал ровно на 3 с, начало — на 2,2
    // сетка с учётом конца: ближе то, что точнее ложится
    const g = snapTo(ctx, { t: 6.02, zoom: ZOOM, division: 1, offsets: [0, 0.3] });
    expect(g.t + 0.0).toBeCloseTo(6, 9); // начало на доле 6,0 (0,02 от неё), конец 6,32 — дальше от 6,5
  });

  it('сильно приблизили — вдали от объектов привязка к кадрам, а объекты по-прежнему важнее', () => {
    const { ctx } = setup(); // 24 к/с
    const fps = ctx.doc.comp.fps;
    const z = fps * 14; // кадр = 14 px
    const f = snapTo(ctx, { t: 6.0123, zoom: z, division: 2 });
    expect(f.hit?.kind).toBe('frame');
    expect(f.t * fps).toBeCloseTo(Math.round(6.0123 * fps), 9);
    expect(snapTo(ctx, { t: 2.1, zoom: z, division: 2 }).hit?.kind).toBe('marker');
    // обычный масштаб — доли
    expect(snapTo(ctx, { t: 6.0123, zoom: 100, division: 2 }).hit?.kind).toBe('beat');
  });

  it('начало и конец проекта, вход и выход отрезка', () => {
    const { s } = setup();
    s.dispatch({ author: 'user', commands: [{ type: 'set_range', range: { in: { s: 6 }, out: { s: 8.2 } } }] as never });
    const ctx: SnapContext = { doc: s.doc, playhead: 0 };
    expect(snapTo(ctx, { t: 8.15, zoom: ZOOM, division: 0 }).hit?.label).toBe('выход отрезка');
    expect(snapTo(ctx, { t: 9.97, zoom: ZOOM, division: 0 }).hit?.label).toBe('конец проекта');
    expect(snapTo(ctx, { t: 0.05, zoom: ZOOM, division: 0 })).toMatchObject({ t: 0, hit: { label: 'начало проекта' } });
  });
});
