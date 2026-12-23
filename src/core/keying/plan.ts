/**
 * План проходов: список GPU-проходов (шейдер + uniform-ы + какие текстуры читает и куда пишет).
 * Один и тот же план исполняют и CPU-эталон (cpu.ts), и GLSL (gpu-runner.ts) — расхождения возможны
 * только в арифметике шейдера, а не в логике. Для интеграции план — готовый рецепт «что и в каком порядке вызвать».
 */
import type { PassName } from './glsl.js';
import { decodeV, hexToRgb, len3, mean3, encodedToOklab, screenToKeyer, type Vec3 } from './color.js';
import { LIMITS, normalizeParams, type KeyerType, type ParamValues } from './params.js';

export type Uniform = number | [number, number] | [number, number, number];

export interface PassDesc {
  shader: PassName;
  uniforms: Record<string, Uniform>;
  /** Имя sampler-а в шейдере → id текстуры. `tex` — основной вход. */
  inputs: Record<string, string>;
  /** id выходной текстуры; последний проход всегда пишет в 'out'. */
  output: string;
}

export interface PlanContext {
  /** Значения текстуры-источника лежат в ЛИНЕЙНОМ свете (так в fx-chain: half-float до тональной кривой). */
  srcLinear: boolean;
  /** Источник premultiplied (так в fx-chain). */
  premulIn: boolean;
  /** Выход premultiplied (так ждёт fx-chain). false — straight (экспорт PNG, отладка). */
  premulOut: boolean;
  /** Высота кадра / 1080: пиксельные параметры задаются «при высоте 1080». */
  scale: number;
  /**
   * #RRGGBB ключа — цвет «как на экране» (пипетка, файл клипа): кейеру он переводится обратной тональной кривой (так в fx-chain).
   * false — цвет прямо в значениях цепочки (юнит-тесты на синтетических буферах).
   */
  keyOnScreen?: boolean;
}

export const DEFAULT_CONTEXT: PlanContext = { srcLinear: false, premulIn: false, premulOut: false, scale: 1 };

/** Порог «радиус равен нулю»: меньше 1/1000 px проход пропускается. */
const R_MIN = 1e-3;
const OUTPUT_MODE = { composite: 0, alphaMatte: 1, original: 2 } as const;

/** Минимальная нормированная насыщенность цвета фона: ниже — ключ по хроме вырожден (нейтральный фон). */
export const MIN_KEY_SATURATION = 0.05;

export interface ChromaGeometry {
  /** Цвет фона в пространстве расчёта. */
  key: Vec3;
  /** Единичная ось «от серого к цвету фона» в RGB (перпендикулярна серой диагонали). */
  axis: Vec3;
  /** |хрома| цвета фона в единицах RGB (то, что despill считает полной «силой» фона). */
  cuk: number;
  vk: number;
  vFloor: number;
  /** Нормированная насыщенность cuk / vk. */
  sk: number;
}

/** Цвет ключа в значениях цепочки (sRGB-кодированных): с учётом того, как задан #RRGGBB. */
const keyEncoded = (hex: string, onScreen: boolean | undefined): Vec3 => (onScreen ? screenToKeyer(hex, [0, 0.69, 0.25]) : hexToRgb(hex, [0, 0.69, 0.25]));

export function chromaGeometry(keyHex: string, work: 'srgb' | 'linear', onScreen?: boolean): ChromaGeometry {
  const enc = keyEncoded(keyHex, onScreen);
  const key = work === 'linear' ? decodeV(enc) : enc;
  const m = mean3(key);
  const q: Vec3 = [key[0] - m, key[1] - m, key[2] - m];
  const cuk = len3(q);
  const axis: Vec3 = cuk > 1e-4 ? [q[0] / cuk, q[1] / cuk, q[2] / cuk] : [-0.408248, 0.816497, -0.408248];
  const vFloor = work === 'linear' ? 0.004 : 0.04;
  const vk = Math.max(key[0], key[1], key[2], vFloor);
  return { key, axis, cuk, vk, vFloor, sk: Math.max(cuk / vk, MIN_KEY_SATURATION) };
}

