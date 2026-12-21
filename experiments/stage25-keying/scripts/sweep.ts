// Служебный: перебор параметров ChromaKey по метрикам сцены. node run.mjs sweep <green|blue> '<json [[имя, params],…]>'
import { makeScene, testBackgrounds } from '../src/scenes.js';
import { planKeyer, type PlanContext } from '../src/plan.js';
import { runPlanCpu } from '../src/cpu.js';
import { evaluateScene, elementStat, edgeBand, SOLID_ELEMENTS, HAIR_ELEMENTS } from '../src/metrics.js';
import type { ParamValues } from '../src/params.js';

const ctx: PlanContext = { srcLinear: false, premulIn: false, premulOut: true, scale: 0.5 };
const kind = (process.argv[2] ?? 'green') as 'green' | 'blue';
const sc = makeScene(kind, { w: 320, ...(process.env.NOISE ? { noise: Number(process.env.NOISE) } : {}), ...(process.env.SHADE ? { shadingStrength: Number(process.env.SHADE) } : {}) });
const bgs = testBackgrounds(sc.w, sc.h);
const f = (x: number, d = 3) => x.toFixed(d);
const grp = (out: ReturnType<typeof runPlanCpu>, names: string[]) => ['dark', 'light', 'orange'].map((b) => { const e = edgeBand(sc, out, bgs[b]!, names); return `${b[0]}${(e.mae * 255).toFixed(1)}/${(e.halo * 255).toFixed(1)}`; }).join(' ');

function run(label: string, p: Partial<ParamValues>) {
  const out = runPlanCpu(planKeyer('chromaKey', { keyColor: sc.screenHex, ...p }, ctx), { src: sc.plate });
  const m = evaluateScene(sc, out, bgs);
  const sb = edgeBand(sc, out, bgs.dark!, SOLID_ELEMENTS), hb = edgeBand(sc, out, bgs.dark!, HAIR_ELEMENTS);
  console.log(`${label.padEnd(16)} solid[αmae ${f(sb.alphaMae)} bias ${f(sb.alphaBias)}; mae/halo ${grp(out, SOLID_ELEMENTS)}] hair[αmae ${f(hb.alphaMae)} bias ${f(hb.alphaBias)}; ${grp(out, HAIR_ELEMENTS)}] leak ${f(m.bgLeak, 4)} loss ${f(m.coreLoss, 4)}`);
  if (process.env.EL) console.log('   ' + ['closeHueA', 'closeHueB', 'hairDark', 'hairBlond', 'hairMass', 'whiteLogo', 'blackBar', 'blackDot', 'thinLine', 'head'].map((n) => { const e = elementStat(sc, out, n, n.startsWith('hair') && n !== 'hairMass' || n === 'thinLine' ? 0.5 : 0.98, 1.001); return `${n}:${f(e.meanAlpha, 2)}/c${f(e.colorMae * 255, 1)}`; }).join(' '));
}
const variants: [string, Partial<ParamValues>][] = process.argv[3] ? JSON.parse(process.argv[3]) : [['defaults', {}]];
for (const [l, p] of variants) run(l, p);
