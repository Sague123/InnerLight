/**
 * Общее время take. Внутри 3D-прекомпа есть одно время — τ, секунды источника от первого кадра записи.
 * Камера, проходы и глубина берут кадр из τ одинаково: k = floor(τ · fps + ε) − offset. Ничего не интерполируется:
 * кадр, которого нет (пропуск), заменяется предыдущим, и это видно в результате (held / heldFrom).
 *
 * Снаружи прекомп — экземпляр в шоте: скорость, ремап, реверс, стоп-кадр шота меняют только τ (в InnerLight это
 * ShotFrame.local, время сцены шота от его начала). Поэтому рассинхрон между камерой, картинкой и глубиной невозможен
 * по построению — тесты проверяют это через настоящий evaluate().
 */
import type { CamSample, CamTrack } from './cam.ts';

/** Допуск на ошибку плавающей точки при переводе τ в кадр (доля кадра). */
export const FRAME_EPS = 1e-6;

export interface StreamClock {
  fps: number;
  frameCount: number;
  /** На сколько кадров источника поток начинается позже кадра 0 take. */
  offsetFrames: number;
  /** Индексы пропущенных кадров (от первого кадра потока), по возрастанию. */
  missing: readonly number[];
  /** Номер файла первого кадра (последовательность) — чтобы назвать файл. */
  firstNumber?: number | null;
}

export interface FrameRef {
  /** Кадр потока (0 — первый). */
  index: number;
  /** Номер файла последовательности (firstNumber + index) или null у видео. */
  fileNumber: number | null;
  /** Вместо пропущенного кадра показан предыдущий. */
  held: boolean;
  heldFrom: number | null;
  /** τ за краем потока: показан крайний кадр (hold) — или null при policy 'none'. */
  edge: 'before' | 'after' | null;
}

/** Кадр источника для момента τ (без интерполяции). */
export function takeFrame(tau: number, fps: number): number {
  return Math.floor(tau * fps + FRAME_EPS);
}

export function frameAt(s: StreamClock, tau: number, policy: 'hold' | 'none' = 'hold'): FrameRef | null {
  if (!(s.fps > 0) || s.frameCount <= 0 || !Number.isFinite(tau)) return null;
  let index = takeFrame(tau, s.fps) - s.offsetFrames;
  let edge: FrameRef['edge'] = null;
  if (index < 0) { if (policy === 'none') return null; index = 0; edge = 'before'; }
  if (index >= s.frameCount) { if (policy === 'none') return null; index = s.frameCount - 1; edge = 'after'; }
  let shown = index;
  if (s.missing.length && binHas(s.missing, shown)) {
    while (shown >= 0 && binHas(s.missing, shown)) shown--;
    if (shown < 0) { // нет ни одного кадра до — берём следующий существующий
      shown = index;
      while (shown < s.frameCount && binHas(s.missing, shown)) shown++;
    }
  }
  const fileNumber = s.firstNumber != null ? s.firstNumber + shown : null;
  return { index: shown, fileNumber, held: shown !== index, heldFrom: shown !== index ? index : null, edge };
}

function binHas(xs: readonly number[], v: number): boolean {
  let lo = 0, hi = xs.length - 1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (xs[m] === v) return true;
    if (xs[m]! < v) lo = m + 1; else hi = m - 1;
  }
  return false;
}

/* ───────────── Выборка всего take в момент τ ───────────── */

export interface TakeRuntime {
  fps: number;
  camera: CamTrack | null;
  /** Сдвиг камеры относительно кадра 0 take, кадры. */
  cameraOffset?: number;
  streams: Record<string, StreamClock>;
}

export interface TakeSample {
  tau: number;
  /** Кадр take (по FPS take). */
  frame: number;
  camera: CamSample | null;
  passes: Record<string, FrameRef | null>;
}

export function sampleTake(rt: TakeRuntime, tau: number): TakeSample {
  const frame = takeFrame(tau, rt.fps);
  let camera: CamSample | null = null;
  if (rt.camera) {
    const n = rt.camera.frameCount;
    const k = Math.min(n - 1, Math.max(0, takeFrame(tau, rt.camera.fps) - (rt.cameraOffset ?? 0)));
    camera = rt.camera.at(k);
  }
  const passes: Record<string, FrameRef | null> = {};
  for (const [id, s] of Object.entries(rt.streams)) passes[id] = frameAt(s, tau);
  return { tau, frame, camera, passes };
}
