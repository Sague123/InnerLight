import { GLOW_SPECS } from './glow/params.js';
import { MAX_ARCS } from './light-arcs.js';
import { SHAPE_KINDS, SHAPE_LABELS, STROKE_ALIGNS, STROKE_CAPS, STROKE_JOINS } from './shape.js';
import { DISTORTION_SPECS, DISTORTION_TYPES, REGISTRY_HIDDEN_PARAMS, SECOND_INPUT_TYPES, type EffectType as DistortionType } from './distortion/params.js';
import { MOTION_SPECS, type EffectType as MotionType } from './motion/params.js';
import { KEYING_SPECS, SECOND_INPUT_KEYERS, type KeyerType } from './keying/params.js';
import { ANIMATOR_PARAMS, ANIMATORS, TEXT2D_PARAMS, TEXT_LAYER } from './text/specs.js';
/**
 * Реестр типов: слои, эффекты, модули частиц, аниматоры текста, поведения и переходы
 * описываются одинаково — набором параметров. Из описания строятся значения по умолчанию,
 * проверка документа, расчёт (evaluate) и, позже, инспектор в UI.
 *
 * Новый тип = запись в реестре (+ отрисовка в рендере). Ядро при этом не меняется.
 */

export type ParamType = 'number' | 'vec2' | 'vec3' | 'color' | 'bool' | 'enum' | 'text' | 'numlist';

export interface ParamSpec {
  type: ParamType;
  label: string;
  default: number | number[] | string | boolean;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: readonly string[];
  /** Подписи вариантов для человека (в документе — сами значения). Нет — общие подписи интерфейса. */
  optionLabels?: Readonly<Record<string, string>>;
  /** Можно ли анимировать ключами и поведениями. По умолчанию — да для number/vec/color. */
  animatable?: boolean;
  /** 'main' — видно сразу в инспекторе; 'all' — в «Все параметры». */
  tier?: 'main' | 'all';
  /** Как показывать число человеку: 'percent' — 0…1 как 0…100 %. В документе остаётся само число. */
  display?: 'percent';
  /** У вектора можно связать оси: правка одной двигает остальные пропорционально (размеры, масштабы). */
  link?: boolean;
  work?: [number, number];
  /** Текстовый параметр — ссылка: 'layer' — id слоя той же сцены, 'textLayer' — id текстового слоя (пусто — первый), 'font' — id шрифта (встроенного или из fonts проекта). Инспектор рисует выбор. */
  ref?: 'layer' | 'textLayer' | 'font';
  /** Цвет можно взять пипеткой из вьюпорта (цвет слоя до этого эффекта): Chroma / Color Key, Despill. */
  pick?: 'viewport';
  /**
   * Добавленный позже параметр: в документ пишется, только когда его задали. Проект, где им не пользуются,
   * остаётся читаемым прежними версиями (они отклоняют незнакомые параметры).
   */
  sparse?: true;
  /** Текст из нескольких строк: в инспекторе — поле с переносами. */
  multiline?: true;
  hint?: string;
}

export type NodeKind = 'layer' | 'effect' | 'module' | 'animator' | 'material' | 'behavior' | 'transition' | 'shot';

export interface NodeSpec {
  kind: NodeKind;
  type: string;
  label: string;
  params: Record<string, ParamSpec>;
  /** Метаданные текущего FX-пути; идентификатор type остаётся форматом документа. */
  fx?: { version: 1; category: string; targets: readonly ('layer' | 'shot-post')[]; secondInput?: { param: string; role: 'map' | 'matte' }; pipeline: 'legacy-hybrid' | 'keying-multipass' | 'glow-multipass' | 'hlae-composite' | 'motion-multipass' | 'distortion-multipass'; requirements: { api: 'webgl2'; intermediate: 'rgba16f'; depth: 'effect-specific' }; alpha: 'legacy-per-effect' | 'premultiplied'; enabled: true; mix: false };
  /** Для слоёв: какие элементы можно класть в стек (эффекты, модули частиц, аниматоры текста). */
  stack?: readonly Exclude<NodeKind, 'layer' | 'behavior' | 'transition' | 'shot'>[];
  /** Для аниматоров: каким слоям они подходят. Нет — любому слою со стеком аниматоров. */
  layers?: readonly string[];
  /** Параметры не фиксированы (код-слой: их задаёт модуль). */
  dynamic?: boolean;
  /**
   * Недоделанный тип: не предлагается ни человеку (списки, палитра), ни Claude (list_types), и add_layer его не создаёт.
   * Слои этого типа в старых проектах открываются и сохраняются как были.
   */
  hidden?: boolean;
  /**
   * Для модулей частиц: стадия эмиттера, как в Niagara (spawn → init → update → render).
   * Модули в стеке эмиттера идут группами по стадиям в этом порядке; внутри стадии — в порядке стека.
   */
  stage?: ParticleStage;
}

/** Стадии эмиттера частиц: сколько родится → какими родятся → что с ними каждый шаг → как рисуются. */
export const PARTICLE_STAGES = ['spawn', 'init', 'update', 'render'] as const;
export type ParticleStage = (typeof PARTICLE_STAGES)[number];

const specs = new Map<string, NodeSpec>();
const keyOf = (kind: NodeKind, type: string) => `${kind}:${type}`;

export function register(spec: NodeSpec): void {
  const k = keyOf(spec.kind, spec.type);
  if (specs.has(k)) throw new Error(`тип ${k} уже зарегистрирован`);
  for (const [name, p] of Object.entries(spec.params)) {
    const err = checkValue(p, p.default);
    if (err) throw new Error(`${k}.${name}: значение по умолчанию — ${err}`);
  }
  specs.set(k, spec);
}

export const getSpec = (kind: NodeKind, type: string): NodeSpec | undefined => specs.get(keyOf(kind, type));
/** Типы, которые можно предлагать; withHidden — вместе с недоделанными (hidden). */
export const listSpecs = (kind: NodeKind, withHidden = false): NodeSpec[] => [...specs.values()].filter((s) => s.kind === kind && (withHidden || !s.hidden));

/**
 * Вид элемента стека type для слоя layerType или null — такому слою он не подходит. Одно правило для схемы, команд, расчёта и списков.
 */
export function stackKind(layerType: string, type: string): Exclude<NodeKind, 'layer' | 'behavior' | 'transition' | 'shot'> | null {
  for (const k of getSpec('layer', layerType)?.stack ?? []) { const s = getSpec(k, type); if (s && (!s.layers || s.layers.includes(layerType))) return k; }
  return null;
}

export const isAnimatable = (p: ParamSpec) => p.animatable ?? (p.type === 'number' || p.type === 'vec2' || p.type === 'vec3' || p.type === 'color');

