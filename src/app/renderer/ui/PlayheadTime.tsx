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
export function syncPlayhead(head: HTMLDivElement | null, scroller: HTMLElement | null, model: AppModel, t: number) {
  if (!head) return;
  head.style.left = `${t * model.zoom}px`;
  const badge = head.firstElementChild as HTMLElement | null;
  if (!badge) return;
  const text = playheadText(model, t);
  if (badge.textContent !== text) badge.textContent = text;
  badge.classList.toggle('flip', !!scroller && t * model.zoom - scroller.scrollLeft > scroller.clientWidth - 150);
}

/** Плейхед с подписью времени. */
export function Playhead({ model, headRef }: { model: AppModel; headRef: React.RefObject<HTMLDivElement | null> }) {
  return <div className="playhead" ref={headRef} style={{ left: model.time * model.zoom }}><span className="playhead-time" aria-label="Время плейхеда">{playheadText(model, model.time)}</span></div>;
}
