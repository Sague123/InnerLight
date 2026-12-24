/**
 * Сбор кандидатов: метаданные игры, трек камеры HLAE, звук и картинка → один список во времени исходника.
 *
 * Формат событий (`innerlight.game-events/1`) задаёт только нашу точку входа: разбора демо-файлов здесь нет.
 * Шкала времени объявляется явно. Всё, что нельзя перевести в секунды исходника без догадки, — отказ.
 */
import { z } from 'zod';
import type { CamFile } from '../../hlae/cam.js';
import type { MotionEvent } from './motion.js';
import type { Transient } from './audio-transients.js';
import { round4, type Candidate, type Refusal } from './types.js';

export const GAME_EVENTS_SCHEMA = 'innerlight.game-events/1';

export const GameEvents = z
  .object({
    schema: z.literal(GAME_EVENTS_SCHEMA),
    /** id медиа, в чьём времени даны события. */
    mediaId: z.string().min(1),
    /** 'source-seconds' — секунды от начала этого файла; 'source-frames' — номер кадра (нужен fps). Игровые тики — не годятся. */
    timebase: z.string().min(1),
    fps: z.number().positive().max(1000).optional(),
    /** Прибавляется к каждому времени, с (если запись метаданных началась не с первым кадром). */
    offsetSec: z.number().min(-3600).max(3600).optional(),
    events: z.array(z.object({ time: z.number().finite(), type: z.string().min(1).max(64), duration: z.number().min(0).max(60).optional() }).strict()).max(5000),
  })
  .strict();
export type GameEventsInput = z.infer<typeof GameEvents>;

type Draft = Omit<Candidate, 'id'>;

