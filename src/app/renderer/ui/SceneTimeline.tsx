import { Icon as ControlIcon } from './Icons.js';
import { applyPending } from '../curve-preview.js';
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { evalContext, evaluateParam } from '../../../core/evaluate.js';
import { getSpec, type ParamSpec } from '../../../core/registry.js';
import type { KeyT, LayerT, LocalAudioT, ParamT, ProjectDoc, ShotT, ValueT } from '../../../core/schema.js';
import { resolveTime, timeContext } from '../../../core/time.js';
import type { AppModel } from '../model.js';
import { paramRef } from '../params.js';
import { clampZoom, gridTicks, isMediaDrag, rulerMarks, snapTime, valueRange } from '../timeline-math.js';
import { addKeyCommand, comps, dragHandleCommands, findKeys, handleGeoms, keySpan, keyVisible, moveKeysCommands, scaleAround, shiftBy, type HandleGeom, type KeyRef } from '../keys-edit.js';
import { dragTarget, fitSpan, GRAB_RADIUS, pickPoint } from '../graph-math.js';
import type { SnapExclude } from '../snap.js';
import { useModel } from './App.js';
import { SnapGuide } from './SnapGuide.js';
import { sceneShot } from './Layers.js';
import { isParticleLayer } from '../particles/editor-state.js';
import { KeyOperations } from './KeyOperations.js';
import { Num, ValueEditor } from './Inspector.js';
import { Playhead, syncPlayhead } from './PlayheadTime.js';
import { HeadTools } from './TimelineHead.js';
import { useWheelZoom, ZoomMenu } from './Zoom.js';
import { KeyStrip } from './KeyStrip.js';
import { allWindows, winOf } from '../host-windows.js';

interface Row { id: string; kind: 'ruler' | 'layer' | 'param' | 'hint' | 'sound'; sound?: LocalAudioT; h: number; label: string; layer?: LayerT; path?: string; param?: ParamT; spec?: ParamSpec }

const EASE_LABEL: Record<KeyT['ease'], string> = { bezier: 'По ручкам', linear: 'Линейно', ease: 'Плавно', 'ease-in': 'Разгон', 'ease-out': 'Торможение', anticipate: 'С замахом', overshoot: 'С перелётом', hold: 'Ступенька' };
const COLORS = ['#67A9FF', '#FF9F67', '#7BDA9F', '#D1A3FF', '#FF819C', '#E4D475', '#61D6D6', '#B7C2D0'];

/** Параметры слоя, которые показываются на таймлайне: анимированные и открытый в graph editor. */
function paramRows(shot: ShotT, layer: LayerT, graphPath: string | null, composition: string | null): Row[] {
  const out: Row[] = [];
  const base = composition ? `compositions/${composition}/layers/${layer.id}` : `shots/${shot.id}/layers/${layer.id}`;
  const show = (path: string, p: ParamT | undefined) => !!p && (p.keys.length > 0 || p.behaviors.length > 0 || !!p.expr) || path === graphPath;
  const lspec = getSpec('layer', layer.type);
  for (const [name, spec] of Object.entries(lspec?.params ?? {})) {
    const path = `${base}/params/${name}`, p = layer.params[name];
    if (show(path, p)) out.push({ id: path, kind: 'param', h: 22, label: spec.label, path, ...(p ? { param: p } : {}), spec });
  }
  for (const it of layer.stack) {
    const kind = (lspec?.stack ?? []).find((k) => getSpec(k, it.type)) ?? 'effect';
    const ispec = getSpec(kind, it.type);
    for (const [name, spec] of Object.entries(ispec?.params ?? {})) {
      const path = `${base}/stack/${it.id}/params/${name}`, p = it.params[name];
      if (show(path, p)) out.push({ id: path, kind: 'param', h: 22, label: `${ispec?.label ?? it.type} · ${spec.label}`, path, ...(p ? { param: p } : {}), spec });
    }
  }
  return out;
}

type Cmd = Record<string, unknown>;
const kid = (path: string, id: string) => `${path}|${id}`;

