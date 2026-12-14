/** Частицы: детерминизм при любом порядке времени, рождение по событиям, силы, форма из текста, скорость. */
import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { DT, ParticleSim, type ParticleFrame } from '../src/core/particles.js';
import { Store } from '../src/core/store.js';

function project(extra: unknown[] = [], emitter: Record<string, unknown> = {}) {
  const s = new Store(createProject({ duration: 8, bpm: 120 }));
  const r = s.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 'a', name: 'A', start: { s: 0 }, end: { s: 4 } },
    { type: 'add_shot', id: 'b', name: 'B', start: { s: 4 }, end: { s: 8 } },
    { type: 'add_layer', shot: 'a', layer: { id: 'em', type: 'emitter', name: 'Искры', params: emitter } },
    { type: 'add_stack', target: 'shots/a/layers/em', item: { id: 'rate', type: 'spawnRate', params: { rate: 600 } } },
    { type: 'add_stack', target: 'shots/a/layers/em', item: { id: 'shape', type: 'shape', params: { kind: 'sphere', size: [1, 1, 1] } } },
    { type: 'add_stack', target: 'shots/a/layers/em', item: { id: 'init', type: 'init', params: { life: 1.2, speed: 1.5 } } },
    { type: 'add_stack', target: 'shots/a/layers/em', item: { id: 'grav', type: 'gravity', params: { strength: -2 } } },
    { type: 'add_stack', target: 'shots/a/layers/em', item: { id: 'curl', type: 'curl', params: { strength: 1.5 } } },
    { type: 'add_stack', target: 'shots/a/layers/em', item: { id: 'drag', type: 'drag', params: { amount: 0.3 } } },
    { type: 'add_stack', target: 'shots/a/layers/em', item: { id: 'life', type: 'overLife', params: { sizeEnd: 0.2 } } },
    ...extra,
  ] as never });
  if (!r.ok) throw new Error(r.error.message);
  return s;
}
const snap = (f: ParticleFrame | null) => (f ? { n: f.count, p: Array.from(f.positions.subarray(0, f.count * 3)), c: Array.from(f.colors.subarray(0, f.count * 4)), s: Array.from(f.sizes.subarray(0, f.count)) } : null);

