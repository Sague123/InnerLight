import { z } from 'zod';
import { checkValue, getSpec, isAnimatable, stackKind, type NodeKind, type NodeSpec } from './registry.js';
import { bundledFont } from './text/bundled.js';

/** Версия схемы документа. При изменении — миграция в migrate.ts. */
export const SCHEMA_VERSION = 5 as const;

export const Id = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/, 'id: латиница, цифры, _ и -, начинается с буквы');
export const Author = z.enum(['user', 'claude']);

export const Vec = z.array(z.number()).min(1).max(4);
export const NumList = z.array(z.number()).max(4096);
export const Value = z.union([z.number(), z.array(z.number()).max(4096), z.string().max(10000), z.boolean()]);

/**
 * Время — одна система для ключей, шотов, слов, заметок:
 * секунды, доля от downbeat сетки (едет вместе с BPM) или метка + смещение (едет вместе с меткой).
 */
export const TimeRef = z.union([
  z.object({ s: z.number().min(0) }).strict(),
  z.object({ beat: z.number() }).strict(),
  z.object({ marker: Id, offset: z.number() }).strict(),
]);
/** Время метки не может ссылаться на другую метку — так не бывает циклов. */
export const MarkerTime = z.union([z.object({ s: z.number().min(0) }).strict(), z.object({ beat: z.number() }).strict()]);

/** Кривая от ключа до следующего: пресет, 'bezier' (по ручкам) или ступенька. */
export const Ease = z.enum(['linear', 'ease', 'ease-in', 'ease-out', 'anticipate', 'overshoot', 'hold', 'bezier']);

/**
 * Ручка скорости в долях отрезка между ключами: x — доля времени (0…1), y — доля пути значения (может выходить за 0…1 — замах, перелёт).
 * out — у ключа в начале отрезка, in — у ключа в конце; работают, когда у начального ключа ease = 'bezier'.
 */
export const Handle = z.tuple([z.number().min(0).max(1), z.number().min(-10).max(10)]);

/**
 * Ключ. in/out — ручки скорости (graph editor), broken — ручки ключа разорваны (иначе двигаются вместе).
 * sIn/sOut — пространственные ручки пути (для векторов: смещение от значения ключа), путь между ключами — кривая Безье.
 * Всё это добавлено позже и необязательно: старые ключи без ручек считаются как раньше.
 */
export const Key = z.object({
  id: Id, time: TimeRef, v: Value, ease: Ease,
  in: Handle.optional(), out: Handle.optional(), broken: z.boolean().optional(),
  sIn: z.array(z.number()).max(4).optional(), sOut: z.array(z.number()).max(4).optional(),
}).strict();

export const Behavior = z
  .object({ id: Id, type: z.string().min(1), enabled: z.boolean(), params: z.record(z.string(), Value) })
  .strict();

/** Параметр: базовое значение → ключи → поведения → выражение. */
export const Param = z
  .object({ value: Value, keys: z.array(Key), behaviors: z.array(Behavior), expr: z.string().max(2000).nullable() })
  .strict();

/** Элемент стека: эффект, модуль частиц или аниматор текста. */
export const Instance = z
  .object({
    id: Id, type: z.string().min(1), enabled: z.boolean(), params: z.record(z.string(), Param),
    /**
     * Элемент поставил пресет текста: '<пресет>/<часть>'. Повторное применение заменяет только такие элементы, поставленное человеком остаётся.
     * Добавлено позже и необязательно: в старых проектах его нет, версия схемы не менялась.
     */
    preset: z.string().min(1).max(120).optional(),
  })
  .strict();

/**
 * Время источника записи (видео, последовательность кадров, трек камеры): откуда метки и с какой точностью.
 * Исходные метки не округляются к FPS проекта и не привязываются к долям/меткам (это время внутри записи).
 * rate — FPS дробью, если известна точно (60000/1001); иначе null и расчёт по fps медиа (как измерено, 299.9999987).
 */
export const SourceTiming = z
  .object({
    origin: z.enum(['cam-time', 'container-pts', 'file-number']),
    rate: z.object({ num: z.number().int().positive(), den: z.number().int().positive() }).strict().nullable(),
    fpsSource: z.enum(['container', 'camera-timestamps', 'video-in-take', 'inherited-camera', 'inherited-video', 'user', 'guess']),
    /** Первая метка в исходных единицах (игровое время первой строки .cam, время первого кадра контейнера) — для показа и проверки. */
    firstStamp: z.number().nullable(),
    /** Шаг меток источника, с. */
    precision: z.number().positive(),
  })
  .strict();

/** Последовательность кадров: file — папка, pattern — имя кадра внутри неё (`%05d.tga`). Пропуски не заполняются копиями. */
export const SequenceInfo = z
  .object({
    pattern: z.string().min(1).max(260).regex(/%0?\d*d/, 'pattern: номер кадра как %05d'),
    /** Номер файла первого кадра. */
    first: z.number().int().min(0),
    /** Кадров от первого до последнего включительно (с пропусками). */
    count: z.number().int().positive(),
    /** Пропущенные кадры (индексы от первого), по возрастанию: вместо них показывается предыдущий. */
    missing: z.array(z.number().int().min(0)).max(1_000_000),
    format: z.enum(['png', 'tga', 'exr']),
  })
  .strict();

