/**
 * Открытый take: камера и часы проходов по плану. То, что будущий аддон держит в памяти на время работы с прекомпом.
 */
import { readFile } from 'node:fs/promises';
import { CamTrack, parseCam } from '../../core/hlae/cam.js';
import { sampleTake, tauOfDisplayFrame, type StreamClock, type TakeRuntime, type TakeSample } from '../../core/hlae/clock.js';
import type { ImportPlan, SourceInfo, TakePlan } from '../../core/hlae/types.js';
import { sequenceFile } from './frames.js';

export interface OpenTake {
  plan: TakePlan;
  runtime: TakeRuntime;
  camera: CamTrack | null;
  source(id: string): SourceInfo;
  /** Выборка take в момент τ + пути файлов кадров. */
  sample(tau: number): OpenSample;
  /** Выборка на показанный кадр k ведущего прохода (то, что человек видит как «кадр k»). */
  sampleFrame(k: number): OpenSample;
}

export type OpenSample = TakeSample & { files: Record<string, string | null> };


export function findTake(plan: ImportPlan, take?: string): TakePlan {
  if (!plan.takes.length) throw new Error('В плане нет take');
  if (!take) { if (plan.takes.length > 1) throw new Error(`Несколько take — укажите --take (${plan.takes.map((t) => t.id).join(', ')})`); return plan.takes[0]!; }
  const t = plan.takes.find((x) => x.id === take || x.name === take);
  if (!t) throw new Error(`Нет take «${take}» (есть: ${plan.takes.map((x) => x.id).join(', ')})`);
  return t;
}

export async function openTake(t: TakePlan): Promise<OpenTake> {
  let camera: CamTrack | null = null;
  if (t.camera) {
    const cam = parseCam(await readFile(t.camera.path, 'utf8'), t.camera.source, { fovMode: t.camera.fovMode });
    camera = new CamTrack(cam, t.camera.aspect);
  }
  const byId = new Map(t.sources.map((s) => [s.id, s]));
  const streams: Record<string, StreamClock> = {};
  for (const p of t.passes) {
    const s = byId.get(p.source)!;
    if (!s.fps || !s.frameCount) continue;
    streams[p.id] = { fps: s.fps, frameCount: s.frameCount, start: p.start, missing: s.missing, firstNumber: s.kind === 'sequence' ? s.firstNumber : null };
  }
  // пропуски камеры держит CamTrack (и помечает held) — шкале камеры они не нужны
  const cameraClock: StreamClock | null = camera && t.camera ? { fps: t.camera.fps, frameCount: t.camera.frameCount, start: t.camera.start, missing: [] } : null;
  const sync = t.precomp.sync;
  const runtime: TakeRuntime = { display: sync.display && streams[sync.display] ? sync.display : null, phase: sync.phase, camera, cameraClock, streams };
  const sample = (tau: number): OpenSample => {
    const smp = sampleTake(runtime, tau);
    const files: Record<string, string | null> = {};
    for (const p of t.passes) {
      const ref = smp.passes[p.id];
      const s = byId.get(p.source)!;
      files[p.id] = !ref ? null : s.kind === 'sequence' ? sequenceFile(s, ref.fileNumber!) : `${s.path}#frame=${ref.index}`;
    }
    return { ...smp, files };
  };
  return {
    plan: t, runtime, camera, sample,
    source: (id) => { const s = byId.get(id) ?? byId.get(t.passes.find((p) => p.id === id)?.source ?? ''); if (!s) throw new Error(`нет источника ${id}`); return s; },
    sampleFrame: (k) => sample(tauOfDisplayFrame(runtime, k)),
  };
}
