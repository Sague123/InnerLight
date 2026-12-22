/**
 * Пресеты Distortion FX в форме реестра пресетов проекта (`src/core/effect-presets.ts`: `FxPreset = { id, name, items: [{ type, params }] }`,
 * параметры — значения без ключей). Дополнительно — привязки (`bindings`): какие параметры пресет «заводит» на удар.
 *
 * Два вида пресетов:
 *  • непрерывные (Heat Haze, Liquid Warp, Lens Warp) — работают сразу после добавления, без ключей и выражений: эффект сам
 *    прибавляет время кадра к `time` (по «Часам»), а Heat Haze ещё и сносит узор вверх параметром `drift`;
 *  • ударные (Shockwave, Beat Distortion) — в покое эффект выключен (сила 0, радиус 0); запуск (`launch.ts`) ставит часы `track`
 *    и ключи `TimeRef` на метки/секунды, которые поднимают силу и гасят её. Один запуск = одна пачка команд = один Undo.
 */
import { refAt, hitKeys, bellKeys, evalKeys, type Anchor, type Key } from '../motion/bind.js';
import { DISTORTION_SPECS, defaultsOf, normalizeParams, type EffectType, type ParamValues } from './params.js';

export interface FxPresetItem { type: string; params: Record<string, unknown> }
export interface FxPreset { id: string; name: string; items: FxPresetItem[] }

export type Binding =
  | { item: number; param: string; kind: 'hit'; release: number; peak: number }
  | { item: number; param: string; kind: 'bell'; attack: number; release: number; peak: number }
  | { item: number; param: string; kind: 'plateau'; hold: number; release: number; peak: number }
  | { item: number; param: string; kind: 'ramp'; from: number; to: number; duration: number };

type DefBinding =
  | { item: number; param: string; kind: 'hit'; release: number }
  | { item: number; param: string; kind: 'bell'; attack: number; release: number }
  | { item: number; param: string; kind: 'plateau'; hold: number; release: number }
  | { item: number; param: string; kind: 'ramp'; from: number; to: number; duration: number };

interface Def {
  id: string; name: string; description: string;
  /** true — эффект виден сразу после добавления; false — нужны удары. */
  continuous: boolean;
  /** Значения при intensity = 1. Параметры из `scale` умножаются на интенсивность (и прижимаются к схеме). */
  items: { type: EffectType; params: Partial<ParamValues>; scale: string[] }[];
  bindings: DefBinding[];
  /** Момент (с; у ударных — после удара) для миниатюры в браузере пресетов. */
  previewTime: number;
  /** Затухание по умолчанию (то, что видит пользователь как огибающую пресета), с. */
  decay: number;
}

const DEFS: Def[] = [
  {
    id: 'heat-haze', name: 'Heat Haze', continuous: true, previewTime: 1.3, decay: 0,
    description: 'Марево над раскалённым асфальтом: мелкая вертикальная дрожь, узор поднимается вверх. Непрерывный, без ударов.',
    items: [{ type: 'turbulentDisplace', params: { amount: 7, scale: 70, complexity: 3, roughness: 0.55, balance: 0.8, speed: 0.8, drift: [0, -90], seed: 11, edge: 'clamp' }, scale: ['amount'] }],
    bindings: [],
  },
  {
    id: 'shockwave', name: 'Shockwave', continuous: false, previewTime: 0.28, decay: 0.7,
    description: 'Ударная волна от центра: расходящееся кольцо с кругами позади, лёгкая вспучивающая линза в центре. На каждый удар.',
    items: [
      { type: 'ripple', params: { radius: 0, amplitude: 64, frequency: 8, decay: 1.4, width: 80, edge: 'clamp' }, scale: ['amplitude'] },
      { type: 'bulgePinch', params: { radius: 420, strength: 0.3, edge: 'clamp' }, scale: ['strength'] },
    ],
    bindings: [
      { item: 0, param: 'radius', kind: 'ramp', from: 0, to: 1700, duration: 0.7 },
      { item: 0, param: 'amplitude', kind: 'plateau', hold: 0.25, release: 0.45 },
      { item: 1, param: 'strength', kind: 'hit', release: 0.25 },
    ],
  },
  {
    id: 'liquid-warp', name: 'Liquid Warp', continuous: true, previewTime: 2.0, decay: 0,
    description: 'Жидкое колыхание: две пересекающиеся медленные волны и мягкая турбулентность. Непрерывный.',
    items: [
      { type: 'waveWarp', params: { amplitude: 16, wavelength: 420, direction: 25, speed: 0.3, shape: 'sine', edge: 'mirror' }, scale: ['amplitude'] },
      { type: 'waveWarp', params: { amplitude: 9, wavelength: 260, direction: 115, speed: -0.22, shape: 'sine', edge: 'mirror' }, scale: ['amplitude'] },
      { type: 'turbulentDisplace', params: { amount: 10, scale: 300, complexity: 2, speed: 0.2, seed: 3, edge: 'mirror' }, scale: ['amount'] },
    ],
    bindings: [],
  },
  {
    id: 'beat-distortion', name: 'Beat Distortion', continuous: false, previewTime: 0.06, decay: 0.35,
    description: 'Удар по басу: резкая турбулентная тряска изображения и короткая вспучивающая линза. На каждый удар.',
    items: [
      { type: 'turbulentDisplace', params: { amount: 46, scale: 120, complexity: 3, roughness: 0.5, speed: 3.5, seed: 3, edge: 'mirror' }, scale: ['amount'] },
      { type: 'bulgePinch', params: { radius: 560, strength: 0.25, edge: 'mirror' }, scale: ['strength'] },
    ],
    bindings: [{ item: 0, param: 'amount', kind: 'hit', release: 0.35 }, { item: 1, param: 'strength', kind: 'hit', release: 0.22 }],
  },
  {
    id: 'lens-warp', name: 'Lens Warp', continuous: true, previewTime: 0, decay: 0,
    description: 'Линзовое искажение: вспучивание в центре и лёгкий закрут вокруг. Статичный, настраивается и ключуется вручную.',
    items: [
      { type: 'bulgePinch', params: { radius: 480, strength: 0.5, edge: 'clamp' }, scale: ['strength'] },
      { type: 'twirl', params: { radius: 640, angle: -30, edge: 'clamp' }, scale: ['angle'] },
    ],
    bindings: [],
  },
];

