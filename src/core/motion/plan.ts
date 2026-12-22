/**
 * Декларативный план проходов. Один и тот же план исполняют CPU-эталон (cpu.ts) и GLSL (gpu-runner.ts);
 * для интегратора это готовый рецепт: какой шейдер, какие uniform-ы, какие текстуры читает, какого размера цель.
 *
 * ──────────────── Схема ────────────────
 *  Shake / Zoom Punch / Directional Blur / Radial Blur / Motion Blur (векторное):
 *    src (W×H) ─ mWarp | mWarpHw ─► out (W×H)            ОДИН проход, промежуточных текстур нет.
 *    Проход усредняет N выборок источника вдоль пути поз (парабола через три позы A, C, B); N = 1 — просто поза (Shake без размытия).
 *  Motion Blur (временной, настоящий):
 *    f0 … f(N−1) (N кадров сцены, отрисованных в моменты shutterSamples) ─ mAccFirst ─ mAcc ─ … ─ mAcc ─► out
 *    N проходов на полном разрешении, в каждый момент живы только текущий кадр и накопитель. Кадры рендерит рендерер (контракт — README).
 *
 * Единицы: в параметрах — px@1080 и градусы; план умножает px на `высота / 1080` и переводит углы в радианы.
 */
import { SHADER_TAPS_PER_SAMPLE, type PassName } from './glsl.js';
import { impactEnvelope, punchOverscan, punchPose, shakeOverscan, shakePose, type Pose } from './motion.js';
import { normalizeParams, type EffectType, type ParamValues } from './params.js';
import { chooseSamples, shutterSamples, type Profile, type TemporalSamples } from './shutter.js';

export type Uniform = number | [number, number] | [number, number, number] | [number, number, number, number];
export interface PassDesc {
  shader: PassName;
  uniforms: Record<string, Uniform>;
  /** Имя sampler-а → id текстуры. `tex` — основной вход. */
  inputs: Record<string, string>;
  /** id выходной текстуры; последний проход пишет в 'out'. */
  output: string;
  /** Размер цели в пикселях. */
  size: [number, number];
}

export type Quality = 'draft' | 'preview' | 'final';
export interface PlanContext {
  /** Размер входного кадра (текстуры src). */
  width: number;
  height: number;
  /** Качество: задаёт рендерер (превью/финал), документ его не хранит. */
  quality: Quality;
  /** Кадров в секунду проекта: нужен только для затвора (окно = угол/360/fps). Позы Shake/Punch от fps не зависят. */
  fps: number;
}
export const ctxOf = (width: number, height: number, quality: Quality = 'final', fps = 30): PlanContext => ({ width, height, quality, fps });
export const scaleOf = (ctx: PlanContext): number => ctx.height / 1080;

export class Builder {
  passes: PassDesc[] = [];
  #n = 0;
  constructor(readonly ns = '') {}
  fresh(prefix: string): string { return `${this.ns}${prefix}${this.#n++}`; }
  add(shader: PassName, size: [number, number], inputs: Record<string, string>, output: string, uniforms: Record<string, Uniform> = {}): string {
    this.passes.push({ shader, uniforms, inputs, output, size });
    return output;
  }
}

const PROFILE: Record<Profile, number> = { box: 0, triangle: 1, gaussian: 2 };
const EDGE: Record<string, number> = { clamp: 0, mirror: 1, transparent: 2, overscan: 0 };
export const edgeCode = (edge: string): number => EDGE[edge] ?? 0;

type V4 = [number, number, number, number];
/** Поза → uniform: масштаб передаётся самим числом S (не ln): exp в GPU неточен, а S интерполируется по пути линейно/параболой. */
export const poseVec = (p: Pose, sc: number): V4 => [p.tx * sc, p.ty * sc, (p.rot * Math.PI) / 180, Math.exp(p.lnS)];
const sub4 = (a: Pose, b: Pose): Pose => ({ tx: a.tx - b.tx, ty: a.ty - b.ty, rot: a.rot - b.rot, lnS: a.lnS - b.lnS });
void sub4;

