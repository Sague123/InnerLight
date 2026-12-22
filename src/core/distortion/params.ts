/**
 * Описания параметров Distortion FX (Turbulent Displace, Wave Warp, Ripple, Bulge/Pinch, Twirl, Displacement Map).
 *
 * Форма ParamSpec совпадает с `src/core/registry.ts` (number / vec2 / enum / text, min / max / step / default, animatable, tier),
 * но объявлена ЛОКАЛЬНО — прототип ничего не регистрирует и не меняет в ядре. При интеграции таблицы переносятся в реестр
 * как `kind: 'effect'` (README, «Контракт интеграции»).
 *
 * Единицы: «px @1080» — пиксели при высоте кадра 1080; план умножает их на `высота / 1080`, поэтому один и тот же
 * размер выглядит одинаково в Full HD и 4K. Углы — градусы, ПРОТИВ часовой стрелки на экране. `center` / `origin` — в координатах
 * vUv, как у старых `zoomBlur` и у Motion FX: (0,0) — левый нижний угол, (0.5,0.5) — середина.
 * Время — секунды: к параметру `time` рендерер всегда прибавляет время кадра по «Часам» (scene | track), поэтому непрерывные эффекты живут сами, без выражений; ключи `TimeRef` на `time` лишь сдвигают узор.
 */
export type ParamType = 'number' | 'vec2' | 'enum' | 'text';
export type ParamValue = number | string | number[];
export interface ParamSpec {
  type: ParamType;
  label: string;
  default: ParamValue;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: readonly string[];
  /** Можно ли анимировать ключами. Enum, text и «целые» (seed) — нет; числа и векторы — да. */
  animatable?: boolean;
  tier?: 'main' | 'all';
  /** Рабочий диапазон слайдера — уже допустимого min…max; полный доступен вводом числа. */
  work?: [number, number];
  /** Текстовый параметр — ссылка на слой той же сцены (id); инспектор рисует выбор слоя. */
  ref?: 'layer';
  hint?: string;
}

export type EffectType = 'turbulentDisplace' | 'waveWarp' | 'ripple' | 'bulgePinch' | 'twirl' | 'displacementMap';
export type ParamValues = Record<string, ParamValue>;
export const EFFECT_TYPES: EffectType[] = ['turbulentDisplace', 'waveWarp', 'ripple', 'bulgePinch', 'twirl', 'displacementMap'];
/** Типы, зарегистрированные в реестре проекта. Displacement Map нужен второй вход (слой-карта) и подключается отдельно. */
export const DISTORTION_TYPES: readonly EffectType[] = ['turbulentDisplace', 'waveWarp', 'ripple', 'bulgePinch', 'twirl'];
/** Эффекты со вторым входом (слой-карта): регистрируются через общий контракт `src/core/second-input.ts`. */
export const SECOND_INPUT_TYPES: readonly EffectType[] = ['displacementMap'];
/** Параметры, которые не выносятся в реестр проекта: карта всегда рендерится в размер кадра, поэтому «Размещение» не нужно. */
export const REGISTRY_HIDDEN_PARAMS: Partial<Record<EffectType, readonly string[]>> = { displacementMap: ['mapFit'] };

const n = (label: string, def: number, o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'number', label, default: def, min: 0, max: 1, step: 0.01, animatable: true, ...o });
const int = (label: string, def: number, o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'number', label, default: def, min: 0, max: 9999, step: 1, animatable: false, ...o });
const e = (label: string, def: string, options: readonly string[], o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'enum', label, default: def, options, animatable: false, ...o });
const v2 = (label: string, def: [number, number], o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'vec2', label, default: def, min: -2, max: 3, step: 0.01, animatable: true, ...o });
const txt = (label: string, def: string, o: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'text', label, default: def, animatable: false, ...o });
const main = { tier: 'main' } as const;

export const EDGES = ['clamp', 'mirror', 'transparent', 'wrap'] as const;
const EDGE = (def: (typeof EDGES)[number] = 'clamp'): ParamSpec => e('Края', def, EDGES, { tier: 'main', hint: 'Что делать там, где искажение берёт пиксель из-за границы кадра. clamp — продолжить крайний пиксель (без тёмных краёв); mirror — отражение от границы; transparent — за кадром прозрачно (края плавно уходят в альфу, не чёрным); wrap — кадр повторяется (плитка).' });
const TIME = (hint: string): ParamSpec => n('Время', 0, { min: -3600, max: 36000, step: 0.001, unit: 'с', work: [0, 60], hint });
const CENTER = (hint: string): ParamSpec => v2('Центр', [0.5, 0.5], { ...main, hint });