export interface BuildOpts {
  /** Множитель силы (смещение, амплитуда, сила линзы, угол). 1 — как задано; значения прижимаются к max параметра. */
  intensity?: number;
  /** Затухание, с: время спада у ударных пресетов. */
  decay?: number;
}
export interface BuiltPreset { preset: FxPreset; bindings: Binding[]; previewTime: number; description: string; continuous: boolean }

function clampTo(type: EffectType, key: string, v: number): number {
  const s = DISTORTION_SPECS[type].params[key];
  return Math.min(Math.max(v, s?.min ?? -Infinity), s?.max ?? Infinity);
}

/** Собрать пресет по интенсивности и огибающей. Чистая функция: id/name не зависят от параметров, параметры валидны по DISTORTION_SPECS. */
export function buildPreset(id: string, o: BuildOpts = {}): BuiltPreset {
  const d = DEFS.find((x) => x.id === id);
  if (!d) throw new Error(`нет пресета ${id}`);
  const k = o.intensity ?? 1, decayK = o.decay !== undefined && d.decay > 0 ? o.decay / d.decay : 1;
  const items = d.items.map((it) => {
    const raw: Record<string, unknown> = { ...it.params };
    for (const key of it.scale) raw[key] = clampTo(it.type, key, (raw[key] as number) * k);
    const norm = normalizeParams(it.type, raw as Partial<ParamValues>);
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(raw)) out[key] = norm[key];
    return { type: it.type as string, params: out };
  });
  // параметр, который бьёт ключами, в пресете — в покое; пик хранит привязка (пока не запущена — эффекта нет)
  const bindings = d.bindings.map((b): Binding => {
    if (b.kind === 'ramp') { items[b.item]!.params[b.param] = b.from; return b; }
    const params = items[b.item]!.params, peak = Number(params[b.param]);
    params[b.param] = 0;
    if (b.kind === 'hit') return { ...b, release: b.release * decayK, peak };
    if (b.kind === 'bell') return { ...b, release: b.release * decayK, peak };
    return { ...b, hold: b.hold * decayK, release: b.release * decayK, peak };
  });
  return { preset: { id: `distortion-${d.id}`, name: d.name, items }, bindings, previewTime: d.previewTime, description: d.description, continuous: d.continuous };
}

export const PRESET_IDS = DEFS.map((d) => d.id);
export const PRESET_DEFAULTS = Object.fromEntries(DEFS.map((d) => [d.id, { decay: d.decay, continuous: d.continuous }]));

/** Пресеты в форме `BASE_FX_PRESETS`: по типу ПЕРВОГО эффекта пресета (так показывает браузер эффектов). */
export function toFxPresets(): Record<string, FxPreset[]> {
  const out: Record<string, FxPreset[]> = {};
  for (const d of DEFS) { const p = buildPreset(d.id).preset; (out[p.items[0]!.type] ??= []).push(p); }
  return out;
}

