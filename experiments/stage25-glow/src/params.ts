/**
 * Описания параметров световых эффектов (Deep Glow, Light Streaks, Light Sweep, Flash) и пресеты.
 *
 * Форма ParamSpec совпадает с `src/core/registry.ts` (number / color / bool / enum, min / max / step / default),
 * но объявлена ЛОКАЛЬНО — прототип ничего не импортирует из ядра и не регистрирует. Реестр остаётся единственным;
 * при интеграции эти таблицы переносятся в него как `kind: 'effect'` (README, «Подключение»).
 *
 * Единицы: «px @1080» — пиксели при высоте кадра 1080; план умножает их на `высота / 1080`, поэтому один и тот же
 * радиус выглядит одинаково в Full HD и 4K. Яркости (`threshold`) — линейный свет, 1.0 = диффузный белый (до тональной кривой).
 */
export type ParamType = 'number' | 'color' | 'bool' | 'enum';
export interface ParamSpec {
  type: ParamType;
  label: string;
  default: number | string | boolean;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: readonly string[];
  /** Можно ли анимировать ключами. Enum и bool — нет; числа и цвета — да. */
  animatable?: boolean;
  tier?: 'main' | 'all';
  /** Рабочий диапазон — уже допустимого min…max. */
  work?: [number, number];
  hint?: string;
}

export type EffectType = 'deepGlow' | 'lightStreaks' | 'lightSweep' | 'flashPro';
export type ParamValues = Record<string, number | string | boolean>;

const n = (label: string, def: number, o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'number', label, default: def, min: 0, max: 1, step: 0.01, animatable: true, ...o });
const e = (label: string, def: string, options: readonly string[], o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'enum', label, default: def, options, animatable: false, ...o });
const c = (label: string, def: string, o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'color', label, default: def, animatable: true, ...o });
const b = (label: string, def: boolean, o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'bool', label, default: def, animatable: false, ...o });
const main = { tier: 'main' } as const;

export const LIMITS = {
  /** Уровней пирамиды у Deep Glow. */
  levels: [6, 8] as const,
} as const;

const BLEND = e('Наложение', 'add', ['add', 'screen', 'lighten'], { tier: 'main', hint: 'add — сложение света (HDR, ничего не обрезается); screen — свет добавляется тем слабее, чем ярче сам кадр (в HDR-безопасной форме g·(1−min(s,1))); lighten — максимум из кадра и свечения.' });
const ALPHA_MODE = e('Альфа свечения', 'additive', ['additive', 'coverage'], { hint: 'additive — свет добавляется к цвету, альфа слоя не меняется (так композитится поверх видео); coverage — альфа расширяется на ореол (нужно, если слой выгружается с прозрачностью).' });

