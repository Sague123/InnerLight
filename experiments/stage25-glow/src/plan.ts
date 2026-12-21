/**
 * Декларативный план проходов. Один и тот же план исполняют CPU-эталон (cpu.ts) и GLSL (gpu-runner.ts);
 * для интегратора это готовый рецепт: какой шейдер, какие uniform-ы, какие текстуры читает, какого размера цель.
 *
 * ──────────────── Deep Glow: схема ────────────────
 *   src (W×H, premultiplied, линейный HDR)
 *     └ gPrefilter  порог + сжатие ×2, 16 выборок с полного разрешения        → L0' (W/2)
 *       └ gDown ×(p−1)   (только на 4K+ и в превью/черновике)                  → L0  (W/2^p)
 *         └ gDown ×(N−1)                                                       → L1 … L(N−1)
 *   подъём: A_(N−2) = C·L_(N−2) + w·tent(L_(N−1)),  A_k = C_k·L_k + tent(A_(k+1))   (N−1 проходов gUp)
 *   gComposite (W×H): src + M·(tent(A_0) + coreW·порог(src))  → out
 * Всего проходов: 1 (prefilter) + (p−1) + (N−1) (down) + (N−1) (up) + 1 (composite) = 2N + p − 1;
 * ровно ДВА прохода на полном разрешении (prefilter читает его, composite пишет в него), всё остальное — на ≤ ¼ площади.
 *
 * Размеры: p = 1 + сдвиг4K + сдвигКачества. сдвиг4K = floor(log2(H/1080)) — на 4K пирамида стартует с того же
 * «нормированного» размера, что и на 1080p, поэтому радиус в px@1080 даёт одну и ту же картинку. Качество:
 * final +0, preview +1, draft +2 (уровней при этом на 1 / 2 меньше, но не меньше 6 — верх пирамиды остаётся на том же масштабе;
 * теряются самые мелкие масштабы, ядро добавляется отдельно с полного разрешения).
 * Размер уровня: ceil(предыдущий / 2). Время жизни: уровень L_k нужен до прохода gUp(k); A_k — до gUp(k−1) / composite;
 * `analyzePlan` считает пик живых текстур.
 */
import { decodeV, hexToRgb, LUMA709, type Vec3 } from './color.js';
import type { PassName } from './glsl.js';
import { SHADER_TAPS } from './glsl.js';
import { normalizeParams, type EffectType, type ParamValues } from './params.js';

export type Uniform = number | [number, number] | [number, number, number];
export interface PassDesc {
  shader: PassName;
  uniforms: Record<string, Uniform>;
  /** Имя sampler-а → id текстуры. `tex` — основной вход. Внешние входы: `src` (и `ref`, если нужен). */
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
}
export const ctxOf = (width: number, height: number, quality: Quality = 'final'): PlanContext => ({ width, height, quality });
export const scaleOf = (ctx: PlanContext): number => ctx.height / 1080;

export class Builder {
  passes: PassDesc[] = [];
  #n = 0;
  fresh(prefix: string): string { return `${prefix}${this.#n++}`; }
  add(shader: PassName, size: [number, number], inputs: Record<string, string>, output: string, uniforms: Record<string, Uniform> = {}): string {
    this.passes.push({ shader, uniforms, inputs, output, size });
    return output;
  }
}

const half = (n: number): number => Math.max(1, Math.ceil(n / 2));

/**
 * σ (px полного разрешения) уровня j пирамиды при p = 1: гауссов эквивалент отклика «сжатие до уровня j + подъём».
 * Значения получены численно (CPU-эталон, `npm`-скрипт calibrate) и проверяются тестом в пределах 12 %.
 */
export const LEVEL_SIGMA_P1: readonly number[] = [1.58, 4.06, 8.51, 17.22, 34.53, 69.11, 138.25, 276.51];
export const levelSigma = (j: number, p: number): number => LEVEL_SIGMA_P1[Math.min(j, LEVEL_SIGMA_P1.length - 1)]! * Math.pow(2, p - 1) * (j >= LEVEL_SIGMA_P1.length ? Math.pow(2, j - LEVEL_SIGMA_P1.length + 1) : 1);

/** Сколько раз пирамида сжимает кадр до уровня 0 и сколько в ней уровней при данных качестве/размере. */
export function pyramidShape(ctx: PlanContext, levelsParam: number): { p: number; n: number } {
  const base4k = Math.max(0, Math.floor(Math.log2(Math.max(1, ctx.height / 1080) + 1e-6)));
  const qShift = ctx.quality === 'final' ? 0 : ctx.quality === 'preview' ? 1 : 2;
  return { p: 1 + base4k + qShift, n: Math.max(6, levelsParam - qShift) };
}

/**
 * Энергетический профиль по уровням (сумма = 1). u = log2(σ_j / R): гауссов «корпус» шириной ~0.85 октавы слева от радиуса (мелкие масштабы) и
 * степенной хвост вправо: e ∝ exp(−s·u), s от 3 (хвост 0) до 0.35 (хвост 1). Равная энергия по октавам (s→0) даёт радиальное
 * падение ~1/r². Сглаженный max(u,0) убирает излом на u=0. Веса зависят от радиуса непрерывно → профиль не «ступенчатый».
 */
