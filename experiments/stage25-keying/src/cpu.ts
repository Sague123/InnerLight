/**
 * Эталонные CPU-функции: те же проходы, что в glsl.ts, в двойной точности. Исполняют план из plan.ts.
 * Не «генерируются» из GLSL — написаны отдельно, чтобы сравнение CPU↔GLSL что-то доказывало.
 * Все отдельные формулы (ключевые, despill, unmix) экспортируются: тесты проверяют математику точечно.
 */
import {
  clamp, decodeV, dot3, encodeV, encodedToOklab, linearToOklab, luma, mean3, mix, oklabDistance, ramp, ss, len3, type Vec3,
} from './color.js';
import { newImg, px, type Img } from './image.js';
import { LIMITS } from './params.js';
import type { PassDesc, Uniform } from './plan.js';

const K_EPS = 1e-5;
/** Минимальная суммарная «уверенность» в окне, чтобы доверять локальной оценке цвета (как K_MINW в GLSL). */
export const K_MINW = 3;
type U = Record<string, Uniform>;
const num = (u: U, k: string): number => u[k] as number;
const vec3 = (u: U, k: string): Vec3 => u[k] as Vec3;
const vec2 = (u: U, k: string): [number, number] => u[k] as [number, number];

/* ───────────── пространства ───────────── */

export function toWork(u: U, c: Vec3): Vec3 {
  const srcLin = num(u, 'uSrcLinear') > 0.5, workLin = num(u, 'uWorkLinear') > 0.5;
  if (srcLin && !workLin) return encodeV(c);
  if (!srcLin && workLin) return decodeV(c);
  return c;
}
export function fromWork(u: U, c: Vec3): Vec3 {
  const srcLin = num(u, 'uSrcLinear') > 0.5, workLin = num(u, 'uWorkLinear') > 0.5;
  if (srcLin && !workLin) return decodeV(c);
  if (!srcLin && workLin) return encodeV(c);
  return c;
}
/** straight-цвет в пространстве расчёта + альфа источника. */
export function readStraight(u: U, p: [number, number, number, number]): { rgb: Vec3; a: number } {
  const a = p[3];
  const c: Vec3 = num(u, 'uPremulIn') > 0.5 ? (a > K_EPS ? [p[0] / a, p[1] / a, p[2] / a] : [0, 0, 0]) : [p[0], p[1], p[2]];
  return { rgb: toWork(u, c), a };
}
function write(u: U, straightWork: Vec3, outA: number): [number, number, number, number] {
  const c = fromWork(u, straightWork);
  return num(u, 'uPremulOut') > 0.5 ? [c[0] * outA, c[1] * outA, c[2] * outA, outA] : [c[0], c[1], c[2], outA];
}
const oklabFromWork = (u: U, c: Vec3): Vec3 => linearToOklab(num(u, 'uWorkLinear') > 0.5 ? c : decodeV(c));

/* ───────────── ключевые формулы ───────────── */

/** Нормированное расстояние до цвета фона в плоскости цветности (0 — фон, 1 — нейтральный, до ~2 — противоположный). */
export function chromaDistance(P: Vec3, axis: Vec3, sk: number, vk: number, vFloor: number, shading: number): number {
  const m = mean3(P);
  const q: Vec3 = [P[0] - m, P[1] - m, P[2] - m];
  const cu = dot3(q, axis);
  const qp: Vec3 = [q[0] - cu * axis[0], q[1] - cu * axis[1], q[2] - cu * axis[2]];
  const cv = len3(qp);
  const V = Math.max(Math.max(P[0], P[1], P[2]), vFloor);
  const N = (1 - shading) * vk + shading * V;
  const du = cu / N - sk;
  const dv = cv / N;
  return Math.sqrt(du * du + dv * dv) / sk;
}

export interface DespillU { axis: Vec3; cuk: number; amount: number; range: number; bias: number; restore: number }
/** Despill straight-цвета одного пикселя (в пространстве расчёта). */
export function despillPixel(P: Vec3, d: DespillU): Vec3 {
  const mean = mean3(P);
  const q: Vec3 = [P[0] - mean, P[1] - mean, P[2] - mean];
  const cu = dot3(q, d.axis);
  const cv = len3([q[0] - cu * d.axis[0], q[1] - cu * d.axis[1], q[2] - cu * d.axis[2]]);
  const e = Math.max(cu - d.bias * cv, 0);
  const en = e / Math.max(d.cuk, 1e-4);
  const gate = 1 - ss(d.range * 0.75, d.range, en);
  const f = d.amount * gate;
  const P1: Vec3 = [P[0] - e * f * d.axis[0], P[1] - e * f * d.axis[1], P[2] - e * f * d.axis[2]];
  const dy = luma(P) - luma(P1);
  return [Math.max(P1[0] + d.restore * dy, 0), Math.max(P1[1] + d.restore * dy, 0), Math.max(P1[2] + d.restore * dy, 0)];
}