export const GLOW_SPECS: Record<EffectType, { label: string; params: Record<string, ParamSpec> }> = {
  deepGlow: {
    label: 'Deep Glow',
    params: {
      intensity: n('Интенсивность', 1, { ...main, min: 0, max: 10, work: [0, 3], hint: 'Множитель всего свечения (HDR, без верхнего предела по яркости).' }),
      radius: n('Радиус', 40, { ...main, min: 1, max: 200, step: 1, unit: 'px @1080', work: [5, 150], hint: 'σ основного ореола при высоте кадра 1080; масштабируется высотой кадра, поэтому в 4K выглядит так же.' }),
      tail: n('Хвост', 0.5, { ...main, work: [0, 1], hint: '0 — компактный гауссов ореол; 1 — энергия поровну по октавам (степенной хвост ~1/r², как у настоящего источника света).' }),
      threshold: n('Порог', 0.8, { ...main, min: 0, max: 16, work: [0, 4], hint: 'Яркость (максимум каналов, линейный свет), с которой пиксель начинает светить; 1.0 — диффузный белый. 0 — светится всё.' }),
      softness: n('Мягкость порога', 0.5, { work: [0, 1], hint: 'Ширина перехода порога (колено, как в Unreal Bloom): 0 — жёсткий срез, 1 — очень плавный.' }),
      saturation: n('Насыщенность', 1, { min: 0, max: 3, work: [0, 2], hint: 'Насыщенность света ореола (1 — как у источника; 0 — серый; >1 — ярче цвета).' }),
      core: n('Ядро', 0.3, { min: 0, max: 4, work: [0, 2], hint: 'Дополнительная доля неразмытого света над порогом: горячее ядро поверх ореола.' }),
      hue: n('Сдвиг оттенка', 0, { min: -180, max: 180, step: 1, unit: '°', work: [-180, 180], hint: 'Поворот оттенка света ореола вокруг серой оси (линейный RGB).' }),
      tint: c('Оттенок (множитель)', '#FFFFFF', { hint: 'Цвет-множитель всего ореола; белый — без изменений.' }),
      coreColor: c('Цвет ядра', '#FFFFFF', { hint: 'Цвет у ядра для градиента ядро→хвост (множитель).' }),
      tailColor: c('Цвет хвоста', '#FFFFFF', { hint: 'Цвет у дальнего хвоста для градиента ядро→хвост (множитель).' }),
      gradient: n('Градиент ядро→хвост', 0, { work: [0, 1], hint: '0 — градиента нет; 1 — цвет плавно идёт от «цвета ядра» к «цвету хвоста» по масштабам размытия.' }),
      blend: BLEND,
      alphaMode: ALPHA_MODE,
      glowOnly: b('Только свечение', false, { ...main, hint: 'Вывести только ореол (без исходного кадра) — для настройки и отдельных кадров.' }),
      levels: n('Уровней размытия', 7, { min: 6, max: 8, step: 1, animatable: false, hint: 'Число уровней пирамиды в финальном качестве (6–8). Превью понижает качество само (контекст плана), документ не меняется.' }),
    },
  },
  lightStreaks: {
    label: 'Light Streaks',
    params: {
      intensity: n('Интенсивность', 1.5, { ...main, min: 0, max: 30, work: [0, 8], hint: 'Яркость лучей (множитель, HDR). Каждый луч получает её целиком — сумма растёт с числом направлений.' }),
      length: n('Длина', 300, { ...main, min: 4, max: 1000, step: 1, unit: 'px @1080', work: [20, 700], hint: 'Дальность луча в каждую сторону от источника (до практически нулевой яркости); масштабируется высотой кадра.' }),
      angle: n('Угол', 0, { ...main, min: -180, max: 180, step: 1, unit: '°', work: [-90, 90], hint: '0° — горизонталь, положительный — против часовой стрелки (как на экране). Лучи симметричны: 180° = 0°.' }),
      width: n('Ширина', 8, { ...main, min: 1, max: 60, step: 0.5, unit: 'px @1080', work: [2, 30], hint: 'Толщина луча (полная ширина на половине яркости). Ниже ≈4–6 px не уходит: луч считается на ¼ разрешения.' }),
      directions: n('Направления', 1, { ...main, min: 1, max: 6, step: 1, animatable: false, hint: 'Число осей лучей; оси равномерно делят 180°, каждая даёт луч в обе стороны (1 → 2 луча, 4 → 8 лучей).' }),
      falloff: n('Затухание', 0.5, { ...main, work: [0, 1], hint: '0 — медленный спад ~1/r (длинный «жгут»), 1 — быстрый ~1/r² (короткий яркий луч у источника).' }),
      threshold: n('Порог', 1, { work: [0, 4], min: 0, max: 16, hint: 'Яркость, с которой пиксель даёт лучи (как у Deep Glow: максимум каналов, линейный свет).' }),
      softness: n('Мягкость порога', 0.5, { work: [0, 1], hint: 'Ширина колена порога.' }),
      color: c('Цвет', '#FFFFFF', { ...main, hint: 'Цвет лучей: множитель цвета источника (белый — цвет источника, как есть).' }),
      blend: BLEND,
      alphaMode: ALPHA_MODE,
      glowOnly: b('Только лучи', false, { hint: 'Вывести только лучи без исходного кадра.' }),
    },
  },
  lightSweep: {
    label: 'Light Sweep',
    params: {
      position: n('Позиция', 0.5, { ...main, min: -1, max: 2, work: [0, 1], hint: 'Положение центра полосы вдоль направления движения: 0 — полоса целиком за краем кадра в начале пути, 1 — целиком за противоположным краем (учитывает угол и ширину). Анимируется обычными ключами.' }),
      angle: n('Угол', 25, { ...main, min: -180, max: 180, step: 1, unit: '°', work: [-90, 90], hint: 'Направление движения полосы: 0° — слева направо, 90° — снизу вверх (против часовой стрелки, как на экране). Сама полоса перпендикулярна движению.' }),
      width: n('Ширина', 160, { ...main, min: 1, max: 2000, step: 1, unit: 'px @1080', work: [10, 600], hint: 'Полная ширина полосы по основанию (до нуля яркости); масштабируется высотой кадра.' }),
      softness: n('Мягкость', 0.7, { ...main, work: [0, 1], hint: '0 — резкие края полосы (плоская вершина), 1 — гладкий колокол без плоской части.' }),
      intensity: n('Яркость', 1.2, { ...main, min: 0, max: 20, work: [0, 5], hint: 'Множитель цвета полосы (HDR, не обрезается).' }),
      color: c('Цвет', '#FFFFFF', { ...main, hint: 'Цвет света полосы.' }),
      mode: e('Режим', 'highlight', ['highlight', 'reveal'], { tier: 'main', hint: 'highlight — блик, прибавляется к кадру; reveal — всё позади полосы открывается, впереди скрыто, на кромке яркая полоса (появление текста).' }),
      maskByAlpha: b('По альфе слоя', true, { hint: 'Свет добавляется только там, где у слоя есть непрозрачность (блик лежит на объекте, а не в пустоте). Выключено — полоса светит и на прозрачном.' }),
    },
  },
  flashPro: {
    label: 'Flash Pro',
    params: {
      intensity: n('Интенсивность', 1, { ...main, min: 0, max: 10, work: [0, 3], hint: 'Сила вспышки (HDR). Атаку и затухание задают ключами этого параметра (например 0 → 2 за 2 кадра, затем спад по кривой) — шейдер времени не знает; так же её сможет вести звук.' }),
      color: c('Цвет', '#FFFFFF', { ...main, hint: 'Цвет вспышки (линейный свет после декодирования sRGB-значения).' }),
      blend: e('Наложение', 'add', ['add', 'screen', 'mix'], { ...main, hint: 'add — прибавить свет (HDR, ничего не обрезается); screen — прибавить тем слабее, чем ярче кадр; mix — перекрасить кадр в цвет вспышки (при интенсивности 1 — целиком, выше 1 — ещё и ярче).' }),
      maskByAlpha: b('По альфе слоя', true, { hint: 'Вспышка действует только там, где у слоя есть непрозрачность. Выключено — заливает и прозрачное (для вспышки поверх всего кадра).' }),
    },
  },
};

