/**
 * Scene Tools: точный ввод цвета, слой-источник частиц по id или имени, кольцевой эмиттер и вихрь (касательная скорость).
 */
import { describe, expect, it } from 'vitest';
import { hexOf, parseColor, rgbOf } from '../src/app/renderer/inspector-math.js';
import { createProject } from '../src/core/defaults.js';
import { particleTextSource, ParticleSim } from '../src/core/particles.js';
import { Store } from '../src/core/store.js';

describe('цвет руками', () => {
  it('HEX и RGB приводятся к #RRGGBB, мусор не принимается', () => {
    expect(parseColor('#ffe2c4')).toBe('#FFE2C4');
    expect(parseColor(' FFE2C4 ')).toBe('#FFE2C4');
    expect(parseColor('#abc')).toBe('#AABBCC');
    expect(parseColor('255, 128, 0')).toBe('#FF8000');
    expect(parseColor('rgb(255 128 0)')).toBe('#FF8000');
    for (const bad of ['', '#12', '#12345', '256, 0, 0', '1, 2', 'red', '255,128,0,1']) expect(parseColor(bad), bad).toBeNull();
    expect(rgbOf('#FF8000')).toEqual([255, 128, 0]);
    expect(hexOf([300, -4, 127.6])).toBe('#FF0080');
  });
});

describe('слой-источник формы «Текст»', () => {
  const layers = [{ id: 'bg', name: 'Фон', type: 'environment' }, { id: 'text2', name: 'Хук', type: 'text2d' }, { id: 'text', name: 'Заголовок', type: 'text3d' }];
  it('id, имя или пусто (сначала 3D-текст)', () => {
    expect(particleTextSource(layers, 'text2')?.name).toBe('Хук');
    expect(particleTextSource(layers, 'Хук')?.id).toBe('text2');
    expect(particleTextSource(layers, '')?.id).toBe('text');
    expect(particleTextSource(layers, 'нет')).toBeUndefined();
  });
});

/** Один эмиттер: 200 частиц в нуле времени, без разбросов и без скорости вдоль направления. */
function ring(shape: Record<string, unknown>, init: Record<string, unknown> = {}) {
  const s = new Store(createProject({ duration: 4 }));
  const target = 'shots/a/layers/em';
  const r = s.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 'a', name: 'A', start: { s: 0 }, end: { s: 4 }, camera: false },
    { type: 'add_layer', shot: 'a', layer: { id: 'em', type: 'emitter', name: 'Кольцо' } },
    { type: 'add_stack', target, item: { type: 'spawnBurst', params: { count: 200, on: 'start' } } },
    { type: 'add_stack', target, item: { type: 'shape', params: shape } },
    { type: 'add_stack', target, item: { type: 'init', params: { life: 3, lifeVar: 0, speed: 0, ...init } } },
  ] as never });
  if (!r.ok) throw new Error(r.error.message);
  const f = new ParticleSim().frame(s.doc, 'a', 'em', 0.5)!;
  return Array.from({ length: f.count }, (_, i) => ({ p: [0, 1, 2].map((k) => f.positions[i * 3 + k]!), v: [0, 1, 2].map((k) => f.velocities[i * 3 + k]!) }));
}

describe('кольцевой эмиттер и вихрь', () => {
  it('«Кольцо»: все частицы на окружности радиуса «Размер»/2 в плоскости XY', () => {
    const parts = ring({ kind: 'ring', size: [2, 2, 1] });
    expect(parts).toHaveLength(200);
    for (const { p } of parts) { expect(Math.hypot(p[0]!, p[1]!)).toBeCloseTo(1, 4); expect(p[2]).toBeCloseTo(0, 6); }
    expect(new Set(parts.map(({ p }) => Math.sign(p[0]!) + ':' + Math.sign(p[1]!))).size).toBe(4);
  });

  it('вихрь даёт скорость по касательной против часовой; минус — по часовой; у «Точки» не действует', () => {
    for (const [tangent, sign] of [[2, 1], [-2, -1]] as const) {
      for (const { p, v } of ring({ kind: 'ring', size: [2, 2, 1] }, { tangent })) {
        expect(Math.hypot(v[0]!, v[1]!, v[2]!)).toBeCloseTo(2, 3);
        // z-компонента p × v: знак — направление вращения
        expect(Math.sign(p[0]! * v[1]! - p[1]! * v[0]!)).toBe(sign);
      }
    }
    for (const { v } of ring({ kind: 'point' }, { tangent: 2 })) expect(Math.hypot(v[0]!, v[1]!, v[2]!)).toBeCloseTo(0, 6);
  });

  it('без вихря прежние формы считаются как раньше: параметр по умолчанию ничего не меняет', () => {
    const sphere = { kind: 'sphere', size: [1, 1, 1] };
    expect(ring(sphere, { speed: 1, tangent: 0 })).toEqual(ring(sphere, { speed: 1 }));
  });

  it('вихрь пишется в проект, только когда его задали: прежние версии такой проект откроют', () => {
    const s = new Store(createProject({ duration: 4 }));
    const run = (commands: unknown[]) => { const r = s.dispatch({ author: 'user', commands: commands as never }); if (!r.ok) throw new Error(r.error.message); };
    run([
      { type: 'add_shot', id: 'a', name: 'A', start: { s: 0 }, end: { s: 4 }, camera: false },
      { type: 'add_layer', shot: 'a', layer: { id: 'em', type: 'emitter', name: 'Э' } },
      { type: 'add_stack', target: 'shots/a/layers/em', item: { id: 'i', type: 'init' } },
    ]);
    const init = () => s.doc.shots[0]!.layers[0]!.stack[0]!.params;
    expect(Object.keys(init())).not.toContain('tangent');
    run([{ type: 'set_param', target: 'shots/a/layers/em/stack/i/params/tangent', value: 1.5 }]);
    expect(init().tangent!.value).toBe(1.5);
    expect(s.undo().ok).toBe(true);
    expect(Object.keys(init())).not.toContain('tangent');
  });
});
