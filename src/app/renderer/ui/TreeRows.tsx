/**
 * Строки ключей таймлайна: слева — иерархия (группа → эффект → параметр) со значением в плейхеде, справа — ромбы.
 * Одни и те же для «Монтажа», «Сцены» и открытой композиции; что показать, решает key-tree.
 */
import { useEffect, useState, type RefObject } from 'react';
import { evalContext, evaluateParam } from '../../../core/evaluate.js';
import type { ParamSpec } from '../../../core/registry.js';
import type { KeyT, LayerT, ParamT, ValueT } from '../../../core/schema.js';
import { resolveTime, timeContext } from '../../../core/time.js';
import { fmt, fromShown, shownStep, toShown, unitOf } from '../inspector-math.js';
import type { KeyRef } from '../keys-edit.js';
import type { TreeRow } from '../key-tree.js';
import type { AppModel } from '../model.js';
import { useHostWindow } from './DockWindows.js';
import { Icon } from './Icons.js';
import { Icon as TypeIcon, iconKey, TYPE_COLOR } from './type-icons.js';
import { addKeyAt, EASE_LABEL, kid, setKeys, snapKey, startKeyDrag, useKeyPending, type Box } from './key-gestures.js';
import type { KeyEdit } from './KeyPopover.js';
import { Diamond, NumField } from './ParamRows.js';

/** Строка на своём месте: верх в содержимом таймлайна и отрезок времени, в котором её ключи видны. */
export interface PlacedRow { row: TreeRow; top: number; from: number; to: number; /** Ключи за краем отрезка скрыты («Монтаж»); в «Сцене» видны и они. */ strict: boolean; /** Имя клипа перед подписью ключа («Монтаж»). */ prefix: string; locked: boolean; origin: number }

const round = (x: number) => Math.round(x * 10000) / 10000;
const stop = (e: React.SyntheticEvent) => e.stopPropagation();
const TREE_PAD = 8, TREE_STEP = 12;
/** У строки без стрелки место стрелки остаётся пустым: подписи стоят по сетке уровней, параметр правее своей группы и эффекта. */
const LEAF_PAD = 18;

/** Ширина колонки имён: общая для таймлайнов и графика под ними; своя — если человек её тянул. */
export function useNamesWidth(model: AppModel): number {
  const w = useHostWindow().innerWidth;
  return model.namesW ?? (w < 1000 ? 168 : w < 1500 ? 252 : 300);
}
/** Колонка имён и ромбы прокручиваются вместе, с какой стороны ни крути: колесом над именами, фокусом с клавиатуры или самой прокруткой справа. */
export function useNamesScroll(names: RefObject<HTMLElement | null>, scroller: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const n = names.current, sc = scroller.current;
    if (!n || !sc) return;
    const right = () => { if (n.scrollTop !== sc.scrollTop) n.scrollTop = sc.scrollTop; };
    const left = () => { if (sc.scrollTop !== n.scrollTop) sc.scrollTop = n.scrollTop; right(); }; // запас снизу слева больше: дальше правой половины не уезжаем
    const wheel = (e: WheelEvent) => { if (e.ctrlKey || e.metaKey || !e.deltaY) return; e.preventDefault(); sc.scrollTop += e.deltaY * (e.deltaMode === 1 ? 16 : 1); };
    sc.addEventListener('scroll', right); n.addEventListener('scroll', left); n.addEventListener('wheel', wheel, { passive: false });
    return () => { sc.removeEventListener('scroll', right); n.removeEventListener('scroll', left); n.removeEventListener('wheel', wheel); };
  }, [names, scroller]);
}
export function NamesResize({ model, left, width }: { model: AppModel; left: number; width: number }) {
  return <div className="names-resize" role="separator" aria-orientation="vertical" aria-label="Ширина колонки имён" title="Потяни, чтобы изменить ширину колонки" style={{ left: left + width - 3 }}
    onPointerDown={(e) => {
      e.preventDefault();
      const node = e.currentTarget, x0 = e.clientX;
      node.setPointerCapture(e.pointerId);
      const to = (ev: PointerEvent) => Math.max(120, Math.min(420, Math.round(width + ev.clientX - x0)));
      const move = (ev: PointerEvent) => model.setNamesW(to(ev), false);
      const up = (ev: PointerEvent) => { node.removeEventListener('pointermove', move); if (ev.clientX !== x0) model.setNamesW(to(ev)); };
      node.addEventListener('pointermove', move);
      node.addEventListener('pointerup', up, { once: true });
    }} />;
}

