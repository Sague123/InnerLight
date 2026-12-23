/**
 * Правка ключей мышью и клавишами: сдвиг и растяжение группы, вставка, пресеты, ручки.
 * Чистые функции: документ + выделение → команды. Интерфейс только собирает жесты.
 */
import { checkValue, isAnimatable } from '../../core/registry.js';
import { PRESET_HANDLES, segmentHandles, type Handle } from '../../core/curves.js';
import { evalContext, evaluateParam } from '../../core/evaluate.js';
import type { KeyT, ParamT, ProjectDoc, ValueT } from '../../core/schema.js';
import { resolveTime, timeContext } from '../../core/time.js';
import { paramRef } from './params.js';
import { comps, fitKeyTimes, fromComps, invertKeyValues, repeatOffsets, reverseKeyFields, scaleAround, shiftBy, type TimeMap } from '../../core/keyops.js';
import { retime } from './timeline-math.js';

export interface KeyRef { path: string; id: string }
type Cmd = Record<string, unknown>;
const r4 = (x: number) => Math.round(x * 10000) / 10000;

export { comps, fromComps, scaleAround, shiftBy };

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

/**
 * Команды для группы: новое время по map, значение компоненты ci меняется на dv (только у ключей параметра valuePath).
 * Время сохраняет привязку (секунды / доли / метка).
 */
export function moveKeysCommands(doc: ProjectDoc, refs: KeyRef[], map: TimeMap, dv?: { path: string; ci: number; dv: number }): Cmd[] {
  const keys = findKeys(doc, refs);
  const time = fitKeyTimes(keys.map((f) => f.t), map);
  return keys.map(({ path, key, t }) => {
    const nt = time(t);
    let v = key.v;
    if (dv && dv.path === path && dv.dv) {
      const c = [...comps(key.v)];
      if (dv.ci < c.length) {
        const spec = paramRef(doc, path)?.spec;
        const value = r4(c[dv.ci]! + dv.dv);
        c[dv.ci] = spec?.type === 'number' ? Math.max(spec.min ?? -Infinity, Math.min(spec.max ?? Infinity, value)) : value;
        v = fromComps(key.v, c);
      }
    }
    return { type: 'set_key', target: path, key: { id: key.id, time: Math.abs(nt - t) > 1e-6 ? retime(doc, key.time, nt) : key.time, v } };
  });
}

/** Ключи параметра с применёнными (ещё не отправленными) set_key — для предпросмотра перетаскивания. */
export function applyPending(param: ParamT, path: string, pending: Cmd[] | null): ParamT {
  if (!pending) return param;
  let keys = param.keys;
  for (const c of pending) {
    if (c.type !== 'set_key' || c.target !== path) continue;
    const k = c.key as Partial<KeyT> & { id: string } & Record<string, unknown>;
    keys = keys.map((x) => {
      if (x.id !== k.id) return x;
      const n: Record<string, unknown> = { ...x };
      for (const [f, val] of Object.entries(k)) { if (val === null) delete n[f]; else if (val !== undefined) n[f] = val; }
      return n as KeyT;
    });
  }
  return { ...param, keys };
}

/** Ключ в момент t со значением, которое там сейчас даёт кривая ключей (без поведений и выражения). */
export function addKeyCommand(doc: ProjectDoc, path: string, t: number): Cmd | null {
  const ref = paramRef(doc, path);
  if (!ref?.spec) return null;
  const param: ParamT = ref.param ?? { value: ref.spec.default, keys: [], behaviors: [], expr: null };
  const v = evaluateParam(evalContext(doc), { ...param, behaviors: [], expr: null }, t, path);
  const existing = param.keys.find((key) => Math.abs(resolveTime(timeContext(doc), key.time) - t) < 0.00005);
  return { type: 'set_key', target: path, key: { ...(existing ? { id: existing.id } : {}), time: existing?.time ?? { s: r4(Math.max(0, t)) }, v } };
}

