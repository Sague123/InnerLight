/** Калибровка σ уровней: импульс в центре → отклик одного уровня после подъёма → второй момент. Печатает LEVEL_SIGMA_P1. */
import { Builder, buildPyramid, buildAccumulate, ctxOf } from '../src/plan.js';
import { runPlanCpu } from '../src/cpu.js';
import { newImg } from '../src/image.js';

const S = Number(process.argv[2] ?? 2048);
const src = newImg(S, S, [0, 0, 0, 1]);
const cx = S / 2, cy = S / 2;
src.data.set([1, 1, 1, 1], (cy * S + cx) * 4);
const sig: number[] = [];
for (let j = 0; j < 8; j++) {
  const b = new Builder();
  const pyr = buildPyramid(b, 'src', ctxOf(S, S), 0, 0, 8);
  const colors = pyr.levels.map((_, k): [number, number, number] => (k === j ? [1, 1, 1] : [0, 0, 0]));
  const acc = buildAccumulate(b, pyr, colors);
  b.add('gComposite', [S, S], { tex: 'src', acc }, 'out', { uAccInv: [1 / pyr.levels[0]!.w, 1 / pyr.levels[0]!.h], uCoreW: [0, 0, 0], uM0: [1, 0, 0], uM1: [0, 1, 0], uM2: [0, 0, 1], uThr: 0, uKnee: 0, uMode: 0, uAlphaMode: 0, uGlowOnly: 1 });
  const out = runPlanCpu(b.passes, { src });
  let m0 = 0, m2 = 0;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { const v = out.data[(y * S + x) * 4]!; m0 += v; m2 += v * ((x - cx) ** 2 + (y - cy) ** 2); }
  sig.push(Math.sqrt(m2 / m0 / 2));
  console.log('level', j, 'energy', m0.toFixed(4), 'sigma', sig[j]!.toFixed(2));
}
console.log(JSON.stringify(sig.map((x) => +x.toFixed(2))));
