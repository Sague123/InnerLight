import { z } from 'zod';
import { makeInstance, makeLayer, makeParam, makeShot } from './defaults.js';
import { getAt, type Patch, type Path } from './patch.js';
import { checkExpr } from './expr.js';
import { remapReferences } from './second-input.js';
import { evalContext, evaluateParam, shotSceneTime, timeWarp, onTrackClock } from './evaluate.js';
import { getSpec, isAnimatable, MEDIA_SPACES, stackKind, TIME_MODES, type NodeKind, type ParamSpec } from './registry.js';
import { remapToSpeed, speedToRemap, type PlainKey } from './timewarp.js';
import {
  Analysis, CamTrackInfo, DepthInfo, Ease, Handle, nestedIds, NumList, Id, MacroDrive, MarkerTime, NoteStatus, SequenceInfo, SourceTiming, TimeRef, Value,
  type AuthorT, type BehaviorT, type InstanceT, type KeyT, type LayerT, type LocalAudioT, type LocalCompositionT, type ParamT, type ProjectDoc, type ShotT, type TimeRefT,
} from './schema.js';
import { resolveTime, shiftTime, timeContext } from './time.js';
import { PARTICLE_COMMAND_SCHEMAS } from './particle-system.js';
import { compileParticle, isParticleCommand } from './particle-commands.js';
import { compilePrecompose, convertShot, isPrecompose } from './precompose.js';
import { FONT_COMMAND_SCHEMAS, isFontCommand } from './text/fonts.js';
import { compileFont } from './text/font-commands.js';

/* ───────────── Ошибки ───────────── */

export type ErrorCode = 'invalid' | 'not_found' | 'locked' | 'no_task' | 'not_granted' | 'conflict' | 'empty';

export class CommandError extends Error {
  constructor(readonly code: ErrorCode, message: string, public index?: number) {
    super(message);
    this.name = 'CommandError';
  }
}

/* ───────────── Схемы команд ───────────── */

/** Что можно положить в композицию; свет, камера и окружение — только в 3D. */
export const LOCAL_LAYER_TYPES = ['text2d', 'text3d', 'light', 'camera', 'environment', 'null', 'emitter', 'media', 'solid', 'shape', 'comp', 'lightArcs'] as const;
const ONLY_3D: ReadonlySet<string> = new Set(['light', 'camera', 'environment', 'null', 'emitter']);

/** Путь к параметру слоя, элемента стека слоя или поста шота. */
const ParamTarget = z.string().regex(
  /^(?:shots\/[^/]+\/((layers\/[^/]+(\/stack\/[^/]+)?|post\/[^/]+)\/)?params\/[^/]+|compositions\/[^/]+\/(layers\/[^/]+(\/stack\/[^/]+)?|post\/[^/]+)\/params\/[^/]+)$/,
  'target: путь к параметру (shots/<шот>/layers/<слой>[/stack/<элемент>]/params/<имя>, shots/<шот>/post/<элемент>/params/<имя> или shots/<шот>/params/<имя>)',
);
/** Владелец стека: слой (shots/<шот>/layers/<слой>) или пост шота (shots/<шот>); то же у композиции (compositions/<id>…). */
const StackTarget = z.string().regex(/^(?:shots|compositions)\/[^/]+(\/layers\/[^/]+)?$/, 'target: шот или композиция (пост) или их слой');
/** Начало id ключей и поведений, которые поставил пресет текста: по нему они отличаются от поставленных человеком. */
export const PRESET_KEY = 'tpk';
const Values = z.record(z.string(), Value);
/** Ручки ключа: не указаны — остаются прежние, null — убрать. */
const NewKey = z.object({
  id: Id.optional(), time: TimeRef, v: Value, ease: Ease.optional(),
  in: Handle.nullable().optional(), out: Handle.nullable().optional(), broken: z.boolean().nullable().optional(),
  sIn: z.array(z.number()).max(4).nullable().optional(), sOut: z.array(z.number()).max(4).nullable().optional(),
}).strict();
type NewKeyT = z.infer<typeof NewKey>;
/** Ключ из NewKey поверх прежнего (если был). */
function mergeKey(id: string, k: NewKeyT, prev: KeyT | undefined): KeyT {
  const key: KeyT = { id, time: k.time, v: k.v, ease: k.ease ?? prev?.ease ?? 'ease' };
  for (const f of ['in', 'out', 'broken', 'sIn', 'sOut'] as const) {
    const val = k[f] === undefined ? prev?.[f] : k[f];
    if (val !== null && val !== undefined) (key as Record<string, unknown>)[f] = val;
  }
  return key;
}
const NewTransition = z.object({ type: z.string().min(1), dur: z.number().positive(), params: Values.optional() }).strict();
const Color = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const Command = z.discriminatedUnion('type', [
  // клип
  z.object({ type: z.literal('set_comp'), duration: z.number().positive().max(3600).optional(), fps: z.number().positive().max(240).optional(), w: z.number().int().min(16).max(8192).optional(), h: z.number().int().min(16).max(8192).optional() }).strict(),
  z.object({ type: z.literal('set_local_comp'), comp: Id, duration: z.number().positive().max(3600).optional(), fps: z.number().positive().max(240).optional(), w: z.number().int().min(16).max(8192).optional(), h: z.number().int().min(16).max(8192).optional() }).strict(),
  z.object({ type: z.literal('set_local_layer_range'), comp: Id, layer: Id, start: z.number().min(0), end: z.number().positive() }).strict(),
  z.object({ type: z.literal('move_local_layer'), comp: Id, layer: Id, delta: z.number() }).strict(),
  z.object({ type: z.literal('add_local_layer'), comp: Id, layer: z.object({ id: Id.optional(), type: z.enum(LOCAL_LAYER_TYPES), name: z.string().max(200), params: Values.optional(), parent: Id.nullable().optional(), source: z.string().max(500).nullable().optional(), start: z.number().min(0).optional(), end: z.number().positive().optional(), origin: z.number().min(-3600).max(3600).optional() }).strict(), index: z.number().int().min(0).optional() }).strict(),
  /** space: scene — плоскостью в 3D-сцене в исходном размере (по умолчанию — вписать в кадр); sound — вместе со звуком видео, связанным со слоем. */
  z.object({ type: z.literal('add_local_media'), comp: Id, media: Id, start: z.number().min(0), space: z.enum(MEDIA_SPACES).optional(), sound: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('remove_local_layer'), comp: Id, layer: Id }).strict(),
  z.object({ type: z.literal('move_local_layer_order'), comp: Id, layer: Id, index: z.number().int().min(0) }).strict(),
  /** origin — сдвиг источника: момент композиции, в который идёт нулевая секунда файла (у записи — время take кадра 0 потока). */
  z.object({ type: z.literal('set_local_layer'), comp: Id, layer: Id, name: z.string().max(200).optional(), enabled: z.boolean().optional(), parent: Id.nullable().optional(), source: z.string().max(500).nullable().optional(), origin: z.number().min(-3600).max(3600).optional() }).strict(),
  /** Синхронизация записи: ведущий слой (его показанный кадр задаёт кадр остальных потоков) и фаза; null — выключить. */
  z.object({ type: z.literal('set_comp_sync'), comp: Id, sync: z.object({ display: Id.nullable(), phase: z.enum(['start', 'center', 'end']), phaseSource: z.enum(['default', 'user']).optional() }).strict().nullable() }).strict(),
  z.object({ type: z.literal('duplicate_local_layer'), comp: Id, layer: Id }).strict(),
  /** Отрезок вход/выход (плеер крутит его, экспорт может взять только его); null — убрать. */
  z.object({ type: z.literal('set_range'), range: z.object({ in: TimeRef, out: TimeRef }).strict().nullable() }).strict(),
  /** Настройки проекта: новые файлы ссылкой или копией в media/, формат экспорта по умолчанию. */
  z.object({ type: z.literal('set_settings'), media: z.enum(['link', 'copy']).optional(), exportFormat: z.enum(['mp4', 'prores', 'png']).optional() }).strict(),
  // шоты
  /** track — видеодорожка (по умолчанию V1, нижняя); без дорожек в проекте создаётся V1. */
  z.object({ type: z.literal('add_shot'), id: Id.optional(), name: z.string().max(200), start: TimeRef, end: TimeRef, track: Id.optional(), camera: z.boolean().optional(), comp: Id.optional() }).strict(),
  /**
   * «Создать прекомпозицию» (проверки и перенос — в precompose.ts): слои шота (shot + layers), слои композиции (comp + layers)
   * или клипы монтажа (shots + audio). id — id новой композиции, item — id слоя или шота-экземпляра.
   * audioDur — длина файлов у клипов «до конца файла», с.
   */
  z.object({
    type: z.literal('precompose'), id: Id.optional(), item: Id.optional(), name: z.string().min(1).max(200).optional(),
    shot: Id.optional(), comp: Id.optional(), layers: z.array(Id).min(1).max(500).optional(),
    shots: z.array(Id).min(1).max(500).optional(), audio: z.array(Id).max(500).optional(), audioDur: z.record(z.string(), z.number().positive()).optional(),
  }).strict(),
  /** Пустая композиция (3D — сразу с камерой; camera: false — без неё, когда камеру приносит импорт). Её ставят на монтаж через add_shot {comp} или слоем «Композиция». */
  z.object({ type: z.literal('add_composition'), id: Id.optional(), name: z.string().min(1).max(200), kind: z.enum(['2d', '3d']), w: z.number().int().min(16).max(8192).optional(), h: z.number().int().min(16).max(8192).optional(), fps: z.number().positive().max(240).optional(), duration: z.number().positive().max(3600).optional(), background: z.string().max(100).optional(), camera: z.boolean().optional() }).strict(),
  /** Удалить композицию, на которую никто не ссылается. */
  z.object({ type: z.literal('remove_composition'), comp: Id }).strict(),
  /** Звук внутри композиции: offset — где во времени композиции стоит начало файла, link — слой «Медиа» с тем же файлом. */
  z.object({ type: z.literal('add_local_audio'), comp: Id, clip: z.object({ id: Id.optional(), name: z.string().max(200), file: z.string().min(1).max(4096), role: z.enum(['music', 'sfx', 'voice']).optional(), offset: z.number(), in: z.number().min(0).optional(), dur: z.number().positive().nullable().optional(), gain: z.number().min(0).max(4).optional(), link: Id.nullable().optional() }).strict() }).strict(),
  z.object({ type: z.literal('set_local_audio'), comp: Id, clip: Id, name: z.string().max(200).optional(), offset: z.number().optional(), file: z.string().min(1).max(4096).optional(), gain: z.number().min(0).max(4).optional(), muted: z.boolean().optional(), fadeIn: z.number().min(0).optional(), fadeOut: z.number().min(0).optional() }).strict(),
  z.object({ type: z.literal('remove_local_audio'), comp: Id, clip: Id }).strict(),
  z.object({ type: z.literal('extract_composition'), shot: Id, id: Id.optional(), kind: z.enum(['2d', '3d']) }).strict(),
  z.object({ type: z.literal('remove_shot'), shot: Id }).strict(),
  z.object({ type: z.literal('split_shot'), shot: Id, at: z.number().positive(), newId: Id.optional() }).strict(),
  /** Передвинуть шот целиком: новые начало и конец; withKeys (по умолчанию да) — ключи и заданные моменты внутри шота едут вместе с ним. */
  z.object({ type: z.literal('move_shot'), shot: Id, start: TimeRef, end: TimeRef, track: Id.optional(), withKeys: z.boolean().optional(), withLinked: z.boolean().optional() }).strict(),
  /**
   * Края шота. keepMedia (по умолчанию да) — как подрезка в монтажке: видео и GIF слоёв «Медиа» и связанный звук
   * остаются на своих местах во времени (меняется только, какая часть файла видна).
   */
  z.object({ type: z.literal('set_shot'), shot: Id, name: z.string().max(200).optional(), start: TimeRef.optional(), end: TimeRef.optional(), track: Id.optional(), keepMedia: z.boolean().optional() }).strict(),
  /**
   * Растянуть шот скоростью (Rate Stretch): новые края, а сцена целиком (ключи, камера, видео, звук видео) укладывается в них —
   * скорость шота умножается, ключи скорости и ремапа переезжают. Первый и последний кадр остаются теми же.
   */
  z.object({ type: z.literal('stretch_shot'), shot: Id, start: z.number().min(0).optional(), end: z.number().positive().optional() }).strict(),
  // видеодорожки V1, V2… (порядок снизу вверх: верхняя рисуется поверх)
  z.object({ type: z.literal('add_video_track'), index: z.number().int().min(0).optional(), track: z.object({ id: Id.optional(), name: z.string().max(200).optional() }).strict().optional() }).strict(),
  /** hidden — не рисуется в превью и экспорте; locked — шоты дорожки нельзя менять. */
  z.object({ type: z.literal('set_video_track'), track: Id, name: z.string().max(200).optional(), hidden: z.boolean().optional(), locked: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('move_video_track'), track: Id, index: z.number().int().min(0) }).strict(),
  /** Удалить дорожку; с шотами — только withShots: true (шоты удаляются вместе с ней). */
  z.object({ type: z.literal('remove_video_track'), track: Id, withShots: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('set_transition'), shot: Id, transition: NewTransition.nullable() }).strict(),
  // слои
  z.object({
    type: z.literal('add_layer'), shot: Id, index: z.number().int().min(0).optional(),
    layer: z.object({ id: Id.optional(), type: z.string().min(1), name: z.string().max(200), parent: Id.nullable().optional(), source: z.string().max(500).nullable().optional(), params: Values.optional() }).strict(),
  }).strict(),
  z.object({ type: z.literal('remove_layer'), shot: Id, layer: Id }).strict(),
  z.object({ type: z.literal('set_layer'), shot: Id, layer: Id, name: z.string().max(200).optional(), enabled: z.boolean().optional(), parent: Id.nullable().optional(), source: z.string().max(500).nullable().optional() }).strict(),
  z.object({ type: z.literal('move_layer'), shot: Id, layer: Id, index: z.number().int().min(0) }).strict(),
  // стек: эффекты, модули частиц, аниматоры текста, пост шота
  z.object({ type: z.literal('add_stack'), target: StackTarget, index: z.number().int().min(0).optional(), /** preset — элемент ставит пресет текста: '<пресет>/<часть>' (text/presets.ts). */ item: z.object({ id: Id.optional(), type: z.string().min(1), params: Values.optional(), preset: z.string().min(1).max(120).optional() }).strict() }).strict(),
  z.object({ type: z.literal('remove_stack'), target: StackTarget, item: Id }).strict(),
  z.object({ type: z.literal('move_stack'), target: StackTarget, item: Id, index: z.number().int().min(0) }).strict(),
  z.object({ type: z.literal('set_stack'), target: StackTarget, item: Id, enabled: z.boolean() }).strict(),
  // параметры, ключи, поведения
  z.object({ type: z.literal('set_param'), target: ParamTarget, value: Value }).strict(),
  z.object({ type: z.literal('set_expr'), target: ParamTarget, expr: z.string().max(2000).nullable() }).strict(),
  /** Сбросить параметр к значению по умолчанию: убрать значение, ключи, поведения и выражение. */
  z.object({ type: z.literal('reset_param'), target: ParamTarget }).strict(),
  z.object({ type: z.literal('set_key'), target: ParamTarget, key: NewKey }).strict(),
  z.object({ type: z.literal('move_key'), target: ParamTarget, key: Id, time: TimeRef }).strict(),
  z.object({ type: z.literal('delete_key'), target: ParamTarget, key: Id }).strict(),
  z.object({ type: z.literal('set_keys'), target: ParamTarget, keys: z.array(NewKey).max(2000) }).strict(),
  /**
   * «Время» шота (target: shots/<шот>) или медиа (shots/<шот>/layers/<слой>): режим скорость ↔ ремап.
   * Кривая нового режима пересчитывается из старой (прямые отрезки — точно, плавные — приближением), картинка во времени та же.
   */
  z.object({ type: z.literal('set_time_mode'), target: z.string().regex(/^(?:shots\/[^/]+(\/layers\/[^/]+)?|compositions\/[^/]+\/layers\/[^/]+)$/), mode: z.enum(TIME_MODES) }).strict(),
  z.object({ type: z.literal('add_behavior'), target: ParamTarget, behavior: z.object({ id: Id.optional(), type: z.string().min(1), params: Values.optional() }).strict() }).strict(),
  z.object({ type: z.literal('set_behavior'), target: ParamTarget, behavior: Id, enabled: z.boolean().optional(), params: Values.optional() }).strict(),
  z.object({ type: z.literal('remove_behavior'), target: ParamTarget, behavior: Id }).strict(),
  // звук и сетка
  /** Аудиодорожка A1, A2…: index — место в списке (по умолчанию в конец). */
  z.object({ type: z.literal('add_audio_track'), index: z.number().int().min(0).optional(), track: z.object({ id: Id.optional(), name: z.string().max(200).optional() }).strict().optional() }).strict(),
  z.object({ type: z.literal('set_audio_track'), track: Id, name: z.string().max(200).optional(), gain: z.number().min(0).max(4).optional(), muted: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('move_audio_track'), track: Id, index: z.number().int().min(0) }).strict(),
  /** Удалить дорожку; с клипами — только withClips: true (клипы удаляются вместе с ней). */
  z.object({ type: z.literal('remove_audio_track'), track: Id, withClips: z.boolean().optional() }).strict(),
  /** Аудиоклип; без track — на новую дорожку в конце. offset — где на таймлайне начало файла; in/dur — звучащее окно файла. */
  z.object({
    type: z.literal('add_audio'),
    clip: z.object({
      id: Id.optional(), track: Id.optional(), name: z.string().max(200), file: z.string().nullable(), role: z.enum(['music', 'sfx', 'voice']),
      offset: z.number().optional(), in: z.number().min(0).optional(), dur: z.number().positive().nullable().optional(), gain: z.number().min(0).max(4).optional(),
      /** Звук видео: id шота, с которым клип двигается. */
      link: Id.nullable().optional(),
    }).strict(),
  }).strict(),
  z.object({
    type: z.literal('set_audio'), clip: Id, track: Id.optional(), name: z.string().max(200).optional(), file: z.string().nullable().optional(), role: z.enum(['music', 'sfx', 'voice']).optional(),
    offset: z.number().optional(), in: z.number().min(0).optional(), dur: z.number().positive().nullable().optional(), gain: z.number().min(0).max(4).optional(), muted: z.boolean().optional(),
    fadeIn: z.number().min(0).optional(), fadeOut: z.number().min(0).optional(), link: Id.nullable().optional(),
  }).strict(),
  /** Файл медиа (фото, GIF, видео) — добавляет только человек (импорт); Claude берёт уже добавленные. */
  z.object({ type: z.literal('add_audio_asset'), asset: z.object({ name: z.string().max(200), file: z.string().min(1).max(4096) }).strict() }).strict(),
  z.object({
    type: z.literal('add_media'),
    media: z.object({
      id: Id.optional(), name: z.string().max(200), file: z.string().min(1).max(4096), kind: z.enum(['image', 'gif', 'video', 'sequence', 'camtrack']),
      w: z.number().int().positive(), h: z.number().int().positive(), dur: z.number().positive().nullable(), fps: z.number().positive().max(1000).nullable(),
      alpha: z.boolean(), audio: z.boolean(),
      seq: SequenceInfo.optional(), cam: CamTrackInfo.optional(), depth: DepthInfo.optional(), timing: SourceTiming.optional(),
    }).strict(),
  }).strict(),
  /**
   * Исправить источник записи: FPS потока (тогда fpsSource 'user', длительность — по числу кадров) и кодировку глубины,
   * подтверждённую человеком (mode/scale → источник 'user'). Только человек: это знание о записи, а не правка сцены.
   */
  z.object({
    type: z.literal('set_media_source'), media: Id, fps: z.number().positive().max(1000).optional(),
    depthMode: z.enum(['radial', 'planar']).optional(), depthScale: z.number().positive().optional(),
  }).strict(),
  /** Переименовать или указать файл заново («Найти файл…», «Собрать файлы»). */
  z.object({ type: z.literal('set_media'), media: Id, name: z.string().max(200).optional(), file: z.string().min(1).max(4096).optional() }).strict(),
  /** Удалить файл из проекта; если на него ссылаются слои — только withLayers: true (слои удаляются). */
  z.object({ type: z.literal('remove_media'), media: Id, withLayers: z.boolean().optional() }).strict(),
  // браузер проекта: папки и вложение шотов (только ссылки; файлы и кадр не трогаются)
  z.object({ type: z.literal('add_folder'), id: Id.optional(), name: z.string().min(1).max(200), tab: z.enum(['media', 'shots', 'all']).optional(), parent: Id.nullable().optional() }).strict(),
  /** Цвет значка папки (#rrggbb); null — сбросить. */
  z.object({ type: z.literal('set_folder_color'), folder: Id, color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable() }).strict(),
  z.object({ type: z.literal('rename_folder'), folder: Id, name: z.string().min(1).max(200) }).strict(),
  /** Папка уходит, а её содержимое и подпапки поднимаются на уровень выше. */
  z.object({ type: z.literal('remove_folder'), folder: Id }).strict(),
  z.object({ type: z.literal('move_folder'), folder: Id, parent: Id.nullable() }).strict(),
  /** items — ссылки `media:<id>`, `audio:<файл>`, `shot:<id>`; folder null — на корень вкладки. */
  z.object({ type: z.literal('move_to_folder'), items: z.array(z.string().min(1).max(4100)).min(1).max(500), folder: Id.nullable() }).strict(),
  z.object({ type: z.literal('nest_shot'), parent: Id, child: Id }).strict(),
  z.object({ type: z.literal('unnest_shot'), parent: Id, child: Id }).strict(),
  /** Разрезать клип в момент at (с, время клипа): правая часть — новый клип на той же дорожке. */
  z.object({ type: z.literal('split_audio'), clip: Id, at: z.number(), newId: Id.optional() }).strict(),
  z.object({ type: z.literal('remove_audio'), clip: Id }).strict(),
  /** Результат анализа, который человек запустил на клипе (время — от начала файла). null — сбросить. */
  z.object({ type: z.literal('set_analysis'), clip: Id, analysis: Analysis.nullable() }).strict(),
  /** Поправить удары одной полосы вручную: полный список моментов (с, время файла). */
  z.object({ type: z.literal('set_onsets'), clip: Id, band: z.enum(['kick', 'snare', 'hat', 'bass']), times: NumList }).strict(),
  /** Взять сетку (BPM, downbeat) из анализа клипа. */
  z.object({ type: z.literal('apply_analysis_grid'), clip: Id }).strict(),
  z.object({ type: z.literal('set_grid'), bpm: z.number().min(20).max(400).optional(), downbeat: z.number().min(0).optional(), beatsPerBar: z.number().int().min(1).max(16).optional(), manual: z.boolean().optional() }).strict(),
  // метки
  z.object({ type: z.literal('add_marker'), marker: z.object({ id: Id.optional(), time: MarkerTime, name: z.string().max(100).optional(), color: Color.optional(), kind: z.enum(['user', 'section', 'auto']).optional() }).strict() }).strict(),
  z.object({ type: z.literal('set_marker'), marker: Id, time: MarkerTime.optional(), name: z.string().max(100).optional(), color: Color.optional(), kind: z.enum(['user', 'section', 'auto']).optional() }).strict(),
  /** detach: привязанное к метке переводится в секунды. Без него удаление привязанной метки — ошибка. */
  z.object({ type: z.literal('remove_marker'), marker: Id, detach: z.boolean().optional() }).strict(),
  // слова
  z.object({ type: z.literal('set_words'), words: z.array(z.object({ id: Id.optional(), t: TimeRef, d: z.number().positive(), text: z.string().max(200), accent: z.boolean().optional(), line: z.number().int().min(0).optional() }).strict()).max(5000) }).strict(),
  /** Поправить одно слово: текст, акцент, длину. */
  z.object({ type: z.literal('set_word'), word: Id, text: z.string().max(200).optional(), accent: z.boolean().optional(), d: z.number().positive().optional() }).strict(),
  z.object({ type: z.literal('remove_word'), word: Id }).strict(),
  z.object({ type: z.literal('move_word'), word: Id, t: TimeRef, d: z.number().positive().optional() }).strict(),
  // макросы и заметки
  z.object({ type: z.literal('set_macro'), macro: z.object({ id: Id.optional(), name: z.string().max(100).optional(), value: z.number().min(0).max(1).optional(), drives: z.array(MacroDrive).optional() }).strict() }).strict(),
  z.object({ type: z.literal('remove_macro'), macro: Id }).strict(),
  z.object({ type: z.literal('add_note'), note: z.object({ id: Id.optional(), t: TimeRef, text: z.string().min(1).max(2000) }).strict() }).strict(),
  z.object({ type: z.literal('resolve_note'), note: Id, status: NoteStatus }).strict(),
  // система частиц: система → эмиттеры → модули по стадиям (particle-system.ts, particle-commands.ts)
  ...PARTICLE_COMMAND_SCHEMAS,
  // шрифты 2D-текста (text/fonts.ts)
  ...FONT_COMMAND_SCHEMAS,
]);

