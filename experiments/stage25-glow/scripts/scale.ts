import { launchGpu } from '../src/gpu-runner.js';
import { planDeepGlow, ctxOf, analyzePlan } from '../src/plan.js';
const g = (await launchGpu())!;
async function prof(W: number, H: number, quality: 'final' | 'preview' | 'draft' = 'final', params = {}) {
  const s = H / 1080, cx = Math.floor(W / 2), cy = Math.floor(H / 2);
  const rad = Math.max(1, Math.round(4 * s));
  const code = `const o = new Float32Array(w*h*4); for (let i = 0; i < w*h; i++) o[i*4+3] = 1; const cx = ${cx}, cy = ${cy}, rad = ${rad};
    for (let y = -rad; y <= rad; y++) for (let x = -rad; x <= rad; x++) if (x*x + y*y <= rad*rad) { const i = ((cy+y)*w + cx+x)*4; o[i]=o[i+1]=o[i+2]=40; } return o;`;
  const plan = planDeepGlow({ radius: 40, tail: 0.6, core: 0, threshold: 0.5, glowOnly: true, ...params }, ctxOf(W, H, quality));
  const rs = [0, 8, 16, 32, 64, 128, 256, 512];
  const r = await g.runLarge(plan.passes, { w: W, h: H, code }, { probes: rs.map((rr) => [cx + Math.round(rr * s), cy] as [number, number]) });
  const st = analyzePlan(plan.passes);
  // профиль по норм. радиусу (px@1080), значение × s² (плотность → энергия на px@1080²)
  return { vals: r.probes.map((p) => p[0]! * s * s), st, p: plan.pyramid.p, n: plan.pyramid.levels.length };
}
const ref = await prof(1920, 1080);
for (const [W, H, q] of [[1920, 1080, 'final'], [3840, 2160, 'final'], [1280, 720, 'final'], [960, 540, 'final'], [1920, 1080, 'preview'], [1920, 1080, 'draft'], [3840, 2160, 'preview']] as const) {
  const r = await prof(W, H, q);
  console.log(`${W}x${H} ${q} p=${r.p} N=${r.n}`, r.vals.map((v, i) => (v / ref.vals[i]!).toFixed(3)).join(' '), JSON.stringify(r.st));
}
await g.close();
