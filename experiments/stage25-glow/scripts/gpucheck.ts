import { launchGpu } from '../src/gpu-runner.js';
import { planDeepGlow, ctxOf } from '../src/plan.js';
import { runPlanCpu } from '../src/cpu.js';
import { newImg } from '../src/image.js';
import { diffImages } from '../src/metrics.js';
const g = await launchGpu();
console.log(g?.info, g && await g.compileAll());
const w = 211, h = 123; // нечётные размеры нарочно
const src = newImg(w, h, [0, 0, 0, 1]);
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = Math.max(0, 4 * Math.exp(-(((x - 80) ** 2 + (y - 50) ** 2) / 60)) + 2 * (Math.abs(x - 150) < 1 ? 1 : 0)); src.data.set([v, v * 0.6, v * 0.3, 1], (y * w + x) * 4); }
const plan = planDeepGlow({ levels: 6, threshold: 0.5, core: 0.5 }, ctxOf(w, h)).passes;
const cpu = runPlanCpu(plan, { src });
const r = await g!.run(plan, { src });
console.log('passes', plan.length, 'diff', diffImages(cpu, r.out));
await g!.close();
