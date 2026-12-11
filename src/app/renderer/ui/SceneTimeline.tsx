import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { EASES, evalContext, evaluateParam } from '../../../core/evaluate.js';
import { getSpec, type ParamSpec } from '../../../core/registry.js';
import type { KeyT, LayerT, ParamT, ProjectDoc, ShotT, ValueT } from '../../../core/schema.js';
import { resolveTime, timeContext } from '../../../core/time.js';
import type { AppModel } from '../model.js';
import { paramRef } from '../params.js';
import { gridTicks, retime, snapTime, valueRange } from '../timeline-math.js';
import { useModel } from './App.js';
import { sceneShot } from './Layers.js';

interface Row { id: string; kind: 'ruler' | 'layer' | 'param' | 'hint'; h: number; label: string; layer?: LayerT; path?: string; param?: ParamT; spec?: ParamSpec }

const EASE_LABEL: Record<KeyT['ease'], string> = { linear: 'Линейно', ease: 'Плавно', 'ease-in': 'Разгон', 'ease-out': 'Торможение', anticipate: 'С замахом', overshoot: 'С перелётом', hold: 'Ступенька' };
const AXIS = ['#FF6B6B', '#6BD66B', '#4C8DFF'];

/** Параметры слоя, которые показываются на таймлайне: анимированные и открытый в graph editor. */
function paramRows(shot: ShotT, layer: LayerT, graphPath: string | null): Row[] {
  const out: Row[] = [];
  const base = `shots/${shot.id}/layers/${layer.id}`;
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

const comps = (v: ValueT): number[] => typeof v === 'number' ? [v] : Array.isArray(v) ? v : typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16) / 255) : [];
const fromComps = (orig: ValueT, c: number[]): ValueT => typeof orig === 'number' ? c[0]! : Array.isArray(orig) ? c : '#' + c.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, '0')).join('').toUpperCase();

