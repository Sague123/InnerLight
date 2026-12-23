import { useEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useHostDocument } from './DockWindows.js';
import type { AppModel } from '../model.js';
import { clampZoom, zoomAt, ZOOM_MAX, ZOOM_MIN } from '../timeline-math.js';
import { allWindows, allDocuments, winOf } from '../host-windows.js';

/**
 * Масштаб таймлайна щипком на трекпаде (браузер шлёт wheel с ctrlKey) и Ctrl/Cmd+колесо.
 * Точка под курсором остаётся на месте. Обычная прокрутка (два пальца) не трогается.
 */
export function useWheelZoom(scroller: RefObject<HTMLDivElement | null>, model: AppModel) {
  useEffect(() => {
    const sc = scroller.current;
    if (!sc) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      const r = zoomAt(model.zoom, sc.scrollLeft, e.clientX - sc.getBoundingClientRect().left, dy);
      if (r.zoom === model.zoom) return;
      model.zoom = r.zoom;
      model.changed();
      // контент станет шире только после перерисовки
      winOf(sc).requestAnimationFrame(() => { sc.scrollLeft = r.scrollLeft; });
    };
    sc.addEventListener('wheel', onWheel, { passive: false });
    return () => sc.removeEventListener('wheel', onWheel);
  }, [scroller, model]);
}

/** Ползунок масштаба в логарифмической шкале: от всего клипа до отдельных кадров. */
export function ZoomSlider({ model }: { model: AppModel }) {
  const lo = Math.log(ZOOM_MIN), hi = Math.log(ZOOM_MAX);
  return (
    <input className="zoom-slider" type="range" aria-label="Масштаб таймлайна" title="Масштаб: щипок на трекпаде или Ctrl/Cmd+колесо" min={0} max={1000}
      value={Math.round(((Math.log(model.zoom) - lo) / (hi - lo)) * 1000)}
      onChange={(e) => { model.zoom = clampZoom(Math.exp(lo + (Number(e.target.value) / 1000) * (hi - lo))); model.changed(); }} />
  );
}

/** «Масштаб ⌄» в шапке таймлайна: ползунок открывается под кнопкой, закрывается по клику снаружи и Esc. */
export function ZoomMenu({ model }: { model: AppModel }) {
  const hostDoc = useHostDocument(); // панель может быть в окне на другом мониторе — всплывающее там же
  const [open, setOpen] = useState<{ top: number; right: number } | null>(null);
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
    <button ref={button} className="ghost small zoom-button" aria-haspopup="dialog" aria-expanded={!!open} title="Масштаб таймлайна: щипок на трекпаде или Ctrl/Cmd+колесо"
      onClick={() => { const r = button.current!.getBoundingClientRect(); setOpen(open ? null : { top: r.bottom + 4, right: Math.max(8, winOf(button.current).innerWidth - r.right) }); }}>Масштаб <span aria-hidden>⌄</span></button>
    {open && createPortal(<div ref={pop} className="zoom-pop" role="dialog" aria-label="Масштаб" style={{ top: open.top, right: open.right }}><ZoomSlider model={model} /></div>, hostDoc.body)}
  </>;
}
