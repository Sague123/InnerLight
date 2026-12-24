import { useCallback, useRef, type ReactNode, type RefObject } from 'react';
import type { GridT } from '../../../core/schema.js';
import { winOf } from '../host-windows.js';
import type { AppModel } from '../model.js';
import { gridTicks, rulerMarks } from '../timeline-math.js';
import { PlayheadCap } from './PlayheadTime.js';

/** Линейка времени, закреплённая над строками: при прокрутке вниз по параметрам время и плейхед остаются на виду. */
export function Ruler({ model, canvasRef, capRef, width, height, onScrub, children, origin = 0, labelFrom = 0 }: { /** Время левого края оси, с; время, которое подписано нулём. */ origin?: number; labelFrom?: number; model: AppModel; canvasRef: RefObject<HTMLCanvasElement | null>; capRef: RefObject<HTMLDivElement | null>; width: number; height: number; onScrub: (e: React.MouseEvent) => void; children?: ReactNode }) {
  return (
    <div className="ruler-pin" style={{ width, height, marginBottom: -height }}>
      <canvas ref={canvasRef} />
      <div style={{ position: 'absolute', left: 0, top: 0, width, height, cursor: 'ew-resize' }} onMouseDown={onScrub} aria-label="Линейка времени" />
      {children}
      <PlayheadCap model={model} capRef={capRef} origin={origin} labelFrom={labelFrom} />
    </div>
  );
}

/** Рисование линейки на её холсте: доли и подписи секунд; extra — своё поверх (пререндер). */
export function useRulerDraw(scroller: RefObject<HTMLElement | null>) {
  const canvasRef = useRef<HTMLCanvasElement>(null), capRef = useRef<HTMLDivElement>(null);
  const draw = useCallback((o: { grid: GridT; zoom: number; end: number; height: number; origin?: number; labelFrom?: number; extra?: (g: CanvasRenderingContext2D, X: (t: number) => number) => void }) => {
    const c = canvasRef.current, sc = scroller.current;
    if (!c || !sc) return;
    const w = sc.clientWidth, h = o.height, dpr = winOf(sc).devicePixelRatio;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); c.style.width = `${w}px`; c.style.height = `${h}px`; }
    const origin = o.origin ?? 0, from = o.labelFrom ?? 0;
    const g = c.getContext('2d')!, left = sc.scrollLeft, t0 = Math.max(0, left / o.zoom + origin), t1 = Math.min(o.end, (left + w) / o.zoom + origin), X = (t: number) => (t - origin) * o.zoom - left;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#1e2024'; g.fillRect(0, 0, w, h);
    const beatPx = (60 / o.grid.bpm) * o.zoom;
    for (const k of gridTicks(o.grid, t0, t1)) { if (!k.major && beatPx < 8) continue; g.fillStyle = k.major ? '#3A3E46' : '#26292F'; g.fillRect(Math.round(X(k.t)), 0, 1, h); }
    g.font = '11px "JetBrains Mono", monospace';
    for (const m of rulerMarks(o.zoom, t0 - from, t1 - from)) { const px = Math.round(X(m.t + from)); g.fillStyle = '#5A606B'; g.fillRect(px, 14, 1, 10); g.fillStyle = '#9AA0AA'; g.fillText(m.label, px + 4, 15); }
    o.extra?.(g, X);
    g.fillStyle = '#24272C'; g.fillRect(0, h - 1, w, 1);
  }, [scroller]);
  return { canvasRef, capRef, draw };
}
