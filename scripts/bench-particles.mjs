// Замер CPU-симуляции частиц (ядро, без отрисовки): 10 000 и 50 000 живых частиц, один эмиттер и система из двух.
// Запуск: node scripts/bench-particles.mjs  — числа зависят от машины; GPU-отрисовка здесь не меряется.
import { build } from 'esbuild';
import os from 'node:os';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');
const entry = `
  export { createProject } from './src/core/defaults.ts';
  export { ParticleSim, DT } from './src/core/particles.ts';
  export { Store } from './src/core/store.ts';
  export { systemFrames, systemView } from './src/core/particle-system.ts';`;
const out = await build({ stdin: { contents: entry, resolveDir: root, loader: 'ts' }, bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'warning' });
const core = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`);
const { createProject, ParticleSim, Store, systemFrames, systemView } = core;

const LIFE = 2;
const modules = (rate) => [
  { type: 'spawnRate', params: { rate } }, { type: 'shape', params: { kind: 'sphere', size: [2, 2, 2] } },
  { type: 'init', params: { life: LIFE, lifeVar: 0, speed: 0.6 } }, { type: 'gravity', params: { strength: -0.5 } },
  { type: 'curl', params: { strength: 0.6 } }, { type: 'drag', params: { amount: 0.4 } },
  { type: 'overLife', params: { sizeEnd: 0.5 } }, { type: 'render' },
];
function project(n, emitters) {
  const s = new Store(createProject({ duration: 12, fps: 60 }));
  const per = n / emitters;
  const r = s.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 'a', name: 'A', start: { s: 0 }, end: { s: 12 }, camera: false },
    { type: 'add_particle_system', shot: 'a', system: { id: 'sys', name: 'bench' }, emitters: Array.from({ length: emitters }, (_, i) => ({ id: `e${i}`, name: `e${i}`, params: { prewarm: LIFE + 0.5, maxParticles: Math.ceil(per * 1.1) }, modules: modules(per / LIFE) })) },
  ] });
  if (!r.ok) throw new Error(r.error.message);
  return s.doc;
}
const ms = (f) => { const t = performance.now(); f(); return performance.now() - t; };
const stats = (xs) => { const s = [...xs].sort((a, b) => a - b); return { avg: s.reduce((a, b) => a + b, 0) / s.length, p95: s[Math.floor(s.length * 0.95)], max: s[s.length - 1] }; };

console.log(`CPU: ${os.cpus()[0]?.model ?? '?'} × ${os.cpus().length}, Node ${process.version}, ${process.platform}`);
for (const [n, emitters] of [[10000, 1], [50000, 1], [10000, 2], [50000, 2]]) {
  const doc = project(n, emitters);
  const v = systemView(doc, 'a', 'sys');
  const sim = new ParticleSim();
  // холодный старт: прогрев + первые секунды с нуля
  const cold = ms(() => systemFrames(sim, doc, v, 1));
  // проигрывание 60 к/с: каждый кадр — шаг симуляции и выдача кадра
  const play = [];
  let live = 0;
  for (let i = 61; i <= 240; i++) play.push(ms(() => { live = systemFrames(sim, doc, v, i / 60).reduce((a, x) => a + (x.frame?.count ?? 0), 0); }));
  // скраб: случайные моменты в уже просчитанном отрезке (снимки каждые 15 шагов)
  const scrub = [];
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 60; i++) { const t = 1 + rnd() * 3; scrub.push(ms(() => systemFrames(sim, doc, v, t))); }
  const p = stats(play), sc = stats(scrub);
  console.log(`${String(n).padStart(6)} частиц, эмиттеров ${emitters}: живых ≈ ${live}; холодный старт до 1 с ${cold.toFixed(0)} мс; проигрывание: ${p.avg.toFixed(2)} мс/кадр (p95 ${p.p95.toFixed(2)}, max ${p.max.toFixed(2)}); скраб: ${sc.avg.toFixed(2)} мс (p95 ${sc.p95.toFixed(2)})`);
}