export function metadataCandidates(input: unknown, mediaId: string, duration: number | null): { candidates: Draft[]; refusal: Refusal | null; warnings: string[] } {
  const no = (code: Refusal['code'], message: string) => ({ candidates: [], refusal: { code, input: 'metadata' as const, message }, warnings: [] });
  const r = GameEvents.safeParse(input);
  if (!r.success) return no('bad_metadata', `метаданные не разобраны: ${r.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  const m = r.data;
  if (m.mediaId !== mediaId) return no('bad_metadata', `метаданные относятся к медиа «${m.mediaId}», а не «${mediaId}»`);
  if (m.timebase !== 'source-seconds' && m.timebase !== 'source-frames') return no('unknown_timebase', `шкала «${m.timebase}» не привязана к файлу — переведи в source-seconds или source-frames`);
  if (m.timebase === 'source-frames' && !m.fps) return no('unknown_timebase', 'для source-frames нужен fps');
  const out: Draft[] = [], warnings: string[] = [];
  let outside = 0;
  for (const e of m.events) {
    const t = (m.timebase === 'source-frames' ? e.time / m.fps! : e.time) + (m.offsetSec ?? 0);
    if (t < 0 || (duration !== null && t >= duration)) { outside++; continue; }
    out.push({
      kind: 'metadata-event', source: 'game-metadata', sourceMediaId: mediaId, sourceTime: round4(t), range: [round4(t), round4(t + (e.duration ?? 0))],
      confidence: 0.95, eventType: e.type, reasons: [`метаданные: событие «${e.type}» (${m.timebase}${m.offsetSec ? `, сдвиг ${m.offsetSec} с` : ''})`],
    });
  }
  if (outside) warnings.push(`метаданные: ${outside} событий вне файла отброшены — проверь offsetSec`);
  return { candidates: out, refusal: null, warnings };
}

/** Рывки камеры и смена FOV по разобранному `.cam` (parseCam). Время — k / fps строки трека, в шкале самого трека. */
export function cameraCandidates(cam: CamFile, mediaId: string): { candidates: Draft[]; refusal: Refusal | null } {
  const t = cam.timing;
  if (!t || !(t.fps > 0) || cam.time.length < 3) return { candidates: [], refusal: { code: 'no_camera_timing', input: 'camera', message: 'в треке камеры нет надёжной шкалы времени' } };
  const n = cam.time.length;
  const at = (i: number) => t.frame[i]! / t.fps;
  const delta = (a: number, b: number) => ((((b - a) % 360) + 540) % 360) - 180;
  const speed = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    const dt = at(i) - at(i - 1);
    if (dt > 0) speed[i] = Math.hypot(delta(cam.yaw[i - 1]!, cam.yaw[i]!), delta(cam.pitch[i - 1]!, cam.pitch[i]!)) / dt;
  }
  const out: Draft[] = [];
  const push = (kind: 'camera-flick' | 'fov-change', a: number, b: number, confidence: number, reason: string) => out.push({
    kind, source: 'camera-track', sourceMediaId: mediaId, sourceTime: round4(at(a)), range: [round4(at(a)), round4(at(b))], confidence, reasons: [reason],
  });
  // рывок: быстрее 250°/с и заметно длиннее 8° суммарно
  for (let i = 1; i < n; i++) {
    if (speed[i]! < 250) continue;
    let end = i, angle = 0, top = 0;
    while (end < n && speed[end]! >= 250) { angle += speed[end]! * (at(end) - at(end - 1)); top = Math.max(top, speed[end]!); end++; }
    if (angle >= 8) push('camera-flick', i - 1, end - 1, 0.5, `камера HLAE: рывок ${angle.toFixed(0)}° (до ${top.toFixed(0)}°/с)`);
    i = end;
  }
  // FOV: изменение на 5° и больше за 100 мс (прицел)
  for (let i = 1; i < n; i++) {
    if (Math.abs(cam.fov[i]! - cam.fov[i - 1]!) < 0.5) continue;
    let end = i;
    while (end + 1 < n && at(end + 1) - at(i) <= 0.1 && Math.abs(cam.fov[end + 1]! - cam.fov[end]!) >= 0.01) end++;
    const d = cam.fov[end]! - cam.fov[i - 1]!;
    if (Math.abs(d) >= 5) push('fov-change', i - 1, end, 0.6, `камера HLAE: FOV ${d < 0 ? 'сузился' : 'расширился'} на ${Math.abs(d).toFixed(0)}°`);
    i = end;
  }
  return { candidates: out.sort((a, b) => a.sourceTime - b.sourceTime), refusal: null };
}

const FUSE = 0.08;

/**
 * Свести звук, картинку и метаданные одного файла. Совпавшие по времени звук и картинка — один кандидат (время — звука,
 * оно точнее кадра). Эвристика рядом с событием метаданных не дублирует его, а добавляет причину.
 */
export function fuseCandidates(mediaId: string, transients: readonly Transient[], motion: readonly MotionEvent[], metadata: readonly Draft[]): Draft[] {
  const out: Draft[] = metadata.map((m) => ({ ...m, reasons: [...m.reasons] }));
  const usedMotion = new Set<number>();
  const cuts = motion.filter((m) => m.type === 'scene-change');
  const absorb = (d: Draft) => {
    const meta = out.find((m) => m.source === 'game-metadata' && d.sourceTime >= m.range[0] - FUSE && d.sourceTime <= m.range[1] + FUSE);
    if (!meta) return false;
    meta.reasons.push(...d.reasons.map((r) => `рядом: ${r}`));
    return true;
  };
  for (const a of transients) {
    const reasons = [`звук: всплеск +${a.riseDb} дБ над фоном (пик ${a.peakDb} дБFS)${a.count > 1 ? `, очередь из ${a.count}` : ''}`];
    let source: Candidate['source'] = 'audio-transient', confidence = a.confidence, end = a.range[1];
    const i = motion.findIndex((m, k) => !usedMotion.has(k) && m.type !== 'scene-change' && Math.abs(m.time - a.time) <= FUSE);
    if (i >= 0) {
      const m = motion[i]!;
      usedMotion.add(i);
      source = 'audio+video';
      confidence = Math.min(0.8, Math.round((a.confidence + m.confidence * 0.5) * 100) / 100);
      end = Math.max(end, m.range[1]);
      reasons.push(`картинка: ${m.type === 'flash' ? 'вспышка' : 'всплеск движения'} в ${m.time.toFixed(3)} с`);
    } else if (cuts.some((c) => Math.abs(c.time - a.time) <= FUSE)) {
      confidence = Math.min(confidence, 0.25);
      reasons.push('совпадает со сменой сцены — возможно, это звук склейки, а не игры');
    }
    const d: Draft = { kind: 'probable-game-accent', source, sourceMediaId: mediaId, sourceTime: a.time, range: [a.time, end], confidence, count: a.count, reasons };
    if (!absorb(d)) out.push(d);
  }
  motion.forEach((m, k) => {
    if (usedMotion.has(k)) return;
    const d: Draft = m.type === 'scene-change'
      ? { kind: 'scene-change', source: 'video-motion', sourceMediaId: mediaId, sourceTime: m.time, range: m.range, confidence: m.confidence, reasons: ['картинка: смена сцены'] }
      : {
        kind: 'probable-game-accent', source: 'video-motion', sourceMediaId: mediaId, sourceTime: m.time, range: m.range, confidence: Math.min(0.35, m.confidence),
        reasons: [`картинка: ${m.type === 'flash' ? 'вспышка' : 'всплеск движения'} без звукового всплеска`],
      };
    if (m.type === 'scene-change' || !absorb(d)) out.push(d);
  });
  return out.sort((a, b) => a.sourceTime - b.sourceTime || a.kind.localeCompare(b.kind));
}
