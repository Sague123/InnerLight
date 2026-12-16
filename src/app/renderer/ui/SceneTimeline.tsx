import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { evalContext, evaluateParam } from '../../../core/evaluate.js';
import { getSpec, type ParamSpec } from '../../../core/registry.js';
import type { KeyT, LayerT, ParamT, ProjectDoc, ShotT, ValueT } from '../../../core/schema.js';
import { resolveTime, timeContext } from '../../../core/time.js';
import type { AppModel } from '../model.js';
import { paramRef } from '../params.js';
import { clampZoom, gridTicks, snapTime, valueRange } from '../timeline-math.js';
import { addKeyCommand, comps, dragHandleCommands, easeCommands, findKeys, handleGeoms, moveKeysCommands, PRESETS, scaleAround, shiftBy, type HandleGeom, type KeyRef } from '../keys-edit.js';
import type { SnapExclude } from '../snap.js';
import { useModel } from './App.js';
import { SnapGuide } from './SnapGuide.js';
import { sceneShot } from './Layers.js';
import { useWheelZoom, ZoomSlider } from './Zoom.js';

interface Row { id: string; kind: 'ruler' | 'layer' | 'param' | 'hint'; h: number; label: string; layer?: LayerT; path?: string; param?: ParamT; spec?: ParamSpec }

const EASE_LABEL: Record<KeyT['ease'], string> = { bezier: 'По ручкам', linear: 'Линейно', ease: 'Плавно', 'ease-in': 'Разгон', 'ease-out': 'Торможение', anticipate: 'С замахом', overshoot: 'С перелётом', hold: 'Ступенька' };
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

type Cmd = Record<string, unknown>;
const kid = (path: string, id: string) => `${path}|${id}`;

/** Ключи параметра с применёнными (ещё не отправленными) set_key — для предпросмотра перетаскивания. */
function applyPending(param: ParamT, path: string, pending: Cmd[] | null): ParamT {
  if (!pending) return param;
  let keys = param.keys;
  for (const c of pending) {
    if (c.type !== 'set_key' || c.target !== path) continue;
    const k = c.key as Partial<KeyT> & { id: string } & Record<string, unknown>;
    keys = keys.map((x) => {
      if (x.id !== k.id) return x;
      const n: Record<string, unknown> = { ...x };
      for (const [f, val] of Object.entries(k)) { if (val === null) delete n[f]; else if (val !== undefined) n[f] = val; }
      return n as KeyT;
    });
  }
  return { ...param, keys };
}