const HEX = /^#[0-9a-fA-F]{6}$/;

/** Проверка значения по описанию параметра. null — всё в порядке, иначе текст ошибки. */
export function checkValue(p: ParamSpec, v: unknown): string | null {
  const num = (x: unknown) => typeof x === 'number' && Number.isFinite(x);
  switch (p.type) {
    case 'number':
      if (!num(v)) return 'ожидается число';
      if (p.min !== undefined && (v as number) < p.min) return `меньше минимума ${p.min}`;
      if (p.max !== undefined && (v as number) > p.max) return `больше максимума ${p.max}`;
      return null;
    case 'vec2':
    case 'vec3': {
      const n = p.type === 'vec2' ? 2 : 3;
      return Array.isArray(v) && v.length === n && v.every(num) ? null : `ожидается вектор из ${n} чисел`;
    }
    case 'numlist':
      return Array.isArray(v) && v.length <= 4096 && v.every(num) ? null : 'ожидается список чисел';
    case 'color':
      return typeof v === 'string' && HEX.test(v) ? null : 'ожидается цвет #rrggbb';
    case 'bool':
      return typeof v === 'boolean' ? null : 'ожидается да/нет';
    case 'enum':
      return typeof v === 'string' && (p.options ?? []).includes(v) ? null : `ожидается одно из: ${(p.options ?? []).join(', ')}`;
    case 'text':
      return typeof v === 'string' && v.length <= 10000 ? null : 'ожидается текст';
  }
}

/* ───────────── Короткие конструкторы описаний ───────────── */

const n = (label: string, def: number, o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'number', label, default: def, ...o });
const v3 = (label: string, def: number[], o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'vec3', label, default: def, ...o });
const v2 = (label: string, def: number[], o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'vec2', label, default: def, ...o });
const col = (label: string, def: string, o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'color', label, default: def, ...o });
const b = (label: string, def: boolean, o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'bool', label, default: def, ...o });
const e = (label: string, options: readonly string[], def: string, o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'enum', label, options, default: def, ...o });
const txt = (label: string, def: string, o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'text', label, default: def, ...o });
const main = { tier: 'main' as const };
/** Слой-источник для эффектов со вторым входом (Displacement Map, матте, пара HLAE): сам в кадр не выводится, но читается эффектами других слоёв. */
const GUIDE = b('Только как источник', false, { tier: 'all', animatable: false, hint: 'Слой не показывается в кадре и в экспорте, но его картинка доступна другим слоям как второй вход: карта (Displacement Map), матте, проход HLAE «на белом» для пары чёрный/белый.' });

const transform = {
  position: v3('Позиция', [0, 0, 0], main),
  rotation: v3('Поворот', [0, 0, 0], { ...main, unit: '°' }),
  scale: n('Масштаб', 1, { ...main, min: 0, display: 'percent' }),
  opacity: n('Прозрачность', 1, { ...main, min: 0, max: 1, display: 'percent' }),
};

/* ───────────── Шот ───────────── */

/** Режимы наложения шота на нижние видеодорожки. */
export const BLEND_MODES = ['normal', 'add', 'screen', 'multiply', 'overlay'] as const;
export type BlendMode = (typeof BLEND_MODES)[number];
export const BLEND_LABELS: Record<BlendMode, string> = { normal: 'Обычный', add: 'Сложение', screen: 'Экран', multiply: 'Умножение', overlay: 'Перекрытие' };

/** Режим времени: скорость (% , интеграл — время источника) или ремап (какой момент источника показывать). */
export const TIME_MODES = ['speed', 'remap'] as const;
export type TimeMode = (typeof TIME_MODES)[number];
/** Параметры «Времени» — одни и те же у шота и у медиа. Скорость: 100 — как есть, 0 — стоп-кадр, минус — назад. */
const timeParams = (remapLabel: string) => ({
  timeMode: e('Время', TIME_MODES, 'speed', { ...main, animatable: false }),
  speed: n('Скорость', 100, { ...main, min: -1600, max: 1600, unit: '%' }),
  remap: n(remapLabel, 0, { ...main, unit: 'с' }),
});

/** Параметры самого шота (а не его слоёв): как он ложится на нижние видеодорожки и как идёт его время. Один тип — 'shot'. */
register({
  kind: 'shot', type: 'shot', label: 'Шот',
  params: {
    opacity: n('Непрозрачность', 1, { ...main, min: 0, max: 1 }),
    blend: e('Наложение', BLEND_MODES, 'normal', main),
    ...timeParams('Момент шота'),
    // ставят обрезка и разрез замедленного шота, чтобы сцена не прыгала: время сцены = начало + сдвиг + интеграл скорости
    timeOffset: n('Сдвиг времени сцены', 0, { unit: 'с', animatable: false }),
  },
});

/* ───────────── Слои ───────────── */

register({
  kind: 'layer', type: 'camera', label: 'Камера',
  params: {
    position: v3('Позиция', [0, 0, 5], main),
    rotation: v3('Поворот', [0, 0, 0], { unit: '°' }),
    useTarget: b('Смотреть на цель', true),
    target: v3('Цель', [0, 0, 0], main),
    fov: n('Угол обзора', 35, { ...main, min: 5, max: 140, unit: '°' }),
    roll: n('Крен', 0, { unit: '°' }),
    push: n('Толчок вперёд', 0, { unit: 'м' }),
    focusTarget: txt('Цель фокуса (слой)', ''),
    focusDistance: n('Дистанция фокуса', 5, { min: 0.01 }),
    focusPull: n('Перевод фокуса', 0.3, { min: 0, unit: 'с' }),
    aperture: n('Размытие (DOF)', 0, { ...main, min: 0, max: 1 }),
    handheldAmp: n('Ручная: амплитуда', 0, { min: 0 }),
    handheldFreq: n('Ручная: частота', 0.8, { min: 0, unit: 'Гц' }),
    handheldDrift: n('Ручная: дрейф', 0, { min: 0 }),
    shutter: n('Затвор', 180, { min: 0, max: 360, unit: '°', animatable: false }),
  },
});

register({
  kind: 'layer', type: 'text3d', label: '3D-текст', stack: ['animator', 'effect', 'material'],
  params: {
    guide: GUIDE,
    text: txt('Текст', 'ТЕКСТ', { ...main, animatable: false }),
    font: txt('Шрифт', 'Unbounded', { animatable: false }),
    size: n('Кегль', 1, { ...main, min: 0.01 }),
    color: col('Цвет', '#F4F5F7', main),
    geometry: e('Геометрия', ['flat', 'extruded'], 'flat', { ...main, animatable: false }),
    extrude: n('Глубина объёма', 0.1, { min: 0, animatable: false }),
    bevel: n('Фаска', 0.015, { min: 0, max: 0.2, animatable: false }),
    bevelShape: e('Форма фаски', ['round', 'chamfer', 'none'], 'round', { animatable: false }),
    tracking: n('Трекинг', 0),
    align: e('Выравнивание', ['left', 'center', 'right'], 'center', { animatable: false }),
    ...transform,
  },
});