export function levelEnergies(sigmas: readonly number[], radiusPx: number, tail: number): number[] {
  const s = 3 - (3 - 0.35) * tail;
  const wb = 0.85;
  const raw = sigmas.map((sg) => {
    const u = Math.log2(sg / Math.max(radiusPx, 1e-3));
    const r = Math.sqrt(u * u + 0.25);
    const smax = (u + r) / 2, smin = (u - r) / 2;   // сглаженные max(u,0) и min(u,0)
    return Math.exp(-(smin * smin) / (2 * wb * wb) - s * smax);
  });
  const sum = raw.reduce((a, b) => a + b, 0) || 1;
  return raw.map((x) => x / sum);
}

const lin = (hex: string): Vec3 => decodeV(hexToRgb(hex, [1, 1, 1]));

/** Матрица насыщенность·поворот оттенка (по строкам), линейный RGB. */
export function colorMatrix(saturation: number, hueDeg: number): [Vec3, Vec3, Vec3] {
  const a = (hueDeg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), k = 1 / Math.sqrt(3);
  // Rodrigues: R = c·I + s·[k]× + (1−c)·k kᵀ, k = (1,1,1)/√3
  const kk = (1 - c) / 3;
  const R: Vec3[] = [
    [c + kk, kk - s * k, kk + s * k],
    [kk + s * k, c + kk, kk - s * k],
    [kk - s * k, kk + s * k, c + kk],
  ];
  const L = LUMA709;
  const S: Vec3[] = [0, 1, 2].map((i) => [0, 1, 2].map((j) => (i === j ? saturation : 0) + (1 - saturation) * L[j]!) as Vec3);
  const M = S.map((row) => [0, 1, 2].map((j) => row[0]! * R[0]![j]! + row[1]! * R[1]![j]! + row[2]! * R[2]![j]!) as Vec3);
  return M as [Vec3, Vec3, Vec3];
}

export interface PyramidLevel { id: string; w: number; h: number }
export interface Pyramid {
  /** Две плана с одинаковым ключом и одним входом могут делить пирамиду (пороговое сжатие и уровни совпадают). */
  key: string;
  p: number;
  levels: PyramidLevel[];
}
export interface GlowPlan { passes: PassDesc[]; pyramid: Pyramid }

/** Пороговое сжатие и цепочка сжатий: возвращает пирамиду (id/размеры уровней). Проходы добавляет в b. */
export function buildPyramid(b: Builder, srcId: string, ctx: PlanContext, thr: number, soft: number, levelsParam: number): Pyramid {
  const { p, n } = pyramidShape(ctx, levelsParam);
  const knee = soft * thr;
  let w = ctx.width, h = ctx.height, cur = srcId;
  // порог + сжатие ×2 с полного разрешения
  let w1 = half(w), h1 = half(h);
  cur = b.add('gPrefilter', [w1, h1], { tex: cur }, b.fresh('P'), { uInv: [1 / w, 1 / h], uThr: thr, uKnee: knee });
  w = w1; h = h1;
  for (let i = 1; i < p; i++) {
    w1 = half(w); h1 = half(h);
    cur = b.add('gDown', [w1, h1], { tex: cur }, b.fresh('P'), { uInv: [1 / w, 1 / h] });
    w = w1; h = h1;
  }
  const levels: PyramidLevel[] = [{ id: cur, w, h }];
  for (let k = 1; k < n; k++) {
    w1 = half(w); h1 = half(h);
    cur = b.add('gDown', [w1, h1], { tex: cur }, b.fresh('L'), { uInv: [1 / w, 1 / h] });
    w = w1; h = h1;
    levels.push({ id: cur, w, h });
  }
  return { key: `${thr}|${soft}|${ctx.width}x${ctx.height}|${ctx.quality}|${n}`, p, levels };
}

/** Подъём пирамиды с накоплением. Возвращает id A_0 (размер уровня 0). `colors[k]` — цвет-вес уровня k. */
export function buildAccumulate(b: Builder, pyr: Pyramid, colors: Vec3[]): string {
  const N = pyr.levels.length;
  let acc = pyr.levels[N - 1]!.id;
  let accW: Vec3 = colors[N - 1]!;
  let accSize = pyr.levels[N - 1]!;
  for (let k = N - 2; k >= 0; k--) {
    const L = pyr.levels[k]!;
    acc = b.add('gUp', [L.w, L.h], { tex: L.id, acc }, b.fresh('A'), { uAccInv: [1 / accSize.w, 1 / accSize.h], uC: colors[k]!, uAccW: accW });
    accW = [1, 1, 1];
    accSize = L;
  }
  return acc;
}

