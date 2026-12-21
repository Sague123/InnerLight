import { makeScene, testBackgrounds, type SceneKind } from '../src/scenes.js';
import { planKeyer } from '../src/plan.js';
import { runPlanCpu } from '../src/cpu.js';
import { evaluateScene, elementStat, edgeBand, SOLID_ELEMENTS, HAIR_ELEMENTS } from '../src/metrics.js';
import { KEYING_PRESETS } from '../src/params.js';
const CTX = { srcLinear: false, premulIn: false, premulOut: true, scale: 1 };
const W = 320;
const t0 = Date.now();
for (const kind of ['green', 'blue', 'black', 'white'] as SceneKind[]) {
  const sc = makeScene(kind, { w: W, seed: 1 });
  const bgs = testBackgrounds(sc.w, sc.h);
  const pre = kind === 'green' ? 'green-screen' : kind === 'blue' ? 'blue-screen' : kind === 'black' ? 'remove-black' : 'remove-white';
  const names = kind === 'green' || kind === 'blue' ? [pre, 'hair-detail', 'clean-edges'] : [pre];
  for (const n of names) {
    const pr = KEYING_PRESETS.find((p) => p.id === n)!;
    const params = n === 'clean-edges' || n === 'hair-detail' ? { keyColor: sc.screenHex, ...pr.params } : pr.params;
    const out = runPlanCpu(planKeyer(pr.type, params, { ...CTX, scale: sc.w / 640 }), { src: sc.plate });
    const m = evaluateScene(sc, out, bgs);
    console.log(`\n== ${kind} / ${n}`);
    console.log('leak', m.bgLeak.toFixed(4), 'loss', m.coreLoss.toFixed(4), 'colMae', (m.coreColorMae * 255).toFixed(2), 'softErr', m.softAlphaErr.toFixed(3), 'alphaErr', JSON.stringify(m.alphaErr, (k, v) => typeof v === 'number' ? +v.toFixed(4) : v));
    for (const [b, c] of Object.entries(m.composite)) console.log(' ', b, 'edgeMae', (c.edgeMae * 255).toFixed(2), 'halo', (c.edgeHalo * 255).toFixed(2), 'all', (c.allMae * 255).toFixed(2), 'core', (c.coreMae * 255).toFixed(2));
    for (const e of sc.names.filter((x, i, a) => x && a.indexOf(x) === i)) {
      const s = elementStat(sc, out, e);
      console.log('  el', e.padEnd(10), 'px', s.pixels, 'meanA', s.meanAlpha.toFixed(3), 'minA', s.minAlpha.toFixed(3), 'recall', s.recall.toFixed(3), 'col', (s.colorMae * 255).toFixed(1));
    }
    for (const [b, bg] of Object.entries(bgs)) { const e = edgeBand(sc, out, bg, SOLID_ELEMENTS); const hh = edgeBand(sc, out, bg, HAIR_ELEMENTS); console.log('  band', b, 'solid mae', (e.mae * 255).toFixed(1), 'halo', (e.halo * 255).toFixed(1), 'aMae', e.alphaMae.toFixed(3), '| hair mae', (hh.mae * 255).toFixed(1), 'halo', (hh.halo * 255).toFixed(1), 'aMae', hh.alphaMae.toFixed(3), 'bias', hh.alphaBias.toFixed(3)); }
  }
}
console.log('\nsec', (Date.now() - t0) / 1000);