/** 2D-текст: пиксели композиции, шрифты по id, аниматоры по буквам, словам и строкам (src/core/text). */
register({ kind: 'layer', type: TEXT_LAYER, label: '2D-текст', stack: ['animator', 'effect'], params: { ...TEXT2D_PARAMS, guide: GUIDE } });

register({
  kind: 'layer', type: 'light', label: 'Свет',
  params: {
    kind: e('Тип', ['directional', 'point', 'spot', 'area', 'ambient'], 'point', { ...main, animatable: false }),
    color: col('Цвет', '#FFFFFF', main),
    temperature: n('Температура', 6500, { min: 1000, max: 20000, step: 100, unit: 'K' }),
    intensity: n('Интенсивность', 1, { ...main, min: 0 }),
    position: v3('Позиция', [2, 3, 4], main),
    target: v3('Цель', [0, 0, 0]),
    range: n('Дальность (0 — без края)', 0, { min: 0, unit: 'м' }),
    decay: n('Затухание', 2, { min: 0, max: 4 }),
    angle: n('Угол конуса', 30, { min: 1, max: 179, unit: '°' }),
    softness: n('Мягкость края', 0.3, { min: 0, max: 1 }),
    size: v2('Размер (area)', [1, 1], { link: true }),
    castShadow: b('Тени', true, { animatable: false }),
    shadowSoftness: n('Мягкость теней', 0.4, { min: 0, max: 1 }),
  },
});

register({
  kind: 'layer', type: 'environment', label: 'Окружение (HDRI)',
  params: {
    hdri: txt('HDRI', '', { ...main, animatable: false }),
    intensity: n('Интенсивность', 1, { ...main, min: 0 }),
    // раздельная яркость задника и света от HDRI (добавлено позже; 1 — прежнее поведение)
    backgroundIntensity: n('Яркость фона', 1, { ...main, sparse: true, min: 0, display: 'percent', hint: 'Доля «Интенсивности» только для задника: свет и отражения на объектах не меняются. Виден при «Показывать фоном».' }),
    lightIntensity: n('Свет на объекты', 1, { ...main, sparse: true, min: 0, display: 'percent', hint: 'Доля «Интенсивности» только для света и отражений от HDRI: задник не меняется. Действует, когда HDRI выбран.' }),
    rotation: n('Поворот', 0, { unit: '°' }),
    background: b('Показывать фоном', false, { animatable: false }),
    backgroundBlur: n('Размытие фона', 0, { min: 0, max: 1 }),
    color: col('Цвет фона', '#0B0B0E'),
    ground: b('Пол для теней', false, { animatable: false }),
    groundHeight: n('Высота пола', -0.6, { unit: 'м' }),
    shadowOpacity: n('Плотность теней', 0.5, { min: 0, max: 1 }),
  },
});

register({
  kind: 'layer', type: 'emitter', label: 'Частицы', stack: ['module', 'effect'],
  params: {
    guide: GUIDE,
    position: v3('Позиция', [0, 0, 0], main),
    rotation: v3('Поворот', [0, 0, 0], { unit: '°' }),
    seed: n('Сид', 1, { animatable: false }),
    maxParticles: n('Максимум частиц', 20000, { min: 1, max: 500000, animatable: false }),
    prewarm: n('Прогрев', 0, { min: 0, unit: 'с', animatable: false }),
    opacity: n('Прозрачность', 1, { min: 0, max: 1, display: 'percent' }),
    // окно жизни эмиттера (добавлено позже; в старых проектах их нет — значения по умолчанию дают прежнее поведение)
    start: n('Начало (от начала шота)', 0, { min: 0, unit: 'с', animatable: false }),
    duration: n('Длительность (0 — до конца шота)', 0, { min: 0, unit: 'с', animatable: false }),
    loop: b('По кругу (цикл = длительность)', false, { animatable: false }),
  },
});

/**
 * Система частиц: несколько эмиттеров (слои 'emitter' с parent = id системы) под общим преобразованием.
 * Своих частиц у системы нет; выключенная система выключает все свои эмиттеры.
 */
register({
  kind: 'layer', type: 'particleSystem', label: 'Система частиц',
  params: {
    position: v3('Позиция', [0, 0, 0], main),
    rotation: v3('Поворот', [0, 0, 0], { ...main, unit: '°' }),
    scale: n('Масштаб', 1, { ...main, min: 0, display: 'percent' }),
  },
});

register({
  kind: 'layer', type: 'model', label: '3D-модель', stack: ['material', 'effect'], hidden: true, // загрузки моделей пока нет
  params: { asset: txt('Модель', '', { ...main, animatable: false }), animation: txt('Анимация', '', { animatable: false }), ...transform },
});

/** Где лежит медиа: на весь кадр (как клип в монтажке) или плоскостью в 3D-сцене шота. */
export const MEDIA_SPACES = ['frame', 'scene'] as const;
const SPACE_LABELS = { frame: 'В кадре', scene: 'В 3D-сцене' };
/** Размер в кадре: исходный (пиксель в пиксель), вписать целиком, заполнить кадр, растянуть. */
export const MEDIA_FITS = ['none', 'fit', 'fill', 'stretch'] as const;
/** Что после конца видео или GIF: стоп-кадр, по кругу, исчезнуть. */
export const MEDIA_ENDS = ['hold', 'loop', 'stop'] as const;
/** Кадр между кадрами при замедлении: ближайший или смешивание двух соседних. */
export const MEDIA_FRAME_BLENDS = ['nearest', 'blend'] as const;

