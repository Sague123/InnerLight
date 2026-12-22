/**
 * Контракт аддона «Импорт HLAE Take»: что сканер отдаёт и что встроенный аддон InnerLight будет применять.
 * План — чистые данные (JSON), без файловых дескрипторов и без времени создания: один и тот же вход → тот же план.
 * Схема версионируется полем `schema`; меняется только через новую версию.
 */
import type { FovMode } from './cam.js';
import type { SamplePhase } from './clock.js';
import type { WorldTransform, SceneCamera } from './coords.js';
import type { DepthEncoding } from './depth.js';
import type { Issue } from './issues.js';

export const PLAN_SCHEMA = 'innerlight.hlae-import-plan/1' as const;

/** Роль прохода в композите. */
export const PASS_ROLES = [
  'beauty', 'world', 'players', 'weapons', 'viewmodel',
  'particles', 'particlesBlack', 'particlesWhite',
  'hud', 'hudBlack', 'hudWhite',
  'matte', 'depth', 'ignore', 'unknown',
] as const;
export type PassRole = (typeof PASS_ROLES)[number];

export const ROLE_LABELS: Record<PassRole, string> = {
  beauty: 'Кадр (normal)', world: 'Мир', players: 'Игроки', weapons: 'Оружие', viewmodel: 'Руки и оружие (viewmodel)',
  particles: 'Частицы', particlesBlack: 'Частицы на чёрном', particlesWhite: 'Частицы на белом',
  hud: 'HUD', hudBlack: 'HUD на чёрном', hudWhite: 'HUD на белом',
  matte: 'Маска', depth: 'Глубина', ignore: 'Не импортировать', unknown: 'Неизвестный проход',
};

export type SourceKind = 'video' | 'sequence' | 'audio' | 'camera' | 'aux';
/**
 * Откуда FPS: container — заголовок/метки видео; camera-timestamps — метки .cam; inherited-camera / inherited-video —
 * у последовательности своего FPS нет, взят у камеры / видео с той же длительностью (по числу кадров); user — вручную.
 */
export type FpsSource = 'container' | 'camera-timestamps' | 'video-in-take' | 'inherited-camera' | 'inherited-video' | 'user' | 'assumed';

/** Найденный файл или последовательность. Пути — абсолютные (fs), rel — от папки take, через «/». */
export interface SourceInfo {
  id: string;
  kind: SourceKind;
  /** Имя прохода: папка потока HLAE, имя файла или часть имени после имени take. */
  pass: string;
  /** Дочерняя настройка multi-потока HLAE (afxClassic, afxFfmpeg…), если есть. */
  setting: string | null;
  path: string;
  rel: string;
  format: string;
  codec: string | null;
  w: number | null;
  h: number | null;
  alpha: boolean | null;
  fps: number | null;
  fpsSource: FpsSource | null;
  /** Кадров по факту (видео — посчитано демуксером, последовательность — от первого до последнего номера). */
  frameCount: number | null;
  /** Последовательность: номер первого кадра в имени файла. */
  firstNumber: number | null;
  /** Последовательность: шаблон имени, напр. `%05d.exr` (как в ffmpeg). */
  pattern: string | null;
  /** Видео: время первого кадра в контейнере (start), с. */
  startTime: number | null;
  /** Видео: шаг меток контейнера (time_base) — точность исходного времени. */
  timeBase: [number, number] | null;
  duration: number | null;
  /** Пропущенные кадры (индексы от первого кадра, не номера файлов). */
  missing: number[];
  /** EXR: каналы и сжатие; канал глубины. */
  exr: { channels: string[]; compression: string; depthChannel: string | null; pixelType: string | null } | null;
  audio: { sampleRate: number; channels: number } | null;
  /** Другие варианты того же прохода (multi-поток HLAE): id источников. */
  alternates: string[];
  issues: Issue[];
}

export interface PassPlan {
  id: string;
  name: string;
  source: string;
  role: PassRole;
  roleSource: 'auto' | 'manual';
  /** Уверенность автоопределения 0…1 и почему. */
  confidence: number;
  reason: string;
  /**
   * Время take (с) кадра 0 прохода. HLAE пишет все потоки с одного кадра → 0 (aligned: первый кадр = начало take);
   * user — задано вручную (--stream-offset). Время старта в контейнере видео сюда не подставляется молча.
   */
  start: number;
  startSource: 'aligned' | 'user';
}

export interface CameraPlan {
  source: string;
  /** Абсолютный путь к .cam. */
  path: string;
  version: number;
  fovMode: FovMode;
  fps: number;
  nominalFps: number | null;
  frameCount: number;
  missing: number[];
  /** Соотношение сторон для пересчёта горизонтального FOV в вертикальный, и откуда оно. */
  aspect: number;
  aspectSource: string;
  /** Игровое время первой строки, с (в take это τ = start). */
  gameTime0: number;
  /** Время take первой строки, с (0, если не сдвинуто вручную). */
  start: number;
  world: WorldTransform;
  /** Камера на первом кадре в сцене InnerLight (для превью). */
  first: SceneCamera | null;
  /** Ключи камеры — по кадру источника, «стоп» между ними: без интерполяции снятых поз. */
  keys: 'hold-per-source-frame';
}

export interface DepthPlan {
  pass: string;
  encoding: DepthEncoding;
}

export type LayerKind = 'camera' | 'media' | 'solid' | 'insert-slot' | 'fx-combine' | 'audio' | 'null-group';
export type BlendMode = 'normal' | 'add' | 'multiply' | 'screen';

