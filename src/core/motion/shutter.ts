/**
 * Контракт временного сэмплирования (затвор). Чистые функции, без рендерера: рендерер вызывает `shutterSamples`,
 * рендерит сцену в каждый момент (`evaluate(doc, t_k)` → кадр) и накапливает их планом `planMotionBlur`.
 *
 * Время — ВЫХОДНОЕ (время клипа/секвенции). Замедление, ускорение, ремап и реверс живут внутри `evaluate(doc, t)`, поэтому
 * кадр в t_k уже учитывает скорость: длина размытия растёт с видимой скоростью сама, отдельной коррекции не нужно.
 */
import { type Pose } from './motion.js';

export type Profile = 'box' | 'triangle' | 'gaussian';
export interface ShutterSpec { angle: number; phase: number; samples: number; profile?: Profile }

/** Окно экспозиции в секундах: начало = t + phase/360/fps, длина = angle/360/fps (как у AE; экспорт проекта — частный случай phase = −angle/2). */
export function shutterWindow(t: number, fps: number, s: Pick<ShutterSpec, 'angle' | 'phase'>): { t0: number; t1: number; length: number } {
  const frame = 1 / fps;
  const t0 = t + (s.phase / 360) * frame, length = (s.angle / 360) * frame;
  return { t0, t1: t0 + length, length };
}

/** Вес профиля в нормированной точке окна s ∈ (0,1); тот же вид, что в шейдере (glsl.ts, mProfile). */
export function profileWeight(profile: Profile, s: number): number {
  const u = 2 * s - 1;
  if (profile === 'triangle') return 1 - Math.abs(u);
  if (profile === 'gaussian') return Math.exp(-4.5 * u * u);
  return 1;
}

export interface SampleOpts {
  /** Допустимые моменты (например, [0, длительность]): выборки за краями прижимаются, как в экспорте проекта. */
  clamp?: [number, number];
  /** Глобальное размытие экспорта (`mb > 1`) уже усредняет подкадры: эффект возвращает одну выборку, чтобы не размыть дважды. */
  globalTemporalActive?: boolean;
}
export interface TemporalSamples { times: number[]; weights: number[]; window: { t0: number; t1: number; length: number }; bypassed: boolean }

/**
 * Моменты и веса выборок для кадра t. n выборок — середины n равных долей окна (как `(k + 0.5)/mb` у экспорта),
 * веса нормированы (Σ = 1). n = 1, нулевой угол или `globalTemporalActive` → одна выборка в центре окна с весом 1.
 */
export function shutterSamples(t: number, fps: number, spec: ShutterSpec, opts: SampleOpts = {}): TemporalSamples {
  const win = shutterWindow(t, fps, spec);
  const n = Math.max(1, Math.round(spec.samples));
  const bypass = !!opts.globalTemporalActive || n === 1 || win.length <= 0;
  const cl = (x: number) => (opts.clamp ? Math.min(opts.clamp[1], Math.max(opts.clamp[0], x)) : x);
  if (bypass) return { times: [cl(win.t0 + win.length / 2)], weights: [1], window: win, bypassed: !!opts.globalTemporalActive };
  const times: number[] = [], w: number[] = [];
  for (let k = 0; k < n; k++) {
    const s = (k + 0.5) / n;
    times.push(cl(win.t0 + s * win.length));
    w.push(profileWeight(spec.profile ?? 'box', s));
  }
  const sum = w.reduce((a, b) => a + b, 0);
  return { times, weights: w.map((x) => x / sum), window: win, bypassed: false };
}

/** Число выборок для качества и для реального движения: половина/четверть в превью/черновике; не больше, чем нужно по смещению (≈ 1 выборка на `pxPerSample` пикселей). */
export function chooseSamples(requested: number, quality: 'final' | 'preview' | 'draft', motionPx?: number, pxPerSample = 2): number {
  const q = quality === 'final' ? 1 : quality === 'preview' ? 0.5 : 0.25;
  let n = Math.max(1, Math.round(requested * q));
  if (quality !== 'final') n = Math.max(Math.min(requested, 3), n);
  if (motionPx !== undefined) n = Math.min(n, Math.max(1, Math.ceil(motionPx / pxPerSample) + 1));
  return n;
}

/**
 * Поза x относительно позы `ref` (оба — подобия вокруг одного центра: out = pivot + s·R(θ)(p − pivot) + t).
 * Нужна векторному приближению: содержимое в момент t_k = (M_k · M_ref⁻¹)(содержимое кадра в t_ref).
 * Единицы как у Pose: смещение px, угол ° (против часовой), lnS.
 */
export function relativePose(ref: Pose, x: Pose): Pose {
  const dth = ((x.rot - ref.rot) * Math.PI) / 180, dl = x.lnS - ref.lnS, k = Math.exp(dl);
  const c = Math.cos(dth), s = Math.sin(dth);
  // t_rel = t_x − k·R(Δθ)·t_ref
  return { tx: x.tx - k * (c * ref.tx - s * ref.ty), ty: x.ty - k * (s * ref.tx + c * ref.ty), rot: x.rot - ref.rot, lnS: dl };
}
