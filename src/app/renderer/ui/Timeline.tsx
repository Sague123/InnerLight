import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useHostDocument } from './DockWindows.js';
import { Icon } from './Icons.js';
import { clipSpan } from '../../../core/audio.js';
import type { AudioClipT, AudioTrackT, ProjectDoc, ShotT, VideoTrackT } from '../../../core/schema.js';
import { rangeOf } from '../../../core/range.js';
import { resolveTime, timeContext } from '../../../core/time.js';
import type { AppModel } from '../model.js';
import type { ObjectRef } from '../selection.js';
import type { SnapExclude } from '../snap.js';
import { arrangeShot, clampZoom, gridTicks, isAudioPath, minDuration, rangeEdge, retime, shotSpans, snapTime, speedLabel, type SpanPos } from '../timeline-math.js';
import { BLEND_LABELS, type BlendMode } from '../../../core/registry.js';
import { ClipThumbnail } from './ClipThumbnail.js';
import { InlineCurve } from './InlineCurve.js';
import { ToolStrip } from './ToolStrip.js';
import { findKeys, keyVisible } from '../keys-edit.js';
import { clipParams, clipTree } from '../key-tree.js';
import { GraphDock, type GraphHost } from './GraphEditor.js';
import { startKeyBox, type Box } from './key-gestures.js';
import { useKeyPopover } from './KeyPopover.js';
import { addKeyInRow, keysInBox, NamesResize, TreeKeys, TreeName, TreeTools, useNamesScroll, useNamesWidth, type PlacedRow } from './TreeRows.js';
import { fitSpan } from '../graph-math.js';
import { useModel } from './App.js';
import { SnapGuide } from './SnapGuide.js';
import { Playhead, syncPlayhead } from './PlayheadTime.js';
import { Ruler, useRulerDraw } from './Ruler.js';
import { useWheelZoom } from './Zoom.js';
import { allWindows, winOf } from '../host-windows.js';

type Band = 'kick' | 'bass' | 'snare' | 'hat';
interface Row { id: string; name: string; h: number; atrack?: AudioTrackT; band?: Band; vtrack?: VideoTrackT }

const BAND = { kick: ['Бочка', '#FF9F43'], bass: ['Бас', '#B388FF'], snare: ['Снейр', '#4C8DFF'], hat: ['Хэты', '#C9CDD3'] } as const;
/** Правка ударов мышью: какой удар тянем (индекс в полосе клипа) и куда (время файла). */
interface OnsetEdit { clip: string; band: Band; index: number; t: number }
/** Предпросмотр правки аудиоклипа мышью: новые поля клипа. */
type ClipPreview = Pick<AudioClipT, 'id' | 'track' | 'offset' | 'in' | 'dur' | 'fadeIn' | 'fadeOut'>;

