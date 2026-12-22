/**
 * Временной Motion Blur как ЛОКАЛЬНЫЙ эффект слоя: чистый расчёт моментов и весов выборок для кадра t.
 * Рендерер (`FrameRenderer`) для каждой выборки собирает сцену на момент t_k = `evaluate(doc, t_k)`, поэтому ускорение/замедление,
 * ремап, реверс и стоп-кадр (шота и слоя) учитываются самой оценкой документа — отдельной коррекции времени нет.
 * Накопление последовательное (аккумулятор + текущая выборка), память не зависит от числа выборок.
 */
import { normalizeParams, type ParamValues } from './params.js';
import { chooseSamples, shutterSamples, type Profile } from './shutter.js';

export interface TemporalTapsContext {
  fps: number;
  /** Длительность проекта: выборки за краями прижимаются, как в экспорте (`[0, duration]`). */
  duration: number;
  /** final — все выборки; preview — половина (не меньше 3); draft — четверть. */
  quality: 'final' | 'preview' | 'draft';
  /** Глобальное размытие экспорта (`mb > 1`) уже усредняет подкадры: локальный эффект ничего не размывает (иначе — двойное размытие). */
  globalShutter?: boolean;
}

export interface TemporalTaps {
  /** Эффект ничего не меняет (нет движения затвора, одна выборка, интенсивность 0 или глобальный затвор) — рендерить кадр как есть. */
  identity: boolean;
  /** Моменты выборок (время трека, секунды). Если интенсивность < 1, последним идёт чёткий кадр в момент t. */
  times: number[];
  /** Веса выборок (Σ = 1). */
  weights: number[];
}

const IDENTITY: TemporalTaps = { identity: true, times: [], weights: [] };

export function temporalTaps(params: Partial<ParamValues>, ctx: TemporalTapsContext, t: number): TemporalTaps {
  const p = normalizeParams('motionBlur', params);
  if (ctx.globalShutter) return IDENTITY;
  const intensity = p.intensity as number;
  if (intensity <= 0 || (p.shutterAngle as number) <= 0) return IDENTITY;
  const n = chooseSamples(p.samples as number, ctx.quality);
  if (n <= 1) return IDENTITY;
  const s = shutterSamples(t, ctx.fps, { angle: p.shutterAngle as number, phase: p.shutterPhase as number, samples: n, profile: p.profile as Profile }, { clamp: [0, ctx.duration] });
  if (s.times.length <= 1) return IDENTITY;
  const times = [...s.times], weights = s.weights.map((w) => w * intensity);
  if (intensity < 1) { times.push(t); weights.push(1 - intensity); }
  return { identity: false, times, weights };
}
