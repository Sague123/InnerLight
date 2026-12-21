import { launchGpu } from '../src/gpu-runner.js';
import { planDeepGlow, ctxOf } from '../src/plan.js';
import { newImg } from '../src/image.js';
const g = (await launchGpu())!;
const W = 1920, H = 1080, cx = 960, cy = 540;
const src = newImg(W, H, [0, 0, 0, 1]);
for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) if (x * x + y * y <= 9) src.data.set([40, 40, 40, 1], ((cy + y) * W + cx + x) * 4);
for (const params of [{ radius: 20, tail: 0 }, { radius: 20, tail: 0.5 }, { radius: 20, tail: 1 }, { radius: 80, tail: 0.5 }, { radius: 150, tail: 1 }]) {
  const r = await g.run(planDeepGlow({ ...params, core: 0, threshold: 0.5, glowOnly: true, levels: 8 }, ctxOf(W, H)).passes, { src });
  const prof = (rad: number) => r.out.data[(cy * W + cx + Math.round(rad)) * 4]!;
  const rs = [0, 1, 2, 3, 4, 6, 8, 11, 16, 23, 32, 45, 64, 90, 128, 181, 256, 362, 512, 700];
  console.log(JSON.stringify(params), rs.map((x) => `${x}:${prof(x).toExponential(2)}`).join(' '));
}
await g.close();
