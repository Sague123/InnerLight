/**
 * Строки таймлайна: клип или слой → «Основные» / «Время» / «Эффекты» → эффект → параметры. Чистая логика без DOM.
 * Одно и то же дерево рисуют «Монтаж» и «Сцена» (и открытая композиция). В документ ничего не пишет.
 */
import { getSpec, isAnimatable, stackKind, type NodeKind, type ParamSpec } from '../../core/registry.js';
import type { InstanceT, LayerT, ParamT, ShotT } from '../../core/schema.js';
import { MAIN_COLOR, TIME_COLOR, fxColor } from './fx-colors.js';

export type GroupId = 'main' | 'time' | 'effects' | 'stack';
export interface TreeParam {
  path: string; name: string; label: string; spec: ParamSpec; param: ParamT | undefined; color: string;
  /** Есть ключи. */
  keyed: boolean;
  /** Меняется во времени: ключи, поведения или выражение. */
  animated: boolean;
}
/** Ключи внутри свёрнутой строки: рисуются на ней мелкими точками. */
export type KeySum = { param: ParamT; color: string }[];
interface RowBase { id: string; depth: number; h: number; label: string; color: string }
export type TreeRow = RowBase & (
  | { kind: 'layer'; open: boolean; layer: LayerT; path: string; sum: KeySum }
  | { kind: 'group'; open: boolean; sum: KeySum; group: GroupId; /** Куда добавлять эффект: стек слоя или пост шота. */ target: string; /** Чей режим времени переключает группа «Время». */ timeOwner?: string; mode?: 'speed' | 'remap' }
  | { kind: 'effect'; open: boolean; sum: KeySum; item: InstanceT; path: string; target: string }
  | { kind: 'param'; path: string; name: string; spec: ParamSpec; param: ParamT | undefined; /** Подпись вместе с эффектом. */ full: string }
  | { kind: 'hint' });

export interface TreeOptions {
  /** false — режим «Ключи»: только то, что меняется во времени. */
  all: boolean;
  /** Свёрнутые группы, эффекты и слои — по id строки. Чего тут нет, то раскрыто. */
  closed: ReadonlySet<string>;
  /** Параметры, которые показываются в любом режиме (открытый в графике). */
  keep?: ReadonlySet<string>;
}

export const ROW_H = 22;
const GROUP_LABEL: Record<GroupId, string> = { main: 'Основные', time: 'Время', effects: 'Эффекты', stack: 'Модули' };
const SHOWN = new Set(['number', 'vec2', 'vec3', 'color']);

const paramsOf = (base: string, kind: NodeKind, type: string, params: Record<string, ParamT>, color: string): TreeParam[] =>
  Object.entries(getSpec(kind, type)?.params ?? {}).flatMap(([name, spec]) => {
    if (!isAnimatable(spec) || !SHOWN.has(spec.type)) return [];
    const param = params[name];
    return [{ path: `${base}/params/${name}`, name, label: spec.label, spec, param, color, keyed: !!param?.keys.length, animated: !!(param?.keys.length || param?.behaviors.length || param?.expr) }];
  });

/** Объект со своими параметрами: шот или слой. */
interface Owner { base: string; kind: 'shot' | 'layer'; type: string; name: string; params: Record<string, ParamT>; stack: InstanceT[]; stackPath: string }
const shotOwner = (base: string, s: ShotT): Owner => ({ base, kind: 'shot', type: 'shot', name: s.name, params: s.params, stack: s.post, stackPath: `${base}/post` });
const layerOwner = (base: string, l: LayerT): Owner => ({ base, kind: 'layer', type: l.type, name: l.name, params: l.params, stack: l.stack, stackPath: `${base}/stack` });

