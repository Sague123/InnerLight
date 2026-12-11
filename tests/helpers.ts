import { createProject } from '../src/core/defaults.js';
import type { LayerT, ProjectDoc } from '../src/core/schema.js';
import { Store } from '../src/core/store.js';

/** Детерминированный ГПСЧ для тестов (mulberry32). */
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!,
    float: (lo: number, hi: number) => +(lo + next() * (hi - lo)).toFixed(3),
  };
}

export const TXT3 = 'shots/s3/layers/txt3';
export const POS = `${TXT3}/params/position`;
export const SCALE = `${TXT3}/params/scale`;
export const FX1 = 'shots/s4/layers/fx1';
export const FX_RATE = `${FX1}/stack/spawn1/params/rate`;
export const CAM3 = 'shots/s3/layers/cam3';

/** Найти слой по id в любом шоте. */
export function L(doc: ProjectDoc, id: string): LayerT {
  for (const s of doc.shots) for (const l of s.layers) if (l.id === id) return l;
  throw new Error(`нет слоя ${id}`);
}

/** Проект из шести шотов как в студии Beggin': 12 с, 129 BPM, у каждого шота своя камера cam1…cam6. */
export function fixtureStore() {
  const store = new Store(createProject({ duration: 12, bpm: 129 }));
  const bounds = [0, 1.86, 3.72, 5.81, 7.67, 9.53, 12];
  const names = ['Таксофон', 'Лифт', 'Вертушка', 'Диско-шар', 'Сцена', 'Крыша'];
  const ok = (r: ReturnType<Store['dispatch']>) => { if (!r.ok) throw new Error(r.error.message); };
  ok(store.dispatch({
    author: 'user',
    reason: 'аниматик',
    commands: names.map((name, i) => ({ type: 'add_shot', id: `s${i + 1}`, name, start: { s: bounds[i]! }, end: { s: bounds[i + 1]! } })),
  }));
  ok(store.dispatch({
    author: 'user',
    commands: [
      { type: 'add_layer', shot: 's3', layer: { id: 'txt3', type: 'text3d', name: 'Строка 3', source: 'lyric:w1' } },
      { type: 'add_layer', shot: 's4', layer: { id: 'fx1', type: 'emitter', name: 'Искры' } },
      { type: 'add_stack', target: FX1, item: { id: 'spawn1', type: 'spawnRate' } },
      { type: 'add_stack', target: FX1, item: { id: 'init1', type: 'init' } },
    ],
  }));
  return store;
}
