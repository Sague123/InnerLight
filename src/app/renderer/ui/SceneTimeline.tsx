import { Icon as ControlIcon } from './Icons.js';
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LayerT, LocalAudioT } from '../../../core/schema.js';
import { resolveTime, timeContext } from '../../../core/time.js';
import type { AppModel } from '../model.js';
import { clampZoom, gridTicks, isMediaDrag } from '../timeline-math.js';
import { findKeys, type KeyRef } from '../keys-edit.js';
import { layerTree, type TreeRow } from '../key-tree.js';
import { fitSpan } from '../graph-math.js';
import { useModel } from './App.js';
import { SnapGuide } from './SnapGuide.js';
import { sceneShot } from './Layers.js';
import { isParticleLayer } from '../particles/editor-state.js';
import { KeyOperations } from './KeyOperations.js';
import { Playhead, syncPlayhead } from './PlayheadTime.js';
import { Ruler, useRulerDraw } from './Ruler.js';
import { HeadTools } from './TimelineHead.js';
import { useWheelZoom, ZoomMenu } from './Zoom.js';
import { KeyStrip } from './KeyStrip.js';
import { GraphDock, type GraphHost } from './GraphEditor.js';
import { startKeyBox, type Box } from './key-gestures.js';
import { useKeyPopover } from './KeyPopover.js';
import { addKeyInRow, keysInBox, NamesResize, TreeKeys, TreeName, TreeTools, useNamesScroll, useNamesWidth, type PlacedRow } from './TreeRows.js';
import { allWindows, winOf } from '../host-windows.js';

interface Row { id: string; kind: 'ruler' | 'layer' | 'tree' | 'sound'; sound?: LocalAudioT; h: number; label: string; layer?: LayerT; tree?: TreeRow }

