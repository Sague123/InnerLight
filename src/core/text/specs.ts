/**
 * Описания слоя `text2d` («2D-текст») и его аниматоров. Регистрирует их реестр (registry.ts): схема, Store, команды, evaluate, ключи,
 * поведения, выражения и инспектор работают с ними как со всеми остальными типами.
 *
 * Единицы: место слоя и ширина блока — пиксели композиции от центра кадра (x вправо, y вверх), как у «Плашки» и «Медиа».
 * Сдвиги, размытие и разброс аниматоров — в кеглях: пресет выглядит одинаково при любом размере текста.
 * Поворот положительный — против часовой стрелки (как у остальных слоёв).
 */
import type { ParamSpec } from '../registry.js';
import { STROKE_ALIGNS, STROKE_JOINS } from '../shape.js';
import { DEFAULT_FONT } from './bundled.js';
import { TEXT_EASES, TEXT_EASE_LABELS } from './ease.js';

const n = (label: string, def: number, o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'number', label, default: def, ...o });
const v2 = (label: string, def: number[], o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'vec2', label, default: def, ...o });
const v3 = (label: string, def: number[], o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'vec3', label, default: def, ...o });
const col = (label: string, def: string, o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'color', label, default: def, ...o });
/** Флаги, варианты и текст здесь тоже анимируются — ключами-ступеньками (движок это уже умеет: lerpValue переключает на ключе). */
const b = (label: string, def: boolean, o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'bool', label, default: def, animatable: true, ...o });
const e = (label: string, options: readonly string[], def: string, labels: Record<string, string> = {}, o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'enum', label, options, optionLabels: labels, default: def, animatable: true, ...o });
const txt = (label: string, def: string, o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'text', label, default: def, animatable: true, ...o });
const main = { tier: 'main' as const };
const pct = { min: 0, max: 1, display: 'percent' as const };

export const ALIGNS = ['left', 'center', 'right', 'justify'] as const;
export const VALIGNS = ['top', 'middle', 'bottom'] as const;
export const WRAPS = ['none', 'word', 'char'] as const;
export const FITS = ['none', 'block', 'line'] as const;
export const CASES = ['none', 'upper', 'lower'] as const;

export const TEXT_LAYER = 'text2d';
export const ANIMATORS = ['textStagger', 'textRange', 'textPulse', 'textWiggle', 'textStep'] as const;
export type AnimatorType = (typeof ANIMATORS)[number];

