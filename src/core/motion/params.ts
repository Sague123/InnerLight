/**
 * Описания параметров Motion FX (Shake, Zoom Punch, Directional Blur, Radial Blur, Motion Blur, Vector Motion Blur) и пресеты.
 *
 * Форма ParamSpec совпадает с `src/core/registry.ts` (number / vec2 / color / bool / enum, min / max / step / default),
 * но объявлена ЛОКАЛЬНО — прототип ничего не импортирует из ядра и не регистрирует. Реестр остаётся единственным;
 * при интеграции эти таблицы переносятся в него как `kind: 'effect'` (README, «Подключение»).
 *
 * Единицы: «px @1080» — пиксели при высоте кадра 1080; план умножает их на `высота / 1080`, поэтому один и тот же
 * размер выглядит одинаково в Full HD и 4K. Углы — градусы, ПРОТИВ часовой стрелки на экране (как `angle` у старого `blur`).
 * `center` — в координатах vUv, как у старых `blur` / `zoomBlur`: (0,0) — левый нижний угол, (0.5,0.5) — середина.
 * Время — секунды (число; привязка к метке или доле делается ключами `TimeRef` или выражением, а не здесь).
 */
export type ParamType = 'number' | 'vec2' | 'color' | 'bool' | 'enum';
export type ParamValue = number | string | boolean | number[];
export interface ParamSpec {
  type: ParamType;
  label: string;
  default: ParamValue;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: readonly string[];
  /** Можно ли анимировать ключами. Enum и bool — нет; числа и векторы — да. */
  animatable?: boolean;
  tier?: 'main' | 'all';
  /** Рабочий диапазон слайдера — уже допустимого min…max; полный доступен вводом числа. */
  work?: [number, number];
  hint?: string;
}

export type EffectType = 'shake' | 'zoomPunch' | 'directionalBlur' | 'radialBlur' | 'motionBlur' | 'vectorMotionBlur';
export type ParamValues = Record<string, ParamValue>;
export const EFFECT_TYPES: EffectType[] = ['shake', 'zoomPunch', 'directionalBlur', 'radialBlur', 'motionBlur', 'vectorMotionBlur'];

const n = (label: string, def: number, o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'number', label, default: def, min: 0, max: 1, step: 0.01, animatable: true, ...o });
const int = (label: string, def: number, o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'number', label, default: def, min: 1, max: 64, step: 1, animatable: false, ...o });
const e = (label: string, def: string, options: readonly string[], o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'enum', label, default: def, options, animatable: false, ...o });
const v2 = (label: string, def: [number, number], o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'vec2', label, default: def, min: -2, max: 3, step: 0.01, animatable: true, ...o });
const main = { tier: 'main' } as const;

const EDGE_HINT = 'Что делать там, где выборка выходит за кадр. clamp — продолжить крайний пиксель (без тёмных краёв); mirror — отразить кадр; transparent — пустота (для слоёв с прозрачностью: альфа плавно уходит в 0, цвет не темнеет, потому что premultiplied).';
const PROFILE_HINT = 'Форма окна. box — равномерное (как открытый затвор); triangle — мягче, края шлейфа слабее; gaussian — самое мягкое.';
const SHUTTER = n('Затвор (размытие)', 0, { min: 0, max: 360, step: 1, unit: '°', work: [0, 360], hint: 'Угол затвора для размытия самого движения (как у камеры и как в экспорте проекта: окно = угол/360 длительности кадра). 0 — без размытия. Размытие здесь — векторное, по позе эффекта; это НЕ временное накопление кадров (его делает «Motion Blur»).' });
const SAMPLES = int('Выборки', 16, { min: 4, max: 128, tier: 'all', hint: 'Число выборок вдоль пути размытия в финальном качестве; превью и черновик берут половину и четверть сами (контекст плана), документ не меняется. Если путь длиннее числа выборок, включается детерминированный пространственный джиттер (одинаков в каждом кадре).' });