register({
  kind: 'layer', type: 'media', label: 'Медиа', stack: ['effect'],
  params: {
    guide: GUIDE,
    space: e('Где', MEDIA_SPACES, 'frame', { ...main, animatable: false, optionLabels: SPACE_LABELS }),
    fit: e('Размер в кадре', MEDIA_FITS, 'none', { ...main, animatable: false }),
    // в кадре — пиксели от центра (x вправо, y вверх); в сцене — метры
    position: v3('Позиция', [0, 0, 0], main),
    rotation: v3('Поворот', [0, 0, 0], { ...main, unit: '°' }),
    scale: n('Масштаб', 1, { ...main, min: 0 }),
    opacity: n('Прозрачность', 1, { ...main, min: 0, max: 1 }),
    cropLeft: n('Обрезка слева', 0, { min: 0, max: 1 }),
    cropRight: n('Обрезка справа', 0, { min: 0, max: 1 }),
    cropTop: n('Обрезка сверху', 0, { min: 0, max: 1 }),
    cropBottom: n('Обрезка снизу', 0, { min: 0, max: 1 }),
    start: n('Начало в файле', 0, { min: 0, unit: 'с', animatable: false }),
    ...timeParams('Момент файла'),
    frameBlend: e('Слоумо', MEDIA_FRAME_BLENDS, 'nearest', { animatable: false }),
    end: e('После конца', MEDIA_ENDS, 'hold', { animatable: false }),
    lit: b('Освещение (в сцене)', false, { animatable: false }),
    // глубина и маска — данные потока (камера, видео и глубина лежат в одной композиции и идут по одному времени), сами не рисуются
    role: e('Что в файле', ['image', 'depth', 'matte'], 'image', { animatable: false, optionLabels: { image: 'Картинка', depth: 'Глубина (не рисуется)', matte: 'Маска (не рисуется)' } }),
  },
});

/** Место, размер и прозрачность плоских слоёв — как у «Медиа»: в кадре пиксели от центра, в сцене метры. */
const plane = {
  position: v3('Позиция', [0, 0, 0], main),
  rotation: v3('Поворот', [0, 0, 0], { ...main, unit: '°' }),
  scale: n('Масштаб', 1, { ...main, min: 0, display: 'percent' }),
  opacity: n('Прозрачность', 1, { ...main, min: 0, max: 1, display: 'percent' }),
};
const sizeHint = 'Пиксели композиции; в 3D-сцене 100 px = 1 м';

/**
 * Световые дуги и полосы в кадре: прямая, дуга или кольцо с бегущим импульсом и своим свечением (math — core/light-arcs.ts).
 * Порядок слоёв решает, перед объектами свет или за ними: выше по списку — за титром.
 */
register({
  kind: 'layer', type: 'lightArcs', label: 'Световые дуги', stack: ['effect'],
  params: {
    guide: GUIDE,
    color: col('Цвет', '#29E0FF', main),
    color2: col('Второй цвет', '#FF2BD6', main),
    gradient: e('Палитра', ['length', 'copies'], 'length', { animatable: false, optionLabels: { length: 'Переход по длине', copies: 'Переход по повторам' } }),
    intensity: n('Яркость (свечение)', 3, { ...main, min: 0, max: 50, step: 0.1, hint: 'Линейный свет: выше 1 ядро выбеливается, как неон.' }),
    width: n('Толщина', 8, { ...main, min: 0, unit: 'px' }),
    length: n('Длина', 1400, { ...main, min: 1, unit: 'px' }),
    curvature: n('Кривизна', 60, { ...main, min: -360, max: 360, unit: '°', hint: '0 — прямая полоса, плюс — выгнута вверх, 360 — кольцо.' }),
    glow: n('Радиус ореола', 40, { ...main, min: 0, max: 400, unit: 'px' }),
    glowStrength: n('Сила ореола', 0.5, { min: 0, max: 2 }),
    speed: n('Скорость импульса', 0.25, { ...main, min: -10, max: 10, step: 0.05, unit: 'циклов/с', animatable: false, hint: 'Повтор без шва каждые 1 / скорость секунд. Минус — в обратную сторону. Для своего ритма — ключи фазы при скорости 0.' }),
    phase: n('Фаза импульса', 0, { ...main, step: 0.01, unit: 'циклов' }),
    tail: n('Длина хвоста', 0.5, { min: 0, max: 1, display: 'percent', hint: '0 — импульса нет, только постоянная подсветка.' }),
    base: n('Постоянная подсветка', 0.15, { min: 0, max: 1, display: 'percent', hint: 'Яркость всей полосы без импульса.' }),
    count: n('Повторов', 1, { ...main, min: 1, max: MAX_ARCS, step: 1 }),
    spacing: n('Шаг повторов', 60, { ...main, unit: 'px' }),
    stagger: n('Разбежка фазы', 0.15, { step: 0.01, unit: 'циклов' }),
    ...plane,
  },
});

/** Плашка: сплошной цвет заданного размера. */
register({
  kind: 'layer', type: 'solid', label: 'Плашка', stack: ['effect'],
  params: {
    guide: GUIDE,
    space: e('Где', MEDIA_SPACES, 'frame', { ...main, animatable: false, optionLabels: SPACE_LABELS }),
    color: col('Цвет', '#FFFFFF', main),
    size: v2('Размер', [1920, 1080], { ...main, min: 0, link: true, unit: 'px', hint: sizeHint }),
    ...plane,
  },
});

/**
 * Фигура: контур с заливкой и обводкой. Все виды — один тип слоя: смена вида не теряет ключи и эффекты.
 * Новый вид (путь пера, обрезка контура) — запись в SHAPE_KINDS и генератор пути в shape.ts, остальное общее.
 */
register({
  kind: 'layer', type: 'shape', label: 'Фигура', stack: ['effect'],
  params: {
    guide: GUIDE,
    kind: e('Фигура', SHAPE_KINDS, 'rect', { ...main, animatable: false, optionLabels: SHAPE_LABELS }),
    space: e('Где', MEDIA_SPACES, 'frame', { ...main, animatable: false, optionLabels: SPACE_LABELS }),
    size: v2('Размер', [400, 400], { ...main, min: 0, link: true, unit: 'px', hint: sizeHint }),
    radius: n('Скругление', 40, { ...main, min: 0, unit: 'px' }),
    sides: n('Углов / лучей', 5, { ...main, min: 3, max: 64, step: 1 }),
    inner: n('Внутренний радиус', 0.5, { ...main, min: 0, max: 1, display: 'percent' }),
    fill: b('Заливка', true, { ...main, animatable: false }),
    fillColor: col('Цвет заливки', '#FFFFFF', main),
    fillOpacity: n('Непрозрачность заливки', 1, { min: 0, max: 1, display: 'percent' }),
    stroke: b('Обводка', false, { ...main, animatable: false }),
    strokeColor: col('Цвет обводки', '#4C8DFF', main),
    strokeWidth: n('Толщина обводки', 8, { ...main, min: 0, unit: 'px' }),
    strokeOpacity: n('Непрозрачность обводки', 1, { min: 0, max: 1, display: 'percent' }),
    strokeAlign: e('Обводка: где', STROKE_ALIGNS, 'center', { animatable: false, optionLabels: { center: 'По контуру', inside: 'Внутри', outside: 'Снаружи' } }),
    strokeJoin: e('Обводка: углы', STROKE_JOINS, 'miter', { animatable: false, optionLabels: { miter: 'Острые', round: 'Круглые', bevel: 'Срезанные' } }),
    strokeCap: e('Обводка: концы линии', STROKE_CAPS, 'butt', { animatable: false, optionLabels: { butt: 'Ровные', round: 'Круглые', square: 'С выступом' } }),
    ...plane,
  },
});