export const TEXT2D_PARAMS: Record<string, ParamSpec> = {
  guide: { type: 'bool', label: 'Только как источник', default: false, tier: 'all', animatable: false },
  text: txt('Текст', 'ТЕКСТ', { ...main, multiline: true, hint: '*слово* — акцент (второй цвет), \\* — сама звёздочка. Ключи меняют текст ступенькой.' }),
  font: txt('Шрифт', DEFAULT_FONT, { ...main, ref: 'font', hint: 'id шрифта: встроенный (bundled:…) или шрифт проекта (font_…). Ключи меняют гарнитуру ступенькой.' }),
  weight: n('Насыщенность', 800, { ...main, min: 1, max: 1000, step: 1, work: [100, 900], hint: 'У вариативного шрифта — плавно, у обычного — ближайшее начертание' }),
  italic: b('Курсив', false, main),
  size: n('Кегль', 160, { ...main, min: 1, max: 4000, step: 1, unit: 'px', work: [8, 600] }),
  tracking: n('Трекинг', 0, { ...main, min: -1, max: 10, step: 0.005, unit: 'кегля', work: [-0.2, 1] }),
  leading: n('Интерлиньяж', 1.2, { ...main, min: 0.1, max: 10, step: 0.01, unit: '×', work: [0.6, 3] }),
  align: e('Выравнивание', ALIGNS, 'center', { left: 'Влево', center: 'По центру', right: 'Вправо', justify: 'По ширине' }, main),
  valign: e('По вертикали', VALIGNS, 'middle', { top: 'Сверху', middle: 'По центру', bottom: 'Снизу' }),
  wrap: e('Перенос', WRAPS, 'none', { none: 'Нет', word: 'По словам', char: 'По буквам' }, main),
  boxWidth: n('Ширина блока', 1400, { ...main, min: 1, unit: 'px', hint: 'Для переноса, подгонки и выравнивания по ширине' }),
  fit: e('Подогнать под ширину', FITS, 'none', { none: 'Нет', block: 'Весь блок', line: 'Каждую строку' }),
  maxSize: n('Кегль не больше', 0, { min: 0, max: 4000, unit: 'px', hint: 'Предел для подгонки: короткое слово не станет выше кадра. 0 — без предела' }),
  letterCase: e('Регистр', CASES, 'none', { none: 'Как набрано', upper: 'ПРОПИСНЫЕ', lower: 'строчные' }),
  kerning: b('Кернинг', true),
  fill: b('Заливка', true, main),
  fillColor: col('Цвет заливки', '#F4F5F7', main),
  fillOpacity: n('Непрозрачность заливки', 1, pct),
  accentColor: col('Цвет акцента', '#FFB020', main),
  stroke: b('Обводка', false, main),
  strokeColor: col('Цвет обводки', '#FFFFFF', main),
  strokeWidth: n('Толщина обводки', 6, { ...main, min: 0, max: 400, unit: 'px' }),
  strokeOpacity: n('Непрозрачность обводки', 1, pct),
  strokeAlign: e('Положение обводки', STROKE_ALIGNS, 'outside', { center: 'По контуру', inside: 'Внутрь', outside: 'Наружу' }),
  strokeJoin: e('Углы обводки', STROKE_JOINS, 'round', { miter: 'Острые', round: 'Круглые', bevel: 'Срез' }),
  space: { type: 'enum', label: 'Где', options: ['frame', 'scene'], optionLabels: { frame: 'В кадре', scene: 'В 3D-сцене' }, default: 'frame', animatable: false },
  position: v3('Позиция', [0, 0, 0], main),
  rotation: v3('Поворот', [0, 0, 0], { ...main, unit: '°' }),
  scale: n('Масштаб', 1, { ...main, min: 0, display: 'percent' }),
  opacity: n('Прозрачность', 1, { ...main, ...pct }),
};

export const UNITS = ['letter', 'word', 'line', 'all'] as const;
export const ORDERS = ['forward', 'backward', 'center', 'edges', 'random'] as const;
const UNIT_LABELS = { letter: 'Буквы', word: 'Слова', line: 'Строки', all: 'Весь текст' };
const ORDER_LABELS = { forward: 'По порядку', backward: 'С конца', center: 'От центра', edges: 'От краёв', random: 'Случайно' };
export const PIVOTS = ['center', 'baseline', 'top', 'left', 'right'] as const;
export const MASKS = ['none', 'line', 'unit'] as const;
export const ONLYS = ['all', 'accent', 'plain'] as const;

