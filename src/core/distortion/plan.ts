/**
 * Декларативный план проходов. Один и тот же план исполняют CPU-эталон (cpu.ts) и GLSL (gpu-runner.ts);
 * для интегратора это готовый рецепт: какой шейдер, какие uniform-ы, какие текстуры читает, какого размера цель.
 *
 * ──────────────── Схема ────────────────
 *  Каждый эффект — ОДИН полноразмерный проход «обратного отображения»:
 *    src (W×H) ─ dTurb | dWave | dRipple | dBulge | dTwirl ─► out (W×H)
 *    src + map ─ dMap ─► out                      (Displacement Map: второй вход `map` задан явно)
 *  Промежуточных текстур нет, живых текстур — только входы и выход. Цепочка эффектов (пресет) — те же проходы друг за другом
 *  (`planChain`): выход одного — вход следующего.
 *
 * Единицы: в параметрах — px@1080 и градусы; план умножает px на `высота / 1080` и переводит углы в радианы / векторы cos-sin.
 * Время и сид сворачиваются здесь же в uniform-ы (шейдер их не видит): детерминизм обеспечен планом.
 */
import { MAX_OCTAVES, SHADER_TAPS_PER_SAMPLE, type PassName } from './glsl.js';
import { normalizeParams, type EffectType, type ParamValues } from './params.js';

export type Uniform = number | [number, number] | [number, number, number] | [number, number, number, number];
export interface PassDesc {
  shader: PassName;
  uniforms: Record<string, Uniform>;
  /** Имя sampler-а → id текстуры. `tex` — основной вход; `map` — карта Displacement Map. */
  inputs: Record<string, string>;
  /** id выходной текстуры; последний проход пишет в 'out'. */
  output: string;
  /** Размер цели в пикселях. */
  size: [number, number];
}

export type Quality = 'draft' | 'preview' | 'final';
export interface PlanContext {
  width: number;
  height: number;
  /** Качество: задаёт рендерер (превью/финал), документ его не хранит. */
  quality: Quality;
  fps: number;
}
export const ctxOf = (width: number, height: number, quality: Quality = 'final', fps = 30): PlanContext => ({ width, height, quality, fps });
/** Во сколько раз px@1080 → px кадра. Единственная точка масштабирования относительно 1080p. */
export const scaleOf = (ctx: PlanContext): number => ctx.height / 1080;

export const EDGE_CODE: Record<string, number> = { clamp: 0, mirror: 1, transparent: 2, wrap: 3 };
export const CHANNEL_CODE: Record<string, number> = { red: 0, green: 1, blue: 2, alpha: 3, luma: 4, none: 5 };
export const FIT_CODE: Record<string, number> = { stretch: 0, center: 1, tile: 2 };

/** Нормировка шума: поле делится на СКО октав (корень из суммы квадратов весов), затем × NOISE_NORM: пик (≈ 99,9-й перцентиль |шума|) ≈ 1 при любой сложности, чтобы «Сила» была пиком смещения (калибровка — tests/noise.test.ts). */
export const NOISE_NORM = 1.65;
/** Период решётки шума по каждой оси (хэш mod 289): время/сид приводятся в этот период, чтобы не терять точность float32. */
export const NOISE_PERIOD = 289;
export const SEED_RANGE = 10000;

export interface DistortPlan {
  passes: PassDesc[];
  /** Эффект ничего не меняет (нулевая сила): исполнитель может пропустить проход; сам проход при этом тоже даёт точную копию. */
  identity: boolean;
  /** Сетка подвыборок на пиксель по стороне (1 — без антиалиасинга). */
  aa: number;
  /** Читаемые значения для отчёта и тестов (в px кадра). */
  info: Record<string, number>;
}
export interface PlanOpts { input?: string; output?: string; ns?: string; /** comp.seed проекта: прибавляется к сиду эффекта. */ compSeed?: number }

