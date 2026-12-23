/**
 * Чем превью Distortion отличается от финала. Живой вьюпорт и пререндер строят эффекты в качестве `preview`
 * (антиалиасинг 1, до 4 октав шума), экспорт и «точный кадр» — в `final` (2–3 подвыборки, до 8 октав). Здесь — только
 * чистый расчёт по тем же планам, что исполняет FxChain, без GPU: интерфейс помечает кадр, где разница есть.
 */
import type { Frame, InstanceFrame, ShotFrame } from '../evaluate.js';
import { visibleShots } from '../evaluate.js';
import { DISTORTION_TYPES, SECOND_INPUT_TYPES, type ParamValues } from './params.js';
import { planEffect, type DistortPlan } from './plan.js';

const KINDS: ReadonlySet<string> = new Set<string>([...DISTORTION_TYPES, ...SECOND_INPUT_TYPES]);

export interface QualityGapItem { type: string; aa: [preview: number, final: number]; octaves?: [preview: number, final: number] }
export interface QualityGap { effects: number; items: QualityGapItem[] }

const sig = (p: DistortPlan) => JSON.stringify(p.passes.map((x) => x.uniforms));

/** Разница preview/final у одного эффекта; null — тождественный эффект или превью совпадает с финалом. */
export function previewGap(type: string, params: Record<string, unknown>, width: number, height: number): QualityGapItem | null {
  if (!KINDS.has(type)) return null;
  const ctx = (quality: 'preview' | 'final') => ({ width, height, quality, fps: 30 });
  const p = params as Partial<ParamValues>;
  const a = planEffect(type as never, p, ctx('preview')), b = planEffect(type as never, p, ctx('final'));
  if (a.identity || b.identity) return null;
  const oa = a.info.octaves, ob = b.info.octaves;
  if (a.aa === b.aa && oa === ob && sig(a).replace(/"uAA":\d+/g, '') === sig(b).replace(/"uAA":\d+/g, '')) return null;
  return { type, aa: [a.aa, b.aa], ...(oa !== undefined && ob !== undefined && oa !== ob ? { octaves: [oa, ob] as [number, number] } : {}) };
}

const instances = (shot: ShotFrame): InstanceFrame[] => [...shot.layers.flatMap((l) => l.stack), ...shot.post];

/** Распределение по видимым шотам кадра: сколько эффектов Distortion в превью считаются иначе, чем в экспорте. */
export function frameQualityGap(frame: Frame, width: number, height: number): QualityGap {
  const items: QualityGapItem[] = [];
  for (const shot of visibleShots(frame)) for (const fx of instances(shot)) { const g = previewGap(fx.type, fx.params, width, height); if (g) items.push(g); }
  return { effects: items.length, items };
}

/** Короткая подпись для значка во вьюпорте: что именно проще в превью. */
export function gapSummary(g: QualityGap): string {
  const aa = Math.max(...g.items.map((i) => i.aa[1])), oct = g.items.reduce((m, i) => (i.octaves ? Math.max(m, i.octaves[1]) : m), 0);
  const octPreview = g.items.reduce((m, i) => (i.octaves ? Math.max(m, i.octaves[0]) : m), 0);
  return [`сглаживание ×1 вместо ×${aa}`, oct ? `${octPreview} из ${oct} октав шума` : ''].filter(Boolean).join(', ');
}