const hasTime = (o: Owner) => !!getSpec(o.kind, o.type)?.params.timeMode;
const modeOf = (o: Owner): 'speed' | 'remap' => (o.params.timeMode?.value === 'remap' ? 'remap' : 'speed');
const isTime = (o: Owner, name: string) => hasTime(o) && (name === 'speed' || name === 'remap');
/** Параметры самого объекта; из скорости и Time Remap — только действующий. */
const ownParams = (o: Owner): TreeParam[] => paramsOf(o.base, o.kind, o.type, o.params, MAIN_COLOR).flatMap((p) => {
  if (!isTime(o, p.name)) return [p];
  return p.name === modeOf(o) ? [{ ...p, color: TIME_COLOR, label: p.name === 'remap' ? 'Time Remap' : p.label }] : [];
});
/** Чем элемент стека приходится объекту: пост шота — всегда эффект, у слоя — общее правило реестра (2D-тексту и 3D-тексту подходят разные аниматоры). */
const kindOfItem = (o: Owner, it: InstanceT): NodeKind | undefined => (o.kind === 'shot' ? 'effect' : stackKind(o.type, it.type) ?? undefined);

const sumOf = (params: TreeParam[]): KeySum => params.flatMap((p) => (p.param?.keys.length ? [{ param: p.param, color: p.color }] : []));

/** Строки групп для объектов owners: у клипа с одним слоем слой и шот — одна группа «Основные» и один список эффектов. */
function groupRows(id: string, owners: Owner[], depth: number, o: TreeOptions): TreeRow[] {
  const rows: TreeRow[] = [];
  const show = (p: TreeParam) => o.all || p.animated || !!o.keep?.has(p.path);
  const paramRow = (p: TreeParam, d: number, full: string, label = p.label): TreeRow => ({ kind: 'param', id: p.path, depth: d, h: ROW_H, label, full, color: p.color, path: p.path, name: p.name, spec: p.spec, param: p.param });
  const group = (g: GroupId, color: string, label: string, sum: KeySum, extra: Partial<Extract<TreeRow, { kind: 'group' }>>, body: () => TreeRow[]) => {
    const key = `${id}#${g}`, open = !o.closed.has(key);
    rows.push({ kind: 'group', id: key, group: g, depth, h: ROW_H, label, color, open, sum, target: owners.at(-1)!.base, ...extra });
    if (open) rows.push(...body());
  };
  const own = owners.map((w) => ({ w, params: ownParams(w).filter(show) }));
  for (const g of ['main', 'time'] as const) {
    const parts = own.map(({ w, params }) => ({ w, params: params.filter((p) => isTime(w, p.name) === (g === 'time')) })).filter((x) => x.params.length);
    if (g === 'main') parts.reverse(); // сначала положение и масштаб слоя, потом общие параметры клипа
    if (!parts.length) continue;
    // одинаковые подписи у шота и его слоя различаем именем слоя
    const seen = new Set<string>();
    const body = () => parts.flatMap(({ w, params }) => params.map((p) => {
      const label = seen.has(p.label) ? `${p.label} · ${w.name}` : p.label;
      seen.add(p.label);
      return paramRow(p, depth + 1, label, label);
    }));
    const timeOwner = parts[0]!.w;
    group(g, g === 'time' ? TIME_COLOR : MAIN_COLOR, GROUP_LABEL[g], sumOf(parts.flatMap((x) => x.params)), g === 'time' ? { timeOwner: timeOwner.base, mode: modeOf(timeOwner) } : {}, body);
  }
  const items = [...owners].reverse().flatMap((w) => w.stack.map((it) => ({ w, it, kind: kindOfItem(w, it) }))).filter((x): x is typeof x & { kind: NodeKind } => !!x.kind);
  for (const g of ['stack', 'effects'] as const) {
    const parts = items.filter((x) => (x.kind === 'effect') === (g === 'effects')).map((x) => ({ ...x, params: paramsOf(`${x.w.stackPath}/${x.it.id}`, x.kind, x.it.type, x.it.params, fxColor(x.it.type)).filter(show) }))
      .filter((x) => x.params.length || o.all);
    if (!parts.length) continue;
    const label = g === 'stack' && parts.every((x) => x.kind === 'animator') ? 'Аниматоры' : g === 'stack' && parts.every((x) => x.kind === 'material') ? 'Материал' : GROUP_LABEL[g];
    const names = new Map<string, number>();
    group(g, '', label, sumOf(parts.flatMap((x) => x.params)), {}, () => parts.flatMap(({ w, it, kind, params }): TreeRow[] => {
      const base = getSpec(kind, it.type)?.label ?? it.type, n = (names.get(base) ?? 0) + 1;
      names.set(base, n);
      const name = n > 1 ? `${base} ${n}` : base, path = `${w.stackPath}/${it.id}`, open = !o.closed.has(path);
      return [
        { kind: 'effect', id: path, path, depth: depth + 1, h: ROW_H, label: name, color: fxColor(it.type), open, sum: sumOf(params), item: it, target: w.base },
        ...(open ? params.map((p) => paramRow(p, depth + 2, `${name} · ${p.label}`)) : []),
      ];
    }));
  }
  return rows;
}

