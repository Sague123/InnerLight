/**
 * Общее время take. Внутри 3D-прекомпа есть одно время — τ, секунды take (0 — начало записи; у камеры это её первая
 * строка, у остальных потоков — их первый кадр плюс сдвиг `start`). У каждого потока своя шкала: FPS, сдвиг, число
 * кадров, пропуски. Ничего не интерполируется: кадр, которого нет (пропуск), заменяется предыдущим — это видно в
 * результате (held / heldFrom).
 *
 * Кадр, который видит человек, — кадр «ведущего» прохода (обычно normal/world). Камера, глубина и остальные проходы
 * берут кадр не по τ, а по интервалу ПОКАЗАННОГО кадра ведущего прохода: если видео 60 fps, а камера 300 fps, на
 * весь кадр видео приходится одна поза — та, что соответствует этому кадру (фаза: начало / середина / конец выдержки).
 * Иначе закреплённый 3D-объект «плыл» бы по неподвижной картинке между кадрами видео.
 *
 * Снаружи прекомп — экземпляр в шоте: скорость, ремап, реверс, стоп-кадр шота меняют только τ (в InnerLight это
 * ShotFrame.local). Поэтому рассинхрон между камерой, картинкой и глубиной невозможен по построению — тесты
 * проверяют это через настоящий evaluate().
 */
import type { CamSample, CamTrack } from './cam.ts';

/** Допуск на ошибку плавающей точки при переводе времени в кадр (доля кадра). */
export const FRAME_EPS = 1e-6;

/**
 * Какой из мелких кадров (камера, глубина 300 fps) соответствует крупному кадру ведущего прохода (видео 60 fps):
 * первый в интервале кадра, средний или последний. В файлах HLAE это не записано (зависит от sampler/выдержки).
 */
export type SamplePhase = 'start' | 'center' | 'end';
export const SAMPLE_PHASES: readonly SamplePhase[] = ['start', 'center', 'end'];

export interface StreamClock {
  fps: number;
  frameCount: number;
  /** Время take (с) кадра 0 потока. HLAE пишет все потоки с одного кадра → 0; иначе задаётся вручную. */
  start: number;
  /** Индексы пропущенных кадров (от первого кадра потока), по возрастанию. */
  missing: readonly number[];
  /** Номер файла первого кадра (последовательность) — чтобы назвать файл. */
  firstNumber?: number | null;
}

export interface FrameRef {
  /** Кадр потока (0 — первый), который реально показан. */
  index: number;
  /** Номер файла последовательности (firstNumber + index) или null у видео. */
  fileNumber: number | null;
  /** Вместо пропущенного кадра показан другой (предыдущий). */
  held: boolean;
  heldFrom: number | null;
  /** Время за краем потока: показан крайний кадр (hold) — или null при policy 'none'. */
  edge: 'before' | 'after' | null;
}

/** Кадр потока с FPS fps для времени t от его начала (без интерполяции). */
export function takeFrame(t: number, fps: number): number {
  return Math.floor(t * fps + FRAME_EPS);
}

/** Время take начала кадра k потока. */
export const frameTime = (s: Pick<StreamClock, 'fps' | 'start'>, k: number) => s.start + k / s.fps;

/** Кадр потока, показанный в момент τ. */
export function frameAt(s: StreamClock, tau: number, policy: 'hold' | 'none' = 'hold'): FrameRef | null {
  if (!(s.fps > 0) || s.frameCount <= 0 || !Number.isFinite(tau)) return null;
  return resolve(s, takeFrame(tau - s.start, s.fps), policy);
}

/**
 * Кадр потока для интервала [t0, t1) показанного кадра ведущего прохода.
 * Мелкий поток (несколько его кадров в интервале) — кадр по фазе; крупный или такой же — кадр, показанный в t0.
 */