/**
 * Вложенная композиция: source 'comp:<id>'. Экземпляров одной композиции может быть сколько угодно, вложенность — любая без циклов.
 * Внутри своё время с нуля; «Время» экземпляра (скорость, ремап, стоп-кадр, реверс) двигает всё содержимое сразу.
 */
register({
  kind: 'layer', type: 'comp', label: 'Композиция', stack: ['effect'],
  params: {
    guide: GUIDE,
    space: e('Где', MEDIA_SPACES, 'frame', { ...main, animatable: false, optionLabels: SPACE_LABELS }),
    ...plane,
    blend: e('Наложение', BLEND_MODES, 'normal', main),
    mix: e('Сведение', ['scene', 'track'], 'scene', { animatable: false, optionLabels: { scene: 'Как слой сцены', track: 'Как видеодорожка' }, hint: '«Как видеодорожка» — смешивание готовой картинки, так же, как у клипов на монтаже' }),
    start: n('С какого момента', 0, { unit: 'с', animatable: false }),
    ...timeParams('Момент композиции'),
    end: e('За краями', ['run', 'hold', 'loop', 'stop'], 'run', { animatable: false, optionLabels: { run: 'Идёт дальше', hold: 'Стоп-кадр', loop: 'По кругу', stop: 'Исчезает' } }),
  },
});

/** Опора: невидимый узел с положением, поворотом и масштабом. Слои с parent = id опоры едут вместе с ней. */
register({
  kind: 'layer', type: 'null', label: 'Опора',
  params: { position: plane.position, rotation: plane.rotation, scale: plane.scale },
});

register({
  kind: 'layer', type: 'adjustment', label: 'Корректирующий', stack: ['effect'],
  params: { opacity: n('Сила', 1, { ...main, min: 0, max: 1 }) },
});

register({ kind: 'layer', type: 'code', label: 'Код-слой', stack: ['effect'], dynamic: true, hidden: true /* песочницы пока нет */, params: { module: txt('Модуль', '', { animatable: false }) } });

/* ───────────── Эффекты (на слое и в посте шота) ───────────── */

const na = { animatable: false };
const effects: [string, string, Record<string, ParamSpec>][] = [
  ['glow', 'Свечение', { intensity: n('Сила', 0.8, { ...main, min: 0 }), radius: n('Радиус', 0.4, { min: 0 }), threshold: n('Порог', 0.6, { min: 0, max: 1 }), color: col('Цвет', '#FFFFFF'), blend: e('Наложение', ['add', 'screen', 'lighten'], 'add', na) }],
  ['blur', 'Размытие', {
    amount: n('Сила', 0.2, { ...main, min: 0 }), angle: n('Направление', 0, { unit: '°' }), directional: b('Направленное', false, na),
    falloff: n('Спад от центра', 0, { min: 0, max: 1 }), center: v2('Центр спада', [0.5, 0.5]),
    byDepth: b('По глубине (в посте)', false, na), focus: n('Дистанция резкости', 5, { min: 0.01, unit: 'м' }),
  }],
  ['zoomBlur', 'Радиальное размытие', { amount: n('Сила', 0.2, { ...main, min: 0 }), center: v2('Центр', [0.5, 0.5]) }],
  ['chromatic', 'Хром. аберрация', { amount: n('Сила', 0.1, { ...main, min: 0 }), mode: e('Тип', ['radial', 'horizontal', 'vertical'], 'radial', na), center: v2('Центр', [0.5, 0.5]) }],
  ['goo', 'Жидкость', { viscosity: n('Вязкость', 0.4, { ...main, min: 0, max: 1 }), threshold: n('Порог', 0.5, { min: 0, max: 1 }) }],
  ['displace', 'Искажение', {
    amount: n('Сила', 0.1, { ...main, min: 0 }), scale: n('Масштаб шума', 1, { min: 0.01 }), speed: n('Скорость', 0.5),
    noise: e('Шум', ['smooth', 'turbulent', 'ridged', 'waves'], 'smooth', na), direction: e('Направление', ['both', 'horizontal', 'vertical'], 'both', na),
  }],
  ['flash', 'Вспышка', { amount: n('Сила', 0, { ...main, min: 0 }), color: col('Цвет', '#FFFFFF') }],
  ['grade', 'Цветокор', {
    exposure: n('Экспозиция', 0, main), contrast: n('Контраст', 1, { ...main, min: 0 }), saturation: n('Насыщенность', 1, { min: 0 }), temperature: n('Температура', 0), tint: n('Оттенок', 0),
    lift: n('Тени (lift)', 0, { min: -1, max: 1 }), gamma: n('Средние (gamma)', 1, { min: 0.1, max: 4 }), gain: n('Света (gain)', 1, { min: 0 }),
    lut: txt('LUT', '', na),
  }],
  ['bloom', 'Bloom', { intensity: n('Сила', 0.6, { ...main, min: 0 }), threshold: n('Порог', 0.8, { min: 0 }), radius: n('Радиус', 0.5, { min: 0 }), tint: col('Оттенок', '#FFFFFF') }],
  ['grain', 'Зерно', { amount: n('Сила', 0.15, { ...main, min: 0 }), size: n('Размер', 1, { min: 0.1 }), animated: b('Живое (меняется по кадрам)', true, na) }],
  ['vignette', 'Виньетка', { amount: n('Сила', 0.3, { ...main, min: 0, max: 1 }), softness: n('Мягкость', 0.5, { min: 0, max: 1 }), color: col('Цвет', '#000000') }],
  ['letterbox', 'Кашетирование', { ratio: n('Соотношение', 2.39, { ...main, min: 1 }), color: col('Цвет полос', '#000000'), offset: n('Сдвиг', 0, { min: -1, max: 1 }) }],
  ['glitch', 'Глитч', {
    strength: n('Сила', 0.5, { ...main, min: 0, max: 1 }), blockSize: n('Размер блоков', 0.08, { min: 0.005, max: 1 }), frequency: n('Частота', 8, { min: 0, unit: 'раз/с' }),
    rgbShift: n('Сдвиг RGB', 0.3, { min: 0 }), seed: n('Зерно случайности', 1, { min: 0, step: 1, animatable: false }),
  }],
  ['echo', 'Эхо / шлейф', {
    copies: n('Копий', 4, { ...main, min: 1, max: 8, step: 1, animatable: false }), delay: n('Задержка', 0.05, { ...main, min: 0.005, max: 2, unit: 'с' }),
    decay: n('Затухание', 0.6, { min: 0, max: 1 }), blend: e('Наложение', ['add', 'screen', 'over', 'max'], 'add', na),
  }],
  ['mirror', 'Зеркало / калейдоскоп', { segments: n('Сегментов', 2, { ...main, min: 2, max: 24, step: 1 }), angle: n('Угол', 0, { unit: '°' }), center: v2('Центр', [0.5, 0.5]) }],
  ['pixelate', 'Пикселизация', { size: n('Размер пикселя', 12, { ...main, min: 1, unit: 'px @1080' }) }],
];
const effectCategories: Record<string, string> = {
  glow: 'Свет', bloom: 'Свет', flash: 'Свет', blur: 'Размытие', zoomBlur: 'Размытие',
  chromatic: 'Искажение', displace: 'Искажение', goo: 'Искажение', mirror: 'Искажение',
  glitch: 'Стилизация', pixelate: 'Стилизация', grade: 'Цвет и плёнка', grain: 'Цвет и плёнка',
  vignette: 'Цвет и плёнка', letterbox: 'Цвет и плёнка', echo: 'Время',
};
for (const [type, label, params] of effects) register({ kind: 'effect', type, label, params, fx: {
  version: 1, category: effectCategories[type]!, targets: ['layer', 'shot-post'], pipeline: 'legacy-hybrid',
  requirements: { api: 'webgl2', intermediate: 'rgba16f', depth: 'effect-specific' }, alpha: 'legacy-per-effect', enabled: true, mix: false,
} });