/**
 * Вычитание цвета фона: premultiplied-цвет объекта из пикселя D с матте m. Сила e: 0 — просто m·D, 1 — полное вычитание.
 * Результат ограничен сверху m·max(D,1): «света» из прозрачных пикселей не бывает.
 */
export function unmixPremul(D: Vec3, m: number, T: Vec3, e: number): Vec3 {
  const out: Vec3 = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const up = m * Math.max(D[c]!, 1);
    const cl = clamp(D[c]! - (1 - m) * T[c]!, 0, up);
    out[c] = mix(m * D[c]!, cl, e);
  }
  return out;
}

/**
 * «Точный край»: α проекцией P на отрезок B→F, где F, B — локальные средние уверенного объекта/фона (суммы sf, sb: [Σc·цвет, Σc]).
 * t0 = [α0, уверенность объекта, уверенность фона].
 */
export function solveAlphaPixel(P: Vec3, t0: number[], sf: number[], sb: number[], key: Vec3, solve: number): [number, number, number, number] {
  const Fl: Vec3 = sf[3]! > K_EPS ? [sf[0]! / sf[3]!, sf[1]! / sf[3]!, sf[2]! / sf[3]!] : P;
  const Bl: Vec3 = sb[3]! > K_MINW ? [sb[0]! / sb[3]!, sb[1]! / sb[3]!, sb[2]! / sb[3]!] : key;
  const d: Vec3 = [Fl[0] - Bl[0], Fl[1] - Bl[1], Fl[2] - Bl[2]];
  const dd = dot3(d, d);
  const rel = ss(K_MINW, 2 * K_MINW, sf[3]!) * ss(0.0004, 0.004, dd);
  const a1 = clamp(dot3([P[0] - Bl[0], P[1] - Bl[1], P[2] - Bl[2]], d) / Math.max(dd, 1e-6), 0, 1);
  let a = mix(t0[0]!, a1, rel * solve);
  a = mix(a, 1, t0[1]!);
  return [a, a, a, 1];
}

/* ───────────── проходы ───────────── */

type Tex = Record<string, Img>;
const matteOf = (v: number): [number, number, number, number] => [v, v, v, 1];

function perPixel(w: number, h: number, f: (x: number, y: number) => [number, number, number, number]): Img {
  const o = newImg(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) o.data.set(f(x, y), (y * w + x) * 4);
  return o;
}

