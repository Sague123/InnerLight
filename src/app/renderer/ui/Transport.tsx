import { useEffect, useRef } from 'react';
import { Icon } from './Icons.js';
import type { AppModel } from '../model.js';
import { barBeatLabel, formatTime } from '../timeline-math.js';

/** Плеер под превью: доля и кадр назад/вперёд, play/pause, время и такт (как в AE и Premiere). */
export function Transport({ model }: { model: AppModel }) {
  const doc = model.doc!;
  const time = useRef<HTMLSpanElement>(null), bar = useRef<HTMLSpanElement>(null), frame = useRef<HTMLSpanElement>(null);
  const currentFrame = (t: number) => { const fps = model.doc?.compositions.find((c) => c.id === model.activeComposition)?.fps ?? model.doc?.comp.fps ?? 1; return `Кадр ${Math.floor(t * fps + 1e-6)} · ${fps} FPS`; };
  useEffect(() => model.onTick((t) => {
    if (time.current) time.current.textContent = formatTime(t);
    if (frame.current) frame.current.textContent = currentFrame(t);
    if (bar.current && model.doc) bar.current.textContent = barBeatLabel(model.doc.grid, t);
  }), [model]);
  return (
    <div className="transport-bar" role="toolbar" aria-label="Плеер">
      <span className="timecode" ref={time}>{formatTime(model.time)}</span>
      <span className="quiet small mono" aria-label="Кадр композиции" ref={frame}>{currentFrame(model.time)}</span>
      <div className="grow" />
      <span className="transport">
        <button className="ghost" aria-label="В начало" title="В начало (Home)" onClick={() => model.seek(0)}><Icon name="start" /></button>
        <button className="ghost" aria-label="Доля назад" title="Доля назад (Shift+←)" onClick={() => model.stepBeat(-1)}><Icon name="beatback" /></button>
        <button className="ghost" aria-label="Кадр назад" title="Кадр назад (←)" onClick={() => model.step(-1)}><Icon name="back" /></button>
        <button className="primary" aria-label={model.playing ? 'Пауза' : 'Воспроизвести'} title="Пробел" onClick={() => model.toggle()} style={{ minWidth: 48 }}><Icon name={model.playing ? 'pause' : 'play'} /></button>
        <button className="ghost" aria-label="Кадр вперёд" title="Кадр вперёд (→)" onClick={() => model.step(1)}><Icon name="next" /></button>
        <button className="ghost" aria-label="Доля вперёд" title="Доля вперёд (Shift+→)" onClick={() => model.stepBeat(1)}><Icon name="beatnext" /></button>
      </span>
      <span className="preview-controls">
        <select aria-label="Качество превью" title="Качество превью" value={model.previewQuality} onChange={(e) => model.setPreviewQuality(e.target.value as typeof model.previewQuality)}><option value="auto">Авто</option><option value="full">Полное</option><option value="half">½</option><option value="quarter">¼</option></select>
        {model.prerender ? <button className="on" onClick={() => model.stopPrerender()} title="Остановить пререндер">Пререндер {Math.round(((model.prerender.next - model.prerender.from) / (model.prerender.to - model.prerender.from + 1)) * 100)} % ✕</button> : <button onClick={() => model.startPrerender()} title="Отрендерить выделенный шот или клип в память">Пререндер</button>}
      </span>
      <div className="grow" />
      <div className="transport-tools" role="group" aria-label="Инструменты таймлайна">
        {([['select', 'Выбор'], ['blade', 'Лезвие'], ['marker', 'Метка']] as const).map(([id, label]) =>
          <button key={id} className={model.timelineTool === id ? 'on' : 'ghost'} aria-label={label}
            aria-pressed={model.timelineTool === id} title={label} onClick={() => { model.timelineTool = id; model.changed(); }}><Icon name={id} /></button>)}
        <button className={model.snap ? 'on' : 'ghost'} aria-label="Магнит" aria-pressed={model.snap}
          title="Привязка к долям, меткам и краям клипов" onClick={() => { model.snap = !model.snap; model.changed(); }}><Icon name="magnet" /></button>
      </div>
      <span className="quiet mono small" ref={bar}>{barBeatLabel(doc.grid, model.time)}</span>
    </div>
  );
}