const posMod = (x: number, m: number): number => ((x % m) + m) % m;
/** aa по качеству: черновик и превью — 1, финал — base (2), либо 3 при сильном сжатии/сдвиге. */
const aaFor = (q: Quality, heavy: boolean): number => (q === 'final' ? (heavy ? 3 : 2) : 1);
const px = (x: number, ctx: PlanContext): number => x * scaleOf(ctx);

function one(ctx: PlanContext, o: PlanOpts, shader: PassName, uniforms: Record<string, Uniform>, aa: number, identity: boolean, info: Record<string, number>, extraInputs: Record<string, string> = {}): DistortPlan {
  const a = identity ? 1 : aa;
  return {
    passes: [{ shader, uniforms: { ...uniforms, uAA: a }, inputs: { tex: o.input ?? 'src', ...extraInputs }, output: o.output ?? 'out', size: [ctx.width, ctx.height] }],
    identity, aa: a, info,
  };
}

/**
 * Время эффекта: параметр `time` + ход кадра по «Часам» (track — родительский таймлайн, scene — время сцены шота). Поэтому узор живёт сам,
 * ключи на `time` лишь сдвигают его, а у ударных пресетов (часы track) шум не зависит от скорости/реверса/стопа шота.
 */
export const effectTime = (time: unknown, clock: unknown, trackT: number, sceneT: number): number =>
  (typeof time === 'number' && Number.isFinite(time) ? time : 0) + (clock === 'track' ? trackT : sceneT);

/** Число октав по качеству (хвост октав весит ≤ 6 %, превью и черновик его не считают). */
export const octavesFor = (complexity: number, q: Quality): number => Math.min(complexity, q === 'final' ? MAX_OCTAVES : q === 'preview' ? 4 : 2);

export function planTurbulent(input: Partial<ParamValues>, ctx: PlanContext, o: PlanOpts = {}): DistortPlan {
  const p = normalizeParams('turbulentDisplace', input), sc = scaleOf(ctx);
  const bal = p.balance as number, wx = Math.min(1, 1 - bal), wy = Math.min(1, 1 + bal), off = p.offset as number[], drift = p.drift as number[], tm = p.time as number;
  const seed = posMod(Math.round((p.seed as number) + (o.compSeed ?? 0)), SEED_RANGE);
  const z = posMod((p.evolution as number) + (p.speed as number) * (p.time as number), NOISE_PERIOD);
  const amount = p.amount as number, cx = octavesFor(p.complexity as number, ctx.quality);
  const heavy = amount / (p.scale as number) > 0.5;
  return one(ctx, o, 'dTurb', {
    uEdge: EDGE_CODE[p.edge as string]!, uAmp: [amount * sc * wx, amount * sc * wy], uOff: [(off[0]! + drift[0]! * tm) * sc, (off[1]! + drift[1]! * tm) * sc], uSize: (p.scale as number) * sc,
    uCx: cx, uRough: p.roughness as number, uZ: z, uNorm: NOISE_NORM, uSeed: [seed % NOISE_PERIOD, Math.floor(seed / NOISE_PERIOD)],
  }, aaFor(ctx.quality, heavy), amount === 0, { seed, z, octaves: cx, ampPx: amount * sc, sizePx: (p.scale as number) * sc });
}

export function planWaveWarp(input: Partial<ParamValues>, ctx: PlanContext, o: PlanOpts = {}): DistortPlan {
  const p = normalizeParams('waveWarp', input), sc = scaleOf(ctx);
  const dir = ((p.direction as number) * Math.PI) / 180, org = p.origin as number[];
  const ph = -((p.speed as number) * (p.time as number) + (p.phase as number) / 360);
  const A = p.amplitude as number, lam = p.wavelength as number;
  const heavy = (A * 2 * Math.PI) / lam > 1.5;
  return one(ctx, o, 'dWave', {
    uEdge: EDGE_CODE[p.edge as string]!, uAmp: A * sc, uLam: lam * sc, uDir: [Math.cos(dir), Math.sin(dir)], uOrigin: [org[0]! * ctx.width, org[1]! * ctx.height],
    uPh: posMod(ph, 1), uShape: p.shape === 'triangle' ? 1 : 0, uLong: p.displacement === 'longitudinal' ? 1 : 0,
  }, aaFor(ctx.quality, heavy), A === 0, { ampPx: A * sc, lambdaPx: lam * sc, phaseCycles: posMod(ph, 1) });
}

