import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AudioTrackT, ProjectDoc } from '../../../core/schema.js';
import { resolveTime, timeContext } from '../../../core/time.js';
import type { AppModel } from '../model.js';
import { gridTicks, retime, shotSpans, snapTime } from '../timeline-math.js';
import { useModel } from './App.js';

interface Row { id: string; name: string; h: number; track?: AudioTrackT; band?: 'kick' | 'snare' | 'hat' }

const BAND = { kick: ['Бочка', '#FF9F43'], snare: ['Снейр', '#4C8DFF'], hat: ['Хэты', '#C9CDD3'] } as const;

function rowsOf(doc: ProjectDoc): Row[] {
  const rows: Row[] = [{ id: 'ruler', name: 'Такты', h: 24 }, { id: 'markers', name: 'Метки', h: 22 }];
  const gridTrack = doc.audio.find((a) => a.id === doc.grid.source);
  if (gridTrack?.analysis?.sections.length) rows.push({ id: 'sections', name: 'Части', h: 22 });
  rows.push({ id: 'shots', name: 'Шоты', h: 38 });
  if (doc.words.length) rows.push({ id: 'words', name: 'Слова', h: 24 });
  for (const tr of doc.audio) {
    rows.push({ id: `audio:${tr.id}`, name: `${tr.role === 'sfx' ? 'SFX · ' : ''}${tr.name}`, h: 42, track: tr });
    // удары — под той дорожкой, которую анализировали
    if (tr.analysis) for (const band of ['kick', 'snare', 'hat'] as const) rows.push({ id: `${band}:${tr.id}`, name: BAND[band][0], h: 16, track: tr, band });
  }
  return rows;
}

export function Timeline({ model }: { model: AppModel }) {
  useModel(model);
  const doc = model.doc!;
  const scroller = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), head = useRef<HTMLDivElement>(null), names = useRef<HTMLDivElement>(null);
  const rows = rowsOf(doc);
  const [drag, setDrag] = useState<{ t: number } | null>(null);
  const [dragWhat, setDragWhat] = useState<string | null>(null);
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
        for (const t of on) {
          const px = X(t + tr.offset);
          if (px < -5 || px > w + 5) continue;
          g.beginPath(); g.arc(px, ry + r.h / 2, rad, 0, Math.PI * 2); g.fill();
        }
      }
    }
  }, [doc, model, model.zoom, rows, top, height]);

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
  const dragTime = (e: React.MouseEvent, from: number, onDone: (t: number) => void) => {
    e.stopPropagation();
    e.preventDefault();
    const x0 = e.clientX;
    let cur = from;
    const move = (ev: MouseEvent) => {
      const raw = from + (ev.clientX - x0) / model.zoom;
      cur = Math.max(0, model.snap && !ev.shiftKey ? snapTime(doc.grid, raw, 2) : Math.round(raw * 1000) / 1000);
      setDrag({ t: cur });
    };
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); setDrag(null); if (Math.abs(cur - from) > 1e-6) onDone(cur); };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  const analyzedTrack = sel?.kind === 'audio' ? doc.audio.find((a) => a.id === sel.id) : undefined;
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
        <button className={model.snap ? 'on' : ''} onClick={() => { model.snap = !model.snap; model.changed(); }}>Снап к долям</button>
        {analyzedTrack && <button className="primary" disabled={model.analysis[analyzedTrack.id]?.status === 'running' || !analyzedTrack.file || !model.audio.has(analyzedTrack.file)} onClick={() => void model.analyze(analyzedTrack.id)}>{model.analysis[analyzedTrack.id]?.status === 'running' ? 'Анализ…' : 'Анализ аудио…'}</button>}
        <div className="grow" />
        <span className="quiet small">Масштаб</span>
        <input type="range" aria-label="Масштаб таймлайна" min={10} max={800} value={model.zoom} style={{ width: 140 }} onChange={(e) => { model.zoom = Number(e.target.value); model.changed(); }} />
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
                return <div key={m.id} className={`marker ${sel?.kind === 'marker' && sel.id === m.id ? 'sel' : ''}`} style={{ left: x(shown), top: top.markers! + 2, borderColor: m.color }} title="Тяни, чтобы сдвинуть; привязанное к метке поедет вместе с ней"
                  onMouseDown={(e) => { model.select({ kind: 'marker', id: m.id }); setDragWhat(`m:${m.id}`); dragTime(e, t, (nt) => model.dispatch([{ type: 'set_marker', marker: m.id, time: retime(doc, m.time, nt) as never }], 'сдвиг метки')); }}>{m.name || '•'}</div>;
              })}
              <div style={{ position: 'absolute', left: 0, top: top.shots, width, height: 38 }} onMouseDown={seekAt} />
              {shotSpans(doc).map(({ shot, start, end }) => {
                const a = drag && dragWhat === `${shot.id}:start` ? drag.t : start, b = drag && dragWhat === `${shot.id}:end` ? drag.t : end;
                return (
                  <div key={shot.id} className={`clip ${sel?.kind === 'shot' && sel.id === shot.id ? 'sel' : ''} ${model.claude.isMarked(`shots/${shot.id}`) ? 'claude-marked' : ''}`} style={{ left: x(a) + 1, width: Math.max(4, x(b) - x(a) - 2), top: top.shots! + 4, height: 30 }}
                    onMouseDown={(e) => { e.stopPropagation(); model.select({ kind: 'shot', id: shot.id }); }}
                    onDoubleClick={() => model.setMode('scene')}
                    title={`${shot.name}${shot.transition ? ` → переход ${shot.transition.type}` : ''} · тяни края, Shift — без снапа`}>
                    <span className="edge l" aria-label={`Начало шота ${shot.name}`} onMouseDown={(e) => { setDragWhat(`${shot.id}:start`); dragTime(e, start, (t) => model.dispatch([{ type: 'set_shot', shot: shot.id, start: retime(doc, shot.start, t) }], 'начало шота')); }} />
                    {shot.name}{shot.transition ? ' ⟩' : ''}
                    <span className="edge r" aria-label={`Конец шота ${shot.name}`} onMouseDown={(e) => { setDragWhat(`${shot.id}:end`); dragTime(e, end, (t) => model.dispatch([{ type: 'set_shot', shot: shot.id, end: retime(doc, shot.end, t) }], 'конец шота')); }} />
                  </div>
                );
              })}
              {top.words !== undefined && doc.words.map((w) => {
                const t = resolveTime(tc, w.t);
                return <div key={w.id} className={`clip word ${w.accent ? 'accent' : ''}`} style={{ left: x(t), width: Math.max(4, w.d * model.zoom), top: top.words! + 3, height: 18 }}>{w.text}</div>;
              })}
              {doc.audio.map((tr) => (
                <div key={tr.id} className={`clip track ${sel?.kind === 'audio' && sel.id === tr.id ? 'sel' : ''}`} style={{ left: 0, width, top: top[`audio:${tr.id}`]! + 1, height: 40 }}
                  onMouseDown={(e) => { model.select({ kind: 'audio', id: tr.id }); seekAt(e); }} aria-label={`Дорожка ${tr.name}`} />
              ))}
              <div className="playhead" ref={head} style={{ left: x(model.time) }} />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