export const MOTION_SPECS: Record<EffectType, { label: string; params: Record<string, ParamSpec> }> = {
  shake: {
    label: 'Shake',
    params: {
      mode: e('Режим', 'continuous', ['continuous', 'impact'], { ...main, hint: 'continuous — непрерывная тряска (гладкий шум по времени); impact — удар: затухающее колебание от момента удара (время — с момента удара).' }),
      amount: n('Амплитуда', 24, { ...main, min: 0, max: 600, step: 0.5, unit: 'px @1080', work: [0, 120], hint: 'Пиковое смещение по осям (после баланса осей). Масштабируется высотой кадра.' }),
      rotation: n('Вращение', 1.2, { ...main, min: 0, max: 45, step: 0.05, unit: '°', work: [0, 6], hint: 'Пиковый поворот кадра (±), вокруг центра.' }),
      frequency: n('Частота', 8, { ...main, min: 0.05, max: 90, step: 0.05, unit: 'Гц', work: [0.5, 30], hint: 'continuous — узлов шума в секунду (≈ число качаний); impact — частота колебания удара.' }),
      smoothness: n('Плавность', 0.6, { ...main, work: [0, 1], hint: 'continuous: 1 — один гладкий октавный шум, 0 — три октавы (дрожь). impact: 1 — чистое затухающее колебание, 0 — затухающий шум.' }),
      balance: n('Баланс осей', 0, { ...main, min: -1, max: 1, work: [-1, 1], hint: '−1 — только горизонталь, 0 — обе оси поровну, +1 — только вертикаль.' }),
      decay: n('Затухание', 0.35, { min: 0.02, max: 5, unit: 'с', work: [0.05, 1.5], hint: 'impact: постоянная времени спада амплитуды (e⁻¹). В continuous не используется — огибающую задают ключами «Амплитуды».' }),
      attack: n('Атака', 0.01, { min: 0, max: 1, unit: 'с', work: [0, 0.2], hint: 'impact: время нарастания до пика; 0 — мгновенный удар в кадре события.' }),
      time: n('Время', 0, { ...main, min: -3600, max: 36000, step: 0.001, unit: 'с', work: [0, 60], hint: 'continuous — координата шума (свяжите выражением t); impact — секунды с момента удара (t − marker("имя")); до удара (<0) смещения нет. Эффект НЕ читает глобальное время сам.' }),
      seed: int('Сид', 0, { min: 0, max: 9999, hint: 'Разные сиды — разные независимые тряски. При подключении к проекту к нему прибавляется comp.seed.' }),
      edge: e('Края', 'overscan', ['overscan', 'clamp', 'mirror', 'transparent'], { tier: 'main', hint: 'overscan — кадр увеличивается ровно настолько, чтобы края не показывались при любой позе в пределах амплитуды и поворота; остальные — см. «Затвор»: ' + EDGE_HINT }),
      overscanLock: n('Резерв overscan', 0, { min: 0, max: 600, step: 0.5, unit: 'px @1080', work: [0, 150], hint: '0 — резерв считается по текущей амплитуде (масштаб «дышит» вместе с ней); >0 — фиксированный резерв (масштаб постоянный).' }),
      shutter: SHUTTER,
      samples: SAMPLES,
    },
  },
  zoomPunch: {
    label: 'Zoom Punch',
    params: {
      strength: n('Сила', 0.18, { ...main, min: -0.9, max: 4, work: [0, 0.8], hint: 'Приближение на пике: масштаб = 1 + сила. Отрицательное — отдаление.' }),
      center: v2('Центр', [0.5, 0.5], { ...main, hint: 'Точка, от которой кадр приближается (vUv: (0,0) — левый нижний угол).' }),
      attack: n('Атака', 0.04, { ...main, min: 0, max: 2, unit: 'с', work: [0, 0.3], hint: 'Время нарастания до пика (гладкая S-кривая). 0 — мгновенно, в кадре события.' }),
      decay: n('Затухание', 0.35, { ...main, min: 0.02, max: 5, unit: 'с', work: [0.05, 1.5], hint: 'Постоянная времени возврата (e⁻¹ огибающей затухания).' }),
      overshoot: n('Овершут', 0.25, { ...main, min: 0, max: 0.9, work: [0, 0.6], hint: 'Доля, на которую возврат «проскакивает» исходный масштаб в обратную сторону (пружина): 0 — без проскока (критическое затухание).' }),
      rotation: n('Вращение', 0, { min: -45, max: 45, step: 0.05, unit: '°', work: [-8, 8], hint: 'Поворот на пике; возвращается по той же кривой (вместе с пружиной).' }),
      time: n('Время', 0, { ...main, min: -3600, max: 36000, step: 0.001, unit: 'с', work: [0, 5], hint: 'Секунды с момента удара (свяжите выражением t − marker("имя") или ключами с TimeRef). До удара (<0) — исходный кадр.' }),
      edge: e('Края', 'clamp', ['clamp', 'mirror', 'transparent', 'overscan'], { hint: 'Нужно только при овершуте/отдалении (масштаб < 1). overscan — постоянно увеличивает кадр так, чтобы края не показывались даже в самой глубокой точке пружины; остальные: ' + EDGE_HINT }),
      shutter: SHUTTER,
      samples: SAMPLES,
    },
  },
  directionalBlur: {
    label: 'Directional Blur',
    params: {
      length: n('Длина', 60, { ...main, min: 0, max: 2000, step: 0.5, unit: 'px @1080', work: [0, 300], hint: 'Полная длина размытия вдоль направления. Масштабируется высотой кадра.' }),
      angle: n('Угол', 0, { ...main, min: -180, max: 180, step: 0.5, unit: '°', work: [-90, 90], hint: '0° — по горизонтали, положительный — против часовой (как у старого blur).' }),
      bias: n('Смещение окна', 0, { ...main, min: -1, max: 1, work: [-1, 1], hint: '0 — симметрично; −1 — шлейф «позади» (только в сторону, противоположную направлению); +1 — только вперёд.' }),
      profile: e('Профиль', 'box', ['box', 'triangle', 'gaussian'], { hint: PROFILE_HINT }),
      edge: e('Края', 'clamp', ['clamp', 'mirror', 'transparent'], { hint: EDGE_HINT }),
      samples: SAMPLES,
    },
  },
  radialBlur: {
    label: 'Radial Blur',
    params: {
      zoom: n('Зум', 0.2, { ...main, min: 0, max: 4, work: [0, 1], hint: 'Размах масштаба вдоль пути: от 1 до 1 + зум (в окне, симметрично вокруг центра, см. «Смещение окна»).' }),
      spin: n('Вращение', 0, { ...main, min: -360, max: 360, step: 0.1, unit: '°', work: [-45, 45], hint: 'Размах поворота вдоль пути; на радиусе r даёт длину r·spin.' }),
      center: v2('Центр', [0.5, 0.5], { ...main, hint: 'Центр зума и вращения (vUv: (0,0) — левый нижний угол).' }),
      bias: n('Смещение окна', 0, { min: -1, max: 1, work: [-1, 1], hint: '0 — симметрично; −1 — шлейф к центру; +1 — от центра.' }),
      inner: n('Чистый радиус', 0, { min: 0, max: 1500, step: 1, unit: 'px @1080', work: [0, 400], hint: 'Радиус вокруг центра, внутри которого размытие плавно сходит на нет (сфокусированный объект).' }),
      profile: e('Профиль', 'box', ['box', 'triangle', 'gaussian'], { hint: PROFILE_HINT }),
      edge: e('Края', 'clamp', ['clamp', 'mirror', 'transparent'], { hint: EDGE_HINT }),
      samples: SAMPLES,
    },
  },
  motionBlur: {
    label: 'Motion Blur (временной, β)',
    params: {
      shutterAngle: n('Угол затвора', 180, { ...main, min: 0, max: 720, step: 1, unit: '°', work: [0, 360], hint: 'Длина окна экспозиции в долях длительности кадра: окно = угол / 360 / fps секунд. 180° — «кинематографичный» затвор (то же значение по умолчанию, что у экспорта). 0 — без размытия. Экспериментальный. Живое превью и пререндер приблизительны (половина выборок, видео — один кадр): точный кадр — кнопка «Точный кадр» во вьюпорте и экспорт. Если в экспорте одновременно выбран глобальный затвор, экспорт потребует явно выбрать, какой затвор использовать (двойного размытия не будет).' }),
      shutterPhase: n('Фаза затвора', -90, { ...main, min: -360, max: 360, step: 1, unit: '°', work: [-180, 0], hint: 'Начало окна относительно момента кадра, в градусах длительности кадра (как в After Effects). −угол/2 — окно симметрично вокруг кадра (при 180° это −90, значение по умолчанию); 0 — окно целиком после кадра; −угол — целиком до него.' }),
      samples: int('Выборки', 16, { ...main, min: 1, max: 64, hint: 'Сколько кадров сцены рендерится внутри окна (в финале). Стоимость кадра ≈ в столько раз выше. Превью и черновик берут половину и четверть. 1 — выключено.' }),
      intensity: n('Интенсивность', 1, { ...main, work: [0, 1], hint: 'Смесь размытого и чёткого кадра (в момент t): 1 — полное размытие. Смесь линейная, свет сохраняется.' }),
      profile: e('Профиль', 'box', ['box', 'triangle', 'gaussian'], { hint: PROFILE_HINT }),
    },
  },
  vectorMotionBlur: {
    label: 'Motion Blur (векторное приближение)',
    params: {
      velocityX: n('Скорость X', 0, { ...main, min: -20000, max: 20000, step: 1, unit: 'px @1080/с', work: [-3000, 3000], hint: 'Скорость содержимого вправо (px@1080 в секунду). Вычисляется рендерером как производная позы по времени или задаётся вручную/выражением.' }),
      velocityY: n('Скорость Y', 0, { ...main, min: -20000, max: 20000, step: 1, unit: 'px @1080/с', work: [-3000, 3000], hint: 'Скорость содержимого вверх (px@1080 в секунду).' }),
      angularVelocity: n('Угловая скорость', 0, { ...main, min: -7200, max: 7200, step: 1, unit: '°/с', work: [-720, 720], hint: 'Поворот содержимого против часовой, градусов в секунду, вокруг центра.' }),
      zoomVelocity: n('Скорость зума', 0, { ...main, min: -20, max: 20, step: 0.01, unit: '1/с', work: [-3, 3], hint: 'Относительная скорость масштаба d(ln s)/dt вокруг центра.' }),
      center: v2('Центр', [0.5, 0.5], { hint: 'Центр вращения и зума (vUv).' }),
      shutterAngle: n('Угол затвора', 180, { min: 0, max: 720, step: 1, unit: '°', work: [0, 360], hint: 'Как у «Motion Blur». Окно строится из углового размера, fps и фазы.' }),
      shutterPhase: n('Фаза затвора', -90, { min: -360, max: 360, step: 1, unit: '°', work: [-180, 0], hint: 'Как у «Motion Blur».' }),
      intensity: n('Интенсивность', 1, { work: [0, 1], hint: 'Масштаб длины размытия.' }),
      profile: e('Профиль', 'box', ['box', 'triangle', 'gaussian'], { hint: PROFILE_HINT }),
      edge: e('Края', 'clamp', ['clamp', 'mirror', 'transparent'], { hint: EDGE_HINT }),
      samples: SAMPLES,
    },
  },
};