/** «Ключи | Все» и кнопка графика — в шапке колонки имён. */
export function TreeTools({ model }: { model: AppModel }) {
  return <>
    <span className="seg" role="group" aria-label="Какие параметры показывать">
      <button aria-label="Строки таймлайна: ключи" aria-pressed={!model.treeAll} title="Только параметры с анимацией" onClick={() => model.setTreeAll(false)}>Ключи</button>
      <button aria-label="Строки таймлайна: все" aria-pressed={model.treeAll} title="Все параметры, которые можно анимировать" onClick={() => model.setTreeAll(true)}>Все</button>
    </span>
    <button className={`mini icon graph-toggle ${model.graphOpen ? 'on' : ''}`} aria-label="Graph Editor" aria-expanded={model.graphOpen} title="Graph Editor: раскрыть или свернуть · G" onClick={() => model.toggleGraph()}><Icon name="graph" /></button>
  </>;
}

/** Значение параметра в плейхеде. Число правится в поле и тянется мышью, оси и цвет — в окошке. */
function ValueCell({ model, path, spec, param, label, locked, origin, onEdit }: { model: AppModel; path: string; spec: ParamSpec; param: ParamT | undefined; label: string; locked: boolean; origin: number; onEdit: (e: KeyEdit) => void }) {
  const [, bump] = useState(0);
  const moving = !!(param?.keys.length || param?.behaviors.length || param?.expr);
  // при остановке строку перерисует сама модель; во время игры — не чаще десяти раз в секунду
  useEffect(() => { if (!moving) return; let last = 0; return model.onTick((t) => { if (model.playing && Math.abs(t - last) > 0.1) { last = t; bump((n) => n + 1); } }); }, [model, moving]);
  const v: ValueT = param ? (moving ? evaluateParam(evalContext(model.doc!), param, model.time, path) : param.value) : (spec.default as ValueT);
  if (spec.type === 'number') {
    if (locked) return <span className="tv ro mono">{fmt(toShown(spec, Number(v)))} {shortUnit(spec)}</span>;
    return <span className="tv num" title={`${label}: значение в плейхеде; тяни, чтобы изменить`}><NumField label={`Таймлайн: ${label}`} value={toShown(spec, Number(v))} step={shownStep(spec)} suffix={shortUnit(spec)}
      {...(spec.min !== undefined ? { min: toShown(spec, spec.min) } : {})} {...(spec.max !== undefined ? { max: toShown(spec, spec.max) } : {})}
      onCommit={(x) => model.commitParam(path, fromShown(spec, x), label)} onPreview={(x) => model.previewParam(path, fromShown(spec, x))} onEnd={() => model.endPreview()} /></span>;
  }
  const text = Array.isArray(v) ? (v as number[]).map((x) => fmt(toShown(spec, x))).join(', ') : String(v).toUpperCase();
  return <button className="tv mono" disabled={locked} aria-label={`Таймлайн: ${label}`} title={`${label}: ${text}`}
    onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); onEdit({ path, id: model.keyHere(path)?.id ?? null, anchor: r, origin }); }}>
    {spec.type === 'color' && <i className="swatch" style={{ background: String(v) }} />}<span>{text}</span>
  </button>;
}

/** В тесной ячейке — только сама единица: «px @1080» → «px». */
const shortUnit = (spec: ParamSpec) => unitOf(spec).split(' ')[0]!;
const isOpen = (r: TreeRow) => !('open' in r) || r.open;

/** Цвет типа слоя — тот же, что в списке слоёв и у значков во вьюпорте. */
export const layerColor = (l: LayerT) => TYPE_COLOR[l.type] ?? TYPE_COLOR.code!;
/** Значок типа и имя слоя: строка слоя выглядит одинаково в «Монтаже» и в «Сцене». */
export const LayerName = ({ layer, name }: { layer: LayerT; name: string }) => <>
  <span className="ltype" aria-hidden><TypeIcon name={iconKey(layer.type, layer.params.kind?.value)} size={13} /></span>
  <span className="lname">{name}</span>
</>;

