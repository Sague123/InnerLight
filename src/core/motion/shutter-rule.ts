/**
 * Правило конфликта затворов при экспорте. «Глобальный» затвор (Motion blur в окне экспорта, mb > 1) усредняет подкадры всей сцены;
 * «локальный» — эффект Motion Blur на слое. Вместе они размыли бы движение дважды, а молча отключать один из них нельзя,
 * поэтому при конфликте выбор обязателен: `rule` = 'global' (локальный Motion Blur не применяется) или 'local' (глобальный выключается).
 */
import type { ProjectDoc } from '../schema.js';

export type ShutterRule = 'global' | 'local';

/** Включённые слои с эффектом `motionBlur` (шоты и композиции): путь `шот/слой` для сообщений. */
export function localMotionBlurLayers(doc: ProjectDoc): string[] {
  const out: string[] = [];
  const scan = (owner: string, layers: ProjectDoc['shots'][number]['layers']) => {
    for (const l of layers) if (l.enabled && l.stack.some((i) => i.enabled && i.type === 'motionBlur')) out.push(`${owner}/${l.name || l.id}`);
  };
  for (const s of doc.shots) scan(s.name || s.id, s.layers);
  for (const c of doc.compositions) scan(c.name || c.id, c.layers);
  return out;
}

export interface ShutterResolution {
  /** Подкадров глобального затвора, которые реально будут использованы. */
  mb: number;
  /** Рендерер должен пропускать локальный Motion Blur (глобальный затвор действует). */
  localOff: boolean;
  /** Есть конфликт: и локальные эффекты в проекте, и глобальный затвор в запросе. */
  conflict: boolean;
  /** Конфликт не разрешён: экспорт не начинается, пока человек не выберет. */
  error: string | null;
  layers: string[];
}

export function resolveShutter(doc: ProjectDoc, mb: number, rule: ShutterRule | undefined): ShutterResolution {
  const layers = localMotionBlurLayers(doc);
  const wantGlobal = mb > 1;
  if (!layers.length || !wantGlobal) return { mb, localOff: false, conflict: false, error: null, layers };
  if (rule === 'global') return { mb, localOff: true, conflict: true, error: null, layers };
  if (rule === 'local') return { mb: 1, localOff: false, conflict: true, error: null, layers };
  return { mb, localOff: false, conflict: true, layers,
    error: `Конфликт затворов: в проекте есть локальный Motion Blur (${layers.slice(0, 3).join(', ')}${layers.length > 3 ? '…' : ''}), а в экспорте включён глобальный затвор (${mb} подкадров). Выберите, какой использовать: «global» — глобальный (локальный не применяется) или «local» — локальный (глобальный выключается).` };
}