/** Точка кадра после позы (вперёд): pivot + s·R(θ)(p − pivot) + t. */
function mapPoint(v: V4, pivot: [number, number], p: [number, number]): [number, number] {
  const s = v[3], c = Math.cos(v[2]), sn = Math.sin(v[2]), dx = p[0] - pivot[0], dy = p[1] - pivot[1];
  return [pivot[0] + s * (c * dx - sn * dy) + v[0], pivot[1] + s * (sn * dx + c * dy) + v[1]];
}
/** Длина пути в px: максимум по углам кадра и центру суммы |A→C| + |C→B| (по нему выбирают число выборок и джиттер). */
export function pathLengthPx(A: V4, C: V4, B: V4, pivot: [number, number], W: number, H: number, k = 1): number {
  let best = 0;
  for (const p of [[0, 0], [W, 0], [0, H], [W, H], [W / 2, H / 2]] as [number, number][]) {
    const scaled = (v: V4): V4 => [v[0] * k, v[1] * k, v[2] * k, 1 + (v[3] - 1) * k];
    const a = mapPoint(scaled(A), pivot, p), c = mapPoint(scaled(C), pivot, p), b = mapPoint(scaled(B), pivot, p);
    best = Math.max(best, Math.hypot(c[0] - a[0], c[1] - a[1]) + Math.hypot(b[0] - c[0], b[1] - c[1]));
  }
  return best;
}

export interface WarpOpts {
  pivot: [number, number];
  profile?: Profile;
  edge?: string;
  inner?: number;
  /** Выборок на пиксель пути: 1 → шаг между выборками ≈ 1 px (точный бокс для билинейной выборки). */
  pxPerSample?: number;
  requested?: number;
  input?: string; output?: string; ns?: string;
}
export interface WarpPlan { passes: PassDesc[]; n: number; jitter: boolean; pathPx: number; shader: PassName }

/** Общий проход пути поз. A, C, B — позы при s = 0, 0.5, 1 (в px / рад / ln). requested = 1 или нулевой путь → одна выборка в центре. */
export function planWarp(ctx: PlanContext, A: V4, C: V4, B: V4, o: WarpOpts): WarpPlan {
  const b = new Builder(o.ns ?? '');
  const pathPx = pathLengthPx(A, C, B, o.pivot, ctx.width, ctx.height);
  const n = pathPx < 1e-6 ? 1 : Math.max(1, Math.min(chooseSamples(o.requested ?? 1, ctx.quality, pathPx, o.pxPerSample ?? 1), 128));
  const jitter = n > 1 && pathPx / (n - 1) > 1.5;
  const shader: PassName = n <= 2 ? 'mWarp' : 'mWarpHw';
  b.add(shader, [ctx.width, ctx.height], { tex: o.input ?? 'src' }, o.output ?? 'out', {
    uA: A, uC: C, uB: B, uPivot: o.pivot, uN: n, uProfile: PROFILE[o.profile ?? 'box'], uJit: jitter ? 1 : 0, uEdge: edgeCode(o.edge ?? 'clamp'), uInner: o.inner ?? 0,
  });
  return { passes: b.passes, n, jitter, pathPx, shader };
}

const center = (ctx: PlanContext): [number, number] => [ctx.width / 2, ctx.height / 2];
const lnAdd = (p: Pose, ln: number): Pose => ({ ...p, lnS: p.lnS + ln });

export interface PosePlan extends WarpPlan { poses: { a: Pose; c: Pose; b: Pose }; overscan: number }
/** Окно размытия позы по её времени: [time − w/2, time + w/2], w = shutter/360/fps. Вне окна — одна поза. */
function posePath(poseAt: (t: number) => Pose, time: number, shutterDeg: number, fps: number): { a: Pose; c: Pose; b: Pose; blur: boolean } {
  const w = shutterDeg > 0 ? (shutterDeg / 360) / fps : 0, c = poseAt(time);
  return w > 0 ? { a: poseAt(time - w / 2), c, b: poseAt(time + w / 2), blur: true } : { a: c, c, b: c, blur: false };
}