/**
 * Часы эффекта. scene (по умолчанию, как у всех эффектов) — ключи и «возраст удара» идут по времени сцены шота: ускорение, реверс и стоп-кадр
 * ШОТА двигают и эффект. track — по времени родительского таймлайна (там, где стоят метки и плейхед): удар попадает в метку при любой
 * скорости шота, а время исходника (файл клипа) остаётся отдельным. Ключи на метке `{marker, offset}` двигаются вместе с меткой.
 */
export const CLOCK_PARAM: ParamSpec = e('Часы', 'scene', ['scene', 'track'], { tier: 'all', hint: 'scene — время сцены шота (ускорение, реверс и стоп-кадр шота двигают и эффект). track — время родительского таймлайна: удары по меткам и плейхеду попадают в свой момент при любой скорости шота; время исходника клипа от этого не зависит. Музыкальные пресеты запускаются с track.' });
for (const type of EFFECT_TYPES) if (type !== 'motionBlur') MOTION_SPECS[type].params.clock = CLOCK_PARAM;

export const defaultsOf = (type: EffectType): ParamValues => Object.fromEntries(Object.entries(MOTION_SPECS[type].params).map(([k, s]) => [k, Array.isArray(s.default) ? [...s.default] : s.default]));

/** Прижать значения к схеме (как делает схема проекта): числа — в min…max, enum — к допустимым, vec2 — по компонентам. */
export function normalizeParams(type: EffectType, input: Partial<ParamValues> = {}): ParamValues {
  const out: ParamValues = {};
  for (const [k, s] of Object.entries(MOTION_SPECS[type].params)) {
    const v = input[k];
    if (s.type === 'number') {
      const x = typeof v === 'number' && Number.isFinite(v) ? v : (s.default as number);
      const q = Math.min(Math.max(x, s.min ?? -Infinity), s.max ?? Infinity);
      out[k] = s.step === 1 && s.animatable === false ? Math.round(q) : q;
    } else if (s.type === 'vec2') {
      const d = s.default as number[];
      const a = Array.isArray(v) && v.length === 2 ? v : d;
      out[k] = [0, 1].map((i) => Math.min(Math.max(Number.isFinite(a[i]) ? (a[i] as number) : d[i]!, s.min ?? -Infinity), s.max ?? Infinity));
    } else if (s.type === 'bool') out[k] = typeof v === 'boolean' ? v : (s.default as boolean);
    else if (s.type === 'enum') out[k] = typeof v === 'string' && s.options!.includes(v) ? v : (s.default as string);
    else out[k] = typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toUpperCase() : (s.default as string);
  }
  return out;
}