export const DISTORTION_SPECS: Record<EffectType, { label: string; params: Record<string, ParamSpec> }> = {
  turbulentDisplace: {
    label: 'Turbulent Displace',
    params: {
      amount: n('Сила', 40, { ...main, min: 0, max: 1000, step: 0.5, unit: 'px @1080', work: [0, 200], hint: 'Пиковое смещение (по оси) — шум нормирован по СКО октав, поэтому «Сложность» меняет детали, а не общую силу (пик ≈ 99,9-й перцентиль). Масштабируется высотой кадра: в 4K то же, что в Full HD.' }),
      scale: n('Масштаб', 200, { ...main, min: 4, max: 4000, step: 1, unit: 'px @1080', work: [20, 800], hint: 'Размер самых крупных деталей шума (длина клетки первой октавы).' }),
      complexity: n('Сложность', 3, { ...main, min: 1, max: 8, step: 0.01, work: [1, 6], hint: 'Число октав. Дробное значение плавно вводит следующую октаву (амплитуда октавы = clamp(сложность − номер)), поэтому параметр можно анимировать без скачков.' }),
      evolution: n('Эволюция', 0, { ...main, min: -10000, max: 10000, step: 0.01, unit: 'циклов', work: [0, 20], hint: 'Третья координата шума. 1 цикл = сдвиг на одну клетку первой октавы — узор заметно меняется, но не повторяется. Анимируйте ключами.' }),
      seed: int('Сид', 0, { hint: 'Разные сиды — разные независимые поля. 0…9999; при подключении к проекту к нему прибавляется comp.seed (по модулю 10000), случайности нет.' }),
      speed: n('Скорость эволюции', 0, { min: -20, max: 20, step: 0.01, unit: 'цикл/с', work: [-3, 3], hint: 'Эволюция += скорость · Время. 0 — узор меняется только ключами «Эволюции».' }),
      roughness: n('Грубость', 0.5, { min: 0.1, max: 0.9, work: [0.2, 0.8], tier: 'all', hint: 'Во сколько раз каждая следующая октава слабее предыдущей.' }),
      balance: n('Баланс осей', 0, { min: -1, max: 1, work: [-1, 1], tier: 'all', hint: '−1 — только горизонталь, 0 — обе оси поровну, +1 — только вертикаль.' }),
      offset: v2('Сдвиг шума', [0, 0], { min: -20000, max: 20000, step: 1, tier: 'all', hint: 'Сдвиг поля шума, px@1080. Нужен, чтобы «протащить» узор без смены сида.' }),
      drift: v2('Дрейф шума', [0, 0], { min: -20000, max: 20000, step: 1, unit: 'px @1080/с', work: [-300, 300], tier: 'all', hint: 'Скорость, с которой узор «плывёт» по кадру: сдвиг шума = дрейф · время. Heat Haze использует [0, −90] — марево поднимается вверх.' }),
      time: TIME('Сдвиг времени, с. К нему сам прибавляется ход кадра (по «Часам»), так что узор живёт без выражений. Эволюция = эволюция + скорость · время.'),
      edge: EDGE('clamp'),
    },
  },
  waveWarp: {
    label: 'Wave Warp',
    params: {
      amplitude: n('Амплитуда', 30, { ...main, min: 0, max: 800, step: 0.5, unit: 'px @1080', work: [0, 120], hint: 'Пиковое смещение волны.' }),
      wavelength: n('Длина волны', 240, { ...main, min: 4, max: 4000, step: 1, unit: 'px @1080', work: [20, 1000], hint: 'Расстояние между гребнями вдоль направления.' }),
      direction: n('Направление', 0, { ...main, min: -360, max: 360, step: 0.5, unit: '°', work: [-180, 180], hint: 'Куда бежит волна (0° — вправо, против часовой). Смещение поперёк (transverse) или вдоль (longitudinal) этого направления.' }),
      phase: n('Фаза', 0, { ...main, min: -3600, max: 3600, step: 0.5, unit: '°', work: [-360, 360], hint: 'Сдвиг волны. При постоянной скорости фазу не ключуют — волна бежит сама по «Времени»; для переменной скорости анимируйте фазу.' }),
      speed: n('Скорость', 0.5, { ...main, min: -20, max: 20, step: 0.01, unit: 'цикл/с', work: [-3, 3], hint: 'Волна движется на скорость · Время циклов. Положительная — по направлению.' }),
      displacement: e('Смещение', 'transverse', ['transverse', 'longitudinal'], { tier: 'all', hint: 'transverse — поперёк движения волны (флаг на ветру); longitudinal — вдоль (сжатие–растяжение, как звук).' }),
      shape: e('Форма', 'sine', ['sine', 'triangle'], { tier: 'all', hint: 'sine — гладкая; triangle — линейные склоны, острые гребни.' }),
      origin: v2('Начало фазы', [0.5, 0.5], { tier: 'all', hint: 'Точка (vUv), через которую проходит линия нулевой фазы.' }),
      time: TIME('Сдвиг времени, с. К нему сам прибавляется ход кадра (по «Часам»). Фаза волны = (расстояние / длина) − скорость · время − фаза/360.'),
      edge: EDGE('clamp'),
    },
  },
  ripple: {
    label: 'Ripple',
    params: {
      center: CENTER('Центр кругов (vUv).'),
      radius: n('Радиус фронта', 300, { ...main, min: 0, max: 4000, step: 1, unit: 'px @1080', work: [0, 1500], hint: 'Где сейчас фронт волны. Анимируйте ключами (или через «Скорость фронта»): снаружи фронта кадр не тронут, внутри — расходящиеся круги.' }),
      amplitude: n('Амплитуда', 24, { ...main, min: 0, max: 400, step: 0.5, unit: 'px @1080', work: [0, 80], hint: 'Пиковое радиальное смещение у фронта.' }),
      frequency: n('Частота', 14, { ...main, min: 0.5, max: 200, step: 0.1, unit: 'волн/1000 px @1080', work: [2, 40], hint: 'Число гребней на 1000 px@1080 (длина волны = 1000 / частота).' }),
      decay: n('Затухание', 2, { ...main, min: 0, max: 50, step: 0.05, unit: '/100 px @1080', work: [0, 10], hint: 'Спад амплитуды позади фронта: exp(−затухание · расстояние/100 px). 0 — не затухает до самого центра.' }),
      width: n('Мягкость фронта', 60, { min: 1, max: 2000, step: 1, unit: 'px @1080', work: [5, 300], tier: 'all', hint: 'За какое расстояние позади фронта амплитуда нарастает с нуля до полной (гладко): сам фронт — без жёсткого края.' }),
      frontSpeed: n('Скорость фронта', 0, { min: -20000, max: 20000, step: 1, unit: 'px @1080/с', work: [-3000, 3000], tier: 'all', hint: 'Радиус фронта += скорость · Время. 0 — радиус задаёт только ключами.' }),
      time: TIME('Сдвиг времени, с. К нему сам прибавляется ход кадра (по «Часам»). Радиус фронта = радиус + скорость фронта · время.'),
      edge: EDGE('clamp'),
    },
  },
  bulgePinch: {
    label: 'Bulge / Pinch',
    params: {
      center: CENTER('Центр линзы (vUv).'),
      radius: n('Радиус', 300, { ...main, min: 1, max: 4000, step: 1, unit: 'px @1080', work: [20, 1200], hint: 'Радиус действия: снаружи кадр не тронут. Края линзы гладкие (производная в нуле), шва нет.' }),
      strength: n('Сила', 0.5, { ...main, min: -1, max: 1, step: 0.01, work: [-1, 1], hint: '+ — Bulge (центр увеличивается, до ×20 у +1), − — Pinch (центр сжимается, до ×0.29 у −1). 0 — ничего.' }),
      edge: EDGE('clamp'),
    },
  },
  twirl: {
    label: 'Twirl',
    params: {
      center: CENTER('Центр воронки (vUv).'),
      radius: n('Радиус', 400, { ...main, min: 1, max: 4000, step: 1, unit: 'px @1080', work: [20, 1500], hint: 'Радиус воронки: снаружи кадр не тронут.' }),
      angle: n('Угол', 180, { ...main, min: -3600, max: 3600, step: 0.5, unit: '°', work: [-720, 720], hint: 'Поворот в центре (против часовой); к краю радиуса плавно (1−r/R)² уходит в 0.' }),
      edge: EDGE('clamp'),
    },
  },
  displacementMap: {
    label: 'Displacement Map',
    params: {
      reference: txt('Слой-карта', '', { ...main, ref: 'layer', hint: 'Слой этой же сцены, по картинке которого двигаются пиксели: серый (при «Нейтральном значении» 0.5) — без смещения, светлее — в одну сторону, темнее — в другую. Карта читается в тот же момент и в размер кадра. Чтобы не показывать сам слой, включите у него «Только как источник».' }),
      channelX: e('Канал → X', 'red', ['red', 'green', 'blue', 'alpha', 'luma', 'none'], { ...main, hint: 'Какой канал карты двигает кадр по горизонтали. Значение берётся «над нейтральным серым»: прозрачные места карты не смещают (premultiplied, без делений).' }),
      channelY: e('Канал → Y', 'green', ['red', 'green', 'blue', 'alpha', 'luma', 'none'], { ...main, hint: 'Какой канал двигает кадр по вертикали (+ — вверх на экране).' }),
      amount: n('Сила', 40, { ...main, min: -1000, max: 1000, step: 0.5, unit: 'px @1080', work: [-200, 200], hint: 'Смещение при значении канала 1 (при 0 — обратное). Отрицательная сила — инверсия.' }),
      balance: n('Баланс осей', 0, { min: -1, max: 1, work: [-1, 1], tier: 'all', hint: '−1 — только горизонталь, 0 — обе оси поровну, +1 — только вертикаль.' }),
      mid: n('Нейтральное значение', 0.5, { min: 0, max: 1, work: [0, 1], tier: 'all', hint: 'Значение канала, при котором смещения нет (0.5 — серая карта).' }),
      mapFit: e('Размещение карты', 'stretch', ['stretch', 'center', 'tile'], { tier: 'all', hint: 'stretch — карта растягивается на кадр; center — в натуральном размере по центру (вне карты смещения нет); tile — плиткой.' }),
      edge: EDGE('clamp'),
    },
  },
};

