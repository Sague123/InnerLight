/**
 * Параметры, диапазоны, умолчания и пресеты. Формат `ParamSpec` повторяет `src/core/registry.ts`
 * (type / label / default / min / max / step / unit / options / animatable / tier), но объявлен ЛОКАЛЬНО:
 * прототип ничего не импортирует из общего ядра и ничего в нём не меняет. При интеграции записи
 * переносятся в реестр как есть (см. README, «Подключение к FX-ядру»).
 */

export type ParamType = 'number' | 'color' | 'bool' | 'enum' | 'text';
export interface ParamSpec {
  type: ParamType;
  label: string;
  default: number | string | boolean;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: readonly string[];
  animatable?: boolean;
  tier?: 'main' | 'all';
  /** Рабочий (рекомендуемый) диапазон — уже, чем min…max, который допускает схема. */
  work?: [number, number];
  /** Текстовый параметр — ссылка на слой той же сцены (id); инспектор рисует выбор слоя (второй вход, `src/core/second-input.ts`). */
  ref?: 'layer';
  /** Цвет можно взять пипеткой из вьюпорта: цвет слоя ДО этого эффекта. */
  pick?: 'viewport';
  /** Что делает параметр — одна строка для инспектора и справки. */
  hint?: string;
}

export type KeyerType = 'chromaKey' | 'colorKey' | 'lumaKey' | 'differenceMatte' | 'trackMatte' | 'despill' | 'matteRefine';
/** Эффекты со вторым входом (слой этой же сцены): регистрируются отдельно, контракт — `src/core/second-input.ts`. */
export const SECOND_INPUT_KEYERS = ['differenceMatte', 'trackMatte'] as const;
export type OutputMode = 'composite' | 'alphaMatte' | 'original';
export type WorkSpace = 'srgb' | 'linear';

/** Жёсткие пределы реализации: циклы GLSL ES 1.00 должны иметь константную границу. */
export const LIMITS = {
  /** Макс. радиус сжатия/расширения и despot, px (по 16 отсчётов в каждую сторону на проход). */
  morphRadius: 16,
  /** Макс. σ растушёвки, px; ядро режется на 3σ → не более 48 отсчётов в сторону. */
  featherSigma: 16,
  blurTaps: 48,
  /** Макс. радиус «протяжки» цвета (Matte Refine), px. */
  extendRadius: 16,
} as const;

const n = (label: string, def: number, o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'number', label, default: def, min: 0, max: 1, step: 0.01, ...o });
const e = (label: string, def: string, options: readonly string[], o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'enum', label, default: def, options, animatable: false, ...o });
const c = (label: string, def: string, o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'color', label, default: def, ...o });
const t = (label: string, def: string, o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'text', label, default: def, animatable: false, ...o });
const b = (label: string, def: boolean, o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'bool', label, default: def, animatable: false, ...o });
const main = { tier: 'main' } as const;

const OUTPUT = e('Вывод', 'composite', ['composite', 'alphaMatte', 'original'], { tier: 'main', hint: 'Composite — результат; Alpha Matte — маска чёрно-белой; Original — исходник без обработки.' });
const SPACE = (def: WorkSpace) => e('Цветовое пространство расчёта', def, ['srgb', 'linear'], { hint: 'linear — по линейному свету (смешение на краях физически точное, как в цепочке эффектов); srgb — по кодированным значениям (пороги «как на глаз»).' });

const despillSpecs = (prefix: string): Record<string, ParamSpec> => {
  const k = (s: string) => (prefix ? prefix + s[0]!.toUpperCase() + s.slice(1) : s);
  return {
    [k('amount')]: n('Despill', prefix ? 0.8 : 1, { ...main, work: [0.5, 1], hint: 'Доля убираемого цветного рефлекса.' }),
    [k('range')]: n('Защита цвета', 0.6, { work: [0.3, 1], hint: 'Чем меньше, тем осторожнее с насыщенными цветами, близкими к фону (их despill не трогает).' }),
    [k('bias')]: n('Смещение лимита', 0, { max: 2, work: [0, 1], hint: '0 — «среднее» (классика); больше — despill узкий, жёлтые и бирюзовые не страдают.' }),
    [k('restore')]: n('Восстановить яркость', 0.3, { work: [0, 1], hint: 'Вернуть яркость, ушедшую вместе с цветным рефлексом (нейтральный оттенок, без тёмных ореолов).' }),
  };
};