/** Слой будущей 3D-прекомпозиции. Список — сверху вниз, как на таймлайне. */
export interface LayerPlan {
  id: string;
  name: string;
  kind: LayerKind;
  role: PassRole | null;
  /** Источник (SourceInfo.id) для media/audio/camera. */
  source: string | null;
  /** Входы fx-combine (id слоёв-проходов), напр. particlesBlack + particlesWhite. */
  inputs: string[];
  /** Эффект, который нужен fx-combine (реализуется в ветке FX), напр. `hlae.particlesBW`. */
  fx: string | null;
  blend: BlendMode;
  visible: boolean;
  /** Слой несёт данные, а не картинку (глубина, маска): в кадр не идёт, используется привязкой, туманом, DOF. */
  data: boolean;
  /** Время: всё внутри прекомпа идёт от одного времени take; кадр источника — floor(τ · fps). Без смешивания кадров. */
  time: {
    clock: 'take'; fps: number | null;
    /** Время take кадра 0 потока, с. */
    start: number;
    frameBlend: 'nearest';
    /** self — кадр по τ (ведущий проход); display — кадр по интервалу показанного кадра ведущего прохода и фазе. */
    follow: 'self' | 'display';
  } | null;
  note: string | null;
}

export interface PrecompPlan {
  name: string;
  kind: '3d';
  w: number;
  h: number;
  /** FPS композиции = FPS проекта (≤ 240 в схеме InnerLight). FPS источника хранится отдельно и не подменяется. */
  fps: number;
  /** FPS ведущего прохода (кадр, который видит человек). */
  sourceFps: number | null;
  /** Длительность take в секундах источника (кадров / FPS источника). */
  duration: number;
  /** Скорость, при которой каждый кадр композиции — новый снятый кадр: fps / sourceFps (напр. 60/500 = 12 %). */
  fullFrameSpeed: number | null;
  layers: LayerPlan[];
  /** Куда добавлять новые 3D-объекты (текст, эмиттеры), чтобы они были за игроками и перед миром. */
  insertSlot: string;
  /** Формула сведения для человека: снизу вверх. */
  formula: string;
  requiresFx: string[];
  sync: SyncPlan;
}

/**
 * Как потоки take привязаны к показанному кадру. Ведущий проход — кадр, который видит человек; камера, глубина и
 * остальные проходы берут кадр по интервалу показанного кадра ведущего и фазе (см. clock.ts).
 */
export interface SyncPlan {
  /** id прохода (PassPlan.id) или null — нет картинки с FPS: всё по τ. */
  display: string | null;
  displayFps: number | null;
  phase: SamplePhase;
  /** default — не подтверждено (в файлах фазы нет); user — задано человеком. */
  phaseSource: 'default' | 'user';
  /** Потоки чаще ведущего: сколько их кадров на кадр ведущего. */
  finer: { id: string; fps: number; perDisplayFrame: number }[];
}

export interface ProxyPlan {
  source: string;
  reason: string;
  /** Прокси сохраняет все кадры и их нумерацию (время не меняется), уменьшает размер. */
  scale: number;
  keepsEveryFrame: true;
}

export interface TakePlan {
  id: string;
  name: string;
  dir: string;
  layout: 'hlae-folders' | 'flat-prefix' | 'single-folder';
  sources: SourceInfo[];
  passes: PassPlan[];
  camera: CameraPlan | null;
  depth: DepthPlan[];
  audio: string[];
  /**
   * Время take: fps и frameCount — ведущего прохода (кадр, который видит человек; «кадр k» в CLI), а без него — камеры.
   * duration — от 0 до конца самого длинного потока, с.
   */
  clock: { fps: number | null; fpsSource: FpsSource | null; frameCount: number; duration: number };
  precomp: PrecompPlan;
  proxies: ProxyPlan[];
  issues: Issue[];
}

export interface ImportOptions {
  /** FPS проекта (композиции). По умолчанию 60. FPS источников он не меняет. */
  projectFps?: number;
  /** FPS для последовательностей и take без камеры и видео — только если человек задал явно. */
  fps?: number;
  /** Соотношение сторон кадра, если ни один проход не дал размера. */
  aspect?: number;
  /** Ручные роли: ключ — имя прохода, `take/проход` или rel-путь источника. */
  assign?: Record<string, PassRole>;
  /** Ручной FPS и сдвиг по потокам (ключи как у assign; `camera` — камера). */
  streams?: Record<string, StreamOverride>;
  /** Ведущий проход (имя прохода), выбранный человеком; по умолчанию — world, иначе normal. */
  display?: string;
  /** Фаза кадров ведущего прохода относительно мелких потоков (если известна по настройке записи). */
  phase?: SamplePhase;
  /** Человек подтвердил режим и масштаб глубины как есть (без этого Depth Pick — предварительный). */
  depthConfirm?: boolean;
  /** Режим глубины, если человек знает, как писали (linear → radial, pyramidalLinear → planar). */
  depthMode?: DepthEncoding['mode'];
  /** Множитель значения глубины → юниты Source: для нормализованной — depthValMax записи; для EXR — если не 1. Задан — считается подтверждённым. */
  depthScale?: number;
  depthClamp?: { min: number | null; max: number | null };
  fovMode?: FovMode;
  world?: Partial<WorldTransform>;
  /** Считать выбранную папку одним take (не искать take внутри). */
  singleTake?: boolean;
}

export interface StreamOverride {
  fps?: number;
  /** Время take (с) кадра 0 потока. */
  offset?: number;
  /** То же в кадрах этого потока (по его FPS). */
  offsetFrames?: number;
}

export interface ImportPlan {
  schema: typeof PLAN_SCHEMA;
  root: string;
  options: Required<Pick<ImportOptions, 'projectFps'>> & ImportOptions;
  takes: TakePlan[];
  /** Файлы, не попавшие ни в один take. */
  unassigned: string[];
  issues: Issue[];
}
