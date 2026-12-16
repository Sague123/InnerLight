/**
 * Правка ключей мышью и клавишами: сдвиг и растяжение группы, вставка, пресеты, ручки.
 * Чистые функции: документ + выделение → команды. Интерфейс только собирает жесты.
 */
import { PRESET_HANDLES, segmentHandles, type Handle } from '../../core/curves.js';
import { evalContext, evaluateParam } from '../../core/evaluate.js';
import type { KeyT, ParamT, ProjectDoc, ValueT } from '../../core/schema.js';
import { resolveTime, timeContext } from '../../core/time.js';
import { paramRef } from './params.js';
import { retime } from './timeline-math.js';

export interface KeyRef { path: string; id: string }
type Cmd = Record<string, unknown>;
const r4 = (x: number) => Math.round(x * 10000) / 10000;

/** Компоненты значения (число, вектор, цвет в 0…1) и обратно. */
export const comps = (v: ValueT): number[] =>
  typeof v === 'number' ? [v] : Array.isArray(v) ? v : typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16) / 255) : [];
export const fromComps = (orig: ValueT, c: number[]): ValueT =>
  typeof orig === 'number' ? c[0]! : Array.isArray(orig) ? c : '#' + c.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, '0')).join('').toUpperCase();

export interface FoundKey { path: string; key: KeyT; t: number; param: ParamT; index: number; sorted: { key: KeyT; t: number }[] }

/** Ключи выделения с их временем и соседями. Пропадает то, чего в документе уже нет. */
export function findKeys(doc: ProjectDoc, refs: KeyRef[], override?: { path: string; param: ParamT }): FoundKey[] {
  const tc = timeContext(doc), out: FoundKey[] = [];
  for (const r of refs) {
    const param = override && override.path === r.path ? override.param : paramRef(doc, r.path)?.param;
    if (!param) continue;
    const sorted = param.keys.map((key) => ({ key, t: resolveTime(tc, key.time) })).sort((a, b) => a.t - b.t);
    const index = sorted.findIndex((x) => x.key.id === r.id);
    if (index >= 0) out.push({ path: r.path, key: sorted[index]!.key, t: sorted[index]!.t, param, index, sorted });
  }
  return out;
}

/** Новое время ключей группы: сдвиг на dt либо растяжение от опорной точки. */
export type TimeMap = (t: number) => number;
export const shiftBy = (dt: number): TimeMap => (t) => t + dt;
export const scaleAround = (pivot: number, factor: number): TimeMap => (t) => pivot + (t - pivot) * factor;

/**
 * Команды для группы: новое время по map, значение компоненты ci меняется на dv (только у ключей параметра valuePath).
 * Время сохраняет привязку (секунды / доли / метка).
 */
export function moveKeysCommands(doc: ProjectDoc, refs: KeyRef[], map: TimeMap, dv?: { path: string; ci: number; dv: number }): Cmd[] {
  return findKeys(doc, refs).map(({ path, key, t }) => {
    const nt = Math.max(0, map(t));
    let v = key.v;
    if (dv && dv.path === path && dv.dv) {
      const c = [...comps(key.v)];
      if (dv.ci < c.length) { c[dv.ci] = r4(c[dv.ci]! + dv.dv); v = fromComps(key.v, c); }
    }
    return { type: 'set_key', target: path, key: { id: key.id, time: Math.abs(nt - t) > 1e-6 ? retime(doc, key.time, nt) : key.time, v } };
  });
}

/** Ключ в момент t со значением, которое там сейчас даёт кривая ключей (без поведений и выражения). */
export function addKeyCommand(doc: ProjectDoc, path: string, t: number): Cmd | null {
  const ref = paramRef(doc, path);
  if (!ref?.spec) return null;
  const param: ParamT = ref.param ?? { value: ref.spec.default, keys: [], behaviors: [], expr: null };
  const v = evaluateParam(evalContext(doc), { ...param, behaviors: [], expr: null }, t, path);
  return { type: 'set_key', target: path, key: { time: { s: r4(Math.max(0, t)) }, v } };
}