/** Трек камеры (.cam HLAE): позы читаются из файла, в документе — только как их понимать. */
export const CamTrackInfo = z
  .object({
    version: z.number().int().min(1),
    /** Смысл fov в файле: horizontal — горизонтальный FOV кадра; engine4x3 — FOV движка (только v1). */
    fovMode: z.enum(['horizontal', 'engine4x3']),
    /** Соотношение сторон кадра записи (для вертикального FOV). */
    aspect: z.number().positive(),
    /** Перевод мира Source в сцену: метров в юните и начало координат (юниты Source). */
    metersPerUnit: z.number().positive(),
    origin: z.tuple([z.number(), z.number(), z.number()]),
    /** Строк в файле и кадров записи (кадров больше, если строки пропущены). */
    rows: z.number().int().positive(),
    frames: z.number().int().positive(),
  })
  .strict();

/**
 * Карта глубины (float EXR) — данные, а не картинка: значения не нормализуются и не тонмапятся.
 * Режим и масштаб в файле HLAE не записаны: modeSource/scaleSource говорят, подтверждены ли они человеком.
 */
export const DepthInfo = z
  .object({
    kind: z.enum(['exr-float', 'normalized']),
    channel: z.string().min(1).max(100),
    pixelType: z.enum(['half', 'float', 'uint', '8bit', '10bit', 'unknown']),
    mode: z.enum(['radial', 'planar']),
    modeSource: z.enum(['default', 'user']),
    scale: z.number().positive(),
    scaleSource: z.enum(['assumed', 'unknown', 'user']),
    clampMin: z.number().nullable(),
    clampMax: z.number().nullable(),
  })
  .strict();

/**
 * Файл медиа: фото, GIF, видео, последовательность кадров или трек камеры. file — 'media/…' внутри папки проекта или путь ОС
 * (ссылка на файл на месте); у последовательности — папка кадров. Размер, длительность, частота, альфа и звук — из файла при импорте.
 * Добавлено в v4; sequence/camtrack и поля seq, cam, depth, timing — позже и необязательно (старые проекты не меняются).
 */
export const Media = z
  .object({
    id: Id,
    name: z.string().max(200),
    file: z.string().min(1).max(4096),
    kind: z.enum(['image', 'gif', 'video', 'sequence', 'camtrack']),
    w: z.number().int().positive(),
    h: z.number().int().positive(),
    /** Длительность (с); у фото — null. */
    dur: z.number().positive().nullable(),
    /** Кадров в секунду у видео; у фото и GIF — null (у GIF кадры со своими длительностями). */
    fps: z.number().positive().max(1000).nullable(),
    alpha: z.boolean(),
    audio: z.boolean(),
    seq: SequenceInfo.optional(),
    cam: CamTrackInfo.optional(),
    depth: DepthInfo.optional(),
    timing: SourceTiming.optional(),
  })
  .strict()
  .superRefine((m, ctx) => {
    const bad = (message: string) => ctx.addIssue({ code: 'custom', message: `медиа ${m.id}: ${message}` });
    if (m.kind === 'sequence') {
      if (!m.seq) bad('последовательности нужен seq');
      if (!m.fps) bad('последовательности нужен fps');
      if (m.seq && m.seq.missing.some((k, i, a) => k >= m.seq!.count || (i > 0 && k <= a[i - 1]!))) bad('пропуски — по возрастанию и внутри последовательности');
      if (m.seq && m.seq.missing.length >= m.seq.count) bad('в последовательности нет ни одного кадра');
    } else if (m.seq) bad('seq — только у последовательности');
    if (m.kind === 'camtrack') { if (!m.cam) bad('треку камеры нужен cam'); if (!m.fps) bad('треку камеры нужен fps'); }
    else if (m.cam) bad('cam — только у трека камеры');
  });

/**
 * Синхронизация записи внутри композиции: кадр всех потоков (видео, последовательности, камера) выбирается по интервалу
 * ПОКАЗАННОГО кадра ведущего слоя display, а не по времени композиции; phase — какой из мелких кадров соответствует крупному.
 * phaseSource 'default' — фаза не подтверждена (в файлах её нет). Необязательно: у обычных композиций нет.
 */
export const CompSync = z
  .object({ display: Id.nullable(), phase: z.enum(['start', 'center', 'end']), phaseSource: z.enum(['default', 'user']) })
  .strict();

export const Layer = z
  .object({
    id: Id,
    type: z.string().min(1),
    name: z.string().max(200),
    enabled: z.boolean(),
    parent: Id.nullable(),
    /** Видимый интервал слоя в локальном времени композиции; отсутствие означает всю композицию. */
    localRange: z.object({ start: z.number().min(0), end: z.number().positive() }).strict().refine((r) => r.end > r.start).optional(),
    /** Якорь исходного времени; trim границ его не меняет. */
    localOrigin: z.number().optional(),
    /** 'lyric:<wordId>' для текста, путь к ассету и т.п. */
    source: z.string().max(500).nullable(),
    params: z.record(z.string(), Param),
    stack: z.array(Instance),
    /**
     * Прежний полный путь слоя (`shots/s1/layers/cam1`), если при сборке композиции он стал другим: от пути зависит шум
     * (wiggle, тряска камеры, noise в выражениях) — с ним движение остаётся тем же.
     */
    salt: z.string().max(500).optional(),
    /** Переход к слою `to` той же композиции — остаётся у клипов, собранных в прекомпозицию. Центр — конец интервала слоя. */
    transition: z.object({ to: Id, type: z.string().min(1), dur: z.number().positive(), params: z.record(z.string(), Value) }).strict().optional(),
  })
  .strict();

