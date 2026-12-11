import { createProject } from '../src/core/defaults.js';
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

/** Проект из шести шотов как в студии Beggin': 12 с, 129 BPM. */
export function fixtureStore() {
  const store = new Store(createProject({ duration: 12, bpm: 129 }));
  const bounds = [0, 1.86, 3.72, 5.81, 7.67, 9.53, 12];
  const names = ['Таксофон', 'Лифт', 'Вертушка', 'Диско-шар', 'Сцена', 'Крыша'];
  const r = store.dispatch({
    author: 'user',
    reason: 'аниматик',
    commands: names.map((name, i) => ({ type: 'add_shot', id: `s${i + 1}`, name, start: bounds[i]!, end: bounds[i + 1]! })),
  });
  if (!r.ok) throw new Error(r.error.message);
  const r2 = store.dispatch({
    author: 'user',
    commands: [
      { type: 'add_layer', shot: 's3', layer: { id: 'txt3', type: 'text3d', name: 'Строка 3', source: 'lyric:w1' } },
      { type: 'add_layer', shot: 's4', layer: { id: 'fx1', type: 'particles', name: 'Искры' } },
    ],
  });
  if (!r2.ok) throw new Error(r2.error.message);
  return store;
}