/** Высота строки видеодорожки: свёрнутая — тонкая полоска. */
const vtH = (collapsed: boolean) => (collapsed ? 20 : 38);
/** Строка линейки: сверху секунды, ниже — метки. */
const RULER_H = 34;
/** Ширина вертикальной полоски инструментов слева от имён. */
const TOOLS_W = 32;
/** Шаг подписей линейки (с) так, чтобы подписи не слипались. */
const SECOND_STEPS = [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
const secondsLabel = (t: number, step: number) => { if (step >= 60) return `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}`; if (step >= 1) return t % 60 === 0 && t > 0 ? `${t / 60}:00` : `${Math.round(t)}с`; return `${t.toFixed(step < 0.1 ? 2 : 1)}с`; };

function rowsOf(doc: ProjectDoc, collapsed: ReadonlySet<string>): Row[] {
  // линейка в секундах; метки лежат на самой линейке (нижняя половина строки)
  const rows: Row[] = [{ id: 'ruler', name: 'Секунды', h: RULER_H }];
  const gridTrack = doc.audio.find((a) => a.id === doc.grid.source);
  if (gridTrack?.analysis?.sections.length) rows.push({ id: 'sections', name: 'Части', h: 22 });
  // видеодорожки как в Premiere: верхняя (V2, V3…) — выше, V1 — внизу
  for (const vt of [...doc.videoTracks].reverse()) rows.push({ id: `vtrack:${vt.id}`, name: vt.name, h: vtH(collapsed.has(vt.id)), vtrack: vt });
  if (doc.words.length) rows.push({ id: 'words', name: 'Слова', h: 24 });
  for (const at of doc.audioTracks) {
    rows.push({ id: `atrack:${at.id}`, name: at.name, h: 42, atrack: at });
    // удары — под дорожкой, на которой есть проанализированный клип
    if (doc.audio.some((c) => c.track === at.id && c.analysis)) for (const band of ['kick', 'bass', 'snare', 'hat'] as const) rows.push({ id: `${band}:${at.id}`, name: BAND[band][0], h: 16, atrack: at, band });
  }
  return rows;
}

const TRACK_CURVE_HEIGHT = 72;
/** Строка с именем раскрытого клипа над его группами. */
const CLIP_HEAD_H = 22;
/** Параметр времени клипа: скорость или Time Remap — что включено. */
const timePath = (shot: ShotT) => `shots/${shot.id}/params/${shot.params.timeMode?.value === 'remap' ? 'remap' : 'speed'}`;

export function Timeline({ model }: { model: AppModel }) {
  const hostDoc = useHostDocument(); // панель может быть в окне на другом мониторе — всплывающее там же
  useModel(model);
  const doc = model.doc!;
  const scroller = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), head = useRef<HTMLDivElement>(null), names = useRef<HTMLDivElement>(null);
  useWheelZoom(scroller, model);
  const lastSpans = useRef('');
  // ключи за краем клипа скрыты подрезкой: в выделении их быть не должно (иначе Delete или стрелки тронули бы невидимое)
  useEffect(() => {
    const spans = model.doc!.shots.map((s) => JSON.stringify([s.id, s.start, s.end])).join('|');
    const changed = spans !== lastSpans.current; lastSpans.current = spans;
    if (!changed || !model.selectedKeys.length) return; // только подрезка: ключи, сдвинутые операциями, выделение не теряют
    const keep = findKeys(model.doc!, model.selectedKeys).filter((f) => keyVisible(model.doc!, f)).map((f) => ({ path: f.path, id: f.key.id }));
    if (keep.length !== model.selectedKeys.length) { model.selectedKeys = keep; model.changed(); }
  }, [model, model.selectedKeys, model.doc]);
  const strip = findKeys(doc, model.selectedKeys).filter((f) => keyVisible(doc, f));
  /** Клип, который показывает кнопка: выбранный на монтажной шкале, иначе тот, чьи ключи выделены, иначе под плейхедом. */
  const focusClip = (() => {
    const spans = shotSpans(doc);
    const picked = spans.find(({ shot }) => model.isSelected({ kind: 'shot', id: shot.id })) ?? spans.find(({ shot }) => model.selectedLayers.some((l) => l.shot === shot.id));
    if (picked) return picked;
    const owner = strip.at(-1) && /^shots\/([^/]+)/.exec(strip.at(-1)!.path)?.[1];
    return spans.find(({ shot }) => shot.id === owner) ?? spans.find(({ start, end }) => model.time >= start && model.time < end);
  })();
  const focusClipRef = useRef(focusClip), fitClipRef = useRef<() => void>(() => {});
  focusClipRef.current = focusClip;
  const fitClip = () => {
    const sc = scroller.current;
    if (!sc || !focusClip) return;
    const f = fitSpan([focusClip.start, focusClip.end], sc.clientWidth);
    model.zoom = f.zoom; model.changed();
    winOf(sc).requestAnimationFrame(() => { sc.scrollLeft = f.scrollLeft; model.emitView(); });
  };
  fitClipRef.current = fitClip;
  // шапка показывает и меняет видимую область этого таймлайна; сам документ она не трогает
  useEffect(() => {
    const sc = scroller.current; if (!sc) return;
    const get = (): [number, number] => [sc.scrollLeft / model.zoom, (sc.scrollLeft + sc.clientWidth) / model.zoom];
    model.views.montage = {
      get,
      set: (a, b) => { model.zoom = clampZoom(sc.clientWidth / (b - a)); model.changed(); winOf(sc).requestAnimationFrame(() => { sc.scrollLeft = a * model.zoom; model.emitView(); }); },
      fitClip: () => fitClipRef.current(),
      canFitClip: () => !!focusClipRef.current,
      fitAll: () => { model.zoom = clampZoom((sc.clientWidth - 20) / model.doc!.comp.duration); model.changed(); winOf(sc).requestAnimationFrame(() => { sc.scrollLeft = 0; model.emitView(); }); },
    };
    const emit = () => model.emitView();
    sc.addEventListener('scroll', emit);
    const ro = new ResizeObserver(emit); ro.observe(sc);
    emit();
    return () => { sc.removeEventListener('scroll', emit); ro.disconnect(); if (model.views.montage?.get === get) delete model.views.montage; };
  }, [model]);
  useEffect(() => { model.emitView(); }, [model, model.zoom]);
  useEffect(() => {
    const sc = scroller.current; if (!sc) return;
    const key = model.compositionViewKey, saved = model.timelineScroll.get(key);
    if (saved) { sc.scrollLeft = saved.left; sc.scrollTop = saved.top; }
    const remember = () => model.timelineScroll.set(key, { left: sc.scrollLeft, top: sc.scrollTop });
    sc.addEventListener('scroll', remember);
    return () => { sc.removeEventListener('scroll', remember); };
  }, [model]);
  const stack = useRef<HTMLDivElement>(null);
  const [stackH, setStackH] = useState(0);
  useEffect(() => {
    const node = stack.current;
    if (!node) return;
    const observer = new ResizeObserver(() => setStackH(node.clientHeight));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  /** «Фокус Velocity»: график на всю панель, на нём — время выбранного клипа. */
  const focused = !!model.velocityFocus, focusPath = focused && focusClip ? timePath(focusClip.shot) : null;
  useEffect(() => { if (focusPath && model.graphPath !== focusPath) { model.showCurve(focusPath); model.changed(); } }, [model, focusPath]);
  useEffect(() => {
    if (!focused) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.stopImmediatePropagation(); model.setVelocityFocus(false); }
    };
    allWindows.addEventListener('keydown', escape, true);
    return () => allWindows.removeEventListener('keydown', escape, true);
  }, [focused]);
  const popover = useKeyPopover(model);
  /** Рамка выделения ключей (в координатах контента). */
  const [box, setBox] = useState<Box | null>(null);
  /** В узкой колонке редкие действия дорожки уходят в «⋯». */
  const namesW = useNamesWidth(model), narrow = namesW < 214;
  const [more, setMore] = useState<{ id: string; x: number; y: number } | null>(null);
  useEffect(() => {
    if (!more) return;
    const close = (e: Event) => { if (!(e.target as Element | null)?.closest?.('.track-more')) setMore(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); setMore(null); } };
    allWindows.addEventListener('mousedown', close, true); allWindows.addEventListener('keydown', esc, true);
    return () => { allWindows.removeEventListener('mousedown', close, true); allWindows.removeEventListener('keydown', esc, true); };
  }, [more]);
  const [videoHeights, setVideoHeights] = useState<Record<string, number>>({});
  const [trackParams, setTrackParams] = useState<Record<string, string>>({});
  const videoHeight = (id: string, collapsed: boolean) => collapsed ? 20 : videoHeights[id] ?? 38;
  const params = new Map(doc.shots.map((shot) => [shot.id, clipParams(shot)]));
  /** Параметры дорожки, которые можно показать линией через все клипы. */
  const lineOptions = (track: string) => new Map(doc.shots.filter((shot) => shot.track === track).flatMap((shot) => params.get(shot.id) ?? [])
    .filter((p) => !(p.name === 'remap' && p.timeOwner && !p.keyed)).map((p) => [`${p.name}:${p.spec.type}`, p.label]));
  const spans = new Map(shotSpans(doc).map((s) => [s.shot.id, s]));
  /** Раскрытые клипы дорожки по порядку: у каждого — строка с именем и его группы. От выделения раскрытие не зависит. */
  const treeKeep = new Set(model.graphOpen && model.graphPath ? [model.graphPath] : []);
  const openClips = (track: string) => (model.videoCollapsed.has(track) ? [] : doc.shots.filter((shot) => shot.track === track && model.openClips.has(shot.id)))
    .sort((a, b) => spans.get(a.id)!.start - spans.get(b.id)!.start)
    .map((shot) => ({ shot, tree: clipTree(shot, 1, { all: model.treeAll, closed: model.treeClosed, keep: treeKeep }) }));
  const trees = new Map(doc.videoTracks.map((t) => [t.id, openClips(t.id)]));
  const rows = rowsOf(doc, model.videoCollapsed).map((row) => {
    if (!row.vtrack || model.videoCollapsed.has(row.vtrack.id)) return row;
    const tree = trees.get(row.vtrack.id)!.reduce((h, c) => h + CLIP_HEAD_H + c.tree.reduce((a, r) => a + r.h, 0), 0);
    return { ...row, h: videoHeight(row.vtrack.id, false) + tree + (trackParams[row.vtrack.id] ? TRACK_CURVE_HEIGHT : 0) };
  });
  const resizeVideo = (e: React.PointerEvent<HTMLButtonElement>, id: string) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const node = e.currentTarget, startY = e.clientY, initial = videoHeight(id, false);
    node.setPointerCapture(e.pointerId);
    const move = (event: PointerEvent) => setVideoHeights((current) => ({
      ...current, [id]: Math.max(28, Math.min(180, Math.round(initial + event.clientY - startY))),
    }));
    const end = () => node.removeEventListener('pointermove', move);
    node.addEventListener('pointermove', move);
    node.addEventListener('lostpointercapture', end, { once: true });
  };
  const [drag, setDrag] = useState<{ t: number } | null>(null);
  const [dragWhat, setDragWhat] = useState<string | null>(null);
  const [onsetEdit, setOnsetEdit] = useState<OnsetEdit | null>(null);
  const [wordEdit, setWordEdit] = useState<string | null>(null);
  /** Предпросмотр перестановки шотов при перетаскивании шота целиком. */
  const [arrange, setArrange] = useState<Map<string, SpanPos> | null>(null);
  /** Куда (на какую видеодорожку) сейчас тащат шот. */
  const [shotTrack, setShotTrack] = useState<{ id: string; track: string } | null>(null);
  const [clipPrev, setClipPrev] = useState<ClipPreview | null>(null);
  /** Клип с учётом предпросмотра перетаскивания. */
  const clipOf = (c: AudioClipT): AudioClipT => (clipPrev && clipPrev.id === c.id ? { ...c, ...clipPrev } : c);
  const fileDur = (c: AudioClipT) => model.fileDur(c.file);
  /** Где клип звучит; «до конца файла» без загруженного файла — до конца видимого клипа. */
  const spanOf = (c: AudioClipT) => { const s = clipSpan(c, fileDur(c)); return { a: s.a, b: Number.isFinite(s.b) ? s.b : Math.max(s.a + 1, doc.comp.duration) }; };
  const top: Record<string, number> = {};
  let y = 0;
  for (const r of rows) { top[r.id] = y; y += r.h; }
  const height = y;
  const shownDur = drag && dragWhat === 'comp:end' ? Math.max(minDuration(doc), drag.t) : doc.comp.duration;
  // запас справа: можно тянуть конец клипа и класть звук за конец
  const width = Math.max(1, (Math.max(doc.comp.duration, shownDur) + 8) * model.zoom);
  const x = (t: number) => t * model.zoom;
  /** Раскрытые клипы на своих местах: где начинается их дерево и каждая строка. */
  const openAt = rows.flatMap((r) => {
    if (!r.vtrack) return [];
    let yy = top[r.id]! + videoHeight(r.vtrack.id, model.videoCollapsed.has(r.vtrack.id));
    return trees.get(r.vtrack.id)!.map(({ shot, tree }) => {
      const s = spans.get(shot.id)!, head = yy;
      yy += CLIP_HEAD_H;
      const placed: PlacedRow[] = tree.map((row) => { const p: PlacedRow = { row, top: yy, from: s.start, to: s.end, strict: true, prefix: `${shot.name} · `, locked: r.vtrack!.locked, origin: 0 }; yy += row.h; return p; });
      return { shot, track: r.vtrack!.id, head, bottom: yy, start: s.start, end: s.end, placed };
    });
  });
  const placedAll = openAt.flatMap((o) => o.placed);
  /** Координаты мыши в контенте таймлайна. */
  const at = (ev: { clientX: number; clientY: number }) => { const sc = scroller.current!, r = sc.getBoundingClientRect(); return { px: ev.clientX - r.left + sc.scrollLeft, py: ev.clientY - r.top + sc.scrollTop }; };
  const host: GraphHost = { main: scroller, left: TOOLS_W, montage: true };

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
    // строки
    for (const r of rows) { g.fillStyle = '#24272C'; g.fillRect(0, top[r.id]! + r.h - 1, w, 1); }
    // сетка долей и тактов
    const ticks = gridTicks(doc.grid, Math.max(0, t0), Math.min(shownDur, t1));
    const beatPx = (60 / doc.grid.bpm) * model.zoom;
    g.font = '11px "JetBrains Mono", monospace';
    for (const k of ticks) {
      if (!k.major && beatPx < 8) continue;
      g.fillStyle = k.major ? '#3A3E46' : '#26292F';
      g.fillRect(Math.round(X(k.t)), 0, 1, height);
    }
    ruler.draw({ grid: doc.grid, zoom: model.zoom, end: shownDur, height: RULER_H, extra: (rg, rx) => {
      // готовые кадры пререндера — зелёная полоска под линейкой
      const fps = doc.comp.fps;
      if (model.cache.size) { rg.fillStyle = '#3DDC84'; for (const [a, b] of model.cache.ranges()) rg.fillRect(rx(a / fps), RULER_H - 4, Math.max(1, ((b + 1 - a) / fps) * model.zoom), 3); }
      rg.fillStyle = 'rgba(0,0,0,0.35)';
      if (rx(shownDur) < w) rg.fillRect(rx(shownDur), 0, w, RULER_H);
    } });
    g.fillStyle = 'rgba(0,0,0,0.35)';
    if (X(shownDur) < w) g.fillRect(X(shownDur), 0, w, height);
    // части трека
    const gridTrack = doc.audio.find((a) => a.id === doc.grid.source);
    if (gridTrack?.analysis && top.sections !== undefined) {
      const secs = gridTrack.analysis.sections;
      secs.forEach((s, i) => {
        const a = s.t + gridTrack.offset, b = (secs[i + 1]?.t ?? Infinity) + gridTrack.offset;
        const xa = X(a), xb = Math.min(X(Math.min(b, doc.comp.duration)), w);
        g.fillStyle = i % 2 ? '#2A2D33' : '#33373F';
        g.fillRect(xa + 1, top.sections! + 3, Math.max(0, xb - xa - 2), 16);
        g.fillStyle = '#E6E7EA';
        g.fillText(s.label, xa + 6, top.sections! + 15);
      });
    }
    // аудиоклипы: волна в звучащем окне, плавные края; удары — под дорожкой
    for (const r of rows) {
      if (!r.atrack) continue;
      const ry = top[r.id]!;
      const trackMuted = r.atrack.muted || (model.audioSolo.size > 0 && !model.audioSolo.has(r.atrack.id));
      for (const c0 of doc.audio) {
        const c = clipOf(c0);
        if (c.track !== r.atrack.id) continue;
        const sp = spanOf(c);
        const xa = X(sp.a), xb = X(sp.b);
        if (xb < 0 || xa > w) continue;
        if (!r.band) {
          const mid = ry + r.h / 2;
          const pk = c.file ? model.audio.peaks(c.file) : null;
          g.fillStyle = c.muted || trackMuted ? '#3A3E46' : c.role === 'music' ? '#39ad7b' : '#6bc9a0';
          if (!pk) { g.fillStyle = '#9AA0AA'; g.fillText(c.file ? 'загрузка…' : 'нет файла', Math.max(8, xa + 8), mid + 4); continue; }
          const len = sp.b - sp.a;
          for (let px = Math.max(0, Math.floor(xa)); px < Math.min(w, Math.ceil(xb)); px++) {
            const ta = (left + px) / model.zoom - c.offset, tb = (left + px + 1) / model.zoom - c.offset;
            if (tb < 0) continue;
            let m = 0;
            for (let i = Math.max(0, Math.floor(ta * pk.rate)); i < Math.min(pk.data.length, Math.ceil(tb * pk.rate)); i++) m = Math.max(m, pk.data[i]!);
            // огибающая плавных краёв
            const u = (left + px) / model.zoom - sp.a;
            let k = 1;
            if (c.fadeIn > 0) k = Math.min(k, u / c.fadeIn);
            if (c.fadeOut > 0) k = Math.min(k, (len - u) / c.fadeOut);
            m *= Math.max(0, Math.min(1, k));
            if (m) { const hh = Math.max(1, m * (r.h / 2 - 3)); g.fillRect(px, mid - hh, 1, hh * 2); }
          }
          // линии плавных краёв
          g.strokeStyle = 'rgba(255,255,255,0.55)';
          g.lineWidth = 1;
          if (c.fadeIn > 0) { g.beginPath(); g.moveTo(xa, ry + r.h - 2); g.lineTo(X(sp.a + c.fadeIn), ry + 2); g.stroke(); }
          if (c.fadeOut > 0) { g.beginPath(); g.moveTo(X(sp.b - c.fadeOut), ry + 2); g.lineTo(xb, ry + r.h - 2); g.stroke(); }
        } else {
          if (!c.analysis) continue;
          g.fillStyle = BAND[r.band][1];
          const rad = r.band === 'hat' ? 2.5 : 4;
          const ed = onsetEdit && onsetEdit.clip === c.id && onsetEdit.band === r.band ? onsetEdit : null;
          const file = c.analysis.onsets[r.band] ?? [];
          const end = c.dur === null ? Infinity : c.in + c.dur;
          for (let i = 0; i < file.length; i++) {
            const ft = ed?.index === i ? ed.t : file[i]!;
            if (ft < c.in - 1e-9 || ft >= end - 1e-9) continue; // вне звучащего окна
            const px = X(ft + c.offset);
            if (px < -5 || px > w + 5) continue;
            g.beginPath(); g.arc(px, ry + r.h / 2, rad, 0, Math.PI * 2); g.fill();
          }
        }
      }
    }
  }, [doc, model, model.zoom, rows, top, height, onsetEdit, clipPrev, shownDur, model.audioSolo]);

  useLayoutEffect(draw);
  useEffect(() => {
    const sc = scroller.current!;
    const onScroll = () => draw();
    sc.addEventListener('scroll', onScroll);
    const ro = new ResizeObserver(draw);
    ro.observe(sc);
    return () => { sc.removeEventListener('scroll', onScroll); ro.disconnect(); };
  }, [draw]);
  // плейхед двигается без перерисовки React
  useEffect(() => model.onTick((t) => {
    const sc = scroller.current;
    syncPlayhead(head.current, sc, model, t); syncPlayhead(ruler.capRef.current, sc, model, t);
    if (sc && model.playing) {
      const px = t * model.zoom;
      if (px > sc.scrollLeft + sc.clientWidth - 40 || px < sc.scrollLeft) sc.scrollLeft = px - 80;
    }
  }), [model, model.zoom]);

  const seekAt = (e: React.MouseEvent) => {
    const sc = scroller.current!;
    const rect = sc.getBoundingClientRect();
    const t = (e.clientX - rect.left + sc.scrollLeft) / model.zoom;
    model.seek(t);
    if (e.button === 0 && model.timelineTool === 'marker') model.addMarker();
  };
  const scrub = (e: React.MouseEvent) => {
    seekAt(e);
    const move = (ev: MouseEvent) => seekAt(ev as unknown as React.MouseEvent);
    const up = () => { allWindows.removeEventListener('mousemove', move); allWindows.removeEventListener('mouseup', up); };
    allWindows.addEventListener('mousemove', move);
    allWindows.addEventListener('mouseup', up);
  };

  const tc = timeContext(doc);
  const sel = model.selection;
  /**
   * Нажатие на объект: обычное заменяет выделение, Ctrl/Cmd добавляет или убирает, Shift — диапазон.
   * Тянуть можно и с модификатором (Shift при перетаскивании — «без снапа»), поэтому выделение не отменяет перетаскивание.
   */
  const pickAt = (e: React.MouseEvent, ref: ObjectRef, order: readonly ObjectRef[] = model.clipOrder()) => {
    if (e.button !== 0) { if (!model.isSelected(ref)) model.select(ref); return; }
    model.pick(ref, model.pickMode(e), order);
  };
  /** Перетаскивание края шота или метки: предпросмотр локально, команда — на отпускании. Shift — без снапа. */
  const dragTime = (e: React.MouseEvent, from: number, onDone: (t: number) => void, division = 2, exclude?: SnapExclude) => {
    e.stopPropagation();
    e.preventDefault();
    const x0 = e.clientX;
    let cur = from;
    const move = (ev: MouseEvent) => {
      const raw = from + (ev.clientX - x0) / model.zoom;
      cur = Math.max(0, model.snapAt(raw, { free: ev.shiftKey, division, ...(exclude ? { exclude } : {}) }));
      setDrag({ t: cur });
    };
    const up = () => { allWindows.removeEventListener('mousemove', move); allWindows.removeEventListener('mouseup', up); setDrag(null); model.endSnap(); if (Math.abs(cur - from) > 1e-6) onDone(cur); };
    allWindows.addEventListener('mousemove', move);
    allWindows.addEventListener('mouseup', up);
  };
  /** Дорожка ударов: клик — добавить, тянуть — сдвинуть, Alt+клик / правый клик — удалить. */
  const editOnsets = (e: React.MouseEvent, at: AudioTrackT, band: Band) => {
    e.preventDefault();
    const sc = scroller.current!;
    const clipT = (cx: number) => (cx - sc.getBoundingClientRect().left + sc.scrollLeft) / model.zoom;
    // проанализированный клип этой дорожки под курсором
    const t0 = clipT(e.clientX);
    const tr = doc.audio.find((c) => c.track === at.id && c.analysis && t0 >= spanOf(c).a && t0 < spanOf(c).b);
    if (!tr) return;
    const on = tr.analysis?.onsets[band] ?? [];
    const toT = (cx: number) => clipT(cx) - tr.offset;
    const t = toT(e.clientX);
    let near = -1, best = 6 / model.zoom;
    on.forEach((o, i) => { if (Math.abs(o - t) <= best) { best = Math.abs(o - t); near = i; } });
    const save = (times: number[], label: string) => model.dispatch([{ type: 'set_onsets', clip: tr.id, band, times }], label);
    if (e.button === 2 || e.altKey) {
      if (near >= 0) save(on.filter((_, i) => i !== near), `удалён удар (${BAND[band][0].toLowerCase()})`);
      return;
    }
    if (e.button !== 0) return;
    if (near < 0) { save([...on, Math.max(0, Math.round(t * 10000) / 10000)], `добавлен удар (${BAND[band][0].toLowerCase()})`); return; }
    const x0 = e.clientX;
    let cur = on[near]!, moved = false;
    const move = (ev: MouseEvent) => {
      if (Math.abs(ev.clientX - x0) > 2) moved = true;
      cur = Math.max(0, Math.round(toT(ev.clientX) * 10000) / 10000);
      setOnsetEdit({ clip: tr.id, band, index: near, t: cur });
    };
    const up = () => {
      allWindows.removeEventListener('mousemove', move); allWindows.removeEventListener('mouseup', up);
      setOnsetEdit(null);
      if (moved) save(on.map((o, i) => (i === near ? cur : o)), `сдвиг удара (${BAND[band][0].toLowerCase()})`);
      else model.seek(on[near]! + tr.offset);
    };
    allWindows.addEventListener('mousemove', move);
    allWindows.addEventListener('mouseup', up);
  };
  /** Шот целиком: тянуть за середину. Снап к восьмым (Shift — без), соседи меняются местами; Alt — ключи остаются на месте. */
  const moveShot = (e: React.MouseEvent, id: string, start: number) => {
    e.stopPropagation();
    if (e.button === 0 && model.timelineTool !== 'select') {
      const sc = scroller.current!;
      const t = Math.max(0, (e.clientX - sc.getBoundingClientRect().left + sc.scrollLeft) / model.zoom);
      model.select({ kind: 'shot', id });
      model.seek(t);
      if (model.timelineTool === 'blade') model.splitShot();
      else model.addMarker();
      return;
    }
    pickAt(e, { kind: 'shot', id });
    if (e.button !== 0) return;
    e.preventDefault();
    const x0 = e.clientX, y0 = e.clientY;
    const own = doc.shots.find((s) => s.id === id)!;
    if (doc.videoTracks.find((t) => t.id === own.track)?.locked) return model.toast('Дорожка замкнута — сними замок, чтобы двигать шоты', 'error');
    const ownSpan = shotSpans(doc).find((x) => x.shot.id === id)!, len = ownSpan.end - ownSpan.start;
    let res: SpanPos[] = [], moving = false, keepKeys = false, track = own.track;
    const move = (ev: MouseEvent) => {
      if (!moving && Math.abs(ev.clientX - x0) < 4 && Math.abs(ev.clientY - y0) < 8) return;
      moving = true;
      keepKeys = ev.altKey;
      const raw = start + (ev.clientX - x0) / model.zoom;
      const desired = Math.max(0, ev.shiftKey || !model.snap ? raw : model.snapAt(raw, { division: 2, offsets: [0, len], exclude: { shots: new Set([id]) } }));
      track = vtrackAtY(ev.clientY) ?? track;
      res = arrangeShot(doc, id, desired, track);
      setArrange(new Map(res.map((r) => [r.id, r])));
      setShotTrack(track !== own.track ? { id, track } : null);
    };
    const up = () => {
      allWindows.removeEventListener('mousemove', move); allWindows.removeEventListener('mouseup', up);
      model.endSnap();
      setArrange(null);
      setShotTrack(null);
      const moved = track !== own.track;
      if (moved && doc.videoTracks.find((t) => t.id === track)?.locked) return model.toast('Та дорожка замкнута', 'error');
      if (moved && !res.some((r) => r.id === id)) { const sp = shotSpans(doc).find((x) => x.shot.id === id)!; res.push({ id, start: sp.start, end: sp.end }); }
      if (!res.length) return;
      const cmds = res.map((r) => {
        const sh = doc.shots.find((s) => s.id === r.id)!;
        return { type: 'move_shot' as const, shot: r.id, start: retime(doc, sh.start, r.start), end: retime(doc, sh.end, r.end), ...(r.id === id && moved ? { track } : {}), withKeys: !keepKeys, withLinked: !keepKeys };
      });
      model.dispatch(cmds, moved ? 'шот на другую дорожку' : res.length > 1 ? 'перестановка шотов' : 'сдвиг шота');
    };
    allWindows.addEventListener('mousemove', move);
    allWindows.addEventListener('mouseup', up);
  };
  /** Видеодорожка под курсором (по высоте) — куда перенести шот. */
  const vtrackAtY = (clientY: number): string | null => {
    const sc = scroller.current!;
    const yy = clientY - sc.getBoundingClientRect().top + sc.scrollTop;
    return rows.find((r) => r.vtrack && yy >= top[r.id]! && yy < top[r.id]! + r.h)?.vtrack?.id ?? null;
  };
  /** Аудиодорожка под курсором (по высоте) — куда перенести клип или положить файл. */
  const trackAtY = (clientY: number): string | null => {
    const sc = scroller.current!;
    const yy = clientY - sc.getBoundingClientRect().top + sc.scrollTop;
    return rows.find((r) => r.atrack && !r.band && yy >= top[r.id]! && yy < top[r.id]! + r.h)?.atrack?.id ?? null;
  };
  const snapT = (raw: number, ev: MouseEvent, o: { offsets?: number[]; exclude?: SnapExclude } = {}) => model.snapAt(raw, { free: ev.shiftKey, division: 2, ...o });
  /** Тянуть мышью с порогом; move получает смещение по x и событие, up — было ли движение. */
  const drag2 = (e: React.MouseEvent, move: (dx: number, ev: MouseEvent) => void, up: (moved: boolean) => void) => {
    e.stopPropagation();
    e.preventDefault();
    const x0 = e.clientX, y0 = e.clientY;
    let moved = false;
    const mv = (ev: MouseEvent) => {
      if (!moved && Math.abs(ev.clientX - x0) < 3 && Math.abs(ev.clientY - y0) < 6) return;
      moved = true;
      move(ev.clientX - x0, ev);
    };
    const u = () => { allWindows.removeEventListener('mousemove', mv); allWindows.removeEventListener('mouseup', u); setClipPrev(null); model.endSnap(); up(moved); };
    allWindows.addEventListener('mousemove', mv);
    allWindows.addEventListener('mouseup', u);
  };
  const base = (c: AudioClipT): ClipPreview => ({ id: c.id, track: c.track, offset: c.offset, in: c.in, dur: c.dur, fadeIn: c.fadeIn, fadeOut: c.fadeOut });
  /** Аудиоклип целиком: по времени (снап к ½ доли, Shift — без) и между дорожками; клик — выделить и встать плейхедом. */
  const dragClip = (e: React.MouseEvent, c: AudioClipT) => {
    pickAt(e, { kind: 'audio', id: c.id });
    if (e.button !== 0) { e.stopPropagation(); return; }
    const a0 = spanOf(c).a;
    let a = a0, track = c.track;
    const click = e.clientX;
    drag2(e, (dx, ev) => {
      a = snapT(a0 + dx / model.zoom, ev, { offsets: [0, spanOf(c).b - a0], exclude: { audio: new Set([c.id]) } });
      track = trackAtY(ev.clientY) ?? track;
      setClipPrev({ ...base(c), track, offset: a - c.in });
    }, (moved) => {
      if (moved) model.moveAudioClip(c.id, a, track);
      else { const sc = scroller.current!; model.seek((click - sc.getBoundingClientRect().left + sc.scrollLeft) / model.zoom); }
    });
  };
  /** Край клипа — обрезка звучащего окна (не дальше начала и конца файла). */
  const dragTrim = (e: React.MouseEvent, c: AudioClipT, edge: 'in' | 'out') => {
    model.select({ kind: 'audio', id: c.id });
    const sp = spanOf(c), fd = fileDur(c);
    let cur = edge === 'in' ? sp.a : sp.b;
    const from = cur;
    drag2(e, (dx, ev) => {
      cur = snapT(from + dx / model.zoom, ev, { exclude: { audio: new Set([c.id]) } });
      if (edge === 'in') { const a = Math.max(c.offset, Math.min(cur, sp.b - 0.05)); setClipPrev({ ...base(c), in: a - c.offset, dur: sp.b - a }); }
      else { const b = Math.min(Math.max(cur, sp.a + 0.05), fd !== undefined ? c.offset + fd : Infinity); setClipPrev({ ...base(c), dur: b - sp.a }); }
    }, (moved) => { if (moved) model.trimAudioClip(c.id, edge, cur); });
  };
  /** Ручка плавного появления (слева сверху) или затухания (справа сверху). */
  const dragFade = (e: React.MouseEvent, c: AudioClipT, edge: 'in' | 'out') => {
    model.select({ kind: 'audio', id: c.id });
    const sp = spanOf(c), len = sp.b - sp.a;
    const from = edge === 'in' ? c.fadeIn : c.fadeOut;
    let d = from;
    drag2(e, (dx) => {
      const other = edge === 'in' ? c.fadeOut : c.fadeIn;
      d = Math.max(0, Math.min(len - other, from + (edge === 'in' ? dx : -dx) / model.zoom));
      setClipPrev({ ...base(c), ...(edge === 'in' ? { fadeIn: d } : { fadeOut: d }) });
    }, (moved) => { if (moved) model.fadeAudioClip(c.id, edge, d); });
  };
  const analyzedTrack = sel?.kind === 'audio' ? doc.audio.find((a) => a.id === sel.id) : undefined;
  const range = rangeOf(doc);
  return (
    <div className="tl-stack" ref={stack}>
    <section className="timeline" data-area="clips" aria-label="Таймлайн"
      onDragOver={(e) => { if (e.dataTransfer.types.some((type) => type === 'Files' || type.startsWith('application/x-innerlight-'))) e.preventDefault(); }}
      onDrop={(e) => {
        e.preventDefault();
        const mediaId = e.dataTransfer.getData('application/x-innerlight-media');
        const audioFile = e.dataTransfer.getData('application/x-innerlight-audio');
        if (mediaId || audioFile) {
          const sc = scroller.current!, rect = sc.getBoundingClientRect();
          if (e.clientX < rect.left || e.clientY < rect.top) return;
          const t = Math.max(0, (e.clientX - rect.left + sc.scrollLeft) / model.zoom);
          if (mediaId) { const track = vtrackAtY(e.clientY); if (track) model.placeLibraryMedia(mediaId, { t, track }); else model.toast('Перетащите медиа на видеодорожку', 'error'); }
          else { const track = trackAtY(e.clientY); const asset = [...doc.audioAssets, ...doc.audio].find((item) => item.file === audioFile); if (track && asset?.file) void model.placeLibraryAudio({ file: asset.file, name: asset.name }, { t, track }); else model.toast('Перетащите звук на аудиодорожку', 'error'); }
          return;
        }
        const paths = [...e.dataTransfer.files].map((f) => window.innerlight.pathForFile(f)).filter(Boolean);
        if (!paths.length) return;
        // брошено на таймлайн — звук и медиа встают туда (на дорожку под курсором, если там свободно)
        const sc = scroller.current!, rect = sc.getBoundingClientRect();
        const inside = e.clientX >= rect.left && e.clientY >= rect.top;
        const raw = (e.clientX - rect.left + sc.scrollLeft) / model.zoom;
        const t = model.snap ? snapTime(doc.grid, raw, 2) : raw;
        const sound = paths.filter(isAudioPath), media = paths.filter((p) => !isAudioPath(p));
        void (async () => {
          if (sound.length) await model.importAudio(sound, inside ? { t, ...(trackAtY(e.clientY) ? { track: trackAtY(e.clientY)! } : {}) } : undefined);
          if (media.length) await model.importMedia(media, inside ? { t, ...(vtrackAtY(e.clientY) ? { track: vtrackAtY(e.clientY)! } : {}) } : undefined);
        })();
      }}>
      {more && (() => {
        const vt = doc.videoTracks.find((t) => t.id === more.id);
        if (!vt) return null;
        const opts = lineOptions(vt.id), hasOpen = trees.get(vt.id)!.length > 0;
        return createPortal(<div className="track-more" role="menu" aria-label={`Ещё: ${vt.name}`} style={{ left: more.x, top: more.y }}>
          <button role="menuitem" onClick={() => { model.toggleVideoSolo(vt.id); setMore(null); }}><Icon name="solo" /> Solo {model.videoSolo.has(vt.id) ? '· включён' : ''}</button>
          <button role="menuitem" onClick={() => { model.dispatch([{ type: 'set_video_track', track: vt.id, locked: !vt.locked }], vt.locked ? 'снять замок' : 'замок дорожки'); setMore(null); }}><Icon name={vt.locked ? 'lock' : 'unlock'} /> {vt.locked ? 'Снять замок' : 'Замок'}</button>
          {hasOpen && <button role="menuitem" onClick={() => { model.setVelocityFocus(!focused); setMore(null); }}><Icon name="curve" /> Фокус Velocity</button>}
          {opts.size > 0 && <select aria-label={`Линия параметра ${vt.name}`} value={trackParams[vt.id] ?? ''} onChange={(e) => { setTrackParams({ ...trackParams, [vt.id]: e.target.value }); setMore(null); }}>
            <option value="">Линия параметра: нет</option>
            {[...opts].map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>}
        </div>, hostDoc.body);
      })()}
      <div className="body" style={{ gridTemplateColumns: `${TOOLS_W}px ${namesW}px minmax(0, 1fr)` }}>
        <ToolStrip model={model} />
        <NamesResize model={model} left={TOOLS_W} width={namesW} />
        <div className={`names ${narrow ? 'narrow' : ''}`} ref={names} onContextMenu={(e) => model.openMenu(e, 'timeline')}>{rows.map((r) => {
          if (r.vtrack) {
            const vt = r.vtrack, solo = model.videoSolo.has(vt.id), col = model.videoCollapsed.has(vt.id);
            const stop = (e: React.MouseEvent) => e.stopPropagation();
            const options = lineOptions(vt.id), open = openAt.filter((o) => o.track === vt.id);
            return (
              <section key={r.id} className="track-curve-header" style={{ height: r.h }}>
              <div style={{ height: videoHeight(vt.id, col) }} className={`a-head v-head ${model.isSelected({ kind: 'videoTrack', id: vt.id }) ? 'sel' : ''}`} onMouseDown={(e) => pickAt(e, { kind: 'videoTrack', id: vt.id }, doc.videoTracks.map((x) => ({ kind: 'videoTrack' as const, id: x.id })))} onContextMenu={(e) => model.openMenu(e, 'videoTrack', { kind: 'videoTrack', id: vt.id })}>
                <button className="mini fold" aria-label={`${col ? 'Развернуть' : 'Свернуть'} ${vt.name}`} title={col ? 'Развернуть' : 'Свернуть'} onMouseDown={stop} onClick={() => model.toggleVideoCollapsed(vt.id)}><Icon name={col ? 'right' : 'down'} /></button>
                <input key={vt.name} className="track-name" aria-label={`Имя дорожки ${vt.name}`} title="Имя дорожки — клик, чтобы переименовать" defaultValue={vt.name} disabled={vt.locked} onMouseDown={stop} onContextMenu={undefined}
                  onFocus={(e) => e.currentTarget.select()}
                  onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.currentTarget.value = vt.name; e.currentTarget.blur(); } }}
                  onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== vt.name) model.dispatch([{ type: 'set_video_track', track: vt.id, name: v }], 'имя дорожки'); else e.target.value = vt.name; }} />
                <button className={`mini icon ${vt.hidden ? 'on' : ''}`} aria-label={`Скрыть ${vt.name}`} aria-pressed={!!vt.hidden} title={vt.hidden ? 'Показать дорожку' : 'Скрыть дорожку — не рисуется ни в превью, ни в экспорте'} onMouseDown={stop}
                  onClick={() => model.dispatch([{ type: 'set_video_track', track: vt.id, hidden: !vt.hidden }], vt.hidden ? 'показать дорожку' : 'скрыть дорожку')}><Icon name={vt.hidden ? 'eyeoff' : 'eye'} /></button>
                {!narrow && <>
                  <button className={`mini icon ${solo ? 'on' : ''}`} aria-label={`Solo ${vt.name}`} title="Solo — смотреть только эту дорожку; в экспорт не влияет" onMouseDown={stop} onClick={() => model.toggleVideoSolo(vt.id)}><Icon name="solo" /></button>
                  <button className={`mini icon ${vt.locked ? 'on' : ''}`} aria-label={`Замок ${vt.name}`} title="Замок — шоты дорожки нельзя менять (ни тебе, ни Claude)" onMouseDown={stop}
                    onClick={() => model.dispatch([{ type: 'set_video_track', track: vt.id, locked: !vt.locked }], vt.locked ? 'снять замок' : 'замок дорожки')}><Icon name={vt.locked ? 'lock' : 'unlock'} /></button>
                  {open.length > 0 && <button className={`mini icon ${focused ? 'on' : ''}`}
                    aria-label="Фокус Velocity" aria-pressed={focused} title="Фокус Velocity · повторный клик или Esc — обычная высота"
                    onMouseDown={stop} onClick={() => model.setVelocityFocus(!focused)}><Icon name="curve" /></button>}
                  {!col && options.size > 0 && <select aria-label={`Линия параметра ${vt.name}`} value={trackParams[vt.id] ?? ''}
                    className={`mini track-curve-select ${trackParams[vt.id] ? 'on' : ''}`} onMouseDown={stop}
                    title={options.get(trackParams[vt.id] ?? '') ?? 'Линия параметра'}
                    onChange={(e) => setTrackParams({ ...trackParams, [vt.id]: e.target.value })}>
                    <option value="">ƒ</option>
                    {[...options].map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                  </select>}
                </>}
                {narrow && <button className="mini icon" aria-label={`Ещё: ${vt.name}`} aria-haspopup="menu" title="Ещё: Solo, замок, фокус, линия параметра" onMouseDown={stop}
                  onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMore(more?.id === vt.id ? null : { id: vt.id, x: r.left, y: r.bottom + 4 }); }}><Icon name="more" /></button>}
              </div>
              {open.map(({ shot, placed }) => <div key={shot.id} className="clip-tree" role="group" aria-label={`Параметры: ${shot.name}`}>
                <div className={`tr clip-name ${model.isSelected({ kind: 'shot', id: shot.id }) ? 'sel' : ''}`} style={{ height: CLIP_HEAD_H }}>
                  <button className="tr-fold" aria-label={`Свернуть параметры ${shot.name}`} aria-expanded onClick={() => model.toggleRow('openClips', shot.id)}><Icon name="down" size={12} /></button>
                  <button className="tr-l" title={shot.name} onClick={(e) => model.pick({ kind: 'shot', id: shot.id }, model.pickMode(e), model.clipOrder())}>{shot.name}</button>
                </div>
                {placed.map((p) => <TreeName key={p.row.id} model={model} placed={p} onEdit={popover.open} selectOwner={(path) => {
                  // эффект слоя выделяет слой, эффект клипа — клип: их карточка и открывается в инспекторе
                  const l = /\/layers\/([^/]+)\//.exec(path)?.[1], ref = l ? { kind: 'layer' as const, shot: shot.id, id: l } : { kind: 'shot' as const, id: shot.id };
                  if (!model.isSelected(ref)) model.select(ref);
                }} />)}
              </div>)}
              {!col && <button className="video-track-resize" aria-label={`Высота дорожки ${vt.name}`} title="Изменить высоту дорожки" style={{ top: videoHeight(vt.id, col) - 4 }} onPointerDown={(e) => resizeVideo(e, vt.id)} />}
              {!col && trackParams[vt.id] && <div className="track-curve-label">{options.get(trackParams[vt.id]!)}</div>}
              </section>
            );
          }
          if (r.atrack && !r.band) {
            const at = r.atrack, solo = model.audioSolo.has(at.id);
            return (
              <div key={r.id} style={{ height: r.h }} className={`a-head ${model.isSelected({ kind: 'audioTrack', id: at.id }) ? 'sel' : ''}`} onMouseDown={(e) => pickAt(e, { kind: 'audioTrack', id: at.id }, doc.audioTracks.map((x) => ({ kind: 'audioTrack' as const, id: x.id })))} onContextMenu={(e) => model.openMenu(e, 'audioTrack', { kind: 'audioTrack', id: at.id })}>
                <span className="grow">{at.name}</span>
                <button className={`mini ${at.muted ? 'on' : ''}`} aria-label={`Без звука ${at.name}`} title="Без звука — и в экспорте" onMouseDown={(e) => e.stopPropagation()}
                  onClick={() => model.dispatch([{ type: 'set_audio_track', track: at.id, muted: !at.muted }], at.muted ? 'включить дорожку' : 'заглушить дорожку')}><Icon name={at.muted ? 'mute' : 'speaker'} /></button>
                <button className={`mini ${solo ? 'on' : ''}`} aria-label={`Solo ${at.name}`} title="Solo — только для прослушивания, в экспорт не влияет" onMouseDown={(e) => e.stopPropagation()}
                  onClick={() => model.toggleAudioSolo(at.id)}><Icon name="solo" /></button>
              </div>
            );
          }
          if (r.id === 'ruler') return (
            <div key={r.id} className="n-ruler" style={{ height: r.h }}>
              <TreeTools model={model} />
              <input key={doc.comp.duration} className="dur-input" type="number" aria-label="Длина клипа" title="Длина клипа (с). Ещё — тянуть конец клипа на таймлайне" min={0.1} step={0.1} defaultValue={doc.comp.duration}
                onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                onBlur={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v > 0) model.setDuration(v); else e.target.value = String(doc.comp.duration); }} />
            </div>);
          return <div key={r.id} style={{ height: r.h, color: r.band ? BAND[r.band][1] : undefined }}>{r.name}</div>;
        })}</div>
        <div className="scroller" ref={scroller} onContextMenu={(e) => model.openMenu(e, 'timeline')}>
          <div className="content" style={{ width, height }}>
            <Ruler model={model} canvasRef={ruler.canvasRef} capRef={ruler.capRef} width={width} height={RULER_H} onScrub={scrub}>
              {doc.markers.map((m) => {
                const t = resolveTime(tc, m.time);
                const shown = drag && dragWhat === `m:${m.id}` ? drag.t : t;
                return <div key={m.id} className={`marker ${m.kind === 'auto' ? 'auto' : ''} ${model.isSelected({ kind: 'marker', id: m.id }) ? 'sel' : ''}`} style={{ left: x(shown), top: 16, borderColor: m.color }} title="Тяни, чтобы сдвинуть; привязанное к метке поедет вместе с ней"
                  onContextMenu={(e) => model.openMenu(e, 'marker', { kind: 'marker', id: m.id })}
                  onMouseDown={(e) => { pickAt(e, { kind: 'marker', id: m.id }, doc.markers.map((x) => ({ kind: 'marker' as const, id: x.id }))); setDragWhat(`m:${m.id}`); dragTime(e, t, (nt) => model.dispatch([{ type: 'set_marker', marker: m.id, time: retime(doc, m.time, nt) as never }], 'сдвиг метки'), 2, { markers: new Set([m.id]) }); }}>{m.name || '•'}</div>;
              })}
              {!range && (() => {
                // отрезка нет: приглушённые ручки по краям линейки — потяни любую, и отрезок появится (I / O ставят край в плейхед)
                const make = (edge: 'in' | 'out', t: number) => {
                  const r = rangeEdge(doc, edge, t, model.snap);
                  if ('error' in r) return model.toast(r.error, 'error');
                  model.dispatch([{ type: 'set_range', range: r }], edge === 'in' ? 'вход отрезка' : 'выход отрезка');
                };
                const gin = drag && dragWhat === 'range:in' ? drag.t : 0, gout = drag && dragWhat === 'range:out' ? drag.t : shownDur;
                return <>
                  <div className="range-edge in ghost" style={{ left: x(gin) + (gin === 0 ? 5 : 0) }} aria-label="Вход отрезка" title="Вход отрезка — потяни, чтобы задать отрезок (I — в плейхед, Shift — без снапа)"
                    onMouseDown={(e) => { setDragWhat('range:in'); dragTime(e, 0, (t) => make('in', t), 2, { kinds: new Set(['range'] as const) }); }} />
                  <div className="range-edge out ghost" style={{ left: x(gout) - (gout === shownDur ? 9 : 0) }} aria-label="Выход отрезка" title="Выход отрезка — потяни, чтобы задать отрезок (O — в плейхед, Shift — без снапа)"
                    onMouseDown={(e) => { setDragWhat('range:out'); dragTime(e, shownDur, (t) => make('out', t), 2, { kinds: new Set(['range'] as const) }); }} />
                </>;
              })()}
              {range && (() => {
                const a = drag && dragWhat === 'range:in' ? drag.t : range.a, b = drag && dragWhat === 'range:out' ? drag.t : range.b;
                const cr = doc.comp.range!;
                const setEdge = (edge: 'in' | 'out', t: number) => {
                  const next = { in: edge === 'in' ? retime(doc, cr.in, Math.min(t, range.b - 1 / doc.comp.fps)) : cr.in, out: edge === 'out' ? retime(doc, cr.out, Math.max(t, range.a + 1 / doc.comp.fps)) : cr.out };
                  model.dispatch([{ type: 'set_range', range: next }], edge === 'in' ? 'вход отрезка' : 'выход отрезка');
                };
                return <>
                  <div className="range-bar" style={{ left: x(a), width: Math.max(2, x(b) - x(a)) }} aria-label="Отрезок" title="Отрезок вход/выход: плеер крутит его, экспорт может взять только его. I / O — поставить в плейхед, Alt+X — убрать" />
                  <div className="range-edge in" style={{ left: x(a) }} aria-label="Вход отрезка" title="Вход отрезка — тяни (Shift — без снапа)"
                    onMouseDown={(e) => { setDragWhat('range:in'); dragTime(e, range.a, (t) => setEdge('in', t), 2, { kinds: new Set(['range'] as const) }); }} />
                  <div className="range-edge out" style={{ left: x(b) }} aria-label="Выход отрезка" title="Выход отрезка — тяни (Shift — без снапа)"
                    onMouseDown={(e) => { setDragWhat('range:out'); dragTime(e, range.b, (t) => setEdge('out', t), 2, { kinds: new Set(['range'] as const) }); }} />
                  <button className="range-clear" style={{ left: x(b) + 8 }} aria-label="Убрать отрезок" title="Убрать отрезок (Alt+X)" onMouseDown={(e) => e.stopPropagation()} onClick={() => model.clearRange()}><Icon name="close" /></button>
                </>;
              })()}
            </Ruler>
            <canvas className="bg" ref={canvas} />
            <div className="layer" style={{ width, height }}>
              {rows.filter((r) => r.vtrack).map((r) => <div key={r.id} className={`vrow ${r.vtrack!.hidden ? 'hidden' : ''}`} style={{ position: 'absolute', left: 0, top: top[r.id], width, height: r.h }} onMouseDown={seekAt} />)}
              {shotSpans(doc).map(({ shot, start, end }) => {
                const ar = arrange?.get(shot.id);
                const a = ar ? ar.start : drag && dragWhat === `${shot.id}:start` ? drag.t : start, b = ar ? ar.end : drag && dragWhat === `${shot.id}:end` ? drag.t : end;
                const trackId = shotTrack?.id === shot.id ? shotTrack.track : shot.track;
                const vt = doc.videoTracks.find((t) => t.id === trackId), ty = top[`vtrack:${trackId}`];
                if (!vt || ty === undefined) return null;
                const h = videoHeight(vt.id, model.videoCollapsed.has(vt.id)) - 8;
                const op = Number(shot.params.opacity?.value ?? 1), bl = String(shot.params.blend?.value ?? 'normal');
                const mediaLayer = shot.layers.find((layer) => layer.type === 'media' && layer.source?.startsWith('media:'));
                const media = mediaLayer && doc.media.find((item) => `media:${item.id}` === mediaLayer.source);
                const collapsed = model.videoCollapsed.has(vt.id);
                const trackOptions = (params.get(shot.id) ?? []).filter((p) => `${p.name}:${p.spec.type}` === trackParams[trackId]);
                const trackParam = trackOptions.find((p) => p.animated) ?? trackOptions[0];
                const layout = rows.find((r) => r.vtrack?.id === trackId)!;
                const clipOpen = !collapsed && model.openClips.has(shot.id);
                return (
                  <Fragment key={shot.id}>
                  <div className={`clip ${model.isSelected({ kind: 'shot', id: shot.id }) ? 'sel' : ''} ${model.claude.isMarked(`shots/${shot.id}`) ? 'claude-marked' : ''} ${vt.hidden ? 'off' : ''} ${vt.locked ? 'locked' : ''}`} style={{ left: x(a) + 1, width: Math.max(4, x(b) - x(a) - 2), top: ty + 4, height: h }}
                    onMouseDown={(e) => moveShot(e, shot.id, start)} onContextMenu={(e) => model.openMenu(e, 'shot', { kind: 'shot', id: shot.id })}
                    onDoubleClick={() => { if (shot.comp && doc.compositions.some((c) => c.id === shot.comp)) model.switchComposition(shot.comp); else model.setMode('scene'); }}
                    title={`${shot.name}${shot.transition ? ` → переход ${shot.transition.type}` : ''} · тяни за середину — сдвинуть (через соседа — поменяться местами), за края — длина (Alt + край — растянуть скоростью); Shift — без снапа, Alt — ключи остаются`}>
                    <span className="edge l" aria-label={`Начало шота ${shot.name}`} onMouseDown={(e) => { const rate = e.altKey; setDragWhat(`${shot.id}:start`); dragTime(e, start, (t) => model.dispatch([rate ? { type: 'stretch_shot', shot: shot.id, start: t } : { type: 'set_shot', shot: shot.id, start: retime(doc, shot.start, t) }], rate ? 'растяжение скоростью' : 'начало шота'), 2, { shots: new Set([shot.id]) }); }} />
                    {!collapsed && <button className="clip-curve-toggle" aria-label={`${clipOpen ? 'Свернуть' : 'Развернуть'} кривые ${shot.name}`}
                      onMouseDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} aria-expanded={clipOpen} onClick={() => { if (!clipOpen && !model.isSelected({ kind: 'shot', id: shot.id })) model.select({ kind: 'shot', id: shot.id }); model.toggleRow('openClips', shot.id); }}><Icon name={clipOpen ? 'down' : 'right'} /></button>}
                    {media && model.project && <ClipThumbnail dir={model.project.dir} media={media} />}
                    {shot.comp && doc.compositions.some((c) => c.id === shot.comp) && <button className="mini" aria-label={`Открыть композицию ${shot.name}`} onMouseDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); model.switchComposition(shot.comp); }}>Открыть</button>}
                    {shot.name}{shot.transition ? ' ⟩' : ''}{speedLabel(shot) && <span className="shot-speed" title="Время шота: скорость или ремап (в инспекторе шота)">{speedLabel(shot)}</span>}{op < 0.999 || bl !== 'normal' ? <span className="shot-mix">{op < 0.999 ? ` ${Math.round(op * 100)}%` : ''}{bl !== 'normal' ? ` · ${BLEND_LABELS[bl as BlendMode] ?? bl}` : ''}</span> : null}
                    <span className="edge r" aria-label={`Конец шота ${shot.name}`} onMouseDown={(e) => { const rate = e.altKey; setDragWhat(`${shot.id}:end`); dragTime(e, end, (t) => model.dispatch([rate ? { type: 'stretch_shot', shot: shot.id, end: t } : { type: 'set_shot', shot: shot.id, end: retime(doc, shot.end, t) }], rate ? 'растяжение скоростью' : 'конец шота'), 2, { shots: new Set([shot.id]) }); }} />
                  </div>
                  {!collapsed && trackParam && b > a && <div className="clip-curve track-curve"
                    style={{ left: x(a), width: x(b) - x(a), top: ty + layout.h - TRACK_CURVE_HEIGHT }}>
                    <InlineCurve model={model} path={trackParam.path} label={`${shot.name} · ${trackParam.label} · линия дорожки`} start={a} end={b} height={TRACK_CURVE_HEIGHT} locked={vt.locked} />
                  </div>}
                  </Fragment>
                );
              })}
              {/* дерево раскрытых клипов: подложка по длине клипа, на ней ромбы; рамка — выделить, двойной клик — новый ключ */}
              {openAt.map(({ shot, head: y0, bottom, start, end }) => <div key={shot.id} className={`tree-span ${model.isSelected({ kind: 'shot', id: shot.id }) ? 'sel' : ''}`} data-area="keys" role="group" aria-label={`Ключи клипа ${shot.name}`}
                style={{ left: x(start), width: Math.max(1, x(end) - x(start)), top: y0, height: bottom - y0 }}
                onMouseDown={(e) => startKeyBox(model, e, at, setBox, (b) => keysInBox(model, placedAll, b, model.zoom))}
                onDoubleClick={(e) => addKeyInRow(model, placedAll, at(e), e.shiftKey)} onContextMenu={(e) => model.openMenu(e, 'sceneTimeline')} />)}
              <TreeKeys model={model} rows={placedAll} zoom={model.zoom} clamp onEdit={popover.open} />
              {box && <div className="select-box" style={{ left: Math.min(box.x0, box.x1), top: Math.min(box.y0, box.y1), width: Math.abs(box.x1 - box.x0), height: Math.abs(box.y1 - box.y0) }} />}
              {top.words !== undefined && doc.words.map((w) => {
                const t = resolveTime(tc, w.t);
                const shown = drag && dragWhat === `w:${w.id}` ? drag.t : t;
                const d = drag && dragWhat === `wd:${w.id}` ? Math.max(0.05, drag.t - t) : w.d;
                if (wordEdit === w.id) {
                  return <input key={w.id} className="word-edit" autoFocus aria-label="Слово" defaultValue={w.text} style={{ left: x(t), top: top.words! + 2, width: Math.max(80, w.d * model.zoom) }}
                    onBlur={(e) => { const v = e.target.value.trim(); setWordEdit(null); if (v && v !== w.text) model.dispatch([{ type: 'set_word', word: w.id, text: v, accent: /^\*.+\*/.test(v) }], 'слово'); }}
                    onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setWordEdit(null); }} />;
                }
                return (
                  <div key={w.id} className={`clip word ${w.accent ? 'accent' : ''}`} style={{ left: x(shown), width: Math.max(4, d * model.zoom), top: top.words! + 3, height: 18 }}
                    title="Тяни — сдвинуть (снап к ¼ доли, Shift — без), край — длина, двойной клик — править, Alt+клик — удалить"
                    onMouseDown={(e) => {
                      if (e.altKey) { e.stopPropagation(); model.dispatch([{ type: 'remove_word', word: w.id }], 'слово удалено'); return; }
                      setDragWhat(`w:${w.id}`);
                      dragTime(e, t, (nt) => model.dispatch([{ type: 'move_word', word: w.id, t: retime(doc, w.t, nt) }], 'сдвиг слова'), 4);
                    }}
                    onDoubleClick={() => setWordEdit(w.id)}>
                    {w.text.replace(/\*/g, '')}
                    <span className="edge r" aria-label={`Длина слова ${w.text}`} onMouseDown={(e) => { setDragWhat(`wd:${w.id}`); dragTime(e, t + w.d, (end) => model.dispatch([{ type: 'set_word', word: w.id, d: Math.max(0.05, Math.round((end - t) * 10000) / 10000) }], 'длина слова'), 8); }} />
                  </div>
                );
              })}
              {doc.audioTracks.map((at) => (
                <div key={at.id} className={`clip track ${model.isSelected({ kind: 'audioTrack', id: at.id }) ? 'sel' : ''}`} style={{ left: 0, width, top: top[`atrack:${at.id}`]! + 1, height: 40 }}
                  onMouseDown={(e) => { pickAt(e, { kind: 'audioTrack', id: at.id }, doc.audioTracks.map((x) => ({ kind: 'audioTrack' as const, id: x.id }))); seekAt(e); }} aria-label={`Аудиодорожка ${at.name}`} onContextMenu={(e) => model.openMenu(e, 'audioTrack', { kind: 'audioTrack', id: at.id })} />
              ))}
              {doc.audio.map((c0) => {
                const c = clipOf(c0), ty = top[`atrack:${c.track}`];
                if (ty === undefined) return null;
                const sp = spanOf(c), wpx = Math.max(6, x(sp.b) - x(sp.a));
                return (
                  <div key={c.id} className={`clip audioclip ${model.isSelected({ kind: 'audio', id: c.id }) ? 'sel' : ''} ${c.muted ? 'muted' : ''}`} style={{ left: x(sp.a), width: wpx, top: ty + 2, height: 38 }}
                    aria-label={`Аудиоклип ${c.name}`} onMouseDown={(e) => dragClip(e, c0)} onContextMenu={(e) => model.openMenu(e, 'audio', { kind: 'audio', id: c.id })}
                    title={`${c.name} · тяни — сдвинуть (и на другую дорожку), края — обрезать, кружки сверху — появление и затухание; S — разрезать в плейхеде; Shift — без снапа`}>
                    <span className="aname">{c.role === 'sfx' ? 'SFX · ' : c.role === 'voice' ? 'Голос · ' : ''}{c.name}</span>
                    <span className="edge l" aria-label={`Начало клипа ${c.name}`} onMouseDown={(e) => dragTrim(e, c0, 'in')} />
                    <span className="edge r" aria-label={`Конец клипа ${c.name}`} onMouseDown={(e) => dragTrim(e, c0, 'out')} />
                    <span className="fade in" style={{ left: Math.min(wpx - 10, c.fadeIn * model.zoom) }} aria-label={`Появление ${c.name}`} title="Плавное появление — тяни вправо" onMouseDown={(e) => dragFade(e, c0, 'in')} />
                    <span className="fade out" style={{ right: Math.min(wpx - 10, c.fadeOut * model.zoom) }} aria-label={`Затухание ${c.name}`} title="Плавное затухание — тяни влево" onMouseDown={(e) => dragFade(e, c0, 'out')} />
                  </div>
                );
              })}
              {rows.filter((r) => r.band && r.atrack).map((r) => (
                <div key={r.id} style={{ position: 'absolute', left: 0, top: top[r.id], width, height: r.h, cursor: 'copy' }} aria-label={`Удары: ${r.name}`}
                  title="Клик — добавить удар, тянуть — сдвинуть, Alt+клик или правый клик — удалить"
                  onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }} onMouseDown={(e) => editOnsets(e, r.atrack!, r.band!)} />
              ))}
              <div className="comp-end" style={{ left: x(shownDur), height }} aria-label="Конец клипа" title="Конец клипа — тяни, чтобы изменить длину (снап к долям, Shift — без)"
                onMouseDown={(e) => { setDragWhat('comp:end'); dragTime(e, doc.comp.duration, (t) => model.setDuration(t), 2, { kinds: new Set(['bounds'] as const) }); }} />
              {range && (() => {
                const a = drag && dragWhat === 'range:in' ? drag.t : range.a, b = drag && dragWhat === 'range:out' ? drag.t : range.b;
                return <>
                  <div className="range-shade" style={{ left: 0, width: x(a), height }} />
                  <div className="range-shade" style={{ left: x(b), width: Math.max(0, width - x(b)), height }} />
                </>;
              })()}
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