/** Shake: поза шума/удара в момент p.time (+ overscan, + размытие по затвору). */
export function planShake(input: Partial<ParamValues>, ctx: PlanContext, opts: { input?: string; output?: string; ns?: string } = {}): PosePlan {
  const p = normalizeParams('shake', input), sc = scaleOf(ctx);
  const path = posePath((t) => shakePose(p, t), p.time as number, p.shutter as number, ctx.fps);
  let S0 = 1;
  if (p.edge === 'overscan') {
    const locked = (p.overscanLock as number) > 0;
    const amt = locked ? (p.overscanLock as number) : (p.amount as number);
    // авто-резерв следует огибающей: в impact — максимум огибающей по окну (на покое масштаб ровно 1, без «подпрыгивания» на ударе); в continuous — постоянный
    const w = p.shutter as number > 0 ? (p.shutter as number) / 360 / ctx.fps : 0, time = p.time as number;
    const pk = p.attack as number, lo = time - w / 2, hi = time + w / 2;
    const env = locked || p.mode !== 'impact' ? 1 : lo <= pk && hi >= pk ? 1 : Math.max(...[lo, time, hi].map((x) => impactEnvelope(x, pk, p.decay as number)));
    const wx = Math.min(1, 1 - (p.balance as number)), wy = Math.min(1, 1 + (p.balance as number));
    S0 = env === 0 ? 1 : shakeOverscan(ctx.width, ctx.height, amt * wx * sc * env, amt * wy * sc * env, (p.rotation as number) * (locked ? 1 : env));
  }
  const ln = Math.log(S0);
  const a = lnAdd(path.a, ln), c = lnAdd(path.c, ln), b = lnAdd(path.b, ln);
  const w = planWarp(ctx, poseVec(a, sc), poseVec(c, sc), poseVec(b, sc), { pivot: center(ctx), edge: p.edge as string, requested: path.blur ? (p.samples as number) : 1, ...opts });
  return { ...w, poses: { a, c, b }, overscan: S0 };
}

/** Zoom Punch: поза кривой удара в момент p.time (масштаб вокруг center, поворот, овершут), опциональное размытие по затвору. */
export function planZoomPunch(input: Partial<ParamValues>, ctx: PlanContext, opts: { input?: string; output?: string; ns?: string } = {}): PosePlan {
  const p = normalizeParams('zoomPunch', input), sc = scaleOf(ctx);
  const cen = p.center as number[], pivot: [number, number] = [cen[0]! * ctx.width, cen[1]! * ctx.height];
  const path = posePath((t) => punchPose(p, t), p.time as number, p.shutter as number, ctx.fps);
  const S0 = p.edge === 'overscan' ? punchOverscan(ctx.width, ctx.height, pivot, p.strength as number, p.rotation as number, p.overshoot as number) : 1;
  const ln = Math.log(S0);
  const a = lnAdd(path.a, ln), c = lnAdd(path.c, ln), b = lnAdd(path.b, ln);
  const w = planWarp(ctx, poseVec(a, sc), poseVec(c, sc), poseVec(b, sc), { pivot, edge: p.edge as string, requested: path.blur ? (p.samples as number) : 1, ...opts });
  return { ...w, poses: { a, c, b }, overscan: S0 };
}

/** Directional Blur: окно длины L вдоль направления; bias сдвигает окно (−1 — шлейф позади, +1 — впереди). */
export function planDirectionalBlur(input: Partial<ParamValues>, ctx: PlanContext, opts: { input?: string; output?: string; ns?: string } = {}): WarpPlan {
  const p = normalizeParams('directionalBlur', input), sc = scaleOf(ctx);
  const L = (p.length as number) * sc, ang = ((p.angle as number) * Math.PI) / 180, bias = p.bias as number;
  const at = (s: number): V4 => { const d = (s - 0.5 + bias / 2) * L; return [Math.cos(ang) * d, Math.sin(ang) * d, 0, 1]; };
  return planWarp(ctx, at(0), at(0.5), at(1), { pivot: center(ctx), profile: p.profile as Profile, edge: p.edge as string, requested: p.samples as number, ...opts });
}