export const KEYING_SPECS: Record<KeyerType, { label: string; params: Record<string, ParamSpec> }> = {
  chromaKey: {
    label: 'Chroma Key',
    params: {
      keyColor: c('Цвет фона', '#00B140', { ...main, animatable: false, pick: 'viewport', hint: 'Цвет чистого фона как на экране (sRGB #RRGGBB, после тональной кривой) — тот, что даёт пипетка.' }),
      tolerance: n('Допуск', 0.22, { ...main, work: [0.1, 0.5], hint: 'Расстояние до цвета фона (в долях его насыщенности), внутри которого пиксель прозрачен.' }),
      softness: n('Мягкость', 0.3, { ...main, work: [0.1, 0.7], hint: 'Ширина перехода от прозрачного к непрозрачному.' }),
      shading: n('Допуск по яркости', 0.15, { work: [0, 0.7], hint: '0 — тень на фоне считается объектом (точнее для тёмных волос); 1 — тень на фоне не мешает (грубее для тёмных деталей).' }),
      clipBlack: n('Clip Black', 0, { ...main, work: [0, 0.3], hint: 'Матте ≤ значения → 0 (гасит шум и остатки на фоне).' }),
      clipWhite: n('Clip White', 1, { ...main, work: [0.7, 1], hint: 'Матте ≥ значения → 1 (закрывает дыры в объекте).' }),
      edgeSolve: n('Точный край', 1, { work: [0, 1], hint: 'Доля точной оценки α по локальным цветам объекта и фона (полупрозрачные края, волосы). 0 — только грубая рампа.' }),
      solveRadius: n('Окно точного края', 8, { min: 1, max: LIMITS.extendRadius, step: 1, unit: 'px', work: [3, 10], hint: 'Радиус поиска уверенных пикселей объекта и фона (px при высоте 1080). Должен перекрывать самый широкий мягкий край.' }),
      edgeClean: n('Очистка краёв', 1, { ...main, work: [0, 1], hint: 'Убирает вклад фона из полупрозрачных пикселей (ореол). 0 — выкл.' }),
      ...despillSpecs('despill'),
      shrinkGrow: n('Сжать / расширить', 0, { min: -LIMITS.morphRadius, max: LIMITS.morphRadius, step: 0.1, unit: 'px', work: [-3, 3], hint: 'Минус — сжать маску, плюс — расширить (px при высоте 1080).' }),
      feather: n('Растушёвка', 0, { max: LIMITS.featherSigma, step: 0.1, unit: 'px', work: [0, 4], hint: 'σ гауссова размытия маски (px при высоте 1080).' }),
      despotWhite: n('Despot White', 0, { max: 8, step: 0.1, unit: 'px', work: [0, 3], hint: 'Убрать непрозрачные «крошки» мельче радиуса на прозрачном фоне.' }),
      despotBlack: n('Despot Black', 0, { max: 8, step: 0.1, unit: 'px', work: [0, 3], hint: 'Залатать прозрачные «дырки» мельче радиуса внутри объекта.' }),
      space: SPACE('linear'),
      output: OUTPUT,
    },
  },
  colorKey: {
    label: 'Color Key',
    params: {
      keyColor: c('Целевой цвет', '#00FF00', { ...main, animatable: false, pick: 'viewport' }),
      tolerance: n('Допуск', 0.1, { ...main, max: 1, work: [0.02, 0.5], hint: 'Расстояние в Oklab (чёрный↔белый = 1): внутри — прозрачно.' }),
      softness: n('Мягкость', 0.06, { ...main, work: [0, 0.3], hint: 'Ширина перехода (Oklab).' }),
      lightnessWeight: n('Вес яркости', 1, { work: [0.2, 1], hint: '1 — яркость учитывается полностью (серые, чёрный, белый); меньше — тени того же цвета тоже уходят.' }),
      invert: b('Инверсия', false, { ...main, hint: 'Оставить только выбранный цвет.' }),
      edgeClean: n('Очистка краёв', 0, { work: [0, 1], hint: 'Вычесть целевой цвет из полупрозрачных краёв.' }),
      space: SPACE('linear'),
      output: OUTPUT,
    },
  },
  lumaKey: {
    label: 'Luma Key',
    params: {
      source: e('Что считать яркостью', 'luma', ['luma', 'channel'], { tier: 'main', hint: 'luma — яркость Rec.709; channel — максимум каналов для нижнего среза и минимум для верхнего (свет на чёрном, тёмное на белом: как «Unmult»).' }),
      low: n('Нижний порог', 0.1, { ...main, work: [0, 0.5], hint: 'Яркость ≤ порога — прозрачно. 0 — нижний срез выключен.' }),
      high: n('Верхний порог', 1, { ...main, work: [0.5, 1], hint: 'Яркость ≥ порога — прозрачно. 1 — верхний срез выключен.' }),
      softness: n('Мягкость', 0.05, { ...main, max: 1, work: [0, 0.3], hint: 'Ширина перехода внутрь от каждого порога.' }),
      ramp: e('Форма перехода', 'smooth', ['smooth', 'linear'], { hint: 'smooth — сглаженная ступенька; linear — прямая: при low≈0, softness=1, space=linear α = яркость (точный «Unmult» для света на чёрном).' }),
      invert: b('Инверсия', false, { ...main, hint: 'Оставить только то, что обычно убирается.' }),
      edgeClean: n('Очистка краёв', 0, { work: [0, 1], hint: 'Вычесть чёрный (нижний срез) или белый (верхний срез) из полупрозрачных краёв; для свечения и дыма на чёрном — 1.' }),
      space: SPACE('srgb'),
      output: OUTPUT,
    },
  },
  differenceMatte: {
    label: 'Difference Matte',
    params: {
      reference: t('Эталон (чистый фон)', '', { ...main, ref: 'layer', hint: 'Слой этой же сцены с чистым фоном без объекта (тот же кадр, та же камера). Читается в тот же момент и в размер кадра, прозрачное считается чёрным. Если слой не выбран, удалён, выключен или зациклен, эффект ничего не меняет и инспектор объясняет почему.' }),
      threshold: n('Допуск', 0.06, { ...main, work: [0.02, 0.3], hint: 'Oklab-расстояние до эталона, внутри которого пиксель прозрачен (tolerance).' }),
      softness: n('Мягкость', 0.06, { ...main, work: [0, 0.3] }),
      lightnessWeight: n('Вес яркости', 1, { work: [0.2, 1], hint: 'Меньше 1 — игнорировать мягкие тени на эталоне.' }),
      edgeClean: n('Очистка краёв', 0.5, { work: [0, 1], hint: 'Вычесть эталонный пиксель из полупрозрачных краёв.' }),
      space: SPACE('linear'),
      output: OUTPUT,
    },
  },
  trackMatte: {
    label: 'Track Matte',
    params: {
      reference: t('Слой-матте', '', { ...main, ref: 'layer', hint: 'Слой этой же сцены, по которому вырезается этот слой: его альфа или яркость. Читается в тот же момент и в размер кадра вместе со своими эффектами. Чтобы не показывать сам слой-матте, включите у него «Только как источник».' }),
      mode: e('Матте берётся из', 'alpha', ['alpha', 'luma'], { ...main, hint: 'Alpha — прозрачность слоя-матте; Luma — яркость слоя-матте на экране (чёрное прозрачно, белое непрозрачно; прозрачное считается чёрным).' }),
      invert: b('Инверсия', false, { ...main, hint: 'Оставить то, что обычно вырезается.' }),
      output: OUTPUT,
    },
  },
  despill: {
    label: 'Despill',
    params: {
      keyColor: c('Цвет рефлекса', '#00B140', { ...main, animatable: false, pick: 'viewport' }),
      ...despillSpecs(''),
      space: SPACE('linear'),
    },
  },
  matteRefine: {
    label: 'Matte Refine',
    params: {
      clipBlack: n('Clip Black', 0, { ...main, work: [0, 0.3] }),
      clipWhite: n('Clip White', 1, { ...main, work: [0.7, 1] }),
      despotWhite: n('Despot White', 0, { max: 8, step: 0.1, unit: 'px', work: [0, 3] }),
      despotBlack: n('Despot Black', 0, { max: 8, step: 0.1, unit: 'px', work: [0, 3] }),
      shrinkGrow: n('Сжать / расширить', 0, { ...main, min: -LIMITS.morphRadius, max: LIMITS.morphRadius, step: 0.1, unit: 'px', work: [-3, 3] }),
      feather: n('Растушёвка', 0, { ...main, max: LIMITS.featherSigma, step: 0.1, unit: 'px', work: [0, 4] }),
      extendColor: b('Протянуть цвет', true, { hint: 'Расширенные пиксели берут цвет у ближайшего объекта, а не чёрный.' }),
      output: OUTPUT,
    },
  },
};