export function planRipple(input: Partial<ParamValues>, ctx: PlanContext, o: PlanOpts = {}): DistortPlan {
  const p = normalizeParams('ripple', input), sc = scaleOf(ctx), cen = p.center as number[];
  const R = Math.max(0, (p.radius as number) + (p.frontSpeed as number) * (p.time as number)) * sc;
  const A = p.amplitude as number, lam = (1000 / (p.frequency as number)) * sc;
  const heavy = (A * 2 * Math.PI) / (1000 / (p.frequency as number)) > 1.5;
  return one(ctx, o, 'dRipple', {
    uEdge: EDGE_CODE[p.edge as string]!, uC: [cen[0]! * ctx.width, cen[1]! * ctx.height], uR: R, uAmp: A * sc, uLam: lam, uDec: (p.decay as number) / (100 * sc), uW: (p.width as number) * sc,
  }, aaFor(ctx.quality, heavy), A === 0 || R <= 0, { frontPx: R, ampPx: A * sc, lambdaPx: lam });
}

/** Внутренняя сила линзы по «Силе» −1…1: Bulge ≤ 0.95 (центр ×20), Pinch ≥ −2.5 (центр ×0.29). Для S ∈ [−3, 1] отображение монотонно. */
export const lensS = (strength: number): number => (strength >= 0 ? 0.95 * strength : 2.5 * strength);
export function planBulgePinch(input: Partial<ParamValues>, ctx: PlanContext, o: PlanOpts = {}): DistortPlan {
  const p = normalizeParams('bulgePinch', input), sc = scaleOf(ctx), cen = p.center as number[], S = lensS(p.strength as number);
  return one(ctx, o, 'dBulge', {
    uEdge: EDGE_CODE[p.edge as string]!, uC: [cen[0]! * ctx.width, cen[1]! * ctx.height], uR: (p.radius as number) * sc, uS: S,
  }, aaFor(ctx.quality, S < -1), S === 0, { S, radiusPx: (p.radius as number) * sc });
}

export function planTwirl(input: Partial<ParamValues>, ctx: PlanContext, o: PlanOpts = {}): DistortPlan {
  const p = normalizeParams('twirl', input), sc = scaleOf(ctx), cen = p.center as number[], ang = ((p.angle as number) * Math.PI) / 180;
  return one(ctx, o, 'dTwirl', {
    uEdge: EDGE_CODE[p.edge as string]!, uC: [cen[0]! * ctx.width, cen[1]! * ctx.height], uR: (p.radius as number) * sc, uAng: ang,
  }, aaFor(ctx.quality, Math.abs(p.angle as number) > 720), ang === 0, { angleRad: ang, radiusPx: (p.radius as number) * sc });
}

/** Displacement Map: `mapSize` — размер текстуры карты (второй вход `map`, premultiplied RGBA), задаётся явно. */
export function planDisplacementMap(input: Partial<ParamValues>, ctx: PlanContext, mapSize: [number, number], o: PlanOpts & { map?: string } = {}): DistortPlan {
  const p = normalizeParams('displacementMap', input), sc = scaleOf(ctx);
  const bal = p.balance as number, wx = Math.min(1, 1 - bal), wy = Math.min(1, 1 + bal), A = p.amount as number;
  const none = p.channelX === 'none' && p.channelY === 'none';
  return one(ctx, o, 'dMap', {
    uEdge: EDGE_CODE[p.edge as string]!, uAmp: [A * sc * wx, A * sc * wy], uChX: CHANNEL_CODE[p.channelX as string]!, uChY: CHANNEL_CODE[p.channelY as string]!,
    uMid: p.mid as number, uFit: FIT_CODE[p.mapFit as string]!, uMapRes: [mapSize[0], mapSize[1]],
  }, aaFor(ctx.quality, false), A === 0 || none, { ampPx: A * sc }, { map: o.map ?? 'map' });
}

