/**
 * Пресеты Motion FX в форме реестра пресетов проекта (`src/core/effect-presets.ts`: `FxPreset = { id, name, items: [{ type, params }] }`,
 * параметры — значения без ключей). Дополнительно — привязки (`bindings`): какие параметры пресет «заводит» на удар. Привязка не часть
 * `FxPreset` (форма реестра не меняется): её применяет команда интеграции — ОДНА команда = эффекты + ключи, один Undo.
 *
 * Скрытой привязки к глобальному времени нет: пока пресет не привязан, возраст удара `time = −1` — эффект выключен (кадр = вход бит-в-бит).
 */
import { ageKeys, bellKeys, hitKeys, type Anchor, type Key } from './bind.js';
import { MOTION_SPECS, normalizeParams, type EffectType, type ParamValues } from './params.js';

export interface FxPresetItem { type: string; params: Record<string, unknown> }
export interface FxPreset { id: string; name: string; items: FxPresetItem[] }

export type Binding =
  | { item: number; param: 'time'; kind: 'age' }
  | { item: number; param: string; kind: 'bell'; attack: number; release: number; peak: number }
  | { item: number; param: string; kind: 'hit'; release: number; peak: number };

type DefBinding = { item: number; param: 'time'; kind: 'age' } | { item: number; param: string; kind: 'bell'; attack: number; release: number } | { item: number; param: string; kind: 'hit'; release: number };
interface Def {
  id: string; name: string; description: string;
  /** Значения при intensity = 1. Параметры из `scale` умножаются на интенсивность. */
  items: { type: EffectType; params: Partial<ParamValues>; scale: string[]; attackKey?: string; decayKey?: string }[];
  bindings: DefBinding[];
  /** Момент (с после удара), на котором показывать миниатюру в браузере пресетов. */
  previewTime: number;
  /** Атака / затухание по умолчанию (то, что видит пользователь как огибающую пресета). */
  attack: number; decay: number;
}

const DEFS: Def[] = [
  {
    id: 'bass-impact', name: 'Bass Impact', description: 'Тяжёлый удар по басу: рывок приближения с проскоком и низкочастотная тряска.', previewTime: 0.03, attack: 0.025, decay: 0.5,
    items: [
      { type: 'zoomPunch', params: { strength: 0.14, attack: 0.025, decay: 0.5, overshoot: 0.3, rotation: 0, shutter: 180, samples: 32, edge: 'clamp', time: -1 }, scale: ['strength'], attackKey: 'attack', decayKey: 'decay' },
      { type: 'shake', params: { mode: 'impact', amount: 26, rotation: 0.9, frequency: 6, smoothness: 0.75, balance: 0.25, decay: 0.55, attack: 0, shutter: 180, samples: 32, edge: 'overscan', time: -1, seed: 1 }, scale: ['amount', 'rotation'], decayKey: 'decay' },
    ],
    bindings: [{ item: 0, param: 'time', kind: 'age' }, { item: 1, param: 'time', kind: 'age' }],
  },
  {
    id: 'pulse-808', name: '808 Pulse', description: 'Ритмичная пульсация на каждую долю: мягкий зум без вращения и тряски.', previewTime: 0.04, attack: 0.03, decay: 0.38,
    items: [{ type: 'zoomPunch', params: { strength: 0.07, attack: 0.03, decay: 0.38, overshoot: 0.15, rotation: 0, shutter: 90, samples: 12, edge: 'clamp', time: -1 }, scale: ['strength'], attackKey: 'attack', decayKey: 'decay' }],
    bindings: [{ item: 0, param: 'time', kind: 'age' }],
  },
  {
    id: 'snare-hit', name: 'Snare Hit', description: 'Короткий резкий удар: быстрая высокочастотная тряска и лёгкий зум.', previewTime: 0.02, attack: 0, decay: 0.16,
    items: [
      { type: 'shake', params: { mode: 'impact', amount: 16, rotation: 0.5, frequency: 17, smoothness: 0.35, balance: -0.2, decay: 0.16, attack: 0, shutter: 180, samples: 12, edge: 'overscan', time: -1, seed: 2 }, scale: ['amount', 'rotation'], attackKey: 'attack', decayKey: 'decay' },
      { type: 'zoomPunch', params: { strength: 0.035, attack: 0.008, decay: 0.14, overshoot: 0.1, shutter: 90, samples: 8, edge: 'clamp', time: -1 }, scale: ['strength'], decayKey: 'decay' },
    ],
    bindings: [{ item: 0, param: 'time', kind: 'age' }, { item: 1, param: 'time', kind: 'age' }],
  },
  {
    id: 'kill-impact', name: 'Kill Impact', description: 'Килл в CS2: сильный рывок с проскоком и поворотом, сильная тряска и радиальный смаз в момент удара.', previewTime: 0.02, attack: 0.012, decay: 0.3,
    items: [
      { type: 'zoomPunch', params: { strength: 0.38, attack: 0.012, decay: 0.3, overshoot: 0.38, rotation: 2.4, shutter: 270, samples: 48, edge: 'clamp', time: -1 }, scale: ['strength', 'rotation'], attackKey: 'attack', decayKey: 'decay' },
      { type: 'shake', params: { mode: 'impact', amount: 46, rotation: 2.2, frequency: 11, smoothness: 0.5, balance: 0, decay: 0.42, attack: 0, shutter: 270, samples: 48, edge: 'overscan', time: -1, seed: 3 }, scale: ['amount', 'rotation'], decayKey: 'decay' },
      { type: 'radialBlur', params: { zoom: 0.35, spin: 0, samples: 48, edge: 'clamp', inner: 120, center: [0.5, 0.5] }, scale: ['zoom'] },
    ],
    bindings: [{ item: 0, param: 'time', kind: 'age' }, { item: 1, param: 'time', kind: 'age' }, { item: 2, param: 'zoom', kind: 'hit', release: 0.2 }],
  },
  {
    id: 'whip-transition', name: 'Whip Transition', description: 'Быстрый «вжик» на склейке: направленный смаз растёт до среза и спадает.', previewTime: 0, attack: 0.1, decay: 0.12,
    items: [{ type: 'directionalBlur', params: { length: 520, angle: 0, bias: 0, profile: 'triangle', samples: 64, edge: 'mirror' }, scale: ['length'], attackKey: undefined, decayKey: undefined }],
    bindings: [{ item: 0, param: 'length', kind: 'bell', attack: 0.1, release: 0.12 }],
  },
];