export function planDeepGlow(input: Partial<ParamValues>, ctx: PlanContext): GlowPlan {
  const p = normalizeParams('deepGlow', input);
  const b = new Builder();
  const scale = scaleOf(ctx);
  const thr = p.threshold as number, soft = p.softness as number;
  const pyr = buildPyramid(b, 'src', ctx, thr, soft, p.levels as number);
  const N = pyr.levels.length;
  const sigmas = pyr.levels.map((_, j) => levelSigma(j, pyr.p));
  const energy = levelEnergies(sigmas, (p.radius as number) * scale, p.tail as number);
  const tint = lin(p.tint as string), cc = lin(p.coreColor as string), tc = lin(p.tailColor as string);
  const g = p.gradient as number, I = p.intensity as number;
  const grad = (t: number): Vec3 => [0, 1, 2].map((i) => 1 + (cc[i]! + (tc[i]! - cc[i]!) * t - 1) * g) as Vec3;
  const colors = energy.map((e, k) => { const gr = grad(N > 1 ? k / (N - 1) : 0); return [0, 1, 2].map((i) => I * e * tint[i]! * gr[i]!) as Vec3; });
  const acc = buildAccumulate(b, pyr, colors);
  const coreGrad = grad(0);
  const coreW = [0, 1, 2].map((i) => I * (p.core as number) * tint[i]! * coreGrad[i]!) as Vec3;
  const [M0, M1, M2] = colorMatrix(p.saturation as number, p.hue as number);
  const L0 = pyr.levels[0]!;
  b.add('gComposite', [ctx.width, ctx.height], { tex: 'src', acc }, 'out', {
    uAccInv: [1 / L0.w, 1 / L0.h], uCoreW: coreW, uM0: M0, uM1: M1, uM2: M2, uThr: thr, uKnee: soft * thr,
    uMode: ['add', 'screen', 'lighten'].indexOf(p.blend as string), uAlphaMode: p.alphaMode === 'coverage' ? 1 : 0, uGlowOnly: p.glowOnly ? 1 : 0,
  });
  return { passes: b.passes, pyramid: pyr };
}

export interface PlanStats {
  passes: number;
  /** Проходы, которые пишут в полноразмерную цель или читают полноразмерный src. */
  fullResPasses: number;
  /** Обращений к текстуре всего (сумма по пикселям целей × выборок на пиксель). */
  textureReads: number;
  /** Пикселей записано. */
  pixelsWritten: number;
  /** Пик одновременно живых промежуточных текстур, байт (RGBA16F, 8 Б/пиксель; src не считается). */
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
    reads += px * (SHADER_TAPS[ps.shader as keyof typeof SHADER_TAPS] ?? 1);
    written += px;
    if (px === fullPix || Object.values(ps.inputs).includes('src')) full++;
    size.set(ps.output, px);
    if (ps.output !== 'out') live.add(ps.output);
    let bytes = 0;
    for (const id of live) bytes += (size.get(id) ?? 0) * bytesPerPixel;
    peak = Math.max(peak, bytes);
    for (const id of [...live]) if ((last.get(id) ?? -1) <= i) live.delete(id);
  });
  return { passes: passes.length, fullResPasses: full, textureReads: reads, pixelsWritten: written, peakBytes: peak };
}

export const planFor = (type: EffectType, params: Partial<ParamValues>, ctx: PlanContext): GlowPlan => {
  if (type === 'deepGlow') return planDeepGlow(params, ctx);
  throw new Error(`план для ${type} ещё не реализован`);
};

/**
 * Старое свечение проекта (fx-chain.ts, case 'glow'): порог по яркости Rec.709 на половинном разрешении, два гауссовых
 * разделимых размытия (r и 2.5·r), сложение. Только для сравнения кадров. radius — параметр старого эффекта (0.4 по умолчанию).
 */
export function planOldGlow(params: { threshold?: number; radius?: number; intensity?: number; blend?: 'add' | 'screen' | 'lighten' }, ctx: PlanContext): PassDesc[] {
  const b = new Builder();
  const hw = Math.max(1, ctx.width >> 1), hh = Math.max(1, ctx.height >> 1);
  const r = (params.radius ?? 0.4) * 0.06 * (1080 / 2) + 1;
  const br = b.add('gOldBright', [hw, hh], { tex: 'src' }, b.fresh('O'), { uThr: params.threshold ?? 0.6, uTint: [1, 1, 1] });
  const blur = (inp: string, rad: number): string => {
    const a = b.add('gOldBlur', [hw, hh], { tex: inp }, b.fresh('O'), { uDir: [1, 0], uRadius: rad });
    return b.add('gOldBlur', [hw, hh], { tex: a }, b.fresh('O'), { uDir: [0, 1], uRadius: rad });
  };
  const g2 = blur(blur(br, r), r * 2.5);
  b.add('gOldMix', [ctx.width, ctx.height], { tex: 'src', glow: g2 }, 'out', { uIntensity: params.intensity ?? 0.8, uMode: Math.max(0, ['add', 'screen', 'lighten'].indexOf(params.blend ?? 'add')) });
  return b.passes;
}