/** Таймлайн «Сцены» и открытой композиции: слои, их ключи, поведения и выражения; под ними раскрывается график. */
export function SceneTimeline({ model }: { model: AppModel }) {
  useModel(model);
  const doc = model.doc!;
  const shot = sceneShot(model);
  const scroller = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), head = useRef<HTMLDivElement>(null), names = useRef<HTMLDivElement>(null);
  useWheelZoom(scroller, model);
  useEffect(() => {
    const sc = scroller.current; if (!sc) return;
    const key = model.compositionViewKey, saved = model.timelineScroll.get(key);
    if (saved) { sc.scrollLeft = saved.left; sc.scrollTop = saved.top; }
    const remember = () => model.timelineScroll.set(key, { left: sc.scrollLeft, top: sc.scrollTop });
    sc.addEventListener('scroll', remember);
    return () => { sc.removeEventListener('scroll', remember); };
  }, [model]);
  // видимая область для шапки: читает и ставит масштаб/прокрутку, документ не трогает
  useEffect(() => {
    const sc = scroller.current; if (!sc) return;
    const get = (): [number, number] => [sc.scrollLeft / model.zoom, (sc.scrollLeft + sc.clientWidth) / model.zoom];
    model.views.scene = { get, set: (a, b) => { model.zoom = clampZoom(sc.clientWidth / (b - a)); model.changed(); winOf(sc).requestAnimationFrame(() => { sc.scrollLeft = a * model.zoom; model.emitView(); }); } };
    const emit = () => model.emitView();
    sc.addEventListener('scroll', emit);
    const ro = new ResizeObserver(emit); ro.observe(sc);
    emit();
    return () => { sc.removeEventListener('scroll', emit); ro.disconnect(); if (model.views.scene?.get === get) delete model.views.scene; };
  }, [model]);
  useEffect(() => { model.emitView(); }, [model, model.zoom]);
  /** Рамка выделения (в координатах контента). */
  const [box, setBox] = useState<Box | null>(null);
  const [bodyH, setBodyH] = useState(200), [stackH, setStackH] = useState(0);
  const stack = useRef<HTMLDivElement>(null);
  const popover = useKeyPopover(model), namesW = useNamesWidth(model);
  const tc = timeContext(doc), comp = model.composition;

  const rows: Row[] = [{ id: 'ruler', kind: 'ruler', h: 24, label: 'Время' }];
  const keep = new Set(model.graphOpen && model.graphPath ? [model.graphPath] : []);
  if (shot) for (const l of shot.layers) {
    rows.push({ id: l.id, kind: 'layer', h: comp?.kind === '2d' ? 38 : 26, label: l.name, layer: l });
    if (!model.expanded.has(l.id)) continue;
    const base = model.activeComposition ? `compositions/${model.activeComposition}/layers/${l.id}` : `shots/${shot.id}/layers/${l.id}`;
    for (const tree of layerTree(base, l, 1, { all: model.treeAll, closed: model.treeClosed, keep })) rows.push({ id: tree.id, kind: 'tree', h: tree.h, label: tree.label, layer: l, tree });
  }
  for (const a of comp?.audio ?? []) rows.push({ id: `sound:${a.id}`, kind: 'sound', h: 26, label: a.name, sound: a });
  const top: Record<string, number> = {};
  let y = 0;
  for (const r of rows) { top[r.id] = y; y += r.h; }
  const height = Math.max(y, bodyH);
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
  const graphEnd = (model.activeComposition ? comp?.duration : undefined) ?? doc.comp.duration;
  const width = Math.max(1, graphEnd * model.zoom);
  const placed: PlacedRow[] = rows.flatMap((r) => (r.tree ? [{ row: r.tree, top: top[r.id]!, from: span?.[0] ?? 0, to: span?.[1] ?? comp?.duration ?? 0, strict: false, prefix: '', locked: false, origin: span?.[0] ?? 0 }] : []));

  useNamesScroll(names, scroller);
  const ruler = useRulerDraw(scroller);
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
    if (span) {
      g.fillStyle = 'rgba(0,0,0,0.32)';
      g.fillRect(0, 0, Math.max(0, X(span[0])), height);
      g.fillRect(X(span[1]), 0, w, height);
    }
    for (const r of rows) { g.fillStyle = r.kind === 'layer' ? '#2A2D33' : '#22252A'; g.fillRect(0, top[r.id]! + r.h - 1, w, 1); }
    const ticks = gridTicks(doc.grid, Math.max(0, t0), Math.min(graphEnd, t1));
    const beatPx = (60 / doc.grid.bpm) * model.zoom;
    g.font = '11px "JetBrains Mono", monospace';
    for (const k of ticks) {
      if (!k.major && beatPx < 8) continue;
      g.fillStyle = k.major ? '#3A3E46' : '#26292F';
      g.fillRect(Math.round(X(k.t)), 0, 1, height);
    }
    ruler.draw({ grid: doc.grid, zoom: model.zoom, end: graphEnd, height: 24, ...(span ? { extra: (rg: CanvasRenderingContext2D, rx: (t: number) => number) => { rg.fillStyle = 'rgba(0,0,0,0.32)'; rg.fillRect(0, 0, Math.max(0, rx(span[0])), 24); rg.fillRect(rx(span[1]), 0, w, 24); } } : {}) });
  }, [doc, model, model.zoom, rows, top, height, span, graphEnd]);

  useLayoutEffect(draw);
  useEffect(() => {
    const sc = scroller.current!;
    const onScroll = () => draw();
    sc.addEventListener('scroll', onScroll);
    const ro = new ResizeObserver(() => { setBodyH(sc.clientHeight); draw(); });
    ro.observe(sc);
    return () => { sc.removeEventListener('scroll', onScroll); ro.disconnect(); };
  }, [draw]);
  useEffect(() => {
    const node = stack.current!;
    const ro = new ResizeObserver(() => setStackH(node.clientHeight));
    ro.observe(node);
    return () => ro.disconnect();
  }, []);
  useEffect(() => model.onTick((t) => {
    const sc = scroller.current;
    syncPlayhead(head.current, sc, model, t); syncPlayhead(ruler.capRef.current, sc, model, t);
    if (sc && model.playing) { const px = t * model.zoom; if (px > sc.scrollLeft + sc.clientWidth - 40 || px < sc.scrollLeft) sc.scrollLeft = px - 80; }
  }), [model, model.zoom]);
  // при смене шота — прокрутить к нему
  const shotId = shot?.id;
  useEffect(() => {
    const sc = scroller.current;
    if (!model.activeComposition && sc && span && (x(span[0]) < sc.scrollLeft || x(span[1]) > sc.scrollLeft + sc.clientWidth)) sc.scrollLeft = Math.max(0, x(span[0]) - 40);
  }, [shotId]); // eslint-disable-line react-hooks/exhaustive-deps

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
  const startBox = (e: React.MouseEvent) => startKeyBox(model, e, at, setBox, (b) => keysInBox(model, placed, b, model.zoom));
  const selFound = findKeys(doc, model.selectedKeys);
  const selRefs: KeyRef[] = selFound.map((f) => ({ path: f.path, id: f.key.id }));
  const strip = selFound.length > 0 && !model.graphDock; // график раскрыт — настройки ключа слева от него
  const host: GraphHost = { main: scroller, left: 0, montage: false };
  const selectOwner = (l: LayerT | undefined) => { if (l && shot) model.select({ kind: 'layer', shot: shot.id, id: l.id }); };
  return (
    <div className="tl-stack" ref={stack}>
    <section className={`timeline scene ${local2d ? 'local-2d' : ''}`} data-area="keys" aria-label="Таймлайн слоёв">
      <div className="toolbar">
        <strong className="small">{shot ? shot.name : 'Нет шота под плейхедом'}</strong>
        {strip && <KeyStrip compact model={model} found={selFound} refs={selRefs} origin={span?.[0] ?? 0} originHint="от начала шота" />}
        {selFound.length > 0 && <KeyOperations model={model} />}
        <button className={`mini icon ${model.snap ? 'on' : ''}`} aria-label="Снап ¼ доли" aria-pressed={model.snap} title="Снап к ¼ доли, меткам и ключам · Shift при перетаскивании — без снапа" onClick={() => { model.snap = !model.snap; model.changed(); }}><ControlIcon name="magnet" /></button>
        {!strip && <div className="grow" />}
        {span && <button className="mini icon" aria-label="Показать весь клип" title="Показать весь клип: шот по ширине. Ключи и кривые не меняются"
          onClick={() => { const sc = scroller.current!, f = fitSpan([span[0], span[1]], sc.clientWidth); model.zoom = f.zoom; model.changed(); winOf(sc).requestAnimationFrame(() => { sc.scrollLeft = f.scrollLeft; sc.scrollTop = 0; }); }}><ControlIcon name="fit" /></button>}
        <HeadTools>
          <ZoomMenu model={model} />
          {span && <button className="ghost small" title="Весь шот по ширине" onClick={() => { const sc = scroller.current!; model.zoom = clampZoom((sc.clientWidth - 60) / (span[1] - span[0])); model.changed(); winOf(sc).requestAnimationFrame(() => { sc.scrollLeft = span[0] * model.zoom - 30; }); }}>По шоту</button>}
        </HeadTools>
      </div>
      <div className="body" style={{ gridTemplateColumns: `${namesW}px minmax(0, 1fr)` }}>
        <NamesResize model={model} left={0} width={namesW} />
        <div className={`names ${namesW < 214 ? 'narrow' : ''}`} ref={names} onContextMenu={(e) => model.openMenu(e, 'sceneTimeline')}>
          {rows.map((r) => {
            if (r.kind === 'ruler') return <div key={r.id} className="n-ruler" style={{ height: r.h }}><TreeTools model={model} /></div>;
            if (r.tree) return <TreeName key={r.id} model={model} placed={placed.find((p) => p.row === r.tree)!} onEdit={popover.open} selectOwner={() => selectOwner(r.layer)} />;
            if (r.kind === 'sound') return <div key={r.id} className="n-sound" style={{ height: r.h }}><span className="quiet">♪ {r.label}</span></div>;
            const l = r.layer!, open = model.expanded.has(l.id);
            return (
              <div key={r.id} style={{ height: r.h }} className={`n-layer ${model.isSelected(layerRef(l)) ? 'sel' : ''}`}
                onClick={(e) => model.pick(layerRef(l), model.pickMode(e), layerOrder)}
                onContextMenu={(e) => { if (shot) model.openMenu(e, 'layer', layerRef(l)); }} onDoubleClick={() => openNested(l)}
                title={model.nestedOf(l) ? 'Двойной клик — открыть композицию; Ctrl/Shift — выделить несколько' : isParticleLayer(l.type) ? 'Двойной клик — редактор частиц' : undefined}>
                <button className="caret" aria-expanded={open} aria-label={`${open ? 'Свернуть' : 'Развернуть'} слой ${l.name}`} onDoubleClick={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); if (!open && !model.isSelected(layerRef(l))) model.select(layerRef(l)); model.toggleRow('expanded', l.id); }}><ControlIcon name={open ? 'down' : 'right'} size={12} /></button>{r.label}
              </div>
            );
          })}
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
            <Ruler model={model} canvasRef={ruler.canvasRef} capRef={ruler.capRef} width={width} height={24} onScrub={scrub} />
            <canvas className="bg" ref={canvas} />
            <div className="layer" style={{ width, height }}>
              {/* пустое место: рамка выделения, двойной клик — ключ */}
              <div className="keys-bg" style={{ position: 'absolute', left: 0, top: 24, width, height: height - 24 }} onMouseDown={startBox} onDoubleClick={(e) => addKeyInRow(model, placed, at(e), e.shiftKey)}
                aria-label="Ключи" title="Рамка — выделить ключи (Shift — добавить), двойной клик — новый ключ" />
              {rows.map((r) => {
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
                return null;
              })}
              <TreeKeys model={model} rows={placed} zoom={model.zoom} clamp={false} onEdit={popover.open} />
              {box && <div className="select-box" style={{ left: Math.min(box.x0, box.x1), top: Math.min(box.y0, box.y1), width: Math.abs(box.x1 - box.x0), height: Math.abs(box.y1 - box.y0) }} />}
              {model.snapHit && <SnapGuide hit={model.snapHit} left={x(model.snapHit.t)} height={height} />}
              <Playhead bare model={model} headRef={head} />
            </div>
          </div>
        </div>
      </div>
    </section>
    {model.graphDock && <GraphDock model={model} host={host} available={stackH || 400} ready={stackH > 0} />}
    {popover.node}
    </div>
  );
}