// Реестр показывает только подключённые к слою типы; Difference/Track Matte ждут второго источника.
export const KEYING_TYPES = ['chromaKey', 'colorKey', 'lumaKey', 'despill', 'matteRefine'] as const;
for (const type of KEYING_TYPES) {
  const def = KEYING_SPECS[type as KeyerType];
  // Ранее у keying диапазон work не использовался UI; не меняем существующие поля.
  const params = Object.fromEntries(Object.entries(def.params).map(([key, { work: _work, ...spec }]) => [key, spec]));
  register({ kind: 'effect', type, label: def.label, params, fx: {
    version: 1, category: 'Keying & Matte', targets: ['layer'], pipeline: 'keying-multipass',
    requirements: { api: 'webgl2', intermediate: 'rgba16f', depth: 'effect-specific' },
    alpha: 'premultiplied', enabled: true, mix: false,
  } });
}

// Track Matte и Difference Matte: второй вход — слой этой же сцены (контракт — src/core/second-input.ts). Матте — по премультиплицированному кадру слоя.
for (const type of SECOND_INPUT_KEYERS) {
  const def = KEYING_SPECS[type as KeyerType];
  const params = Object.fromEntries(Object.entries(def.params).map(([key, { work: _work, ...spec }]) => [key, spec]));
  register({ kind: 'effect', type, label: def.label, params, fx: {
    version: 1, category: 'Keying & Matte', targets: ['layer'], pipeline: 'keying-multipass', secondInput: { param: 'reference', role: 'matte' },
    requirements: { api: 'webgl2', intermediate: 'rgba16f', depth: 'effect-specific' },
    alpha: 'premultiplied', enabled: true, mix: false,
  } });
}

// Световые эффекты имеют новые ID; прежний flash и transition не меняются.
export const GLOW_TYPES = ['deepGlow', 'lightStreaks', 'lightSweep', 'flashPro'] as const;
for (const type of GLOW_TYPES) {
  const def = GLOW_SPECS[type];
  register({ kind: 'effect', type, label: type === 'flashPro' ? 'Flash Pro' : def.label, params: def.params, fx: {
    version: 1, category: 'Свет', targets: ['layer'], pipeline: 'glow-multipass',
    requirements: { api: 'webgl2', intermediate: 'rgba16f', depth: 'effect-specific' },
    alpha: 'premultiplied', enabled: true, mix: false,
  } });
}

/*
 * HLAE: сведение записанных проходов. Второй вход — по общему контракту src/core/second-input.ts (как Displacement Map в 25D):
 * ссылка `reference` — id слоя этой же композиции, роль 'matte' (из второго слоя берётся, что видно).
 * Это не эффекты цепочки: слой с ними сводится с тем, что под ним (renderer: #composeLayers).
 */
register({
  kind: 'effect', type: 'hlaePair', label: 'Пара чёрный/белый (HLAE)',
  params: {
    reference: txt('Проход на белом', '', { ...main, ref: 'layer', animatable: false, hint: 'Тот же проход HLAE, записанный на белом фоне. Слой с эффектом — запись на чёрном. Поверх кадра кладётся «всё ниже × (белый − чёрный) + чёрный»: так восстанавливаются и альфа, и сложение, и цветной дым. Без прохода на белом слой не рисуется (подменять нечем).' }),
    space: e('Цвет смешивания', ['linear', 'srgb'], 'linear', { ...main, animatable: false, optionLabels: { linear: 'Линейный свет', srgb: 'sRGB (кодированные значения)' }, hint: 'Где игра смешивала слой с кадром. В файлах HLAE это не записано: «Линейный свет» — физически верно для света; если сведение не совпадает с проходом normal, попробуйте sRGB.' }),
  },
  fx: { version: 1, category: 'HLAE', targets: ['layer'], secondInput: { param: 'reference', role: 'matte' }, pipeline: 'hlae-composite', requirements: { api: 'webgl2', intermediate: 'rgba16f', depth: 'effect-specific' }, alpha: 'premultiplied', enabled: true, mix: false },
});

register({
  kind: 'effect', type: 'hlaeOcclusion', label: 'Окклюзия по глубине (HLAE)',
  params: {
    reference: txt('Карта глубины', '', { ...main, ref: 'layer', animatable: false, hint: 'Слой глубины записи HLAE (EXR) в этой же композиции. Объект прячется там, где поверхность записи ближе к камере, чем он. Работает только с подтверждённой кодировкой глубины и в виде из камеры записи; в пропущенных кадрах объект не закрывается.' }),
    softness: n('Мягкость края', 0.05, { ...main, min: 0, max: 10, step: 0.01, unit: 'м', hint: 'Плавный переход по глубине: объект в пределах этого расстояния от поверхности закрыт частично. Край по картинке сглаживается на пиксель записи всегда.' }),
    bias: n('Запас перед поверхностью', 0.1, { ...main, min: 0, max: 10, step: 0.01, unit: 'м', hint: 'Объект, стоящий прямо на поверхности записи (надпись на стене, точка по глубине), не прячется в неё: закрывается только то, что глубже поверхности больше чем на этот запас.' }),
  },
  fx: { version: 1, category: 'HLAE', targets: ['layer'], secondInput: { param: 'reference', role: 'matte' }, pipeline: 'hlae-composite', requirements: { api: 'webgl2', intermediate: 'rgba16f', depth: 'effect-specific' }, alpha: 'premultiplied', enabled: true, mix: false },
});