/** Пресет кривой на выделенные ключи: ручки отрезка убираются (in у следующего ключа тоже). */
export function easeCommands(doc: ProjectDoc, refs: KeyRef[], ease: KeyT['ease']): Cmd[] {
  if (ease === 'bezier') return bezierCommands(doc, refs);
  const cmds: Cmd[] = [];
  for (const f of findKeys(doc, refs)) {
    cmds.push({ type: 'set_key', target: f.path, key: { id: f.key.id, time: f.key.time, v: f.key.v, ease, out: null } });
    const next = f.sorted[f.index + 1];
    if (next?.key.in && !refs.some((r) => r.path === f.path && r.id === next.key.id))
      cmds.push({ type: 'set_key', target: f.path, key: { id: next.key.id, time: next.key.time, v: next.key.v, in: null } });
  }
  return cmds;
}

/**
 * «Безье» из меню типа: отрезок после ключа становится кубическим Безье с теми же ручками, что давал прежний тип
 * (форма не прыгает — можно сразу тянуть ручки). Уже «по ручкам» — без изменений. У последнего ключа отрезка нет:
 * просто помечается типом.
 */
export function bezierCommands(doc: ProjectDoc, refs: KeyRef[]): Cmd[] {
  const cmds: Cmd[] = [];
  for (const f of findKeys(doc, refs)) {
    if (f.key.ease === 'bezier') continue;
    const next = f.sorted[f.index + 1];
    if (!next) { cmds.push({ type: 'set_key', target: f.path, key: { id: f.key.id, time: f.key.time, v: f.key.v, ease: 'bezier' } }); continue; }
    const [out, nin] = segmentHandles(f.key, next.key);
    cmds.push({ type: 'set_key', target: f.path, key: { id: f.key.id, time: f.key.time, v: f.key.v, ease: 'bezier', out } });
    if (!next.key.in) cmds.push({ type: 'set_key', target: f.path, key: { id: next.key.id, time: next.key.time, v: next.key.v, in: nin } });
  }
  return cmds;
}

/** Режим ручек выделенных ключей: independent — левая и правая живут сами по себе, иначе связаны через ключ. */
export function handleModeCommands(doc: ProjectDoc, refs: KeyRef[], independent: boolean): Cmd[] {
  return findKeys(doc, refs).map((f) => ({ type: 'set_key', target: f.path, key: { id: f.key.id, time: f.key.time, v: f.key.v, broken: independent ? true : null } }));
}

/**
 * Время и значение основного ключа из быстрой строки. Правка времени сдвигает всю группу на ту же разность,
 * значение компоненты ci — все ключи того же параметра на ту же разность (как при перетаскивании).
 */
export function editKeyCommands(doc: ProjectDoc, refs: KeyRef[], primary: KeyRef, edit: { time?: number; value?: number; ci?: number }): Cmd[] {
  const f = findKeys(doc, [primary])[0];
  if (!f) return [];
  const ci = edit.ci ?? 0;
  const dv = edit.value !== undefined ? { path: f.path, ci, dv: edit.value - (comps(f.key.v)[ci] ?? 0) } : undefined;
  const dt = edit.time !== undefined ? Math.max(0, edit.time) - f.t : 0;
  if (!dv?.dv && Math.abs(dt) < 1e-6) return [];
  return moveKeysCommands(doc, refs, shiftBy(dt), dv);
}

export function deleteKeysCommands(doc: ProjectDoc, refs: KeyRef[]): Cmd[] {
  return findKeys(doc, refs).map((f) => ({ type: 'delete_key', target: f.path, key: f.key.id }));
}

/* ───────────── Буфер обмена ───────────── */

export interface KeyClip { items: { path: string; dt: number; key: Omit<KeyT, 'id' | 'time'> }[] }

