import { planLightStreaks, ctxOf } from '../src/plan.js';
import { runPlanCpu } from '../src/cpu.js';
import { newImg } from '../src/image.js';
const W = 1920, H = 1080, cx = 960, cy = 540;
const src = newImg(W, H, [0, 0, 0, 1]);
for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) if (x * x + y * y <= 17) src.data.set([40, 40, 40, 1], ((cy + y) * W + cx + x) * 4);
for (const f of [0, 0.5, 1]) for (const len of [150, 600]) {
  const pl = planLightStreaks({ glowOnly: true, threshold: 0.5, intensity: 1, length: len, falloff: f, width: 6 }, ctxOf(W, H));
  const o = runPlanCpu(pl.passes, { src });
  const v = (r: number) => o.data[(cy * W + cx + r) * 4]!;
  const rs: number[] = []; for (let r = 8; r < len * 1.3; r *= Math.pow(2, 0.25)) rs.push(Math.round(r));
  console.log(`f=${f} len=${len} K=${pl.shape.strides.length}`);
  console.log(rs.map((r) => `${r}:${v(r).toExponential(1)}`).join(' '));
  console.log('slopes', rs.slice(1).map((r, i) => (Math.log(v(rs[i]!) / v(r)) / Math.log(r / rs[i]!)).toFixed(2)).join(' '));
  let worst = 0, at = 0; for (let r = 12; r < len * 0.9; r++) { const d = Math.abs(Math.log(v(r) / v(r + 1))); if (d > worst) { worst = d; at = r; } }
  console.log('max |Δln|/px', worst.toFixed(3), 'at', at);
}
