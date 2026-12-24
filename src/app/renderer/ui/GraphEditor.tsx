import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { evalContext, evaluateParam } from '../../../core/evaluate.js';
import { getSpec } from '../../../core/registry.js';
import { resolveTime, timeContext } from '../../../core/time.js';
import type { KeyT, ParamT } from '../../../core/schema.js';
import { applyPending } from '../curve-preview.js';
import { axisStyle, pathColor } from '../fx-colors.js';
import { dragTarget, fitSpan, GRAB_RADIUS, niceTicks, pickPoint, tickLabel } from '../graph-math.js';
import { allWindows, winOf } from '../host-windows.js';
import { toShown, unitOf } from '../inspector-math.js';
import { clipParams, layerParams, ROW_H, type FlatParam } from '../key-tree.js';
import { comps, dragHandleCommands, findKeys, handleGeoms, keySpan, keyVisible, type HandleGeom, type KeyRef } from '../keys-edit.js';
import type { AppModel } from '../model.js';
import { paramRef } from '../params.js';
import { clampZoom, gridTicks, rulerMarks, valueRange } from '../timeline-math.js';
import { useModel } from './App.js';
import { Icon } from './Icons.js';
import { addKeyAt, EASE_LABEL, keyGesture, kid, pathLocked, setKeys, snapKey, startKeyBox, startKeyDrag, useKeyPending, type Box } from './key-gestures.js';
import { KeyOperations } from './KeyOperations.js';
import { paramTitle, useKeyPopover } from './KeyPopover.js';
import { KeyStrip } from './KeyStrip.js';
import { sceneShot } from './Layers.js';
import { Playhead, syncPlayhead } from './PlayheadTime.js';
import { SnapGuide } from './SnapGuide.js';
import { useNamesWidth } from './TreeRows.js';
import { useWheelZoom } from './Zoom.js';

/** График внутри таймлайна: ось времени, прокрутка и ширина левой колонки — от него. */
export interface GraphHost {
  /** Прокручиваемая область таймлайна над графиком. */
  main: RefObject<HTMLDivElement | null>;
  /** Что левее колонки имён (полоска инструментов «Монтажа»). */
  left: number;
  /** «Монтаж»: время от начала монтажной шкалы, ключи не выходят за края клипов. «Сцена»: время от начала шота. */
  montage: boolean;
  /** Время левого края общей оси, с («Сцена» показывает шот, а не весь проект). */
  origin?: number;
  /** Что в полях времени считать нулём: начало шота или 0 (время проекта). */
  labelFrom?: number;
}

/**
 * Graph Editor: кривые выбранных параметров с ключами и ручками. Один компонент живёт в двух местах —
 * внутри нижней панели под строками ключей (host) и отдельной панелью, которую можно вынести на другой монитор.
 */
