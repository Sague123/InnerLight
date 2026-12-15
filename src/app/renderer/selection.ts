/**
 * Выделение — одно множество с активным элементом. В нём могут лежать вместе слои, клипы, метки, дорожки и ключи.
 * Здесь только чистая логика (без React и модели): клик с Ctrl/Shift, «выделить всё», инверсия — её читают и тесты.
 */
import type { KeyRef } from './keys-edit.js';

/** Объект проекта, который можно выделить. */
export type ObjectRef =
  | { kind: 'shot'; id: string }
  | { kind: 'layer'; shot: string; id: string }
  | { kind: 'audio'; id: string }
  | { kind: 'audioTrack'; id: string }
  | { kind: 'videoTrack'; id: string }
  | { kind: 'marker'; id: string };

/** Ключ анимации в выделении. */
export type KeyItem = { kind: 'key' } & KeyRef;
export type Ref = ObjectRef | KeyItem;

export interface SelectionSet {
  items: Ref[];
  /** Основной объект: его показывает инспектор, к нему относятся «шот под курсором» и подобное. Ключи активными не бывают. */
  active: ObjectRef | null;
  /** От какого объекта тянется диапазон (Shift-клик). */
  anchor: ObjectRef | null;
}
export const EMPTY: SelectionSet = { items: [], active: null, anchor: null };

/** Как клик меняет выделение: обычный — заменяет, Ctrl/Cmd — добавляет или убирает, Shift — диапазон от якоря. */
export type PickMode = 'replace' | 'toggle' | 'range';

export const refKey = (r: Ref): string =>
  r.kind === 'layer' ? `layer:${r.shot}/${r.id}` : r.kind === 'key' ? `key:${r.path}#${r.id}` : `${r.kind}:${r.id}`;
export const sameRef = (a: Ref | null | undefined, b: Ref | null | undefined): boolean => !!a && !!b && refKey(a) === refKey(b);
export const isKey = (r: Ref): r is KeyItem => r.kind === 'key';
export const isObject = (r: Ref): r is ObjectRef => r.kind !== 'key';

export const objectsOf = (s: SelectionSet): ObjectRef[] => s.items.filter(isObject);
export const keysOf = (s: SelectionSet): KeyRef[] => s.items.filter(isKey).map(({ path, id }) => ({ path, id }));
export const has = (s: SelectionSet, r: Ref): boolean => s.items.some((x) => sameRef(x, r));

/** Выделение одного объекта: заменяет объекты, ключи остаются (так было и раньше — слой выделили, ключи не сбросились). */
export function selectOne(s: SelectionSet, r: ObjectRef | null): SelectionSet {
  return { items: [...(r ? [r] : []), ...s.items.filter(isKey)], active: r, anchor: r };
}

/** Заменить ключи выделения, объекты не трогать. */
export function setKeys(s: SelectionSet, keys: KeyRef[]): SelectionSet {
  return { ...s, items: [...s.items.filter(isObject), ...keys.map((k) => ({ kind: 'key' as const, ...k }))] };
}

/**
 * Клик по объекту. order — те же объекты в том порядке, в каком их видно в панели, где кликнули: по нему считается диапазон.
 * Диапазон без якоря (или с якорем из другой панели) — просто выделение одного.
 */
export function pick(s: SelectionSet, r: ObjectRef, mode: PickMode, order: readonly ObjectRef[]): SelectionSet {
  if (mode === 'replace') return selectOne(s, r);
  if (mode === 'toggle') {
    if (has(s, r)) {
      const items = s.items.filter((x) => !sameRef(x, r));
      const objects = items.filter(isObject);
      const active = sameRef(s.active, r) ? objects.at(-1) ?? null : s.active;
      return { items, active, anchor: active };
    }
    return { items: [...s.items, r], active: r, anchor: r };
  }
  const from = s.anchor ? order.findIndex((x) => sameRef(x, s.anchor)) : -1, to = order.findIndex((x) => sameRef(x, r));
  if (from < 0 || to < 0) return selectOne(s, r);
  const [a, b] = from <= to ? [from, to] : [to, from];
  // якорь остаётся прежним: повторный Shift-клик меняет границу диапазона, а не его начало
  return { items: [...order.slice(a, b + 1), ...s.items.filter(isKey)], active: r, anchor: s.anchor };
}

/** Выделить всё из order (объекты панели). Активным становится первый, если активного не было. */
export function selectAll(s: SelectionSet, order: readonly ObjectRef[]): SelectionSet {
  if (!order.length) return s;
  const active = s.active && order.some((x) => sameRef(x, s.active)) ? s.active : order[0]!;
  return { items: [...order, ...s.items.filter(isKey)], active, anchor: s.anchor ?? active };
}

/** Инвертировать: выделено то, что не было выделено среди order. */
export function invert(s: SelectionSet, order: readonly ObjectRef[]): SelectionSet {
  const items = order.filter((x) => !has(s, x));
  const active = items.at(-1) ?? null;
  return { items: [...items, ...s.items.filter(isKey)], active, anchor: active };
}

/** Снять всё. */
export const clear = (): SelectionSet => EMPTY;

/** Убрать из выделения то, чего больше нет в проекте (удалили, отменили). */
export function prune(s: SelectionSet, alive: (r: Ref) => boolean): SelectionSet {
  const items = s.items.filter(alive);
  if (items.length === s.items.length) return s;
  const active = s.active && items.some((x) => sameRef(x, s.active)) ? s.active : items.filter(isObject).at(-1) ?? null;
  const anchor = s.anchor && items.some((x) => sameRef(x, s.anchor)) ? s.anchor : active;
  return { items, active, anchor };
}