/** Часы эффекта — как у Motion FX: scene (по умолчанию) / track (время родительского таймлайна, для ударов по метке). */
export const CLOCK_PARAM: ParamSpec = e('Часы', 'scene', ['scene', 'track'], { tier: 'all', hint: 'scene — время сцены шота (ускорение, реверс и стоп-кадр шота двигают и эффект); track — время родительского таймлайна, как у меток: удар попадает в метку при любой скорости шота.' });
for (const type of EFFECT_TYPES) DISTORTION_SPECS[type].params.clock = CLOCK_PARAM;

export const defaultsOf = (type: EffectType): ParamValues => Object.fromEntries(Object.entries(DISTORTION_SPECS[type].params).map(([k, s]) => [k, Array.isArray(s.default) ? [...s.default] : s.default]));

/** Прижать значения к схеме (как делает схема проекта): числа — в min…max, enum — к допустимым, vec2 — по компонентам, text — строка. */
export function normalizeParams(type: EffectType, input: Partial<ParamValues> = {}): ParamValues {
  const out: ParamValues = {};
  for (const [k, s] of Object.entries(DISTORTION_SPECS[type].params)) {
    const v = input[k];
    if (s.type === 'number') {
      const x = typeof v === 'number' && Number.isFinite(v) ? v : (s.default as number);
      const q = Math.min(Math.max(x, s.min ?? -Infinity), s.max ?? Infinity);
      out[k] = s.step === 1 && s.animatable === false ? Math.round(q) : q;
    } else if (s.type === 'vec2') {
      const d = s.default as number[];
      const a = Array.isArray(v) && v.length === 2 ? v : d;
      out[k] = [0, 1].map((i) => Math.min(Math.max(Number.isFinite(a[i]) ? (a[i] as number) : d[i]!, s.min ?? -Infinity), s.max ?? Infinity));
    } else if (s.type === 'enum') out[k] = typeof v === 'string' && s.options!.includes(v) ? v : (s.default as string);
    else out[k] = typeof v === 'string' ? v : (s.default as string);
  }
  return out;
}