export const Transition = z
  .object({ type: z.string().min(1), dur: z.number().positive(), params: z.record(z.string(), Value) })
  .strict();

/**
 * Видеодорожка (V1, V2… как в Premiere): на ней лежат шоты. Порядок в массиве — снизу вверх: верхняя дорожка рисуется поверх.
 * hidden — дорожка не рисуется ни в превью, ни в экспорте; locked — её шоты нельзя менять (ни человеку, ни Claude). Добавлено в v4.
 */
export const VideoTrack = z
  .object({ id: Id, name: z.string().max(200), hidden: z.boolean(), locked: z.boolean() })
  .strict();

export const Shot = z
  .object({
    id: Id,
    name: z.string().max(200),
    /** Видеодорожка шота (v4). На одной дорожке шоты не пересекаются, на разных — накладываются. */
    track: Id,
    start: TimeRef,
    end: TimeRef,
    /** Переход в КОНЦЕ шота, к следующему; центр перехода — на склейке. null — прямая склейка. */
    transition: Transition.nullable(),
    /** Под будущие вложенные композиции (precomp). Пока всегда null. */
    comp: Id.nullable(),
    /** Параметры самого шота по реестру (тип 'shot'): непрозрачность, режим наложения (v4). */
    params: z.record(z.string(), Param),
    layers: z.array(Layer),
    post: z.array(Instance),
  })
  .strict();

export const Analysis = z
  .object({
    bpm: z.number().min(20).max(400),
    downbeat: z.number().min(0),
    beatsPerBar: z.number().int().min(1).max(16),
    /** bass — добавлено позже: в старых проектах его нет. */
    onsets: z.object({ kick: NumList, snare: NumList, hat: NumList, bass: NumList.optional() }).strict(),
    sections: z.array(z.object({ t: z.number().min(0), label: z.string().max(100) }).strict()),
    /** Чувствительность по полосам 0..1 (0.5 — по умолчанию), с которой запускали анализ. */
    sensitivity: z.object({ kick: z.number().min(0).max(1), snare: z.number().min(0).max(1), hat: z.number().min(0).max(1), bass: z.number().min(0).max(1) }).partial().strict().optional(),
    /** Удары, поправленные человеком вручную (полосы), — чтобы повторный анализ предупреждал. */
    edited: z.array(z.enum(['kick', 'snare', 'hat', 'bass'])).optional(),
  })
  .strict();

/**
 * Аудиодорожка (A1, A2… как в Premiere): на ней лежат аудиоклипы. Громкость и mute дорожки действуют на все её клипы
 * и попадают в экспорт. Порядок в массиве — порядок на таймлайне. Добавлено в v3.
 */
export const AudioTrack = z
  .object({
    id: Id,
    name: z.string().max(200),
    gain: z.number().min(0).max(4),
    muted: z.boolean(),
  })
  .strict();

/**
 * Аудиоклип: кусок файла на дорожке. Время файла переводится на таймлайн клипа сдвигом offset
 * (где на таймлайне стоит нулевая секунда файла); из файла звучит окно [in, in + dur] (dur = null — до конца файла).
 * Положение клипа — секунды, а не TimeRef: сетка долей сама строится из анализа звука, привязка звука к ней была бы циклом.
 * Клипы на одной дорожке не пересекаются. id клипа — прежний id «дорожки» v2: на него ссылаются сетка, поведения и пометки.
 */
export const AudioClip = z
  .object({
    id: Id,
    /** id дорожки (audioTracks). */
    track: Id,
    name: z.string().max(200),
    file: z.string().nullable(),
    role: z.enum(['music', 'sfx', 'voice']),
    /** Где на таймлайне клипа стоит начало файла (с); может быть отрицательным — начало файла до нуля клипа. */
    offset: z.number(),
    /** Начало звучащего окна во времени файла (с). */
    in: z.number().min(0),
    /** Длина звучащего окна (с); null — до конца файла. */
    dur: z.number().positive().nullable(),
    gain: z.number().min(0).max(4),
    muted: z.boolean(),
    /** Плавное появление и затухание (с). */
    fadeIn: z.number().min(0),
    fadeOut: z.number().min(0),
    /** Результат анализа файла (время — от начала файла) — только если человек запустил анализ этого клипа. */
    analysis: Analysis.nullable(),
    /** Звук видео: id шота, с которым клип связан (двигаются вместе). null — обычный звук. Добавлено в v4. */
    link: Id.nullable(),
  })
  .strict();

export const Grid = z
  .object({
    bpm: z.number().min(20).max(400),
    downbeat: z.number().min(0),
    beatsPerBar: z.number().int().min(1).max(16),
    /** 'manual' или id дорожки, из анализа которой взята сетка. */
    source: z.string().min(1),
  })
  .strict();