// Motion FX 25C: новые ID; старые blur / zoomBlur не меняются. Временной motionBlur подключается отдельно (см. MOTION_TEMPORAL).
export const MOTION_TYPES = ['shake', 'zoomPunch', 'directionalBlur', 'radialBlur', 'vectorMotionBlur'] as const;
const MOTION_CATEGORY: Record<(typeof MOTION_TYPES)[number], string> = { shake: 'Движение', zoomPunch: 'Движение', directionalBlur: 'Размытие', radialBlur: 'Размытие', vectorMotionBlur: 'Размытие' };
for (const type of MOTION_TYPES) {
  const def = MOTION_SPECS[type as MotionType];
  register({ kind: 'effect', type, label: def.label, params: def.params, fx: {
    version: 1, category: MOTION_CATEGORY[type], targets: ['layer', 'shot-post'], pipeline: 'motion-multipass',
    requirements: { api: 'webgl2', intermediate: 'rgba16f', depth: 'effect-specific' },
    alpha: 'premultiplied', enabled: true, mix: false,
  } });
}

// Временной Motion Blur — ЛОКАЛЬНЫЙ эффект слоя: рендерер собирает сцену в моменты затвора и накапливает кадры слоя (см. core/motion/temporal.ts).
// В пост шота его нет намеренно: размытие всей сцены по времени — это глобальный затвор экспорта, подменять им локальный эффект нельзя.
register({ kind: 'effect', type: 'motionBlur', label: MOTION_SPECS.motionBlur.label, params: MOTION_SPECS.motionBlur.params, fx: {
  version: 1, category: 'Размытие', targets: ['layer'], pipeline: 'motion-multipass',
  requirements: { api: 'webgl2', intermediate: 'rgba16f', depth: 'effect-specific' },
  alpha: 'premultiplied', enabled: true, mix: false,
} });

// Distortion FX 25D: новые ID; старые displace / goo / chromatic не меняются. Displacement Map регистрируется отдельно (нужен второй вход).
for (const type of DISTORTION_TYPES) {
  const def = DISTORTION_SPECS[type as DistortionType];
  register({ kind: 'effect', type, label: def.label, params: def.params, fx: {
    version: 1, category: 'Искажение', targets: ['layer', 'shot-post'], pipeline: 'distortion-multipass',
    requirements: { api: 'webgl2', intermediate: 'rgba16f', depth: 'effect-specific' },
    alpha: 'premultiplied', enabled: true, mix: false,
  } });
}

// Displacement Map: второй вход — слой этой же сцены (контракт — src/core/second-input.ts; им же воспользуются Track Matte и Difference Matte).
for (const type of SECOND_INPUT_TYPES) {
  const def = DISTORTION_SPECS[type as DistortionType], hide = new Set(REGISTRY_HIDDEN_PARAMS[type as DistortionType] ?? []);
  register({ kind: 'effect', type, label: def.label, params: Object.fromEntries(Object.entries(def.params).filter(([k]) => !hide.has(k))), fx: {
    version: 1, category: 'Искажение', targets: ['layer', 'shot-post'], pipeline: 'distortion-multipass', secondInput: { param: 'reference', role: 'map' },
    requirements: { api: 'webgl2', intermediate: 'rgba16f', depth: 'effect-specific' },
    alpha: 'premultiplied', enabled: true, mix: false,
  } });
}

/* ───────────── Материал (свойство объекта) ───────────── */

register({
  kind: 'material', type: 'material', label: 'Материал',
  params: {
    slot: e('Где', ['all', 'face', 'bevel'], 'all', na),
    model: e('Модель', ['pbr', 'unlit', 'toon'], 'pbr', { ...main, animatable: false }),
    color: col('Цвет', '#F4F5F7', main),
    metalness: n('Металл', 0, { ...main, min: 0, max: 1 }),
    roughness: n('Шероховатость', 0.4, { ...main, min: 0, max: 1 }),
    map: txt('Текстура', '', na),
    mapScale: n('Масштаб текстуры', 1, { min: 0.01 }),
    emissive: col('Свечение: цвет', '#000000'),
    emissiveIntensity: n('Свечение: сила', 0, { min: 0 }),
    opacity: n('Непрозрачность', 1, { min: 0, max: 1 }),
    transmission: n('Пропускание (стекло)', 0, { min: 0, max: 1 }),
    ior: n('Преломление (IOR)', 1.5, { min: 1, max: 2.333 }),
    thickness: n('Толщина', 0.2, { min: 0 }),
    dispersion: n('Дисперсия', 0, { min: 0, max: 10 }),
    clearcoat: n('Лак', 0, { min: 0, max: 1 }),
    clearcoatRoughness: n('Лак: шероховатость', 0.1, { min: 0, max: 1 }),
    iridescence: n('Перламутр', 0, { min: 0, max: 1 }),
    iridescenceIOR: n('Перламутр: IOR', 1.3, { min: 1, max: 2.333 }),
    bump: n('Рельеф-шум: сила', 0, { min: 0, max: 1 }),
    bumpScale: n('Рельеф-шум: масштаб', 4, { min: 0.1 }),
    bumpSpeed: n('Рельеф-шум: скорость', 0),
    toonSteps: n('Тун: ступеней', 3, { min: 2, max: 8, step: 1, animatable: false }),
  },
});

/* ───────────── Аниматоры текста ───────────── */

register({
  kind: 'animator', type: 'reveal', label: 'Появление', layers: ['text3d'],
  params: {
    range: e('По', ['letter', 'word', 'line'], 'word', { ...main, animatable: false }),
    start: n('Начало', 0, { ...main, min: 0, unit: 'с' }),
    duration: n('Длительность', 0.3, { ...main, min: 0.01, unit: 'с' }),
    stagger: n('Задержка между', 0.05, { min: 0, unit: 'с' }),
    fromPosition: v3('Из позиции', [0, -0.3, 0]),
    fromScale: n('Из масштаба', 1.4, { min: 0 }),
    fromOpacity: n('Из прозрачности', 0, { min: 0, max: 1 }),
    fromBlur: n('Из размытия', 0.5, { min: 0 }),
    ease: e('Кривая', ['linear', 'ease', 'ease-in', 'ease-out', 'anticipate', 'overshoot'], 'overshoot', { animatable: false }),
  },
});