export function GraphEditor({ model, host }: { model: AppModel; host?: GraphHost }) {
  useModel(model);
  const doc = model.doc!, shot = sceneShot(model), pending = useKeyPending(model);
  const scroller = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), head = useRef<HTMLDivElement>(null), side = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Box | null>(null);
  const [bodyH, setBodyH] = useState(host ? 160 : 200);
  /** Пока тянут, шкала значений стоит на месте. */
  const [dragRange, setDragRange] = useState<[number, number] | null>(null);
  const popover = useKeyPopover(model), namesW = useNamesWidth(model), tc = timeContext(doc);
  const self = useRef<HTMLDivElement>(null); // своя прокрутка — только у отдельной панели
  useWheelZoom(host ? self : scroller, model);

  const height = Math.max(bodyH, host ? 60 : 120), o = host?.origin ?? 0, x = (t: number) => (t - o) * model.zoom;
  const GTOP = host ? 6 : 24, GH = Math.max(20, height - GTOP - 10);
  const paths = [...new Set([...model.graphPaths, ...(model.graphPath ? [model.graphPath] : [])])];
  const ctx = paths.length ? evalContext(doc) : null;
  const curves = paths.flatMap((path) => {
    const ref = paramRef(doc, path);
    if (!ref?.spec) return [];
    const param = applyPending(ref.param ?? { value: ref.spec.default, keys: [], behaviors: [], expr: null }, path, pending);
    const color = pathColor(doc, path), styles = comps(param.value).map((_, ci) => axisStyle(color, ci));
    if (!styles.length) return [];
    const bare: ParamT = { ...param, behaviors: [], expr: null };
    const start = resolveTime(tc, ref.shot.start), end = resolveTime(tc, ref.shot.end);
    // ключи за краем шота скрыты подрезкой: не рисуются и не влияют на шкалу, но в документе остаются
    const keys = param.keys.map((k) => ({ k, t: resolveTime(tc, k.time), c: comps(k.v) })).filter((k) => k.t >= start - 1e-6 && k.t <= end + 1e-6);
    const vals = keys.flatMap((k) => k.c);
    for (let i = 0; i <= 80; i++) vals.push(...comps(evaluateParam(ctx!, bare, start + (end - start) * i / 80, path)));
    const geoms = findKeys(doc, model.selectedKeys.filter((r) => r.path === path), { path, param }).filter((f) => f.t >= start - 1e-6 && f.t <= end + 1e-6)
      .flatMap((f) => comps(f.key.v).flatMap((_, ci) => handleGeoms(f, ci).map((g) => ({ g, ci }))));
    return [{ ref, path, param, bare, keys, geoms, vals, color, styles, start, end, name: `${ref.layer?.name ?? ref.shot.name} · ${ref.spec.label}` }];
  });
  /** Границы графика — шот активной кривой: ключи за ними скрыты, область за ними затемнена. */
  const active = curves.find((c) => c.path === model.graphPath) ?? curves[0] ?? null;
  const graphEnd = curves.reduce((end, c) => c.keys.reduce((last, k) => Math.max(last, k.t), end), doc.compositions.find((c) => c.id === model.activeComposition)?.duration ?? doc.comp.duration);
  // внутри таймлайна прокрутку ведёт он: запас справа, чтобы сдвиг никогда не упирался раньше
  const width = Math.max(1, (graphEnd - o) * model.zoom + (host ? 6000 : 40));
  /** Масштаб значений помнится для набора кривых: график свернули и раскрыли — вид тот же. */
  const fitKey = curves.map((c) => c.path).sort().join('|'), fit = model.graphFit.get(fitKey);
  const setFit = (r: [number, number] | null) => { if (r) model.graphFit.set(fitKey, r); else model.graphFit.delete(fitKey); model.changed(); };
  const [loV, hiV] = dragRange ?? fit ?? valueRange(curves.flatMap((c) => c.vals));
  const vy = (v: number) => GTOP + (1 - (v - loV) / (hiV - loV)) * GH;
  const yv = (py: number) => loV + (1 - (py - GTOP) / GH) * (hiV - loV);
  /** Цели захвата: ключи и ручки видимых кривых. */
  type GraphPick = { kind: 'handle'; x: number; y: number; g: HandleGeom; ci: number; path: string } | { kind: 'key'; x: number; y: number; k: KeyT; t: number; path: string; ci: number };
  const points: GraphPick[] = curves.flatMap(({ path, keys, geoms }) => [
    ...geoms.map(({ g, ci }): GraphPick => ({ kind: 'handle', x: x(g.t), y: vy(g.v), g, ci, path })),
    ...keys.flatMap(({ k, t, c }) => c.map((cv, ci): GraphPick => ({ kind: 'key', x: x(t), y: vy(cv), k, t, path, ci }))),
  ]);
  const selected = new Set(model.selectedKeys.map((k) => kid(k.path, k.id)));

  const draw = useCallback(() => {
    const c = canvas.current, sc = scroller.current;
    if (!c || !sc) return;
    const w = sc.clientWidth, dpr = winOf(sc).devicePixelRatio;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(height * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(height * dpr); c.style.width = `${w}px`; c.style.height = `${height}px`; }
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, height);
    const left = sc.scrollLeft, t0 = left / model.zoom + o, t1 = (left + w) / model.zoom + o;
    const X = (t: number) => (t - o) * model.zoom - left;
    const beatPx = (60 / doc.grid.bpm) * model.zoom;
    g.font = '11px "JetBrains Mono", monospace';
    for (const k of gridTicks(doc.grid, Math.max(0, t0), Math.min(graphEnd, t1))) {
      if (!k.major && beatPx < 8) continue;
      g.fillStyle = k.major ? '#3A3E46' : '#26292F';
      g.fillRect(Math.round(X(k.t)), host ? GTOP : 0, 1, height);
    }
    if (!host) for (const m of rulerMarks(model.zoom, Math.max(0, t0), Math.min(graphEnd, t1))) { g.fillStyle = '#5A606B'; g.fillRect(Math.round(X(m.t)), GTOP - 10, 1, 10); g.fillStyle = '#9AA0AA'; g.fillText(m.label, Math.round(X(m.t)) + 4, GTOP - 6); }
    if (!ctx) return;
    g.save();
    g.beginPath(); g.rect(0, GTOP, w, height - GTOP); g.clip();
    const spec = active?.ref.spec, unit = spec ? unitOf(spec) : '', shown = (v: number) => (spec ? toShown(spec, v) : v);
    const ticks = niceTicks(shown(loV), shown(hiV), Math.max(2, Math.floor(GH / 34))), stepV = ticks.length > 1 ? ticks[1]! - ticks[0]! : undefined;
    const back = spec?.display === 'percent' ? 0.01 : 1;
    for (const v of ticks) { const yy = Math.round(vy(v * back)); g.fillStyle = '#2C2F35'; g.fillRect(0, yy, w, 1); }
    for (const { path, param, bare, styles, geoms } of curves) {
      const dim = path === active?.path ? 1 : 0.6; // активная кривая — в полную силу, остальные — фоном
      for (const [ci, st] of styles.entries()) {
        const line = (p: ParamT, alpha: number) => {
          g.globalAlpha = alpha; g.strokeStyle = st.color; g.lineWidth = path === active?.path ? 1.8 : 1.3; g.setLineDash(st.dash);
          g.beginPath();
          for (let px = 0; px <= w; px += 2) {
            const v = comps(evaluateParam(ctx, p, (left + px) / model.zoom + o, path))[ci] ?? 0;
            if (px === 0) g.moveTo(px, vy(v)); else g.lineTo(px, vy(v));
          }
          g.stroke(); g.setLineDash([]);
        };
        line(bare, dim);
        if (param.expr || param.behaviors.some((b) => b.enabled)) line(param, 0.4);
      }
      g.globalAlpha = 1; g.lineWidth = 1;
      for (const { g: h, ci } of geoms) {
        g.strokeStyle = styles[ci]!.color;
        g.beginPath(); g.moveTo(X(h.key.t), vy(comps(h.key.key.v)[ci] ?? 0)); g.lineTo(X(h.t), vy(h.v)); g.stroke();
      }
    }
    g.restore();
    if (active) {
      // границы шота: затемнение за ними, пунктир и подписи (кривая за краем остаётся видна для ориентира)
      const x0 = X(active.start), x1 = X(active.end);
      g.fillStyle = 'rgba(0,0,0,0.45)';
      g.fillRect(0, GTOP, Math.max(0, Math.min(w, x0)), height - GTOP);
      g.fillRect(Math.max(0, x1), GTOP, Math.max(0, w - x1), height - GTOP);
      g.strokeStyle = '#7A808B'; g.lineWidth = 1; g.setLineDash([5, 4]);
      for (const bx of [x0, x1]) { const px = Math.round(bx) + 0.5; g.beginPath(); g.moveTo(px, GTOP); g.lineTo(px, height); g.stroke(); }
      g.setLineDash([]);
      if (!host) { g.fillStyle = '#B9BEC8'; g.fillText('Начало клипа', Math.min(w - 90, x0 + 5), height - 6); g.fillText('Конец клипа', Math.max(4, x1 - 84), height - 6); }
    }
    // подписи значений — поверх кривых, на подложке: читаются в любом месте прокрутки
    for (const v of ticks) {
      const yy = Math.round(vy(v * back)), text = `${tickLabel(v, stepV)}${unit ? ` ${unit}` : ''}`;
      if (yy < GTOP + 4 || yy > height - 2) continue;
      g.fillStyle = 'rgba(27,29,33,0.8)'; g.fillRect(2, yy - 6, g.measureText(text).width + 6, 12);
      g.fillStyle = '#9AA0AA'; g.fillText(text, 5, yy + 4);
    }
  }, [doc, model, model.zoom, height, curves, ctx, loV, hiV, active, GTOP, GH, graphEnd, host, o]);

  /** Прокрутка графика внутри таймлайна повторяет таймлайн. */
  const follow = useCallback(() => { const sc = scroller.current, main = host?.main.current; if (sc && main && sc.scrollLeft !== main.scrollLeft) sc.scrollLeft = main.scrollLeft; }, [host?.main]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { follow(); draw(); });
  useEffect(() => {
    const sc = scroller.current!, main = host?.main.current;
    sc.addEventListener('scroll', draw);
    main?.addEventListener('scroll', follow);
    const ro = new (winOf(sc) as Window & typeof globalThis).ResizeObserver(() => { setBodyH(sc.clientHeight); draw(); });
    ro.observe(sc);
    return () => { sc.removeEventListener('scroll', draw); main?.removeEventListener('scroll', follow); ro.disconnect(); };
  }, [draw, follow]); // eslint-disable-line react-hooks/exhaustive-deps
  // колесо над встроенным графиком: масштаб и прокрутка — у таймлайна
  useEffect(() => {
    const sc = scroller.current, main = host?.main.current;
    if (!sc || !main) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) main.dispatchEvent(new WheelEvent('wheel', { clientX: e.clientX, deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, ctrlKey: e.ctrlKey, metaKey: e.metaKey, cancelable: true }));
      else main.scrollLeft += (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * (e.deltaMode === 1 ? 16 : 1);
    };
    sc.addEventListener('wheel', wheel, { passive: false });
    return () => sc.removeEventListener('wheel', wheel);
  }, [host?.main]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => model.onTick((t) => {
    const sc = scroller.current;
    syncPlayhead(head.current, sc, model, t, o, host?.labelFrom ?? 0);
    if (!host && sc && model.playing) { const px = t * model.zoom; if (px > sc.scrollLeft + sc.clientWidth - 40 || px < sc.scrollLeft) sc.scrollLeft = px - 80; }
  }), [model, model.zoom, !host, o, host?.labelFrom]); // eslint-disable-line react-hooks/exhaustive-deps
  // отдельная панель при смене шота прокручивается к нему
  const shotId = shot?.id;
  useEffect(() => {
    const sc = scroller.current;
    if (host || !sc || !shot || model.activeComposition) return;
    const a = x(resolveTime(tc, shot.start)), b = x(resolveTime(tc, shot.end));
    if (a < sc.scrollLeft || b > sc.scrollLeft + sc.clientWidth) sc.scrollLeft = Math.max(0, a - 40);
  }, [shotId]); // eslint-disable-line react-hooks/exhaustive-deps
  const lastSpans = useRef('');
  // ключи за краем шота скрыты подрезкой: в выделении их быть не должно (иначе Delete или стрелки тронули бы невидимое)
  useEffect(() => {
    const spans = doc.shots.map((s) => JSON.stringify([s.id, s.start, s.end])).join('|');
    const changed = spans !== lastSpans.current; lastSpans.current = spans;
    if (!changed || !model.selectedKeys.length) return; // только подрезка: ключи, сдвинутые операциями, выделение не теряют
    const keep = findKeys(model.doc!, model.selectedKeys).filter((f) => keyVisible(model.doc!, f)).map((f) => ({ path: f.path, id: f.key.id }));
    if (keep.length !== model.selectedKeys.length) setKeys(model, keep);
  }, [model, model.selectedKeys, doc]);

  /** Координаты мыши в контенте графика. */
  const at = (ev: { clientX: number; clientY: number }) => { const sc = scroller.current!, r = sc.getBoundingClientRect(); return { px: ev.clientX - r.left + sc.scrollLeft, py: ev.clientY - r.top + sc.scrollTop }; };
  const scrub = (e: React.MouseEvent) => {
    const go = (ev: { clientX: number }) => model.seek(at({ clientX: ev.clientX, clientY: 0 }).px / model.zoom + o);
    go(e);
    const up = () => { allWindows.removeEventListener('mousemove', go); allWindows.removeEventListener('mouseup', up); };
    allWindows.addEventListener('mousemove', go); allWindows.addEventListener('mouseup', up);
  };
  const hold = { start: () => setDragRange([loV, hiV]), end: () => setDragRange(null) };
  const dragKey = (e: React.MouseEvent, path: string, k: KeyT, ci: number) => {
    const v0 = comps(k.v)[ci]!, y0 = e.clientY;
    if (model.graphPath !== path && !e.shiftKey && !e.ctrlKey && !e.metaKey) model.graphPath = path;
    startKeyDrag(model, e, path, k, { clamp: !!host?.montage, dv: (ev) => ({ path, ci, dv: yv(vy(v0) + (ev.clientY - y0)) - v0 }), ...hold });
  };
  /** Ручка скорости; Alt — разорвать с парной ручкой. */
  const dragHandle = (e: React.MouseEvent, path: string, h: HandleGeom, ci: number) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    e.preventDefault();
    if (pathLocked(model, path)) return;
    const p0 = at(e), grab = { x: p0.px - x(h.t), y: p0.py - vy(h.v) }; // зона захвата шире значка: ручка не прыгает под курсор
    keyGesture(model, (ev) => {
      const p = at(ev), t = dragTarget({ x: p.px, y: p.py }, grab);
      return dragHandleCommands(doc, h, ci, t.x / model.zoom + o, yv(t.y), ev.altKey);
    }, 'ручка ключа', hold);
  };
  const editKey = (path: string, id: string, el: Element) => popover.open({ path, id, anchor: el.getBoundingClientRect(), origin: host?.montage ? 0 : host?.labelFrom ?? keySpan(doc, path)?.[0] ?? 0 });
  const onBg = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const p = at(e);
    // широкая зона захвата: ручка или ключ рядом с курсором берутся и без точного попадания в значок
    const hit = pickPoint(points, p.px, p.py, GRAB_RADIUS);
    if (hit) { if (hit.kind === 'handle') dragHandle(e, hit.path, hit.g, hit.ci); else dragKey(e, hit.path, hit.k, hit.ci); return; }
    startKeyBox(model, e, at, setBox, (b) => curves.flatMap(({ path, keys }) => keys.filter(({ t, c }) => x(t) >= b.x0 && x(t) <= b.x1 && c.some((v) => vy(v) >= b.y0 && vy(v) <= b.y1)).map(({ k }) => ({ path, id: k.id }))));
  };
  /** Двойной клик: по ключу — правка, по пустому месту — новый ключ активной кривой в этот момент. */
  const onBgDouble = (e: React.MouseEvent) => {
    const p = at(e), hit = pickPoint(points, p.px, p.py, GRAB_RADIUS);
    if (hit?.kind === 'key') {
      model.seek(hit.t);
      const r = scroller.current!.getBoundingClientRect(), cx = r.left + hit.x - scroller.current!.scrollLeft, cy = r.top + hit.y;
      popover.open({ path: hit.path, id: hit.k.id, anchor: { left: cx - 5, right: cx + 5, top: cy - 5, bottom: cy + 5 }, origin: host?.montage ? 0 : host?.labelFrom ?? keySpan(doc, hit.path)?.[0] ?? 0 });
      return;
    }
    if (hit || !active) return;
    const t = snapKey(model, active.path, p.px / model.zoom + o, e.shiftKey);
    model.endSnap();
    if (t < active.start - 1e-6 || t > active.end + 1e-6) return; // за краем шота ключ был бы скрыт
    addKeyAt(model, active.path, t);
  };

  const selFound = findKeys(doc, model.selectedKeys).filter((f) => keyVisible(doc, f));
  const selRefs: KeyRef[] = selFound.map((f) => ({ path: f.path, id: f.key.id }));
  const last = selFound.at(-1), span = active ?? (shot && { start: resolveTime(tc, shot.start), end: resolveTime(tc, shot.end) });
  /** Масштаб времени и прокрутка: внутри таймлайна — общие с ним. */
  const showTime = (zoom: number, scrollLeft: number) => {
    const sc = host?.main.current ?? scroller.current!;
    model.zoom = clampZoom(zoom); model.changed();
    winOf(sc).requestAnimationFrame(() => { sc.scrollLeft = scrollLeft; });
  };
  const fitClip = () => { if (!span) return; const f = fitSpan([span.start - o, span.end - o], scroller.current!.clientWidth); setFit(null); showTime(f.zoom, f.scrollLeft); };
  const fitSelection = () => {
    const geoms = selFound.flatMap((f) => comps(f.key.v).flatMap((_, ci) => handleGeoms(f, ci)));
    const times = [...selFound.map((f) => f.t), ...geoms.map((h) => h.t)], left = Math.min(...times), right = Math.max(...times);
    setFit(valueRange([...selFound.flatMap((f) => comps(f.key.v)), ...geoms.map((h) => h.v)]));
    const zoom = clampZoom((scroller.current!.clientWidth - 60) / Math.max(right - left, 1 / doc.comp.fps));
    showTime(zoom, (left - o) * zoom - 30);
  };
  const optionLabel = (p: FlatParam, shotName: string) => `${p.path.includes('/layers/') ? '' : `${shotName} · `}${p.owner ? `${p.owner} · ` : ''}${p.label}`;
  const choices = (model.activeComposition && shot ? [shot] : doc.shots)
    .flatMap((sh) => (model.activeComposition ? sh.layers.flatMap((l) => layerParams(`compositions/${model.activeComposition}/layers/${l.id}`, l)) : clipParams(sh)).map((p) => ({ p, label: optionLabel(p, sh.name) })))
    .filter(({ p }) => (p.animated || p.path === model.graphPath) && !paths.includes(p.path));
  const drop = (path: string) => { model.graphPaths.add(path); model.toggleGraphPath(path); };
  const add = choices.length > 0 && <select aria-label="Добавить кривую" value="" onChange={(e) => { if (e.target.value) model.toggleGraphPath(e.target.value); }}>
    <option value="">Добавить кривую…</option>
    {choices.map(({ p, label }) => <option key={p.path} value={p.path}>{label}</option>)}
  </select>;
  const legend = curves.map(({ path, name, ref, color, styles }) => <div key={path} className={`graph-legend ${path === active?.path ? 'cur' : ''}`} data-curve={path} style={{ '--c': color } as React.CSSProperties}>
    <button type="button" className={model.graphPath === path ? 'on' : ''} onClick={() => { model.graphPath = path; model.changed(); }} title={ref.inst ? `${name} · ${getSpec(ref.kind, ref.type)?.label}` : name}>
      <i className="gl-dot" />{curves.some((c) => c.ref.layer !== ref.layer || c.ref.shot !== ref.shot) && !ref.inst ? name : paramTitle(doc, path)}
      {styles.length > 1 && styles.map((s, i) => <span key={i} style={{ color: s.color }}> {(ref.spec?.type === 'color' ? 'RGB' : 'XYZ')[i]}</span>)}
    </button>
    <button type="button" className="gl-x" aria-label={`Скрыть кривую ${name}`} onClick={() => drop(path)}><Icon name="close" size={12} /></button>
  </div>);
  const strip = last && <KeyStrip compact stacked={!!host} model={model} found={selFound} refs={selRefs} origin={host?.montage ? 0 : host?.labelFrom ?? keySpan(doc, last.path)?.[0] ?? 0} originHint={host?.montage ? 'время на монтажной шкале' : 'от начала шота'} />;

  const plot = (
    <div className="scroller" ref={scroller} onContextMenu={(e) => model.openMenu(e, 'sceneTimeline')}>
      <div className="content" style={{ width, height }}>
        <canvas className="bg" ref={canvas} />
        <div className="layer" style={{ width, height }}>
          {!host && <div style={{ position: 'absolute', left: 0, top: 0, width, height: GTOP, cursor: 'ew-resize' }} onMouseDown={scrub} aria-label="Линейка времени" />}
          {/* пустое место: рамка выделения, двойной клик — ключ */}
          <div className="keys-bg" style={{ position: 'absolute', left: 0, top: GTOP, width, height: height - GTOP }} onMouseDown={onBg} onDoubleClick={onBgDouble}
            aria-label={host ? 'Поле графика' : 'Ключи'} />
          {curves.flatMap(({ path, name, keys, styles }) => keys.flatMap(({ k, t, c }) => c.map((cv, ci) => {
            const cy = vy(cv);
            if (cy < GTOP - 1 || cy > height) return null;
            const on = selected.has(kid(path, k.id));
            return <span key={`${path}:${k.id}:${ci}`} role="button" tabIndex={-1} aria-label={`Ключ на графике ${name}`} aria-pressed={on}
              className={`gk ${on ? 'sel' : ''} ${k.ease === 'hold' ? 'hold' : k.ease === 'linear' ? 'linear' : 'curve'}`}
              style={{ left: x(t), top: cy, borderColor: styles[ci]!.color }}
              title={`${EASE_LABEL[k.ease]} · ${cv.toFixed(3)} · двойной клик — править`}
              onMouseDown={(e) => { e.currentTarget.focus({ preventScroll: true }); dragKey(e, path, k, ci); }}
              onContextMenu={(e) => { if (!on) setKeys(model, [{ path, id: k.id }]); model.openMenu(e, 'key'); }}
              onDoubleClick={(e) => { e.stopPropagation(); model.seek(t); editKey(path, k.id, e.currentTarget); }} />;
          })))}
          {curves.flatMap(({ path, styles, geoms }) => geoms.map(({ g: h, ci }) => {
            const cy = vy(h.v);
            if (cy < GTOP || cy > height) return null;
            return <span key={`${path}:${h.key.key.id}:${h.kind}:${ci}`} role="button"
              aria-label={`Ручка ${h.kind === 'in' ? 'входа' : 'выхода'} ${ci}`} className="gh"
              style={{ left: x(h.t), top: cy, borderColor: styles[ci]!.color }}
              title="Тянуть — форма кривой; Alt — разорвать с парной ручкой"
              onMouseDown={(e) => dragHandle(e, path, h, ci)} />;
          }))}
          {box && <div className="select-box" style={{ left: Math.min(box.x0, box.x1), top: Math.min(box.y0, box.y1), width: Math.abs(box.x1 - box.x0), height: Math.abs(box.y1 - box.y0) }} />}
          {model.snapHit && <SnapGuide hit={model.snapHit} left={x(model.snapHit.t)} height={height} />}
          <Playhead bare={!!host} model={model} headRef={head} origin={o} />
        </div>
      </div>
      {!curves.length && <div className="graph-empty">{host ? 'Щёлкни параметр в списке выше — здесь будет его кривая' : 'Добавь кривую из списка или открой параметр из инспектора.'}</div>}
    </div>
  );
  if (host) {
    const icon = (name: Parameters<typeof Icon>[0]['name'], label: string, run: () => void, off = false) => <button className="mini icon" aria-label={label} title={label} disabled={off} onClick={run}><Icon name={name} size={14} /></button>;
    return (
      <div className="graph-body" style={{ gridTemplateColumns: `${host.left + namesW}px minmax(0, 1fr)` }}>
        <div className="graph-side" ref={side}>
          <header><b>Graph Editor</b>
            {fit && icon('scale', 'Автомасштаб значений', () => setFit(null))}
            {icon('fit', 'Вписать клип в график', fitClip, !span)}
            {icon('viewspan', 'График к выделению', fitSelection, !selFound.length)}
            {icon('popout', 'Вынести график отдельной панелью', () => { void model.detachGraph(); })}
            {icon('down', 'Свернуть график', () => { const back = side.current?.closest('.tl-stack')?.querySelector<HTMLElement>('.graph-toggle'); model.closeGraphDock(); back?.focus({ preventScroll: true }); })}
          </header>
          <div className="graph-side-body">{legend}{strip}{add}</div>
        </div>
        {plot}
        {popover.node}
      </div>
    );
  }
  return (
    <section className="timeline scene graph-panel" data-area="keys" aria-label="Graph editor">
      <div className="toolbar">
        <strong className="small">{shot ? shot.name : 'Нет шота под плейхедом'}</strong>
        {/* тип, время, значение, режим ручек — только пока что-то выделено; в той же строке, поэтому график не сдвигается */}
        {strip}{last && <KeyOperations model={model} />}
        <button className={model.snap ? 'on' : ''} title="Shift при перетаскивании — без снапа" onClick={() => { model.snap = !model.snap; model.changed(); }}>Снап ¼ доли</button>
        {!last && <div className="grow" />}
        {span && <button className="ghost" title="Весь клип (шот) в кадре: масштаб по времени и по значению. Ключи и кривые не меняются" onClick={fitClip}>Показать весь клип</button>}
        {last && <button onClick={fitSelection}>К выделению</button>}
        {fit && <button onClick={() => setFit(null)}>Автомасштаб значений</button>}
      </div>
      <div className="body">
        <div className="names"><div className="graph-names"><div style={{ height: 24 }} />{add}{legend}</div></div>
        {plot}
      </div>
      {popover.node}
    </section>
  );
}