const flags = (ctx: PlanContext, work: 'srgb' | 'linear'): Record<string, Uniform> => ({
  uPremulIn: ctx.premulIn ? 1 : 0,
  uPremulOut: ctx.premulOut ? 1 : 0,
  uSrcLinear: ctx.srcLinear ? 1 : 0,
  uWorkLinear: work === 'linear' ? 1 : 0,
});

const px = (v: number, ctx: PlanContext, max: number): number => Math.min(Math.max(v * ctx.scale, 0), max);

class Builder {
  passes: PassDesc[] = [];
  #n = 0;
  constructor(readonly common: Record<string, Uniform>) {}
  fresh(): string { return `M${this.#n++}`; }
  add(shader: PassName, input: string, output: string, uniforms: Record<string, Uniform> = {}, extra: Record<string, string> = {}): string {
    this.passes.push({ shader, uniforms: { ...this.common, ...uniforms }, inputs: { tex: input, ...extra }, output });
    return output;
  }
  /** Сжать/расширить по обеим осям. */
  morph(input: string, radius: number, dilate: boolean): string {
    if (radius < R_MIN) return input;
    const a = this.add('morph', input, this.fresh(), { uDir: [1, 0], uRadius: radius, uOp: dilate ? 1 : 0 });
    return this.add('morph', a, this.fresh(), { uDir: [0, 1], uRadius: radius, uOp: dilate ? 1 : 0 });
  }
  blur(input: string, sigma: number): string {
    if (sigma < R_MIN) return input;
    const a = this.add('blur', input, this.fresh(), { uDir: [1, 0], uSigma: sigma });
    return this.add('blur', a, this.fresh(), { uDir: [0, 1], uSigma: sigma });
  }
}

/** Цепочка уточнения матте: despot white (открытие) → despot black (закрытие) → сжать/расширить → растушёвка. */
function refineChain(b: Builder, input: string, p: ParamValues, ctx: PlanContext): string {
  let cur = input;
  const dw = px(p.despotWhite as number, ctx, LIMITS.morphRadius);
  const db = px(p.despotBlack as number, ctx, LIMITS.morphRadius);
  if (dw >= R_MIN) { cur = b.morph(cur, dw, false); cur = b.morph(cur, dw, true); }
  if (db >= R_MIN) { cur = b.morph(cur, db, true); cur = b.morph(cur, db, false); }
  const sg = (p.shrinkGrow as number) * ctx.scale;
  if (Math.abs(sg) >= R_MIN) cur = b.morph(cur, Math.min(Math.abs(sg), LIMITS.morphRadius), sg > 0);
  cur = b.blur(cur, px(p.feather as number, ctx, LIMITS.featherSigma));
  return cur;
}

/** Переименовать выход последнего прохода в 'out'. */
function finish(b: Builder): PassDesc[] {
  const last = b.passes[b.passes.length - 1]!;
  last.output = 'out';
  return b.passes;
}

/**
 * Собрать план для эффекта. Входные текстуры: 'src' (кадр), 'ref' (эталонный фон, только differenceMatte).
 * Результат — всегда в 'out'. Параметры нормализуются (недостающие — по умолчанию, лишние отбрасываются).
 */