/** Ступень «разгон → удержание → затухание» вокруг удара: 0 → peak в момент удара, держится `hold`, спад за `release` (гладкий). */
export function plateauKeys(hit: Anchor, o: { peak: number; hold: number; release: number; steps?: number }): Key[] {
  const n = o.steps ?? 6, sm = (x: number) => x * x * (3 - 2 * x), keys: Key[] = [{ time: refAt(hit, -0.001), v: 0 }, { time: refAt(hit, 0), v: o.peak }, { time: refAt(hit, o.hold), v: o.peak }];
  for (let i = 1; i <= n; i++) keys.push({ time: refAt(hit, o.hold + (o.release * i) / n), v: o.peak * (1 - sm(i / n)) });
  return keys;
}

/** Рампа параметра по удару: from → to за duration (линейно), потом держится до следующего удара и сбрасывается в from за 1 мс до него. */
export function rampKeys(hits: Anchor[], o: { from: number; to: number; duration: number; eps?: number }): Key[] {
  const eps = o.eps ?? 0.001, at = (a: Anchor) => ('marker' in a ? a.at : a.s), keys: Key[] = [];
  hits.forEach((h, i) => {
    const next = hits[i + 1], gap = next ? at(next) - at(h) : Infinity;
    if (!(gap > 3 * eps)) throw new Error('удары ближе 3·eps друг к другу');
    keys.push({ time: refAt(h, -eps), v: o.from }, { time: refAt(h, 0), v: o.from });
    const top = Math.min(o.duration, gap - 3 * eps), v = o.from + ((o.to - o.from) * top) / o.duration;
    keys.push({ time: refAt(h, top), v });
    if (next) { if (top < gap - 3 * eps) keys.push({ time: refAt(next, -2 * eps), v }); }
  });
  return keys;
}

const atOf = (a: Anchor): number => ('marker' in a ? a.at : a.s);
const absOf = (a: Anchor, k: Key): number => ('s' in k.time ? k.time.s : 'marker' in k.time ? atOf(a) + k.time.offset : NaN);
/** Ключи по ударам одним списком по возрастанию времени: хвост удара обрезается за 2 мс до следующего (ключи не пересекаются). */
function mergeHits(hits: Anchor[], make: (h: Anchor) => Key[]): Key[] {
  const out: { t: number; k: Key }[] = [];
  hits.forEach((h, i) => {
    const next = hits[i + 1], limit = next ? atOf(next) - 0.002 : Infinity;
    for (const k of make(h)) { const t = absOf(h, k); if (t < limit) out.push({ t, k }); }
  });
  out.sort((a, b) => a.t - b.t);
  return out.filter((x, i) => i === out.length - 1 || out[i + 1]!.t > x.t).map((x) => x.k);
}

export interface KeyOp { item: number; param: string; keys: Key[] }
/**
 * План запуска: какие ключи поставить на параметры эффектов пресета для набора ударов (ключи `TimeRef` на метки или секунды).
 * Применяется одной пачкой команд (`add_stack` + `set_keys` → один `Store.dispatch`, один Undo). Выражений нет: непрерывное
 * движение (Heat Haze, Liquid Warp, шум Beat Distortion) даёт сам эффект — он прибавляет время кадра к параметру `time`.
 */
export function launchOps(built: BuiltPreset, hits: Anchor[]): KeyOp[] {
  const ops: KeyOp[] = [];
  if (!hits.length) return ops;
  for (const b of built.bindings) {
    const keys: Key[] = b.kind === 'ramp' ? rampKeys(hits, b) : mergeHits(hits, (h) => (b.kind === 'hit' ? hitKeys(h, { peak: b.peak, release: b.release })
      : b.kind === 'bell' ? bellKeys(h, { peak: b.peak, attack: b.attack, release: b.release })
      : plateauKeys(h, { peak: b.peak, hold: b.hold, release: b.release })));
    ops.push({ item: b.item, param: b.param, keys });
  }
  return ops;
}

/** Значения параметров пресета в момент `t` (секунды часов эффекта) для запущенных ключей: для тестов; в проекте то же делает `evaluateParam`. */
export function paramsAt(built: BuiltPreset, ops: KeyOp[], t: number, resolve: (r: Key['time']) => number): FxPresetItem[] {
  return built.preset.items.map((it, idx) => {
    const params: Record<string, unknown> = { ...defaultsOf(it.type as EffectType), ...it.params };
    for (const op of ops.filter((o) => o.item === idx)) params[op.param] = evalKeys(op.keys, t, resolve);
    return { type: it.type, params };
  });
}