export const defaultsOf = (type: EffectType): ParamValues => Object.fromEntries(Object.entries(GLOW_SPECS[type].params).map(([k, s]) => [k, s.default]));

/** Прижать значения к схеме (как делает схема проекта): числа — в min…max, enum — к допустимым, цвет — #RRGGBB. */
export function normalizeParams(type: EffectType, input: Partial<ParamValues> = {}): ParamValues {
  const out: ParamValues = {};
  for (const [k, s] of Object.entries(GLOW_SPECS[type].params)) {
    const v = input[k];
    if (s.type === 'number') {
      const x = typeof v === 'number' && Number.isFinite(v) ? v : (s.default as number);
      const q = Math.min(Math.max(x, s.min ?? -Infinity), s.max ?? Infinity);
      out[k] = s.step === 1 && s.animatable === false ? Math.round(q) : q;   // целые неанимируемые (levels, directions)
    } else if (s.type === 'bool') out[k] = typeof v === 'boolean' ? v : (s.default as boolean);
    else if (s.type === 'enum') out[k] = typeof v === 'string' && s.options!.includes(v) ? v : (s.default as string);
    else out[k] = typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toUpperCase() : (s.default as string);
  }
  return out;
}

export interface GlowPreset { id: string; name: string; type: EffectType; params: Partial<ParamValues> }
export const GLOW_PRESETS: GlowPreset[] = [
  { id: 'soft-glow', name: 'Soft Glow', type: 'deepGlow', params: { intensity: 0.8, radius: 60, tail: 0.25, threshold: 0.6, softness: 0.8, saturation: 1, core: 0, hue: 0, gradient: 0 } },
  { id: 'neon', name: 'Neon', type: 'deepGlow', params: { intensity: 1.2, radius: 22, tail: 0.55, threshold: 0.9, softness: 0.5, saturation: 1.35, core: 0.5, hue: 0, gradient: 0 } },
  { id: 'deep-glow', name: 'Deep Glow', type: 'deepGlow', params: { intensity: 1, radius: 70, tail: 0.8, threshold: 0.8, softness: 0.6, saturation: 1, core: 0.4, hue: 0, gradient: 0 } },
  { id: 'white-hot', name: 'White Hot', type: 'deepGlow', params: { intensity: 1.1, radius: 45, tail: 0.6, threshold: 0.9, softness: 0.5, saturation: 1, core: 1.2, coreColor: '#FFFFFF', tailColor: '#FF6A1F', gradient: 1 } },
  { id: 'cinematic-bloom', name: 'Cinematic Bloom', type: 'deepGlow', params: { intensity: 0.5, radius: 150, tail: 1, threshold: 1, softness: 1, saturation: 1.1, core: 0, tint: '#FFE9D2', gradient: 0 } },
  { id: 'anamorphic', name: 'Anamorphic', type: 'lightStreaks', params: { intensity: 2.5, length: 700, angle: 0, width: 5, directions: 1, falloff: 0.35, threshold: 1.2, softness: 0.6, color: '#6FB8FF' } },
  { id: 'starburst', name: 'Starburst', type: 'lightStreaks', params: { intensity: 1.8, length: 360, angle: 22.5, width: 4, directions: 4, falloff: 0.6, threshold: 1.5, softness: 0.5, color: '#FFF0D8' } },
  { id: 'metallic-sweep', name: 'Metallic Sweep', type: 'lightSweep', params: { position: 0.5, angle: 25, width: 170, softness: 0.8, intensity: 1.4, color: '#FFF3DC', mode: 'highlight', maskByAlpha: true } },
  { id: 'text-reveal', name: 'Text Reveal', type: 'lightSweep', params: { position: 0.5, angle: 0, width: 130, softness: 0.55, intensity: 2.4, color: '#FFE2B0', mode: 'reveal', maskByAlpha: true } },
  { id: 'white-hit', name: 'White Hit', type: 'flashPro', params: { intensity: 1.5, color: '#FFFFFF', blend: 'add', maskByAlpha: true } },
  { id: 'red-impact', name: 'Red Impact', type: 'flashPro', params: { intensity: 2, color: '#FF2010', blend: 'screen', maskByAlpha: true } },
];
export function applyPreset(type: EffectType, current: Partial<ParamValues>, preset: GlowPreset): ParamValues {
  if (preset.type !== type) throw new Error(`Пресет «${preset.name}» для ${preset.type}, а не для ${type}`);
  return normalizeParams(type, { ...current, ...preset.params });
}

/**
 * Те же пресеты в форме существующего реестра пресетов проекта (`src/core/effect-presets.ts`: `BASE_FX_PRESETS: Record<тип, FxPreset[]>`,
 * `FxPreset = { id, name, items: [{ type, params }] }`, параметры — просто значения без ключей). Типы объявлены локально (из ядра ничего не импортируется);
 * при интеграции эту функцию заменяет прямое добавление записей в `BASE_FX_PRESETS`. id получают префикс типа, чтобы не пересекаться с имеющимися.
 */
export interface FxPresetItem { type: string; params: Record<string, unknown> }
export interface FxPreset { id: string; name: string; items: FxPresetItem[] }
export function toFxPresets(): Record<string, FxPreset[]> {
  const out: Record<string, FxPreset[]> = {};
  for (const p of GLOW_PRESETS) (out[p.type] ??= []).push({ id: `${p.type}-${p.id}`, name: p.name, items: [{ type: p.type, params: { ...p.params } }] });
  return out;
}