/** Radial Blur: путь — масштаб в пределах ×(1 + zoom) и/или поворот на spin вокруг центра; `inner` гасит размытие у центра. */
export function planRadialBlur(input: Partial<ParamValues>, ctx: PlanContext, opts: { input?: string; output?: string; ns?: string } = {}): WarpPlan {
  const p = normalizeParams('radialBlur', input), sc = scaleOf(ctx);
  const cen = p.center as number[], pivot: [number, number] = [cen[0]! * ctx.width, cen[1]! * ctx.height];
  const lz = Math.log1p(p.zoom as number), sp = ((p.spin as number) * Math.PI) / 180, bias = p.bias as number;
  const at = (s: number): V4 => { const u = s - 0.5 + bias / 2; return [0, 0, u * sp, Math.exp(u * lz)]; };
  return planWarp(ctx, at(0), at(0.5), at(1), { pivot, profile: p.profile as Profile, edge: p.edge as string, inner: (p.inner as number) * sc, requested: p.samples as number, ...opts });
}

/**
 * Motion Blur, ВЕКТОРНАЯ ПРИБЛИЖЁННАЯ версия. Видит один кадр (в момент t) и скорости содержимого: путь — линейный по времени,
 * поза(τ) = (v·τ, ω·τ, ζ·τ), окно τ ∈ [phase/360/fps, +angle/360/fps]. Это НЕ временное накопление: ничего не знает о том, что
 * закрывается и открывается, о нелинейном движении внутри окна и о движении, которого нет в заданных скоростях.
 */
export function planVectorMotionBlur(input: Partial<ParamValues>, ctx: PlanContext, opts: { input?: string; output?: string; ns?: string } = {}): WarpPlan {
  const p = normalizeParams('vectorMotionBlur', input), sc = scaleOf(ctx);
  const cen = p.center as number[], pivot: [number, number] = [cen[0]! * ctx.width, cen[1]! * ctx.height];
  const frame = 1 / ctx.fps, tau0 = (p.shutterPhase as number) / 360 * frame, win = ((p.shutterAngle as number) / 360) * frame, I = p.intensity as number;
  const vx = p.velocityX as number, vy = p.velocityY as number, om = p.angularVelocity as number, ze = p.zoomVelocity as number;
  const at = (s: number): V4 => { const tau = (tau0 + s * win) * I; return [vx * tau * sc, vy * tau * sc, (om * tau * Math.PI) / 180, Math.exp(ze * tau)]; };
  return planWarp(ctx, at(0), at(0.5), at(1), { pivot, profile: p.profile as Profile, edge: p.edge as string, requested: p.samples as number, ...opts });
}

export interface TemporalPlan { passes: PassDesc[]; samples: TemporalSamples; /** id входных текстур-кадров в порядке выборок (+ 'ref' в конце, если intensity < 1). */ frameInputs: string[]; weights: number[] }

/**
 * Motion Blur, НАСТОЯЩИЙ временной. Рендерер рендерит кадр сцены в каждый момент `samples.times` (в входы f0…) и отдаёт их плану;
 * накопление — линейная сумма premultiplied-кадров с весами профиля: out = Σ w_k·f_k. intensity < 1 добавляет кадр `ref` (чёткий, в момент t)
 * с весом 1 − intensity. Если глобальное размытие экспорта уже включено, `opts.globalTemporalActive` оставляет одну выборку.
 */
export function planMotionBlur(input: Partial<ParamValues>, ctx: PlanContext, t: number, opts: { clamp?: [number, number]; globalTemporalActive?: boolean; ns?: string; output?: string } = {}): TemporalPlan {
  const p = normalizeParams('motionBlur', input), b = new Builder(opts.ns ?? '');
  const n = chooseSamples(p.samples as number, ctx.quality);
  const samples = shutterSamples(t, ctx.fps, { angle: p.shutterAngle as number, phase: p.shutterPhase as number, samples: n, profile: p.profile as Profile }, { clamp: opts.clamp, globalTemporalActive: opts.globalTemporalActive });
  const I = samples.bypassed || samples.times.length === 1 ? 1 : (p.intensity as number);
  const weights = samples.weights.map((w) => w * I);
  const ids = samples.times.map((_, k) => `f${k}`);
  if (I < 1) { weights.push(1 - I); ids.push('ref'); }
  let acc = '';
  ids.forEach((id, k) => {
    const last = k === ids.length - 1, out = last ? (opts.output ?? 'out') : b.fresh('M');
    acc = k === 0 ? b.add('mAccFirst', [ctx.width, ctx.height], { tex: id }, out, { uW: weights[k]! })
      : b.add('mAcc', [ctx.width, ctx.height], { tex: id, acc }, out, { uW: weights[k]! });
  });
  return { passes: b.passes, samples, frameInputs: ids, weights };
}

