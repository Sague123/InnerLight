/**
 * Система частиц: модель «система → эмиттеры → модули по стадиям» поверх обычных слоёв документа.
 *
 * Система — слой типа 'particleSystem' (общее преобразование, включение). Эмиттер — слой 'emitter' с parent = id системы;
 * порядок эмиттеров = порядок их слоёв в шоте. Старый одиночный эмиттер (без системы) — та же модель из одного эмиттера:
 * формат документа не меняется, миграция не нужна.
 *
 * Модули эмиттера — элементы его стека. Стадия модуля задана в реестре (spec.stage): spawn → init → update → render.
 * Внутри стадии порядок — порядок стека. Команды частиц (particle-commands.ts) держат стек сгруппированным по стадиям.
 *
 * Здесь — только чистые данные и схемы команд, без импорта commands.ts (чтобы не было цикла при загрузке).
 */
import { z } from 'zod';
import { getSpec, PARTICLE_STAGES, type ParticleStage } from './registry.js';
import { Id, Value, type InstanceT, type LayerT, type ProjectDoc, type ShotT } from './schema.js';
import type { ParticleFrame, ParticleSim, TextPoints } from './particles.js';

export const SYSTEM_TYPE = 'particleSystem';
export const EMITTER_TYPE = 'emitter';

export const STAGE_LABEL: Record<ParticleStage, string> = { spawn: 'Spawn · рождение', init: 'Initialize · какими родятся', update: 'Update · каждый шаг', render: 'Render · отрисовка' };

/** Стадия модуля частиц по реестру; null — не модуль (эффект слоя) или неизвестный тип. */
export function stageOf(type: string): ParticleStage | null {
  const s = getSpec('module', type);
  return s?.stage ?? null;
}
const rank = (type: string) => { const s = stageOf(type); return s ? PARTICLE_STAGES.indexOf(s) : -1; };

/** Модули стека по стадиям (в порядке стека). Эффекты слоя сюда не входят. */
export function modulesByStage(stack: readonly InstanceT[]): Record<ParticleStage, InstanceT[]> {
  const out = { spawn: [], init: [], update: [], render: [] } as Record<ParticleStage, InstanceT[]>;
  for (const it of stack) { const s = stageOf(it.type); if (s) out[s].push(it); }
  return out;
}

/** Куда в стеке вставить модуль типа type, чтобы он стал index-м в своей стадии (по умолчанию — последним). */
export function stageInsertIndex(stack: readonly InstanceT[], type: string, index?: number): number {
  const r = rank(type);
  if (r < 0) return stack.length;
  const same = stack.map((it, i) => [it, i] as const).filter(([it]) => rank(it.type) === r);
  if (index !== undefined && index < same.length) return same[Math.max(0, index)]![1];
  if (same.length) return same[same.length - 1]![1] + 1;
  // стадии ещё нет: перед первым модулем более поздней стадии, иначе после последнего модуля более ранней
  const later = stack.findIndex((it) => rank(it.type) > r);
  if (later >= 0) return later;
  let last = -1;
  stack.forEach((it, i) => { if (rank(it.type) >= 0) last = i; });
  return last + 1;
}

/** Стабильная сортировка модулей по стадиям (эффекты остаются после модулей в своём порядке). */
export function sortByStage<T extends { type: string }>(items: readonly T[]): T[] {
  const r = (t: string) => { const x = rank(t); return x < 0 ? PARTICLE_STAGES.length : x; };
  return items.map((it, i) => [it, i] as const).sort((a, b) => r(a[0].type) - r(b[0].type) || a[1] - b[1]).map(([it]) => it);
}

/** Стек сгруппирован по стадиям (модули не перемешаны между стадиями). */
export function stageOrdered(stack: readonly InstanceT[]): boolean {
  let prev = -1;
  for (const it of stack) {
    const r = rank(it.type);
    if (r < 0) continue;
    if (r < prev) return false;
    prev = r;
  }
  return true;
}

export const isSystem = (l: LayerT | undefined): boolean => l?.type === SYSTEM_TYPE;
export const isEmitter = (l: LayerT | undefined): boolean => l?.type === EMITTER_TYPE;

/** Эмиттеры системы в порядке слоёв шота. */
export function emittersOf(shot: Pick<ShotT, 'layers'>, systemId: string): LayerT[] {
  return shot.layers.filter((l) => l.type === EMITTER_TYPE && l.parent === systemId);
}

