import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { evalContext, evaluateParam } from '../../../core/evaluate.js';
import { resolveTime, timeContext } from '../../../core/time.js';
import { addKeyCommand, comps, dragHandleCommands, findKeys, handleGeoms, moveKeysCommands, shiftBy, type KeyRef } from '../keys-edit.js';
import type { AppModel } from '../model.js';
import { paramRef } from '../params.js';
import { valueRange } from '../timeline-math.js';
import { dragTarget, GRAB_RADIUS, niceTicks, pickPoint, tickLabel } from '../graph-math.js';
import { applyPending } from '../curve-preview.js';
import { axisStyle, pathColor } from '../fx-colors.js';
import { useKeyPending } from './key-gestures.js';
import { useKeyPopover } from './KeyPopover.js';

/** Graph in a shot segment. The timeline owns the time scale and row layout. */
export function InlineCurve({ model, path, label, start, end, height, locked = false, compact = false }: {
  model: AppModel; path: string; label: string; start: number; end: number; height: number; locked?: boolean; compact?: boolean;
}) {
  const doc = model.doc!;
  const ref = paramRef(doc, path);
  const canvas = useRef<HTMLCanvasElement>(null);
  const plot = useRef<HTMLDivElement>(null);
  const pending = useKeyPending(model), popover = useKeyPopover(model);
  const [dragRange, setDragRange] = useState<[number, number] | null>(null);
  const param = ref?.param ?? { value: ref?.spec?.default ?? 0, keys: [], behaviors: [], expr: null };
  const preview = applyPending(param, path, pending);
  const bare = { ...preview, behaviors: [], expr: null };
  const tc = timeContext(doc);
  const selected = model.selectedKeys;
  const isSelected = (id: string) => selected.some((k) => k.path === path && k.id === id);
  const keys = findKeys(doc, preview.keys.map((k) => ({ path, id: k.id })), { path, param: preview });
  const geoms = keys.filter((f) => isSelected(f.key.id)).flatMap((f) => comps(f.key.v).flatMap((_, ci) => handleGeoms(f, ci).map((g) => ({ g, ci }))));
  const ctx = evalContext(doc);
  const samples = Array.from({ length: 129 }, (_, i) => start + (end - start) * i / 128);
  const curve = samples.map((t) => comps(evaluateParam(ctx, bare, t, path)));
  const result = preview.expr || preview.behaviors.some((b) => b.enabled)
    ? samples.map((t) => comps(evaluateParam(ctx, preview, t, path))) : null;
  const range = dragRange ?? valueRange([...curve.flat(), ...(result?.flat() ?? []), ...keys.flatMap((k) => comps(k.key.v)), ...geoms.map(({ g }) => g.v)]);
  const [lo, hi] = range;
  const x = (t: number) => (t - start) / (end - start) * 100;
  const y = (v: number) => 8 + (hi - v) / (hi - lo) * (height - 16);
  const valueAt = (clientY: number) => hi - (clientY - plot.current!.getBoundingClientRect().top - 8) / (height - 16) * (hi - lo);
  // деления по вертикали: ремап — время исходника в секундах, скорость — проценты
  const unit = path.endsWith('/params/remap') ? ' с' : path.endsWith('/params/speed') ? '%' : '';
  const ticks = compact ? [] : niceTicks(lo, hi, Math.max(3, Math.floor((height - 16) / 22)));
  const tickStep = ticks.length > 1 ? ticks[1]! - ticks[0]! : undefined;
  const base = pathColor(doc, path), colors = comps(param.value).map((_, ci) => axisStyle(base, ci).color);
  useEffect(() => {
    const c = canvas.current;
    if (!c || compact) return;
    const g = c.getContext('2d')!;
    g.clearRect(0, 0, c.width, c.height);
    const cy = (v: number) => y(v) * c.height / height;
    const draw = (points: number[][], alpha: number) => {
      g.globalAlpha = alpha;
      for (const [i, color] of colors.entries()) {
        if (points[0]?.[i] === undefined) continue;
        g.strokeStyle = color;
        g.beginPath();
        points.forEach((p, j) => {
          const px = j * c.width / (points.length - 1);
          if (j === 0) g.moveTo(px, cy(p[i]!)); else g.lineTo(px, cy(p[i]!));
        });
        g.stroke();
      }
    };
    g.globalAlpha = 1;
    g.fillStyle = 'rgba(255,255,255,0.07)';
    for (const v of ticks) g.fillRect(0, Math.round(cy(v)), c.width, 1);
    draw(curve, 1);
    if (result) draw(result, 0.4);
    g.globalAlpha = 1;
    for (const { g: h, ci } of geoms) {
      g.strokeStyle = colors[ci]!;
      g.beginPath();
      g.moveTo(x(h.key.t) * c.width / 100, cy(comps(h.key.key.v)[ci]!));
      g.lineTo(x(h.t) * c.width / 100, cy(h.v));
      g.stroke();
    }
  });
  if (!ref?.spec) return null;

  const select = (refs: KeyRef[]) => { model.selectedKeys = refs; model.changed(); };
  const gesture = (e: PointerEvent<HTMLElement>, move: (event: globalThis.PointerEvent) => Record<string, unknown>[], reason: string) => {
    const node = e.currentTarget;
    const left = e.clientX, top = e.clientY;
    let last: Record<string, unknown>[] = [];
    setDragRange(range);
    node.setPointerCapture(e.pointerId);
    const onMove = (ev: globalThis.PointerEvent) => {
      if (Math.abs(ev.clientX - left) < 2 && Math.abs(ev.clientY - top) < 2 && !last.length) return;
      last = move(ev);
      model.setKeyPending(last);
      // кривая (pending) и превью во вьюпорте обновляются на ходу, в историю ничего не пишется
      if (last.length) model.previewCommands(last); else model.endPreview();
    };
    const finish = (event: Event) => {
      node.removeEventListener('pointermove', onMove);
      node.removeEventListener('pointerup', finish);
      node.removeEventListener('lostpointercapture', finish);
      model.setKeyPending(null);
      setDragRange(null);
      model.endSnap();
      if (event.type === 'pointerup' && last.length) { model.dragDoc = null; model.dispatch(last, reason); } else model.endPreview();
    };
    node.addEventListener('pointermove', onMove);
    node.addEventListener('pointerup', finish);
    node.addEventListener('lostpointercapture', finish);
  };

  /** Ключ под курсором: выделить (Shift/Ctrl — добавить), потом тянуть группу по времени (и по значению). */
  const beginKey = (e: PointerEvent<HTMLElement>, key: (typeof keys)[number]['key'], t: number, ci: number) => {
    e.stopPropagation();
    if (e.button !== 0 || locked) return;
    e.preventDefault();
    const me = { path, id: key.id };
    const add = e.ctrlKey || e.metaKey || e.shiftKey;
    const keep = selected.filter((k) => k.path !== path || k.id !== key.id);
    if (add && isSelected(key.id)) { select(keep); return; }
    const refs = add || isSelected(key.id) ? [...keep, me] : [me];
    select(refs);
    const local = refs.filter((k) => k.path === path);
    const times = findKeys(doc, local).map((k) => k.t);
    const left = e.clientX, top = e.clientY;
    gesture(e, (ev) => {
      const snapped = model.snapAt(t + (ev.clientX - left) / model.zoom, {
        free: ev.shiftKey, division: 4, keys: ref.shot.id, offsets: times.map((time) => time - t),
        exclude: { keys: new Set(local.map((k) => `${k.path}#${k.id}`)) },
      });
      const dt = Math.max(Math.min(0, start - Math.min(...times)), Math.min(Math.max(0, end - Math.max(...times)), snapped - t));
      return moveKeysCommands(doc, local, shiftBy(dt), { path, ci, dv: compact ? 0 : (top - ev.clientY) / (height - 16) * (hi - lo) });
    }, label);
  };
  /** Ручка кривой; поправка на место захвата — зона шире значка, ручка не прыгает под курсор. */
  const beginHandle = (e: PointerEvent<HTMLElement>, g: (typeof geoms)[number]['g'], ci: number) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    e.preventDefault();
    const r = plot.current!.getBoundingClientRect();
    const grab = { x: e.clientX - r.left - (g.t - start) * model.zoom, y: e.clientY - r.top - y(g.v) };
    gesture(e, (ev) => {
      const rect = plot.current!.getBoundingClientRect();
      const p = dragTarget({ x: ev.clientX - rect.left, y: ev.clientY - rect.top }, grab);
      return dragHandleCommands(doc, g, ci, start + p.x / model.zoom, valueAt(p.y + rect.top), ev.altKey);
    }, 'ручка ключа');
  };
  /** Широкая зона захвата: ключ или ручка рядом с курсором берутся и без точного попадания в значок (ручка важнее). */
  const pickNear = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || locked || compact) return;
    const r = plot.current!.getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top;
    const hit = pickPoint([
      ...geoms.map(({ g, ci }) => ({ kind: 'handle' as const, x: (g.t - start) * model.zoom, y: y(g.v), g, ci })),
      ...keys.filter(({ t }) => t >= start && t <= end).flatMap(({ key, t }) => comps(key.v).map((v, ci) => ({ kind: 'key' as const, x: (t - start) * model.zoom, y: y(v), key, t, ci }))),
    ], px, py, GRAB_RADIUS);
    if (!hit) {
      // пустое место графика: снять выделение (как в «Сцене»); Shift/Ctrl — не трогать
      if (!(e.shiftKey || e.ctrlKey || e.metaKey) && model.selectedKeys.length) select([]);
      return;
    }
    if (hit.kind === 'handle') beginHandle(e, hit.g, hit.ci); else beginKey(e, hit.key, hit.t, hit.ci);
  };

  return <div className="inline-curve" data-area="keys" aria-label={label} ref={plot} style={{ height }} onPointerDown={pickNear}
    onContextMenu={(e) => model.openMenu(e, 'sceneTimeline')}
    onDoubleClick={(e) => {
      if (locked) return;
      const t = start + (e.clientX - plot.current!.getBoundingClientRect().left) / model.zoom;
      const snapped = model.snapAt(t, { free: e.shiftKey, division: 4, keys: ref.shot.id });
      model.endSnap();
      const cmd = addKeyCommand(doc, path, Math.min(end, Math.max(start, snapped)));
      if (cmd) model.dispatch([cmd], label);
    }}>
    {!compact && <><div className="curve-edge l"><i>Начало клипа</i></div><div className="curve-edge r"><i>Конец клипа</i></div></>}
    {!compact && <canvas ref={canvas} width={Math.min(2048, Math.max(1, Math.round((end - start) * model.zoom)))} height={height} />}
    {ticks.map((v) => <i key={v} className="vtick" style={{ top: y(v) }}>{tickLabel(v, tickStep)}{unit}</i>)}
    {keys.filter(({ t }) => t >= start && t <= end).flatMap(({ key, t }) => comps(key.v).map((v, ci) => (
      <span key={`${key.id}:${ci}`} role="button" aria-label={`Ключ ${label}`} aria-pressed={isSelected(key.id)}
        className={`gk ${isSelected(key.id) ? 'sel' : ''}`} style={{ left: `${x(t)}%`, top: compact ? height / 2 : y(v), borderColor: colors[ci] }}
        title={`${t.toFixed(3)} с · ${v.toFixed(3)}`}
        onPointerDown={(e) => beginKey(e, key, t, ci)}
        onContextMenu={(e) => {
          if (locked) return;
          if (!isSelected(key.id)) select([{ path, id: key.id }]);
          model.openMenu(e, 'key');
        }}
        onDoubleClick={(e) => { e.stopPropagation(); model.seek(t); popover.open({ path, id: key.id, anchor: e.currentTarget.getBoundingClientRect(), origin: 0 }); }} />
    )))}
    {!locked && !compact && geoms.map(({ g, ci }) => (
      <span key={`${g.key.key.id}:${g.kind}:${ci}`} className="gh" role="button" aria-label={`Ручка ${g.kind === 'in' ? 'входа' : 'выхода'}`}
        style={{ left: `${x(g.t)}%`, top: y(g.v), borderColor: colors[ci] }}
        onPointerDown={(e) => beginHandle(e, g, ci)} />
    ))}
    {popover.node}
  </div>;
}