export function frameForInterval(s: StreamClock, t0: number, t1: number, phase: SamplePhase, policy: 'hold' | 'none' = 'hold'): FrameRef | null {
  if (!(s.fps > 0) || s.frameCount <= 0 || !Number.isFinite(t0)) return null;
  const first = Math.ceil((t0 - s.start) * s.fps - FRAME_EPS);
  const last = Math.ceil((t1 - s.start) * s.fps - FRAME_EPS) - 1;
  let k: number;
  if (last > first) k = phase === 'start' ? first : phase === 'end' ? last : Math.floor((first + last) / 2);
  else k = takeFrame(t0 - s.start, s.fps);
  return resolve(s, k, policy);
}

/** Сколько кадров потока приходится на кадр ведущего (5 для 300 / 60). */
export const framesPerDisplayFrame = (s: Pick<StreamClock, 'fps'>, display: Pick<StreamClock, 'fps'>) => s.fps / display.fps;

function resolve(s: StreamClock, want: number, policy: 'hold' | 'none'): FrameRef | null {
  let index = want + 0; // Math.ceil у границы даёт −0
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
  /** Ведущий проход (его кадр видит человек) — id потока из streams, или null: тогда все берут кадр по τ. */
  display: string | null;
  phase: SamplePhase;
  camera: CamTrack | null;
  /** Шкала камеры: fps и число кадров — из .cam; start — сдвиг камеры в take (обычно 0). */
  cameraClock: StreamClock | null;
  streams: Record<string, StreamClock>;
}

export interface TakeSample {
  tau: number;
  /** Показанный кадр ведущего прохода (или null без ведущего). */
  display: FrameRef | null;
  /** Интервал времени take, который показан на экране: [t0, t1). Без ведущего — [τ, τ]. */
  interval: [number, number];
  camera: CamSample | null;
  /** Кадр камеры по её шкале: показан ли другой вместо пропуска. */
  cameraRef: FrameRef | null;
  passes: Record<string, FrameRef | null>;
}

/** Интервал показанного кадра ведущего прохода для τ. */
export function displayInterval(rt: Pick<TakeRuntime, 'display' | 'streams'>, tau: number): { ref: FrameRef | null; interval: [number, number] } {
  const d = rt.display ? rt.streams[rt.display] : undefined;
  const ref = d ? frameAt(d, tau) : null;
  if (!d || !ref) return { ref: null, interval: [tau, tau] };
  // показанный кадр (с учётом удержания пропуска) — его интервал, а не интервал запрошенного
  return { ref, interval: [frameTime(d, ref.index), frameTime(d, ref.index + 1)] };
}

export function sampleTake(rt: TakeRuntime, tau: number): TakeSample {
  const { ref, interval } = displayInterval(rt, tau);
  const [t0, t1] = interval;
  const pick = (s: StreamClock) => (t1 > t0 ? frameForInterval(s, t0, t1, rt.phase) : frameAt(s, t0));
  let camera: CamSample | null = null, cameraRef: FrameRef | null = null;
  if (rt.camera && rt.cameraClock) {
    cameraRef = pick(rt.cameraClock);
    // CamTrack сам держит предыдущую позу вместо пропущенной строки и помечает held
    camera = cameraRef ? rt.camera.at(cameraRef.index) : null;
  }
  const passes: Record<string, FrameRef | null> = {};
  for (const [id, s] of Object.entries(rt.streams)) passes[id] = id === rt.display ? ref : pick(s);
  return { tau, display: ref, interval, camera, cameraRef, passes };
}

/** τ в середине показанного кадра k ведущего прохода (для «кадр k» в CLI и мастере). Без ведущего — кадр камеры. */
export function tauOfDisplayFrame(rt: Pick<TakeRuntime, 'display' | 'streams' | 'cameraClock'>, k: number): number {
  const d = rt.display ? rt.streams[rt.display] : rt.cameraClock;
  if (!d) return 0;
  return d.start + (k + 0.5) / d.fps;
}
