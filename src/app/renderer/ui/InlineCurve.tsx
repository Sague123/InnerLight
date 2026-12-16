import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { evalContext, evaluateParam } from '../../../core/evaluate.js';
import { resolveTime, timeContext } from '../../../core/time.js';
import { addKeyCommand, comps, dragHandleCommands, findKeys, handleGeoms, moveKeysCommands, shiftBy, type KeyRef } from '../keys-edit.js';
import type { AppModel } from '../model.js';
import { paramRef } from '../params.js';
import { valueRange } from '../timeline-math.js';
import { applyPending } from '../curve-preview.js';

/** Graph in a shot segment. The timeline owns the time scale and row layout. */
export function InlineCurve({ model, path, label, start, end, height, locked = false, compact = false }: {
  model: AppModel; path: string; label: string; start: number; end: number; height: number; locked?: boolean; compact?: boolean;
}) {
  const doc = model.doc!;
  const ref = paramRef(doc, path);
  const canvas = useRef<HTMLCanvasElement>(null);
  const plot = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState<Record<string, unknown>[] | null>(null);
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
  const colors = path.endsWith('/params/speed') ? ['#c36df0', '#FF9F67', '#7BDA9F'] : ['#67A9FF', '#FF9F67', '#7BDA9F'];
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
  const gesture = (e: PointerEvent<HTMLSpanElement>, move: (event: globalThis.PointerEvent) => Record<string, unknown>[], reason: string) => {
    const node = e.currentTarget;
    const left = e.clientX, top = e.clientY;
    let last: Record<string, unknown>[] = [];
    setDragRange(range);
    node.setPointerCapture(e.pointerId);
    const onMove = (ev: globalThis.PointerEvent) => {
      if (Math.abs(ev.clientX - left) < 2 && Math.abs(ev.clientY - top) < 2 && !last.length) return;
      last = move(ev);
      setPending(last);
    };
    const finish = (event: Event) => {
      node.removeEventListener('pointermove', onMove);
      node.removeEventListener('pointerup', finish);
      node.removeEventListener('lostpointercapture', finish);
      setPending(null);
      setDragRange(null);
      model.endSnap();
      if (event.type === 'pointerup' && last.length) model.dispatch(last, reason);
    };
    node.addEventListener('pointermove', onMove);
    node.addEventListener('pointerup', finish);
    node.addEventListener('lostpointercapture', finish);
  };

  return <div className="inline-curve" data-area="keys" aria-label={label} ref={plot} style={{ height }}
    onContextMenu={(e) => model.openMenu(e, 'sceneTimeline')}
    onDoubleClick={(e) => {
      if (locked) return;
      const t = start + (e.clientX - plot.current!.getBoundingClientRect().left) / model.zoom;
      const snapped = model.snapAt(t, { free: e.shiftKey, division: 4, keys: ref.shot.id });
      model.endSnap();
      const cmd = addKeyCommand(doc, path, Math.min(end, Math.max(start, snapped)));
      if (cmd) model.dispatch([cmd], label);
    }}>
    {!compact && <canvas ref={canvas} width={Math.min(2048, Math.max(1, Math.round((end - start) * model.zoom)))} height={height} />}
    {keys.filter(({ t }) => t >= start && t <= end).flatMap(({ key, t }) => comps(key.v).map((v, ci) => (
      <span key={`${key.id}:${ci}`} role="button" aria-label={`Ключ ${label}`} aria-pressed={isSelected(key.id)}
        className={`gk ${isSelected(key.id) ? 'sel' : ''}`} style={{ left: `${x(t)}%`, top: compact ? height / 2 : y(v), borderColor: colors[ci] }}
        title={`${t.toFixed(3)} с · ${v.toFixed(3)}`}
        onPointerDown={(e) => {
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
        }}
        onContextMenu={(e) => {
          if (locked) return;
          if (!isSelected(key.id)) select([{ path, id: key.id }]);
          model.openMenu(e, 'key');
        }}
        onDoubleClick={(e) => { e.stopPropagation(); model.seek(t); }} />
    )))}
    {!locked && !compact && geoms.map(({ g, ci }) => (
      <span key={`${g.key.key.id}:${g.kind}:${ci}`} className="gh" role="button" aria-label={`Ручка ${g.kind === 'in' ? 'входа' : 'выхода'}`}
        style={{ left: `${x(g.t)}%`, top: y(g.v), borderColor: colors[ci] }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          gesture(e, (ev) => dragHandleCommands(doc, g, ci, start + (ev.clientX - plot.current!.getBoundingClientRect().left) / model.zoom, valueAt(ev.clientY), ev.altKey), 'ручка ключа');
        }} />
    ))}
  </div>;
}