export type ParamValues = Record<string, number | string | boolean>;

export function defaultsOf(type: KeyerType): ParamValues {
  const out: ParamValues = {};
  for (const [k, s] of Object.entries(KEYING_SPECS[type].params)) out[k] = s.default;
  return out;
}

/** Достроить значения умолчаниями и привести к допустимым: число — в [min,max], enum — из списка, цвет — валидный hex. */
export function normalizeParams(type: KeyerType, input: Partial<ParamValues> = {}): ParamValues {
  const out: ParamValues = {};
  for (const [k, s] of Object.entries(KEYING_SPECS[type].params)) {
    const v = input[k];
    if (s.type === 'number') {
      const x = typeof v === 'number' && Number.isFinite(v) ? v : (s.default as number);
      out[k] = Math.min(Math.max(x, s.min ?? -Infinity), s.max ?? Infinity);
    } else if (s.type === 'bool') out[k] = typeof v === 'boolean' ? v : (s.default as boolean);
    else if (s.type === 'enum') out[k] = typeof v === 'string' && s.options!.includes(v) ? v : (s.default as string);
    else if (s.type === 'text') out[k] = typeof v === 'string' ? v : (s.default as string);
    else out[k] = typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toUpperCase() : (s.default as string);
  }
  return out;
}