/** Таймлайн «Сцены»: слои шота, их ключи, поведения и выражения; переключается в graph editor. */
export function SceneTimeline({ model }: { model: AppModel }) {
  useModel(model);
  const doc = model.doc!;
  const shot = sceneShot(model);
  const scroller = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), head = useRef<HTMLDivElement>(null), names = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ path: string; id: string; t: number; v?: ValueT } | null>(null);
  const [bodyH, setBodyH] = useState(200);
  const graph = model.graphOpen;
  const tc = timeContext(doc);

  const rows: Row[] = [{ id: 'ruler', kind: 'ruler', h: 24, label: 'Такты' }];
  if (shot) for (const l of shot.layers) {
    rows.push({ id: l.id, kind: 'layer', h: 26, label: l.name, layer: l });
    if (model.expanded.has(l.id)) {
      const pr = paramRows(shot, l, model.graphPath);
      rows.push(...(pr.length ? pr : [{ id: `${l.id}:hint`, kind: 'hint' as const, h: 22, label: 'нет анимации' }]));
    }
  }
  const top: Record<string, number> = {};
  let y = 0;
  for (const r of rows) { top[r.id] = y; y += r.h; }
  const height = graph ? Math.max(bodyH, 120) : y;
  const width = Math.max(1, doc.comp.duration * model.zoom);
  const x = (t: number) => t * model.zoom;
  const span = shot ? [resolveTime(tc, shot.start), resolveTime(tc, shot.end)] as const : null;

  // graph editor: данные выбранного параметра
  const gref = graph && model.graphPath ? paramRef(doc, model.graphPath) : null;
  const gparam = gref?.param;
  const GTOP = 24, GH = height - GTOP - 10;
  const graphData = (() => {
    if (!gref || !gparam || !span) return null;
    const ctx = evalContext(doc);
    const bare: ParamT = { ...gparam, behaviors: [], expr: null };
    const keys = gparam.keys.map((k) => ({ k, t: resolveTime(tc, k.time), c: comps(k.v) }));
    const vals = keys.flatMap((k) => k.c);
    const t0 = Math.min(span[0], ...keys.map((k) => k.t)), t1 = Math.max(span[1], ...keys.map((k) => k.t));
    for (let i = 0; i <= 80; i++) vals.push(...comps(evaluateParam(ctx, bare, t0 + ((t1 - t0) * i) / 80, gref.path)));
    const [lo, hi] = valueRange(vals);
    return { ctx, bare, keys, lo, hi };
  })();
  const vy = (v: number) => (graphData ? GTOP + (1 - (v - graphData.lo) / (graphData.hi - graphData.lo)) * GH : 0);
  const yv = (py: number) => (graphData ? graphData.lo + (1 - (py - GTOP) / GH) * (graphData.hi - graphData.lo) : 0);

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
    if (!graph) for (const r of rows) { g.fillStyle = r.kind === 'layer' ? '#2A2D33' : '#22252A'; g.fillRect(0, top[r.id]! + r.h - 1, w, 1); }
    const ticks = gridTicks(doc.grid, Math.max(0, t0), Math.min(doc.comp.duration, t1));
    const beatPx = (60 / doc.grid.bpm) * model.zoom;
    g.font = '11px "JetBrains Mono", monospace';
    for (const k of ticks) {
      if (!k.major && beatPx < 8) continue;
      g.fillStyle = k.major ? '#3A3E46' : '#26292F';
      g.fillRect(Math.round(X(k.t)), 0, 1, height);
      if (k.major) { g.fillStyle = '#9AA0AA'; g.fillText(String(k.bar), Math.round(X(k.t)) + 4, 15); }
    }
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
    // кривые graph editor
    if (graph && graphData && gref) {
      g.strokeStyle = '#2F3238';
      for (let i = 0; i <= 4; i++) { const yy = GTOP + (GH * i) / 4; g.beginPath(); g.moveTo(0, yy); g.lineTo(w, yy); g.stroke(); g.fillStyle = '#6B7280'; g.fillText(yv(yy).toFixed(2), 4, yy - 3); }
      const n = comps(graphData.bare.value).length || 1;
      for (let ci = 0; ci < n; ci++) {
        g.strokeStyle = n === 1 ? '#E6E7EA' : AXIS[ci]!;
        g.lineWidth = 1.5;
        g.beginPath();
        for (let px = 0; px <= w; px += 2) {
          const t = (left + px) / model.zoom;
          const v = comps(evaluateParam(graphData.ctx, graphData.bare, t, gref.path))[ci] ?? 0;
          if (px === 0) g.moveTo(px, vy(v)); else g.lineTo(px, vy(v));
        }
        g.stroke();
      }
      g.lineWidth = 1;
    }
  }, [doc, model, model.zoom, rows, top, height, graph, graphData, gref, span]);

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
    if (head.current) head.current.style.left = `${t * model.zoom}px`;
    const sc = scroller.current;
    if (sc && model.playing) { const px = t * model.zoom; if (px > sc.scrollLeft + sc.clientWidth - 40 || px < sc.scrollLeft) sc.scrollLeft = px - 80; }
  }), [model, model.zoom]);
  // при смене шота — прокрутить к нему
  const shotId = shot?.id;
  useEffect(() => {
    const sc = scroller.current;
    if (sc && span && (x(span[0]) < sc.scrollLeft || x(span[1]) > sc.scrollLeft + sc.clientWidth)) sc.scrollLeft = Math.max(0, x(span[0]) - 40);
  }, [shotId]); // eslint-disable-line react-hooks/exhaustive-deps

  const timeAt = (clientX: number) => { const sc = scroller.current!; return (clientX - sc.getBoundingClientRect().left + sc.scrollLeft) / model.zoom; };
  const scrub = (e: React.MouseEvent) => {
    model.seek(timeAt(e.clientX));
    const move = (ev: MouseEvent) => model.seek(timeAt(ev.clientX));
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  const snap = (t: number, free: boolean) => (free || !model.snap ? Math.round(t * 1000) / 1000 : snapTime(doc.grid, t, 4));

  /** Перетаскивание ключа: по времени (таймлайн) или по времени и значению (graph editor, компонента ci). */
  const startKeyDrag = (e: React.MouseEvent, path: string, k: KeyT, ci?: number) => {
    e.stopPropagation();
    e.preventDefault();
    model.selectedKey = { path, id: k.id };
    model.changed();
    const t0 = resolveTime(tc, k.time), x0 = e.clientX, y0 = e.clientY;
    const c0 = comps(k.v);
    let cur: { t: number; v?: ValueT } = { t: t0 };
    const move = (ev: MouseEvent) => {
      const t = snap(t0 + (ev.clientX - x0) / model.zoom, ev.shiftKey);
      let v: ValueT | undefined;
      if (ci !== undefined && graphData) {
        const c = [...c0];
        c[ci] = Math.round((yv(vy(c0[ci]!) + (ev.clientY - y0))) * 1000) / 1000;
        v = fromComps(k.v, c);
      }
      cur = { t, ...(v !== undefined ? { v } : {}) };
      setDrag({ path, id: k.id, ...cur });
    };
    const up = () => {
      window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
      setDrag(null);
      const moved = Math.abs(cur.t - t0) > 1e-6;
      if (cur.v !== undefined) model.dispatch([{ type: 'set_key', target: path, key: { id: k.id, time: moved ? retime(doc, k.time, cur.t) : k.time, v: cur.v } }], 'ключ');
      else if (moved) model.dispatch([{ type: 'move_key', target: path, key: k.id, time: retime(doc, k.time, cur.t) }], 'сдвиг ключа');
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  const keyX = (path: string, k: KeyT) => x(drag && drag.path === path && drag.id === k.id ? drag.t : resolveTime(tc, k.time));

  const sel = model.selectedKey;
  const selKey = sel ? paramRef(doc, sel.path)?.param?.keys.find((k) => k.id === sel.id) : undefined;
  return (
    <section className="timeline scene" aria-label="Таймлайн слоёв">
      <div className="toolbar">
        <strong className="small">{shot ? shot.name : 'Нет шота под плейхедом'}</strong>
        <button className={graph ? 'on' : ''} title="Graph editor · G" onClick={() => { model.graphOpen = !graph; if (!model.graphPath && sel) model.graphPath = sel.path; model.changed(); }}>Graph editor</button>
        {selKey && sel && <>
          <span className="quiet small">Ключ:</span>
          <select aria-label="Кривая ключа" value={selKey.ease} title="Кривая до следующего ключа" onChange={(e) => model.dispatch([{ type: 'set_key', target: sel.path, key: { id: selKey.id, time: selKey.time, v: selKey.v, ease: e.target.value as KeyT['ease'] } }], 'кривая')}>
            {(Object.keys(EASES) as KeyT['ease'][]).map((k) => <option key={k} value={k}>{EASE_LABEL[k]}</option>)}
          </select>
          <button className="ghost" onClick={() => model.seek(resolveTime(tc, selKey.time))}>К ключу</button>
          <button className="ghost" aria-label="Удалить ключ" title="Delete" onClick={() => { model.dispatch([{ type: 'delete_key', target: sel.path, key: selKey.id }], 'удалить ключ'); model.selectedKey = null; }}>Удалить</button>
        </>}
        <button className={model.snap ? 'on' : ''} title="Shift при перетаскивании — без снапа" onClick={() => { model.snap = !model.snap; model.changed(); }}>Снап ¼ доли</button>
        <div className="grow" />
        {span && <button className="ghost" onClick={() => { const sc = scroller.current!; model.zoom = Math.max(10, Math.min(800, (sc.clientWidth - 60) / (span[1] - span[0]))); model.changed(); requestAnimationFrame(() => { sc.scrollLeft = span[0] * model.zoom - 30; }); }}>По шоту</button>}
        <input type="range" aria-label="Масштаб таймлайна" min={10} max={800} value={model.zoom} style={{ width: 140 }} onChange={(e) => { model.zoom = Number(e.target.value); model.changed(); }} />
      </div>
      <div className="body">
        <div className="names" ref={names}>
          {graph ? (
            <div className="graph-names">
              <div style={{ height: 24 }} />
              {gref ? <>
                <div className="small" style={{ fontWeight: 600 }}>{gref.layer?.name}</div>
                <div className="small">{gref.spec?.label}</div>
                {comps(gref.param?.value ?? 0).length > 1 && comps(gref.param!.value).map((_, i) => <div key={i} className="small mono" style={{ color: AXIS[i] }}>{gref.spec?.type === 'color' ? 'RGB'[i] : 'XYZ'[i]}</div>)}
                {!gparam?.keys.length && <div className="small quiet">нет ключей</div>}
              </> : <div className="small quiet" style={{ whiteSpace: 'normal' }}>Выбери параметр: клик по строке параметра или ⋯ → «Открыть в graph editor».</div>}
            </div>
          ) : rows.map((r) => (
            <div key={r.id} style={{ height: r.h }} className={`n-${r.kind} ${r.path && r.path === model.graphPath ? 'graph' : ''} ${r.layer && model.selection?.kind === 'layer' && model.selection.id === r.layer.id ? 'sel' : ''}`}
              onClick={() => {
                if (r.kind === 'layer' && r.layer && shot) { model.expanded.has(r.layer.id) ? model.expanded.delete(r.layer.id) : model.expanded.add(r.layer.id); model.select({ kind: 'layer', shot: shot.id, id: r.layer.id }); }
                if (r.kind === 'param' && r.path) { model.graphPath = r.path; model.changed(); }
              }}
              onDoubleClick={() => { if (r.kind === 'param' && r.path) { model.graphPath = r.path; model.graphOpen = true; model.changed(); } }}
              title={r.kind === 'param' ? 'Клик — выбрать для graph editor, двойной — открыть его' : undefined}>
              {r.kind === 'layer' ? <><span className="caret">{model.expanded.has(r.layer!.id) ? '▾' : '▸'}</span>{r.label}</> : r.kind === 'param' ? <span className="pname">{r.label}</span> : r.kind === 'hint' ? <span className="quiet pname">{r.label}</span> : r.label}
            </div>
          ))}
        </div>
        <div className="scroller" ref={scroller}>
          <div className="content" style={{ width, height }}>
            <canvas className="bg" ref={canvas} />
            <div className="layer" style={{ width, height }}>
              <div style={{ position: 'absolute', left: 0, top: 0, width, height: 24, cursor: 'ew-resize' }} onMouseDown={scrub} aria-label="Линейка тактов" />
              {!graph && rows.map((r) => {
                if (r.kind === 'layer' && r.layer && shot) {
                  // сводка ключей слоя
                  const all = Object.values(r.layer.params).flatMap((p) => p.keys).concat(r.layer.stack.flatMap((i) => Object.values(i.params).flatMap((p) => p.keys)));
                  return all.map((k, i) => <span key={`${r.id}:${i}`} className="kdot" style={{ left: x(resolveTime(tc, k.time)), top: top[r.id]! + 9 }} />);
                }
                if (r.kind !== 'param' || !r.param || !r.path) return null;
                const path = r.path;
                return r.param.keys.map((k) => (
                  <span key={k.id} role="button" aria-label={`Ключ ${r.label}`} title={`${EASE_LABEL[k.ease]} · ${JSON.stringify(k.v)}`}
                    className={`kf ${sel?.path === path && sel.id === k.id ? 'sel' : ''} ${k.ease === 'hold' ? 'hold' : ''}`}
                    style={{ left: keyX(path, k), top: top[r.id]! + 5 }}
                    onMouseDown={(e) => startKeyDrag(e, path, k)}
                    onDoubleClick={() => model.seek(resolveTime(tc, k.time))} />
                ));
              })}
              {graph && graphData && gref && graphData.keys.flatMap(({ k, c }) => c.map((cv, ci) => {
                const dragging = drag && drag.path === gref.path && drag.id === k.id;
                const v = dragging && drag.v !== undefined ? comps(drag.v)[ci]! : cv;
                return <span key={`${k.id}:${ci}`} role="button" aria-label={`Ключ на графике ${ci}`} className={`gk ${sel?.path === gref.path && sel.id === k.id ? 'sel' : ''}`}
                  style={{ left: keyX(gref.path, k), top: vy(v), borderColor: c.length > 1 ? AXIS[ci] : undefined }}
                  title={`${EASE_LABEL[k.ease]} · ${v.toFixed(3)}`}
                  onMouseDown={(e) => startKeyDrag(e, gref.path, k, ci)} />;
              }))}
              <div className="playhead" ref={head} style={{ left: x(model.time) }} />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export type { ProjectDoc };