const hint = (id: string, depth: number, o: TreeOptions): TreeRow => ({ kind: 'hint', id: `${id}:hint`, depth, h: ROW_H, color: '', label: o.all ? 'Нет параметров для анимации' : 'Нет анимации' });

/** Строки под слоем в «Сцене» и в открытой композиции. */
export function layerTree(base: string, layer: LayerT, depth: number, o: TreeOptions): TreeRow[] {
  const rows = groupRows(base, [layerOwner(base, layer)], depth, o);
  return rows.length ? rows : [hint(base, depth, o)];
}

/** Строки под клипом в «Монтаже». Один слой внутри — сливается с клипом, несколько — у каждого своя раскрываемая строка. */
export function clipTree(shot: ShotT, depth: number, o: TreeOptions): TreeRow[] {
  const base = `shots/${shot.id}`, at = (l: LayerT) => `${base}/layers/${l.id}`;
  const own = shotOwner(base, shot);
  if (shot.layers.length === 1) {
    const l = shot.layers[0]!, rows = groupRows(base, [own, layerOwner(at(l), l)], depth, o);
    return rows.length ? rows : [hint(base, depth, o)];
  }
  const rows = groupRows(base, [own], depth, o);
  for (const l of shot.layers) {
    const inner = groupRows(at(l), [layerOwner(at(l), l)], depth + 1, o);
    if (!inner.length) continue;
    const open = !o.closed.has(at(l));
    rows.push({ kind: 'layer', id: at(l), path: at(l), depth, h: ROW_H, label: l.name, color: '', open, layer: l, sum: sumOf(layerParams(at(l), l)) }, ...(open ? inner : []));
  }
  return rows.length ? rows : [hint(base, depth, o)];
}

export interface FlatParam extends TreeParam { /** Слой или эффект, которому принадлежит параметр. */ owner?: string; timeOwner?: string }
const flat = (o: Owner, name?: string): FlatParam[] => [
  ...ownParams(o).map((p) => ({ ...p, ...(name ? { owner: name } : {}), ...(isTime(o, p.name) ? { timeOwner: o.base } : {}) })),
  ...o.stack.flatMap((it) => {
    const kind = kindOfItem(o, it);
    if (!kind) return [];
    const label = getSpec(kind, it.type)?.label ?? it.type;
    return paramsOf(`${o.stackPath}/${it.id}`, kind, it.type, it.params, fxColor(it.type)).map((p) => ({ ...p, owner: name ? `${name} · ${label}` : label }));
  }),
];
/** Все анимируемые параметры слоя одним списком. */
export const layerParams = (base: string, l: LayerT): FlatParam[] => flat(layerOwner(base, l), l.name);
/** Все анимируемые параметры клипа одним списком: шот, его пост, слои и их стеки. */
export const clipParams = (shot: ShotT): FlatParam[] => [...flat(shotOwner(`shots/${shot.id}`, shot)), ...shot.layers.flatMap((l) => layerParams(`shots/${shot.id}/layers/${l.id}`, l))];