/** Левая половина строки. */
export function TreeName({ model, placed, onEdit, selectOwner }: { model: AppModel; placed: PlacedRow; onEdit: (e: KeyEdit) => void; /** Выделить объект, которому принадлежит эффект. */ selectOwner: (path: string) => void }) {
  const { row, prefix, locked, origin } = placed;
  const clip = prefix.replace(/ · $/, '');
  const color = row.kind === 'layer' ? layerColor(row.layer) : row.color;
  const style = { height: row.h, paddingLeft: TREE_PAD + row.depth * TREE_STEP + ('open' in row ? 0 : LEAF_PAD), ...(color ? { '--c': color } : {}) } as React.CSSProperties;
  const [, , shotId, , layerId] = row.id.split('/');
  const sel = row.kind === 'layer' && model.isSelected({ kind: 'layer', shot: shotId!, id: layerId! });
  const fold = 'open' in row && <button className="tr-fold" aria-expanded={row.open} aria-label={`${row.open ? 'Свернуть' : 'Развернуть'} ${row.label}`} onClick={(e) => { stop(e); model.toggleRow('treeClosed', row.id); }}><Icon name={row.open ? 'down' : 'right'} size={12} /></button>;
  if (row.kind === 'hint') return <div className="tr hint" style={style} data-row={row.id}><span className="tr-l">{row.label}</span></div>;
  if (row.kind === 'group' || row.kind === 'layer') return (
    <div className={`tr t-${row.kind} ${sel ? 'sel' : ''}`} style={style} data-row={row.id}>
      {fold}<button className="tr-l" tabIndex={-1} onClick={() => model.toggleRow('treeClosed', row.id)} title={row.label}>{row.kind === 'layer' ? <LayerName layer={row.layer} name={row.label} /> : row.label}</button>
      {row.kind === 'group' && row.group === 'time' && <select aria-label={`Режим времени ${clip || row.label}`.trim()} value={row.mode} disabled={locked} onChange={(e) => {
        const next = e.target.value, from = `${row.timeOwner}/params/${row.mode}`, to = `${row.timeOwner}/params/${next}`;
        if (model.dispatch([{ type: 'set_time_mode', target: row.timeOwner, mode: next }], 'режим времени') && model.graphPaths.has(from)) model.swapCurve(from, to);
      }}><option value="speed">Скорость</option><option value="remap">Time Remap</option></select>}
      {row.kind === 'group' && row.group === 'effects' && !locked && <button className="tr-b" aria-label={`Эффект для ${clip || 'слоя'}`} title="Добавить эффект" onClick={() => { model.fxBrowser = { target: row.target, title: clip || row.label }; model.changed(); }}>+</button>}
    </div>
  );
  if (row.kind === 'effect') return (
    <div className={`tr t-effect ${row.item.enabled ? '' : 'off'} ${model.pickedFx === row.path ? 'picked' : ''}`} style={style} data-row={row.id}>
      {fold}<button className="tr-l" aria-pressed={model.pickedFx === row.path} title={`${row.label} — выбрать эффект`} onClick={() => { selectOwner(row.path); model.pickFx(row.path); }}
        onDoubleClick={() => model.toggleRow('treeClosed', row.id)}>{row.label}</button>
      <button className="sw" role="switch" aria-checked={row.item.enabled} aria-label={`Эффект ${row.label} на таймлайне`} title={row.item.enabled ? 'Выключить эффект' : 'Включить эффект'} disabled={locked}
        onClick={() => model.dispatch([{ type: 'set_stack', target: row.target, item: row.item.id, enabled: !row.item.enabled }], `${row.item.enabled ? 'выключить' : 'включить'} ${row.label.toLowerCase()}`)}><i /></button>
    </div>
  );
  const here = model.keyHere(row.path), keyed = !!row.param?.keys.length, inGraph = model.graphOpen && model.graphPaths.has(row.path);
  return (
    <div className={`tr t-param n-param ${model.graphPath === row.path ? 'graph' : ''} ${inGraph ? 'shown' : ''}`} style={style} data-row={row.id}
      title="Клик — кривая этого параметра, Ctrl/Shift — добавить к показанным, двойной клик — открыть график"
      onClick={(e) => { if (e.ctrlKey || e.metaKey || e.shiftKey) model.toggleGraphPath(row.path); else { model.showCurve(row.path); model.changed(); } }} onDoubleClick={() => model.openGraph(row.path)}>
      <span className="tr-l pname">{row.label}</span>
      <span className="tr-v" onClick={stop} onDoubleClick={stop}><ValueCell model={model} path={row.path} spec={row.spec} param={row.param} label={row.full} locked={locked} origin={origin} onEdit={onEdit} /></span>
      <button className="tr-k" disabled={locked} aria-label={`${here ? 'Убрать' : 'Поставить'} в плейхеде: ${row.full}`} title={here ? 'Убрать ключ в плейхеде' : 'Поставить ключ в плейхеде'} onDoubleClick={stop}
        onClick={(e) => { stop(e); model.dispatch([here ? { type: 'delete_key', target: row.path, key: here.id } : { type: 'set_key', target: row.path, key: { time: { s: round(model.time) }, v: model.paramValue(row.path) } }], 'ключ'); }}>
        <Diamond state={here ? 'here' : keyed ? 'keys' : 'none'} /></button>
    </div>
  );
}

const shapeOf = (k: KeyT) => (k.ease === 'hold' ? 'hold' : k.ease === 'linear' ? 'linear' : 'curve');
const EPS = 1e-6;
const within = (p: PlacedRow, t: number) => !p.strict || (t >= p.from - EPS && t <= p.to + EPS);

