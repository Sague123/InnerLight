import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { evalContext, evaluateParam } from '../../../core/evaluate.js';
import { getSpec, type ParamSpec } from '../../../core/registry.js';
import type { KeyT, LayerT, ParamT, ProjectDoc, ShotT, ValueT } from '../../../core/schema.js';
import { resolveTime, timeContext } from '../../../core/time.js';
import type { AppModel } from '../model.js';
import { paramRef } from '../params.js';
import { gridTicks, snapTime } from '../timeline-math.js';
import { addKeyCommand, comps, dragHandleCommands, findKeys, handleGeoms, moveKeysCommands, scaleAround, shiftBy, type FoundKey, type HandleGeom, type KeyRef } from '../keys-edit.js';
import { curveColor, curveKey, dragTarget, fitRange, fitSpan, graphPaths, GRAB_RADIUS, inSpan, niceTicks, pickPoint, tickLabel, zoomRange } from '../graph-math.js';
import { useModel } from './App.js';
import { KeyStrip } from './KeyStrip.js';
import { sceneShot } from './Layers.js';
import { useWheelZoom, ZoomSlider } from './Zoom.js';

interface Row { id: string; kind: 'ruler' | 'layer' | 'param' | 'hint'; h: number; label: string; layer?: LayerT; path?: string; param?: ParamT; spec?: ParamSpec }

const EASE_LABEL: Record<KeyT['ease'], string> = { bezier: 'Безье', linear: 'Линейный', ease: 'Плавный', 'ease-in': 'Разгон', 'ease-out': 'Торможение', anticipate: 'С замахом', overshoot: 'С перелётом', hold: 'Ступенька' };
const AXIS_NAMES = ['X', 'Y', 'Z', 'W'];
const GTOP = 24;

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

/** Кривая на графике: один компонент одного параметра. */
interface Curve { id: string; path: string; ci: number; n: number; color: string; label: string; hidden: boolean }
type Pick =
  | { kind: 'handle'; x: number; y: number; g: HandleGeom; ci: number }
  | { kind: 'key'; x: number; y: number; k: KeyT; t: number; path: string; ci: number };

