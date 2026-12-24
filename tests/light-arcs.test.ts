/** «Световые дуги»: математика кадра, шов повтора, команды с отменой и раздельная яркость окружения. */
import { describe, expect, it } from 'vitest';
import { arcBounds, arcPoint, lightArcs, MAX_ARCS } from '../src/core/light-arcs.js';
import { createProject } from '../src/core/defaults.js';
import { evaluate, visibleShots } from '../src/core/evaluate.js';
import { drawOrder } from '../src/core/draw-order.js';
import { Store } from '../src/core/store.js';

const layer = (store: Store, id: string, t = 0) => visibleShots(evaluate(store.doc, t))[0]!.layers.find((l) => l.id === id)!;
const made = (commands: unknown[]) => {
  const st = new Store(createProject({ duration: 8, fps: 30, w: 1920, h: 1080 }));
  const r = st.dispatch({ author: 'user', commands: [{ type: 'add_shot', id: 's', name: 'S', start: { s: 0 }, end: { s: 8 } }, ...commands] as never });
  if (!r.ok) throw new Error(r.error.message);
  return st;
};
const run = (st: Store, commands: unknown[]) => { const r = st.dispatch({ author: 'user', commands: commands as never }); if (!r.ok) throw new Error(r.error.message); };

describe('математика дуг', () => {
  it('прямая лежит на оси, дуга симметрична и отцентрована по высоте, 360° — кольцо', () => {
    const line = lightArcs({ length: 1000, curvature: 0 }, 0);
    expect(arcPoint(line, 0)).toEqual([-500, 0]);
    expect(arcPoint(line, 1)).toEqual([500, 0]);
    const arc = lightArcs({ length: 1000, curvature: 120 }, 0);
    const [ax, ay] = arcPoint(arc, 0), [mx, my] = arcPoint(arc, 0.5), [bx, by] = arcPoint(arc, 1);
    expect(ax).toBeCloseTo(-bx, 6); expect(ay).toBeCloseTo(by, 6); expect(mx).toBeCloseTo(0, 6);
    expect(my).toBeGreaterThan(0); expect(my + ay).toBeCloseTo(0, 6); // выпуклостью вверх, по высоте — вокруг центра
    expect(arcPoint(lightArcs({ length: 1000, curvature: -120 }, 0), 0.5)[1]).toBeCloseTo(-my, 6);
    const ring = lightArcs({ length: 1000, curvature: 360 }, 0), R = 1000 / (2 * Math.PI);
    expect(ring.closed).toBe(true);
    for (const u of [0, 0.25, 0.5, 0.75]) { const [x, y] = arcPoint(ring, u); expect(Math.hypot(x, y)).toBeCloseTo(R, 6); }
  });

  it('границы содержат линию со всеми повторами и ореолом', () => {
    const a = lightArcs({ length: 900, curvature: 200, width: 10, glow: 30, count: 3, spacing: -80 }, 0), b = arcBounds(a);
    for (let i = 0; i <= 50; i++) {
      const [x, y] = arcPoint(a, i / 50);
      for (const off of [-80, 0, 80]) {
        expect(x - 5 - 150).toBeGreaterThanOrEqual(b.x0); expect(x + 5 + 150).toBeLessThanOrEqual(b.x1);
        expect(y + off - 5 - 150).toBeGreaterThanOrEqual(b.y0); expect(y + off + 5 + 150).toBeLessThanOrEqual(b.y1);
      }
    }
  });

  it('импульс повторяется без шва, открытая дуга отпускает хвост целиком, повторы разбегаются по фазе', () => {
    const p = { speed: 0.5, tail: 0.4, count: 3, stagger: 0.25 };
    const at = (t: number) => lightArcs(p, t).heads;
    at(0.3).forEach((h, i) => expect(at(2.3)[i]).toBeCloseTo(h, 9)); // период 1 / 0.5 с
    const soft = lightArcs(p, 0).soft;
    expect(at(0.3)[1]! - at(0.3)[0]!).toBeCloseTo(0.25 * (1.4 + soft), 9);
    expect(at(0)[0]).toBeCloseTo(-soft, 9); // в начале цикла передний край ещё не на дуге
    expect(at(1.9999)[0]).toBeGreaterThan(1.39); // голова ушла за конец на длину хвоста
    expect(lightArcs({ speed: 0.5, curvature: 360 }, 1.999).heads[0]).toBeLessThanOrEqual(1);
    const back = lightArcs({ speed: -0.5 }, 0.5);
    expect(back.heads[0]).toBeCloseTo(0.75 * (1.5 + back.soft) - back.soft, 9);
    expect(lightArcs({ count: 99 }, 0).heads.length).toBe(MAX_ARCS);
  });
});