export const planFor = (type: EffectType, params: Partial<ParamValues>, ctx: PlanContext): { passes: PassDesc[] } => {
  if (type === 'shake') return planShake(params, ctx);
  if (type === 'zoomPunch') return planZoomPunch(params, ctx);
  if (type === 'directionalBlur') return planDirectionalBlur(params, ctx);
  if (type === 'radialBlur') return planRadialBlur(params, ctx);
  if (type === 'vectorMotionBlur') return planVectorMotionBlur(params, ctx);
  throw new Error(`${type}: временному плану нужны кадры и момент — используйте planMotionBlur(params, ctx, t)`);
};

export interface PlanStats {
  passes: number;
  /** Проходы, которые пишут в полноразмерную цель или читают полноразмерный src. */
  fullResPasses: number;
  /** Обращений к текстуре всего (сумма по пикселям целей × выборок на пиксель). */
  textureReads: number;
  /** Пикселей записано. */
  pixelsWritten: number;
  /** Пик одновременно живых промежуточных текстур, байт (RGBA16F, 8 Б/пиксель; внешние входы не считаются). */
  peakBytes: number;
}

/** Оценка стоимости плана и времени жизни текстур. Не измерение скорости на GPU. */
export function analyzePlan(passes: PassDesc[], bytesPerPixel = 8): PlanStats {
  const last = new Map<string, number>();
  passes.forEach((ps, i) => { for (const id of Object.values(ps.inputs)) last.set(id, i); });
  const size = new Map<string, number>();
  let reads = 0, written = 0, peak = 0, full = 0;
  const live = new Set<string>();
  const fullPix = Math.max(...passes.map((p) => p.size[0] * p.size[1]));
  passes.forEach((ps, i) => {
    const px = ps.size[0] * ps.size[1];
    const taps = ps.shader === 'mWarp' || ps.shader === 'mWarpHw' ? SHADER_TAPS_PER_SAMPLE[ps.shader] * (ps.uniforms.uN as number) : SHADER_TAPS_PER_SAMPLE[ps.shader];
    reads += px * taps;
    written += px;
    if (px === fullPix) full++;
    size.set(ps.output, px);
    if (ps.output !== 'out') live.add(ps.output);
    let bytes = 0;
    for (const id of live) bytes += (size.get(id) ?? 0) * bytesPerPixel;
    peak = Math.max(peak, bytes);
    for (const id of [...live]) if ((last.get(id) ?? -1) <= i) live.delete(id);
  });
  return { passes: passes.length, fullResPasses: full, textureReads: reads, pixelsWritten: written, peakBytes: peak };
}

/**
 * План — тождественное копирование (поза нулевая, одна выборка): исполнитель может пропустить эффект без потери бит.
 * Так «непривязанный» пресет (возраст удара −1) и нулевая амплитуда не стоят ни одного прохода.
 */
export function isIdentityPlan(passes: readonly PassDesc[]): boolean {
  if (passes.length !== 1) return false;
  const p = passes[0]!;
  if (p.shader !== 'mWarp' && p.shader !== 'mWarpHw') return false;
  const id = (v: unknown) => Array.isArray(v) && v[0] === 0 && v[1] === 0 && v[2] === 0 && v[3] === 1;
  return p.uniforms.uN === 1 && id(p.uniforms.uA) && id(p.uniforms.uC) && id(p.uniforms.uB);
}
