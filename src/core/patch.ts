/**
 * Патчи — единственный способ менять документ. Каждая команда компилируется в патчи,
 * а обратные патчи считаются здесь автоматически: undo не нужно писать руками.
 *
 * Путь — массив сегментов. В массиве объектов сегмент сначала ищется как `id` элемента,
 * затем как числовой индекс (для векторов вроде [x, y, z]).
 */
export type Seg = string;
export type Path = readonly Seg[];

export type Patch =
  | { op: 'set'; path: Path; value: unknown }
  | { op: 'unset'; path: Path }
  | { op: 'insert'; path: Path; index: number; value: unknown }
  | { op: 'remove'; path: Path; index: number };

export class PatchError extends Error {
  constructor(message: string, readonly path: Path) {
    super(`${message}: ${path.join('/')}`);
    this.name = 'PatchError';
  }
}

const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const clone = <T>(v: T): T => (v === undefined ? v : structuredClone(v));

function step(node: unknown, seg: Seg): unknown {
  if (Array.isArray(node)) {
    const byId = node.find((x) => isObj(x) && x.id === seg);
    if (byId !== undefined) return byId;
    if (/^\d+$/.test(seg)) return node[Number(seg)];
    return undefined;
  }
  if (isObj(node) && Object.prototype.hasOwnProperty.call(node, seg)) return node[seg];
  return undefined;
}

export function getAt(root: unknown, path: Path): unknown {
  let node = root;
  for (const seg of path) {
    node = step(node, seg);
    if (node === undefined) return undefined;
  }
  return node;
}

function checkPath(path: Path) {
  for (const seg of path) if (FORBIDDEN.has(seg)) throw new PatchError('запрещённый сегмент пути', path);
}

function locate(root: unknown, path: Path): { parent: unknown; key: string | number } {
  if (path.length === 0) throw new PatchError('пустой путь', path);
  const parent = getAt(root, path.slice(0, -1));
  const last = path[path.length - 1]!;
  if (Array.isArray(parent)) {
    let idx = parent.findIndex((x) => isObj(x) && x.id === last);
    if (idx < 0 && /^\d+$/.test(last)) idx = Number(last);
    if (idx < 0 || idx >= parent.length) throw new PatchError('нет элемента массива', path);
    return { parent, key: idx };
  }
  if (!isObj(parent)) throw new PatchError('нет родителя', path);
  return { parent, key: last };
}

/** Применяет патч к `root` (мутирует) и возвращает обратный патч. */
export function applyPatch(root: unknown, p: Patch): Patch {
  checkPath(p.path);
  switch (p.op) {
    case 'set': {
      const { parent, key } = locate(root, p.path);
      if (Array.isArray(parent)) {
        const old = parent[key as number];
        parent[key as number] = clone(p.value);
        return { op: 'set', path: p.path, value: old };
      }
      const o = parent as Obj;
      const had = Object.prototype.hasOwnProperty.call(o, key);
      const old = o[key as string];
      o[key as string] = clone(p.value);
      return had ? { op: 'set', path: p.path, value: old } : { op: 'unset', path: p.path };
    }
    case 'unset': {
      const { parent, key } = locate(root, p.path);
      if (Array.isArray(parent)) throw new PatchError('unset в массиве — используй remove', p.path);
      const o = parent as Obj;
      if (!Object.prototype.hasOwnProperty.call(o, key)) throw new PatchError('нечего удалять', p.path);
      const old = o[key as string];
      delete o[key as string];
      return { op: 'set', path: p.path, value: old };
    }
    case 'insert': {
      const arr = getAt(root, p.path);
      if (!Array.isArray(arr)) throw new PatchError('insert не в массив', p.path);
      if (!Number.isInteger(p.index) || p.index < 0 || p.index > arr.length)
        throw new PatchError(`индекс ${p.index} вне массива`, p.path);
      arr.splice(p.index, 0, clone(p.value));
      return { op: 'remove', path: p.path, index: p.index };
    }
    case 'remove': {
      const arr = getAt(root, p.path);
      if (!Array.isArray(arr)) throw new PatchError('remove не из массива', p.path);
      if (!Number.isInteger(p.index) || p.index < 0 || p.index >= arr.length)
        throw new PatchError(`индекс ${p.index} вне массива`, p.path);
      const [old] = arr.splice(p.index, 1);
      return { op: 'insert', path: p.path, index: p.index, value: old };
    }
  }
}

/**
 * Применяет список патчей. Возвращает обратные патчи в порядке отката.
 * Если патч падает, уже применённые откатываются и ошибка пробрасывается.
 */
export function applyPatches(root: unknown, patches: readonly Patch[]): Patch[] {
  const inverse: Patch[] = [];
  try {
    for (const p of patches) inverse.unshift(applyPatch(root, p));
  } catch (e) {
    for (const inv of inverse) applyPatch(root, inv);
    throw e;
  }
  return inverse;
}

export const pathKey = (path: Path) => path.join('/');

/** Пересекаются ли два пути (равны или один — префикс другого). */
export function overlaps(a: string, b: string): boolean {
  return a === b || a.startsWith(b + '/') || b.startsWith(a + '/');
}