export function copyKeys(doc: ProjectDoc, refs: KeyRef[]): KeyClip | null {
  const found = findKeys(doc, refs);
  if (!found.length) return null;
  const t0 = Math.min(...found.map((f) => f.t));
  return { items: found.map(({ path, key, t }) => { const { id: _id, time: _time, ...rest } = key; return { path, dt: t - t0, key: rest }; }) };
}

/**
 * Вставка в плейхед. Если выделен другой слой, а всё скопировано с параметров одного слоя, — вставляется в этот слой
 * (как в AE); параметры эффектов стека — только туда, откуда скопированы.
 */
export function pasteCommands(doc: ProjectDoc, clip: KeyClip, at: number, target?: { shot: string; layer: string }): Cmd[] {
  const layerOf = (p: string) => p.split('/').slice(0, 4).join('/');
  const sources = new Set(clip.items.map((i) => layerOf(i.path)));
  const remap = target && sources.size === 1 && !clip.items.some((i) => i.path.includes('/stack/') || i.path.split('/')[2] === 'post')
    ? `shots/${target.shot}/layers/${target.layer}` : null;
  const cmds: Cmd[] = [];
  for (const it of clip.items) {
    const path = remap ? `${remap}/params/${it.path.split('/').at(-1)}` : it.path;
    if (!paramRef(doc, path)?.spec) continue;
    cmds.push({ type: 'set_key', target: path, key: { ...it.key, time: { s: r4(at + it.dt) } } });
  }
  return cmds;
}

/* ───────────── Ручки скорости ───────────── */

export interface HandleGeom { kind: 'in' | 'out'; key: FoundKey; other: { key: KeyT; t: number }; t: number; v: number; handle: Handle }

/**
 * Где рисовать ручки ключа для компоненты ci: out — к следующему ключу, in — от предыдущего.
 * Ступенька ручек не имеет. У пресета ручки показываются как его приближение.
 */
export function handleGeoms(f: FoundKey, ci: number): HandleGeom[] {
  const out: HandleGeom[] = [];
  const v = (k: KeyT) => comps(k.v)[ci] ?? 0;
  const next = f.sorted[f.index + 1], prev = f.sorted[f.index - 1];
  if (next && f.key.ease !== 'hold') {
    const [h] = segmentHandles(f.key, next.key);
    out.push({ kind: 'out', key: f, other: next, handle: h, t: f.t + h[0] * (next.t - f.t), v: v(f.key) + h[1] * (v(next.key) - v(f.key)) });
  }
  if (prev && prev.key.ease !== 'hold') {
    const [, h] = segmentHandles(prev.key, f.key);
    out.push({ kind: 'in', key: f, other: prev, handle: h, t: prev.t + h[0] * (f.t - prev.t), v: v(prev.key) + h[1] * (v(f.key) - v(prev.key)) });
  }
  return out;
}

/** Нормированная ручка из точки (t, v) на графике компоненты ci. Если значение на отрезке не меняется — меняется только x. */
function handleFrom(g: HandleGeom, ci: number, t: number, v: number): Handle {
  const a = g.kind === 'out' ? { t: g.key.t, k: g.key.key } : { t: g.other.t, k: g.other.key };
  const b = g.kind === 'out' ? { t: g.other.t, k: g.other.key } : { t: g.key.t, k: g.key.key };
  const va = comps(a.k.v)[ci] ?? 0, vb = comps(b.k.v)[ci] ?? 0;
  const x = Math.min(1, Math.max(0, (t - a.t) / Math.max(1e-9, b.t - a.t)));
  const y = Math.abs(vb - va) > 1e-9 ? Math.min(10, Math.max(-10, (v - va) / (vb - va))) : g.handle[1];
  return [Math.round(x * 10000) / 10000, Math.round(y * 10000) / 10000];
}