export interface BuildOpts {
  /** Множитель силы (амплитуда, зум, длина размытия, вращение). 1 — как задано; значения прижимаются к max параметра. */
  intensity?: number;
  /** Атака, с: у пресетов с атакой — время нарастания; у whip — время нарастания смаза до среза. */
  attack?: number;
  /** Затухание, с: постоянная времени спада; у whip — время спада смаза после среза. */
  decay?: number;
}
export interface BuiltPreset { preset: FxPreset; bindings: Binding[]; previewTime: number; description: string }

function clampTo(type: EffectType, key: string, v: number): number {
  const s = MOTION_SPECS[type].params[key];
  return Math.min(Math.max(v, s?.min ?? -Infinity), s?.max ?? Infinity);
}

/** Собрать пресет по интенсивности и огибающей. Чистая функция: id/name не зависят от параметров, параметры валидны по MOTION_SPECS. */
export function buildPreset(id: string, o: BuildOpts = {}): BuiltPreset {
  const d = DEFS.find((x) => x.id === id);
  if (!d) throw new Error(`нет пресета ${id}`);
  const k = o.intensity ?? 1, attack = o.attack ?? d.attack, decay = o.decay ?? d.decay;
  const items = d.items.map((it) => {
    const raw: Record<string, unknown> = { ...it.params };
    for (const key of it.scale) raw[key] = clampTo(it.type, key, (raw[key] as number) * k);
    if (it.attackKey && o.attack !== undefined) raw[it.attackKey] = clampTo(it.type, it.attackKey, attack);
    if (it.decayKey && o.decay !== undefined) raw[it.decayKey] = clampTo(it.type, it.decayKey, decay);
    // нормализуем по схеме: пресет не содержит значений вне диапазона и неизвестных ключей
    const norm = normalizeParams(it.type, raw as Partial<ParamValues>);
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(raw)) out[key] = norm[key];
    return { type: it.type as string, params: out };
  });
  // значение параметра, который бьёт ключами (bell/hit), в пресете — покой (0): пик хранит привязка, пока не запущена — эффекта нет
  const bindings = d.bindings.map((b): Binding => {
    if (b.kind === 'age') return b;
    const params = items[b.item]!.params, peak = Number(params[b.param]);
    params[b.param] = 0;
    return b.kind === 'bell' ? { ...b, attack: o.attack ?? b.attack, release: o.decay ?? b.release, peak } : { ...b, release: o.decay ?? b.release, peak };
  });
  return { preset: { id: `motion-${d.id}`, name: d.name, items }, bindings, previewTime: d.previewTime, description: d.description };
}

export const PRESET_IDS = DEFS.map((d) => d.id);
export const PRESET_DEFAULTS = Object.fromEntries(DEFS.map((d) => [d.id, { attack: d.attack, decay: d.decay }]));

/** Пресеты в форме `BASE_FX_PRESETS`: по типу ПЕРВОГО эффекта пресета (так показывает браузер эффектов). */
export function toFxPresets(): Record<string, FxPreset[]> {
  const out: Record<string, FxPreset[]> = {};
  for (const d of DEFS) { const p = buildPreset(d.id).preset; (out[p.items[0]!.type] ??= []).push(p); }
  return out;
}

export interface KeyOp { item: number; param: string; keys: Key[] }
/**
 * План запуска: какие ключи поставить на параметры эффектов пресета для набора ударов. Всё это применяется ОДНОЙ командой (эффекты + ключи → один Undo).
 * Удары — метки проекта (`{marker, at}`) или секунды (в том числе запечённые из onset-ов аудио-анализа); `at` нужен для расчёта «пилы» возраста.
 */
export function launchOps(built: BuiltPreset, hits: Anchor[], o: { tail?: number } = {}): KeyOp[] {
  const ops: KeyOp[] = [];
  for (const b of built.bindings) {
    const keys: Key[] = b.kind === 'age' ? ageKeys(hits, o.tail !== undefined ? { tail: o.tail } : {}) : hits.flatMap((h) => (b.kind === 'bell' ? bellKeys(h, { peak: b.peak, attack: b.attack, release: b.release }) : hitKeys(h, { peak: b.peak, release: b.release })));
    ops.push({ item: b.item, param: b.param, keys });
  }
  return ops;
}