export interface EffectItem { type: EffectType; params: Partial<ParamValues> }
export function planEffect(type: EffectType, params: Partial<ParamValues>, ctx: PlanContext, o: PlanOpts & { map?: string; mapSize?: [number, number] } = {}): DistortPlan {
  switch (type) {
    case 'turbulentDisplace': return planTurbulent(params, ctx, o);
    case 'waveWarp': return planWaveWarp(params, ctx, o);
    case 'ripple': return planRipple(params, ctx, o);
    case 'bulgePinch': return planBulgePinch(params, ctx, o);
    case 'twirl': return planTwirl(params, ctx, o);
    case 'displacementMap': return planDisplacementMap(params, ctx, o.mapSize ?? [ctx.width, ctx.height], o);
  }
}

/**
 * Цепочка эффектов: src → e0 → e1 → … → out (порядок стека). Тождественные эффекты (нулевая сила) пропускаются; если все такие —
 * план из одного прохода-копии (линза с нулевой силой, aa = 1: побитово равна входу).
 */
export function planChain(items: EffectItem[], ctx: PlanContext, o: { compSeed?: number; map?: string; mapSize?: [number, number] } = {}): { passes: PassDesc[]; plans: DistortPlan[]; identity: boolean } {
  const live = items.filter((it) => !planEffect(it.type, it.params, ctx, { compSeed: o.compSeed, mapSize: o.mapSize }).identity);
  if (!live.length) { const id = planBulgePinch({ strength: 0 }, ctx); return { passes: id.passes, plans: [id], identity: true }; }
  const plans = live.map((it, k) => planEffect(it.type, it.params, ctx, {
    input: k === 0 ? 'src' : `c${k - 1}`, output: k === live.length - 1 ? 'out' : `c${k}`, compSeed: o.compSeed, map: o.map, mapSize: o.mapSize,
  }));
  return { passes: plans.flatMap((p) => p.passes), plans, identity: false };
}

export interface PlanStats { passes: number; fullResPasses: number; textureReads: number; pixelsWritten: number; peakBytes: number }
/** Оценка стоимости плана и времени жизни текстур. Не измерение скорости на GPU. */
export function analyzePlan(passes: PassDesc[], bytesPerPixel = 8): PlanStats {
  const last = new Map<string, number>();
  passes.forEach((ps, i) => { for (const id of Object.values(ps.inputs)) last.set(id, i); });
  const size = new Map<string, number>();
  let reads = 0, written = 0, peak = 0, full = 0;
  const live = new Set<string>();
  const fullPix = Math.max(...passes.map((p) => p.size[0] * p.size[1]));
  passes.forEach((ps, i) => {
    const pxs = ps.size[0] * ps.size[1], aa = ps.uniforms.uAA as number;
    reads += pxs * SHADER_TAPS_PER_SAMPLE[ps.shader] * aa * aa;
    written += pxs;
    if (pxs === fullPix) full++;
    size.set(ps.output, pxs);
    if (ps.output !== 'out') live.add(ps.output);
    let bytes = 0;
    for (const id of live) bytes += (size.get(id) ?? 0) * bytesPerPixel;
    peak = Math.max(peak, bytes);
    for (const id of [...live]) if ((last.get(id) ?? -1) <= i) live.delete(id);
  });
  return { passes: passes.length, fullResPasses: full, textureReads: reads, pixelsWritten: written, peakBytes: peak };
}