for (const type of ANIMATORS) register({ kind: 'animator', type, label: ANIMATOR_PARAMS[type].label, layers: [TEXT_LAYER], params: ANIMATOR_PARAMS[type].params });

/* ───────────── Модули частиц (порядок как в Niagara) ───────────── */

const modules: [string, string, ParticleStage, Record<string, ParamSpec>][] = [
  ['spawnRate', 'Спавн: поток', 'spawn', { rate: n('Частиц в секунду', 100, { ...main, min: 0 }) }],
  ['spawnBurst', 'Спавн: вспышки', 'spawn', { count: n('Частиц за вспышку', 200, { ...main, min: 0 }), on: e('По', ['beat', 'kick', 'snare', 'hat', 'bass', 'markers', 'times', 'start'], 'kick', { ...main, animatable: false }), times: { type: 'numlist', label: 'Моменты (с)', default: [], animatable: false } }],
  ['shape', 'Форма', 'init', { kind: e('Форма', ['point', 'box', 'sphere', 'ring', 'text', 'mesh'], 'point', { ...main, animatable: false, optionLabels: { point: 'Точка', box: 'Куб', sphere: 'Сфера', ring: 'Кольцо', text: 'Текст', mesh: 'Меши (пока точка)' } }), size: v3('Размер', [1, 1, 1], { link: true }), source: txt('Слой-источник', '', { animatable: false, ref: 'textLayer', hint: 'Для формы «Текст»: из каких букв рождаются частицы' }) }],
  ['init', 'Начальные параметры', 'init', { life: n('Жизнь', 1.5, { ...main, min: 0.01, unit: 'с' }), lifeVar: n('Разброс жизни', 0.3, { min: 0, max: 1 }), size: n('Размер', 0.03, { ...main, min: 0 }), sizeVar: n('Разброс размера', 0.5, { min: 0, max: 1 }), speed: n('Скорость', 1, { min: 0 }), speedVar: n('Разброс скорости', 0.5, { min: 0, max: 1 }), direction: v3('Направление', [0, 1, 0]), spread: n('Конус', 30, { min: 0, max: 180, unit: '°' }), tangent: n('Вихрь (по касательной)', 0, { ...main, sparse: true, unit: 'м/с', hint: 'Начальная скорость вокруг оси Z формы: плюс — против часовой стрелки, минус — по часовой. У формы «Точка» оси нет — не действует.' }), color: col('Цвет', '#FF9F43', main) }],
  ['gravity', 'Гравитация', 'update', { strength: n('Сила', -1, main) }],
  ['curl', 'Curl-шум', 'update', { strength: n('Сила', 0.5, main), scale: n('Масштаб', 1, { min: 0.01 }), speed: n('Скорость', 0.5) }],
  ['attract', 'Притяжение', 'update', { target: v3('Точка', [0, 0, 0]), strength: n('Сила', 1, main) }],
  ['drag', 'Сопротивление', 'update', { amount: n('Сила', 0.5, { ...main, min: 0 }) }],
  ['overLife', 'За время жизни', 'update', { sizeEnd: n('Размер в конце (×)', 0, { ...main, min: 0 }), fadeIn: n('Появление (доля жизни)', 0.1, { min: 0, max: 1 }), fadeOut: n('Угасание (доля жизни)', 0.4, { min: 0, max: 1 }), colorEnd: col('Цвет в конце', '#FFFFFF'), colorShift: n('Сдвиг к цвету', 0, { min: 0, max: 1 }) }],
  ['render', 'Отрисовка', 'render', { mode: e('Вид', ['sprite', 'streak', 'mesh'], 'sprite', { ...main, animatable: false }), blend: e('Смешивание', ['add', 'alpha'], 'add', { animatable: false }), softness: n('Мягкость', 0.5, { min: 0, max: 1 }), stretch: n('Растяжение по скорости', 0, { min: 0 }) }],
];
for (const [type, label, stage, params] of modules) register({ kind: 'module', type, label, stage, params });

/* ───────────── Поведения (на параметре) ───────────── */

register({
  kind: 'behavior', type: 'trigger', label: 'Триггер (пульс, реакция на звук)',
  params: {
    source: e('Источник', ['beat', 'kick', 'snare', 'hat', 'bass', 'markers', 'times'], 'beat', { animatable: false }),
    /** Для 'beat': каждые N долей. */
    division: n('Каждые N долей', 1, { min: 0.125, animatable: false }),
    /** Для 'markers': id меток через запятую; пусто — все метки. */
    markers: txt('Метки', '', { animatable: false }),
    /** Для 'times': моменты в секундах. */
    times: { type: 'numlist', label: 'Моменты (с)', default: [], animatable: false },
    /** Дорожка с анализом для kick/snare/hat; пусто — дорожка сетки. */
    track: txt('Аудиодорожка', '', { animatable: false }),
    amount: n('Сила', 0.2, { animatable: false }),
    attack: n('Атака', 0.02, { min: 0, unit: 'с', animatable: false }),
    release: n('Спад', 0.25, { min: 0.001, unit: 'с', animatable: false }),
    mode: e('Как применять', ['add', 'multiply'], 'add', { animatable: false }),
    mask: v3('Оси (для векторов)', [1, 1, 1], { animatable: false }),
  },
});

register({
  kind: 'behavior', type: 'wiggle', label: 'Дрожание (wiggle)',
  params: {
    freq: n('Частота', 2, { min: 0, unit: 'Гц', animatable: false }),
    amount: n('Сила', 0.1, { animatable: false }),
    octaves: n('Октавы', 1, { min: 1, max: 4, step: 1, animatable: false }),
    mask: v3('Оси (для векторов)', [1, 1, 1], { animatable: false }),
  },
});

/* ───────────── Переходы на склейке ───────────── */

const transitions: [string, string, Record<string, ParamSpec>][] = [
  ['cut', 'Склейка', {}],
  ['fade', 'Растворение', {}],
  ['whip', 'Whip-pan', { direction: e('Направление', ['left', 'right', 'up', 'down'], 'left', { animatable: false }), blur: n('Размытие', 0.8, { min: 0 }) }],
  ['zoom', 'Зум', { amount: n('Сила', 0.6, { min: 0 }) }],
  ['flash', 'Вспышка', { color: col('Цвет', '#FFFFFF') }],
  ['silhouette', 'Силуэт', { shape: txt('Силуэт (слой)', '', { animatable: false }) }],
];
for (const [type, label, params] of transitions) register({ kind: 'transition', type, label, params });