export type CommandT = z.infer<typeof Command>;
export type CommandType = CommandT['type'];

/* ───────────── Компиляция ───────────── */

export interface Where {
  shot?: string;
  layer?: string;
  /** Глобальные данные: аудио, сетка, метки, слова, макросы. */
  global?: boolean;
  note?: boolean;
}

export interface Compiled {
  patches: Patch[];
  /** Пути, которые правили, — для подписи «кто менял» (meta.owner). */
  touched: string[];
  /** Созданные сущности — записываются в meta.created и открываются Claude в его задаче. */
  created?: string[];
  where: Where;
}

export interface CompileCtx {
  author: AuthorT;
  newId(prefix: string): string;
}

const P = (...segs: (string | number)[]): Path => segs.map(String);
const at = (doc: ProjectDoc) => timeContext(doc);

/** Шот для правки: на замкнутой дорожке менять нельзя. */
export function shotOf(doc: ProjectDoc, id: string): { shot: ShotT; index: number } {
  const index = doc.shots.findIndex((s) => s.id === id);
  if (index < 0) throw new CommandError('not_found', `шот «${id}» не найден`);
  const shot = doc.shots[index]!;
  unlockedTrack(doc, shot.track);
  return { shot, index };
}

function videoTrackOf(doc: ProjectDoc, id: string): { track: ProjectDoc['videoTracks'][number]; index: number } {
  const index = doc.videoTracks.findIndex((t) => t.id === id);
  if (index < 0) throw new CommandError('not_found', `видеодорожка «${id}» не найдена`);
  return { track: doc.videoTracks[index]!, index };
}
function unlockedTrack(doc: ProjectDoc, id: string) {
  const { track } = videoTrackOf(doc, id);
  if (track.locked) throw new CommandError('locked', `дорожка ${track.name} замкнута — сначала сними замок`);
  return track;
}

/** Локальная композиция по id. */
export function compOf(doc: ProjectDoc, id: string): LocalCompositionT {
  const comp = doc.compositions.find((c) => c.id === id);
  if (!comp) throw new CommandError('not_found', `композиция «${id}» не найдена`);
  return comp;
}

export function layerOf(shot: Pick<ShotT, 'id' | 'layers'>, id: string): { layer: LayerT; index: number } {
  const index = shot.layers.findIndex((l) => l.id === id);
  if (index < 0) throw new CommandError('not_found', `слой «${id}» в «${shot.id}» не найден`);
  return { layer: shot.layers[index]!, index };
}

/** Какой вид элемента стека подходит слою для этого типа. */
function stackKindFor(layer: LayerT | null, type: string): NodeKind {
  if (!layer) {
    if (getSpec('effect', type)?.fx?.targets.includes('shot-post')) return 'effect';
    throw new CommandError('invalid', `«${type}» нельзя положить в пост шота — только эффекты`);
  }
  const kind = stackKind(layer.type, type);
  if (!kind) throw new CommandError('invalid', `«${type}» нельзя положить в стек слоя «${layer.type}»`);
  return kind;
}

interface StackInfo { segs: Path; items: InstanceT[]; shot: string; layer: LayerT | null }
function stackOf(doc: ProjectDoc, target: string): StackInfo {
  const segs = target.split('/'), root = segs[0]!;
  const scene = root === 'compositions' ? compOf(doc, segs[1]!) : shotOf(doc, segs[1]!).shot;
  if (segs.length === 2) return { segs: P(root, scene.id, 'post'), items: scene.post, shot: scene.id, layer: null };
  const { layer } = layerOf(scene, segs[3]!);
  return { segs: P(root, scene.id, 'layers', layer.id, 'stack'), items: layer.stack, shot: scene.id, layer };
}