/** Ромбы строк. Ключи за краем клипа не рисуются (подрезка их прячет, но не удаляет). */
export function TreeKeys({ model, rows, zoom, clamp, onEdit, origin: o = 0 }: { model: AppModel; rows: PlacedRow[]; zoom: number; clamp: boolean; onEdit: (e: KeyEdit) => void; /** Время левого края оси, с. */ origin?: number }) {
  const doc = model.doc!, tc = timeContext(doc), pending = useKeyPending(model);
  const selected = new Set(model.selectedKeys.map((k) => kid(k.path, k.id)));
  const moved = new Map<string, number>();
  for (const c of pending ?? []) if (c.type === 'set_key') { const k = c.key as KeyT; if (k.time) moved.set(kid(c.target as string, k.id), resolveTime(tc, k.time)); }
  return <>{rows.map((p) => {
    const { row, top, from, to } = p, inside = (t: number) => within(p, t);
    if (row.kind === 'param') {
      const { param, path } = row;
      if (!param) return null;
      const bars = [...param.behaviors.filter((b) => b.enabled).map((b) => (b.type === 'trigger' ? `∿ ${String(b.params.source ?? 'beat')}` : `∿ ${b.type}`)), ...(param.expr ? [`ƒ ${param.expr}`] : [])].join('   ');
      return <div key={row.id} className="tk" style={{ '--c': row.color } as React.CSSProperties}>
        {bars && to > from && <span className={`tk-bar ${param.expr ? 'expr' : ''}`} style={{ left: (from - o) * zoom, width: (to - from) * zoom, top: top + 4, height: row.h - 8 }}>{bars}</span>}
        {param.keys.map((k) => {
          const id = kid(path, k.id), t = moved.get(id) ?? resolveTime(tc, k.time), on = selected.has(id);
          if (!inside(t)) return null;
          return <span key={k.id} role="button" tabIndex={-1} aria-label={`Ключ ${p.prefix}${row.full}`} aria-pressed={on} title={`${EASE_LABEL[k.ease]} · ${Array.isArray(k.v) ? k.v.join(', ') : String(k.v)} · двойной клик — править`}
            className={`kf ${on ? 'sel' : ''} ${shapeOf(k)}`} style={{ left: (t - o) * zoom, top: top + row.h / 2 }}
            onMouseDown={(e) => { if (e.button === 2) { e.stopPropagation(); return; } e.currentTarget.focus({ preventScroll: true }); startKeyDrag(model, e, path, k, { clamp }); }}
            onContextMenu={(e) => { if (!on) setKeys(model, [{ path, id: k.id }]); model.openMenu(e, 'key'); }}
            onDoubleClick={(e) => { e.stopPropagation(); model.seek(t); onEdit({ path, id: k.id, anchor: e.currentTarget.getBoundingClientRect(), origin: p.origin }); }} />;
        })}
      </div>;
    }
    if (isOpen(row) || !('sum' in row)) return null;
    // свёрнутая строка: где внутри есть ключи
    const seen = new Set<string>();
    // у свёрнутого слоя точки — цвета его типа, у группы и эффекта — цвета параметров
    return row.sum.flatMap(({ param, color: own }) => param.keys.flatMap((k) => {
      const color = row.kind === 'layer' ? layerColor(row.layer) : own, t = resolveTime(tc, k.time), id = `${Math.round(t * zoom)}|${color}`;
      if (!inside(t) || seen.has(id)) return [];
      seen.add(id);
      return [<span key={`${row.id}:${id}`} className="kdot" style={{ left: (t - o) * zoom, top: top + row.h / 2, background: color }} />];
    }));
  })}</>;
}

/** Ключи внутри рамки. */
export function keysInBox(model: AppModel, rows: PlacedRow[], b: Box, zoom: number, origin = 0): KeyRef[] {
  const tc = timeContext(model.doc!);
  return rows.flatMap((p) => {
    const { row, top } = p, cy = top + row.h / 2;
    if (row.kind !== 'param' || cy < b.y0 || cy > b.y1) return [];
    return (row.param?.keys ?? []).filter((k) => { const t = resolveTime(tc, k.time); return within(p, t) && (t - origin) * zoom >= b.x0 && (t - origin) * zoom <= b.x1; }).map((k) => ({ path: row.path, id: k.id }));
  });
}

/** Двойной клик по пустому месту строки — новый ключ этого параметра в этот момент. */
export function addKeyInRow(model: AppModel, rows: PlacedRow[], p: { px: number; py: number }, free: boolean, origin = 0) {
  const t0 = p.px / model.zoom + origin;
  const hit = rows.find((r) => r.row.kind === 'param' && p.py >= r.top && p.py < r.top + r.row.h && within(r, t0));
  if (hit?.row.kind !== 'param') return;
  const t = snapKey(model, hit.row.path, t0, free);
  model.endSnap();
  addKeyAt(model, hit.row.path, hit.strict ? Math.max(hit.from, Math.min(hit.to, t)) : t);
}