export function planKeyer(type: KeyerType, input: Partial<ParamValues>, ctx: PlanContext = DEFAULT_CONTEXT): PassDesc[] {
  const p = normalizeParams(type, input);
  const work = (p.space as 'srgb' | 'linear' | undefined) ?? 'srgb';
  const common = flags(ctx, work);
  const b = new Builder(common);
  const mode = OUTPUT_MODE[(p.output as keyof typeof OUTPUT_MODE | undefined) ?? 'composite'];

  if (type === 'despill') {
    const g = chromaGeometry(p.keyColor as string, work, ctx.keyOnScreen);
    b.add('despillFx', 'src', 'out', { uMode: 0, uAxis: g.axis, uDCuk: g.cuk, uDAmount: p.amount as number, uDRange: p.range as number, uDBias: p.bias as number, uDRestore: p.restore as number });
    return b.passes;
  }

  if (type === 'matteRefine') {
    if (mode === 2) { b.add('refineApply', 'src', 'out', { uMode: 2, uExtend: 0 }, { matte: 'src', ext: 'src' }); return b.passes; }
    let m = b.add('extractAlpha', 'src', b.fresh());
    if ((p.clipBlack as number) > 0 || (p.clipWhite as number) < 1) m = b.add('levels', m, b.fresh(), { uClipB: p.clipBlack as number, uClipW: p.clipWhite as number });
    m = refineChain(b, m, p, ctx);
    // радиус «протяжки» цвета: на сколько px матте могло вырасти за пределы исходной альфы
    const grow = Math.max(0, (p.shrinkGrow as number) * ctx.scale) + 3 * px(p.feather as number, ctx, LIMITS.featherSigma) + px(p.despotBlack as number, ctx, LIMITS.morphRadius);
    const er = Math.min(Math.ceil(grow), LIMITS.extendRadius);
    const extend = (p.extendColor as boolean) && er >= 1 && mode === 0;
    let ext = 'src';
    if (extend) {
      const pm = b.add('premulSrc', 'src', b.fresh());
      const a = b.add('boxsum', pm, b.fresh(), { uDir: [1, 0], uRadius: er });
      ext = b.add('boxsum', a, b.fresh(), { uDir: [0, 1], uRadius: er });
    }
    b.add('refineApply', 'src', 'out', { uMode: mode, uExtend: extend ? 1 : 0 }, { matte: m, ext });
    return finish(b);
  }

  if (type === 'trackMatte') {
    // один проход: вход × матте второго входа `ref`; цвет не переводится в пространство расчёта (HDR и premultiplied сохраняются как есть)
    b.add('trackMatte', 'src', 'out', { uMode: p.mode === 'luma' ? 1 : 0, uInvert: p.invert ? 1 : 0, uOut: mode }, { ref: 'ref' });
    return b.passes;
  }

  // Ключеры: матте → (уточнение) → resolve
  const noMatte: Record<string, string> = { matte: 'src', alphaS: 'src', bsum: 'src', fsum: 'src', ref: 'src' };
  if (mode === 2) {
    b.add('resolve', 'src', 'out', { uMode: 2, uDespillOn: 0, uEdgeClean: 0, uMatteMode: 0, uFExt: 0, uMatteColor: [0, 0, 0], ...zeroDespill() }, noMatte);
    return b.passes;
  }
  let resolveU: Record<string, Uniform> = { uMode: mode, uDespillOn: 0, uEdgeClean: 0, uMatteMode: 0, uFExt: 0, uMatteColor: [0, 0, 0], ...zeroDespill() };
  const bind: Record<string, string> = { ...noMatte };

  if (type === 'chromaKey') {
    const g = chromaGeometry(p.keyColor as string, work, ctx.keyOnScreen);
    // Решение «объект или фон» — в кодированном (перцептивном) пространстве: расстояние оценивается так, как его видит глаз.
    // Точная α и цвет дальше считаются в пространстве расчёта (по умолчанию линейном), где свет смешивается физически.
    const gm = chromaGeometry(p.keyColor as string, 'srgb', ctx.keyOnScreen);
    const t0 = b.add('matteChroma', 'src', b.fresh(), {
      uMatteEnc: work === 'linear' ? 1 : 0,
      uAxis: gm.axis, uSk: gm.sk, uVk: gm.vk, uVFloor: gm.vFloor, uTol: p.tolerance as number, uSoft: p.softness as number, uShading: p.shading as number,
    });
    let alphaS = t0;
    let bsum = 'src';
    let fsum = 'src';
    const solve = p.edgeSolve as number;
    const sr = Math.min(Math.max(Math.round((p.solveRadius as number) * ctx.scale), 1), LIMITS.extendRadius);
    if (solve > 0) {
      const sums = (chan: 0 | 1): string => {
        const wsum = b.add('weighted', 'src', b.fresh(), { uChan: chan }, { conf: t0 });
        const h = b.add('boxsum', wsum, b.fresh(), { uDir: [1, 0], uRadius: sr });
        return b.add('boxsum', h, b.fresh(), { uDir: [0, 1], uRadius: sr });
      };
      const sf = sums(0);
      fsum = sf;
      bsum = sums(1);
      alphaS = b.add('solveAlpha', 'src', b.fresh(), { uKey: g.key, uSolve: solve }, { t0, sf, sb: bsum });
    }
    let matte = alphaS;
    if ((p.clipBlack as number) > 0 || (p.clipWhite as number) < 1) matte = b.add('levels', matte, b.fresh(), { uClipB: p.clipBlack as number, uClipW: p.clipWhite as number });
    matte = refineChain(b, matte, p, ctx);
    const on = (p.despillAmount as number) > 0;
    resolveU = {
      uMode: mode, uDespillOn: on ? 1 : 0, uEdgeClean: p.edgeClean as number, uMatteMode: 3, uFExt: solve > 0 ? 1 : 0, uMatteColor: g.key,
      uAxis: g.axis, uDCuk: g.cuk, uDAmount: p.despillAmount as number, uDRange: p.despillRange as number, uDBias: p.despillBias as number, uDRestore: p.despillRestore as number,
    };
    Object.assign(bind, { matte, alphaS, bsum, fsum });
  } else if (type === 'colorKey') {
    const keyEnc = keyEncoded(p.keyColor as string, ctx.keyOnScreen);
    const lab = encodedToOklab(keyEnc);
    const matte = b.add('matteColor', 'src', b.fresh(), { uKeyLab: lab, uLw: p.lightnessWeight as number, uTol: p.tolerance as number, uSoft: p.softness as number, uInvert: p.invert ? 1 : 0 });
    const T = work === 'linear' ? decodeV(keyEnc) : keyEnc;
    resolveU = { ...resolveU, uMode: mode, uEdgeClean: p.invert ? 0 : (p.edgeClean as number), uMatteMode: 0, uMatteColor: T };
    Object.assign(bind, { matte, alphaS: matte });
  } else if (type === 'lumaKey') {
    const matte = b.add('matteLuma', 'src', b.fresh(), { uLow: p.low as number, uHigh: p.high as number, uSoft: p.softness as number, uInvert: p.invert ? 1 : 0, uChannel: p.source === 'channel' ? 1 : 0, uLinRamp: p.ramp === 'linear' ? 1 : 0 });
    resolveU = { ...resolveU, uMode: mode, uEdgeClean: p.invert ? 0 : (p.edgeClean as number), uMatteMode: 1 };
    Object.assign(bind, { matte, alphaS: matte });
  } else {
    const matte = b.add('matteDiff', 'src', b.fresh(), { uLw: p.lightnessWeight as number, uThr: p.threshold as number, uSoft: p.softness as number }, { ref: 'ref' });
    resolveU = { ...resolveU, uMode: mode, uEdgeClean: p.edgeClean as number, uMatteMode: 2 };
    Object.assign(bind, { matte, alphaS: matte, ref: 'ref' });
  }
  b.add('resolve', 'src', 'out', resolveU, bind);
  return b.passes;
}

function zeroDespill(): Record<string, Uniform> {
  return { uAxis: [0, 1, 0], uDCuk: 1, uDAmount: 0, uDRange: 1, uDBias: 0, uDRestore: 0 };
}

/** Сколько проходов и отсчётов текстуры на пиксель стоит план (для оценки стоимости на GPU). */
export function planCost(passes: PassDesc[]): { passes: number; taps: number } {
  let taps = 0;
  for (const ps of passes) {
    const u = ps.uniforms;
    if (ps.shader === 'morph') taps += 1 + 2 * Math.ceil(u.uRadius as number);
    else if (ps.shader === 'blur') taps += 1 + 2 * Math.ceil(3 * (u.uSigma as number));
    else if (ps.shader === 'boxsum') taps += 1 + 2 * Math.floor(u.uRadius as number);
    else if (ps.shader === 'resolve') taps += 4 + (ps.inputs.ref && ps.inputs.ref !== 'src' ? 1 : 0);
    else if (ps.shader === 'solveAlpha') taps += 4;
    else if (ps.shader === 'weighted') taps += 2;
    else taps += 1;
  }
  return { passes: passes.length, taps };
}