interface ParamInfo { segs: Path; shot: string; layer?: string; spec?: ParamSpec; param?: ParamT }
function paramOf(doc: ProjectDoc, target: string): ParamInfo {
  const segs = target.split('/');
  const composition = segs[0] === 'compositions' ? doc.compositions.find((c) => c.id === segs[1]) : undefined;
  if (segs[0] === 'compositions' && !composition) throw new CommandError('not_found', `композиция «${segs[1]}» не найдена`);
  const shot = composition ? null : shotOf(doc, segs[1]!).shot;
  const scene = composition ?? shot!;
  const name = segs[segs.length - 1]!;
  let kind: NodeKind, type: string, layerId: string | undefined;
  if (segs[2] === 'params') { kind = 'shot'; type = 'shot'; }
  else if (segs[2] === 'post') {
    const inst = scene.post.find((i) => i.id === segs[3]);
    if (!inst) throw new CommandError('not_found', `эффект «${segs[3]}» в посте шота не найден`);
    kind = 'effect'; type = inst.type;
  } else {
    const layer = scene.layers.find((item) => item.id === segs[3]);
    if (!layer) throw new CommandError('not_found', `слой «${segs[3]}» не найден`);
    layerId = layer.id;
    if (segs[4] === 'stack') {
      const inst = layer.stack.find((i) => i.id === segs[5]);
      if (!inst) throw new CommandError('not_found', `элемент стека «${segs[5]}» не найден`);
      kind = stackKindFor(layer, inst.type); type = inst.type;
    } else { kind = 'layer'; type = layer.type; }
  }
  const nodeSpec = getSpec(kind, type);
  const spec = nodeSpec?.params[name];
  if (!spec && !nodeSpec?.dynamic) throw new CommandError('not_found', `у «${type}» нет параметра «${name}»`);
  const param = getAt(doc, segs) as ParamT | undefined;
  return { segs, shot: scene.id, ...(layerId ? { layer: layerId } : {}), ...(spec ? { spec } : {}), ...(param ? { param } : {}) };
}

function needParam(doc: ProjectDoc, target: string): ParamInfo & { param: ParamT } {
  const info = paramOf(doc, target);
  if (!info.param) throw new CommandError('not_found', `параметр «${target}» ещё не задан`);
  return info as ParamInfo & { param: ParamT };
}

/** Патчи, создающие параметр, если его ещё нет (значение по умолчанию из реестра). */
function ensureParam(info: ParamInfo, fallback: unknown): { patches: Patch[]; param: ParamT } {
  if (info.param) return { patches: [], param: info.param };
  const param = makeParam((info.spec?.default ?? fallback) as ParamT['value']);
  return { patches: [{ op: 'set', path: info.segs, value: param }], param };
}

const keyIndex = (doc: ProjectDoc, keys: KeyT[], time: TimeRefT) => {
  const ctx = at(doc);
  const s = resolveTime(ctx, time);
  return keys.filter((k) => resolveTime(ctx, k.time) <= s).length;
};

export function ownerCleanup(doc: ProjectDoc, prefix: string): Patch[] {
  const hit = (k: string) => k === prefix || k.startsWith(prefix + '/');
  return [
    ...Object.keys(doc.meta.owner).filter(hit).map((k) => ({ op: 'unset' as const, path: P('meta', 'owner', k) })),
    ...Object.keys(doc.meta.created).filter(hit).map((k) => ({ op: 'unset' as const, path: P('meta', 'created', k) })),
  ];
}

/** Убрать из папок и вложений ссылки на то, что удаляется (`shot:<id>`, `media:<id>`): так в браузере не остаётся мёртвых ссылок. */
function browserCleanup(doc: ProjectDoc, refs: string[]): Patch[] {
  const gone = new Set(refs);
  const shotIds = new Set(refs.filter((r) => r.startsWith('shot:')).map((r) => r.slice(5)));
  const patches: Patch[] = [];
  for (const f of doc.browser.folders) if (f.items.some((i) => gone.has(i))) patches.push({ op: 'set', path: P('browser', 'folders', f.id, 'items'), value: f.items.filter((i) => !gone.has(i)) });
  for (let i = doc.browser.nests.length - 1; i >= 0; i--) {
    const n = doc.browser.nests[i]!;
    if (shotIds.has(n.parent) || shotIds.has(n.child)) patches.push({ op: 'remove', path: P('browser', 'nests'), index: i });
  }
  return patches;
}

/** Где сейчас лежит элемент и что с ним разрешено делать: ссылка должна указывать на живое медиа/шот (аудио — любой файл). */
function browserItem(doc: ProjectDoc, item: string): void {
  const [kind, ...rest] = item.split(':'), ref = rest.join(':');
  if (kind === 'media') { mediaOf(doc, ref); return; }
  if (kind === 'audio' && ref) return;
  if (kind === 'shot') { if (!doc.shots.some((s) => s.id === ref)) throw new CommandError('not_found', `шот «${ref}» не найден`); return; }
  throw new CommandError('invalid', `элемент «${item}»: нужна ссылка media:<id>, audio:<файл> или shot:<id>`);
}
function folderOf(doc: ProjectDoc, id: string) {
  const index = doc.browser.folders.findIndex((f) => f.id === id);
  if (index < 0) throw new CommandError('not_found', `папка «${id}» не найдена`);
  return { folder: doc.browser.folders[index]!, index };
}
/** Все папки внутри folder (включая её саму): для проверки «папку нельзя положить в себя». */
function folderTree(doc: ProjectDoc, id: string): Set<string> {
  const out = new Set([id]);
  for (let grew = true; grew;) { grew = false; for (const f of doc.browser.folders) if (f.parent && out.has(f.parent) && !out.has(f.id)) { out.add(f.id); grew = true; } }
  return out;
}
function humanOnly(ctx: CompileCtx, what: string) {
  if (ctx.author === 'claude') throw new CommandError('not_granted', `${what} — раскладка браузера принадлежит человеку`);
}

const idOrIndex = (el: unknown, i: number) =>
  el && typeof el === 'object' && typeof (el as { id?: unknown }).id === 'string' ? (el as { id: string }).id : String(i);

/** Все места, где документ ссылается на метку (путь → текущее время в секундах). */
export function markerRefs(doc: ProjectDoc, marker: string): { path: Path; s: number }[] {
  const ctx = at(doc);
  const out: { path: Path; s: number }[] = [];
  const walk = (x: unknown, path: string[]) => {
    if (Array.isArray(x)) x.forEach((el, i) => walk(el, [...path, idOrIndex(el, i)]));
    else if (x && typeof x === 'object') {
      const o = x as Record<string, unknown>;
      if (o.marker === marker && typeof o.offset === 'number') out.push({ path, s: resolveTime(ctx, o as TimeRefT) });
      else for (const [k, v] of Object.entries(o)) walk(v, [...path, k]);
    }
  };
  walk(doc.shots, ['shots']);
  walk(doc.compositions, ['compositions']);
  walk(doc.words, ['words']);
  walk(doc.notes, ['notes']);
  if (doc.comp.range) walk(doc.comp.range, ['comp', 'range']);
  return out;
}

/** Копии слоёв под новыми id; родители и ссылки эффектов (второй вход) — на копии. ids — прежний id → новый. */
function cloneLayers(layers: LayerT[], ctx: CompileCtx): { layers: LayerT[]; ids: Map<string, string> } {
  const map = new Map(layers.map((l) => [l.id, ctx.newId('l')]));
  const copies = layers.map((l) => ({
    ...structuredClone(l),
    id: map.get(l.id)!,
    parent: l.parent ? map.get(l.parent) ?? null : null,
    stack: l.stack.map((i) => ({ ...structuredClone(i), id: ctx.newId('fx') })),
  }));
  for (const l of copies) remapReferences(l.stack, map);
  return { layers: copies, ids: map };
}

const where = (shot: string, layer?: string): Where => (layer ? { shot, layer } : { shot });

function moveIn<T extends { id: string }>(arr: T[], id: string, index: number, path: Path): Patch[] {
  const from = arr.findIndex((x) => x.id === id);
  if (from < 0) throw new CommandError('not_found', `«${id}» не найден`);
  const to = Math.min(index, arr.length - 1);
  if (from === to) throw new CommandError('empty', 'элемент уже на этом месте');
  return [{ op: 'remove', path, index: from }, { op: 'insert', path, index: to, value: arr[from] }];
}

function behaviorOf(param: ParamT, id: string): BehaviorT & { index: number } {
  const index = param.behaviors.findIndex((x) => x.id === id);
  if (index < 0) throw new CommandError('not_found', `поведение «${id}» не найдено`);
  return { ...param.behaviors[index]!, index };
}

const r4 = (x: number) => Math.round(x * 10000) / 10000;

/**
 * На сколько секунд файла уходит медиа-слой за первые d секунд шота (скорость слоя, с её ключами).
 * В режиме ремапа — 0: ремап задаёт момент файла напрямую.
 */
function mediaAdvance(doc: ProjectDoc, shot: ShotT, l: LayerT, d: number): number {
  if (l.params.timeMode?.value === 'remap') return 0;
  const w = timeWarp(evalContext(doc), l.params, `shots/${shot.id}/layers/${l.id}`, resolveTime(at(doc), shot.start));
  return w ? w(d) : d;
}

/**
 * Сдвиг времени сцены шота, если его начало переедет в newStart: сцена в каждый момент остаётся той же.
 * Скорость: интеграл пойдёт от нового начала, сдвиг добирает разницу. Ремап: момент шота отсчитывается от начала.
 */
function sceneOffsetFor(doc: ProjectDoc, shot: ShotT, newStart: number): number {
  const off = typeof shot.params.timeOffset?.value === 'number' ? shot.params.timeOffset.value : 0;
  const a0 = resolveTime(at(doc), shot.start);
  const own = compZero(shot, a0, newStart);
  if (shot.params.timeMode?.value === 'remap') return r4(off + a0 - newStart + own);
  return r4(shotSceneTime(evalContext(doc), shot, newStart) - newStart + own);
}
/** Время композиции в шоте-экземпляре идёт от начала шота, а не трека: переехало начало — переехал и её ноль. */
const compZero = (shot: ShotT, a0: number, a1: number) => (shot.comp ? a1 - a0 : 0);
function sceneOffsetPatch(shot: ShotT, value: number): Patch[] {
  const cur = typeof shot.params.timeOffset?.value === 'number' ? shot.params.timeOffset.value : 0;
  if (Math.abs(cur - value) < 1e-9) return [];
  const path = P('shots', shot.id, 'params', 'timeOffset');
  return [shot.params.timeOffset ? { op: 'set', path: [...path, 'value'], value } : { op: 'set', path, value: makeParam(value) }];
}

/**
 * Края шота ушли (начало a0 → a1, конец → b1), а сам шот остался: подрезка. Всё, что держится за картинку, остаётся на месте:
 * кадры медиа и сцена в тех же моментах трека, связанный звук начинается и кончается вместе с шотом (но не раньше начала файла).
 * Общая часть set_shot и сдвига метки, к которой привязан край шота.
 */
function retrimPatches(doc: ProjectDoc, shot: ShotT, a0: number, a1: number, b1: number): Patch[] {
  const patches: Patch[] = [...mediaShift(doc, shot, P('shots', shot.id), a1 - a0)];
  if (Math.abs(a1 - a0) > 1e-9) patches.push(...sceneOffsetPatch(shot, sceneOffsetFor(doc, shot, a1)));
  for (const c of doc.audio) if (c.link === shot.id) {
    const start = Math.max(c.offset, a1);
    patches.push({ op: 'set', path: P('audio', c.id, 'in'), value: r4(start - c.offset) });
    patches.push({ op: 'set', path: P('audio', c.id, 'dur'), value: r4(Math.max(0.001, b1 - start)) });
  }
  return patches;
}

/**
 * Шот целиком сдвинулся на delta: ключи, заданные моменты внутри него (withKeys) и связанный звук (withLinked) едут вместе с ним.
 * Общая часть move_shot и сдвига метки, к которой привязаны оба края шота. selfMoved — момент уже едет сам
 * (привязан к той же метке): его второй раз сдвигать нельзя.
 */
function moveContentPatches(doc: ProjectDoc, shot: ShotT, delta: number, o: { withKeys?: boolean; withLinked?: boolean; selfMoved?: (t: TimeRefT) => boolean } = {}): { patches: Patch[]; touched: string[] } {
  const patches: Patch[] = [], touched: string[] = [];
  const tc = at(doc);
  if (o.withKeys !== false && Math.abs(delta) > 1e-9) {
    const shiftNums = (xs: unknown) => Array.isArray(xs) && xs.every((x) => typeof x === 'number') ? xs.map((x: number) => Math.round(Math.max(0, x + delta) * 10000) / 10000) : null;
    const params = (base: Path, ps: Record<string, ParamT>) => {
      for (const [name, p] of Object.entries(ps)) {
        const pp = [...base, 'params', name];
        if (p.keys.length) patches.push({ op: 'set', path: [...pp, 'keys'], value: p.keys.map((k) => (o.selfMoved?.(k.time) ? k : { ...k, time: shiftTime(tc, k.time, delta) })) });
        // заданные моменты (numlist «times») — тоже время клипа
        if (name === 'times') { const v = shiftNums(p.value); if (v) patches.push({ op: 'set', path: [...pp, 'value'], value: v }); }
        p.behaviors.forEach((b) => {
          const v = shiftNums(b.params.times);
          if (v) patches.push({ op: 'set', path: [...pp, 'behaviors', b.id, 'params', 'times'], value: v });
        });
      }
    };
    for (const l of shot.layers) {
      params(P('shots', shot.id, 'layers', l.id), l.params);
      for (const i of l.stack) params(P('shots', shot.id, 'layers', l.id, 'stack', i.id), i.params);
    }
    for (const i of shot.post) params(P('shots', shot.id, 'post', i.id), i.params);
    params(P('shots', shot.id), shot.params);
  }
  // звук видео едет вместе с шотом (withLinked: false — только шот)
  if (o.withLinked !== false && Math.abs(delta) > 1e-9)
    for (const a of doc.audio) if (a.link === shot.id) {
      patches.push({ op: 'set', path: P('audio', a.id, 'offset'), value: r4(a.offset + delta) });
      touched.push(`audio/${a.id}/offset`);
    }
  return { patches, touched };
}

/** Слои «Медиа» шота: начало шота сдвинулось на d — файл сдвигается так, чтобы кадры остались на своих местах во времени. */
function mediaShift(doc: ProjectDoc, shot: ShotT, base: Path, d: number): Patch[] {
  if (Math.abs(d) < 1e-9) return [];
  const out: Patch[] = [];
  for (const l of shot.layers) if (l.type === 'media' && l.params.timeMode?.value !== 'remap') {
    const start = typeof l.params.start?.value === 'number' ? l.params.start.value : 0;
    const v = r4(Math.max(0, start + mediaAdvance(doc, shot, l, d)));
    const path = [...base, 'layers', l.id, 'params', 'start'];
    out.push(l.params.start ? { op: 'set', path: [...path, 'value'], value: v } : { op: 'set', path, value: makeParam(v) });
  }
  return out;
}

