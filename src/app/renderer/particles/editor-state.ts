/**
 * Particle Editor — чистая логика панели (без DOM и three): что открыто, что выбрано, часы превью, линейка.
 * Состояние вида (выбор, отрезок, игра) живёт в панели, а не в документе: кадр от него не зависит.
 */
import { PARTICLE_STAGES, type ParticleStage } from '../../../core/registry.js';
import type { LayerT, ProjectDoc } from '../../../core/schema.js';
import { modulesByStage, systemView, type SystemView } from '../../../core/particle-system.js';
import { resolveTime, timeContext } from '../../../core/time.js';

export const isParticleLayer = (type: string | undefined) => type === 'emitter' || type === 'particleSystem';

/** Что сейчас выбрано в редакторе: система, эмиттер (его свойства) или модуль эмиттера. */
export type EditorPick = { kind: 'system' } | { kind: 'emitter'; emitter: string } | { kind: 'module'; emitter: string; module: string };

/**
 * Какую систему показывать: выделенный слой частиц (панель идёт за выделением, как инспектор),
 * иначе — открытый последним (openParticles). null — открыть нечего.
 */
export function editorTarget(doc: ProjectDoc, selected: { shot: string; id: string } | null, opened: { shot: string; layer: string } | null): SystemView | null {
  if (selected) {
    const v = systemView(doc, selected.shot, selected.id);
    if (v) return v;
  }
  return opened ? systemView(doc, opened.shot, opened.layer) : null;
}

/** Выбор после правки документа: если выбранного больше нет — ближайшее разумное (эмиттер → первый эмиттер → система). */
export function normalizePick(v: SystemView, pick: EditorPick | null): EditorPick {
  const first = v.emitters[0];
  const fallback: EditorPick = first ? { kind: 'emitter', emitter: first.id } : { kind: 'system' };
  if (!pick) return fallback;
  if (pick.kind === 'system') return v.system ? pick : fallback;
  const em = v.emitters.find((e) => e.id === pick.emitter);
  if (!em) return fallback;
  if (pick.kind === 'module' && !em.stack.some((i) => i.id === pick.module)) return { kind: 'emitter', emitter: em.id };
  return pick;
}

export const emitterOfPick = (v: SystemView, pick: EditorPick): LayerT | undefined => (pick.kind === 'system' ? undefined : v.emitters.find((e) => e.id === pick.emitter));

/** Стадии эмиттера для списка модулей: в порядке Spawn → Initialize → Update → Render, с местом каждого модуля в стеке. */
export function stageRows(em: LayerT): { stage: ParticleStage; items: { id: string; type: string; enabled: boolean; index: number; of: number }[] }[] {
  const by = modulesByStage(em.stack);
  return PARTICLE_STAGES.map((stage) => ({ stage, items: by[stage].map((it, index) => ({ id: it.id, type: it.type, enabled: it.enabled, index, of: by[stage].length })) }));
}

/* ───────────── Время превью ───────────── */

export interface Span { a: number; b: number }

/** Границы шота в секундах клипа. */
export function shotSpan(doc: ProjectDoc, shotId: string): Span | null {
  const shot = doc.shots.find((s) => s.id === shotId);
  if (!shot) return null;
  const tc = timeContext(doc);
  return { a: resolveTime(tc, shot.start), b: resolveTime(tc, shot.end) };
}

/** Отрезок превью внутри шота: пустой или вне шота — весь шот; не короче двух кадров. */
export function clampRange(range: Span | null, shot: Span, fps: number): Span {
  const min = 2 / Math.max(1, fps);
  if (!range) return shot;
  let a = Math.max(shot.a, Math.min(range.a, shot.b - min));
  let b = Math.min(shot.b, Math.max(range.b, a + min));
  if (b - a < min - 1e-9) { a = shot.a; b = shot.b; }
  return { a, b };
}

/**
 * Время превью при игре: от `from` прошло `elapsed` секунд, по кругу внутри отрезка (как плеер крутит вход/выход).
 * Конец отрезка не показывается — после последнего кадра снова начало.
 */
export function loopTime(range: Span, from: number, elapsed: number): number {
  const len = range.b - range.a;
  if (!(len > 0)) return range.a;
  const start = from >= range.a && from < range.b ? from : range.a;
  return range.a + ((start - range.a + elapsed) % len);
}

/** Кадр по сетке клипа (превью и экспорт показывают моменты кадров, а не произвольное время). */
export const snapFrame = (t: number, fps: number) => Math.round(t * fps) / fps;

/** Окно эмиттера на линейке (секунды клипа): от начала до конца или до конца шота; цикл отмечается. */
export function emitterBar(em: LayerT, shot: Span): { a: number; b: number; loop: boolean; cycle: number } {
  const num = (k: string, d: number) => { const v = em.params[k]?.value; return typeof v === 'number' && Number.isFinite(v) ? v : d; };
  const start = Math.max(0, num('start', 0)), dur = Math.max(0, num('duration', 0)), loop = em.params.loop?.value === true;
  const a = Math.min(shot.b, shot.a + start);
  const b = loop || dur <= 0 ? shot.b : Math.min(shot.b, a + dur);
  return { a, b, loop: loop && dur > 0, cycle: dur };
}

/** Доля 0…1 → время на линейке шота и обратно. */
export const toX = (t: number, s: Span) => (s.b > s.a ? (t - s.a) / (s.b - s.a) : 0);
export const fromX = (x: number, s: Span) => s.a + Math.max(0, Math.min(1, x)) * (s.b - s.a);

/** Деления линейки: шаг из ряда 0.1 / 0.25 / 0.5 / 1 / 2 / 5 / 10 / 30 с, чтобы подписи стояли не теснее minPx. */
export function rulerTicks(shot: Span, widthPx: number, minPx = 64): number[] {
  const len = shot.b - shot.a;
  if (!(len > 0) || !(widthPx > 0)) return [];
  const step = [0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60].find((s) => (s / len) * widthPx >= minPx) ?? 60;
  const out: number[] = [];
  for (let i = 0; i * step <= len + 1e-9 && out.length < 500; i++) out.push(shot.a + i * step);
  return out;
}