/** Кого двигает аниматор. */
const who = (unit: string, order = 'forward') => ({
  unit: e('По', UNITS, unit, UNIT_LABELS, main),
  order: e('Направление', ORDERS, order, ORDER_LABELS, main),
  seed: n('Seed', 0, { min: 0, max: 1e6, step: 1, hint: 'Случайный порядок, разброс и подмена букв. Общее зерно — у клипа.' }),
  only: e('Только', ONLYS, 'all', { all: 'Весь текст', accent: 'Акценты', plain: 'Кроме акцентов' }),
});
/** Что делает аниматор при полном влиянии (вес 1). Вес 0 — текст как в слое. */
const does = (d: Partial<Record<string, ParamSpec['default']>> = {}): Record<string, ParamSpec> => {
  const p: Record<string, ParamSpec> = {
    amount: n('Влияние', 1, { ...main, min: -10, max: 10, step: 0.01, display: 'percent', hint: 'Общий множитель: удобно вешать ключи и реакцию на звук' }),
    position: v2('Сдвиг', [0, 0], { ...main, unit: 'кегля' }),
    scale: v2('Масштаб', [1, 1], { ...main, link: true, display: 'percent' }),
    rotation: n('Поворот', 0, { ...main, unit: '°' }),
    opacity: n('Прозрачность', 1, { ...main, ...pct }),
    color: col('Цвет', '#FFB020'),
    colorAmount: n('Сила цвета', 0, pct),
    weight: n('Насыщенность', 0, { min: -900, max: 900, step: 1, hint: 'Прибавка к насыщенности — только у вариативных шрифтов. Ширина места буквы не меняется, строка не дышит.' }),
    skew: n('Наклон', 0, { min: -80, max: 80, unit: '°' }),
    flip: v2('Переворот (X, Y)', [0, 0], { unit: '°', hint: 'Вокруг горизонтальной и вертикальной оси, без перспективы' }),
    blur: n('Размытие', 0, { min: 0, max: 4, step: 0.01, unit: 'кегля' }),
    tracking: n('Трекинг', 0, { min: -2, max: 20, step: 0.01, unit: 'кегля' }),
    fillOpacity: n('Непрозрачность заливки', 1, pct),
    strokeOpacity: n('Непрозрачность обводки', 1, pct),
    scatter: v2('Разброс места', [0, 0], { unit: 'кегля', hint: 'Каждому фрагменту — свой случайный сдвиг до ± этого' }),
    spin: n('Разброс поворота', 0, { unit: '°' }),
    scramble: n('Подмена букв', 0, { ...pct, hint: 'Доля букв, показанных случайными знаками' }),
    glyphs: txt('Знаки подмены', 'АБВГДЕЖЗИКЛМНПРСТ0123456789#%&/<>+=', {}),
    scrambleRate: n('Частота подмены', 18, { min: 0.1, max: 240, unit: 'Гц' }),
    pivot: e('Вокруг чего', PIVOTS, 'center', { center: 'Центр', baseline: 'Базовая линия', top: 'Верх', left: 'Левый край', right: 'Правый край' }),
    mask: e('Маска', MASKS, 'none', { none: 'Нет', line: 'Строка', unit: 'Фрагмент' }, { hint: 'Фрагмент виден только внутри своего места: «выезд из-под строки»' }),
  };
  for (const [k, v] of Object.entries(d)) p[k] = { ...p[k]!, default: v! };
  return p;
};
const ease = (def: string) => e('Кривая', TEXT_EASES, def, TEXT_EASE_LABELS, main);
const EVENT_LABELS = { beat: 'Доли', kick: 'Бочка', snare: 'Снейр', hat: 'Хэт', bass: 'Бас', markers: 'Метки', times: 'Моменты', words: 'Слова песни' };
/** Источник событий — те же имена и смысл, что у поведения «Триггер» (eventTimes ядра). */
const events = {
  division: n('Каждые N долей', 1, { min: 0.125, max: 64 }),
  markers: txt('Метки', '', { animatable: false, hint: 'id меток через запятую; пусто — все' }),
  times: { type: 'numlist', label: 'Моменты (с)', default: [], animatable: false } as ParamSpec,
  track: txt('Аудиоклип', '', { animatable: false }),
};
/**
 * Часы аниматора — тот же контракт, что у эффектов Motion (25C): ключи, старт от начала и дрожание идут по времени сцены или родительского
 * таймлайна. События (доли, удары, метки, моменты, слова) стоят на таймлайне всегда, при любых часах.
 */
const CLOCK: ParamSpec = { type: 'enum', label: 'Часы', options: ['scene', 'track'], optionLabels: { scene: 'Сцены', track: 'Таймлайна' }, default: 'scene', tier: 'all', animatable: false, hint: 'Сцены — ключи и старт от начала замедляются, идут назад и замирают вместе с шотом. Таймлайна — идут по времени монтажа при любой скорости шота, ключи можно ставить на метки. Удары и метки всегда попадают в свой момент.' };