export const Marker = z
  .object({ id: Id, time: MarkerTime, name: z.string().max(100), color: z.string().regex(/^#[0-9a-fA-F]{6}$/), kind: z.enum(['user', 'section', 'auto']) })
  .strict();

/** Слово текста песни. line — номер строки (добавлено позже: в старых проектах его нет). */
export const Word = z.object({ id: Id, t: TimeRef, d: z.number().positive(), text: z.string().max(200), accent: z.boolean(), line: z.number().int().min(0).optional() }).strict();

export const MacroDrive = z.object({ path: z.string().min(1), min: z.number(), max: z.number() }).strict();
export const Macro = z.object({ id: Id, name: z.string().max(100), value: z.number().min(0).max(1), drives: z.array(MacroDrive) }).strict();

export const NoteStatus = z.enum(['open', 'in_progress', 'resolved']);
export const Note = z.object({ id: Id, t: TimeRef, text: z.string().max(2000), status: NoteStatus, author: Author }).strict();

export const Comp = z
  .object({
    w: z.number().int().min(16).max(8192),
    h: z.number().int().min(16).max(8192),
    fps: z.number().positive().max(240),
    duration: z.number().positive().max(3600),
    seed: z.number().int(),
    /**
     * Отрезок вход/выход (I / O на таймлайне): плеер крутит его по кругу, экспорт может взять только его.
     * Добавлено позже и необязательно: в старых проектах его нет. За длиной клипа обрезается при использовании (core/range.ts).
     */
    range: z.object({ in: TimeRef, out: TimeRef }).strict().optional(),
  })
  .strict();

/** Звук внутри композиции: как аудиоклип, но без дорожки и анализа; время — от начала композиции, link — слой «Медиа» с тем же файлом. */
export const LocalAudio = AudioClip.omit({ track: true, analysis: true }).strict();

/**
 * Самостоятельная сцена: время её ключей отсчитывается от начала композиции.
 * origin — откуда взято содержимое: прежний путь и момент клипа, который стал нулём, lead — сколько секунд идёт до начала
 * исходного шота. По ним считаются шум, `t` и `local`, поэтому сборка в композицию не сдвигает процедурное движение.
 */
export const LocalComposition = z.object({
  id: Id, name: z.string().max(200), kind: z.enum(['2d', '3d']),
  w: z.number().int().min(16).max(8192), h: z.number().int().min(16).max(8192),
  fps: z.number().positive().max(240), duration: z.number().positive().max(3600),
  background: z.string().max(100), layers: z.array(Layer), post: z.array(Instance),
  audio: z.array(LocalAudio).optional(),
  origin: z.object({ path: z.string().max(500), time: z.number(), lead: z.number().min(0) }).strict().optional(),
  sync: CompSync.optional(),
}).strict();
export type LocalCompositionT = z.infer<typeof LocalComposition>;
export type LocalAudioT = z.infer<typeof LocalAudio>;

/** Настройки проекта (v4): как берутся новые файлы и формат экспорта по умолчанию. */
export const Settings = z
  .object({
    /** link — ссылка на исходный файл (по умолчанию), copy — копия в media/ проекта. */
    media: z.enum(['link', 'copy']),
    exportFormat: z.enum(['mp4', 'prores', 'png']),
  })
  .strict();

/**
 * Браузер проекта: папки и ссылки вложения. Это организация, а не сцена: кадр от неё не зависит (evaluate её не читает).
 * Элементы папки — ссылки `media:<id>`, `audio:<файл>` (вкладка «Медиа») и `shot:<id>` (вкладка «Шоты»); исходные файлы не копируются.
 * Добавлено позже и необязательно (как `audioAssets`): в старых проектах его нет, версия схемы не менялась.
 */
export const BrowserFolder = z
  .object({
    id: Id,
    name: z.string().min(1).max(200),
    /** Где создана: 'all' — со вкладки «Все»; в папке может лежать что угодно (медиа, звук, шоты). */
    tab: z.enum(['media', 'shots', 'all']),
    parent: Id.nullable(),
    items: z.array(z.string().min(1).max(4100)),
    /** Цвет значка папки (#rrggbb). Только оформление: на кадр и содержимое не влияет. */
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  })
  .strict();
/** Вложение шота: parent «содержит» ссылку на child. Только ссылка — child не рисуется внутри parent. */
export const BrowserNest = z.object({ parent: Id, child: Id }).strict();
export const Browser = z.object({ folders: z.array(BrowserFolder), nests: z.array(BrowserNest) }).strict();

/** Начертание внутри файла шрифта: по нему подбирается насыщенность и курсив до загрузки самого файла. */
export const FontFace = z
  .object({
    /** Номер в коллекции .ttc (у обычного файла — 0). */
    index: z.number().int().min(0).max(1023),
    style: z.string().max(200),
    weight: z.number().min(1).max(1000),
    italic: z.boolean(),
    /** Ось насыщенности вариативного шрифта. */
    wght: z.object({ min: z.number(), max: z.number() }).strict().nullable(),
    cyrillic: z.boolean(),
  })
  .strict();
/**
 * Шрифт проекта — одна гарнитура (все её начертания). На неё ссылается параметр «Шрифт» 2D-текста по id, а не по имени: имена у разных
 * версий совпадают. id считается по содержимому первого файла и больше не меняется.
 * source: project — файлы лежат в папке fonts/ проекта и переезжают вместе с ним; local — шрифт системы, который нельзя копировать:
 * файла в проекте нет, на другой машине гарнитура ищется среди установленных.
 * Список добавлен позже и необязателен (как comp.range): в проектах без своих шрифтов его нет, версия схемы не менялась.
 */
export const FontAsset = z
  .object({
    id: Id,
    family: z.string().min(1).max(200),
    source: z.enum(['project', 'local']),
    /** Что разрешил правообладатель — словами, для карточки шрифта. */
    note: z.string().max(500),
    files: z.array(z.object({
      /** Путь внутри папки проекта: fonts/<имя>. У шрифта системы — null. */
      file: z.string().regex(/^fonts\/[A-Za-z0-9][A-Za-z0-9._-]{0,150}$/, 'файл шрифта — только в папке fonts проекта').nullable(),
      /** Имя исходного файла. */
      name: z.string().min(1).max(300),
      /** Отпечаток содержимого: другая версия шрифта с тем же именем не пройдёт незамеченной. */
      hash: z.string().regex(/^[0-9a-f]{16}$/),
      faces: z.array(FontFace).min(1).max(256),
    }).strict()).min(1).max(256),
  })
  .strict();
export type FontAssetT = z.infer<typeof FontAsset>;

type Issue = (msg: string) => void;
/** id шрифтов проекта для проверки ссылок (параметры с ref: 'font'). */
type Fonts = ReadonlySet<string>;

function checkParams(spec: NodeSpec, params: Record<string, z.infer<typeof Param>>, where: string, issue: Issue, fonts?: Fonts) {
  for (const [name, p] of Object.entries(params)) {
    const ps = spec.params[name];
    if (!ps) {
      if (!spec.dynamic) issue(`${where}: у типа «${spec.type}» нет параметра «${name}»`);
      continue;
    }
    const bad = checkValue(ps, p.value);
    if (bad) issue(`${where}.${name}: ${bad}`);
    if (ps.ref === 'font') for (const v of new Set([p.value, ...p.keys.map((k) => k.v)])) if (!bundledFont(String(v)) && !fonts?.has(String(v))) issue(`${where}.${name}: шрифта «${String(v)}» нет ни среди встроенных, ни в проекте`);
    if (!isAnimatable(ps) && (p.keys.length || p.behaviors.length)) issue(`${where}.${name}: параметр не анимируется`);
    for (const k of p.keys) {
      const kb = checkValue(ps, k.v);
      if (kb) issue(`${where}.${name}, ключ ${k.id}: ${kb}`);
    }
    for (const bh of p.behaviors) {
      const bs = getSpec('behavior', bh.type);
      if (!bs) { issue(`${where}.${name}: неизвестное поведение «${bh.type}»`); continue; }
      if (ps.type !== 'number' && ps.type !== 'vec2' && ps.type !== 'vec3') issue(`${where}.${name}: поведения только для чисел и векторов`);
      for (const [bn, bv] of Object.entries(bh.params)) {
        const bps = bs.params[bn];
        if (!bps) issue(`${where}.${name}, поведение ${bh.id}: нет параметра «${bn}»`);
        else { const e = checkValue(bps, bv); if (e) issue(`${where}.${name}, поведение ${bh.id}.${bn}: ${e}`); }
      }
    }
  }
}

function checkInstance(kind: NodeKind, inst: z.infer<typeof Instance>, where: string, issue: Issue) {
  const spec = getSpec(kind, inst.type);
  if (!spec) return issue(`${where}: неизвестный тип «${inst.type}»`);
  checkParams(spec, inst.params, `${where}/${inst.id}`, issue);
}

export const Project = z
  .object({
    version: z.literal(SCHEMA_VERSION),
    comp: Comp,
    settings: Settings,
    grid: Grid,
    videoTracks: z.array(VideoTrack),
    audioTracks: z.array(AudioTrack),
    /** Аудиоклипы (на дорожках audioTracks). */
    audio: z.array(AudioClip),
    audioAssets: z.array(z.object({ name: z.string().max(200), file: z.string().min(1).max(4096) }).strict()).default([]),
    /** Файлы медиа (фото, GIF, видео), на которые ссылаются слои «Медиа» (source: 'media:<id>'). */
    media: z.array(Media),
    /** Шрифты проекта (импортированные и системные). Нет, пока не добавлен первый. */
    fonts: z.array(FontAsset).optional(),
    compositions: z.array(LocalComposition).default([]),
    browser: Browser.default({ folders: [], nests: [] }),
    markers: z.array(Marker),
    words: z.array(Word),
    shots: z.array(Shot),
    macros: z.array(Macro),
    notes: z.array(Note),
    meta: z.object({ owner: z.record(z.string(), Author), created: z.record(z.string(), Author) }).strict(),
  })
  .strict()
  .superRefine((doc, ctx) => {
    const issue: Issue = (message) => ctx.addIssue({ code: 'custom', message });
    const seen = new Map<string, string>();
    const claim = (id: string, where: string) => {
      const prev = seen.get(id);
      if (prev) issue(`id «${id}» повторяется: ${prev} и ${where}`);
      else seen.set(id, where);
    };
    const markers = new Map(doc.markers.map((m) => [m.id, m]));
    const sec = (r: z.infer<typeof TimeRef>): number => {
      if ('s' in r) return r.s;
      if ('beat' in r) return doc.grid.downbeat + (r.beat * 60) / doc.grid.bpm;
      const m = markers.get(r.marker);
      if (!m) { issue(`ссылка на несуществующую метку «${r.marker}»`); return NaN; }
      return sec(m.time) + r.offset;
    };
    for (const m of doc.markers) claim(m.id, 'marker');
    for (const t of doc.audioTracks) claim(t.id, 'audio track');
    for (const t of doc.videoTracks) claim(t.id, 'video track');
    const vtracks = new Set(doc.videoTracks.map((t) => t.id));
    for (const a of doc.audio) claim(a.id, 'audio');
    for (const m of doc.media) claim(m.id, 'media');
    const fonts = new Set((doc.fonts ?? []).map((f) => f.id));
    for (const f of doc.fonts ?? []) {
      claim(f.id, 'font');
      for (const x of f.files) if ((x.file === null) !== (f.source === 'local')) issue(`шрифт «${f.family}»: у шрифта проекта есть файл, у шрифта системы — нет`);
    }
    const media = new Set(doc.media.map((m) => m.id));
    const mediaKind = new Map(doc.media.map((m) => [m.id, m.kind]));
    const compIds = new Set(doc.compositions.map((c) => c.id));
    checkBrowser(doc, claim, issue);
    /** Источник слоя-композиции и циклы родителей — одинаково для шотов и композиций. */
    const checkLinks = (layers: z.infer<typeof Layer>[], where: string) => {
      const byId = new Map(layers.map((l) => [l.id, l]));
      for (const l of layers) {
        if (l.type === 'comp' && (!l.source?.startsWith('comp:') || !compIds.has(l.source.slice(5)))) issue(`${where}: слою «Композиция» ${l.id} нужен source 'comp:<id>' существующей композиции`);
        if (l.transition && (!byId.has(l.transition.to) || l.transition.to === l.id || !getSpec('transition', l.transition.type))) issue(`${where}: неверный переход у слоя ${l.id}`);
        const visited = new Set<string>();
        for (let cur: string | null = l.id; cur;) {
          if (visited.has(cur)) { issue(`${where}: цикл родителей у слоя ${l.id}`); break; }
          visited.add(cur);
          cur = byId.get(cur)?.parent ?? null;
        }
      }
    };
    const loop = compositionLoop(doc.compositions);
    if (loop) issue(`цикл композиций: ${loop.map((id) => doc.compositions.find((c) => c.id === id)?.name ?? id).join(' → ')}`);
    for (const c of doc.compositions) {
      claim(c.id, 'composition');
      const layerIds = new Set(c.layers.map((l) => l.id));
      for (const l of c.layers) {
        claim(l.id, `layer в ${c.id}`);
        const spec = getSpec('layer', l.type);
        if (!spec) { issue(`compositions/${c.id}: неизвестный тип слоя «${l.type}»`); continue; }
        if (l.parent && (!layerIds.has(l.parent) || l.parent === l.id)) issue(`compositions/${c.id}: неверный родитель слоя ${l.id}`);
        checkParams(spec, l.params, `compositions/${c.id}/layers/${l.id}`, issue, fonts);
        if (l.type === 'media' && (!l.source?.startsWith('media:') || !media.has(l.source.slice(6)))) issue(`compositions/${c.id}: нет медиа слоя ${l.id}`);
        if (l.type === 'media' && mediaKind.get(l.source?.slice(6) ?? '') === 'camtrack') issue(`compositions/${c.id}: трек камеры — источник камеры, а не слоя «Медиа» (${l.id})`);
        if (l.type === 'camera' && l.source !== null && mediaKind.get(l.source.startsWith('media:') ? l.source.slice(6) : '') !== 'camtrack') issue(`compositions/${c.id}: источник камеры ${l.id} — только трек камеры 'media:<id>'`);
        for (const inst of l.stack) {
          claim(inst.id, `stack в ${l.id}`);
          const kind = stackKind(l.type, inst.type);
          if (!kind) issue(`compositions/${c.id}: недопустимый элемент стека ${inst.type}`);
          else checkInstance(kind, inst, `compositions/${c.id}/layers/${l.id}/stack`, issue);
        }
      }
      for (const inst of c.post) { claim(inst.id, `post в ${c.id}`); checkInstance('effect', inst, `compositions/${c.id}/post`, issue); }
      if (c.sync?.display && c.layers.find((l) => l.id === c.sync!.display)?.type !== 'media') issue(`compositions/${c.id}: ведущий слой синхронизации — слой «Медиа» этой композиции`);
      checkLinks(c.layers, `compositions/${c.id}`);
      for (const a of c.audio ?? []) {
        claim(a.id, `звук в ${c.id}`);
        if (a.link !== null && !layerIds.has(a.link)) issue(`compositions/${c.id}: звук ${a.id} связан с несуществующим слоем`);
        if (a.fadeIn + a.fadeOut > (a.dur ?? Infinity) + 1e-9) issue(`compositions/${c.id}: звук ${a.id}: появление и затухание длиннее клипа`);
      }
    }
    const shotIds = new Set(doc.shots.map((s) => s.id));
    for (const a of doc.audio) if (a.link !== null && !shotIds.has(a.link)) issue(`аудиоклип ${a.id}: связан с несуществующим шотом «${a.link}»`);
    const tracks = new Set(doc.audioTracks.map((t) => t.id));
    const byTrack = new Map<string, { id: string; a: number; b: number }[]>();
    for (const a of doc.audio) {
      if (!tracks.has(a.track)) { issue(`аудиоклип ${a.id}: нет дорожки «${a.track}»`); continue; }
      if (a.fadeIn + a.fadeOut > (a.dur ?? Infinity) + 1e-9) issue(`аудиоклип ${a.id}: появление и затухание длиннее клипа`);
      if (a.fadeOut > 0 && a.dur === null) issue(`аудиоклип ${a.id}: для затухания нужна длина клипа (dur)`);
      const list = byTrack.get(a.track) ?? [];
      list.push({ id: a.id, a: a.offset + a.in, b: a.dur === null ? Infinity : a.offset + a.in + a.dur });
      byTrack.set(a.track, list);
    }
    for (const list of byTrack.values()) {
      list.sort((x, y) => x.a - y.a);
      for (let i = 1; i < list.length; i++)
        if (list[i]!.a < list[i - 1]!.b - 1e-6) issue(`аудиоклипы ${list[i - 1]!.id} и ${list[i]!.id} пересекаются на одной дорожке`);
    }
    if (doc.grid.source !== 'manual' && !doc.audio.some((a) => a.id === doc.grid.source && a.analysis))
      issue(`сетка ссылается на дорожку «${doc.grid.source}» без анализа`);
    for (const w of doc.words) { claim(w.id, 'word'); sec(w.t); }
    for (const n of doc.notes) { claim(n.id, 'note'); sec(n.t); }
    for (const m of doc.macros) claim(m.id, 'macro');
    if (doc.comp.range) {
      const a = sec(doc.comp.range.in), b = sec(doc.comp.range.out);
      if (a < -1e-9) issue('вход отрезка раньше нуля');
      if (!(b > a)) issue('выход отрезка должен быть позже входа');
    }

    const spans = new Map<string, { id: string; a: number; b: number }[]>();
    const shotSpec = getSpec('shot', 'shot')!;
    for (const s of doc.shots) {
      claim(s.id, 'shot');
      if (s.comp && !compIds.has(s.comp)) issue(`шот ${s.id}: нет композиции «${s.comp}»`);
      if (s.comp && (s.layers.length || s.post.length)) issue(`шот ${s.id}: экземпляр композиции не может содержать собственную сцену`);
      const a = sec(s.start), b = sec(s.end);
      if (!(b > a)) issue(`шот ${s.id}: конец должен быть позже начала`);
      if (a < -1e-9) issue(`шот ${s.id} начинается раньше нуля`);
      if (b > doc.comp.duration + 1e-9) issue(`шот ${s.id} выходит за длину клипа`);
      if (!vtracks.has(s.track)) issue(`шот ${s.id}: нет видеодорожки «${s.track}»`);
      const list = spans.get(s.track) ?? [];
      list.push({ id: s.id, a, b });
      spans.set(s.track, list);
      checkParams(shotSpec, s.params, `shots/${s.id}`, issue);
      for (const p of Object.values(s.params)) for (const k of p.keys) sec(k.time);
      if (s.transition && !getSpec('transition', s.transition.type)) issue(`шот ${s.id}: неизвестный переход «${s.transition.type}»`);
      const layerIds = new Set(s.layers.map((l) => l.id));
      for (const l of s.layers) {
        claim(l.id, `layer в ${s.id}`);
        const where = `shots/${s.id}/layers/${l.id}`;
        const spec = getSpec('layer', l.type);
        if (!spec) { issue(`${where}: неизвестный тип слоя «${l.type}»`); continue; }
        if (l.parent && (!layerIds.has(l.parent) || l.parent === l.id)) issue(`${where}: родитель «${l.parent}» не найден в шоте`);
        checkParams(spec, l.params, where, issue, fonts);
        if (l.type === 'media') {
          const id = l.source?.startsWith('media:') ? l.source.slice(6) : null;
          if (!id || !media.has(id)) issue(`${where}: слою «Медиа» нужен source 'media:<id>' существующего файла`);
          if (id && mediaKind.get(id) === 'camtrack') issue(`${where}: трек камеры — источник камеры, а не слоя «Медиа»`);
        }
        if (l.type === 'camera' && l.source !== null && mediaKind.get(l.source.startsWith('media:') ? l.source.slice(6) : '') !== 'camtrack') issue(`${where}: источник камеры — только трек камеры 'media:<id>'`);
        for (const inst of l.stack) {
          claim(inst.id, `stack в ${l.id}`);
          const kind = stackKind(l.type, inst.type);
          if (!kind) { issue(`${where}: «${inst.type}» нельзя положить в стек слоя «${l.type}»`); continue; }
          checkInstance(kind, inst, `${where}/stack`, issue);
        }
      }
      checkLinks(s.layers, `shots/${s.id}`);
      for (const inst of s.post) { claim(inst.id, `post в ${s.id}`); checkInstance('effect', inst, `shots/${s.id}/post`, issue); }
      for (const l of s.layers) for (const p of Object.values(l.params)) for (const k of p.keys) sec(k.time);
    }
    for (const list of spans.values()) {
      list.sort((x, y) => x.a - y.a);
      for (let i = 1; i < list.length; i++)
        if (list[i]!.a < list[i - 1]!.b - 1e-9) issue(`шоты ${list[i - 1]!.id} и ${list[i]!.id} пересекаются на одной дорожке`);
    }
  });

/** Какие композиции лежат в композиции (слои «Композиция», в том числе выключенные: их могут включить). */
export const nestedIds = (layers: readonly { type: string; source: string | null }[]): string[] =>
  layers.flatMap((l) => (l.type === 'comp' && l.source?.startsWith('comp:') ? [l.source.slice(5)] : []));

/** Цикл вложенности (композиция внутри самой себя, напрямую или через другие) — цепочка id или null. */
export function compositionLoop(compositions: readonly { id: string; layers: readonly { type: string; source: string | null }[] }[]): string[] | null {
  const kids = new Map(compositions.map((c) => [c.id, nestedIds(c.layers)]));
  const done = new Set<string>(), stack: string[] = [];
  const walk = (id: string): string[] | null => {
    const at = stack.indexOf(id);
    if (at >= 0) return [...stack.slice(at), id];
    if (done.has(id)) return null;
    stack.push(id);
    for (const k of kids.get(id) ?? []) { const r = walk(k); if (r) return r; }
    stack.pop();
    done.add(id);
    return null;
  };
  for (const id of kids.keys()) { const r = walk(id); if (r) return r; }
  return null;
}

/** Папки и вложение: ссылки живые, папки без циклов, у элемента одна папка. Папка не знает, что внутри шоты и медиа — только их id. */
function checkBrowser(doc: { browser: z.infer<typeof Browser>; media: { id: string }[]; shots: { id: string }[] }, claim: (id: string, where: string) => void, issue: Issue) {
  const folders = new Map(doc.browser.folders.map((f) => [f.id, f]));
  for (const f of doc.browser.folders) claim(f.id, 'папка браузера');
  const media = new Set(doc.media.map((m) => m.id)), shots = new Set(doc.shots.map((s) => s.id));
  const owner = new Map<string, string>();
  for (const f of doc.browser.folders) {
    if (f.parent !== null) {
      const up = folders.get(f.parent);
      if (!up) issue(`папка ${f.id}: нет родителя «${f.parent}»`);
    }
    const seen = new Set<string>();
    for (let cur: string | null = f.id; cur;) {
      if (seen.has(cur)) { issue(`цикл папок у ${f.id}`); break; }
      seen.add(cur);
      cur = folders.get(cur)?.parent ?? null;
    }
    for (const item of f.items) {
      const [kind, ...rest] = item.split(':'), ref = rest.join(':');
      if (kind !== 'shot' && kind !== 'media' && kind !== 'audio') issue(`папка ${f.id}: элемент «${item}» — не media:, audio: и не shot:`);
      else if (kind === 'media' && !media.has(ref)) issue(`папка ${f.id}: нет медиа «${ref}»`);
      else if (kind === 'shot' && !shots.has(ref)) issue(`папка ${f.id}: нет шота «${ref}»`);
      const prev = owner.get(item);
      if (prev) issue(`элемент «${item}» лежит сразу в папках ${prev} и ${f.id}`);
      else owner.set(item, f.id);
    }
  }
  const pairs = new Set<string>();
  for (const n of doc.browser.nests) {
    if (n.parent === n.child) issue(`шот ${n.parent} вложен сам в себя`);
    if (!shots.has(n.parent) || !shots.has(n.child)) issue(`вложение ${n.parent} → ${n.child}: шота нет`);
    if (pairs.has(`${n.parent}>${n.child}`)) issue(`вложение ${n.parent} → ${n.child} повторяется`);
    pairs.add(`${n.parent}>${n.child}`);
  }
  // цикл вложений: из шота по детям нельзя вернуться в него же
  const kids = new Map<string, string[]>();
  for (const n of doc.browser.nests) kids.set(n.parent, [...(kids.get(n.parent) ?? []), n.child]);
  const done = new Set<string>();
  const walk = (id: string, path: Set<string>): boolean => {
    if (path.has(id)) return true;
    if (done.has(id)) return false;
    path.add(id);
    const bad = (kids.get(id) ?? []).some((k) => walk(k, path));
    path.delete(id);
    done.add(id);
    return bad;
  };
  for (const id of kids.keys()) if (walk(id, new Set())) { issue(`цикл вложений: шот ${id} содержит сам себя`); break; }
}

export type ProjectDoc = z.infer<typeof Project>;
export type ShotT = z.infer<typeof Shot>;
export type LayerT = z.infer<typeof Layer>;
export type ParamT = z.infer<typeof Param>;
export type WordT = z.infer<typeof Word>;
export type InstanceT = z.infer<typeof Instance>;
export type BehaviorT = z.infer<typeof Behavior>;
export type KeyT = z.infer<typeof Key>;
export type TimeRefT = z.infer<typeof TimeRef>;
export type ValueT = z.infer<typeof Value>;
export type AuthorT = z.infer<typeof Author>;
export type MarkerT = z.infer<typeof Marker>;
export type AudioTrackT = z.infer<typeof AudioTrack>;
export type VideoTrackT = z.infer<typeof VideoTrack>;
export type SettingsT = z.infer<typeof Settings>;
export type BrowserT = z.infer<typeof Browser>;
export type BrowserFolderT = z.infer<typeof BrowserFolder>;
export type AudioClipT = z.infer<typeof AudioClip>;
export type MediaT = z.infer<typeof Media>;
export type SourceTimingT = z.infer<typeof SourceTiming>;
export type SequenceInfoT = z.infer<typeof SequenceInfo>;
export type CamTrackInfoT = z.infer<typeof CamTrackInfo>;
export type DepthInfoT = z.infer<typeof DepthInfo>;
export type CompSyncT = z.infer<typeof CompSync>;
export type AnalysisT = z.infer<typeof Analysis>;
export type GridT = z.infer<typeof Grid>;
export type TransitionT = z.infer<typeof Transition>;