/** Наклон кривой у ключа в единицах значения в секунду: со стороны отрезка a → b, у конца (in) или начала (out). */
function slope(va: number, vb: number, ta: number, tb: number, h: Handle, side: 'in' | 'out'): number {
  const dv = vb - va, dt = Math.max(1e-9, tb - ta);
  return side === 'out' ? (h[1] / Math.max(1e-6, h[0])) * (dv / dt) : ((1 - h[1]) / Math.max(1e-6, 1 - h[0])) * (dv / dt);
}

/**
 * Перетаскивание ручки: отрезок становится 'bezier'. Если ручки ключа не разорваны (и не Alt), вторая ручка поворачивается
 * так, чтобы кривая шла через ключ гладко (по компоненте ci), её длина по времени сохраняется.
 */
export function dragHandleCommands(doc: ProjectDoc, g: HandleGeom, ci: number, t: number, v: number, breakLink: boolean): Cmd[] {
  const f = g.key, h = handleFrom(g, ci, t, v);
  const set = (k: KeyT, patch: Partial<KeyT>) => ({ type: 'set_key', target: f.path, key: { id: k.id, time: k.time, v: k.v, ...patch } });
  const seg = (a: KeyT, b: KeyT) => segmentHandles(a, b);
  const cmds: Cmd[] = [];
  const val = (k: KeyT) => comps(k.v)[ci] ?? 0;
  const linked = !breakLink && !f.key.broken;
  if (g.kind === 'out') {
    const next = g.other;
    const [, nin] = seg(f.key, next.key);
    cmds.push(set(f.key, { ease: 'bezier', out: h, ...(breakLink ? { broken: true } : {}) }));
    if (!next.key.in && f.key.ease !== 'bezier') cmds.push(set(next.key, { in: nin }));
    const prev = f.sorted[f.index - 1];
    if (linked && prev && prev.key.ease !== 'hold') {
      const s = slope(val(f.key), val(next.key), f.t, next.t, h, 'out');
      const [pout, pin] = seg(prev.key, f.key);
      const dv = val(f.key) - val(prev.key);
      if (Math.abs(dv) > 1e-9) {
        const y = 1 - (s * (1 - pin[0]) * (f.t - prev.t)) / dv;
        cmds.push(set(prev.key, { ease: 'bezier', out: (prev.key.out as Handle | undefined) ?? pout }));
        cmds[0] = set(f.key, { ease: 'bezier', out: h, in: [pin[0], Math.round(Math.min(10, Math.max(-10, y)) * 10000) / 10000] });
      }
    }
  } else {
    const prev = g.other;
    const [pout] = seg(prev.key, f.key);
    cmds.push(set(prev.key, { ease: 'bezier', out: (prev.key.ease === 'bezier' && prev.key.out ? prev.key.out : pout) as Handle }));
    let patch: Partial<KeyT> = { in: h, ...(breakLink ? { broken: true } : {}) };
    const next = f.sorted[f.index + 1];
    if (linked && next && f.key.ease !== 'hold') {
      const s = slope(val(prev.key), val(f.key), prev.t, f.t, h, 'in');
      const [nout, nin] = seg(f.key, next.key);
      const dv = val(next.key) - val(f.key);
      if (Math.abs(dv) > 1e-9) {
        const y = (s * nout[0] * (next.t - f.t)) / dv;
        patch = { ...patch, ease: 'bezier', out: [nout[0], Math.round(Math.min(10, Math.max(-10, y)) * 10000) / 10000] };
        if (!next.key.in && f.key.ease !== 'bezier') cmds.push(set(next.key, { in: nin }));
      }
    }
    cmds.push(set(f.key, patch));
  }
  return cmds;
}

/** Пресеты, которыми можно поменять кривую выделения (для выпадающего списка). */
export const PRESETS: KeyT['ease'][] = ['ease', 'ease-in', 'ease-out', 'linear', 'anticipate', 'overshoot', 'hold'];
export { PRESET_HANDLES };