/** Пресет кривой на выделенные ключи: ручки отрезка убираются (in у следующего ключа тоже). */
export function easeCommands(doc: ProjectDoc, refs: KeyRef[], ease: KeyT['ease']): Cmd[] {
  if (ease === 'bezier') return bezierCommands(doc, refs);
  const changes = new Map<string, { path: string; key: KeyT; patch: Record<string, unknown> }>();
  const update = (path: string, key: KeyT, patch: Record<string, unknown>) => {
    const id = `${path}|${key.id}`;
    changes.set(id, { path, key, patch: { ...changes.get(id)?.patch, ...patch } });
  };
  for (const f of findKeys(doc, refs)) {
    update(f.path, f.key, { ease, out: null });
    const next = f.sorted[f.index + 1];
    if (next?.key.in) update(f.path, next.key, { in: null });
  }
  return [...changes.values()].map(({ path, key, patch }) => ({ type: 'set_key', target: path, key: { id: key.id, time: key.time, v: key.v, ...patch } }));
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

/** Границы, в которых ключ виден на графике: шот, которому принадлежит параметр. Ключи за краем скрыты подрезкой, но целы. */
export function keySpan(doc: ProjectDoc, path: string): readonly [number, number] | null {
  const shot = paramRef(doc, path)?.shot;
  if (!shot) return null;
  const tc = timeContext(doc);
  return [resolveTime(tc, shot.start), resolveTime(tc, shot.end)];
}
/** Ключ виден: внутри шота своего параметра (границы включены). */
export function keyVisible(doc: ProjectDoc, f: Pick<FoundKey, 'path' | 't'>): boolean {
  const span = keySpan(doc, f.path);
  return !span || (f.t >= span[0] - 1e-6 && f.t <= span[1] + 1e-6);
}

/**
 * Точная правка одного ключа из всплывающего редактора: значение целиком (число, вектор, цвет) и время — одной командой,
 * то есть одним Undo. Привязка времени (доля, метка) сохраняется; ручки и режим ключа не трогаются.
 */
export function editOneKey(doc: ProjectDoc, ref: KeyRef, edit: { v?: ValueT; time?: number }): { cmds: Cmd[] } | { error: string } {
  const f = findKeys(doc, [ref])[0], spec = paramRef(doc, ref.path)?.spec;
  if (!f || !spec) return { error: 'Ключа больше нет' };
  const v = edit.v ?? f.key.v;
  const bad = checkValue(spec, v);
  if (bad) return { error: bad };
  const t = edit.time ?? f.t, moved = Math.abs(t - f.t) > 1e-6;
  if (moved) {
    const span = keySpan(doc, ref.path);
    if (t < 0 || (span && !(t >= span[0] - 1e-6 && t <= span[1] + 1e-6))) return { error: 'Время за краем клипа' };
    if (f.sorted.some((k) => k.key.id !== ref.id && Math.abs(k.t - t) < 0.00005)) return { error: 'В этот момент уже есть ключ' };
  }
  if (!moved && JSON.stringify(v) === JSON.stringify(f.key.v)) return { cmds: [] };
  return { cmds: [{ type: 'set_key', target: ref.path, key: { id: ref.id, time: moved ? retime(doc, f.key.time, t) : f.key.time, v } }] };
}

export function deleteKeysCommands(doc: ProjectDoc, refs: KeyRef[]): Cmd[] {
  return findKeys(doc, refs).map((f) => ({ type: 'delete_key', target: f.path, key: f.key.id }));
}

/* ───────────── Буфер обмена ───────────── */

export interface KeyClip { items: { path: string; type: string; dt: number; key: Omit<KeyT, 'id' | 'time'> }[] }

export function copyKeys(doc: ProjectDoc, refs: KeyRef[]): KeyClip | null {
  const found = findKeys(doc, refs);
  if (!found.length) return null;
  const t0 = Math.min(...found.map((f) => f.t));
  return { items: found.flatMap(({ path, key, t }) => {
    const type = paramRef(doc, path)?.spec?.type;
    if (!type) return [];
    const { id: _id, time: _time, ...rest } = key;
    return [{ path, type, dt: t - t0, key: rest }];
  }) };
}

/** Paste at the playhead, matching relative paths on explicitly selected owners. */
export function pasteCommands(doc: ProjectDoc, clip: KeyClip, at: number, targets: string[] | { shot: string; layer: string } = [], explicitPath?: string): Cmd[] {
  const owners = Array.isArray(targets) ? targets : [`shots/${targets.shot}/layers/${targets.layer}`];
  const sourceOwner = (path: string) => path.slice(0, path.lastIndexOf('/params/'));
  const sources = new Set(clip.items.map((item) => sourceOwner(item.path)));
  if (explicitPath && new Set(clip.items.map((item) => item.path)).size !== 1) return [];
  const tc = timeContext(doc);
  return clip.items.flatMap((item) => {
    const paths = explicitPath ? [explicitPath] : owners.length && sources.size === 1
      // выделен тот же объект или тот, внутри которого лежит источник (клип со слоем, слой с эффектом), — ключи идут туда, откуда взяты
      ? [...new Set(owners.map((target) => (sourceOwner(item.path) === target || item.path.startsWith(`${target}/`) ? item.path : `${target}/params/${item.path.split('/').at(-1)}`)))] : [item.path];
    return paths.flatMap((path) => {
      const dest = paramRef(doc, path);
      if (dest?.spec?.type !== item.type || !isAnimatable(dest.spec) || checkValue(dest.spec, item.key.v)) return [];
      const t = r4(at + item.dt);
      const existing = dest.param?.keys.find((k) => Math.abs(resolveTime(tc, k.time) - t) < 0.00005);
      return [{
        type: 'set_key', target: path,
        key: { in: null, out: null, broken: null, sIn: null, sOut: null, ...item.key, id: existing?.id, time: existing?.time ?? { s: t } },
      }];
    });
  });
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
export const PRESETS: KeyT['ease'][] = ['bezier', 'ease', 'ease-in', 'ease-out', 'linear', 'anticipate', 'overshoot', 'hold'];
export { PRESET_HANDLES };

export const KEY_OPERATIONS = [
  { id: 'shift', label: 'Сдвинуть ключи, с', step: 0.1, initial: 0.5 },
  { id: 'scale', label: 'Растянуть ключи, ×', step: 0.1, initial: 2 },
  { id: 'reverse', label: 'Реверс ключей' },
  { id: 'invert', label: 'Инвертировать значения' },
  { id: 'repeat', label: 'Цикл ключей, ×', step: 1, initial: 4 },
  { id: 'duplicate', label: 'Дублировать ключи' },
  { id: 'smooth', label: 'Сгладить ключи' },
] as const;
export type KeyOperation = (typeof KEY_OPERATIONS)[number]['id'];

export function keyOperationCommands(doc: ProjectDoc, refs: KeyRef[], operation: KeyOperation, amount: number): Cmd[] {
  const keys = findKeys(doc, refs);
  if (!keys.length || !Number.isFinite(amount)) return [];
  const times = keys.map((f) => f.t);
  if (operation === 'shift') return amount === 0 ? [] : moveKeysCommands(doc, refs, shiftBy(amount));
  if (operation === 'scale') return amount > 0 && amount !== 1 ? moveKeysCommands(doc, refs, scaleAround(Math.min(...times), amount)) : [];
  if (operation === 'smooth') return easeCommands(doc, refs, 'ease');
  if (operation === 'repeat' || operation === 'duplicate') {
    const copies = operation === 'duplicate' ? 2 : amount;
    if (!Number.isInteger(copies) || copies < 2 || copies > 100) return [];
    const offsets = repeatOffsets(times, copies, 1 / doc.comp.fps);
    return offsets.flatMap((dt) => keys.map(({ path, key: { id: _id, ...key }, t }) => ({
      type: 'set_key', target: path, key: { ...key, time: retime(doc, key.time, t + dt) },
    })));
  }
  const byPath = new Map<string, FoundKey[]>();
  for (const f of keys) {
    const group = byPath.get(f.path);
    if (group) group.push(f);
    else byPath.set(f.path, [f]);
  }
  if (operation === 'invert') return [...byPath.values()].flatMap((group) => {
    const values = invertKeyValues(group.map((f) => f.key.v));
    return group.map(({ path, key }, i) => ({
      type: 'set_key', target: path,
      key: { ...key, v: values[i], sIn: key.sIn?.map((v) => -v) ?? null, sOut: key.sOut?.map((v) => -v) ?? null },
    }));
  });
  const sum = Math.min(...times) + Math.max(...times);
  return [...byPath.values()].flatMap((group) => {
    group.sort((a, b) => a.t - b.t);
    return group.map(({ path, key, t }, i) => ({
      type: 'set_key', target: path,
      key: { ...key, ...reverseKeyFields(key, group[i - 1]?.key), time: retime(doc, key.time, sum - t) },
    }));
  });
}