function audioTrackOf(doc: ProjectDoc, id: string) {
  const index = doc.audioTracks.findIndex((t) => t.id === id);
  if (index < 0) throw new CommandError('not_found', `аудиодорожка «${id}» не найдена`);
  return { track: doc.audioTracks[index]!, index };
}
function audioClipOf(doc: ProjectDoc, id: string) {
  const index = doc.audio.findIndex((a) => a.id === id);
  if (index < 0) throw new CommandError('not_found', `аудиоклип «${id}» не найден`);
  return { clip: doc.audio[index]!, index };
}
/** Удалить клип: сетка, взятая из его анализа, становится ручной. */
/** Файл, который уже есть в проекте (у звука или медиа). Новые файлы добавляет только человек. */
const knownFile = (doc: ProjectDoc, f: string | null) => f === null || doc.audio.some((a) => a.file === f) || doc.media.some((m) => m.file === f);
function humanFile(ctx: CompileCtx, doc: ProjectDoc, f: string | null | undefined) {
  if (ctx.author === 'claude' && f !== undefined && !knownFile(doc, f)) throw new CommandError('not_granted', 'новые файлы добавляет человек — бери file у существующих клипов и медиа');
}
function mediaOf(doc: ProjectDoc, id: string) {
  const index = doc.media.findIndex((m) => m.id === id);
  if (index < 0) throw new CommandError('not_found', `нет файла медиа «${id}»`);
  return { media: doc.media[index]!, index };
}
/** Удалить несколько аудиоклипов: с конца, чтобы индексы не съезжали. */
function removeClips(doc: ProjectDoc, ids: string[]): Patch[] {
  return [...ids].sort((a, b) => doc.audio.findIndex((x) => x.id === b) - doc.audio.findIndex((x) => x.id === a)).flatMap((id) => removeClip(doc, id));
}

function removeClip(doc: ProjectDoc, id: string): Patch[] {
  const index = doc.audio.findIndex((a) => a.id === id);
  const patches: Patch[] = [];
  if (doc.grid.source === id) patches.push({ op: 'set', path: P('grid', 'source'), value: 'manual' });
  patches.push({ op: 'remove', path: P('audio'), index }, ...ownerCleanup(doc, `audio/${id}`));
  return patches;
}

/** Звук композиции со значениями по умолчанию. */
function localSound(id: string, c: { name: string; file: string; offset: number; role?: LocalAudioT['role'] | undefined; in?: number | undefined; dur?: number | null | undefined; gain?: number | undefined; link?: string | null | undefined }): LocalAudioT {
  return { id, name: c.name, file: c.file, role: c.role ?? 'sfx', offset: c.offset, in: c.in ?? 0, dur: c.dur ?? null, gain: c.gain ?? 1, muted: false, fadeIn: 0, fadeOut: 0, link: c.link ?? null };
}
/** Дописать звук в композицию (списка в документе может не быть). */
const addSound = (comp: LocalCompositionT, clip: LocalAudioT): Patch => (comp.audio
  ? { op: 'insert', path: P('compositions', comp.id, 'audio'), index: comp.audio.length, value: clip }
  : { op: 'set', path: P('compositions', comp.id, 'audio'), value: [clip] });