describe('частицы', () => {
  it('скраб в любом порядке = проигрывание подряд (бит в бит)', () => {
    const s = project();
    const times = Array.from({ length: 200 }, (_, i) => i / 50); // 0…4 с шагом 1/50 (не кратно шагу симуляции)
    const play = new ParticleSim();
    const ref = new Map(times.map((t) => [t, snap(play.frame(s.doc, 'a', 'em', t))]));
    const scrub = new ParticleSim();
    const order = [...times].sort((a, b) => Math.sin(a * 999) - Math.sin(b * 999)); // перемешано
    for (const t of order) expect(snap(scrub.frame(s.doc, 'a', 'em', t))).toEqual(ref.get(t));
    // и назад тем же объектом
    for (const t of [...times].reverse()) expect(snap(play.frame(s.doc, 'a', 'em', t))).toEqual(ref.get(t));
    expect(ref.get(3)!.n).toBeGreaterThan(400);
  });

  it('правка документа сбрасывает кэш; сид меняет картину', () => {
    const s = project();
    const sim = new ParticleSim();
    const a = snap(sim.frame(s.doc, 'a', 'em', 2));
    s.dispatch({ author: 'user', commands: [{ type: 'set_param', target: 'shots/a/layers/em/params/seed', value: 2 }] });
    const b = snap(sim.frame(s.doc, 'a', 'em', 2));
    expect(Math.abs(b!.n - a!.n)).toBeLessThan(a!.n * 0.1);
    expect(b!.p).not.toEqual(a!.p);
    s.undo();
    expect(snap(sim.frame(s.doc, 'a', 'em', 2))).toEqual(a);
  });

  it('вспышки по моментам; до старта — пусто; прогрев', () => {
    const s = project([
      { type: 'remove_stack', target: 'shots/a/layers/em', item: 'rate' },
      { type: 'add_stack', target: 'shots/a/layers/em', index: 0, item: { type: 'spawnBurst', params: { count: 50, on: 'times', times: [1, 2.5] } } },
    ]);
    const sim = new ParticleSim();
    expect(sim.frame(s.doc, 'a', 'em', 0.99)!.count).toBe(0);
    expect(sim.frame(s.doc, 'a', 'em', 1 + DT)!.count).toBe(50);
    const at2 = sim.frame(s.doc, 'a', 'em', 2.0)!.count; // жизнь 0.84…1.2 с — часть уже умерла
    expect(at2).toBeGreaterThan(0); expect(at2).toBeLessThan(50);
    expect(sim.frame(s.doc, 'a', 'em', 2.5 + DT)!.count).toBeGreaterThanOrEqual(50);
    s.dispatch({ author: 'user', commands: [{ type: 'set_param', target: 'shots/a/layers/em/params/prewarm', value: 1 }] });
    expect(sim.frame(s.doc, 'a', 'em', -1.5)).toBeNull();
  });

  it('гравитация тянет вниз, «За время жизни» уменьшает и гасит', () => {
    const s = project([{ type: 'set_param', target: 'shots/a/layers/em/stack/curl/params/strength', value: 0 }, { type: 'set_param', target: 'shots/a/layers/em/stack/grav/params/strength', value: -8 }]);
    const f = new ParticleSim().frame(s.doc, 'a', 'em', 3)!;
    let y = 0;
    for (let i = 0; i < f.count; i++) y += f.positions[i * 3 + 1]!;
    expect(y / f.count).toBeLessThan(0);
    const sizes = Array.from(f.sizes.subarray(0, f.count));
    expect(Math.min(...sizes)).toBeLessThan(0.03 * 0.5);
    expect(Math.min(...Array.from(f.colors.subarray(0, f.count * 4)).filter((_, i) => i % 4 === 3))).toBeLessThan(0.2);
  });

  it('форма «Текст»: частицы рождаются в точках слоя-источника с его позицией', () => {
    const s = project([
      { type: 'add_layer', shot: 'a', layer: { id: 'txt', type: 'text3d', name: 'Слово', params: { text: 'ОК', position: [5, 0, 0] } } },
      { type: 'set_param', target: 'shots/a/layers/em/stack/shape/params/kind', value: 'text' },
      { type: 'set_param', target: 'shots/a/layers/em/stack/shape/params/source', value: 'txt' },
      { type: 'set_param', target: 'shots/a/layers/em/stack/init/params/speed', value: 0 },
      { type: 'remove_stack', target: 'shots/a/layers/em', item: 'grav' },
      { type: 'remove_stack', target: 'shots/a/layers/em', item: 'curl' },
    ]);
    const pts = new Float32Array([-1, 0, 0, 1, 0, 0]);
    const f = new ParticleSim().frame(s.doc, 'a', 'em', 0.5, () => pts)!;
    expect(f.count).toBeGreaterThan(100);
    for (let i = 0; i < f.count; i++) expect([4, 6]).toContain(Math.round(f.positions[i * 3]!));
  });

  it('50 000 частиц: шаг симуляции укладывается в бюджет кадра', () => {
    const s = project([
      { type: 'set_param', target: 'shots/a/layers/em/stack/rate/params/rate', value: 50000 },
      { type: 'set_param', target: 'shots/a/layers/em/stack/init/params/life', value: 1.5 },
      { type: 'set_param', target: 'shots/a/layers/em/stack/init/params/lifeVar', value: 0 },
      { type: 'set_param', target: 'shots/a/layers/em/params/maxParticles', value: 60000 },
    ]);
    const sim = new ParticleSim();
    sim.frame(s.doc, 'a', 'em', 1.5); // разгон
    const t0 = performance.now();
    const steps = 60;
    let f: ParticleFrame | null = null;
    for (let i = 1; i <= steps; i++) f = sim.frame(s.doc, 'a', 'em', 1.5 + i * DT);
    const ms = (performance.now() - t0) / steps;
    console.log(`[частицы] ${f!.count} шт: ${ms.toFixed(1)} мс на кадр (шаг + выдача)`);
    expect(f!.count).toBeGreaterThan(45000);
    expect(ms).toBeLessThan(process.env.CI ? 60 : 30);
  });
});
