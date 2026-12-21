import { launchGpu, type GpuSession } from '../src/gpu-runner.js';
import type { Img } from '../src/image.js';
import { runPlanCpu } from '../src/cpu.js';
import type { PassDesc } from '../src/plan.js';
import { diffImages } from '../src/metrics.js';
import { newImg } from '../src/image.js';

let session: Promise<GpuSession | null> | null = null;
export const gpu = (): Promise<GpuSession | null> => (session ??= launchGpu());
export async function closeGpu() { if (session) { const s = await session; await s?.close(); session = null; } }

/** CPU и GLSL на одном плане: расхождение результата и каждого промежуточного прохода; scale — размах значений для относительной оценки. */
export async function parity(plan: PassDesc[], inputs: Record<string, Img>, session?: GpuSession) {
  const g = session ?? (await gpu())!;
  const ids = plan.map((p) => p.output);
  const keepCpu: Record<string, Img> = {};
  const cpu = runPlanCpu(plan, inputs, keepCpu);
  const res = await g.run(plan, inputs, ids);
  const perPass: Record<string, number> = {};
  for (const id of ids) if (res.kept[id] && keepCpu[id]) perPass[id] = diffImages(keepCpu[id]!, res.kept[id]!, [0, 1, 2]).max;
  let peak = 0; for (let i = 0; i < cpu.data.length; i++) peak = Math.max(peak, Math.abs(cpu.data[i]!));
  return { cpu, gpu: res.out, diff: diffImages(cpu, res.out), perPass, peak };
}

/** Кадр с яркими пятнами (HDR до 40) на нечётном размере: проверяет фазу сжатия и границы. */
export function testFrame(w: number, h: number): Img {
  const src = newImg(w, h, [0, 0, 0, 1]);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const a = 40 * Math.exp(-((x - w * 0.35) ** 2 + (y - h * 0.4) ** 2) / (2 * 9)), b = 6 * (Math.abs(x - w * 0.7) < 1.2 ? 1 : 0) * (y > h * 0.2 && y < h * 0.8 ? 1 : 0);
    const al = 0.4 + 0.6 * (x / w);
    src.data.set([(a * 1 + b * 0.3) * al, (a * 0.7 + b) * al, (a * 0.4 + b * 0.6) * al, al], (y * w + x) * 4);
  }
  return src;
}
