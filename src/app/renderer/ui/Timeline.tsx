import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AudioTrackT, ProjectDoc } from '../../../core/schema.js';
import { rangeOf } from '../../../core/range.js';
import { resolveTime, timeContext } from '../../../core/time.js';
import type { AppModel } from '../model.js';
import { arrangeShot, clampZoom, gridTicks, retime, shotSpans, snapTime, type SpanPos } from '../timeline-math.js';
import { useModel } from './App.js';
import { useWheelZoom, ZoomSlider } from './Zoom.js';

type Band = 'kick' | 'bass' | 'snare' | 'hat';
interface Row { id: string; name: string; h: number; track?: AudioTrackT; band?: Band }

const BAND = { kick: ['Бочка', '#FF9F43'], bass: ['Бас', '#B388FF'], snare: ['Снейр', '#4C8DFF'], hat: ['Хэты', '#C9CDD3'] } as const;
/** Правка ударов мышью: какой удар тянем (индекс в полосе) и куда. */
interface OnsetEdit { track: string; band: Band; index: number; t: number }

function rowsOf(doc: ProjectDoc): Row[] {
  const rows: Row[] = [{ id: 'ruler', name: 'Такты', h: 24 }, { id: 'markers', name: 'Метки', h: 22 }];
  const gridTrack = doc.audio.find((a) => a.id === doc.grid.source);
  if (gridTrack?.analysis?.sections.length) rows.push({ id: 'sections', name: 'Части', h: 22 });
  rows.push({ id: 'shots', name: 'Шоты', h: 38 });
  if (doc.words.length) rows.push({ id: 'words', name: 'Слова', h: 24 });
  for (const tr of doc.audio) {
    rows.push({ id: `audio:${tr.id}`, name: `${tr.role === 'sfx' ? 'SFX · ' : ''}${tr.name}`, h: 42, track: tr });
    // удары — под той дорожкой, которую анализировали
    if (tr.analysis) for (const band of ['kick', 'bass', 'snare', 'hat'] as const) rows.push({ id: `${band}:${tr.id}`, name: BAND[band][0], h: 16, track: tr, band });
  }
  return rows;
}

