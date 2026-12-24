import type { AppModel } from '../model.js';
import { formatTime } from '../timeline-math.js';

/** Частота кадров активной композиции (главной или открытого прекомпа). */
export const activeFps = (model: AppModel) => model.doc?.compositions.find((c) => c.id === model.activeComposition)?.fps ?? model.doc?.comp.fps ?? 1;

/** Номер кадра показываем, только когда масштаб такой, что кадры на линейке различимы (от ~6 px на кадр). */
const FRAME_PX = 6;

export function playheadText(model: AppModel, t: number): string {
  const fps = activeFps(model);
  return model.zoom / fps >= FRAME_PX ? `${formatTime(t)} · кадр ${Math.floor(t * fps + 1e-6)}` : formatTime(t);
}

/** Плейхед без перерисовки React: позиция, время рядом с ним на линейке (у правого края — слева от линии). */
export function syncPlayhead(head: HTMLDivElement | null, scroller: HTMLElement | null, model: AppModel, t: number, origin = 0, labelFrom = 0) {
  if (!head) return;
  const px = (t - origin) * model.zoom;
  head.style.left = `${px}px`;
  const badge = head.firstElementChild as HTMLElement | null;
  if (!badge) return;
  const text = playheadText(model, t - labelFrom);
  if (badge.textContent !== text) badge.textContent = text;
  badge.classList.toggle('flip', !!scroller && px - scroller.scrollLeft > scroller.clientWidth - 150);
}

/** Подпись времени плейхеда на закреплённой линейке; сама линия — `Playhead bare` в содержимом под ней. */
export function PlayheadCap({ model, capRef, origin = 0, labelFrom = 0 }: { model: AppModel; capRef: React.RefObject<HTMLDivElement | null>; origin?: number; labelFrom?: number }) {
  return <div className="playhead-cap" ref={capRef} style={{ left: (model.time - origin) * model.zoom }}><span className="playhead-time" aria-label="Время плейхеда">{playheadText(model, model.time - labelFrom)}</span></div>;
}

/** Плейхед с подписью времени (bare — только линия). */
export function Playhead({ model, headRef, bare = false, origin = 0 }: { model: AppModel; headRef: React.RefObject<HTMLDivElement | null>; bare?: boolean; origin?: number }) {
  return <div className="playhead" ref={headRef} style={{ left: (model.time - origin) * model.zoom }}>{!bare && <span className="playhead-time" aria-label="Время плейхеда">{playheadText(model, model.time)}</span>}</div>;
}
