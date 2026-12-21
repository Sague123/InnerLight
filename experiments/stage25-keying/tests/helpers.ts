import { launchGpu, type GpuSession } from '../src/gpu-runner.js';
import { type Img } from '../src/image.js';
import { runPlanCpu } from '../src/cpu.js';
import type { PassDesc, PlanContext } from '../src/plan.js';
import { diffImages } from '../src/metrics.js';

/** Контекст тестов: кадр кодированный sRGB, straight, выход premultiplied (как ждёт цепочка эффектов). */
export const CTX: PlanContext = { srcLinear: false, premulIn: false, premulOut: true, scale: 1 };

let session: Promise<GpuSession | null> | null = null;
export const gpu = (): Promise<GpuSession | null> => (session ??= launchGpu());
export async function closeGpu() { if (session) { const s = await session; await s?.close(); session = null; } }

/** CPU и GLSL на одном плане: максимальное расхождение по всем каналам и по каждому промежуточному результату. */
export async function parity(plan: PassDesc[], inputs: Record<string, Img>) {
  const g = (await gpu())!;
  const ids = plan.map((p) => p.output);
  const keepCpu: Record<string, Img> = {};
  const cpu = runPlanCpu(plan, inputs, keepCpu);
  const res = await g.run(plan, inputs, ids);
  const perPass: Record<string, number> = {};
  for (const id of ids) if (res.kept[id] && keepCpu[id]) perPass[id] = diffImages(keepCpu[id]!, res.kept[id]!).max;
  return { cpu, gpu: res.out, diff: diffImages(cpu, res.out), perPass };
}