/** Таймлайн «Сцены»: слои шота, их ключи, поведения и выражения; переключается в graph editor. */
export function SceneTimeline({ model, graph = false }: { model: AppModel; graph?: boolean }) {
  useModel(model);
  const doc = model.doc!;
  const shot = sceneShot(model);
  const scroller = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), head = useRef<HTMLDivElement>(null), names = useRef<HTMLDivElement>(null);
  useWheelZoom(scroller, model);
  useEffect(() => {
    const sc = scroller.current; if (!sc || graph) return;
    const key = model.compositionViewKey, saved = model.timelineScroll.get(key);
    if (saved) { sc.scrollLeft = saved.left; sc.scrollTop = saved.top; }
    const remember = () => model.timelineScroll.set(key, { left: sc.scrollLeft, top: sc.scrollTop });
    sc.addEventListener('scroll', remember);
    return () => { sc.removeEventListener('scroll', remember); };
  }, [model, graph]);
  // видимая область для шапки: читает и ставит масштаб/прокрутку, документ не трогает
  useEffect(() => {
    const sc = scroller.current; if (!sc || graph) return;
    const get = (): [number, number] => [sc.scrollLeft / model.zoom, (sc.scrollLeft + sc.clientWidth) / model.zoom];
    model.views.scene = { get, set: (a, b) => { model.zoom = clampZoom(sc.clientWidth / (b - a)); model.changed(); winOf(sc).requestAnimationFrame(() => { sc.scrollLeft = a * model.zoom; model.emitView(); }); } };
    const emit = () => model.emitView();
    sc.addEventListener('scroll', emit);
    const ro = new ResizeObserver(emit); ro.observe(sc);
    emit();
    return () => { sc.removeEventListener('scroll', emit); ro.disconnect(); if (model.views.scene?.get === get) delete model.views.scene; };
  }, [model, graph]);
  useEffect(() => { if (!graph) model.emitView(); }, [model, graph, model.zoom]);
  /** Команды перетаскивания, ещё не отправленные: по ним рисуется предпросмотр. */
  const [pending, setPending] = useState<Cmd[] | null>(null);
  /** Рамка выделения (в координатах контента). */
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [bodyH, setBodyH] = useState(200);
  const [fit, setFit] = useState<[number, number] | null>(null);
  const [dragRange, setDragRange] = useState<[number, number] | null>(null);
  const tc = timeContext(doc), comp = graph ? null : model.composition;

  const rows: Row[] = [{ id: 'ruler', kind: 'ruler', h: 24, label: 'Время' }];
  if (shot) for (const l of shot.layers) {
    rows.push({ id: l.id, kind: 'layer', h: comp?.kind === '2d' ? 38 : 26, label: l.name, layer: l });
    if (model.expanded.has(l.id)) {
      const pr = paramRows(shot, l, model.graphPath, model.activeComposition);
      rows.push(...(pr.length ? pr : [{ id: `${l.id}:hint`, kind: 'hint' as const, h: 22, label: 'нет анимации' }]));
    }
  }
  for (const a of comp?.audio ?? []) rows.push({ id: `sound:${a.id}`, kind: 'sound', h: 26, label: a.name, sound: a });
  const top: Record<string, number> = {};
  let y = 0;
  for (const r of rows) { top[r.id] = y; y += r.h; }
  const height = graph ? Math.max(bodyH, 120) : Math.max(y, bodyH);
  const x = (t: number) => t * model.zoom;
  const local2d = comp?.kind === '2d' ? comp : undefined;
  /** Слои выделяются здесь так же, как клипы на монтаже: Ctrl/Cmd — добавить или убрать, Shift — диапазон. */
  const layerRef = (l: LayerT) => ({ kind: 'layer' as const, shot: shot?.id ?? '', id: l.id }), layerOrder = (shot?.layers ?? []).map(layerRef);
  const openNested = (l: LayerT) => { const id = model.nestedOf(l); if (id) model.switchComposition(id); else if (shot && isParticleLayer(l.type)) model.openParticles(shot.id, l.id); };
  const [layerPreview, setLayerPreview] = useState<{ id: string; start: number; end: number } | null>(null);
  const [soundPreview, setSoundPreview] = useState<{ id: string; offset: number } | null>(null);
  const dragLocalLayer = (e: React.MouseEvent, layer: LayerT, edge: 'move' | 'start' | 'end') => {
    if (!comp || e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    if (shot) {
      const mode = model.pickMode(e), ref = layerRef(layer);
      if (mode !== 'replace') { model.pick(ref, mode, layerOrder); return; } // с Ctrl или Shift — только выделение
      model.select(ref);
    }
    const original = layer.localRange ?? { start: 0, end: comp.duration };
    const from = e.clientX;
    let next = { ...original };
    const move = (ev: MouseEvent) => {
      const dt = (ev.clientX - from) / model.zoom;
      if (edge === 'move') { const d = Math.max(-original.start, Math.min(comp.duration - original.end, dt)); next = { start: original.start + d, end: original.end + d }; }
      else if (edge === 'start') next = { ...original, start: Math.max(0, Math.min(original.end - 1 / comp.fps, original.start + dt)) };
      else next = { ...original, end: Math.min(comp.duration, Math.max(original.start + 1 / comp.fps, original.end + dt)) };
      setLayerPreview({ id: layer.id, ...next });
    };
    const up = () => {
      allWindows.removeEventListener('mousemove', move); allWindows.removeEventListener('mouseup', up); setLayerPreview(null);
      const start = Math.round(next.start * 10000) / 10000, end = Math.round(next.end * 10000) / 10000;
      if (Math.abs(start - original.start) > 0.0001 || Math.abs(end - original.end) > 0.0001) model.dispatch([edge === 'move' ? { type: 'move_local_layer', comp: comp.id, layer: layer.id, delta: Math.round((start - original.start) * 10000) / 10000 } : { type: 'set_local_layer_range', comp: comp.id, layer: layer.id, start, end }], edge === 'move' ? 'переместить слой' : 'подрезать слой');
    };
    allWindows.addEventListener('mousemove', move); allWindows.addEventListener('mouseup', up);
  };
  /** Звук композиции двигают за полоску; связанный с видео едет вместе с его слоем. */
  const dragSound = (e: React.MouseEvent, a: LocalAudioT) => {
    if (!comp || e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    if (a.link) { if (shot) model.select({ kind: 'layer', shot: shot.id, id: a.link }); return; }
    const from = e.clientX, at = (ev: MouseEvent) => Math.max(-a.in, Math.min(comp.duration - a.in - 1 / comp.fps, a.offset + (ev.clientX - from) / model.zoom));
    const move = (ev: MouseEvent) => setSoundPreview({ id: a.id, offset: at(ev) });
    const up = (ev: MouseEvent) => {
      allWindows.removeEventListener('mousemove', move); allWindows.removeEventListener('mouseup', up); setSoundPreview(null);
      const offset = Math.round(at(ev) * 10000) / 10000;
      if (Math.abs(offset - a.offset) > 0.0001) model.dispatch([{ type: 'set_local_audio', comp: comp.id, clip: a.id, offset }], 'сдвиг звука композиции');
    };
    allWindows.addEventListener('mousemove', move); allWindows.addEventListener('mouseup', up);
  };
  const span = shot ? [resolveTime(tc, shot.start), resolveTime(tc, shot.end)] as const : null;
  const selected = new Set(model.selectedKeys.map((k) => kid(k.path, k.id)));
  const pendingTime = new Map<string, number>();
  for (const c of pending ?? []) if (c.type === 'set_key') { const k = c.key as KeyT; if (k.time) pendingTime.set(kid(c.target as string, k.id), resolveTime(tc, k.time)); }
  const keyT = (path: string, k: KeyT) => pendingTime.get(kid(path, k.id)) ?? resolveTime(tc, k.time);

  const GTOP = 24, GH = height - GTOP - 10;
  const graphPaths = graph ? [...new Set([...model.graphPaths, ...(model.graphPath ? [model.graphPath] : [])])] : [];
  const ctx = graphPaths.length ? evalContext(doc) : null;
  let colorIndex = 0;
  const curves = graphPaths.flatMap((path) => {
    const ref = paramRef(doc, path);
    if (!ref?.spec) return [];
    const original = ref.param ?? { value: ref.spec.default, keys: [], behaviors: [], expr: null };
    const param = applyPending(original, path, pending);
    const colors = comps(param.value).map(() => COLORS[colorIndex++ % COLORS.length]!);
    if (!colors.length) return [];
    const bare: ParamT = { ...param, behaviors: [], expr: null };
    const start = resolveTime(tc, ref.shot.start), end = resolveTime(tc, ref.shot.end);
    // ключи за краем шота скрыты подрезкой: не рисуются и не влияют на шкалу, но в документе остаются
    const keys = param.keys.map((k) => ({ k, t: resolveTime(tc, k.time), c: comps(k.v) })).filter((k) => k.t >= start - 1e-6 && k.t <= end + 1e-6);
    const vals = keys.flatMap((k) => k.c);
    for (let i = 0; i <= 80; i++) vals.push(...comps(evaluateParam(ctx!, bare, start + (end - start) * i / 80, path)));
    const geoms = findKeys(doc, model.selectedKeys.filter((r) => r.path === path), { path, param }).filter((f) => f.t >= start - 1e-6 && f.t <= end + 1e-6)
      .flatMap((f) => comps(f.key.v).flatMap((_, ci) => handleGeoms(f, ci).map((g) => ({ g, ci }))));
    return { ref, path, param, bare, keys, geoms, vals, colors, start, end };
  });
  /** Границы графика — шот активной кривой: ключи за ними скрыты, область за ними затемнена. Время отсчитывается от начала шота. */
  const bounds = graph ? curves.find((c) => c.path === model.graphPath) ?? curves[0] ?? null : null;
  const graphEnd = curves.reduce((end, c) => c.keys.reduce((last, k) => Math.max(last, k.t), end), model.activeComposition ? (doc.compositions.find((c) => c.id === model.activeComposition)?.duration ?? doc.comp.duration) : doc.comp.duration);
  const width = Math.max(1, graphEnd * model.zoom + (graph ? 40 : 0));
  const [loV, hiV] = dragRange ?? fit ?? valueRange(curves.flatMap((c) => c.vals));
  const vy = (v: number) => GTOP + (1 - (v - loV) / (hiV - loV)) * GH;
  const yv = (py: number) => loV + (1 - (py - GTOP) / GH) * (hiV - loV);
  /** Цели захвата: ключи и ручки видимых кривых. */
  type GraphPick = { kind: 'handle'; x: number; y: number; g: HandleGeom; ci: number } | { kind: 'key'; x: number; y: number; k: KeyT; t: number; path: string; ci: number };
  const graphPoints: GraphPick[] = graph ? curves.flatMap(({ path, keys, geoms }) => [
    ...geoms.map(({ g, ci }): GraphPick => ({ kind: 'handle', x: x(g.t), y: vy(g.v), g, ci })),
    ...keys.flatMap(({ k, t, c }) => c.map((cv, ci): GraphPick => ({ kind: 'key', x: x(t), y: vy(cv), k, t, path, ci }))),
  ]) : [];

  const draw = useCallback(() => {
    const c = canvas.current, sc = scroller.current;
    if (!c || !sc) return;
    const w = sc.clientWidth, dpr = devicePixelRatio;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(height * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(height * dpr); c.style.width = `${w}px`; c.style.height = `${height}px`; }
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, height);
    const left = sc.scrollLeft, t0 = left / model.zoom, t1 = (left + w) / model.zoom;
    const X = (t: number) => t * model.zoom - left;
    // вне шота — темнее
    if (span && !graph) {
      g.fillStyle = 'rgba(0,0,0,0.32)';
      g.fillRect(0, 0, Math.max(0, X(span[0])), height);
      g.fillRect(X(span[1]), 0, w, height);
    }
    if (!graph) for (const r of rows) { g.fillStyle = r.kind === 'layer' ? '#2A2D33' : '#22252A'; g.fillRect(0, top[r.id]! + r.h - 1, w, 1); }
    const ticks = gridTicks(doc.grid, Math.max(0, t0), Math.min(graphEnd, t1));
    const beatPx = (60 / doc.grid.bpm) * model.zoom;
    g.font = '11px "JetBrains Mono", monospace';
    for (const k of ticks) {
      if (!k.major && beatPx < 8) continue;
      g.fillStyle = k.major ? '#3A3E46' : '#26292F';
      g.fillRect(Math.round(X(k.t)), 0, 1, height);
    }
    for (const m of rulerMarks(model.zoom, Math.max(0, t0), Math.min(graphEnd, t1))) { g.fillStyle = '#5A606B'; g.fillRect(Math.round(X(m.t)), 14, 1, 10); g.fillStyle = '#9AA0AA'; g.fillText(m.label, Math.round(X(m.t)) + 4, 15); }
    // поведения и выражения — полосы на строке параметра
    if (!graph) for (const r of rows) {
      if (r.kind !== 'param' || !r.param || !span) continue;
      const label = [...r.param.behaviors.filter((b) => b.enabled).map((b) => (b.type === 'trigger' ? `∿ ${String(b.params.source ?? 'beat')}` : `∿ ${b.type}`)), ...(r.param.expr ? [`ƒ ${r.param.expr}`] : [])].join('   ');
      if (!label) continue;
      g.fillStyle = r.param.expr ? 'rgba(255,159,67,0.12)' : 'rgba(76,141,255,0.12)';
      g.fillRect(X(span[0]), top[r.id]! + 4, X(span[1]) - X(span[0]), r.h - 8);
      g.fillStyle = '#9AA0AA';
      g.fillText(label.length > 90 ? label.slice(0, 90) + '…' : label, Math.max(4, X(span[0]) + 6), top[r.id]! + 15);
    }
    if (ctx) {
      g.save();
      g.beginPath();
      g.rect(0, GTOP, w, height - GTOP);
      g.clip();
      for (let i = 0; i <= 4; i++) {
        const yy = GTOP + (GH * i) / 4;
        g.fillStyle = '#2F3238';
        g.fillRect(0, yy, w, 1);
        g.fillStyle = '#9AA0AA';
        g.fillText(yv(yy).toFixed(2), 4, yy + 12);
      }
      for (const { path, param, bare, colors, geoms } of curves) {
        for (const [ci, color] of colors.entries()) {
          const drawCurve = (p: ParamT, alpha: number) => {
            g.globalAlpha = alpha;
            g.strokeStyle = color;
            g.lineWidth = 1.5;
            g.beginPath();
            for (let px = 0; px <= w; px += 2) {
              const v = comps(evaluateParam(ctx, p, (left + px) / model.zoom, path))[ci] ?? 0;
              if (px === 0) g.moveTo(px, vy(v)); else g.lineTo(px, vy(v));
            }
            g.stroke();
          };
          drawCurve(bare, 1);
          if (param.expr || param.behaviors.some((b) => b.enabled)) drawCurve(param, 0.4);
        }
        g.globalAlpha = 1;
        g.lineWidth = 1;
        for (const { g: h, ci } of geoms) {
          const kv = comps(h.key.key.v)[ci] ?? 0;
          g.strokeStyle = colors[ci]!;
          g.beginPath(); g.moveTo(X(h.key.t), vy(kv)); g.lineTo(X(h.t), vy(h.v)); g.stroke();
        }
      }
      g.restore();
      // границы шота: затемнение за ними, пунктир и подписи (кривая за краем остаётся видна для ориентира)
      if (bounds) {
        const x0 = X(bounds.start), x1 = X(bounds.end);
        g.fillStyle = 'rgba(0,0,0,0.45)';
        g.fillRect(0, GTOP, Math.max(0, Math.min(w, x0)), height - GTOP);
        g.fillRect(Math.max(0, x1), GTOP, Math.max(0, w - x1), height - GTOP);
        g.strokeStyle = '#B9BEC8'; g.lineWidth = 1; g.setLineDash([5, 4]);
        for (const bx of [x0, x1]) { const px = Math.round(bx) + 0.5; g.beginPath(); g.moveTo(px, GTOP); g.lineTo(px, height); g.stroke(); }
        g.setLineDash([]);
        g.fillStyle = '#B9BEC8';
        g.fillText('Начало клипа', Math.min(w - 90, x0 + 5), height - 6);
        g.fillText('Конец клипа', Math.max(4, x1 - 84), height - 6);
      }
    }
  }, [doc, model, model.zoom, rows, top, height, graph, curves, ctx, span, loV, hiV, bounds]);


  useLayoutEffect(draw);
  useEffect(() => {
    const sc = scroller.current!;
    const onScroll = () => { draw(); if (names.current) names.current.scrollTop = sc.scrollTop; };
    sc.addEventListener('scroll', onScroll);
    const ro = new ResizeObserver(() => { setBodyH(sc.clientHeight); draw(); });
    ro.observe(sc);
    return () => { sc.removeEventListener('scroll', onScroll); ro.disconnect(); };
  }, [draw]);
  useEffect(() => model.onTick((t) => {
    const sc = scroller.current;
    syncPlayhead(head.current, sc, model, t);
    if (sc && model.playing) { const px = t * model.zoom; if (px > sc.scrollLeft + sc.clientWidth - 40 || px < sc.scrollLeft) sc.scrollLeft = px - 80; }
  }), [model, model.zoom]);
  // при смене шота — прокрутить к нему
  const shotId = shot?.id;
  useEffect(() => {
    const sc = scroller.current;
    if (!model.activeComposition && sc && span && (x(span[0]) < sc.scrollLeft || x(span[1]) > sc.scrollLeft + sc.clientWidth)) sc.scrollLeft = Math.max(0, x(span[0]) - 40);
  }, [shotId]); // eslint-disable-line react-hooks/exhaustive-deps

  // график идёт за выделением: параметры выделенных ключей появляются в списке кривых
  useEffect(() => {
    if (!graph || !model.selectedKeys.length) return;
    const fresh = [...new Set(model.selectedKeys.map((r) => r.path))].filter((p) => !model.graphPaths.has(p));
    if (!fresh.length) return;
    for (const p of fresh) model.graphPaths.add(p);
    model.graphPath = fresh.at(-1)!;
    model.changed();
  }, [graph, model, model.selectedKeys]);
  const lastSpans = useRef('');
  // ключи за краем шота скрыты подрезкой: в выделении их быть не должно (иначе Delete или стрелки тронули бы невидимое)
  useEffect(() => {
    const spans = doc.shots.map((s) => JSON.stringify([s.id, s.start, s.end])).join('|');
    const changed = spans !== lastSpans.current; lastSpans.current = spans;
    if (!graph || !changed || !model.selectedKeys.length) return; // только подрезка: ключи, сдвинутые операциями, выделение не теряют
    const keep = findKeys(model.doc!, model.selectedKeys).filter((f) => keyVisible(model.doc!, f)).map((f) => ({ path: f.path, id: f.key.id }));
    if (keep.length !== model.selectedKeys.length) { model.selectedKeys = keep; model.changed(); }
  }, [graph, model, model.selectedKeys, doc]);

  /** Координаты мыши в контенте таймлайна. */
  const at = (ev: { clientX: number; clientY: number }) => { const sc = scroller.current!, r = sc.getBoundingClientRect(); return { px: ev.clientX - r.left + sc.scrollLeft, py: ev.clientY - r.top + sc.scrollTop }; };
  const timeAt = (clientX: number) => at({ clientX, clientY: 0 }).px / model.zoom;
  const scrub = (e: React.MouseEvent) => {
    model.seek(timeAt(e.clientX));
    const move = (ev: MouseEvent) => model.seek(timeAt(ev.clientX));
    const up = () => { allWindows.removeEventListener('mousemove', move); allWindows.removeEventListener('mouseup', up); };
    allWindows.addEventListener('mousemove', move);
    allWindows.addEventListener('mouseup', up);
  };
  /** Куда прилипнет время: метки, края шотов и клипов, другие ключи шота, плейхед, отрезок — иначе шестнадцатые доли. */
  const snap = (t: number, free: boolean, o: { offsets?: number[]; exclude?: SnapExclude } = {}) => model.snapAt(t, { free, division: 4, keys: shot?.id ?? null, ...o });
  const setSel = (refs: KeyRef[]) => { model.selectedKeys = refs; model.changed(); };
  /** Общий жест: пока тянут — pending, отпустили — одна запись истории. */
  const gesture = (onMove: (ev: MouseEvent) => Cmd[] | null, label: string) => {
    let last: Cmd[] | null = null;
    if (graph) setDragRange([loV, hiV]);
    // пока тянут: кривая (pending) и превью во вьюпорте без записи в историю
    const move = (ev: MouseEvent) => { last = onMove(ev); setPending(last); if (last?.length) model.previewCommands(last); else model.endPreview(); };
    const up = () => {
      allWindows.removeEventListener('mousemove', move); allWindows.removeEventListener('mouseup', up);
      model.endSnap();
      setPending(null);
      setDragRange(null);
      if (last?.length) { model.dragDoc = null; model.dispatch(last, label); } else model.endPreview();
    };
    allWindows.addEventListener('mousemove', move);
    allWindows.addEventListener('mouseup', up);
  };

  /**
   * Ключ под мышью: выделить (Shift — добавить/убрать), потом тянуть всю группу по времени (и по значению в graph editor).
   * Alt за крайний ключ группы — растянуть/сжать её во времени от другого края.
   */
  const startKeyDrag = (e: React.MouseEvent, path: string, k: KeyT, ci?: number) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    e.preventDefault();
    const me = { path, id: k.id };
    let refs = model.selectedKeys;
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      refs = selected.has(kid(path, k.id)) ? refs.filter((r) => !(r.path === path && r.id === k.id)) : [...refs, me];
      setSel(refs);
      if (!refs.some((r) => r.path === path && r.id === k.id)) return;
    } else if (!selected.has(kid(path, k.id))) { refs = [me]; setSel(refs); }
    else { refs = [...refs.filter((r) => !(r.path === path && r.id === k.id)), me]; setSel(refs); }
    const t0 = resolveTime(tc, k.time), x0 = e.clientX, y0 = e.clientY;
    const times = findKeys(doc, refs).map((f) => f.t);
    const lo = Math.min(...times), hi = Math.max(...times);
    const scale = e.altKey && refs.length > 1 && hi - lo > 1e-6 && (Math.abs(t0 - lo) < 1e-6 || Math.abs(t0 - hi) < 1e-6);
    const pivot = Math.abs(t0 - lo) < 1e-6 ? hi : lo;
    const c0 = comps(k.v);
    gesture((ev) => {
      if (Math.abs(ev.clientX - x0) < 2 && Math.abs(ev.clientY - y0) < 2) return null;
      // тянем группу: к цели может прилипнуть любой её ключ, сами тянутые ключи целями не считаются
      const nt = snap(t0 + (ev.clientX - x0) / model.zoom, ev.shiftKey, { offsets: times.map((t) => t - t0), exclude: { keys: new Set(refs.map((r) => `${r.path}#${r.id}`)) } });
      const map = scale ? scaleAround(pivot, Math.max(0.001, (nt - pivot) / (t0 - pivot))) : shiftBy(nt - t0);
      const dv = ci !== undefined && graph ? { path, ci, dv: yv(vy(c0[ci]!) + (ev.clientY - y0)) - c0[ci]! } : undefined;
      return moveKeysCommands(doc, refs, map, dv);
    }, scale ? 'растянуть ключи' : refs.length > 1 ? 'сдвиг ключей' : 'ключ');
  };

  /** Ручка скорости в graph editor; Alt — разорвать с парной ручкой. */
  const startHandleDrag = (e: React.MouseEvent, h: HandleGeom, ci: number) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    e.preventDefault();
    const p0 = at(e);
    const grab = { x: p0.px - x(h.t), y: p0.py - vy(h.v) }; // зона захвата шире значка: ручка не прыгает под курсор
    gesture((ev) => {
      const p = at(ev), t = dragTarget({ x: p.px, y: p.py }, grab);
      return dragHandleCommands(doc, h, ci, t.x / model.zoom, yv(t.y), ev.altKey);
    }, 'ручка ключа');
  };

  /** Рамка по пустому месту: выделить ключи внутри (Shift — добавить). Щелчок без рамки — снять выделение. */
  const startBox = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const p0 = at(e);
    if (graph) {
      // широкая зона захвата: ручка или ключ рядом с курсором берутся и без точного попадания в значок
      const hit = pickPoint(graphPoints, p0.px, p0.py, GRAB_RADIUS);
      if (hit) { if (hit.kind === 'handle') startHandleDrag(e, hit.g, hit.ci); else startKeyDrag(e, hit.path, hit.k, hit.ci); return; }
    }
    const add = e.shiftKey || e.metaKey || e.ctrlKey;
    let b = { x0: p0.px, y0: p0.py, x1: p0.px, y1: p0.py };
    const move = (ev: MouseEvent) => { const p = at(ev); b = { ...b, x1: p.px, y1: p.py }; setBox(b); };
    const up = () => {
      allWindows.removeEventListener('mousemove', move); allWindows.removeEventListener('mouseup', up);
      setBox(null);
      const [xa, xb] = [Math.min(b.x0, b.x1), Math.max(b.x0, b.x1)], [ya, yb] = [Math.min(b.y0, b.y1), Math.max(b.y0, b.y1)];
      if (xb - xa < 3 && yb - ya < 3) { if (!add && model.selectedKeys.length) setSel([]); return; }
      const inside: KeyRef[] = [];
      if (graph) {
        for (const { path, keys } of curves) for (const { k, t, c } of keys) {
          if (x(t) >= xa && x(t) <= xb && c.some((v) => vy(v) >= ya && vy(v) <= yb)) inside.push({ path, id: k.id });
        }
      } else for (const r of rows) {
        if (r.kind !== 'param' || !r.param || !r.path) continue;
        const cy = top[r.id]! + r.h / 2;
        if (cy < ya || cy > yb) continue;
        for (const k of r.param.keys) { const kx = x(resolveTime(tc, k.time)); if (kx >= xa && kx <= xb) inside.push({ path: r.path, id: k.id }); }
      }
      const cur = add ? model.selectedKeys : [];
      setSel([...cur, ...inside.filter((r) => !cur.some((c) => c.path === r.path && c.id === r.id))]);
    };
    allWindows.addEventListener('mousemove', move);
    allWindows.addEventListener('mouseup', up);
  };

  /** Двойной клик по пустому месту: ключ на этой строке параметра (или на кривой graph editor) в этот момент. */
  const addKeyAt = (e: React.MouseEvent) => {
    const p = at(e);
    const t = snap(p.px / model.zoom, e.shiftKey);
    model.endSnap();
    let path: string | undefined;
    if (graph) {
      const hit = pickPoint(graphPoints, p.px, p.py, GRAB_RADIUS);
      if (hit?.kind === 'key') { model.seek(hit.t); return; } // двойной клик рядом с ключом — к нему, а не новый ключ
      if (bounds && (t < bounds.start - 1e-6 || t > bounds.end + 1e-6)) return; // за краем шота ключ был бы скрыт
    }
    if (graph) path = curves.find((curve) => curve.path === model.graphPath)?.path ?? curves[0]?.path;
    else path = rows.find((r) => r.kind === 'param' && p.py >= top[r.id]! && p.py < top[r.id]! + r.h)?.path;
    if (!path) return;
    const cmd = addKeyCommand(doc, path, t);
    if (!cmd) return;
    const before = new Set(paramRef(doc, path)?.param?.keys.map((k) => k.id) ?? []);
    if (model.dispatch([cmd], 'ключ')) {
      const added = paramRef(model.doc!, path)?.param?.keys.find((k) => !before.has(k.id));
      if (added) setSel([{ path, id: added.id }]);
    }
  };

  const sel = model.selectedKey;
  const selKey = sel ? paramRef(doc, sel.path)?.param?.keys.find((k) => k.id === sel.id) : undefined;
  // в графике выделение — только видимые ключи (внутри своего шота)
  const selFound = findKeys(doc, model.selectedKeys).filter((f) => !graph || keyVisible(doc, f));
  const selRefs: KeyRef[] = selFound.map((f) => ({ path: f.path, id: f.key.id }));
  const active = selFound.at(-1);
  const activeShotStart = active ? keySpan(doc, active.path)?.[0] ?? 0 : 0;
  const fitSelection = () => {
    const sc = scroller.current!;
    const times = selFound.flatMap((f) => [f.t, ...comps(f.key.v).flatMap((_, ci) => handleGeoms(f, ci).map((h) => h.t))]);
    const left = Math.min(...times), right = Math.max(...times);
    setFit(valueRange(selFound.flatMap((f) => [...comps(f.key.v), ...comps(f.key.v).flatMap((_, ci) => handleGeoms(f, ci).map((h) => h.v))])));
    model.zoom = clampZoom((sc.clientWidth - 60) / Math.max(right - left, 1 / doc.comp.fps));
    model.changed();
    winOf(sc).requestAnimationFrame(() => { sc.scrollLeft = left * model.zoom - 30; });
  };
  const choices = graph ? (model.activeComposition && shot ? [shot] : doc.shots).flatMap((sh) => [
    ...sh.layers.flatMap((l) => paramRows(sh, l, model.graphPath, model.activeComposition).map((r) => ({ path: r.path!, label: `${l.name} · ${r.label}` }))),
    ...Object.entries(model.activeComposition ? {} : sh.params).filter(([, p]) => p.keys.length).map(([n]) => ({
      path: `shots/${sh.id}/params/${n}`, label: `${sh.name} · ${getSpec('shot', 'shot')?.params[n]?.label ?? n}`,
    })),
  ]).filter(({ path }) => !graphPaths.includes(path) && !!comps(paramRef(doc, path)?.spec?.default ?? false).length) : [];
  return (
    <section className={`timeline scene ${local2d && !graph ? 'local-2d' : ''} ${graph ? 'graph-panel' : ''}`} data-area="keys" aria-label={graph ? 'Graph editor' : 'Таймлайн слоёв'}>
      <div className="toolbar">
        <strong className="small">{shot ? shot.name : 'Нет шота под плейхедом'}</strong>
        {!graph && <button className={model.graphOpen ? 'on' : ''} title="Graph editor — отдельная панель, её можно перетащить куда угодно · G" onClick={() => { if (model.graphOpen) model.dock?.toggle('graph'); else model.openGraph(model.graphPath ?? sel?.path); }}>Graph editor</button>}
        {selFound.length > 0 && <>
          {/* тип, время, значение, режим ручек — над графиком, только пока что-то выделено; в той же строке, поэтому график не сдвигается */}
          <KeyStrip compact model={model} found={selFound} refs={selRefs} origin={activeShotStart} originHint="от начала шота" />
          <KeyOperations model={model} />
        </>}
        <button className={model.snap ? 'on' : ''} title="Shift при перетаскивании — без снапа" onClick={() => { model.snap = !model.snap; model.changed(); }}>Снап ¼ доли</button>
        {selFound.length === 0 && <div className="grow" />}
        {(bounds ?? (span && { start: span[0], end: span[1] })) && <button className="ghost" title="Весь клип (шот) в кадре: масштаб по времени и по значению. Ключи и кривые не меняются"
          onClick={() => { const sc = scroller.current!, b = bounds ?? { start: span![0], end: span![1] }, f = fitSpan([b.start, b.end], sc.clientWidth); setFit(null); model.zoom = f.zoom; model.changed(); winOf(sc).requestAnimationFrame(() => { sc.scrollLeft = f.scrollLeft; sc.scrollTop = 0; }); }}>Показать весь клип</button>}
        {graph && selFound.length > 0 && <button onClick={fitSelection}>К выделению</button>}
        {graph && fit && <button onClick={() => setFit(null)}>Автомасштаб значений</button>}
        <HeadTools>
          <ZoomMenu model={model} />
          {span && <button className="ghost small" title="Весь шот по ширине" onClick={() => { const sc = scroller.current!; model.zoom = clampZoom((sc.clientWidth - 60) / (span[1] - span[0])); model.changed(); winOf(sc).requestAnimationFrame(() => { sc.scrollLeft = span[0] * model.zoom - 30; }); }}>По шоту</button>}
        </HeadTools>
      </div>
      <div className="body">
        <div className="names" ref={names}>
          {graph ? (
            <div className="graph-names">
              <div style={{ height: 24 }} />
              {choices.length > 0 && <select aria-label="Добавить кривую" value="" onChange={(e) => { if (e.target.value) { setFit(null); model.toggleGraphPath(e.target.value); } }}>
                <option value="">Добавить кривую…</option>
                {choices.map(({ path, label }) => <option key={path} value={path}>{label}</option>)}
              </select>}
              {curves.map(({ path, ref, colors }) => <div key={path} className="graph-legend" data-curve={path}>
                <button type="button" className={model.graphPath === path ? 'on' : ''} style={{ color: colors[0] }}
                  onClick={() => { model.graphPath = path; model.changed(); }} title={`${ref.layer?.name ?? ref.shot.name} · ${ref.spec?.label}`}>
                  {ref.layer?.name ?? ref.shot.name} · {ref.spec?.label}
                  {colors.length > 1 && colors.map((color, i) => <span key={i} style={{ color }}> {'XYZ'[i]}</span>)}
                </button>
                <button type="button" aria-label={`Скрыть кривую ${ref.layer?.name ?? ref.shot.name} · ${ref.spec?.label}`}
                  onClick={() => { setFit(null); model.graphPaths.add(path); model.toggleGraphPath(path); }}><ControlIcon name="close" /></button>
              </div>)}
              {!curves.length && <div className="small quiet" style={{ whiteSpace: 'normal' }}>Добавь кривую из списка или открой параметр из инспектора.</div>}

            </div>
          ) : rows.map((r) => (
            <div key={r.id} style={{ height: r.h }} className={`n-${r.kind} ${r.path && r.path === model.graphPath ? 'graph' : ''} ${r.layer && model.isSelected(layerRef(r.layer)) ? 'sel' : ''}`}
              onClick={(e) => {
                if (r.kind === 'layer' && r.layer && model.pickMode(e) !== 'replace') { model.pick(layerRef(r.layer), model.pickMode(e), layerOrder); return; }
                if (r.kind === 'layer' && r.layer && shot) { model.expanded.has(r.layer.id) ? model.expanded.delete(r.layer.id) : model.expanded.add(r.layer.id); model.select({ kind: 'layer', shot: shot.id, id: r.layer.id }); }
                if (r.kind === 'param' && r.path) { model.graphPath = r.path; model.graphPaths.add(r.path); model.changed(); }
              }}
              onContextMenu={(e) => { if (r.kind === 'layer' && r.layer && shot) model.openMenu(e, 'layer', { kind: 'layer', shot: shot.id, id: r.layer.id }); else model.openMenu(e, 'sceneTimeline'); }}
              onDoubleClick={() => { if (r.kind === 'param' && r.path) model.openGraph(r.path); else if (r.layer) openNested(r.layer); }}
              title={r.kind === 'param' ? 'Клик — выбрать для graph editor, двойной — открыть его' : r.kind === 'layer' && model.nestedOf(r.layer) ? 'Двойной клик — открыть композицию; Ctrl/Shift — выделить несколько' : r.kind === 'layer' && isParticleLayer(r.layer?.type) ? 'Двойной клик — редактор частиц' : undefined}>
              {r.kind === 'layer' ? <><span className="caret"><ControlIcon name={model.expanded.has(r.layer!.id) ? 'down' : 'right'} size={12} /></span>{r.label}</> : r.kind === 'param' ? <span className="pname">{r.label}</span> : r.kind === 'hint' ? <span className="quiet pname">{r.label}</span> : r.kind === 'sound' ? <span className="quiet">♪ {r.label}</span> : r.label}
            </div>
          ))}
        </div>
        <div className="scroller" ref={scroller} onContextMenu={(e) => model.openMenu(e, 'sceneTimeline')}
          onDragOver={(e) => { if (comp && isMediaDrag(e.dataTransfer)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } }}
          onDrop={(e) => {
            if (!comp || !isMediaDrag(e.dataTransfer)) return;
            e.preventDefault(); e.stopPropagation();
            const box = e.currentTarget.getBoundingClientRect();
            void model.dropIntoComposition(e.dataTransfer, (e.clientX - box.left + e.currentTarget.scrollLeft) / model.zoom);
          }}>
          <div className="content" style={{ width, height }}>
            <canvas className="bg" ref={canvas} />
            <div className="layer" style={{ width, height }}>
              <div style={{ position: 'absolute', left: 0, top: 0, width, height: 24, cursor: 'ew-resize' }} onMouseDown={scrub} aria-label="Линейка времени" />
              {/* пустое место: рамка выделения, двойной клик — ключ */}
              <div className="keys-bg" style={{ position: 'absolute', left: 0, top: 24, width, height: height - 24 }} onMouseDown={startBox} onDoubleClick={addKeyAt}
                aria-label="Ключи" title="Рамка — выделить ключи (Shift — добавить), двойной клик — новый ключ" />
              {!graph && rows.map((r) => {
                if (r.kind === 'layer' && r.layer && shot) {
                  // сводка ключей слоя
                  const all = Object.values(r.layer.params).flatMap((p) => p.keys).concat(r.layer.stack.flatMap((i) => Object.values(i.params).flatMap((p) => p.keys)));
                  const range = layerPreview?.id === r.layer.id ? layerPreview : r.layer.localRange ?? { start: 0, end: comp?.duration ?? 0 };
                  return <Fragment key={r.id}>
                    {comp && (local2d || r.layer.localRange) && <div className={`local-layer-block ${model.isSelected(layerRef(r.layer)) ? 'selected' : ''}`} role="button" aria-label={`Интервал слоя ${r.layer.name}`} style={{ left: x(range.start), width: x(range.end - range.start), top: top[r.id]! + 3 }} onMouseDown={(e) => dragLocalLayer(e, r.layer!, 'move')}
                      onDoubleClick={() => openNested(r.layer!)} onContextMenu={(e) => model.openMenu(e, 'layer', layerRef(r.layer!))}>
                      <span className="local-layer-edge left" aria-label={`Начало слоя ${r.layer.name}`} onMouseDown={(e) => dragLocalLayer(e, r.layer!, 'start')} />{r.layer.name}<span className="local-layer-edge right" aria-label={`Конец слоя ${r.layer.name}`} onMouseDown={(e) => dragLocalLayer(e, r.layer!, 'end')} />
                    </div>}
                    {all.map((k, i) => <span key={`${r.id}:${i}`} className="kdot" style={{ left: x(resolveTime(tc, k.time)), top: top[r.id]! + (local2d ? 15 : 9) }} />)}
                  </Fragment>;
                }
                if (r.kind === 'sound' && r.sound && comp) {
                  const a = r.sound, from = (soundPreview?.id === a.id ? soundPreview.offset : a.offset) + a.in, len = a.dur ?? Math.max(0, (model.fileDur(a.file) ?? comp.duration) - a.in);
                  const left = Math.max(0, from), right = Math.min(comp.duration, from + len);
                  return <div key={r.id} className={`local-sound-block ${a.muted ? 'muted' : ''} ${a.link ? 'linked' : ''}`} role="button" aria-label={`Звук ${a.name}`} title={a.link ? 'Звук видео: едет вместе со слоем' : 'Звук композиции: тяни, чтобы сдвинуть'}
                    style={{ left: x(left), width: x(Math.max(0, right - left)), top: top[r.id]! + 3 }} onMouseDown={(e) => dragSound(e, a)}>{a.name}</div>;
                }
                if (r.kind !== 'param' || !r.param || !r.path) return null;
                const path = r.path;
                return r.param.keys.map((k) => (
                  <span key={k.id} role="button" aria-label={`Ключ ${r.label}`} aria-pressed={selected.has(kid(path, k.id))} title={`${EASE_LABEL[k.ease]} · ${JSON.stringify(k.v)}`}
                    className={`kf ${selected.has(kid(path, k.id)) ? 'sel' : ''} ${k.ease === 'hold' ? 'hold' : k.ease === 'linear' ? 'linear' : 'curve'}`}
                    style={{ left: x(keyT(path, k)), top: top[r.id]! + 5 }}
                    onMouseDown={(e) => { if (e.button === 2) { e.stopPropagation(); return; } startKeyDrag(e, path, k); }}
                    onContextMenu={(e) => { if (!selected.has(kid(path, k.id))) setSel([{ path, id: k.id }]); model.openMenu(e, 'key'); }}
                    onDoubleClick={(e) => { e.stopPropagation(); model.seek(resolveTime(tc, k.time)); }} />
                ));
              })}
              {curves.flatMap(({ path, ref, keys, colors }) => keys.flatMap(({ k, t, c }) => c.map((cv, ci) => {
                const cy = vy(cv);
                if (cy < GTOP || cy > height) return null;
                const on = selected.has(kid(path, k.id));
                return <span key={`${path}:${k.id}:${ci}`} role="button" aria-label={`Ключ на графике ${ref.layer?.name ?? ref.shot.name} · ${ref.spec?.label}`} aria-pressed={on}
                  className={`gk ${on ? 'sel' : ''} ${k.ease === 'hold' ? 'hold' : k.ease === 'linear' ? 'linear' : 'curve'}`}
                  style={{ left: x(t), top: cy, borderColor: colors[ci] }}
                  title={`${EASE_LABEL[k.ease]} · ${cv.toFixed(3)}`}
                  onMouseDown={(e) => startKeyDrag(e, path, k, ci)}
                  onContextMenu={(e) => { if (!on) setSel([{ path, id: k.id }]); model.openMenu(e, 'key'); }}
                  onDoubleClick={(e) => { e.stopPropagation(); model.seek(t); }} />;
              })))}
              {curves.flatMap(({ path, colors, geoms }) => geoms.map(({ g: h, ci }) => {
                const cy = vy(h.v);
                if (cy < GTOP || cy > height) return null;
                return <span key={`${path}:${h.key.key.id}:${h.kind}:${ci}`} role="button"
                  aria-label={`Ручка ${h.kind === 'in' ? 'входа' : 'выхода'} ${ci}`} className="gh"
                  style={{ left: x(h.t), top: cy, borderColor: colors[ci] }}
                  title="Тянуть — форма кривой; Alt — разорвать с парной ручкой"
                  onMouseDown={(e) => startHandleDrag(e, h, ci)} />;
              }))}
              {box && <div className="select-box" style={{ left: Math.min(box.x0, box.x1), top: Math.min(box.y0, box.y1), width: Math.abs(box.x1 - box.x0), height: Math.abs(box.y1 - box.y0) }} />}
              {model.snapHit && <SnapGuide hit={model.snapHit} left={x(model.snapHit.t)} height={height} />}
              <Playhead model={model} headRef={head} />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export type { ProjectDoc };
