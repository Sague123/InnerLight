/**
 * Точки привязки по открытому take: «кадр k» — показанный кадр ведущего прохода (то, что видит человек), камера и
 * глубина берутся для этого кадра так же, как в прекомпе (clock.ts: интервал показанного кадра + фаза).
 * Пропущенный кадр глубины или строка камеры не подменяются соседними — Depth Pick отказывается.
 */
import { depthPick, triangulate, type AnchorNull } from '../../core/hlae/anchor.js';
import type { DepthFrame } from '../../core/hlae/depth.js';
import { loadDepthFrame } from './frames.js';
import type { OpenTake } from './runtime.js';

export interface ResolvedFrame {
  /** Показанный кадр ведущего прохода. */
  displayFrame: number | null;
  /** Кадр камеры (строка .cam по её шкале) и держится ли поза с соседнего. */
  cameraFrame: number;
  cameraHeld: boolean;
  /** Кадр глубины, который соответствует показанному кадру, и показан ли вместо него соседний (пропуск). */
  depthFrame: number | null;
  depthHeld: boolean;
}

export interface DepthAnchorOptions {
  /** Показанный кадр ведущего прохода. */
  frame: number;
  px: number;
  py: number;
  /** Другие показанные кадры для проверки точки и кодировки глубины. */
  verify?: number[];
  /** Опорная точка того же места (обычно триангуляция). */
  reference?: AnchorNull | null;
  /** Человек подтвердил кодировку глубины. */
  confirmed?: boolean;
  name?: string;
}

function resolve(ot: OpenTake, k: number): { smp: ReturnType<OpenTake['sampleFrame']>; r: ResolvedFrame } {
  const smp = ot.sampleFrame(k);
  if (!smp.camera) throw new Error(`Кадр ${k}: нет камеры`);
  const d = ot.plan.depth[0];
  const dref = d ? smp.passes[d.pass] ?? null : null;
  return {
    smp,
    r: {
      displayFrame: smp.display?.index ?? null, cameraFrame: smp.camera.frame, cameraHeld: smp.camera.held,
      depthFrame: dref ? dref.heldFrom ?? dref.index : null, depthHeld: !!dref?.held,
    },
  };
}

export async function depthAnchor(ot: OpenTake, o: DepthAnchorOptions): Promise<{ anchor: AnchorNull; resolved: ResolvedFrame }> {
  const t = ot.plan;
  const d = t.depth[0];
  if (!d) throw new Error('В take нет прохода глубины');
  if (!t.camera) throw new Error('Для точки привязки нужна камера (.cam)');
  const src = ot.source(d.pass);
  const { smp, r } = resolve(ot, o.frame);
  const dref = smp.passes[d.pass]!;
  // показанный (существующий) кадр глубины читаем всегда — при пропуске depthPick всё равно откажет по depthRef
  const depth: DepthFrame = await loadDepthFrame(src, dref.index, d.encoding);
  const verify = [];
  for (const f of o.verify ?? []) {
    const v = resolve(ot, f);
    if (v.r.cameraHeld || v.r.depthHeld) continue; // проверка по чужому кадру ничего не доказывает
    verify.push({ frame: f, camera: v.smp.camera!.camera, depth: await loadDepthFrame(src, v.smp.passes[d.pass]!.index, d.encoding) });
  }
  const ref = o.reference && o.reference.label !== 'rejected' && o.reference.source.every(Number.isFinite)
    ? { point: o.reference.source, uncertainty: o.reference.uncertainty / t.camera.world.metersPerUnit } : undefined;
  const anchor = depthPick({
    name: o.name, frame: o.frame, camera: smp.camera!.camera, px: o.px, py: o.py, depth, encoding: d.encoding,
    viewport: { w: t.precomp.w, h: t.precomp.h }, world: t.camera.world, verify,
    depthRef: { index: dref.index, held: dref.held, heldFrom: dref.heldFrom }, cameraHeld: smp.camera!.held,
    confirmed: o.confirmed, reference: ref,
  });
  return { anchor, resolved: r };
}

/** Триангуляция по отметкам на показанных кадрах: k — кадр ведущего прохода. */
export function pickAnchor(ot: OpenTake, picks: { frame: number; px: number; py: number }[], name?: string): { anchor: AnchorNull; resolved: ResolvedFrame[] } {
  const t = ot.plan;
  if (!t.camera) throw new Error('Для точки привязки нужна камера (.cam)');
  const resolved: ResolvedFrame[] = [];
  const views = picks.map((p) => {
    const { smp, r } = resolve(ot, p.frame);
    if (r.cameraHeld) throw new Error(`Кадр ${p.frame}: строки камеры нет в .cam (держится соседняя поза) — выберите другой кадр`);
    resolved.push(r);
    return { ...p, camera: smp.camera!.camera };
  });
  return { anchor: triangulate({ name, viewport: { w: t.precomp.w, h: t.precomp.h }, world: t.camera.world, views }), resolved };
}