/**
 * Что редактирует Particle Editor для выбранного слоя: система и её эмиттеры, или одиночный эмиттер
 * (старый проект — система из одного эмиттера без слоя системы). null — слой не про частицы.
 */
export interface SystemView { shot: ShotT; system: LayerT | null; emitters: LayerT[] }
export function systemView(doc: ProjectDoc, shotId: string, layerId: string): SystemView | null {
  const shot = doc.shots.find((s) => s.id === shotId);
  const layer = shot?.layers.find((l) => l.id === layerId);
  if (!shot || !layer) return null;
  if (isSystem(layer)) return { shot, system: layer, emitters: emittersOf(shot, layer.id) };
  if (!isEmitter(layer)) return null;
  const parent = layer.parent ? shot.layers.find((l) => l.id === layer.parent) : undefined;
  if (parent && isSystem(parent)) return { shot, system: parent, emitters: emittersOf(shot, parent.id) };
  return { shot, system: null, emitters: [layer] };
}

/** Слои, которые составляют систему (сама система и все её эмиттеры) — для изолированного превью. */
export function systemLayerIds(v: SystemView): Set<string> {
  return new Set([...(v.system ? [v.system.id] : []), ...v.emitters.map((e) => e.id)]);
}

/**
 * Кадры всех эмиттеров системы в момент t (выключенные эмиттеры и эмиттеры выключенной системы — без кадра).
 * Тот же ParticleSim, что у рендера: используется в тестах, замерах и счётчике частиц.
 */
export function systemFrames(sim: ParticleSim, doc: ProjectDoc, v: SystemView, t: number, textPoints?: TextPoints): { emitter: string; frame: ParticleFrame | null }[] {
  return v.emitters.map((e) => ({ emitter: e.id, frame: e.enabled && (!v.system || v.system.enabled) ? sim.frame(doc, v.shot.id, e.id, t, textPoints) : null }));
}

/* ───────────── Схемы команд частиц (компиляция — в particle-commands.ts) ───────────── */

const Values = z.record(z.string(), Value);
const EmitterPath = z.string().regex(/^(?:shots|compositions)\/[^/]+\/layers\/[^/]+$/, 'target: путь эмиттера shots/<шот>/layers/<эмиттер> или compositions/<id>/layers/<эмиттер>');
export const NewModule = z.object({ id: Id.optional(), type: z.string().min(1), enabled: z.boolean().optional(), params: Values.optional() }).strict();
export const NewEmitter = z.object({
  id: Id.optional(), name: z.string().max(200), enabled: z.boolean().optional(), params: Values.optional(),
  /** Модули; порядок внутри стадии сохраняется, сами стадии выстраиваются spawn → init → update → render. */
  modules: z.array(NewModule).max(64).optional(),
}).strict();
export type NewModuleT = z.infer<typeof NewModule>;
export type NewEmitterT = z.infer<typeof NewEmitter>;

/** Место системы — shot или comp (ровно одно): те же команды работают в шоте и в композиции. */
export const PARTICLE_COMMAND_SCHEMAS = [
  /** Система частиц с эмиттерами — одной командой (одна запись истории). index — место слоя системы в шоте. */
  z.object({ type: z.literal('add_particle_system'), shot: Id.optional(), comp: Id.optional(), index: z.number().int().min(0).optional(), system: z.object({ id: Id.optional(), name: z.string().max(200), params: Values.optional() }).strict(), emitters: z.array(NewEmitter).max(32) }).strict(),
  /** Копия системы со всеми эмиттерами, модулями и анимацией — сразу под исходной. */
  z.object({ type: z.literal('duplicate_particle_system'), shot: Id.optional(), comp: Id.optional(), system: Id, id: Id.optional() }).strict(),
  /** Удалить систему вместе с её эмиттерами. */
  z.object({ type: z.literal('remove_particle_system'), shot: Id.optional(), comp: Id.optional(), system: Id }).strict(),
  /** Новый эмиттер в системе; index — место среди эмиттеров системы (по умолчанию последним). */
  z.object({ type: z.literal('add_emitter'), shot: Id.optional(), comp: Id.optional(), system: Id, index: z.number().int().min(0).optional(), emitter: NewEmitter }).strict(),
  /** Копия эмиттера (параметры с ключами, поведениями и выражениями, модули) — сразу после исходного. */
  z.object({ type: z.literal('duplicate_emitter'), shot: Id.optional(), comp: Id.optional(), emitter: Id, id: Id.optional() }).strict(),
  /** Переставить эмиттер среди эмиттеров его системы. Удалить — remove_layer, выключить — set_layer. */
  z.object({ type: z.literal('move_emitter'), shot: Id.optional(), comp: Id.optional(), emitter: Id, index: z.number().int().min(0) }).strict(),
  /** Модуль — в конец своей стадии (или на место index внутри стадии). Выключить — set_stack, удалить — remove_stack. */
  z.object({ type: z.literal('add_module'), target: EmitterPath, index: z.number().int().min(0).optional(), module: NewModule }).strict(),
  z.object({ type: z.literal('duplicate_module'), target: EmitterPath, item: Id }).strict(),
  /** Переставить модуль внутри его стадии: index — место среди модулей той же стадии. */
  z.object({ type: z.literal('move_module'), target: EmitterPath, item: Id, index: z.number().int().min(0) }).strict(),
] as const;