export function Timeline({ model }: { model: AppModel }) {
  useModel(model);
  const doc = model.doc!;
  const scroller = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), head = useRef<HTMLDivElement>(null), names = useRef<HTMLDivElement>(null);
  useWheelZoom(scroller, model);
  const rows = rowsOf(doc);
  const [drag, setDrag] = useState<{ t: number } | null>(null);
  const [dragWhat, setDragWhat] = useState<string | null>(null);
  const [onsetEdit, setOnsetEdit] = useState<OnsetEdit | null>(null);
  const [wordEdit, setWordEdit] = useState<string | null>(null);
  /** Предпросмотр перестановки шотов при перетаскивании шота целиком. */
  const [arrange, setArrange] = useState<Map<string, SpanPos> | null>(null);
  const top: Record<string, number> = {};
  let y = 0;
  for (const r of rows) { top[r.id] = y; y += r.h; }
  const height = y, width = Math.max(1, doc.comp.duration * model.zoom);
  const x = (t: number) => t * model.zoom;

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
    const ticks = gridTicks(doc.grid, Math.max(0, t0), Math.min(doc.comp.duration, t1));
    const beatPx = (60 / doc.grid.bpm) * model.zoom;
    g.font = '11px "JetBrains Mono", monospace';
    for (const k of ticks) {
      if (!k.major && beatPx < 8) continue;
      g.fillStyle = k.major ? '#3A3E46' : '#26292F';
      g.fillRect(Math.round(X(k.t)), 0, 1, height);
      if (k.major && (beatPx * doc.grid.beatsPerBar > 26 || k.bar % 4 === 1)) { g.fillStyle = '#9AA0AA'; g.fillText(String(k.bar), Math.round(X(k.t)) + 4, 15); }
    }
    // готовые кадры пререндера — зелёная полоска под линейкой
    if (model.cache.size) {
      const fps = doc.comp.fps;
      g.fillStyle = '#3DDC84';
      for (const [a, b] of model.cache.ranges()) g.fillRect(X(a / fps), 21, Math.max(1, ((b + 1 - a) / fps) * model.zoom), 3);
    }
    g.fillStyle = 'rgba(0,0,0,0.35)';
    if (X(doc.comp.duration) < w) g.fillRect(X(doc.comp.duration), 0, w, height);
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
    // волна и удары
    for (const r of rows) {
      if (!r.track) continue;
      const tr = r.track, ry = top[r.id]!;
      if (!r.band) {
        const pk = tr.file ? model.audio.peaks(tr.file) : null;
        const mid = ry + r.h / 2;
        g.fillStyle = tr.muted ? '#3A3E46' : tr.role === 'music' ? '#5B6270' : '#6B5B48';
        if (!pk) { g.fillStyle = '#9AA0AA'; g.fillText(tr.file ? 'загрузка…' : 'нет файла', 8, mid + 4); continue; }
        for (let px = 0; px < w; px++) {
          const ta = (left + px) / model.zoom - tr.offset, tb = (left + px + 1) / model.zoom - tr.offset;
          if (tb < 0) continue;
          let m = 0;
          for (let i = Math.max(0, Math.floor(ta * pk.rate)); i < Math.min(pk.data.length, Math.ceil(tb * pk.rate)); i++) m = Math.max(m, pk.data[i]!);
          if (m) { const hh = Math.max(1, m * (r.h / 2 - 3)); g.fillRect(px, mid - hh, 1, hh * 2); }
        }
      } else {
        const on = tr.analysis?.onsets[r.band] ?? [];
        g.fillStyle = BAND[r.band][1];
        const rad = r.band === 'hat' ? 2.5 : 4;
        const ed = onsetEdit && onsetEdit.track === tr.id && onsetEdit.band === r.band ? onsetEdit : null;
        for (let i = 0; i < on.length; i++) {
          const t = ed?.index === i ? ed.t : on[i]!;
          const px = X(t + tr.offset);
          if (px < -5 || px > w + 5) continue;
          g.beginPath(); g.arc(px, ry + r.h / 2, rad, 0, Math.PI * 2); g.fill();
        }
      }
    }
  }, [doc, model, model.zoom, rows, top, height, onsetEdit]);

  useLayoutEffect(draw);
  useEffect(() => {
    const sc = scroller.current!;
    const onScroll = () => { draw(); if (names.current) names.current.scrollTop = sc.scrollTop; };
    sc.addEventListener('scroll', onScroll);
    const ro = new ResizeObserver(draw);
    ro.observe(sc);
    return () => { sc.removeEventListener('scroll', onScroll); ro.disconnect(); };
  }, [draw]);
  // плейхед двигается без перерисовки React
  useEffect(() => model.onTick((t) => {
    if (head.current) head.current.style.left = `${t * model.zoom}px`;
    const sc = scroller.current;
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
  };
  const scrub = (e: React.MouseEvent) => {
    seekAt(e);
    const move = (ev: MouseEvent) => seekAt(ev as unknown as React.MouseEvent);
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const tc = timeContext(doc);
  const sel = model.selection;
  /** Перетаскивание края шота или метки: предпросмотр локально, команда — на отпускании. Shift — без снапа. */
  const dragTime = (e: React.MouseEvent, from: number, onDone: (t: number) => void, division = 2) => {
    e.stopPropagation();
    e.preventDefault();
    const x0 = e.clientX;
    let cur = from;
    const move = (ev: MouseEvent) => {
      const raw = from + (ev.clientX - x0) / model.zoom;
      cur = Math.max(0, model.snap && !ev.shiftKey ? snapTime(doc.grid, raw, division) : Math.round(raw * 1000) / 1000);
      setDrag({ t: cur });
    };
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); setDrag(null); if (Math.abs(cur - from) > 1e-6) onDone(cur); };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  /** Дорожка ударов: клик — добавить, тянуть — сдвинуть, Alt+клик / правый клик — удалить. */
  const editOnsets = (e: React.MouseEvent, tr: AudioTrackT, band: Band) => {
    e.preventDefault();
    const on = tr.analysis?.onsets[band] ?? [];
    const sc = scroller.current!;
    const toT = (cx: number) => (cx - sc.getBoundingClientRect().left + sc.scrollLeft) / model.zoom - tr.offset;
    const t = toT(e.clientX);
    let near = -1, best = 6 / model.zoom;
    on.forEach((o, i) => { if (Math.abs(o - t) <= best) { best = Math.abs(o - t); near = i; } });
    const save = (times: number[], label: string) => model.dispatch([{ type: 'set_onsets', track: tr.id, band, times }], label);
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
      setOnsetEdit({ track: tr.id, band, index: near, t: cur });
    };
    const up = () => {
      window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
      setOnsetEdit(null);
      if (moved) save(on.map((o, i) => (i === near ? cur : o)), `сдвиг удара (${BAND[band][0].toLowerCase()})`);
      else model.seek(on[near]! + tr.offset);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  /** Шот целиком: тянуть за середину. Снап к восьмым (Shift — без), соседи меняются местами; Alt — ключи остаются на месте. */
  const moveShot = (e: React.MouseEvent, id: string, start: number) => {
    e.stopPropagation();
    model.select({ kind: 'shot', id });
    if (e.button !== 0) return;
    e.preventDefault();
    const x0 = e.clientX;
    let res: SpanPos[] = [], moving = false, keepKeys = false;
    const move = (ev: MouseEvent) => {
      if (!moving && Math.abs(ev.clientX - x0) < 4) return;
      moving = true;
      keepKeys = ev.altKey;
      const raw = start + (ev.clientX - x0) / model.zoom;
      const desired = Math.max(0, model.snap && !ev.shiftKey ? snapTime(doc.grid, raw, 2) : raw);
      res = arrangeShot(doc, id, desired);
      setArrange(new Map(res.map((r) => [r.id, r])));
    };
    const up = () => {
      window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
      setArrange(null);
      if (!res.length) return;
      const cmds = res.map((r) => {
        const sh = doc.shots.find((s) => s.id === r.id)!;
        return { type: 'move_shot' as const, shot: r.id, start: retime(doc, sh.start, r.start), end: retime(doc, sh.end, r.end), withKeys: !keepKeys };
      });
      model.dispatch(cmds, res.length > 1 ? 'перестановка шотов' : 'сдвиг шота');
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  const analyzedTrack = sel?.kind === 'audio' ? doc.audio.find((a) => a.id === sel.id) : undefined;
  const range = rangeOf(doc);
  return (
    <section className="timeline" aria-label="Таймлайн"
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
      onDrop={(e) => {
        e.preventDefault();
        const paths = [...e.dataTransfer.files].map((f) => window.innerlight.pathForFile(f)).filter(Boolean);
        if (paths.length) void model.importAudio(paths);
      }}>
      <div className="toolbar">
        <button onClick={() => void model.importAudio()} title="Ctrl/Cmd+I">+ Аудио</button>
        <button onClick={() => model.addShot(1)}>+ Шот</button>
        <button onClick={() => model.splitShot()} title="S">Разрезать · S</button>
        <button onClick={() => model.addMarker()} title="M">Метка · M</button>
        <button onClick={() => model.setRangeEdge('in')} title="Вход отрезка в плейхед: плеер крутит отрезок, экспорт может взять только его">Вход · I</button>
        <button onClick={() => model.setRangeEdge('out')} title="Выход отрезка в плейхед">Выход · O</button>
        {doc.comp.range && <button className="ghost" onClick={() => model.clearRange()} title="Убрать отрезок (Alt+X)">× отрезок</button>}
        <button onClick={() => { model.lyricsOpen = true; model.changed(); }} title="Вставить текст песни и разложить по долям или тапом">Текст песни…</button>
        <button className={model.snap ? 'on' : ''} onClick={() => { model.snap = !model.snap; model.changed(); }}>Снап к долям</button>
        {analyzedTrack && <button className="primary" disabled={model.analysis[analyzedTrack.id]?.status === 'running' || !analyzedTrack.file || !model.audio.has(analyzedTrack.file)} onClick={() => void model.analyze(analyzedTrack.id)}>{model.analysis[analyzedTrack.id]?.status === 'running' ? 'Анализ…' : 'Анализ аудио…'}</button>}
        <div className="grow" />
        <span className="quiet small">Масштаб</span>
        <button className="ghost small" title="Весь клип по ширине" onClick={() => { const sc = scroller.current!; model.zoom = clampZoom((sc.clientWidth - 20) / doc.comp.duration); model.changed(); requestAnimationFrame(() => { sc.scrollLeft = 0; }); }}>Весь клип</button>
        <ZoomSlider model={model} />
      </div>
      <div className="body">
        <div className="names" ref={names}>{rows.map((r) => <div key={r.id} style={{ height: r.h, color: r.band ? BAND[r.band][1] : undefined }}>{r.name}</div>)}</div>
        <div className="scroller" ref={scroller}>
          <div className="content" style={{ width, height }}>
            <canvas className="bg" ref={canvas} />
            <div className="layer" style={{ width, height }}>
              <div style={{ position: 'absolute', left: 0, top: 0, width, height: 24, cursor: 'ew-resize' }} onMouseDown={scrub} aria-label="Линейка тактов" />
              {doc.markers.map((m) => {
                const t = resolveTime(tc, m.time);
                const shown = drag && dragWhat === `m:${m.id}` ? drag.t : t;
                return <div key={m.id} className={`marker ${m.kind === 'auto' ? 'auto' : ''} ${sel?.kind === 'marker' && sel.id === m.id ? 'sel' : ''}`} style={{ left: x(shown), top: top.markers! + 2, borderColor: m.color }} title="Тяни, чтобы сдвинуть; привязанное к метке поедет вместе с ней"
                  onMouseDown={(e) => { model.select({ kind: 'marker', id: m.id }); setDragWhat(`m:${m.id}`); dragTime(e, t, (nt) => model.dispatch([{ type: 'set_marker', marker: m.id, time: retime(doc, m.time, nt) as never }], 'сдвиг метки')); }}>{m.name || '•'}</div>;
              })}
              <div style={{ position: 'absolute', left: 0, top: top.shots, width, height: 38 }} onMouseDown={seekAt} />
              {shotSpans(doc).map(({ shot, start, end }) => {
                const ar = arrange?.get(shot.id);
                const a = ar ? ar.start : drag && dragWhat === `${shot.id}:start` ? drag.t : start, b = ar ? ar.end : drag && dragWhat === `${shot.id}:end` ? drag.t : end;
                return (
                  <div key={shot.id} className={`clip ${sel?.kind === 'shot' && sel.id === shot.id ? 'sel' : ''} ${model.claude.isMarked(`shots/${shot.id}`) ? 'claude-marked' : ''}`} style={{ left: x(a) + 1, width: Math.max(4, x(b) - x(a) - 2), top: top.shots! + 4, height: 30 }}
                    onMouseDown={(e) => moveShot(e, shot.id, start)}
                    onDoubleClick={() => model.setMode('scene')}
                    title={`${shot.name}${shot.transition ? ` → переход ${shot.transition.type}` : ''} · тяни за середину — сдвинуть (через соседа — поменяться местами), за края — длина; Shift — без снапа, Alt — ключи остаются`}>
                    <span className="edge l" aria-label={`Начало шота ${shot.name}`} onMouseDown={(e) => { setDragWhat(`${shot.id}:start`); dragTime(e, start, (t) => model.dispatch([{ type: 'set_shot', shot: shot.id, start: retime(doc, shot.start, t) }], 'начало шота')); }} />
                    {shot.name}{shot.transition ? ' ⟩' : ''}
                    <span className="edge r" aria-label={`Конец шота ${shot.name}`} onMouseDown={(e) => { setDragWhat(`${shot.id}:end`); dragTime(e, end, (t) => model.dispatch([{ type: 'set_shot', shot: shot.id, end: retime(doc, shot.end, t) }], 'конец шота')); }} />
                  </div>
                );
              })}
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
              {doc.audio.map((tr) => (
                <div key={tr.id} className={`clip track ${sel?.kind === 'audio' && sel.id === tr.id ? 'sel' : ''}`} style={{ left: 0, width, top: top[`audio:${tr.id}`]! + 1, height: 40 }}
                  onMouseDown={(e) => { model.select({ kind: 'audio', id: tr.id }); seekAt(e); }} aria-label={`Дорожка ${tr.name}`} />
              ))}
              {rows.filter((r) => r.band && r.track).map((r) => (
                <div key={r.id} style={{ position: 'absolute', left: 0, top: top[r.id], width, height: r.h, cursor: 'copy' }} aria-label={`Удары: ${r.name}`}
                  title="Клик — добавить удар, тянуть — сдвинуть, Alt+клик или правый клик — удалить"
                  onContextMenu={(e) => e.preventDefault()} onMouseDown={(e) => editOnsets(e, r.track!, r.band!)} />
              ))}
              {range && (() => {
                const a = drag && dragWhat === 'range:in' ? drag.t : range.a, b = drag && dragWhat === 'range:out' ? drag.t : range.b;
                const cr = doc.comp.range!;
                const setEdge = (edge: 'in' | 'out', t: number) => {
                  const next = { in: edge === 'in' ? retime(doc, cr.in, Math.min(t, range.b - 1 / doc.comp.fps)) : cr.in, out: edge === 'out' ? retime(doc, cr.out, Math.max(t, range.a + 1 / doc.comp.fps)) : cr.out };
                  model.dispatch([{ type: 'set_range', range: next }], edge === 'in' ? 'вход отрезка' : 'выход отрезка');
                };
                return <>
                  <div className="range-shade" style={{ left: 0, width: x(a), height }} />
                  <div className="range-shade" style={{ left: x(b), width: Math.max(0, width - x(b)), height }} />
                  <div className="range-bar" style={{ left: x(a), width: Math.max(2, x(b) - x(a)) }} aria-label="Отрезок" title="Отрезок вход/выход: плеер крутит его, экспорт может взять только его. I / O — поставить в плейхед, Alt+X — убрать" />
                  <div className="range-edge in" style={{ left: x(a) }} aria-label="Вход отрезка" title="Вход отрезка — тяни (Shift — без снапа)"
                    onMouseDown={(e) => { setDragWhat('range:in'); dragTime(e, range.a, (t) => setEdge('in', t)); }} />
                  <div className="range-edge out" style={{ left: x(b) }} aria-label="Выход отрезка" title="Выход отрезка — тяни (Shift — без снапа)"
                    onMouseDown={(e) => { setDragWhat('range:out'); dragTime(e, range.b, (t) => setEdge('out', t)); }} />
                </>;
              })()}
              <div className="playhead" ref={head} style={{ left: x(model.time) }} />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
