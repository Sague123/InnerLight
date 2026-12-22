/**
 * Система частиц (Particle Editor, этап P0): система → эмиттеры → модули по стадиям.
 * Старые проекты дают прежние кадры, команды — одна запись истории, симуляция детерминирована при любом порядке времени.
 */
import { promises as fs, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { migrate } from '../src/core/migrate.js';
import { cycleStarts, DT, ParticleSim, type ParticleFrame } from '../src/core/particles.js';
import { modulesByStage, SPARKS_AND_DUST, stageOrdered, systemFrames, systemPresetCommand, systemView } from '../src/core/particle-system.js';
import { Project, type ProjectDoc } from '../src/core/schema.js';
import { Store } from '../src/core/store.js';
import { loadProject, saveProject } from '../src/node/project-file.js';

const FIX = path.join(import.meta.dirname, 'fixtures', 'legacy-emitter');
const fnv = (a: Float32Array) => { let h = 0x811c9dc5; for (const x of new Uint8Array(a.buffer, a.byteOffset, a.byteLength)) h = Math.imul(h ^ x, 0x01000193) >>> 0; return h.toString(16); };
const digest = (f: ParticleFrame | null) => (f ? { count: f.count, positions: fnv(f.positions.slice(0, f.count * 3)), colors: fnv(f.colors.slice(0, f.count * 4)), sizes: fnv(f.sizes.slice(0, f.count)), mode: f.mode, blend: f.blend } : null);

/** Проект с шотом и системой «Искры и пыль» (id: sys, эмиттеры — sparks, dust). */
function withSystem() {
  const s = new Store(createProject({ duration: 8, bpm: 120 }));
  const cmd = systemPresetCommand('a', SPARKS_AND_DUST, { id: 'sys' });
  cmd.emitters[0]!.id = 'sparks'; cmd.emitters[1]!.id = 'dust';
  const r = s.dispatch({ author: 'user', commands: [{ type: 'add_shot', id: 'a', name: 'A', start: { s: 0 }, end: { s: 8 }, camera: false }] });
  if (!r.ok) throw new Error(r.error.message);
  const r2 = s.dispatch({ author: 'user', commands: [cmd] as never });
  if (!r2.ok) throw new Error(r2.error.message);
  return s;
}
const view = (doc: ProjectDoc, id = 'sys') => systemView(doc, 'a', id)!;
const counts = (sim: ParticleSim, doc: ProjectDoc, t: number) => systemFrames(sim, doc, view(doc), t).map((x) => x.frame?.count ?? null);

describe('старый проект с одним эмиттером', () => {
  it('открывается без миграции и даёт кадры бит в бит, как до системы эмиттеров', () => {
    const raw = JSON.parse(readFileSync(path.join(FIX, 'project.json'), 'utf8'));
    const { frames } = JSON.parse(readFileSync(path.join(FIX, 'baseline.json'), 'utf8')) as { frames: ({ t: number } & Record<string, unknown>)[] };
    const doc = Project.parse(migrate(raw.doc));
    const sim = new ParticleSim();
    for (const f of frames) expect({ t: f.t, ...digest(sim.frame(doc, 'a', 'em', f.t)) }).toEqual(f);
    // в редакторе это система из одного эмиттера без слоя системы
    const v = systemView(doc, 'a', 'em')!;
    expect(v.system).toBeNull();
    expect(v.emitters.map((e) => e.id)).toEqual(['em']);
  });
});

describe('система частиц: команды', () => {
  it('система с двумя эмиттерами — одна команда и одна запись истории; undo убирает целиком', () => {
    const s = withSystem();
    const before = s.history.length;
    const v = view(s.doc);
    expect(v.system?.type).toBe('particleSystem');
    expect(v.emitters.map((e) => e.name)).toEqual(['Искры', 'Пыль']);
    expect(v.emitters.every((e) => stageOrdered(e.stack))).toBe(true);
    expect(s.history.length).toBe(before);
    s.undo();
    expect(s.doc.shots[0]!.layers).toEqual([]);
    s.redo();
    expect(view(s.doc).emitters).toHaveLength(2);
  });

  it('модули выстраиваются по стадиям, даже если пришли вперемешку', () => {
    const s = new Store(createProject({ duration: 4 }));
    const r = s.dispatch({ author: 'user', commands: [
      { type: 'add_shot', id: 'a', name: 'A', start: { s: 0 }, end: { s: 4 }, camera: false },
      { type: 'add_particle_system', shot: 'a', system: { id: 'sys', name: 'S' }, emitters: [{ id: 'e', name: 'E', modules: [{ type: 'render' }, { type: 'gravity' }, { type: 'init' }, { type: 'spawnRate' }, { type: 'drag' }] }] },
    ] as never });
    expect(r.ok).toBe(true);
    const stack = s.doc.shots[0]!.layers.find((l) => l.id === 'e')!.stack;
    expect(stack.map((i) => i.type)).toEqual(['spawnRate', 'init', 'gravity', 'drag', 'render']);
  });

  it('эмиттер: добавить, дублировать, переставить, выключить, удалить — каждое одной записью и меняет симуляцию', () => {
    const s = withSystem();
    const sim = new ParticleSim();
    const base = counts(sim, s.doc, 2);
    expect(base[0]).toBeGreaterThan(50);
    expect(base[1]).toBeGreaterThan(50);

    const h0 = s.history.length;
    expect(s.dispatch({ author: 'user', commands: [{ type: 'duplicate_emitter', shot: 'a', emitter: 'sparks', id: 'sparks2' }] }).ok).toBe(true);
    expect(s.history.length).toBe(h0 + 1);
    let v = view(s.doc);
    expect(v.emitters.map((e) => e.id)).toEqual(['sparks', 'sparks2', 'dust']);
    expect(v.emitters[1]!.name).toBe('Искры копия');
    // копия — свои id модулей и своё зерно (id слоя): частиц столько же по счёту правил, но другие позиции
    expect(v.emitters[1]!.stack.map((i) => i.id)).not.toEqual(v.emitters[0]!.stack.map((i) => i.id));
    const dup = systemFrames(sim, s.doc, v, 2);
    expect(dup[1]!.frame!.count).toBeGreaterThan(50);
    expect(digest(dup[1]!.frame)!.positions).not.toBe(digest(dup[0]!.frame)!.positions);

    expect(s.dispatch({ author: 'user', commands: [{ type: 'move_emitter', shot: 'a', emitter: 'dust', index: 0 }] }).ok).toBe(true);
    expect(view(s.doc).emitters.map((e) => e.id)).toEqual(['dust', 'sparks', 'sparks2']);

    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_layer', shot: 'a', layer: 'sparks2', enabled: false }] }).ok).toBe(true);
    expect(counts(sim, s.doc, 2)[2]).toBeNull();

    expect(s.dispatch({ author: 'user', commands: [{ type: 'add_emitter', shot: 'a', system: 'sys', emitter: { id: 'e3', name: 'Ещё', modules: [{ type: 'spawnRate', params: { rate: 50 } }, { type: 'init' }] } }] }).ok).toBe(true);
    expect(view(s.doc).emitters.map((e) => e.id)).toEqual(['dust', 'sparks', 'sparks2', 'e3']);
    expect(counts(sim, s.doc, 1)[3]).toBeGreaterThan(30);

    expect(s.dispatch({ author: 'user', commands: [{ type: 'remove_layer', shot: 'a', layer: 'e3' }] }).ok).toBe(true);
    // undo по шагам возвращает всё назад
    for (let i = 0; i < 5; i++) s.undo();
    expect(view(s.doc).emitters.map((e) => e.id)).toEqual(['sparks', 'dust']);
    expect(counts(sim, s.doc, 2)).toEqual(base);
  });

  it('модуль: добавить в свою стадию, дублировать, переставить внутри стадии, выключить', () => {
    const s = withSystem();
    const T = 'shots/a/layers/sparks';
    const sim = new ParticleSim();
    const meanY = () => { const f = sim.frame(s.doc, 'a', 'sparks', 1.6)!; let y = 0; for (let i = 0; i < f.count; i++) y += f.positions[i * 3 + 1]!; return y / f.count; };
    const y0 = meanY();
    expect(s.dispatch({ author: 'user', commands: [{ type: 'add_module', target: T, module: { id: 'drag', type: 'drag', params: { amount: 3 } } }] }).ok).toBe(true);
    let stack = s.doc.shots[0]!.layers.find((l) => l.id === 'sparks')!.stack;
    expect(stack.map((i) => i.type)).toEqual(['spawnBurst', 'shape', 'init', 'gravity', 'overLife', 'drag', 'render']); // в конец своей стадии
    expect(stageOrdered(stack)).toBe(true);
    const yDrag = meanY();
    expect(yDrag).not.toBeCloseTo(y0, 3);

    expect(s.dispatch({ author: 'user', commands: [{ type: 'move_module', target: T, item: 'drag', index: 0 }] }).ok).toBe(true);
    stack = s.doc.shots[0]!.layers.find((l) => l.id === 'sparks')!.stack;
    expect(modulesByStage(stack).update.map((i) => i.type)).toEqual(['drag', 'gravity', 'overLife']);
    expect(stack[3]!.type).toBe('drag');
    expect(stageOrdered(stack)).toBe(true);
    // за пределы стадии не уходит: index больше стадии — последний в стадии
    expect(s.dispatch({ author: 'user', commands: [{ type: 'move_module', target: T, item: 'drag', index: 99 }] }).ok).toBe(true);
    stack = s.doc.shots[0]!.layers.find((l) => l.id === 'sparks')!.stack;
    expect(modulesByStage(stack).update.map((i) => i.type)).toEqual(['gravity', 'overLife', 'drag']);
    expect(stageOrdered(stack)).toBe(true);

    expect(s.dispatch({ author: 'user', commands: [{ type: 'duplicate_module', target: T, item: 'drag' }] }).ok).toBe(true);
    expect(modulesByStage(s.doc.shots[0]!.layers.find((l) => l.id === 'sparks')!.stack).update.filter((i) => i.type === 'drag')).toHaveLength(2);

    const h = s.history.length;
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_stack', target: T, item: 'drag', enabled: false }] }).ok).toBe(true);
    expect(s.history.length).toBe(h + 1);
    s.undo(); s.undo(); s.undo(); s.undo();
    expect(meanY()).toBeCloseTo(yDrag, 6);
    s.undo();
    expect(meanY()).toBeCloseTo(y0, 6);
  });

  it('систему можно дублировать и удалить целиком; выключенная система гасит все эмиттеры', () => {
    const s = withSystem();
    const sim = new ParticleSim();
    expect(s.dispatch({ author: 'user', commands: [{ type: 'duplicate_particle_system', shot: 'a', system: 'sys', id: 'sys2' }] }).ok).toBe(true);
    const layers = s.doc.shots[0]!.layers;
    expect(layers.map((l) => l.type)).toEqual(['particleSystem', 'emitter', 'emitter', 'particleSystem', 'emitter', 'emitter']);
    expect(view(s.doc, 'sys2').emitters).toHaveLength(2);
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_layer', shot: 'a', layer: 'sys2', enabled: false }] }).ok).toBe(true);
    expect(counts(sim, s.doc, 2)).not.toContain(null);
    expect(systemFrames(sim, s.doc, view(s.doc, 'sys2'), 2).every((x) => x.frame === null)).toBe(true);
    for (const e of view(s.doc, 'sys2').emitters) expect(sim.frame(s.doc, 'a', e.id, 2)).toBeNull();
    expect(s.dispatch({ author: 'user', commands: [{ type: 'remove_particle_system', shot: 'a', system: 'sys2' }] }).ok).toBe(true);
    expect(s.doc.shots[0]!.layers).toHaveLength(3);
    s.undo();
    expect(s.doc.shots[0]!.layers).toHaveLength(6);
  });

  it('Claude правит систему только с доступом; созданное им открыто ему в задаче', () => {
    const s = withSystem();
    s.startTask({ prompt: 'пыль гуще', marks: ['shots/a/layers/dust'] });
    expect(s.dispatch({ author: 'claude', commands: [{ type: 'add_module', target: 'shots/a/layers/dust', module: { type: 'gravity' } }] }).ok).toBe(true);
    const r = s.dispatch({ author: 'claude', commands: [{ type: 'duplicate_emitter', shot: 'a', emitter: 'sparks' }] });
    expect(!r.ok && r.error.code).toBe('not_granted');
    const r2 = s.dispatch({ author: 'claude', commands: [{ type: 'add_emitter', shot: 'a', system: 'sys', emitter: { name: 'X' } }] });
    expect(!r2.ok && r2.error.code).toBe('not_granted');
  });

  it('ошибки: не система, не эмиттер, неизвестный модуль', () => {
    const s = withSystem();
    const bad = (c: unknown) => { const r = s.dispatch({ author: 'user', commands: [c] as never }); return !r.ok && r.error.code; };
    expect(bad({ type: 'add_emitter', shot: 'a', system: 'sparks', emitter: { name: 'x' } })).toBe('invalid');
    expect(bad({ type: 'duplicate_emitter', shot: 'a', emitter: 'sys' })).toBe('invalid');
    expect(bad({ type: 'add_module', target: 'shots/a/layers/sparks', module: { type: 'glow' } })).toBe('invalid');
    expect(bad({ type: 'move_module', target: 'shots/a/layers/sparks', item: 'nope', index: 0 })).toBe('not_found');
  });
});

describe('система частиц: симуляция', () => {
  it('два эмиттера: скраб назад и вперёд = проигрывание подряд (бит в бит)', () => {
    const s = withSystem();
    const times = Array.from({ length: 180 }, (_, i) => i / 45);
    const play = new ParticleSim();
    const ref = new Map(times.map((t) => [t, systemFrames(play, s.doc, view(s.doc), t).map((x) => digest(x.frame))]));
    const scrub = new ParticleSim();
    const order = [...times].sort((a, b) => Math.sin(a * 777) - Math.sin(b * 777));
    for (const t of order) expect(systemFrames(scrub, s.doc, view(s.doc), t).map((x) => digest(x.frame))).toEqual(ref.get(t));
    for (const t of [...times].reverse()) expect(systemFrames(play, s.doc, view(s.doc), t).map((x) => digest(x.frame))).toEqual(ref.get(t));
  });

  it('вспышка «в начале цикла» повторяется каждые duration секунд', () => {
    expect(cycleStarts(-0.01, 0.01, { dur: 0, loop: false })).toBe(1);
    expect(cycleStarts(0.01, 5, { dur: 0, loop: false })).toBe(0);
    expect(cycleStarts(0, 2.5, { dur: 1, loop: true })).toBe(3);
    expect(cycleStarts(0.9999, 1.0001, { dur: 1, loop: true })).toBe(1);
    // соседние шаги делят границу без потерь и повторов
    let n = 0;
    for (let k = 0; k < 600; k++) n += cycleStarts(k * DT, (k + 1) * DT, { dur: 1.2, loop: true });
    expect(n).toBe(9); // 0, 1.2, … 9.6 < 10

    const s = withSystem();
    const sim = new ParticleSim();
    // жизнь искр ≤ 1.1 с < цикла 1.2 с: сразу после каждого цикла — ровно 220 новых
    expect(sim.frame(s.doc, 'a', 'sparks', 0 + DT)!.count).toBe(220);
    expect(sim.frame(s.doc, 'a', 'sparks', 1.2 + 2 * DT)!.count).toBe(220);
    expect(sim.frame(s.doc, 'a', 'sparks', 3.6 + 2 * DT)!.count).toBe(220);
    expect(sim.frame(s.doc, 'a', 'sparks', 1.19)!.count).toBeLessThan(220);
  });

  it('начало и длительность эмиттера: до начала пусто, после конца рождение останавливается', () => {
    const s = withSystem();
    const sim = new ParticleSim();
    s.dispatch({ author: 'user', commands: [
      { type: 'set_param', target: 'shots/a/layers/dust/params/start', value: 2 },
      { type: 'set_param', target: 'shots/a/layers/dust/params/duration', value: 1.5 },
      { type: 'set_param', target: 'shots/a/layers/dust/params/prewarm', value: 0 },
    ] });
    expect(sim.frame(s.doc, 'a', 'dust', 1.9)).toBeNull();
    const at = (t: number) => sim.frame(s.doc, 'a', 'dust', t)!.count;
    expect(at(2.05)).toBeGreaterThan(0);
    expect(at(3.4)).toBeGreaterThan(at(2.5));
    // жизнь 2.1…3.5 с: к 3.5 + 3.5 = 7 с все умерли, новых нет
    expect(at(7.2)).toBe(0);
    // без цикла вспышка «start» — один раз
    s.dispatch({ author: 'user', commands: [{ type: 'set_param', target: 'shots/a/layers/sparks/params/loop', value: false }] });
    expect(sim.frame(s.doc, 'a', 'sparks', 2.5)!.count).toBe(0);
  });

  it('предел частиц эмиттера соблюдается', () => {
    const s = withSystem();
    s.dispatch({ author: 'user', commands: [{ type: 'set_param', target: 'shots/a/layers/dust/params/maxParticles', value: 100 }] });
    expect(new ParticleSim().frame(s.doc, 'a', 'dust', 4)!.count).toBe(100);
  });
});

describe('система частиц: файл проекта', () => {
  it('сохранение и повторное открытие дают тот же документ и те же кадры', async () => {
    const s = withSystem();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight-ps-'));
    try {
      await saveProject(dir, s.doc, 0);
      const { doc } = await loadProject(dir);
      expect(doc).toEqual(s.doc);
      const a = systemFrames(new ParticleSim(), s.doc, view(s.doc), 2.7).map((x) => digest(x.frame));
      const b = systemFrames(new ParticleSim(), doc, view(doc), 2.7).map((x) => digest(x.frame));
      expect(b).toEqual(a);
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
});

describe('система частиц внутри композиции', () => {
  it('те же команды по comp: каждая — одна запись, документ шота не тронут, кадры те же', () => {
    const inShot = withSystem(), s = new Store(createProject({ duration: 8, bpm: 120 }));
    const run = (st: Store, ...commands: unknown[]) => { const r = st.dispatch({ author: 'user', commands }); expect(r.ok, r.ok ? '' : r.error.message).toBe(true); };
    run(s, { type: 'add_composition', id: 'c', name: 'Частицы', kind: '3d', duration: 8, camera: false }, { type: 'add_composition', id: 'flat', name: 'Плоская', kind: '2d', duration: 8 }, { type: 'add_shot', id: 'a', name: 'A', start: { s: 0 }, end: { s: 8 }, comp: 'c' });
    const cmd = systemPresetCommand({ comp: 'c' }, SPARKS_AND_DUST, { id: 'sys' });
    cmd.emitters[0]!.id = 'sparks'; cmd.emitters[1]!.id = 'dust';
    const layers = (st: Store) => st.doc.compositions[0]?.layers ?? st.doc.shots[0]!.layers;
    const shots = JSON.stringify(s.doc.shots);
    const steps = (place: object, root: string): unknown[] => [
      { type: 'add_emitter', ...place, system: 'sys', emitter: { id: 'e3', name: 'Третий', modules: [{ type: 'spawnRate' }, { type: 'init' }] } },
      { type: 'move_emitter', ...place, emitter: 'e3', index: 0 },
      { type: 'duplicate_emitter', ...place, emitter: 'dust', id: 'dust2' },
      { type: 'add_module', target: `${root}/layers/dust`, module: { id: 'curl', type: 'curl' } },
      { type: 'move_module', target: `${root}/layers/dust`, item: 'curl', index: 0 },
      { type: 'duplicate_module', target: `${root}/layers/dust`, item: 'curl' },
      { type: 'set_param', target: `${root}/layers/dust/stack/curl/params/strength`, value: 2 },
      { type: 'duplicate_particle_system', ...place, system: 'sys', id: 'sys2' },
      { type: 'remove_particle_system', ...place, system: 'sys2' },
    ];
    run(s, cmd);
    const shape = (st: Store) => layers(st).map((l) => [l.name, l.type, l.stack.map((i) => i.type)]);
    const a = steps({ shot: 'a' }, 'shots/a'), b = steps({ comp: 'c' }, 'compositions/c');
    for (let i = 0; i < a.length; i++) {
      const before = structuredClone(s.doc);
      run(inShot, a[i]); run(s, b[i]);
      expect(shape(s)).toEqual(shape(inShot));
      expect(s.undo().ok).toBe(true); expect(s.doc).toEqual(before); expect(s.redo().ok).toBe(true);
    }
    expect(JSON.stringify(s.doc.shots)).toBe(shots);
    // у сцены композиции свой зерновой путь только у выражений; сид эмиттера один — и кадры совпадают
    const sim = new ParticleSim(), sim2 = new ParticleSim();
    for (const e of ['sparks', 'e3']) for (const t of [0.5, 2.3, 1]) expect(sim.frame(s.doc, 'a', e, t)?.count).toBe(sim2.frame(inShot.doc, 'a', e, t)?.count);
    const ok = structuredClone(s.doc);
    for (const bad of [
      { type: 'add_emitter', system: 'sys', emitter: { name: 'x' } }, { type: 'add_emitter', shot: 'a', comp: 'c', system: 'sys', emitter: { name: 'x' } },
      systemPresetCommand({ comp: 'flat' }, SPARKS_AND_DUST), { type: 'duplicate_emitter', comp: 'нет', emitter: 'dust' },
    ]) expect(s.dispatch({ author: 'user', commands: [bad] }).ok).toBe(false);
    expect(s.doc).toEqual(ok);
  });
});