export const ANIMATOR_PARAMS: Record<AnimatorType, { label: string; params: Record<string, ParamSpec> }> = {
  textStagger: {
    label: 'Текст: по очереди',
    params: {
      phase: e('Фаза', ['in', 'out'], 'in', { in: 'Появление', out: 'Уход' }, main),
      sync: e('Старт', ['start', 'end', 'beat', 'kick', 'snare', 'hat', 'bass', 'markers', 'times', 'words'], 'start', { start: 'От начала шота', end: 'К концу шота', ...EVENT_LABELS }, main),
      per: e('Событие запускает', ['unit', 'word', 'line', 'all'], 'word', { unit: 'Фрагмент', word: 'Слово', line: 'Строку', all: 'Весь текст' }),
      start: n('Сдвиг старта', 0, { ...main, unit: 'с' }),
      duration: n('Длительность', 0.5, { ...main, min: 0.001, unit: 'с' }),
      stagger: n('Задержка между', 0.04, { ...main, min: 0, unit: 'с' }),
      land: n('Что попадает на событие', 0, { ...pct, hint: '0 — начало движения, 100 % — конец (фрагмент приземляется ровно на метку)' }),
      ease: ease('expo-out'),
      ...events,
      ...who('letter'),
      ...does({ position: [0, -0.6], opacity: 0 }),
    },
  },
  textRange: {
    label: 'Текст: диапазон',
    params: {
      start: n('Начало', 0, { ...main, min: -2, max: 3, step: 0.01, display: 'percent' }),
      end: n('Конец', 1, { ...main, min: -2, max: 3, step: 0.01, display: 'percent' }),
      offset: n('Сдвиг', 0, { ...main, min: -3, max: 3, step: 0.01, display: 'percent' }),
      shape: e('Форма', ['square', 'rampUp', 'rampDown', 'triangle', 'round', 'smooth'], 'square', { square: 'Прямоугольник', rampUp: 'Подъём', rampDown: 'Спад', triangle: 'Треугольник', round: 'Купол', smooth: 'Колокол' }, main),
      feather: n('Мягкость края', 0, { min: 0, max: 2, step: 0.01, display: 'percent', hint: 'Только у прямоугольника: доля текста, на которой влияние нарастает' }),
      ease: ease('linear'),
      invert: b('Наоборот (вне диапазона)', false),
      ...who('letter'),
      ...does({ opacity: 0 }),
    },
  },
  textPulse: {
    label: 'Текст: удар волной',
    params: {
      source: e('Источник', ['beat', 'kick', 'snare', 'hat', 'bass', 'markers', 'times', 'words'], 'kick', EVENT_LABELS, main),
      attack: n('Атака', 0.015, { min: 0, unit: 'с' }),
      release: n('Спад', 0.18, { ...main, min: 0.001, unit: 'с' }),
      stagger: n('Задержка волны', 0.015, { ...main, min: 0, unit: 'с' }),
      hits: e('Удар задевает', ['all', 'turn'], 'all', { all: 'Всех', turn: 'Следующего по очереди' }, { hint: 'По очереди: первое событие — первый фрагмент, второе — второй… Так подсвечивается текущее слово' }),
      chance: n('Доля фрагментов', 1, { ...pct, hint: 'Каждый удар задевает случайную часть фрагментов' }),
      ...events,
      ...who('letter', 'center'),
      ...does({ position: [0, 0.18], scale: [1.15, 1.15] }),
    },
  },
  textWiggle: {
    label: 'Текст: дрожание',
    params: {
      freq: n('Частота', 2, { ...main, min: 0, max: 120, unit: 'Гц' }),
      mode: e('Характер', ['smooth', 'step'], 'smooth', { smooth: 'Плавно', step: 'Рывками' }, main),
      correlation: n('Вместе с соседями', 0, { ...main, ...pct }),
      ...who('letter'),
      ...does({ position: [0.05, 0.05], rotation: 4 }),
    },
  },
  textStep: {
    label: 'Текст: по одному',
    params: {
      unit: e('Показывать', ['word', 'line', 'letter'], 'word', { word: 'Слово', line: 'Строку', letter: 'Букву' }, main),
      source: e('Смена на', ['beat', 'kick', 'snare', 'hat', 'bass', 'markers', 'times', 'words'], 'beat', EVENT_LABELS, main),
      before: e('До первого события', ['first', 'none'], 'first', { first: 'Первый фрагмент', none: 'Пусто' }, { ...main, hint: '«Первый фрагмент» уже стоит в кадре, и первое событие его не меняет' }),
      after: e('Когда текст кончился', ['hold', 'loop', 'none'], 'hold', { hold: 'Держать последний', loop: 'По кругу', none: 'Пусто' }, main),
      color: col('Цвет через один', '#FFB020', main),
      colorAmount: n('Сила цвета', 0, { ...main, ...pct }),
      ...events,
    },
  },
};
for (const a of Object.values(ANIMATOR_PARAMS)) a.params.clock = CLOCK;

/** Аниматоры 2D-текста; «Появление» (reveal) — у 3D-текста. Кому что подходит, проверяет реестр (NodeSpec.layers). */
export const isTextAnimator = (type: string): type is AnimatorType => (ANIMATORS as readonly string[]).includes(type);