function runPass(ps: PassDesc, tex: Tex): Img {
  const u = ps.uniforms;
  const src = tex[ps.inputs.tex!]!;
  const { w, h } = src;
  switch (ps.shader) {
    case 'matteChroma':
      return perPixel(w, h, (x, y) => {
        let P = readStraight(u, px(src, x, y)).rgb;
        if (num(u, 'uMatteEnc') > 0.5) P = encodeV(P);
        const dn = chromaDistance(P, vec3(u, 'uAxis'), num(u, 'uSk'), num(u, 'uVk'), num(u, 'uVFloor'), num(u, 'uShading'));
        const tol = num(u, 'uTol');
        return [ramp(tol, tol + num(u, 'uSoft'), dn), ss(0.85, 1.05, dn), 1 - ss(0.5 * tol, tol + 0.05, dn), 1];
      });
    case 'weighted': {
      const conf = tex[ps.inputs.conf!]!;
      const chan = num(u, 'uChan') > 0.5 ? 2 : 1;
      return perPixel(w, h, (x, y) => {
        const c = px(conf, x, y)[chan]!;
        const P = readStraight(u, px(src, x, y)).rgb;
        return [c * P[0], c * P[1], c * P[2], c];
      });
    }
    case 'solveAlpha': {
      const t0 = tex[ps.inputs.t0!]!, sf = tex[ps.inputs.sf!]!, sb = tex[ps.inputs.sb!]!;
      return perPixel(w, h, (x, y) => solveAlphaPixel(readStraight(u, px(src, x, y)).rgb, px(t0, x, y), px(sf, x, y), px(sb, x, y), vec3(u, 'uKey'), num(u, 'uSolve')));
    }
    case 'matteColor':
      return perPixel(w, h, (x, y) => {
        const P = readStraight(u, px(src, x, y)).rgb;
        const d = oklabDistance(oklabFromWork(u, P), vec3(u, 'uKeyLab'), num(u, 'uLw'));
        const a = ss(num(u, 'uTol'), num(u, 'uTol') + num(u, 'uSoft'), d);
        return matteOf(num(u, 'uInvert') > 0.5 ? 1 - a : a);
      });
    case 'matteLuma':
      return perPixel(w, h, (x, y) => {
        const P = readStraight(u, px(src, x, y)).rgb;
        const Y = luma(P), ch = num(u, 'uChannel') > 0.5;
        const Ylo = ch ? Math.max(P[0], P[1], P[2]) : Y, Yhi = ch ? Math.min(P[0], P[1], P[2]) : Y;
        const low = num(u, 'uLow'), high = num(u, 'uHigh'), soft = num(u, 'uSoft');
        const lin = num(u, 'uLinRamp') > 0.5, sw = Math.max(soft, 1e-4);
        const aLo = low > 0 ? (lin ? clamp((Ylo - low) / sw, 0, 1) : ss(low, low + soft, Ylo)) : 1;
        const aHi = high < 1 ? 1 - (lin ? clamp((Yhi - (high - sw)) / sw, 0, 1) : ss(high - soft, high, Yhi)) : 1;
        const a = Math.min(aLo, aHi);
        return [num(u, 'uInvert') > 0.5 ? 1 - a : a, aLo <= aHi ? 0 : 1, 0, 1];
      });
    case 'matteDiff': {
      const ref = tex[ps.inputs.ref!]!;
      return perPixel(w, h, (x, y) => {
        const P = readStraight(u, px(src, x, y)).rgb;
        const r = px(ref, x, y);
        const R = toWork(u, [r[0], r[1], r[2]]);
        const d = oklabDistance(oklabFromWork(u, P), oklabFromWork(u, R), num(u, 'uLw'));
        return matteOf(ss(num(u, 'uThr'), num(u, 'uThr') + num(u, 'uSoft'), d));
      });
    }
    case 'extractAlpha':
      return perPixel(w, h, (x, y) => matteOf(px(src, x, y)[3]));
    case 'levels':
      return perPixel(w, h, (x, y) => matteOf(ramp(num(u, 'uClipB'), Math.max(num(u, 'uClipW'), num(u, 'uClipB') + 0.01), px(src, x, y)[0])));
    case 'morph': {
      const [dx, dy] = vec2(u, 'uDir');
      const r = num(u, 'uRadius'), dil = num(u, 'uOp') > 0.5;
      const op = (a: number, b: number) => (dil ? Math.max(a, b) : Math.min(a, b));
      return perPixel(w, h, (x, y) => {
        let v = px(src, x, y)[0];
        const ri = Math.floor(r);
        for (let i = 1; i <= LIMITS.morphRadius; i++) {
          if (i > ri) break;
          v = op(v, op(px(src, x + dx * i, y + dy * i)[0], px(src, x - dx * i, y - dy * i)[0]));
        }
        const fr = r - ri;
        if (fr > 0) {
          const o = ri + 1;
          const wv = op(v, op(px(src, x + dx * o, y + dy * o)[0], px(src, x - dx * o, y - dy * o)[0]));
          v = mix(v, wv, fr);
        }
        return matteOf(v);
      });
    }
    case 'blur': {
      const [dx, dy] = vec2(u, 'uDir');
      const sg = num(u, 'uSigma');
      const s2 = 2 * sg * sg, R = Math.ceil(3 * sg);
      return perPixel(w, h, (x, y) => {
        let acc = px(src, x, y)[0], ws = 1;
        for (let i = 1; i <= LIMITS.blurTaps; i++) {
          if (i > R) break;
          const wt = Math.exp((-i * i) / s2);
          acc += wt * (px(src, x + dx * i, y + dy * i)[0] + px(src, x - dx * i, y - dy * i)[0]);
          ws += 2 * wt;
        }
        return matteOf(acc / ws);
      });
    }
    case 'premulSrc':
      return perPixel(w, h, (x, y) => { const s = px(src, x, y); return num(u, 'uPremulIn') > 0.5 ? s : [s[0] * s[3], s[1] * s[3], s[2] * s[3], s[3]]; });
    case 'boxsum': {
      const [dx, dy] = vec2(u, 'uDir');
      const r = num(u, 'uRadius');
      return perPixel(w, h, (x, y) => {
        const acc: [number, number, number, number] = [0, 0, 0, 0];
        for (let i = -LIMITS.extendRadius; i <= LIMITS.extendRadius; i++) {
          if (Math.abs(i) > r) continue;
          const s = px(src, x + dx * i, y + dy * i);
          acc[0] += s[0]; acc[1] += s[1]; acc[2] += s[2]; acc[3] += s[3];
        }
        return acc;
      });
    }
    case 'resolve': {
      const matte = tex[ps.inputs.matte!]!, alphaS = tex[ps.inputs.alphaS!]!, bsum = tex[ps.inputs.bsum!]!, fsum = tex[ps.inputs.fsum!]!;
      const ref = ps.inputs.ref ? tex[ps.inputs.ref]! : src;
      const mode = num(u, 'uMode');
      return perPixel(w, h, (x, y) => {
        const raw = px(src, x, y);
        const s = readStraight(u, raw);
        const m = px(matte, x, y)[0];
        const outA = s.a * m;
        if (mode > 1.5) return raw;
        if (mode > 0.5) return [outA, outA, outA, 1];
        const a = px(alphaS, x, y)[0];
        const P = s.rgb;
        let T = vec3(u, 'uMatteColor');
        const mm = num(u, 'uMatteMode');
        if (mm > 2.5) { const b = px(bsum, x, y); if (b[3] > K_MINW) T = [b[0] / b[3], b[1] / b[3], b[2] / b[3]]; }
        else if (mm > 1.5) { const r = px(ref, x, y); T = toWork(u, [r[0], r[1], r[2]]); }
        else if (mm > 0.5) { const t = px(matte, x, y)[1]; T = [t, t, t]; }
        const pm = unmixPremul(P, a, T, num(u, 'uEdgeClean'));
        let F: Vec3 = a > K_EPS ? [pm[0] / a, pm[1] / a, pm[2] / a] : P;
        if (num(u, 'uFExt') > 0.5) {
          const fs = px(fsum, x, y);
          if (fs[3] > K_MINW) {
            const k = num(u, 'uEdgeClean') * (1 - ss(0.05, 0.35, a));
            F = [mix(F[0], fs[0] / fs[3], k), mix(F[1], fs[1] / fs[3], k), mix(F[2], fs[2] / fs[3], k)];
          }
        }
        if (num(u, 'uDespillOn') > 0.5) F = despillPixel(F, despillU(u));
        return write(u, F, outA);
      });
    }
    case 'despillFx':
      return perPixel(w, h, (x, y) => {
        const raw = px(src, x, y);
        if (num(u, 'uMode') > 1.5) return raw;
        const s = readStraight(u, raw);
        return write(u, despillPixel(s.rgb, despillU(u)), s.a);
      });
    case 'refineApply': {
      const matte = tex[ps.inputs.matte!]!;
      const ext = tex[ps.inputs.ext!]!;
      return perPixel(w, h, (x, y) => {
        const raw = px(src, x, y);
        const s = readStraight(u, raw);
        const m = px(matte, x, y)[0];
        if (num(u, 'uMode') > 1.5) return raw;
        if (num(u, 'uMode') > 0.5) return [m, m, m, 1];
        let F = s.rgb;
        if (num(u, 'uExtend') > 0.5) {
          const e = px(ext, x, y);
          if (e[3] > K_EPS) {
            const Fe = toWork(u, [e[0] / e[3], e[1] / e[3], e[2] / e[3]]);
            const k = ss(0.02, 0.2, s.a);
            F = [mix(Fe[0], F[0], k), mix(Fe[1], F[1], k), mix(Fe[2], F[2], k)];
          }
        }
        return write(u, F, m);
      });
    }
  }
}

const despillU = (u: U): DespillU => ({
  axis: vec3(u, 'uAxis'), cuk: num(u, 'uDCuk'), amount: num(u, 'uDAmount'), range: num(u, 'uDRange'),
  bias: num(u, 'uDBias'), restore: num(u, 'uDRestore'),
});

/** Выполнить план. inputs: 'src' (+ 'ref'). Возвращает текстуру 'out'. Промежуточные результаты — в `keep`, если передан. */
export function runPlanCpu(plan: PassDesc[], inputs: Tex, keep?: Tex): Img {
  const tex: Tex = { ...inputs };
  for (const ps of plan) {
    const out = runPass(ps, tex);
    tex[ps.output] = out;
    if (keep) keep[ps.output] = out;
  }
  return tex.out!;
}
export { encodedToOklab };