export interface KeyingPreset { id: string; name: string; type: KeyerType; params: Partial<ParamValues> }

/**
 * Пресеты. Не задают keyColor там, где он не нужен (Clean Edges, Hair Detail накладываются на текущий ключ).
 * Значения подобраны по синтетическим сценам этого каталога (см. README, «Пресеты»), не по реальному футажу.
 */
export const KEYING_PRESETS: KeyingPreset[] = [
  { id: 'green-screen', name: 'Green Screen', type: 'chromaKey', params: { keyColor: '#00B140', tolerance: 0.22, softness: 0.3, shading: 0.15, clipBlack: 0.02, clipWhite: 0.98, edgeSolve: 1, solveRadius: 8, edgeClean: 1, despillAmount: 0.8, despillRange: 0.6, despillBias: 0, despillRestore: 0.3 } },
  { id: 'blue-screen', name: 'Blue Screen', type: 'chromaKey', params: { keyColor: '#0047BB', tolerance: 0.22, softness: 0.3, shading: 0.15, clipBlack: 0.02, clipWhite: 0.98, edgeSolve: 1, solveRadius: 8, edgeClean: 1, despillAmount: 0.8, despillRange: 0.6, despillBias: 0, despillRestore: 0.3 } },
  { id: 'remove-black', name: 'Remove Black', type: 'lumaKey', params: { source: 'channel', low: 0.0005, high: 1, softness: 1, ramp: 'linear', invert: false, edgeClean: 1, space: 'linear' } },
  { id: 'remove-white', name: 'Remove White', type: 'lumaKey', params: { source: 'channel', low: 0, high: 0.9995, softness: 1, ramp: 'linear', invert: false, edgeClean: 1, space: 'linear' } },
  { id: 'clean-edges', name: 'Clean Edges', type: 'chromaKey', params: { tolerance: 0.25, softness: 0.3, clipBlack: 0.03, clipWhite: 0.97, edgeSolve: 1, edgeClean: 1, despillAmount: 1, despillRestore: 0.2, shrinkGrow: -0.5, feather: 0.5, despotWhite: 0, despotBlack: 0 } },
  { id: 'hair-detail', name: 'Hair Detail', type: 'chromaKey', params: { tolerance: 0.15, softness: 0.4, shading: 0.1, clipBlack: 0.01, clipWhite: 1, edgeSolve: 1, solveRadius: 8, edgeClean: 1, despillAmount: 1, despillBias: 0.1, despillRestore: 0, shrinkGrow: 0, feather: 0, despotWhite: 0, despotBlack: 0 } },
];

/** Применить пресет поверх текущих значений: незаданные параметры остаются. */
export function applyPreset(type: KeyerType, current: Partial<ParamValues>, preset: KeyingPreset): ParamValues {
  if (preset.type !== type) throw new Error(`Пресет «${preset.name}» для ${preset.type}, а не для ${type}`);
  return normalizeParams(type, { ...current, ...preset.params });
}
