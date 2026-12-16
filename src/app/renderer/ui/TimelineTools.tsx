import { Icon } from './Icons.js';
import type { AppModel } from '../model.js';

/** Инструменты монтажа (выбор, лезвие, метка, магнит) — в панели инструментов таймлайна, где они и работают. */
export function TimelineTools({ model }: { model: AppModel }) {
  return (
    <div className="transport-tools" role="group" aria-label="Инструменты таймлайна">
      {([['select', 'Выбор'], ['blade', 'Лезвие'], ['marker', 'Метка']] as const).map(([id, label]) =>
        <button key={id} className={model.timelineTool === id ? 'on' : 'ghost'} aria-label={label}
          aria-pressed={model.timelineTool === id} title={label} onClick={() => { model.timelineTool = id; model.changed(); }}><Icon name={id} /></button>)}
      <button className={model.snap ? 'on' : 'ghost'} aria-label="Магнит" aria-pressed={model.snap}
        title="Привязка к долям, меткам и краям клипов" onClick={() => { model.snap = !model.snap; model.changed(); }}><Icon name="magnet" /></button>
    </div>
  );
}
