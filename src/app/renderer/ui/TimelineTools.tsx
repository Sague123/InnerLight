import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useHostDocument } from './DockWindows.js';
import { Icon } from './Icons.js';
import type { AppModel } from '../model.js';
import { allWindows, allDocuments } from '../host-windows.js';

/** Магнит: кнопка открывает меню привязки («Снап к долям»); горит, пока привязка включена. */
function MagnetMenu({ model }: { model: AppModel }) {
  const hostDoc = useHostDocument(); // панель может быть в окне на другом мониторе — всплывающее там же
  const [open, setOpen] = useState<{ top: number; left: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null), pop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { const n = e.target as Node; if (!pop.current?.contains(n) && !button.current?.contains(n)) setOpen(null); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(null); button.current?.focus(); } };
    const close = () => setOpen(null);
    allDocuments.addEventListener('mousedown', down); allDocuments.addEventListener('keydown', key, true); allWindows.addEventListener('resize', close);
    return () => { allDocuments.removeEventListener('mousedown', down); allDocuments.removeEventListener('keydown', key, true); allWindows.removeEventListener('resize', close); };
  }, [open]);
  return <>
    <button ref={button} className={model.snap ? 'on' : 'ghost'} aria-label="Магнит" aria-haspopup="menu" aria-expanded={!!open}
      title="Магнит: привязка к долям, меткам и краям клипов" onClick={() => { const r = button.current!.getBoundingClientRect(); setOpen(open ? null : { top: r.bottom + 4, left: r.left }); }}><Icon name="magnet" /></button>
    {open && createPortal(<div ref={pop} className="magnet-pop" role="menu" aria-label="Магнит" style={{ top: open.top, left: open.left }}>
      <button role="menuitemcheckbox" aria-checked={model.snap} className={model.snap ? 'on' : ''} onClick={() => { model.snap = !model.snap; model.changed(); }}>
        <span aria-hidden>{model.snap ? '✓' : ''}</span>Снап к долям
      </button>
      <p className="quiet small">Доли, метки и края клипов. Shift при перетаскивании — без снапа.</p>
    </div>, hostDoc.body)}
  </>;
}

/** Инструменты монтажа (выбор, лезвие, метка, магнит) — единственная панель инструментов таймлайна. Метка — ещё и клавиша M. */
export function TimelineTools({ model }: { model: AppModel }) {
  return (
    <div className="transport-tools" role="group" aria-label="Инструменты таймлайна">
      {([['select', 'Выбор', 'Выбор'], ['blade', 'Лезвие', 'Лезвие: клик по клипу — разрез (S)'], ['marker', 'Метка', 'Метка: клик по таймлайну ставит метку (M — в плейхед)']] as const).map(([id, label, hint]) =>
        <button key={id} className={model.timelineTool === id ? 'on' : 'ghost'} aria-label={label}
          aria-pressed={model.timelineTool === id} title={hint} onClick={() => { model.timelineTool = id; model.changed(); }}><Icon name={id} /></button>)}
      <MagnetMenu model={model} />
    </div>
  );
}