/** Место графика под строками ключей: граница, за которую тянут высоту, и сам график. available — высота всей панели. */
export function GraphDock({ model, host, available, ready }: { model: AppModel; host: GraphHost; available: number; /** Панель уже разложена и измерена. */ ready: boolean }) {
  // над графиком всегда остаются линейка и пара строк ключей; «Фокус Velocity» — почти вся панель
  const max = Math.max(110, available - (host.montage ? 112 : 84) - (model.velocityFocus ? 0 : 2 * ROW_H));
  // в низкой панели над графиком не осталось бы ни одной строки: на время графика панель чуть выше
  const node = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = node.current, stack = el?.closest<HTMLElement>('.tl-stack');
    if (!el || !stack || model.velocityFocus) return;
    let undo: (() => void) | undefined;
    const fit = () => { const lack = (host.montage ? 112 : 84) + 4 * ROW_H + Math.min(model.graphDockH, 170) - stack.clientHeight; if (lack > 0) undo = model.dock?.grow(stack, lack); };
    // график раскрыли в готовой панели — она растёт в том же кадре, строки не дёргаются; панель только появилась («Монтаж» ↔ «Сцена») — ждём раскладку
    let raf = 0;
    if (ready) fit(); else raf = winOf(el).requestAnimationFrame(fit);
    return () => { winOf(el).cancelAnimationFrame(raf); undo?.(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const h = model.velocityFocus ? max : Math.max(110, Math.min(max, model.graphDockH));
  const drag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const node = e.currentTarget, y0 = e.clientY;
    node.setPointerCapture(e.pointerId);
    const to = (ev: PointerEvent) => Math.max(110, Math.min(max, h + y0 - ev.clientY));
    const move = (ev: PointerEvent) => model.setGraphDockH(to(ev), false);
    node.addEventListener('pointermove', move);
    const up = (ev: PointerEvent) => { node.removeEventListener('pointermove', move); if (ev.clientY !== y0) model.setGraphDockH(to(ev)); };
    node.addEventListener('pointerup', up, { once: true });
  };
  return (
    <section ref={node} className="graph-dock" data-area="keys" aria-label="График в таймлайне" style={{ height: h }}>
      <div className="graph-resize" role="separator" aria-orientation="horizontal" aria-label="Высота графика" aria-valuenow={h} aria-valuemin={110} aria-valuemax={max} tabIndex={0} title="Потяни, чтобы изменить высоту графика" onPointerDown={drag}
        onKeyDown={(e) => { if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return; e.preventDefault(); e.stopPropagation(); model.setGraphDockH(Math.min(max, h + (e.key === 'ArrowUp' ? 12 : -12))); }} />
      <GraphEditor model={model} host={host} />
    </section>
  );
}