export function compile(doc: ProjectDoc, cmd: CommandT, ctx: CompileCtx): Compiled {
  if (isParticleCommand(cmd)) return compileParticle(doc, cmd, ctx);
  if (isPrecompose(cmd)) return compilePrecompose(doc, cmd, ctx);
  if (isFontCommand(cmd)) return compileFont(doc, cmd, ctx);
  switch (cmd.type) {
    case 'add_local_media': {
      const comp = doc.compositions.find((c) => c.id === cmd.comp);
      const media = doc.media.find((m) => m.id === cmd.media);
      if (!comp || !media) throw new CommandError('not_found', 'композиция или медиа не найдены');
      const start = Math.round(cmd.start * comp.fps) / comp.fps;
      if (start >= comp.duration) throw new CommandError('invalid', 'Медиа за пределами композиции');
      const length = media.kind === 'image' ? 1 : Math.max(1 / comp.fps, media.dur ?? 1);
      if (cmd.space === 'scene' && comp.kind !== '3d') throw new CommandError('invalid', 'в 2D-композиции нет 3D-сцены');
      const layer = makeLayer(ctx.newId('l'), 'media', media.name, { ...(cmd.space === 'scene' ? { space: 'scene' } : { fit: 'fit' }), ...(media.kind === 'gif' ? { end: 'loop' } : {}) });
      layer.source = `media:${media.id}`;
      layer.localRange = { start, end: Math.min(comp.duration, start + length) };
      layer.localOrigin = start;
      const patches: Patch[] = [{ op: 'insert', path: P('compositions', comp.id, 'layers'), index: comp.layers.length, value: layer }], created = [`compositions/${comp.id}/layers/${layer.id}`];
      if (cmd.sound && media.kind === 'video' && media.audio) {
        const clip = localSound(ctx.newId('a'), { name: media.name, file: media.file, offset: start, dur: length, link: layer.id });
        patches.push(addSound(comp, clip));
        created.push(`compositions/${comp.id}/audio/${clip.id}`);
      }
      return { patches, touched: [], created, where: { global: true } };
    }
    /* ─── клип ─── */
    case 'add_local_layer': {
      const comp = compOf(doc, cmd.comp);
      if (comp.kind !== '3d' && ONLY_3D.has(cmd.layer.type)) throw new CommandError('invalid', 'свет, камеру, опору и частицы можно добавить только в 3D-композицию');
      const spec = getSpec('layer', cmd.layer.type);
      if (!spec || spec.hidden) throw new CommandError('invalid', 'тип объекта недоступен');
      const id = cmd.layer.id ?? ctx.newId('l');
      const layer = makeLayer(id, cmd.layer.type, cmd.layer.name, cmd.layer.params ?? {});
      layer.parent = cmd.layer.parent ?? null;
      layer.source = cmd.layer.source ?? null;
      if (cmd.layer.start !== undefined || cmd.layer.end !== undefined) {
        const start = cmd.layer.start ?? 0, end = cmd.layer.end ?? comp.duration;
        if (!(end > start)) throw new CommandError('invalid', 'конец слоя должен быть позже начала');
        layer.localRange = { start, end };
        if (start) layer.localOrigin = start;
      }
      if (cmd.layer.origin !== undefined) layer.localOrigin = cmd.layer.origin;
      return { patches: [{ op: 'insert', path: P('compositions', comp.id, 'layers'), index: Math.min(cmd.index ?? comp.layers.length, comp.layers.length), value: layer }], touched: [], created: [`compositions/${comp.id}/layers/${id}`], where: { global: true } };
    }
    case 'remove_local_layer': {
      const comp = doc.compositions.find((c) => c.id === cmd.comp);
      const index = comp?.layers.findIndex((l) => l.id === cmd.layer) ?? -1;
      if (!comp || index < 0) throw new CommandError('not_found', 'объект композиции не найден');
      const layer = comp.layers[index]!;
      if (layer.type === 'camera' && comp.layers.filter((l) => l.type === 'camera').length === 1) throw new CommandError('conflict', 'последнюю камеру удалить нельзя');
      const prefix = `compositions/${comp.id}/layers/${layer.id}`;
      if (doc.macros.some((m) => m.drives.some((d) => d.path.startsWith(prefix + '/')))) throw new CommandError('conflict', 'сначала удалите привязки к объекту');
      const unparent: Patch[] = comp.layers.filter((l) => l.parent === layer.id).map((l) => ({ op: 'set', path: P('compositions', comp.id, 'layers', l.id, 'parent'), value: null }));
      // ведущий слой синхронизации ушёл — потоки берут кадр по времени композиции, пока не выбран другой
      if (comp.sync?.display === layer.id) unparent.push({ op: 'set', path: P('compositions', comp.id, 'sync', 'display'), value: null });
      // переход к удалённому слою и связь звука с ним уходят вместе с ним
      for (const l of comp.layers) if (l.transition?.to === layer.id) unparent.push({ op: 'unset', path: P('compositions', comp.id, 'layers', l.id, 'transition') });
      for (const a of comp.audio ?? []) if (a.link === layer.id) unparent.push({ op: 'set', path: P('compositions', comp.id, 'audio', a.id, 'link'), value: null });
      return { patches: [...unparent, { op: 'remove', path: P('compositions', comp.id, 'layers'), index }, ...ownerCleanup(doc, prefix)], touched: [], where: { global: true } };
    }
    case 'move_local_layer_order': {
      const comp = compOf(doc, cmd.comp);
      return { patches: moveIn(comp.layers, cmd.layer, cmd.index, P('compositions', comp.id, 'layers')), touched: [], where: { global: true } };
    }
    case 'set_local_layer': {
      const comp = doc.compositions.find((c) => c.id === cmd.comp);
      if (!comp?.layers.some((l) => l.id === cmd.layer)) throw new CommandError('not_found', 'объект композиции не найден');
      const patches: Patch[] = [];
      for (const key of ['name', 'enabled', 'parent', 'source'] as const) if (cmd[key] !== undefined) patches.push({ op: 'set', path: P('compositions', cmd.comp, 'layers', cmd.layer, key), value: cmd[key] });
      if (cmd.origin !== undefined) patches.push({ op: 'set', path: P('compositions', cmd.comp, 'layers', cmd.layer, 'localOrigin'), value: cmd.origin });
      if (!patches.length) throw new CommandError('empty', 'нет изменений объекта');
      return { patches, touched: patches.map((p) => p.path.join('/')), where: { global: true } };
    }
    case 'duplicate_local_layer': {
      const comp = doc.compositions.find((c) => c.id === cmd.comp);
      const index = comp?.layers.findIndex((l) => l.id === cmd.layer) ?? -1;
      if (!comp || index < 0) throw new CommandError('not_found', 'объект композиции не найден');
      const source = comp.layers[index]!;
      const prefix = `compositions/${comp.id}/layers/${source.id}`;
      if (source.parent || comp.layers.some((l) => l.parent === source.id) || [source.params, ...source.stack.filter((i) => !onTrackClock(i)).map((i) => i.params)].flatMap((ps) => Object.values(ps)).some((p) => p.expr || p.behaviors.length || p.keys.some((k) => !('s' in k.time))) || doc.macros.some((m) => m.drives.some((d) => d.path.startsWith(prefix + '/')))) throw new CommandError('conflict', 'дублирование объектов со связями, привязанными ключами или выражениями пока не поддержано');
      const copy = structuredClone(source); copy.id = ctx.newId('l'); copy.name = `${source.name} копия`.slice(0, 200); delete copy.transition;
      for (const item of copy.stack) item.id = ctx.newId('fx');
      for (const ps of [copy.params, ...copy.stack.map((i) => i.params)]) for (const param of Object.values(ps)) for (const key of param.keys) key.id = ctx.newId(key.id.startsWith(PRESET_KEY) ? PRESET_KEY : 'k');
      return { patches: [{ op: 'insert', path: P('compositions', comp.id, 'layers'), index: index + 1, value: copy }], touched: [], created: [`compositions/${comp.id}/layers/${copy.id}`], where: { global: true } };
    }
    case 'move_local_layer': {
      const comp = doc.compositions.find((c) => c.id === cmd.comp);
      const layer = comp?.layers.find((l) => l.id === cmd.layer);
      if (!comp || !layer) throw new CommandError('not_found', 'локальный слой не найден');
      const range = layer.localRange ?? { start: 0, end: comp.duration };
      const round = (n: number) => Math.round(n * 10000) / 10000;
      const start = round(range.start + cmd.delta), end = round(range.end + cmd.delta);
      if (start < 0 || end > comp.duration + 1e-6) throw new CommandError('invalid', 'интервал вне композиции');
      // удары эффектов с часами трека стоят на родительском таймлайне: слой внутри едет, они — нет
      const params = [...Object.entries(layer.params).map(([name, p]) => ({ p, path: P('compositions', comp.id, 'layers', layer.id, 'params', name) })), ...layer.stack.filter((item) => !onTrackClock(item)).flatMap((item) => Object.entries(item.params).map(([name, p]) => ({ p, path: P('compositions', comp.id, 'layers', layer.id, 'stack', item.id, 'params', name) })))];
      if (params.some(({p}) => p.expr || p.behaviors.length)) throw new CommandError('conflict', 'перенос слоёв с выражениями или поведениями пока не поддержан');
      const tc = timeContext(doc);
      if (params.some(({p}) => p.keys.some((k) => 's' in k.time && k.time.s + cmd.delta < -1e-6))) throw new CommandError('conflict', 'скрытый ключ вышел бы раньше нуля');
      const base = P('compositions', comp.id, 'layers', layer.id);
      const patches: Patch[] = [
        { op: 'set', path: [...base, 'localRange'], value: { start, end } },
        { op: 'set', path: [...base, 'localOrigin'], value: round((layer.localOrigin ?? 0) + cmd.delta) },
        ...params.filter(({p}) => p.keys.length).map(({p,path}) => ({ op: 'set' as const, path: [...path, 'keys'], value: p.keys.map((key) => ({ ...key, time: shiftTime(tc, key.time, cmd.delta) })) })),
        // связанный звук едет вместе с картинкой, как у клипов на монтаже
        ...(comp.audio ?? []).filter((a) => a.link === layer.id).map((a) => ({ op: 'set' as const, path: P('compositions', comp.id, 'audio', a.id, 'offset'), value: round(a.offset + cmd.delta) })),
      ];
      return { patches, touched: patches.map((p) => p.path.join('/')), where: { global: true } };
    }
    case 'set_local_layer_range': {
      const comp = doc.compositions.find((c) => c.id === cmd.comp);
      const layer = comp?.layers.find((l) => l.id === cmd.layer);
      if (!comp || !layer) throw new CommandError('not_found', 'локальный слой не найден');
      if (cmd.end <= cmd.start || cmd.end > comp.duration + 1e-6) throw new CommandError('invalid', 'интервал вне композиции');
      return { patches: [{ op: 'set', path: P('compositions', comp.id, 'layers', layer.id, 'localRange'), value: { start: cmd.start, end: cmd.end } }], touched: [`compositions/${comp.id}/layers/${layer.id}/localRange`], where: { global: true } };
    }
    case 'set_local_comp': {
      if (!doc.compositions.some((c) => c.id === cmd.comp)) throw new CommandError('not_found', `нет композиции «${cmd.comp}»`);
      const patches: Patch[] = [];
      for (const k of ['duration', 'fps', 'w', 'h'] as const) if (cmd[k] !== undefined) patches.push({ op: 'set', path: P('compositions', cmd.comp, k), value: cmd[k] });
      if (!patches.length) throw new CommandError('empty', 'нет новых настроек композиции');
      return { patches, touched: patches.map((p) => p.path.join('/')), where: { global: true } };
    }
    case 'set_comp': {
      const patches: Patch[] = [];
      for (const k of ['duration', 'fps', 'w', 'h'] as const) if (cmd[k] !== undefined) patches.push({ op: 'set', path: P('comp', k), value: cmd[k] });
      if (!patches.length) throw new CommandError('empty', 'set_comp без изменений');
      return { patches, touched: patches.map((p) => p.path.join('/')), where: { global: true } };
    }

    case 'set_range': {
      if (!cmd.range) {
        if (!doc.comp.range) throw new CommandError('empty', 'отрезок и так не задан');
        return { patches: [{ op: 'unset', path: P('comp', 'range') }], touched: ['comp/range'], where: { global: true } };
      }
      const prev = doc.comp.range;
      if (prev && JSON.stringify(prev) === JSON.stringify(cmd.range)) throw new CommandError('empty', 'отрезок не изменился');
      return { patches: [{ op: 'set', path: P('comp', 'range'), value: cmd.range }], touched: ['comp/range'], where: { global: true } };
    }

    case 'set_settings': {
      const patches: Patch[] = [];
      for (const k of ['media', 'exportFormat'] as const) if (cmd[k] !== undefined && cmd[k] !== doc.settings[k]) patches.push({ op: 'set', path: P('settings', k), value: cmd[k] });
      if (!patches.length) throw new CommandError('empty', 'настройки не изменились');
      return { patches, touched: patches.map((p) => p.path.join('/')), where: { global: true } };
    }

    /* ─── шоты ─── */
    case 'extract_composition': {
      const { shot } = shotOf(doc, cmd.shot);
      if (shot.comp) throw new CommandError('conflict', 'шот уже ссылается на композицию');
      return convertShot(doc, shot, cmd.id ?? ctx.newId('comp'), shot.name, cmd.kind);
    }
    case 'add_composition': {
      const id = cmd.id ?? ctx.newId('comp');
      const value: LocalCompositionT = {
        id, name: cmd.name, kind: cmd.kind, w: cmd.w ?? doc.comp.w, h: cmd.h ?? doc.comp.h, fps: cmd.fps ?? doc.comp.fps,
        duration: cmd.duration ?? doc.comp.duration, background: cmd.background ?? '#14121c', layers: [], post: [],
      };
      if (cmd.kind === '3d' && cmd.camera !== false) value.layers.push(makeLayer(ctx.newId('cam'), 'camera', 'Камера'));
      return { patches: [{ op: 'insert', path: P('compositions'), index: doc.compositions.length, value }], touched: [], created: [`compositions/${id}`], where: { global: true } };
    }
    case 'remove_composition': {
      const comp = compOf(doc, cmd.comp);
      const used = [...doc.shots.filter((s) => s.comp === comp.id || nestedIds(s.layers).includes(comp.id)), ...doc.compositions.filter((c) => nestedIds(c.layers).includes(comp.id))];
      if (used.length) throw new CommandError('conflict', `композицию «${comp.name}» используют: ${used.map((x) => `«${x.name}»`).join(', ')}`);
      return { patches: [{ op: 'remove', path: P('compositions'), index: doc.compositions.indexOf(comp) }, ...ownerCleanup(doc, `compositions/${comp.id}`)], touched: [], where: { global: true } };
    }
    case 'add_local_audio': {
      const comp = compOf(doc, cmd.comp);
      if (cmd.clip.offset + (cmd.clip.in ?? 0) >= comp.duration) throw new CommandError('invalid', 'звук за пределами композиции');
      if (cmd.clip.link && !comp.layers.some((l) => l.id === cmd.clip.link)) throw new CommandError('not_found', `слой «${cmd.clip.link}» в композиции не найден`);
      const clip = localSound(cmd.clip.id ?? ctx.newId('a'), cmd.clip);
      return { patches: [addSound(comp, clip)], touched: [], created: [`compositions/${comp.id}/audio/${clip.id}`], where: { global: true } };
    }
    case 'set_local_audio': case 'remove_local_audio': {
      const comp = compOf(doc, cmd.comp), index = comp.audio?.findIndex((a) => a.id === cmd.clip) ?? -1;
      if (index < 0) throw new CommandError('not_found', `звук «${cmd.clip}» в композиции не найден`);
      const base = P('compositions', comp.id, 'audio');
      if (cmd.type === 'remove_local_audio') return { patches: [{ op: 'remove', path: base, index }, ...ownerCleanup(doc, `compositions/${comp.id}/audio/${cmd.clip}`)], touched: [], where: { global: true } };
      const patches: Patch[] = (['name', 'file', 'offset', 'gain', 'muted', 'fadeIn', 'fadeOut'] as const).flatMap((k) => (cmd[k] !== undefined ? [{ op: 'set' as const, path: [...base, cmd.clip, k], value: cmd[k] }] : []));
      if (!patches.length) throw new CommandError('empty', 'нет изменений звука');
      return { patches, touched: [`compositions/${comp.id}/audio/${cmd.clip}`], where: { global: true } };
    }
    case 'add_shot': {
      const id = cmd.id ?? ctx.newId('s');
      const patches: Patch[] = [];
      const created: string[] = [];
      let track = cmd.track ?? doc.videoTracks[0]?.id;
      if (track) unlockedTrack(doc, track);
      else {
        // в проекте нет видеодорожек — V1 появляется той же записью истории
        track = ctx.newId('vt');
        patches.push({ op: 'insert', path: P('videoTracks'), index: 0, value: { id: track, name: 'V1', hidden: false, locked: false } });
        created.push(`videoTracks/${track}`);
      }
      const shot = makeShot(id, cmd.name, cmd.start, cmd.end, track);
      // шот-экземпляр композиции: слои и камера — в ней
      if (cmd.comp) shot.comp = compOf(doc, cmd.comp).id;
      else if (cmd.camera !== false) shot.layers.push(makeLayer(ctx.newId('cam'), 'camera', 'Камера'));
      const tc = at(doc), s = resolveTime(tc, cmd.start);
      const index = doc.shots.filter((x) => resolveTime(tc, x.start) <= s).length;
      patches.push({ op: 'insert', path: P('shots'), index, value: shot });
      return { patches, touched: [], created: [...created, `shots/${id}`], where: where(id) };
    }
    case 'remove_shot': {
      const { index } = shotOf(doc, cmd.shot);
      // звук видео уходит вместе с шотом
      const linked = doc.audio.filter((a) => a.link === cmd.shot).map((a) => a.id);
      return { patches: [...removeClips(doc, linked), { op: 'remove', path: P('shots'), index }, ...ownerCleanup(doc, `shots/${cmd.shot}`), ...browserCleanup(doc, [`shot:${cmd.shot}`])], touched: [], where: where(cmd.shot) };
    }
    case 'split_shot': {
      const { shot, index } = shotOf(doc, cmd.shot);
      const tc = at(doc);
      if (!(cmd.at > resolveTime(tc, shot.start) && cmd.at < resolveTime(tc, shot.end))) throw new CommandError('invalid', `точка разреза ${cmd.at} вне шота ${shot.id}`);
      const id = cmd.newId ?? ctx.newId('s');
      const copy = cloneLayers(shot.layers, ctx);
      const second: ShotT = {
        ...makeShot(id, `${shot.name} (2)`, { s: cmd.at }, structuredClone(shot.end), shot.track),
        transition: structuredClone(shot.transition),
        comp: shot.comp,
        params: structuredClone(shot.params),
        layers: copy.layers,
        post: shot.post.map((i) => ({ ...structuredClone(i), id: ctx.newId('fx') })),
      };
      remapReferences(second.post, copy.ids);
      // 2D-текст продолжает анимацию с места разреза: его начало осталось там же, где было
      for (const l of second.layers) if (l.type === 'text2d' && !l.localRange) l.localOrigin = r4((l.localOrigin ?? 0) - (cmd.at - resolveTime(tc, shot.start)));
      // правая часть видео продолжает файл с места разреза, сцена замедленного шота — с того же момента
      const cut = cmd.at - resolveTime(tc, shot.start);
      const off = sceneOffsetFor(doc, shot, cmd.at);
      if (Math.abs(off) > 1e-9 || second.params.timeOffset) second.params.timeOffset = { ...(second.params.timeOffset ?? makeParam(0)), value: off };
      for (const [i, l] of second.layers.entries()) if (l.type === 'media' && l.params.timeMode?.value !== 'remap') {
        const start = typeof l.params.start?.value === 'number' ? l.params.start.value : 0;
        l.params.start = { ...(l.params.start ?? makeParam(0)), value: r4(Math.max(0, start + mediaAdvance(doc, shot, shot.layers[i]!, cut))) };
      }
      const patches: Patch[] = [
        { op: 'set', path: P('shots', shot.id, 'end'), value: { s: cmd.at } },
        { op: 'set', path: P('shots', shot.id, 'transition'), value: null },
        { op: 'insert', path: P('shots'), index: index + 1, value: second },
      ];
      const touched = [`shots/${shot.id}/end`, `shots/${shot.id}/transition`];
      const created = [`shots/${id}`];
      // связанный звук режется там же; правая часть связана с правым шотом
      let at2 = doc.audio.length;
      for (const c of doc.audio) if (c.link === shot.id) {
        const a = c.offset + c.in, end = c.dur === null ? Infinity : a + c.dur;
        if (end <= cmd.at + 1e-6) continue;
        if (a >= cmd.at - 1e-6) { patches.push({ op: 'set', path: P('audio', c.id, 'link'), value: id }); touched.push(`audio/${c.id}/link`); continue; }
        const rid = ctx.newId('a');
        const rightDur = c.dur === null ? null : r4(end - cmd.at);
        patches.push({ op: 'set', path: P('audio', c.id, 'dur'), value: r4(cmd.at - a) }, { op: 'set', path: P('audio', c.id, 'fadeOut'), value: 0 });
        patches.push({ op: 'insert', path: P('audio'), index: at2++, value: { ...structuredClone(c), id: rid, in: r4(cmd.at - c.offset), dur: rightDur, fadeIn: 0, link: id } });
        touched.push(`audio/${c.id}`);
        created.push(`audio/${rid}`);
      }
      return { patches, touched, created, where: where(shot.id) };
    }
    case 'set_shot': {
      const { shot } = shotOf(doc, cmd.shot);
      const patches: Patch[] = [];
      if (cmd.track !== undefined && cmd.track !== shot.track) unlockedTrack(doc, cmd.track);
      for (const k of ['name', 'start', 'end', 'track'] as const) if (cmd[k] !== undefined) patches.push({ op: 'set', path: P('shots', shot.id, k), value: cmd[k] });
      if (!patches.length) throw new CommandError('empty', 'set_shot без изменений');
      if (cmd.keepMedia !== false && (cmd.start !== undefined || cmd.end !== undefined)) {
        const tc = at(doc);
        const a0 = resolveTime(tc, shot.start);
        const a1 = cmd.start !== undefined ? resolveTime(tc, cmd.start) : a0;
        const b1 = cmd.end !== undefined ? resolveTime(tc, cmd.end) : resolveTime(tc, shot.end);
        patches.push(...retrimPatches(doc, shot, a0, a1, b1));
      }
      return { patches, touched: patches.map((p) => p.path.join('/')), where: where(shot.id) };
    }
    case 'stretch_shot': {
      const { shot } = shotOf(doc, cmd.shot);
      const tc = at(doc);
      const a0 = resolveTime(tc, shot.start), b0 = resolveTime(tc, shot.end);
      const a1 = cmd.start ?? a0, b1 = cmd.end ?? b0;
      if (b1 - a1 < 1e-3) throw new CommandError('invalid', 'шот короче 1 мс');
      if (Math.abs(a1 - a0) < 1e-9 && Math.abs(b1 - b0) < 1e-9) throw new CommandError('empty', 'края не изменились');
      const k = (b0 - a0) / (b1 - a1); // секунд сцены на секунду трека — во столько раз меняется скорость
      const base = P('shots', shot.id, 'params');
      const patches: Patch[] = [
        { op: 'set', path: P('shots', shot.id, 'start'), value: { s: r4(a1) } },
        { op: 'set', path: P('shots', shot.id, 'end'), value: { s: r4(b1) } },
      ];
      const remap = shot.params.timeMode?.value === 'remap';
      const off = typeof shot.params.timeOffset?.value === 'number' ? shot.params.timeOffset.value : 0;
      const retimeKeys = (keys: KeyT[], scaleV: number) => keys.map((key) => ({
        ...key, time: { s: Math.round((a1 + (resolveTime(tc, key.time) - a0) / k) * 1e6) / 1e6 }, v: typeof key.v === 'number' ? Math.round(key.v * scaleV * 1e6) / 1e6 : key.v,
      }));
      if (remap) {
        const p = shot.params.remap;
        if (p?.keys.length) patches.push({ op: 'set', path: [...base, 'remap', 'keys'], value: retimeKeys(p.keys, 1) });
      } else {
        const p = shot.params.speed ?? makeParam(100);
        const v = typeof p.value === 'number' ? p.value : 100;
        patches.push({ op: 'set', path: [...base, 'speed'], value: { ...p, value: Math.round(v * k * 1e6) / 1e6, keys: retimeKeys(p.keys, k) } });
      }
      // сцена в новом начале — та же, что была в старом
      patches.push(...sceneOffsetPatch(shot, r4(off + a0 - a1 + compZero(shot, a0, a1))));
      // связанный звук видео звучит на всю новую длину (за картинкой — «как пластинка»)
      for (const c of doc.audio) if (c.link === shot.id) {
        const start = Math.max(c.offset, a1);
        patches.push({ op: 'set', path: P('audio', c.id, 'in'), value: r4(start - c.offset) });
        patches.push({ op: 'set', path: P('audio', c.id, 'dur'), value: r4(Math.max(0.001, b1 - start)) });
      }
      return { patches, touched: patches.map((p) => p.path.join('/')), where: where(shot.id) };
    }
    case 'move_shot': {
      const { shot } = shotOf(doc, cmd.shot);
      const tc = at(doc);
      const delta = resolveTime(tc, cmd.start) - resolveTime(tc, shot.start);
      const patches: Patch[] = [
        { op: 'set', path: P('shots', shot.id, 'start'), value: cmd.start },
        { op: 'set', path: P('shots', shot.id, 'end'), value: cmd.end },
      ];
      const touched = [`shots/${shot.id}/start`, `shots/${shot.id}/end`];
      if (cmd.track !== undefined && cmd.track !== shot.track) {
        unlockedTrack(doc, cmd.track);
        patches.push({ op: 'set', path: P('shots', shot.id, 'track'), value: cmd.track });
        touched.push(`shots/${shot.id}/track`);
      }
      const moved = moveContentPatches(doc, shot, delta, { withKeys: cmd.withKeys, withLinked: cmd.withLinked });
      patches.push(...moved.patches);
      touched.push(...moved.touched);
      return { patches, touched, where: where(shot.id) };
    }
    /* ─── видеодорожки ─── */
    case 'add_video_track': {
      const id = cmd.track?.id ?? ctx.newId('vt');
      const index = Math.min(cmd.index ?? doc.videoTracks.length, doc.videoTracks.length);
      const track = { id, name: cmd.track?.name ?? `V${doc.videoTracks.length + 1}`, hidden: false, locked: false };
      return { patches: [{ op: 'insert', path: P('videoTracks'), index, value: track }], touched: [], created: [`videoTracks/${id}`], where: { global: true } };
    }
    case 'set_video_track': {
      videoTrackOf(doc, cmd.track);
      const patches: Patch[] = [];
      for (const k of ['name', 'hidden', 'locked'] as const) if (cmd[k] !== undefined) patches.push({ op: 'set', path: P('videoTracks', cmd.track, k), value: cmd[k] });
      if (!patches.length) throw new CommandError('empty', 'set_video_track без изменений');
      return { patches, touched: patches.map((p) => p.path.join('/')), where: { global: true } };
    }
    case 'move_video_track': {
      videoTrackOf(doc, cmd.track);
      return { patches: moveIn(doc.videoTracks, cmd.track, cmd.index, P('videoTracks')), touched: [`videoTracks/${cmd.track}`], where: { global: true } };
    }
    case 'remove_video_track': {
      const { index } = videoTrackOf(doc, cmd.track);
      unlockedTrack(doc, cmd.track);
      const shots = doc.shots.filter((x) => x.track === cmd.track);
      if (shots.length && !cmd.withShots) throw new CommandError('conflict', `на дорожке ${shots.length} шот(ов) — удали с withShots: true, чтобы убрать их вместе с ней`);
      const patches: Patch[] = [];
      // с конца: индексы ещё не съехали
      for (const sh of [...shots].reverse()) patches.push({ op: 'remove', path: P('shots'), index: doc.shots.indexOf(sh) }, ...ownerCleanup(doc, `shots/${sh.id}`));
      patches.push(...browserCleanup(doc, shots.map((sh) => `shot:${sh.id}`)));
      patches.push({ op: 'remove', path: P('videoTracks'), index }, ...ownerCleanup(doc, `videoTracks/${cmd.track}`));
      return { patches, touched: [], where: { global: true } };
    }

    case 'set_transition': {
      shotOf(doc, cmd.shot);
      const value = cmd.transition ? { type: cmd.transition.type, dur: cmd.transition.dur, params: cmd.transition.params ?? {} } : null;
      return { patches: [{ op: 'set', path: P('shots', cmd.shot, 'transition'), value }], touched: [`shots/${cmd.shot}/transition`], where: where(cmd.shot) };
    }

    /* ─── слои ─── */
    case 'add_layer': {
      const { shot } = shotOf(doc, cmd.shot);
      const spec = getSpec('layer', cmd.layer.type);
      if (!spec) throw new CommandError('invalid', `неизвестный тип слоя «${cmd.layer.type}»`);
      if (spec.hidden) throw new CommandError('invalid', `тип слоя «${spec.label}» пока не готов`);
      const id = cmd.layer.id ?? ctx.newId('l');
      const layer = makeLayer(id, cmd.layer.type, cmd.layer.name, cmd.layer.params ?? {});
      layer.parent = cmd.layer.parent ?? null;
      layer.source = cmd.layer.source ?? null;
      const index = Math.min(cmd.index ?? shot.layers.length, shot.layers.length);
      return { patches: [{ op: 'insert', path: P('shots', shot.id, 'layers'), index, value: layer }], touched: [], created: [`shots/${shot.id}/layers/${id}`], where: where(shot.id, id) };
    }
    case 'remove_layer': {
      const { shot } = shotOf(doc, cmd.shot);
      const { index } = layerOf(shot, cmd.layer);
      const unparent: Patch[] = shot.layers.filter((l) => l.parent === cmd.layer).map((l) => ({ op: 'set', path: P('shots', shot.id, 'layers', l.id, 'parent'), value: null }));
      return { patches: [...unparent, { op: 'remove', path: P('shots', shot.id, 'layers'), index }, ...ownerCleanup(doc, `shots/${shot.id}/layers/${cmd.layer}`)], touched: [], where: where(shot.id, cmd.layer) };
    }
    case 'set_layer': {
      const { shot } = shotOf(doc, cmd.shot);
      layerOf(shot, cmd.layer);
      const patches: Patch[] = [];
      for (const k of ['name', 'enabled', 'parent', 'source'] as const) if (cmd[k] !== undefined) patches.push({ op: 'set', path: P('shots', shot.id, 'layers', cmd.layer, k), value: cmd[k] });
      if (!patches.length) throw new CommandError('empty', 'set_layer без изменений');
      return { patches, touched: patches.map((p) => p.path.join('/')), where: where(shot.id, cmd.layer) };
    }
    case 'move_layer': {
      const { shot } = shotOf(doc, cmd.shot);
      return { patches: moveIn(shot.layers, cmd.layer, cmd.index, P('shots', shot.id, 'layers')), touched: [], where: where(shot.id, cmd.layer) };
    }

    /* ─── стек ─── */
    case 'add_stack': {
      const st = stackOf(doc, cmd.target);
      const kind = stackKindFor(st.layer, cmd.item.type) as 'effect' | 'module' | 'animator' | 'material';
      const id = cmd.item.id ?? ctx.newId('fx');
      const item = makeInstance(kind, id, cmd.item.type, cmd.item.params ?? {}, cmd.item.preset);
      const index = Math.min(cmd.index ?? st.items.length, st.items.length);
      return { patches: [{ op: 'insert', path: st.segs, index, value: item }], touched: [], created: [`${st.segs.join('/')}/${id}`], where: where(st.shot, st.layer?.id) };
    }
    case 'remove_stack': {
      const st = stackOf(doc, cmd.target);
      const index = st.items.findIndex((i) => i.id === cmd.item);
      if (index < 0) throw new CommandError('not_found', `элемент стека «${cmd.item}» не найден`);
      return { patches: [{ op: 'remove', path: st.segs, index }, ...ownerCleanup(doc, `${st.segs.join('/')}/${cmd.item}`)], touched: [], where: where(st.shot, st.layer?.id) };
    }
    case 'move_stack': {
      const st = stackOf(doc, cmd.target);
      return { patches: moveIn(st.items, cmd.item, cmd.index, st.segs), touched: [], where: where(st.shot, st.layer?.id) };
    }
    case 'set_stack': {
      const st = stackOf(doc, cmd.target);
      if (!st.items.some((i) => i.id === cmd.item)) throw new CommandError('not_found', `элемент стека «${cmd.item}» не найден`);
      const path = [...st.segs, cmd.item, 'enabled'];
      return { patches: [{ op: 'set', path, value: cmd.enabled }], touched: [path.join('/')], where: where(st.shot, st.layer?.id) };
    }

    /* ─── параметры ─── */
    case 'set_param': {
      const info = paramOf(doc, cmd.target);
      const patches: Patch[] = info.param ? [{ op: 'set', path: [...info.segs, 'value'], value: cmd.value }] : [{ op: 'set', path: info.segs, value: makeParam(cmd.value) }];
      return { patches, touched: [cmd.target], where: where(info.shot, info.layer) };
    }
    case 'set_expr': {
      const info = paramOf(doc, cmd.target);
      if (cmd.expr !== null) {
        if (info.spec && !isAnimatable(info.spec)) throw new CommandError('invalid', `«${info.spec.label}» не анимируется — выражение не применить`);
        const err = checkExpr(cmd.expr);
        if (err) throw new CommandError('invalid', `ошибка в выражении: ${err}`);
      }
      const { patches } = ensureParam(info, 0);
      patches.push({ op: 'set', path: [...info.segs, 'expr'], value: cmd.expr });
      return { patches, touched: [cmd.target], where: where(info.shot, info.layer) };
    }
    case 'reset_param': {
      const info = paramOf(doc, cmd.target);
      if (!info.param) return { patches: [], touched: [], where: where(info.shot, info.layer) };
      return { patches: [{ op: 'unset', path: info.segs }], touched: [cmd.target], where: where(info.shot, info.layer) };
    }
    case 'set_key': {
      const info = paramOf(doc, cmd.target);
      const { patches, param } = ensureParam(info, cmd.key.v);
      let keys = param.keys;
      const id = cmd.key.id ?? ctx.newId('k');
      const existing = keys.findIndex((k) => k.id === id);
      const prev = existing >= 0 ? keys[existing] : undefined;
      if (existing >= 0) {
        patches.push({ op: 'remove', path: [...info.segs, 'keys'], index: existing });
        keys = keys.filter((_, i) => i !== existing);
      }
      const key = mergeKey(id, cmd.key, prev);
      patches.push({ op: 'insert', path: [...info.segs, 'keys'], index: keyIndex(doc, keys, key.time), value: key });
      return { patches, touched: [cmd.target], where: where(info.shot, info.layer) };
    }
    case 'move_key': {
      const info = needParam(doc, cmd.target);
      const i = info.param.keys.findIndex((k) => k.id === cmd.key);
      if (i < 0) throw new CommandError('not_found', `ключ «${cmd.key}» не найден`);
      const rest = info.param.keys.filter((_, j) => j !== i);
      return {
        patches: [
          { op: 'remove', path: [...info.segs, 'keys'], index: i },
          { op: 'insert', path: [...info.segs, 'keys'], index: keyIndex(doc, rest, cmd.time), value: { ...info.param.keys[i]!, time: cmd.time } },
        ],
        touched: [cmd.target], where: where(info.shot, info.layer),
      };
    }
    case 'delete_key': {
      const info = needParam(doc, cmd.target);
      const i = info.param.keys.findIndex((k) => k.id === cmd.key);
      if (i < 0) throw new CommandError('not_found', `ключ «${cmd.key}» не найден`);
      return { patches: [{ op: 'remove', path: [...info.segs, 'keys'], index: i }], touched: [cmd.target], where: where(info.shot, info.layer) };
    }
    case 'set_time_mode': {
      const segs = cmd.target.split('/');
      const comp = segs[0] === 'compositions' ? compOf(doc, segs[1]!) : null;
      const shot = comp ? null : shotOf(doc, segs[1]!).shot;
      const layer = segs[3] ? layerOf((comp ?? shot)!, segs[3]).layer : null;
      if (layer && layer.type !== 'media' && layer.type !== 'comp') throw new CommandError('invalid', '«Время» есть только у шота и у слоёв «Медиа» и «Композиция»');
      const params = layer ? layer.params : shot!.params;
      const cur = params.timeMode?.value === 'remap' ? 'remap' : 'speed';
      if (cur === cmd.mode) throw new CommandError('empty', `режим уже «${cmd.mode === 'remap' ? 'Ремап' : 'Скорость'}»`);
      const tc = at(doc);
      const ectx = evalContext(doc);
      // начало слоя: шот (или ноль композиции) плюс его собственный сдвиг
      const a = (shot ? resolveTime(tc, shot.start) : 0) + (layer?.localOrigin ?? 0);
      const len = Math.max(1e-3, (layer?.localRange?.end ?? (shot ? resolveTime(tc, shot.end) : comp!.duration)) - a);
      const base = P(...segs, 'params');
      const num0 = (p: ParamT | undefined, d: number) => (typeof p?.value === 'number' ? p.value : d);
      const r6 = (x: number) => Math.round(x * 1e6) / 1e6;
      // значения и ручки — точнее микросекунды: иначе на ровной границе кадра ремап берёт соседний кадр
      const r9 = (x: number) => Math.round(x * 1e9) / 1e9;
      const toKeys = (list: PlainKey[], scale = 1): KeyT[] => list.map((k) => ({
        id: ctx.newId('k'), time: { s: r6(a + k.s) }, v: r9(k.v * scale), ease: k.ease,
        ...(k.in ? { in: [r9(k.in[0]), Math.max(-10, Math.min(10, r9(k.in[1])))] as [number, number] } : {}),
        ...(k.out ? { out: [r9(k.out[0]), Math.max(-10, Math.min(10, r9(k.out[1])))] as [number, number] } : {}),
      }));
      const patches: Patch[] = [{ op: 'set', path: [...base, 'timeMode'], value: { ...makeParam(cmd.mode) } }];
      const setParam = (name: string, value: ParamT) => patches.push({ op: 'set', path: [...base, name], value });
      const owner = cmd.target;
      // у композиции «С какого момента» прибавляется и к ремапу, у медиа ремап — сам момент файла
      const plus = layer?.type === 'comp';
      if (cmd.mode === 'remap') {
        // ремап = время источника: у медиа — момент файла (с началом), у шота — момент шота от его начала (без сдвига)
        const sp = params.speed ?? makeParam(100);
        const w = timeWarp(ectx, { speed: sp }, owner, a);
        const start = layer && !plus ? num0(params.start, 0) : 0;
        const R = (x: number) => start + (w ? w(x) : x);
        const speed = (x: number) => { const v = evaluateParam(ectx, sp, a + x, `${owner}/params/speed`); return typeof v === 'number' ? v / 100 : 1; };
        const times = [0, len, ...sp.keys.map((k) => resolveTime(tc, k.time) - a).filter((x) => x > 0 && x < len)];
        const keys = toKeys(speedToRemap(times, R, speed));
        setParam('remap', { ...makeParam(keys[0]?.v ?? start), keys });
      } else {
        const rp = params.remap ?? makeParam(0);
        const R = (x: number) => { const v = evaluateParam(ectx, rp, a + x, `${owner}/params/remap`); return typeof v === 'number' ? v : 0; };
        const rk = rp.keys.map((k) => ({ s: resolveTime(tc, k.time) - a, v: typeof k.v === 'number' ? k.v : 0, ease: k.ease }));
        const keys = toKeys(rk.length ? remapToSpeed(rk.length === 1 ? [rk[0]!, { ...rk[0]!, s: len }] : rk, R) : [{ s: 0, v: 0, ease: 'hold' }], 100);
        // одна и та же скорость везде — без ключей
        const flat = keys.every((k) => k.v === keys[0]!.v);
        setParam('speed', flat ? makeParam(keys[0]?.v ?? 100) : { ...makeParam(keys[0]?.v ?? 100), keys });
        // скорость считает от начала: у медиа — «Начало в файле», у шота — сдвиг времени сцены
        if (plus) setParam('start', makeParam(r6(num0(params.start, 0) + R(0))));
        else if (layer) setParam('start', makeParam(r6(Math.max(0, R(0)))));
        else setParam('timeOffset', makeParam(r6(num0(params.timeOffset, 0) + R(0))));
      }
      return { patches, touched: patches.map((p) => p.path.join('/')), where: where((comp ?? shot)!.id, layer?.id) };
    }
    case 'set_keys': {
      const info = paramOf(doc, cmd.target);
      const tc = at(doc);
      const keys: KeyT[] = cmd.keys
        .map((k) => mergeKey(k.id ?? ctx.newId('k'), k, undefined))
        .sort((a, b) => resolveTime(tc, a.time) - resolveTime(tc, b.time));
      if (new Set(keys.map((k) => k.id)).size !== keys.length) throw new CommandError('invalid', 'повторяющиеся id ключей');
      const { patches } = ensureParam(info, keys[0]?.v ?? 0);
      patches.push({ op: 'set', path: [...info.segs, 'keys'], value: keys });
      return { patches, touched: [cmd.target], where: where(info.shot, info.layer) };
    }
    case 'add_behavior': {
      const info = paramOf(doc, cmd.target);
      if (!getSpec('behavior', cmd.behavior.type)) throw new CommandError('invalid', `неизвестное поведение «${cmd.behavior.type}»`);
      const { patches, param } = ensureParam(info, 0);
      const b: BehaviorT = { id: cmd.behavior.id ?? ctx.newId('b'), type: cmd.behavior.type, enabled: true, params: cmd.behavior.params ?? {} };
      if (param.behaviors.some((x) => x.id === b.id)) throw new CommandError('invalid', `поведение «${b.id}» уже есть`);
      patches.push({ op: 'insert', path: [...info.segs, 'behaviors'], index: param.behaviors.length, value: b });
      return { patches, touched: [cmd.target], where: where(info.shot, info.layer) };
    }
    case 'set_behavior': {
      const info = needParam(doc, cmd.target);
      const b = behaviorOf(info.param, cmd.behavior);
      const patches: Patch[] = [];
      if (cmd.enabled !== undefined) patches.push({ op: 'set', path: [...info.segs, 'behaviors', b.id, 'enabled'], value: cmd.enabled });
      for (const [k, v] of Object.entries(cmd.params ?? {})) patches.push({ op: 'set', path: [...info.segs, 'behaviors', b.id, 'params', k], value: v });
      if (!patches.length) throw new CommandError('empty', 'set_behavior без изменений');
      return { patches, touched: [cmd.target], where: where(info.shot, info.layer) };
    }
    case 'remove_behavior': {
      const info = needParam(doc, cmd.target);
      const b = behaviorOf(info.param, cmd.behavior);
      return { patches: [{ op: 'remove', path: [...info.segs, 'behaviors'], index: b.index }], touched: [cmd.target], where: where(info.shot, info.layer) };
    }

    /* ─── звук и сетка ─── */
    case 'add_audio_track': {
      const id = cmd.track?.id ?? ctx.newId('at');
      const index = Math.min(cmd.index ?? doc.audioTracks.length, doc.audioTracks.length);
      const track = { id, name: cmd.track?.name ?? `A${doc.audioTracks.length + 1}`, gain: 1, muted: false };
      return { patches: [{ op: 'insert', path: P('audioTracks'), index, value: track }], touched: [], created: [`audioTracks/${id}`], where: { global: true } };
    }
    case 'set_audio_track': {
      audioTrackOf(doc, cmd.track);
      const patches: Patch[] = [];
      for (const k of ['name', 'gain', 'muted'] as const) if (cmd[k] !== undefined) patches.push({ op: 'set', path: P('audioTracks', cmd.track, k), value: cmd[k] });
      if (!patches.length) throw new CommandError('empty', 'set_audio_track без изменений');
      return { patches, touched: patches.map((p) => p.path.join('/')), where: { global: true } };
    }
    case 'move_audio_track': {
      audioTrackOf(doc, cmd.track);
      return { patches: moveIn(doc.audioTracks, cmd.track, cmd.index, P('audioTracks')), touched: [`audioTracks/${cmd.track}`], where: { global: true } };
    }
    case 'remove_audio_track': {
      const { index } = audioTrackOf(doc, cmd.track);
      const clips = doc.audio.filter((a) => a.track === cmd.track);
      if (clips.length && !cmd.withClips) throw new CommandError('conflict', `на дорожке ${clips.length} клип(ов) — удали с withClips: true, чтобы убрать их вместе с ней`);
      const patches: Patch[] = [];
      for (const c of [...clips].reverse()) patches.push(...removeClip(doc, c.id)); // с конца: индексы ещё не съехали
      patches.push({ op: 'remove', path: P('audioTracks'), index }, ...ownerCleanup(doc, `audioTracks/${cmd.track}`));
      return { patches, touched: [], where: { global: true } };
    }
    case 'add_audio': {
      const c = cmd.clip;
      const patches: Patch[] = [];
      const created: string[] = [];
      let track = c.track;
      if (track) audioTrackOf(doc, track);
      else {
        track = ctx.newId('at');
        patches.push({ op: 'insert', path: P('audioTracks'), index: doc.audioTracks.length, value: { id: track, name: `A${doc.audioTracks.length + 1}`, gain: 1, muted: false } });
        created.push(`audioTracks/${track}`);
      }
      humanFile(ctx, doc, c.file);
      if (c.link) shotOf(doc, c.link);
      const id = c.id ?? ctx.newId('a');
      const clip = { id, track, name: c.name, file: c.file, role: c.role, offset: c.offset ?? 0, in: c.in ?? 0, dur: c.dur ?? null, gain: c.gain ?? 1, muted: false, fadeIn: 0, fadeOut: 0, analysis: null, link: c.link ?? null };
      patches.push({ op: 'insert', path: P('audio'), index: doc.audio.length, value: clip });
      created.push(`audio/${id}`);
      return { patches, touched: [], created, where: { global: true } };
    }
    case 'set_audio': {
      audioClipOf(doc, cmd.clip);
      if (cmd.track !== undefined) audioTrackOf(doc, cmd.track);
      humanFile(ctx, doc, cmd.file);
      if (cmd.link) shotOf(doc, cmd.link);
      const patches: Patch[] = [];
      for (const k of ['track', 'name', 'file', 'role', 'offset', 'in', 'dur', 'gain', 'muted', 'fadeIn', 'fadeOut', 'link'] as const) if (cmd[k] !== undefined) patches.push({ op: 'set', path: P('audio', cmd.clip, k), value: cmd[k] });
      if (!patches.length) throw new CommandError('empty', 'set_audio без изменений');
      return { patches, touched: patches.map((p) => p.path.join('/')), where: { global: true } };
    }
    case 'split_audio': {
      const { clip, index } = audioClipOf(doc, cmd.clip);
      const a = clip.offset + clip.in, end = clip.dur === null ? Infinity : a + clip.dur;
      if (!(cmd.at > a + 1e-6 && cmd.at < end - 1e-6)) throw new CommandError('invalid', `точка разреза ${cmd.at} вне клипа ${clip.id}`);
      const id = cmd.newId ?? ctx.newId('a');
      const leftDur = r4(cmd.at - a);
      const rightDur = clip.dur === null ? null : r4(end - cmd.at);
      const right = {
        ...structuredClone(clip), id, in: r4(cmd.at - clip.offset), dur: rightDur,
        fadeIn: 0, fadeOut: rightDur === null ? clip.fadeOut : Math.min(clip.fadeOut, rightDur),
      };
      const patches: Patch[] = [
        { op: 'set', path: P('audio', clip.id, 'dur'), value: leftDur },
        { op: 'set', path: P('audio', clip.id, 'fadeOut'), value: 0 },
        { op: 'set', path: P('audio', clip.id, 'fadeIn'), value: Math.min(clip.fadeIn, leftDur) },
        { op: 'insert', path: P('audio'), index: index + 1, value: right },
      ];
      return { patches, touched: [`audio/${clip.id}`], created: [`audio/${id}`], where: { global: true } };
    }
    /* ─── медиа ─── */
    /* ─── браузер проекта ─── */
    case 'add_folder': {
      humanOnly(ctx, 'папки создаёт человек');
      const parent = cmd.parent ?? null;
      if (parent) folderOf(doc, parent);
      const id = cmd.id ?? ctx.newId('fld');
      const folder = { id, name: cmd.name.trim() || 'Папка', tab: cmd.tab ?? 'all', parent, items: [] as string[] };
      return { patches: [{ op: 'insert', path: P('browser', 'folders'), index: doc.browser.folders.length, value: folder }], touched: [], where: { global: true } };
    }
    case 'rename_folder': {
      humanOnly(ctx, 'папки переименовывает человек');
      const { folder } = folderOf(doc, cmd.folder);
      if (folder.name === cmd.name) throw new CommandError('empty', 'у папки уже такое имя');
      return { patches: [{ op: 'set', path: P('browser', 'folders', folder.id, 'name'), value: cmd.name }], touched: [], where: { global: true } };
    }
    case 'remove_folder': {
      humanOnly(ctx, 'папки убирает человек');
      const { folder, index } = folderOf(doc, cmd.folder);
      const patches: Patch[] = [];
      // подпапки и содержимое поднимаются на уровень выше — ничего не пропадает
      for (const f of doc.browser.folders) if (f.parent === folder.id) patches.push({ op: 'set', path: P('browser', 'folders', f.id, 'parent'), value: folder.parent });
      if (folder.parent && folder.items.length) patches.push({ op: 'set', path: P('browser', 'folders', folder.parent, 'items'), value: [...folderOf(doc, folder.parent).folder.items, ...folder.items] });
      patches.push({ op: 'remove', path: P('browser', 'folders'), index });
      return { patches, touched: [], where: { global: true } };
    }
    case 'set_folder_color': {
      humanOnly(ctx, 'цвет папки задаёт человек');
      const { folder } = folderOf(doc, cmd.folder);
      if ((folder.color ?? null) === (cmd.color ? cmd.color.toLowerCase() : null)) throw new CommandError('empty', 'у папки уже такой цвет');
      return { patches: [cmd.color ? { op: 'set', path: P('browser', 'folders', folder.id, 'color'), value: cmd.color.toLowerCase() } : { op: 'unset', path: P('browser', 'folders', folder.id, 'color') }], touched: [], where: { global: true } };
    }
    case 'move_folder': {
      humanOnly(ctx, 'папки двигает человек');
      const { folder } = folderOf(doc, cmd.folder);
      if (cmd.parent) {
        if (folderTree(doc, folder.id).has(cmd.parent)) throw new CommandError('invalid', 'папку нельзя положить в саму себя или в свою подпапку');
        folderOf(doc, cmd.parent);
      }
      if (folder.parent === cmd.parent) throw new CommandError('empty', 'папка уже здесь');
      return { patches: [{ op: 'set', path: P('browser', 'folders', folder.id, 'parent'), value: cmd.parent }], touched: [], where: { global: true } };
    }
    case 'move_to_folder': {
      humanOnly(ctx, 'элементы раскладывает человек');
      const items = [...new Set(cmd.items)];
      const target = cmd.folder ? folderOf(doc, cmd.folder).folder : null;
      for (const i of items) browserItem(doc, i);
      const patches: Patch[] = [];
      // сначала вынимаем из прежних папок (в том числе из целевой — порядок элементов задаётся этой командой), потом кладём
      const moved = new Map<string, string[]>();
      for (const f of doc.browser.folders) moved.set(f.id, f.items);
      for (const f of doc.browser.folders) { const keep = (moved.get(f.id) ?? []).filter((i) => !items.includes(i)); if (keep.length !== f.items.length) moved.set(f.id, keep); }
      if (target) moved.set(target.id, [...(moved.get(target.id) ?? []), ...items]);
      for (const f of doc.browser.folders) { const next = moved.get(f.id)!; if (next.length !== f.items.length || next.some((v, i) => v !== f.items[i])) patches.push({ op: 'set', path: P('browser', 'folders', f.id, 'items'), value: next }); }
      if (!patches.length) throw new CommandError('empty', 'всё уже лежит там');
      return { patches, touched: [], where: { global: true } };
    }
    case 'nest_shot': {
      humanOnly(ctx, 'вложение шотов задаёт человек');
      if (cmd.parent === cmd.child) throw new CommandError('invalid', 'шот нельзя вложить в самого себя');
      if (!doc.shots.some((s) => s.id === cmd.parent)) throw new CommandError('not_found', `шот «${cmd.parent}» не найден`);
      if (!doc.shots.some((s) => s.id === cmd.child)) throw new CommandError('not_found', `шот «${cmd.child}» не найден`);
      if (doc.browser.nests.some((n) => n.parent === cmd.parent && n.child === cmd.child)) throw new CommandError('conflict', 'этот шот уже вложен');
      // child не должен содержать parent (прямо или через других) — иначе получится круг
      const below = new Set([cmd.child]);
      for (let grew = true; grew;) { grew = false; for (const n of doc.browser.nests) if (below.has(n.parent) && !below.has(n.child)) { below.add(n.child); grew = true; } }
      if (below.has(cmd.parent)) throw new CommandError('conflict', 'получится круг: вкладываемый шот уже содержит этот');
      return { patches: [{ op: 'insert', path: P('browser', 'nests'), index: doc.browser.nests.length, value: { parent: cmd.parent, child: cmd.child } }], touched: [], where: { global: true } };
    }
    case 'unnest_shot': {
      humanOnly(ctx, 'вложение шотов убирает человек');
      const index = doc.browser.nests.findIndex((n) => n.parent === cmd.parent && n.child === cmd.child);
      if (index < 0) throw new CommandError('not_found', 'такого вложения нет');
      return { patches: [{ op: 'remove', path: P('browser', 'nests'), index }], touched: [], where: { global: true } };
    }
    case 'add_audio_asset': {
      if (ctx.author === 'claude') throw new CommandError('not_granted', 'файлы добавляет человек');
      if (doc.audioAssets.some((asset) => asset.file === cmd.asset.file)) throw new CommandError('conflict', 'файл уже импортирован');
      return { patches: [{ op: 'insert', path: P('audioAssets'), index: doc.audioAssets.length, value: cmd.asset }], touched: [], where: { global: true } };
    }
    case 'add_media': {
      if (ctx.author === 'claude') throw new CommandError('not_granted', 'файлы медиа добавляет человек (импорт); бери уже добавленные из get_project');
      const id = cmd.media.id ?? ctx.newId('m');
      return { patches: [{ op: 'insert', path: P('media'), index: doc.media.length, value: { ...cmd.media, id } }], touched: [], created: [`media/${id}`], where: { global: true } };
    }
    case 'set_media_source': {
      const { media } = mediaOf(doc, cmd.media);
      if (ctx.author === 'claude') throw new CommandError('not_granted', 'FPS и кодировку записи подтверждает человек');
      const patches: Patch[] = [];
      if (cmd.fps !== undefined) {
        if (media.kind !== 'video' && media.kind !== 'sequence' && media.kind !== 'camtrack') throw new CommandError('invalid', 'FPS задаётся только у видео, последовательности и трека камеры');
        const frames = media.kind === 'sequence' ? media.seq!.count : media.kind === 'camtrack' ? media.cam!.frames : Math.max(1, Math.round((media.dur ?? 0) * (media.fps ?? cmd.fps)));
        patches.push({ op: 'set', path: P('media', media.id, 'fps'), value: cmd.fps }, { op: 'set', path: P('media', media.id, 'dur'), value: frames / cmd.fps });
        if (media.timing) patches.push({ op: 'set', path: P('media', media.id, 'timing', 'fpsSource'), value: 'user' }, { op: 'set', path: P('media', media.id, 'timing', 'rate'), value: null });
      }
      if (cmd.depthMode !== undefined || cmd.depthScale !== undefined) {
        if (!media.depth) throw new CommandError('invalid', 'у файла нет описания глубины');
        if (cmd.depthMode !== undefined) patches.push({ op: 'set', path: P('media', media.id, 'depth', 'mode'), value: cmd.depthMode }, { op: 'set', path: P('media', media.id, 'depth', 'modeSource'), value: 'user' });
        if (cmd.depthScale !== undefined) patches.push({ op: 'set', path: P('media', media.id, 'depth', 'scale'), value: cmd.depthScale }, { op: 'set', path: P('media', media.id, 'depth', 'scaleSource'), value: 'user' });
      }
      if (!patches.length) throw new CommandError('empty', 'set_media_source без изменений');
      return { patches, touched: patches.map((p) => p.path.join('/')), where: { global: true } };
    }
    case 'set_comp_sync': {
      const comp = compOf(doc, cmd.comp);
      if (cmd.sync === null) {
        if (!comp.sync) throw new CommandError('empty', 'синхронизация и так выключена');
        return { patches: [{ op: 'unset', path: P('compositions', comp.id, 'sync') }], touched: [`compositions/${comp.id}/sync`], where: { global: true } };
      }
      const display = cmd.sync.display;
      if (display !== null && comp.layers.find((l) => l.id === display)?.type !== 'media') throw new CommandError('invalid', 'ведущий слой — слой «Медиа» этой композиции');
      const value = { display, phase: cmd.sync.phase, phaseSource: cmd.sync.phaseSource ?? 'user' };
      if (JSON.stringify(value) === JSON.stringify(comp.sync)) throw new CommandError('empty', 'синхронизация не изменилась');
      return { patches: [{ op: 'set', path: P('compositions', comp.id, 'sync'), value }], touched: [`compositions/${comp.id}/sync`], where: { global: true } };
    }
    case 'set_media': {
      mediaOf(doc, cmd.media);
      if (cmd.file !== undefined && ctx.author === 'claude') throw new CommandError('not_granted', 'файл медиа указывает человек');
      const patches: Patch[] = [];
      for (const k of ['name', 'file'] as const) if (cmd[k] !== undefined) patches.push({ op: 'set', path: P('media', cmd.media, k), value: cmd[k] });
      if (!patches.length) throw new CommandError('empty', 'set_media без изменений');
      return { patches, touched: patches.map((p) => p.path.join('/')), where: { global: true } };
    }
    case 'remove_media': {
      const { index } = mediaOf(doc, cmd.media);
      const users: { root: string; owner: string; layer: string; at: number }[] = [];
      // в сцене — с последнего слоя: индексы ещё не съехали
      const scan = (root: string, sc: { id: string; layers: LayerT[] }) => {
        for (let i = sc.layers.length - 1; i >= 0; i--) if (sc.layers[i]!.source === `media:${cmd.media}`) users.push({ root, owner: sc.id, layer: sc.layers[i]!.id, at: i });
      };
      for (const s of doc.shots) scan('shots', s);
      for (const c of doc.compositions) scan('compositions', c);
      if (users.length && !cmd.withLayers) throw new CommandError('conflict', `файл используют слои (${users.length}) — удали с withLayers: true, чтобы убрать и их`);
      const patches: Patch[] = [];
      for (const u of users) {
        if (u.root === 'shots') unlockedTrack(doc, doc.shots.find((s) => s.id === u.owner)!.track);
        else for (const a of compOf(doc, u.owner).audio ?? []) if (a.link === u.layer) patches.push({ op: 'set', path: P('compositions', u.owner, 'audio', a.id, 'link'), value: null });
        // слои с конца сцены: индексы не съезжают
        patches.push({ op: 'remove', path: P(u.root, u.owner, 'layers'), index: u.at }, ...ownerCleanup(doc, `${u.root}/${u.owner}/layers/${u.layer}`));
      }
      patches.push({ op: 'remove', path: P('media'), index }, ...ownerCleanup(doc, `media/${cmd.media}`), ...browserCleanup(doc, [`media:${cmd.media}`]));
      return { patches, touched: [], where: { global: true } };
    }
    case 'remove_audio': {
      audioClipOf(doc, cmd.clip);
      return { patches: removeClip(doc, cmd.clip), touched: [], where: { global: true } };
    }
    case 'set_analysis': {
      audioClipOf(doc, cmd.clip);
      const patches: Patch[] = [];
      if (!cmd.analysis && doc.grid.source === cmd.clip) patches.push({ op: 'set', path: P('grid', 'source'), value: 'manual' });
      patches.push({ op: 'set', path: P('audio', cmd.clip, 'analysis'), value: cmd.analysis });
      return { patches, touched: [`audio/${cmd.clip}/analysis`], where: { global: true } };
    }
    case 'set_onsets': {
      const { clip: tr } = audioClipOf(doc, cmd.clip);
      if (!tr.analysis) throw new CommandError('invalid', `клип «${tr.name}» не анализировался — сначала запусти анализ`);
      const times = [...cmd.times].filter((x) => x >= 0).sort((a, b) => a - b).map((x) => Math.round(x * 10000) / 10000);
      const patches: Patch[] = [{ op: 'set', path: P('audio', cmd.clip, 'analysis', 'onsets', cmd.band), value: times }];
      const edited = tr.analysis.edited ?? [];
      if (!edited.includes(cmd.band)) patches.push({ op: 'set', path: P('audio', cmd.clip, 'analysis', 'edited'), value: [...edited, cmd.band] });
      return { patches, touched: [`audio/${cmd.clip}/analysis`], where: { global: true } };
    }
    case 'apply_analysis_grid': {
      const { clip: tr } = audioClipOf(doc, cmd.clip);
      if (!tr.analysis) throw new CommandError('invalid', `клип «${tr.name}» не анализировался — сначала запусти анализ`);
      const g = { bpm: tr.analysis.bpm, downbeat: Math.max(0, tr.analysis.downbeat + tr.offset), beatsPerBar: tr.analysis.beatsPerBar, source: tr.id };
      return { patches: [{ op: 'set', path: P('grid'), value: g }], touched: ['grid'], where: { global: true } };
    }
    case 'set_grid': {
      const patches: Patch[] = [];
      for (const k of ['bpm', 'downbeat', 'beatsPerBar'] as const) if (cmd[k] !== undefined) patches.push({ op: 'set', path: P('grid', k), value: cmd[k] });
      if (cmd.manual) patches.push({ op: 'set', path: P('grid', 'source'), value: 'manual' });
      if (!patches.length) throw new CommandError('empty', 'set_grid без изменений');
      return { patches, touched: ['grid'], where: { global: true } };
    }

    /* ─── метки ─── */
    case 'add_marker': {
      const m = cmd.marker;
      const id = m.id ?? ctx.newId('m');
      const marker = { id, time: m.time, name: m.name ?? '', color: m.color ?? '#E6E7EA', kind: m.kind ?? 'user' };
      return { patches: [{ op: 'insert', path: P('markers'), index: doc.markers.length, value: marker }], touched: [], created: [`markers/${id}`], where: { global: true } };
    }
    case 'set_marker': {
      if (!doc.markers.some((m) => m.id === cmd.marker)) throw new CommandError('not_found', `метка «${cmd.marker}» не найдена`);
      const patches: Patch[] = [];
      for (const k of ['time', 'name', 'color', 'kind'] as const) if (cmd[k] !== undefined) patches.push({ op: 'set', path: P('markers', cmd.marker, k), value: cmd[k] });
      if (!patches.length) throw new CommandError('empty', 'set_marker без изменений');
      const touched = [`markers/${cmd.marker}`];
      // метка уехала — шоты, чьи края к ней привязаны, уехали сами (ссылка), а то, что держится за их картинку, нужно подтянуть:
      // оба края на метке — шот сдвинулся, ключи и звук едут с ним (как move_shot); один край — подрезка, звук кончается/начинается
      // на новой границе (как set_shot). Отдельная музыка и клипы без привязки к метке не трогаются.
      if (cmd.time !== undefined) {
        const tcOld = at(doc);
        const tcNew = timeContext({ grid: doc.grid, markers: doc.markers.map((m) => (m.id === cmd.marker ? { ...m, time: cmd.time! } : m)) });
        const selfMoved = (t: TimeRefT) => Math.abs(resolveTime(tcNew, t) - resolveTime(tcOld, t)) > 1e-9;
        for (const shot of doc.shots) {
          const a0 = resolveTime(tcOld, shot.start), b0 = resolveTime(tcOld, shot.end);
          const a1 = resolveTime(tcNew, shot.start), b1 = resolveTime(tcNew, shot.end);
          const da = a1 - a0, db = b1 - b0;
          if (!(Math.abs(da) > 1e-9 || Math.abs(db) > 1e-9)) continue;
          if (Math.abs(da - db) < 1e-9) {
            const moved = moveContentPatches(doc, shot, da, { selfMoved });
            patches.push(...moved.patches);
            touched.push(...moved.touched);
          } else {
            const trimmed = retrimPatches(doc, shot, a0, a1, b1);
            patches.push(...trimmed);
            touched.push(...trimmed.map((p) => p.path.join('/')));
          }
        }
      }
      return { patches, touched, where: { global: true } };
    }
    case 'remove_marker': {
      const index = doc.markers.findIndex((m) => m.id === cmd.marker);
      if (index < 0) throw new CommandError('not_found', `метка «${cmd.marker}» не найдена`);
      const refs = markerRefs(doc, cmd.marker);
      if (refs.length && !cmd.detach) throw new CommandError('conflict', `к метке привязано ${refs.length}: ${refs.slice(0, 5).map((r) => r.path.join('/')).join(', ')} — удали с detach: true, чтобы перевести их в секунды`);
      const patches: Patch[] = refs.map((r) => ({ op: 'set', path: r.path, value: { s: Math.max(0, r.s) } }));
      patches.push({ op: 'remove', path: P('markers'), index }, ...ownerCleanup(doc, `markers/${cmd.marker}`));
      return { patches, touched: [], where: { global: true } };
    }

    /* ─── слова ─── */
    case 'set_words': {
      const tc = at(doc);
      const words = cmd.words
        .map((w) => ({ id: w.id ?? ctx.newId('w'), t: w.t, d: w.d, text: w.text, accent: w.accent ?? false, ...(w.line !== undefined ? { line: w.line } : {}) }))
        .sort((a, b) => resolveTime(tc, a.t) - resolveTime(tc, b.t));
      return { patches: [{ op: 'set', path: P('words'), value: words }], touched: ['words'], where: { global: true } };
    }
    case 'set_word': {
      if (!doc.words.some((w) => w.id === cmd.word)) throw new CommandError('not_found', `слово «${cmd.word}» не найдено`);
      const patches: Patch[] = [];
      for (const k of ['text', 'accent', 'd'] as const) if (cmd[k] !== undefined) patches.push({ op: 'set', path: P('words', cmd.word, k), value: cmd[k] });
      if (!patches.length) throw new CommandError('empty', 'set_word без изменений');
      return { patches, touched: [`words/${cmd.word}`], where: { global: true } };
    }
    case 'remove_word': {
      const index = doc.words.findIndex((w) => w.id === cmd.word);
      if (index < 0) throw new CommandError('not_found', `слово «${cmd.word}» не найдено`);
      return { patches: [{ op: 'remove', path: P('words'), index }], touched: [`words/${cmd.word}`], where: { global: true } };
    }
    case 'move_word': {
      if (!doc.words.some((w) => w.id === cmd.word)) throw new CommandError('not_found', `слово «${cmd.word}» не найдено`);
      const patches: Patch[] = [{ op: 'set', path: P('words', cmd.word, 't'), value: cmd.t }];
      if (cmd.d !== undefined) patches.push({ op: 'set', path: P('words', cmd.word, 'd'), value: cmd.d });
      return { patches, touched: [`words/${cmd.word}`], where: { global: true } };
    }

    /* ─── макросы и заметки ─── */
    case 'set_macro': {
      const m = cmd.macro;
      const existing = m.id ? doc.macros.find((x) => x.id === m.id) : undefined;
      if (existing) {
        const patches: Patch[] = [];
        for (const k of ['name', 'value', 'drives'] as const) if (m[k] !== undefined) patches.push({ op: 'set', path: P('macros', existing.id, k), value: m[k] });
        if (!patches.length) throw new CommandError('empty', 'set_macro без изменений');
        return { patches, touched: [`macros/${existing.id}`], where: { global: true } };
      }
      const id = m.id ?? ctx.newId('mac');
      const macro = { id, name: m.name ?? 'Макрос', value: m.value ?? 0.5, drives: m.drives ?? [] };
      return { patches: [{ op: 'insert', path: P('macros'), index: doc.macros.length, value: macro }], touched: [], created: [`macros/${id}`], where: { global: true } };
    }
    case 'remove_macro': {
      const index = doc.macros.findIndex((x) => x.id === cmd.macro);
      if (index < 0) throw new CommandError('not_found', `макрос «${cmd.macro}» не найден`);
      return { patches: [{ op: 'remove', path: P('macros'), index }, ...ownerCleanup(doc, `macros/${cmd.macro}`)], touched: [], where: { global: true } };
    }
    case 'add_note': {
      const id = cmd.note.id ?? ctx.newId('n');
      const note = { id, t: cmd.note.t, text: cmd.note.text, status: 'open' as const, author: ctx.author };
      return { patches: [{ op: 'insert', path: P('notes'), index: doc.notes.length, value: note }], touched: [], where: { note: true } };
    }
    case 'resolve_note': {
      if (!doc.notes.some((n) => n.id === cmd.note)) throw new CommandError('not_found', `заметка «${cmd.note}» не найдена`);
      return { patches: [{ op: 'set', path: P('notes', cmd.note, 'status'), value: cmd.status }], touched: [], where: { note: true } };
    }
  }
}
