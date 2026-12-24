/**
 * «Анализ материала для монтажа»: типы отчёта. Всё здесь — JSON, читается без документа.
 *
 * Два разных времени, и они нигде не смешиваются:
 *   sourceTime          — секунды ИСХОДНОГО файла (кадр k видео — момент k / fps, строка k камеры — k / fps);
 *   parentTimelineTime  — секунды таймлайна клипа, с учётом обрезки, сдвига, скорости, ремапа и вложенности.
 */

export const REPORT_SCHEMA = 'innerlight.material-analysis/1';

export type CandidateKind =
  /** Вероятный игровой акцент — эвристика по звуку и/или картинке. Не утверждение, что это выстрел или фраг. */
  | 'probable-game-accent'
  /** Событие из метаданных, которые передал человек или инструмент записи. Тип события — как в метаданных. */
  | 'metadata-event'
  | 'camera-flick'
  | 'fov-change'
  /** Смена сцены: не игровой акцент, но полезна монтажёру (склейка уже в материале). */
  | 'scene-change'
  | 'music-kick'
  | 'music-bass'
  | 'music-snare'
  | 'music-hat'
  | 'music-section';

export type CandidateSource = 'audio-transient' | 'video-motion' | 'audio+video' | 'game-metadata' | 'camera-track' | 'stored-music-analysis';

export interface Candidate {
  /** Устойчивый id: один и тот же вход даёт те же id. */
  id: string;
  kind: CandidateKind;
  source: CandidateSource;
  /** id медиа (doc.media) или аудиоклипа (doc.audio) — у музыки. */
  sourceMediaId: string;
  sourceTime: number;
  /** Диапазон события в исходнике, [start, end]. */
  range: [number, number];
  /**
   * 0…1. Это ранжирующий вес эвристики, не измеренная вероятность. null — источник уверенности не даёт (сохранённый анализ музыки).
   */
  confidence: number | null;
  /** Сколько отдельных всплесков объединено (очередь) — только у звука. */
  count?: number;
  /** Тип из метаданных (например «kill») — как передан, не проверен. */
  eventType?: string;
  reasons: string[];
}

export type RefusalCode =
  | 'no_media' | 'no_audio' | 'no_video' | 'silence' | 'noise' | 'too_dense' | 'static_video' | 'too_long'
  | 'unknown_timebase' | 'bad_metadata' | 'no_camera_timing' | 'no_music_analysis' | 'ambiguous_music' | 'decode_failed';

/** Почему по этому входу ничего не выдано. Отказ одного входа не отменяет результаты других. */
export interface Refusal { code: RefusalCode; input: 'audio' | 'video' | 'metadata' | 'camera' | 'music'; message: string }

export type MappingRefusal =
  /** Кадр стоит (стоп-кадр, скорость 0, «держать последний»): моменту исходника соответствует целый отрезок таймлайна. */
  | 'freeze'
  /** Момент показывается несколько раз (цикл, ремап туда-обратно): какой имел в виду человек — неизвестно. */
  | 'multiple'
  /** Обрезан или не виден на этом экземпляре. */
  | 'not_on_timeline';

/** Где событие стоит на таймлайне: по одной записи на каждый экземпляр (слой или аудиоклип), где виден исходник. */
export interface Placement {
  /** 'шот/слой[/слой…]' — путь экземпляра, или id аудиоклипа. */
  instance: string;
  /** Шот верхнего уровня (его двигает и растягивает предложение) — у аудиоклипа null. */
  shot: string | null;
  parentTimelineTime: number;
  /** Диапазон события на таймлайне (начало раньше конца и при обратном ходе). */
  parentRange: [number, number];
  direction: 'forward' | 'reverse';
  /** |d(файл)/d(таймлайн)| в этой точке: 1 — без изменения скорости. */
  rate: number;
}

export interface MappedCandidate extends Candidate {
  placements: Placement[];
  /** Почему на экземпляре времени нет (или шире — почему его нет нигде). */
  unmapped: { instance: string; reason: MappingRefusal; detail: string }[];
}

export interface AnalysisReport {
  schema: typeof REPORT_SCHEMA;
  status: 'ok' | 'partial' | 'refused';
  candidates: MappedCandidate[];
  refusals: Refusal[];
  warnings: string[];
  /** Всегда true: отчёт ничего не меняет в документе. */
  readOnly: true;
}

export const round4 = (x: number) => Math.round(x * 10000) / 10000;
