import { useEffect, type RefObject } from 'react';
import type { AppModel } from '../model.js';
import { clampZoom, zoomAt, ZOOM_MAX, ZOOM_MIN } from '../timeline-math.js';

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
      requestAnimationFrame(() => { sc.scrollLeft = r.scrollLeft; });
    };
    sc.addEventListener('wheel', onWheel, { passive: false });
    return () => sc.removeEventListener('wheel', onWheel);
  }, [scroller, model]);
}

/** Ползунок масштаба в логарифмической шкале: от всего клипа до отдельных кадров. */
export function ZoomSlider({ model }: { model: AppModel }) {
  const lo = Math.log(ZOOM_MIN), hi = Math.log(ZOOM_MAX);
  return (
    <input type="range" aria-label="Масштаб таймлайна" title="Масштаб: щипок на трекпаде или Ctrl/Cmd+колесо" min={0} max={1000} style={{ width: 140 }}
      value={Math.round(((Math.log(model.zoom) - lo) / (hi - lo)) * 1000)}
      onChange={(e) => { model.zoom = clampZoom(Math.exp(lo + (Number(e.target.value) / 1000) * (hi - lo))); model.changed(); }} />
  );
}
