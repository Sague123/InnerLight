import { useEffect, useRef } from 'react';
import { Icon } from './Icons.js';
import type { AppModel } from '../model.js';
import { barBeatLabel, formatTime } from '../timeline-math.js';

/** Плеер под превью, как в макете: слева инструменты монтажа, по центру компактная группа «в начало · кадр назад · play/пауза · кадр вперёд» и рядом время с номером кадра, справа качество превью и пререндер. */
export function Transport({ model }: { model: AppModel }) {
  const doc = model.doc!;
  const time = useRef<HTMLSpanElement>(null), frame = useRef<HTMLSpanElement>(null);
  const fpsOf = () => model.doc?.compositions.find((c) => c.id === model.activeComposition)?.fps ?? model.doc?.comp.fps ?? 1;
  const frameOf = (t: number) => Math.floor(t * fpsOf() + 1e-6);
  const timeTitle = (t: number) => `Время · ${barBeatLabel(doc.grid, t)}`;
  useEffect(() => model.onTick((t) => {
    if (time.current) { time.current.textContent = formatTime(t); time.current.title = timeTitle(t); }
    if (frame.current) { frame.current.textContent = `кадр ${frameOf(t)}`; frame.current.title = `Номер кадра композиции · ${fpsOf()} FPS`; }
  }), [model]);
  const pre = model.prerender ? Math.round(((model.prerender.next - model.prerender.from) / (model.prerender.to - model.prerender.from + 1)) * 100) : 0;
  return (
    <div className="transport-bar" role="toolbar" aria-label="Плеер">
      <div className="transport-tools" role="group" aria-label="Инструменты таймлайна">
        {([['select', 'Выбор'], ['blade', 'Лезвие'], ['marker', 'Метка']] as const).map(([id, label]) =>
          <button key={id} className={model.timelineTool === id ? 'on' : 'ghost'} aria-label={label}
            aria-pressed={model.timelineTool === id} title={label} onClick={() => { model.timelineTool = id; model.changed(); }}><Icon name={id} /></button>)}
        <button className={model.snap ? 'on' : 'ghost'} aria-label="Магнит" aria-pressed={model.snap}
          title="Привязка к долям, меткам и краям клипов" onClick={() => { model.snap = !model.snap; model.changed(); }}><Icon name="magnet" /></button>
      </div>
      <div className="transport-center">
        <span className="transport" role="group" aria-label="Перемотка и воспроизведение">
          <button className="ghost" aria-label="В начало" title="В начало (Home)" onClick={() => model.seek(0)}><Icon name="start" /></button>
          <button className="ghost" aria-label="Кадр назад" title="Кадр назад (←)" onClick={() => model.step(-1)}><Icon name="back" /></button>
          <button className="primary play" aria-label={model.playing ? 'Пауза' : 'Воспроизвести'} title={`${model.playing ? 'Пауза' : 'Воспроизвести'} (Пробел)`} onClick={() => model.toggle()}><Icon name={model.playing ? 'pause' : 'play'} /></button>
          <button className="ghost" aria-label="Кадр вперёд" title="Кадр вперёд (→)" onClick={() => model.step(1)}><Icon name="next" /></button>
        </span>
        <span className="transport-readout">
          <span className="timecode" aria-label="Время" title={timeTitle(model.time)} ref={time}>{formatTime(model.time)}</span>
          <span className="quiet" aria-hidden>·</span>
          <span className="quiet mono frame-number" aria-label="Кадр композиции" title={`Номер кадра композиции · ${fpsOf()} FPS`} ref={frame}>{`кадр ${frameOf(model.time)}`}</span>
        </span>
      </div>
      <div className="transport-side">
        <select aria-label="Качество превью" title="Качество превью" value={model.previewQuality} onChange={(e) => model.setPreviewQuality(e.target.value as typeof model.previewQuality)}><option value="auto">Авто</option><option value="full">Полное</option><option value="half">½</option><option value="quarter">¼</option></select>
        <span className="sep" />
        {model.prerender
          ? <button className="on prerender" onClick={() => model.stopPrerender()} title="Остановить пререндер">Пререндер <span className="prerender-bar" role="progressbar" aria-valuenow={pre} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${pre}%` }} /></span> {pre} % ✕</button>
          : <button className="prerender" onClick={() => model.startPrerender()} title="Отрендерить выделенный шот или клип в память">Пререндер</button>}
      </div>
    </div>
  );
}