export const PARTICLE_COMMAND_TYPES: ReadonlySet<string> = new Set(PARTICLE_COMMAND_SCHEMAS.map((s) => s.shape.type.value));
export type ParticleCommandT = z.infer<(typeof PARTICLE_COMMAND_SCHEMAS)[number]>;

/* ───────────── Готовые системы (из работающих модулей) ───────────── */

export interface SystemPreset { id: string; name: string; system: { name: string; params?: Record<string, z.infer<typeof Value>> }; emitters: NewEmitterT[] }

/**
 * Вертикальный срез P0: искры (вспышка в начале каждого цикла, скорость, гравитация, аддитивные точки)
 * и пыль (поток, сопротивление, размер и прозрачность по жизни). Работает без анализа звука.
 */
export const SPARKS_AND_DUST: SystemPreset = {
  id: 'sparksDust', name: 'Искры и пыль',
  system: { name: 'Искры и пыль' },
  emitters: [
    {
      name: 'Искры', params: { loop: true, duration: 1.2, maxParticles: 4000, seed: 1 },
      modules: [
        { type: 'spawnBurst', params: { on: 'start', count: 220 } },
        { type: 'shape', params: { kind: 'sphere', size: [0.3, 0.3, 0.3] } },
        { type: 'init', params: { life: 1.1, lifeVar: 0.35, speed: 3.4, speedVar: 0.45, direction: [0, 1, 0], spread: 55, size: 0.035, sizeVar: 0.5, color: '#FFB36B' } },
        { type: 'gravity', params: { strength: -4.5 } },
        { type: 'overLife', params: { sizeEnd: 0.4, fadeIn: 0, fadeOut: 0.5, colorEnd: '#FF4D2E', colorShift: 0.75 } },
        { type: 'render', params: { mode: 'sprite', blend: 'add', softness: 0.35 } },
      ],
    },
    {
      name: 'Пыль', params: { prewarm: 3, maxParticles: 6000, seed: 2 },
      modules: [
        { type: 'spawnRate', params: { rate: 140 } },
        { type: 'shape', params: { kind: 'box', size: [7, 3.5, 3] } },
        { type: 'init', params: { life: 3.5, lifeVar: 0.4, speed: 0.6, speedVar: 0.6, spread: 180, size: 0.03, sizeVar: 0.6, color: '#C9D6FF' } },
        { type: 'drag', params: { amount: 1.6 } },
        { type: 'overLife', params: { sizeEnd: 2.2, fadeIn: 0.35, fadeOut: 0.45 } },
        { type: 'render', params: { mode: 'sprite', blend: 'add', softness: 0.85 } },
      ],
    },
  ],
};

export const SYSTEM_PRESETS: readonly SystemPreset[] = [SPARKS_AND_DUST];

/** Команда: поставить готовую систему в шот или в композицию (одна запись истории). */
export function systemPresetCommand(place: string | { shot: string } | { comp: string }, p: SystemPreset, o: { id?: string; index?: number } = {}) {
  return { type: 'add_particle_system' as const, ...(typeof place === 'string' ? { shot: place } : place), ...(o.index !== undefined ? { index: o.index } : {}), system: { ...(o.id ? { id: o.id } : {}), ...p.system }, emitters: structuredClone(p.emitters) };
}
