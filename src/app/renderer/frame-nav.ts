/**
 * Навигация по кадру в 2D-вьюпорте: только масштаб и сдвиг показа (CSS), не документ, не камера, не экспорт.
 * Чистые функции — покрыты тестами. Координаты курсора — от центра панели; z = 1 — кадр вписан в панель.
 */
export interface FrameView { z: number; x: number; y: number }

export const FRAME_ZOOM_MIN = 0.1;
export const FRAME_ZOOM_MAX = 16;
export const fitView = (): FrameView => ({ z: 1, x: 0, y: 0 });
export const clampFrameZoom = (z: number) => Math.min(FRAME_ZOOM_MAX, Math.max(FRAME_ZOOM_MIN, z));

/** Масштаб в `factor` раз с неподвижной точкой под курсором (cx, cy — от центра панели). */
export function zoomFrameAt(v: FrameView, factor: number, cx: number, cy: number): FrameView {
  const z = clampFrameZoom(v.z * factor), k = z / v.z;
  return { z, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k };
}

/** Кадр не уезжает целиком за край: на виду остаётся хотя бы `keep` пикселей. */
export function clampFramePan(v: FrameView, box: { w: number; h: number }, fit: { w: number; h: number }, keep = 48): FrameView {
  const mx = Math.max(0, box.w / 2 + (fit.w * v.z) / 2 - keep), my = Math.max(0, box.h / 2 + (fit.h * v.z) / 2 - keep);
  return { z: v.z, x: Math.min(mx, Math.max(-mx, v.x)), y: Math.min(my, Math.max(-my, v.y)) };
}

/** Процент от пикселей кадра: 100 % — один пиксель кадра на один пиксель экрана. */
export const framePercent = (v: FrameView, fitWidth: number, frameWidth: number) => Math.round(((fitWidth * v.z) / frameWidth) * 100);

/** «100 %»: масштаб, при котором пиксель кадра равен пикселю экрана; центр панели остаётся на месте. */
export function actualSize(v: FrameView, fitWidth: number, frameWidth: number): FrameView {
  return zoomFrameAt(v, frameWidth / (fitWidth * v.z), 0, 0);
}

export interface WheelLike { deltaX: number; deltaY: number; deltaMode: number; ctrlKey: boolean }
/**
 * Что значит колёсико: щипок на трекпаде браузер присылает как wheel с ctrlKey → масштаб; обычное колесо мыши
 * (шаги по строкам или крупные целые) → масштаб; плавная прокрутка двумя пальцами → сдвиг.
 */
export function wheelIntent(e: WheelLike): 'zoom' | 'pan' {
  if (e.ctrlKey || e.deltaMode !== 0) return 'zoom';
  const stepped = e.deltaX === 0 && Number.isInteger(e.deltaY) && Math.abs(e.deltaY) >= 50;
  return stepped ? 'zoom' : 'pan';
}

/** Множитель масштаба от дельты колеса (щипок мельче, чем шаг мыши). */
export function wheelFactor(e: WheelLike): number {
  const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 100 : e.deltaY;
  return Math.exp(-Math.max(-300, Math.min(300, dy)) * (e.ctrlKey ? 0.01 : 0.0015));
}