/** Таймлайн «Сцены»: слои шота, их ключи, поведения и выражения; переключается в graph editor. */
export function SceneTimeline({ model, graph = false }: { model: AppModel; graph?: boolean }) {
  useModel(model);
  const doc = model.doc!;
  const shot = sceneShot(model);
  const scroller = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), head = useRef<HTMLDivElement>(null), names = useRef<HTMLDivElement>(null);
  useWheelZoom(scroller, model);
  /** Команды перетаскивания, ещё не отправленные: по ним рисуется предпросмотр. */
  const [pending, setPending] = useState<Cmd[] | null>(null);
  /** Рамка выделения (в координатах контента). */
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [bodyH, setBodyH] = useState(200);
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
  const height = graph ? Math.max(bodyH, 120) : Math.max(y, bodyH);
  const width = Math.max(1, doc.comp.duration * model.zoom);
  const x = (t: number) => t * model.zoom;
  const span = shot ? [resolveTime(tc, shot.start), resolveTime(tc, shot.end)] as const : null;
  const selected = new Set(model.selectedKeys.map((k) => kid(k.path, k.id)));
  const pendingTime = new Map<string, number>();
  for (const c of pending ?? []) if (c.type === 'set_key') { const k = c.key as KeyT; if (k.time) pendingTime.set(kid(c.target as string, k.id), resolveTime(tc, k.time)); }
  const keyT = (path: string, k: KeyT) => pendingTime.get(kid(path, k.id)) ?? resolveTime(tc, k.time);

  // graph editor: данные выбранного параметра (с предпросмотром перетаскивания)
  const gref = graph && model.graphPath ? paramRef(doc, model.graphPath) : null;
  const gparam = gref?.param ? applyPending(gref.param, gref.path, pending) : undefined;
  const GTOP = 24, GH = height - GTOP - 10;
  const graphData = (() => {
    if (!gref || !gparam || !span) return null;
    const ctx = evalContext(doc);
    const bare: ParamT = { ...gparam, behaviors: [], expr: null };
    const keys = gparam.keys.map((k) => ({ k, t: resolveTime(tc, k.time), c: comps(k.v) }));
    const vals = keys.flatMap((k) => k.c);
    const t0 = Math.min(span[0], ...keys.map((k) => k.t)), t1 = Math.max(span[1], ...keys.map((k) => k.t));
    for (let i = 0; i <= 80; i++) vals.push(...comps(evaluateParam(ctx, bare, t0 + ((t1 - t0) * i) / 80, gref.path)));
    // ручки выделенных ключей тоже должны помещаться
    const geoms = gref.param ? findKeys(doc, model.selectedKeys.filter((r) => r.path === gref.path), { path: gref.path, param: gparam }).flatMap((f) => comps(f.key.v).flatMap((_, ci) => handleGeoms(f, ci).map((g) => ({ g, ci })))) : [];
    vals.push(...geoms.map(({ g }) => g.v));
    const [lo, hi] = valueRange(vals);
    return { ctx, bare, keys, lo, hi, geoms };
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
      // ручки выделенных ключей: линия от ключа к ручке
      g.lineWidth = 1;
      g.strokeStyle = '#8A8F98';
      for (const { g: h, ci } of graphData.geoms) {
        const kv = comps(h.key.key.v)[ci] ?? 0;
        g.beginPath(); g.moveTo(X(h.key.t), vy(kv)); g.lineTo(X(h.t), vy(h.v)); g.stroke();
      }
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

  /** Координаты мыши в контенте таймлайна. */
  const at = (ev: { clientX: number; clientY: number }) => { const sc = scroller.current!, r = sc.getBoundingClientRect(); return { px: ev.clientX - r.left + sc.scrollLeft, py: ev.clientY - r.top + sc.scrollTop }; };
  const timeAt = (clientX: number) => at({ clientX, clientY: 0 }).px / model.zoom;
  const scrub = (e: React.MouseEvent) => {
    model.seek(timeAt(e.clientX));
    const move = (ev: MouseEvent) => model.seek(timeAt(ev.clientX));
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  /** Куда прилипнет время: метки, края шотов и клипов, другие ключи шота, плейхед, отрезок — иначе шестнадцатые доли. */
  const snap = (t: number, free: boolean, o: { offsets?: number[]; exclude?: SnapExclude } = {}) => model.snapAt(t, { free, division: 4, keys: shot?.id ?? null, ...o });
  const setSel = (refs: KeyRef[]) => { model.selectedKeys = refs; model.changed(); };
  /** Общий жест: пока тянут — pending, отпустили — одна запись истории. */
  const gesture = (onMove: (ev: MouseEvent) => Cmd[] | null, label: string) => {
    let last: Cmd[] | null = null;
    const move = (ev: MouseEvent) => { last = onMove(ev); setPending(last); };
    const up = () => {
      window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
      model.endSnap();
      setPending(null);
      if (last?.length) model.dispatch(last, label);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  /**
   * Ключ под мышью: выделить (Shift — добавить/убрать), потом тянуть всю группу по времени (и по значению в graph editor).
   * Alt за крайний ключ группы — растянуть/сжать её во времени от другого края.
   */
  const startKeyDrag = (e: React.MouseEvent, path: string, k: KeyT, ci?: number) => {
    e.stopPropagation();
    e.preventDefault();
    const me = { path, id: k.id };
    let refs = model.selectedKeys;
    if (e.shiftKey) {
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
      const map = scale ? scaleAround(pivot, (nt - pivot) / (t0 - pivot)) : shiftBy(nt - t0);
      const dv = ci !== undefined && graphData ? { path, ci, dv: yv(vy(c0[ci]!) + (ev.clientY - y0)) - c0[ci]! } : undefined;
      return moveKeysCommands(doc, refs, map, dv);
    }, scale ? 'растянуть ключи' : refs.length > 1 ? 'сдвиг ключей' : 'ключ');
  };

  /** Ручка скорости в graph editor; Alt — разорвать с парной ручкой. */
  const startHandleDrag = (e: React.MouseEvent, h: HandleGeom, ci: number) => {
    e.stopPropagation();
    e.preventDefault();
    gesture((ev) => {
      const p = at(ev);
      return dragHandleCommands(doc, h, ci, p.px / model.zoom, yv(p.py), ev.altKey);
    }, 'ручка ключа');
  };

  /** Рамка по пустому месту: выделить ключи внутри (Shift — добавить). Щелчок без рамки — снять выделение. */
  const startBox = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const p0 = at(e);
    const add = e.shiftKey;
    let b = { x0: p0.px, y0: p0.py, x1: p0.px, y1: p0.py };
    const move = (ev: MouseEvent) => { const p = at(ev); b = { ...b, x1: p.px, y1: p.py }; setBox(b); };
    const up = () => {
      window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
      setBox(null);
      const [xa, xb] = [Math.min(b.x0, b.x1), Math.max(b.x0, b.x1)], [ya, yb] = [Math.min(b.y0, b.y1), Math.max(b.y0, b.y1)];
      if (xb - xa < 3 && yb - ya < 3) { if (!add && model.selectedKeys.length) setSel([]); return; }
      const inside: KeyRef[] = [];
      if (graph && graphData && gref) {
        for (const { k, t, c } of graphData.keys) if (x(t) >= xa && x(t) <= xb && c.some((v) => vy(v) >= ya && vy(v) <= yb)) inside.push({ path: gref.path, id: k.id });
      } else for (const r of rows) {
        if (r.kind !== 'param' || !r.param || !r.path) continue;
        const cy = top[r.id]! + r.h / 2;
        if (cy < ya || cy > yb) continue;
        for (const k of r.param.keys) { const kx = x(resolveTime(tc, k.time)); if (kx >= xa && kx <= xb) inside.push({ path: r.path, id: k.id }); }
      }
      const cur = add ? model.selectedKeys : [];
      setSel([...cur, ...inside.filter((r) => !cur.some((c) => c.path === r.path && c.id === r.id))]);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  /** Двойной клик по пустому месту: ключ на этой строке параметра (или на кривой graph editor) в этот момент. */
  const addKeyAt = (e: React.MouseEvent) => {
    const p = at(e);
    const t = snap(p.px / model.zoom, e.shiftKey);
    model.endSnap();
    let path: string | undefined;
    if (graph) path = gref?.path;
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
  const selFound = findKeys(doc, model.selectedKeys);
  const eases = new Set(selFound.map((f) => f.key.ease));
  const commonEase = eases.size === 1 ? [...eases][0]! : '';
  const anyBroken = selFound.some((f) => f.key.broken);
  return (
    <section className={`timeline scene ${graph ? 'graph-panel' : ''}`} data-area="keys" aria-label={graph ? 'Graph editor' : 'Таймлайн слоёв'}>
      <div className="toolbar">
        <strong className="small">{shot ? shot.name : 'Нет шота под плейхедом'}</strong>
        {!graph && <button className={model.graphOpen ? 'on' : ''} title="Graph editor — отдельная панель, её можно перетащить куда угодно · G" onClick={() => { if (model.graphOpen) model.dock?.toggle('graph'); else model.openGraph(model.graphPath ?? sel?.path); }}>Graph editor</button>}
        {selFound.length > 0 && <>
          <span className="quiet small">{selFound.length > 1 ? `Ключей: ${selFound.length}` : 'Ключ:'}</span>
          <select aria-label="Кривая ключа" value={commonEase} title="Кривая до следующего ключа (у всех выделенных)" onChange={(e) => model.dispatch(easeCommands(doc, model.selectedKeys, e.target.value as KeyT['ease']), 'кривая')}>
            {!commonEase && <option value="">разные</option>}
            {commonEase === 'bezier' && <option value="bezier">{EASE_LABEL.bezier}</option>}
            {PRESETS.map((k) => <option key={k} value={k}>{EASE_LABEL[k]}</option>)}
          </select>
          <button className={`ghost ${anyBroken ? 'on' : ''}`} title="Связанные ручки двигаются вместе и держат кривую гладкой; разорванные — по отдельности (или Alt при перетаскивании)"
            onClick={() => model.dispatch(selFound.map((f) => ({ type: 'set_key', target: f.path, key: { id: f.key.id, time: f.key.time, v: f.key.v, broken: anyBroken ? null : true } })), anyBroken ? 'связать ручки' : 'разорвать ручки')}>
            {anyBroken ? 'Ручки разорваны' : 'Ручки связаны'}
          </button>
          {selKey && <button className="ghost" onClick={() => model.seek(resolveTime(tc, selKey.time))}>К ключу</button>}
          <button className="ghost" aria-label="Удалить ключ" title="Delete" onClick={() => model.deleteSelected()}>Удалить</button>
        </>}
        <button className={model.snap ? 'on' : ''} title="Shift при перетаскивании — без снапа" onClick={() => { model.snap = !model.snap; model.changed(); }}>Снап ¼ доли</button>
        <div className="grow" />
        {span && <button className="ghost" onClick={() => { const sc = scroller.current!; model.zoom = clampZoom((sc.clientWidth - 60) / (span[1] - span[0])); model.changed(); requestAnimationFrame(() => { sc.scrollLeft = span[0] * model.zoom - 30; }); }}>По шоту</button>}
        <ZoomSlider model={model} />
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
                {!gparam?.keys.length && <div className="small quiet">нет ключей — двойной клик по графику</div>}
              </> : <div className="small quiet" style={{ whiteSpace: 'normal' }}>Выбери параметр: клик по строке параметра или ⋯ → «Открыть в graph editor».</div>}
            </div>
          ) : rows.map((r) => (
            <div key={r.id} style={{ height: r.h }} className={`n-${r.kind} ${r.path && r.path === model.graphPath ? 'graph' : ''} ${r.layer && model.selection?.kind === 'layer' && model.selection.id === r.layer.id ? 'sel' : ''}`}
              onClick={() => {
                if (r.kind === 'layer' && r.layer && shot) { model.expanded.has(r.layer.id) ? model.expanded.delete(r.layer.id) : model.expanded.add(r.layer.id); model.select({ kind: 'layer', shot: shot.id, id: r.layer.id }); }
                if (r.kind === 'param' && r.path) { model.graphPath = r.path; model.changed(); }
              }}
              onContextMenu={(e) => { if (r.kind === 'layer' && r.layer && shot) model.openMenu(e, 'layer', { kind: 'layer', shot: shot.id, id: r.layer.id }); else model.openMenu(e, 'sceneTimeline'); }}
              onDoubleClick={() => { if (r.kind === 'param' && r.path) model.openGraph(r.path); }}
              title={r.kind === 'param' ? 'Клик — выбрать для graph editor, двойной — открыть его' : undefined}>
              {r.kind === 'layer' ? <><span className="caret">{model.expanded.has(r.layer!.id) ? '▾' : '▸'}</span>{r.label}</> : r.kind === 'param' ? <span className="pname">{r.label}</span> : r.kind === 'hint' ? <span className="quiet pname">{r.label}</span> : r.label}
            </div>
          ))}
        </div>
        <div className="scroller" ref={scroller} onContextMenu={(e) => model.openMenu(e, 'sceneTimeline')}>
          <div className="content" style={{ width, height }}>
            <canvas className="bg" ref={canvas} />
            <div className="layer" style={{ width, height }}>
              <div style={{ position: 'absolute', left: 0, top: 0, width, height: 24, cursor: 'ew-resize' }} onMouseDown={scrub} aria-label="Линейка тактов" />
              {/* пустое место: рамка выделения, двойной клик — ключ */}
              <div className="keys-bg" style={{ position: 'absolute', left: 0, top: 24, width, height: height - 24 }} onMouseDown={startBox} onDoubleClick={addKeyAt}
                aria-label="Ключи" title="Рамка — выделить ключи (Shift — добавить), двойной клик — новый ключ" />
              {!graph && rows.map((r) => {
                if (r.kind === 'layer' && r.layer && shot) {
                  // сводка ключей слоя
                  const all = Object.values(r.layer.params).flatMap((p) => p.keys).concat(r.layer.stack.flatMap((i) => Object.values(i.params).flatMap((p) => p.keys)));
                  return all.map((k, i) => <span key={`${r.id}:${i}`} className="kdot" style={{ left: x(resolveTime(tc, k.time)), top: top[r.id]! + 9 }} />);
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
              {graph && graphData && gref && graphData.keys.flatMap(({ k, t, c }) => c.map((cv, ci) => (
                <span key={`${k.id}:${ci}`} role="button" aria-label={`Ключ на графике ${ci}`} aria-pressed={selected.has(kid(gref.path, k.id))} className={`gk ${selected.has(kid(gref.path, k.id)) ? 'sel' : ''} ${k.ease === 'hold' ? 'hold' : k.ease === 'linear' ? 'linear' : 'curve'}`}
                  style={{ left: x(t), top: vy(cv), borderColor: c.length > 1 ? AXIS[ci] : undefined }}
                  title={`${EASE_LABEL[k.ease]} · ${cv.toFixed(3)}`}
                  onMouseDown={(e) => startKeyDrag(e, gref.path, k, ci)}
                  onDoubleClick={(e) => { e.stopPropagation(); model.seek(t); }} />
              )))}
              {graph && graphData && graphData.geoms.map(({ g: h, ci }) => (
                <span key={`${h.key.key.id}:${h.kind}:${ci}`} role="button" aria-label={`Ручка ${h.kind === 'in' ? 'входа' : 'выхода'} ${ci}`} className="gh"
                  style={{ left: x(h.t), top: vy(h.v), borderColor: comps(h.key.key.v).length > 1 ? AXIS[ci] : undefined }}
                  title="Тянуть — форма кривой; Alt — разорвать с парной ручкой"
                  onMouseDown={(e) => startHandleDrag(e, h, ci)} />
              ))}
              {box && <div className="select-box" style={{ left: Math.min(box.x0, box.x1), top: Math.min(box.y0, box.y1), width: Math.abs(box.x1 - box.x0), height: Math.abs(box.y1 - box.y0) }} />}
              {model.snapHit && <SnapGuide hit={model.snapHit} left={x(model.snapHit.t)} height={height} />}
              <div className="playhead" ref={head} style={{ left: x(model.time) }} />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export type { ProjectDoc };