/** Таймлайн «Сцены»: слои шота, их ключи, поведения и выражения; переключается в graph editor. */
export function SceneTimeline({ model }: { model: AppModel }) {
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
  /** Шкала значений, замороженная на время жеста: иначе она ехала бы вместе с тем, что тянут, и мышь «промахивалась» бы. */
  const lockRange = useRef<[number, number] | null>(null);
  /** Текущая шкала — для колеса с Alt. */
  const view = useRef({ lo: 0, hi: 1, GH: 100 });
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
  // высота графика своя, от высоты строк дорожек не зависит
  const height = graph ? Math.max(model.graphH ?? bodyH, 120) : Math.max(y, bodyH);
  const width = Math.max(1, doc.comp.duration * model.zoom);
  const x = (t: number) => t * model.zoom;
  const span = shot ? [resolveTime(tc, shot.start), resolveTime(tc, shot.end)] as const : null;
  const selected = new Set(model.selectedKeys.map((k) => kid(k.path, k.id)));
  const pendingTime = new Map<string, number>();
  for (const c of pending ?? []) if (c.type === 'set_key') { const k = c.key as KeyT; if (k.time) pendingTime.set(kid(c.target as string, k.id), resolveTime(tc, k.time)); }
  const keyT = (path: string, k: KeyT) => pendingTime.get(kid(path, k.id)) ?? resolveTime(tc, k.time);

  /** Параметры с применёнными (ещё не отправленными) правками — для предпросмотра перетаскивания. */
  const pendParams = new Map<string, ParamT | undefined>();
  const paramOf = (path: string) => {
    if (!pendParams.has(path)) { const p = paramRef(doc, path)?.param; pendParams.set(path, p ? applyPending(p, path, pending) : undefined); }
    return pendParams.get(path);
  };
  const foundFor = (refs: KeyRef[]): FoundKey[] => refs.flatMap((r) => { const p = paramOf(r.path); return findKeys(doc, [r], p ? { path: r.path, param: p } : undefined); });
  /** Ключ виден на графике, если он внутри шота; остальные скрыты подрезкой, но целы в документе. */
  const visible = (t: number) => !span || inSpan(t, span);
  const selAll = foundFor(model.selectedKeys);
  const selFound = graph ? selAll.filter((f) => visible(f.t)) : selAll;
  const selRefs: KeyRef[] = selFound.map((f) => ({ path: f.path, id: f.key.id }));

  // ───── graph editor: кривые идут за выделением
  const paths = graph ? graphPaths(selRefs, model.graphPaths, model.graphPath) : [];
  const ctx = graph ? evalContext(doc) : null;
  const curves: Curve[] = [];
  const emptyPaths: string[] = [];
  const pathData = new Map<string, { bare: ParamT; keys: { k: KeyT; t: number; c: number[] }[] }>();
  if (graph && span) {
    const withParam = paths.filter((p) => paramOf(p));
    for (const path of paths) {
      const param = paramOf(path), ref = paramRef(doc, path);
      if (!param || !ref) { emptyPaths.push(path); continue; }
      const keys = param.keys.map((k) => ({ k, t: resolveTime(tc, k.time), c: comps(k.v) })).filter((k) => visible(k.t));
      pathData.set(path, { bare: { ...param, behaviors: [], expr: null }, keys });
      const n = Math.max(comps(param.value).length, comps(param.keys[0]?.v ?? 0).length, 1);
      for (let ci = 0; ci < n; ci++) {
        const id = curveKey({ path, ci });
        const axis = n > 1 ? ` ${ref.spec?.type === 'color' ? 'RGB'[ci] : AXIS_NAMES[ci]}` : '';
        curves.push({ id, path, ci, n, color: curveColor(curves.length, withParam.length, n), label: `${ref.layer?.name ?? ''} · ${ref.spec?.label ?? ''}${axis}`, hidden: model.graphHidden.has(id) });
      }
    }
  }
  const shown = curves.filter((c) => !c.hidden);
  /** Значения кривых (без поведений и выражений) по точкам времени: один расчёт на параметр. */
  const evalAt = (path: string, t: number) => comps(evaluateParam(ctx!, pathData.get(path)!.bare, t, path));
  const geoms = graph ? selFound.flatMap((f) => shown.filter((c) => c.path === f.path).flatMap((c) => handleGeoms(f, c.ci).map((g) => ({ g, ci: c.ci })))) : [];
  const autoRange = (): [number, number] => {
    const vals: number[] = [];
    for (const path of new Set(shown.map((c) => c.path))) {
      const cs = shown.filter((c) => c.path === path), d = pathData.get(path)!;
      for (const k of d.keys) for (const c of cs) vals.push(k.c[c.ci] ?? 0);
      if (span) for (let i = 0; i <= 80; i++) { const v = evalAt(path, span[0] + ((span[1] - span[0]) * i) / 80); for (const c of cs) vals.push(v[c.ci] ?? 0); }
    }
    vals.push(...geoms.map(({ g }) => g.v)); // ручки выделенных ключей тоже должны помещаться
    return fitRange(vals);
  };
  const [lo, hi] = graph ? lockRange.current ?? model.graphRange ?? autoRange() : [0, 1];
  const GH = height - GTOP - 10;
  view.current = { lo, hi, GH };
  const vy = (v: number) => GTOP + (1 - (v - lo) / (hi - lo)) * GH;
  const yv = (py: number) => lo + (1 - (py - GTOP) / GH) * (hi - lo);
  /** Все цели для захвата, ключи и ручки: у них один радиус — больше значка. */
  const points: Pick[] = graph ? [
    ...geoms.map(({ g, ci }): Pick => ({ kind: 'handle', x: x(g.t), y: vy(g.v), g, ci })),
    // порядок: параметр → ключ по времени → компонента (X, Y, Z)
    ...[...new Set(shown.map((c) => c.path))].flatMap((path) => pathData.get(path)!.keys.flatMap(({ k, t, c: cv }) =>
      shown.filter((c) => c.path === path).map((c): Pick => ({ kind: 'key', x: x(t), y: vy(cv[c.ci] ?? 0), k, t, path, ci: c.ci })))),
  ] : [];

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
    // вне шота — темнее (в графике сильнее: там это граница, за которой ключи скрыты)
    if (span) {
      g.fillStyle = graph ? 'rgba(0,0,0,0.5)' : 'rgba(0,0,0,0.32)';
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
    if (graph && span) {
      // шкала значений с круглыми делениями
      const tk = niceTicks(lo, hi, Math.max(3, Math.round(GH / 60)));
      const step = tk.length > 1 ? tk[1]! - tk[0]! : undefined;
      for (const v of tk) {
        const yy = Math.round(vy(v)) + 0.5;
        g.strokeStyle = v === 0 ? '#4A4F59' : '#2A2D33'; g.lineWidth = 1;
        g.beginPath(); g.moveTo(0, yy); g.lineTo(w, yy); g.stroke();
        g.fillStyle = '#6B7280'; g.fillText(tickLabel(v, step), 4, yy - 3);
      }
      // кривые: внутри шота — яркие, за его границей — бледным пунктиром, только для ориентира
      const x0 = X(span[0]), x1 = X(span[1]);
      const strokeAll = (lw: number, alpha: number, dash: number[]) => {
        g.lineWidth = lw; g.globalAlpha = alpha; g.setLineDash(dash);
        for (const path of new Set(shown.map((cv) => cv.path))) {
          const cs = shown.filter((cv) => cv.path === path), vals: number[][] = [];
          for (let px = 0; px <= w; px += 2) vals.push(evalAt(path, (left + px) / model.zoom));
          for (const cv of cs) {
            g.strokeStyle = cv.color;
            g.beginPath();
            vals.forEach((v, i) => { const yy = vy(v[cv.ci] ?? 0); if (i === 0) g.moveTo(0, yy); else g.lineTo(i * 2, yy); });
            g.stroke();
          }
        }
        g.globalAlpha = 1; g.setLineDash([]);
      };
      g.save(); g.beginPath(); g.rect(x0, 0, Math.max(0, x1 - x0), height); g.clip(); strokeAll(1.6, 1, []); g.restore();
      g.save(); g.beginPath(); g.rect(0, 0, Math.max(0, x0), height); g.rect(x1, 0, Math.max(0, w - x1), height); g.clip(); strokeAll(1.2, 0.4, [4, 4]); g.restore();
      // границы шота
      g.strokeStyle = '#B9BEC8'; g.lineWidth = 1; g.setLineDash([5, 4]);
      for (const bx of [x0, x1]) { const px = Math.round(bx) + 0.5; g.beginPath(); g.moveTo(px, GTOP); g.lineTo(px, height); g.stroke(); }
      g.setLineDash([]);
      g.fillStyle = '#B9BEC8';
      g.fillText('Начало шота', Math.min(w - 80, x0 + 5), height - 14);
      g.fillText('Конец шота', Math.max(4, x1 - 78), height - 14);
      // ручки выделенных ключей: линия от ключа к ручке
      g.lineWidth = 1;
      g.strokeStyle = '#8A8F98';
      for (const { g: h, ci } of geoms) {
        const kv = comps(h.key.key.v)[ci] ?? 0;
        g.beginPath(); g.moveTo(X(h.key.t), vy(kv)); g.lineTo(X(h.t), vy(h.v)); g.stroke();
      }
    }
  }, [doc, model, model.zoom, rows, top, height, graph, shown, geoms, span, lo, hi]); // eslint-disable-line react-hooks/exhaustive-deps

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
  // график помнит, чьи кривые показывал, когда выделение снято
  useEffect(() => {
    if (!model.selectedKeys.length) return;
    const ps = [...new Set(model.selectedKeys.map((r) => r.path))];
    model.graphPaths = ps; model.graphPath = ps.at(-1)!;
  }, [model, model.selectedKeys]);
  // ключи за границей шота скрыты подрезкой: в выделении их быть не должно (иначе Delete или стрелки тронули бы невидимое)
  const sx0 = span?.[0], sx1 = span?.[1];
  useEffect(() => {
    if (!graph || sx0 === undefined || sx1 === undefined || !model.selectedKeys.length) return;
    const keep = findKeys(model.doc!, model.selectedKeys).filter((f) => inSpan(f.t, [sx0, sx1])).map((f) => ({ path: f.path, id: f.key.id }));
    if (keep.length !== model.selectedKeys.length) { model.selectedKeys = keep; model.changed(); }
  }, [graph, model, model.selectedKeys, doc, sx0, sx1]);
  // ручной диапазон значений относится к набору кривых: сменился набор — снова по данным
  const pathsSig = paths.join('|');
  useEffect(() => { if (model.graphRange) { model.graphRange = null; model.changed(); } }, [pathsSig]); // eslint-disable-line react-hooks/exhaustive-deps
  // колесо с Alt — масштаб по значениям вокруг курсора
  useEffect(() => {
    const sc = scroller.current!;
    const onWheel = (e: WheelEvent) => {
      if (!model.graphOpen || !e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY, v = view.current;
      const py = e.clientY - sc.getBoundingClientRect().top + sc.scrollTop;
      const at = v.lo + (1 - (py - GTOP) / v.GH) * (v.hi - v.lo);
      model.graphRange = zoomRange([v.lo, v.hi], at, Math.exp(-dy * 0.003));
      model.changed();
    };
    sc.addEventListener('wheel', onWheel, { passive: false });
    return () => sc.removeEventListener('wheel', onWheel);
  }, [model]);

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
  const snap = (t: number, free: boolean) => (free || !model.snap ? Math.round(t * 1000) / 1000 : snapTime(doc.grid, t, 4));
  const setSel = (refs: KeyRef[]) => { model.selectedKeys = refs; model.changed(); };
  /** Общий жест: пока тянут — pending (кривая) и превью во вьюпорте без записи в историю, отпустили — одна запись истории. */
  const gesture = (onMove: (ev: MouseEvent) => Cmd[] | null, label: string) => {
    let last: Cmd[] | null = null;
    lockRange.current = [lo, hi];
    const move = (ev: MouseEvent) => {
      last = onMove(ev);
      setPending(last);
      if (last?.length) model.previewCommands(last); else model.endPreview();
    };
    const up = () => {
      window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
      lockRange.current = null;
      setPending(null);
      if (last?.length) { model.dragDoc = null; model.dispatch(last, label); } else model.endPreview();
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
      // смещение от того места, где взялись, а не абсолютное положение: зона захвата шире значка, ключ не прыгает под курсор
      const nt = snap(t0 + (ev.clientX - x0) / model.zoom, ev.shiftKey);
      const map = scale ? scaleAround(pivot, (nt - pivot) / (t0 - pivot)) : shiftBy(nt - t0);
      const dv = ci !== undefined && graph ? { path, ci, dv: yv(vy(c0[ci]!) + (ev.clientY - y0)) - c0[ci]! } : undefined;
      return moveKeysCommands(doc, refs, map, dv);
    }, scale ? 'растянуть ключи' : refs.length > 1 ? 'сдвиг ключей' : 'ключ');
  };

  /** Ручка скорости в graph editor; Alt — разорвать с парной ручкой. */
  const startHandleDrag = (e: React.MouseEvent, h: HandleGeom, ci: number) => {
    e.stopPropagation();
    e.preventDefault();
    const p0 = at(e);
    const grab = { x: p0.px - x(h.t), y: p0.py - vy(h.v) }; // чем дальше от центра взялись, тем больше смещение — ручка не прыгает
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
      const hit = pickPoint(points, p0.px, p0.py, GRAB_RADIUS);
      if (hit) { if (hit.kind === 'handle') startHandleDrag(e, hit.g, hit.ci); else startKeyDrag(e, hit.path, hit.k, hit.ci); return; }
    }
    const add = e.shiftKey;
    let b = { x0: p0.px, y0: p0.py, x1: p0.px, y1: p0.py };
    const move = (ev: MouseEvent) => { const p = at(ev); b = { ...b, x1: p.px, y1: p.py }; setBox(b); };
    const up = () => {
      window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
      setBox(null);
      const [xa, xb] = [Math.min(b.x0, b.x1), Math.max(b.x0, b.x1)], [ya, yb] = [Math.min(b.y0, b.y1), Math.max(b.y0, b.y1)];
      if (xb - xa < 3 && yb - ya < 3) { if (!add && model.selectedKeys.length) setSel([]); return; }
      const inside: KeyRef[] = [];
      if (graph) {
        for (const c of shown) for (const { k, t, c: cv } of pathData.get(c.path)!.keys) {
          const vyc = vy(cv[c.ci] ?? 0);
          if (x(t) >= xa && x(t) <= xb && vyc >= ya && vyc <= yb && !inside.some((r) => r.path === c.path && r.id === k.id)) inside.push({ path: c.path, id: k.id });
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
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  /** Двойной клик по пустому месту: ключ на этой строке параметра (или на ближайшей кривой graph editor) в этот момент. */
  const addKeyAt = (e: React.MouseEvent) => {
    const p = at(e);
    const t = snap(p.px / model.zoom, e.shiftKey);
    let path: string | undefined;
    if (graph) {
      const hit = pickPoint(points, p.px, p.py, GRAB_RADIUS);
      if (hit?.kind === 'key') { model.seek(hit.t); return; } // двойной клик рядом с ключом — к нему, а не новый ключ
      if (span && !inSpan(t, span)) return; // за границей шота ключ был бы скрыт
      let best = Infinity;
      for (const c of shown) { const d = Math.abs(vy(evalAt(c.path, t)[c.ci] ?? 0) - p.py); if (d < best) { best = d; path = c.path; } }
      path ??= emptyPaths.at(-1);
    } else path = rows.find((r) => r.kind === 'param' && p.py >= top[r.id]! && p.py < top[r.id]! + r.h)?.path;
    if (!path) return;
    const cmd = addKeyCommand(doc, path, t);
    if (!cmd) return;
    const before = new Set(paramRef(doc, path)?.param?.keys.map((k) => k.id) ?? []);
    if (model.dispatch([cmd], 'ключ')) {
      const added = paramRef(model.doc!, path)?.param?.keys.find((k) => !before.has(k.id));
      if (added) setSel([{ path, id: added.id }]);
    }
  };

  /** Высота графика: тянуть за полоску под ним. Строки дорожек и панель не меняются. */
  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const y0 = e.clientY, h0 = height;
    const move = (ev: MouseEvent) => { model.graphH = Math.round(Math.min(1600, Math.max(120, h0 + ev.clientY - y0))); model.changed(); };
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  /** «Показать весь шот»: оба края шота и все его кривые в кадре. Только вид — ключи, кривые и поведения не меняются. */
  const fitAll = () => {
    const sc = scroller.current;
    if (!sc || !span) return;
    const f = fitSpan(span, sc.clientWidth);
    model.zoom = f.zoom; model.graphRange = null;
    model.changed();
    requestAnimationFrame(() => { sc.scrollLeft = f.scrollLeft; sc.scrollTop = 0; });
  };

  const sel = model.selectedKey;
  return (
    <section className="timeline scene" aria-label="Таймлайн слоёв">
      <div className="toolbar">
        <strong className="small">{shot ? shot.name : 'Нет шота под плейхедом'}</strong>
        <button className={graph ? 'on' : ''} title="Graph editor · G" onClick={() => { model.graphOpen = !graph; if (!model.graphPath && sel) model.graphPath = sel.path; model.changed(); }}>Graph editor</button>
        <button className={model.snap ? 'on' : ''} title="Shift при перетаскивании — без снапа" onClick={() => { model.snap = !model.snap; model.changed(); }}>Снап ¼ доли</button>
        {/* быстрая строка занимает место пустой растяжки панели — таймлайн под ней не сдвигается, когда она появляется и исчезает */}
        {selFound.length > 0 ? <KeyStrip model={model} found={selFound} refs={selRefs} /> : <div className="grow" />}
        {span && <button className="ghost" title="Весь шот в кадре: масштаб по времени и по значению. Ключи и кривые не меняются" onClick={fitAll}>Показать весь шот</button>}
        <ZoomSlider model={model} />
      </div>
      <div className="body">
        <div className="names" ref={names}>
          {graph ? (
            <div className="graph-names">
              <div style={{ height: GTOP, display: 'flex', alignItems: 'center' }} className="small quiet">Кривые</div>
              {curves.map((c) => (
                <label key={c.id} className="gn-curve" title={c.label}>
                  <input type="checkbox" checked={!c.hidden} aria-label={`Показать кривую ${c.label}`}
                    onChange={() => { const s = new Set(model.graphHidden); s.has(c.id) ? s.delete(c.id) : s.add(c.id); model.graphHidden = s; model.changed(); }} />
                  <i className="sw" style={{ background: c.color }} />
                  <span>{c.label}</span>
                </label>
              ))}
              {emptyPaths.map((p) => <div key={p} className="small quiet">{paramRef(doc, p)?.spec?.label}: нет ключей — двойной клик по графику</div>)}
              {!curves.length && !emptyPaths.length && <div className="small quiet" style={{ whiteSpace: 'normal' }}>Выдели ключи — здесь появятся их кривые. Или клик по строке параметра, ⋯ → «Открыть в graph editor».</div>}
            </div>
          ) : rows.map((r) => (
            <div key={r.id} style={{ height: r.h }} className={`n-${r.kind} ${r.path && r.path === model.graphPath ? 'graph' : ''} ${r.layer && model.selection?.kind === 'layer' && model.selection.id === r.layer.id ? 'sel' : ''}`}
              onClick={() => {
                if (r.kind === 'layer' && r.layer && shot) { model.expanded.has(r.layer.id) ? model.expanded.delete(r.layer.id) : model.expanded.add(r.layer.id); model.select({ kind: 'layer', shot: shot.id, id: r.layer.id }); }
                if (r.kind === 'param' && r.path) { model.graphPath = r.path; model.graphPaths = [r.path]; model.selectedKeys = []; model.changed(); }
              }}
              onDoubleClick={() => { if (r.kind === 'param' && r.path) { model.graphPath = r.path; model.graphPaths = [r.path]; model.selectedKeys = []; model.graphOpen = true; model.changed(); } }}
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
                    onMouseDown={(e) => startKeyDrag(e, path, k)}
                    onDoubleClick={(e) => { e.stopPropagation(); model.seek(resolveTime(tc, k.time)); }} />
                ));
              })}
              {graph && points.filter((p): p is Extract<Pick, { kind: 'key' }> => p.kind === 'key').map((p) => {
                const cv = shown.find((c) => c.path === p.path && c.ci === p.ci)!;
                return (
                  <span key={`${p.path}:${p.k.id}:${p.ci}`} role="button" aria-label={`Ключ на графике ${p.ci}`} aria-pressed={selected.has(kid(p.path, p.k.id))} className={`gk ${selected.has(kid(p.path, p.k.id)) ? 'sel' : ''} ${p.k.ease === 'hold' ? 'hold' : p.k.ease === 'linear' ? 'linear' : 'curve'}`}
                    style={{ left: p.x, top: p.y, borderColor: curves.length > 1 ? cv.color : undefined }}
                    title={`${EASE_LABEL[p.k.ease]} · ${(comps(p.k.v)[p.ci] ?? 0).toFixed(3)}`}
                    onMouseDown={(e) => startKeyDrag(e, p.path, p.k, p.ci)}
                    onDoubleClick={(e) => { e.stopPropagation(); model.seek(p.t); }} />
                );
              })}
              {graph && geoms.map(({ g: h, ci }) => (
                <span key={`${h.key.key.id}:${h.kind}:${ci}`} role="button" aria-label={`Ручка ${h.kind === 'in' ? 'входа' : 'выхода'} ${ci}`} className="gh" data-side={h.kind}
                  style={{ left: x(h.t), top: vy(h.v), borderColor: curves.length > 1 ? shown.find((c) => c.path === h.key.path && c.ci === ci)?.color : undefined }}
                  title="Тянуть — форма кривой; Alt — разорвать с парной ручкой"
                  onMouseDown={(e) => startHandleDrag(e, h, ci)} />
              ))}
              {box && <div className="select-box" style={{ left: Math.min(box.x0, box.x1), top: Math.min(box.y0, box.y1), width: Math.abs(box.x1 - box.x0), height: Math.abs(box.y1 - box.y0) }} />}
              <div className="playhead" ref={head} style={{ left: x(model.time) }} />
            </div>
          </div>
        </div>
      </div>
      {graph && <div className="graph-grip" role="separator" aria-orientation="horizontal" aria-label="Высота графика" title="Тянуть — высота графика; двойной клик — по высоте панели"
        onMouseDown={startResize} onDoubleClick={() => { model.graphH = null; model.changed(); }}><i /></div>}
    </section>
  );
}

export type { ProjectDoc, ValueT };