describe('слой в проекте', () => {
  const add = { type: 'add_layer', shot: 's', layer: { id: 'arc', type: 'lightArcs', name: 'Дуги' } };

  it('ключи, палитра и отмена — обычными командами', () => {
    const st = made([add]);
    run(st, [{ type: 'set_param', target: 'shots/s/layers/arc/params/color', value: '#FF0000' }, { type: 'set_keys', target: 'shots/s/layers/arc/params/phase', keys: [{ time: { s: 0 }, v: 0, ease: 'linear' }, { time: { s: 2 }, v: 1, ease: 'linear' }] }]);
    expect(layer(st, 'arc', 1).params.phase).toBeCloseTo(0.5, 9);
    expect(layer(st, 'arc').params.color).toBe('#FF0000');
    st.undo();
    expect(layer(st, 'arc').params.color).toBe('#29E0FF');
    expect(layer(st, 'arc', 1).params.phase).toBe(0);
  });

  it('в кадре порядок слоёв решает, за титром свет или перед ним', () => {
    const title = { type: 'add_layer', shot: 's', layer: { id: 'title', type: 'text2d', name: 'T', params: { text: 'A' } } };
    const order = (commands: unknown[]) => drawOrder(visibleShots(evaluate(made(commands).doc, 0))[0]!.layers).items.map((x) => x.l.id);
    expect(order([add, title])).toEqual(['arc', 'title']);
    expect(order([title, add])).toEqual(['title', 'arc']);
  });
});

describe('в композиции', () => {
  it('добавляется в 2D и 3D композицию и отменяется', () => {
    const st = made([{ type: 'add_composition', id: 'flat', name: 'Плоская', kind: '2d', duration: 4 }, { type: 'add_composition', id: 'deep', name: 'Сцена', kind: '3d', duration: 4 }]);
    for (const comp of ['flat', 'deep']) run(st, [{ type: 'add_local_layer', comp, layer: { id: `arc-${comp}`, type: 'lightArcs', name: 'Дуги' } }]);
    const types = () => st.doc.compositions.map((c) => c.layers.filter((l) => l.type === 'lightArcs').length);
    expect(types()).toEqual([1, 1]);
    st.undo();
    expect(types()).toEqual([1, 0]);
  });
});

describe('окружение: яркость фона и свет раздельно', () => {
  const env = { type: 'add_layer', shot: 's', layer: { id: 'env', type: 'environment', name: 'Фон', params: { hdri: 'builtin:neon', background: true } } };

  it('по умолчанию 100 % — прежняя картинка; проект без новых параметров читается и правится', () => {
    const st = made([env]);
    expect(layer(st, 'env').params).toMatchObject({ backgroundIntensity: 1, lightIntensity: 1 });
    const old = structuredClone(st.doc);
    const l = old.shots[0]!.layers[0]!;
    delete l.params.backgroundIntensity; delete l.params.lightIntensity;
    const opened = new Store(old);
    expect(layer(opened, 'env').params).toMatchObject({ backgroundIntensity: 1, lightIntensity: 1 });
    run(opened, [{ type: 'set_key', target: 'shots/s/layers/env/params/backgroundIntensity', key: { time: { s: 1 }, v: 0.25 } }]);
    expect(layer(opened, 'env', 1).params).toMatchObject({ backgroundIntensity: 0.25, lightIntensity: 1, intensity: 1 });
    opened.undo();
    expect(layer(opened, 'env', 1).params.backgroundIntensity).toBe(1);
  });
});
