/**
 * Эталонная CPU-реализация проходов (float64 арифметика, хранение float32 — как цель RGBA32F). Написана независимо от GLSL:
 * те же формулы, но на целочисленных индексах и явной билинейной выборке. Тесты сравнивают с GLSL попиксельно.
 *
 * Внутри все текстуры хранятся «снизу вверх» (строка 0 — нижняя, как в GL): фаза сжатия ×2 на нечётных размерах зависит
 * от начала координат, поэтому ввод/вывод переворачиваются на границе `runPlanCpu`.
 */
import type { Img } from './image.js';
import { LUMA709 } from './color.js';
import type { PassDesc, Uniform } from './plan.js';

interface Tex { w: number; h: number; data: Float32Array }
type Vec3 = [number, number, number];

const flipRows = (a: Img | Tex): Tex => { const o = new Float32Array(a.data.length); const rs = a.w * 4; for (let y = 0; y < a.h; y++) o.set(a.data.subarray((a.h - 1 - y) * rs, (a.h - y) * rs), y * rs); return { w: a.w, h: a.h, data: o }; };

const clampI = (v: number, n: number): number => (v < 0 ? 0 : v >= n ? n - 1 : v);
/** Выборка по целым индексам тексела с зажимом к краю (CLAMP_TO_EDGE). */
export function fetchTexel(t: Tex, ix: number, iy: number): [number, number, number, number] {
  const o = (clampI(iy, t.h) * t.w + clampI(ix, t.w)) * 4;
  return [t.data[o]!, t.data[o + 1]!, t.data[o + 2]!, t.data[o + 3]!];
}
/** Билинейная выборка; cx, cy — в текселях (центры тексела — в полуцелых), как uv·размер. */
export function bilinear(t: Tex, cx: number, cy: number): [number, number, number, number] {
  const x = cx - 0.5, y = cy - 0.5;
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const a = fetchTexel(t, x0, y0), b = fetchTexel(t, x0 + 1, y0), c = fetchTexel(t, x0, y0 + 1), d = fetchTexel(t, x0 + 1, y0 + 1);
  return [0, 1, 2, 3].map((i) => (a[i]! * (1 - fx) + b[i]! * fx) * (1 - fy) + (c[i]! * (1 - fx) + d[i]! * fx) * fy) as [number, number, number, number];
}
const sampleUv = (t: Tex, u: number, v: number) => bilinear(t, u * t.w, v * t.h);

const num = (u: Record<string, Uniform>, k: string): number => u[k] as number;
const vec = (u: Record<string, Uniform>, k: string): number[] => u[k] as number[];

const maxC = (c: number[]): number => Math.max(c[0]!, c[1]!, c[2]!);
export function bright(c: number[], thr: number, knee: number): Vec3 {
  const b = maxC(c);
  let rq = Math.min(Math.max(b - thr + knee, 0), 2 * knee);
  rq = (rq * rq) / (4 * knee + 1e-5);
  const w = Math.max(rq, b - thr) / Math.max(b, 1e-5);
  return [c[0]! * w, c[1]! * w, c[2]! * w];
}
function tent(t: Tex, u: number, v: number, inv: number[]): Vec3 {
  const ox = 0.5 * inv[0]!, oy = 0.5 * inv[1]!;
  const s = [[ox, oy], [-ox, oy], [ox, -oy], [-ox, -oy]].map(([dx, dy]) => sampleUv(t, u + dx!, v + dy!));
  return [0, 1, 2].map((i) => 0.25 * (s[0]![i]! + s[1]![i]! + s[2]![i]! + s[3]![i]!)) as Vec3;
}

function perPixel(w: number, h: number, f: (x: number, y: number, u: number, v: number) => number[]): Tex {
  const data = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(f(x, y, (x + 0.5) / w, (y + 0.5) / h), (y * w + x) * 4);
  return { w, h, data };
}

function runPass(ps: PassDesc, tex: Record<string, Tex>): Tex {
  const u = ps.uniforms;
  const [w, h] = ps.size;
  const src = tex[ps.inputs.tex!]!;
  switch (ps.shader) {
    case 'gPrefilter': {
      const thr = num(u, 'uThr'), knee = num(u, 'uKnee');
      return perPixel(w, h, (x, y) => {
        const acc = [0, 0, 0];
        for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
          const wx = i === 0 || i === 3 ? 1 : 3, wy = j === 0 || j === 3 ? 1 : 3;
          const px = fetchTexel(src, 2 * x + i - 1, 2 * y + j - 1);
          const b = bright(px, thr, knee);
          for (let c = 0; c < 3; c++) acc[c]! += b[c]! * wx * wy;
        }
        return [acc[0]! / 64, acc[1]! / 64, acc[2]! / 64, 1];
      });
    }
    case 'gDown':
      return perPixel(w, h, (x, y) => {
        const cx = 2 * x + 1, cy = 2 * y + 1;
        const s = (dx: number, dy: number) => bilinear(src, cx + dx, cy + dy);
        const wts: [number, number, number][] = [[0, 0, 0.125], [-2, 2, 0.03125], [2, 2, 0.03125], [-2, -2, 0.03125], [2, -2, 0.03125], [0, 2, 0.0625], [-2, 0, 0.0625], [2, 0, 0.0625], [0, -2, 0.0625], [-1, 1, 0.125], [1, 1, 0.125], [-1, -1, 0.125], [1, -1, 0.125]];
        const acc = [0, 0, 0];
        for (const [dx, dy, wt] of wts) { const p = s(dx, dy); for (let c = 0; c < 3; c++) acc[c]! += p[c]! * wt; }
        return [acc[0]!, acc[1]!, acc[2]!, 1];
      });
    case 'gUp': {
      const acc = tex[ps.inputs.acc!]!, C = vec(u, 'uC'), W = vec(u, 'uAccW'), inv = vec(u, 'uAccInv');
      return perPixel(w, h, (x, y, uu, vv) => {
        const L = fetchTexel(src, x, y), t = tent(acc, uu, vv, inv);
        return [C[0]! * L[0]! + W[0]! * t[0], C[1]! * L[1]! + W[1]! * t[1], C[2]! * L[2]! + W[2]! * t[2], 1];
      });
    }
    case 'gComposite': {
      const acc = tex[ps.inputs.acc!]!, inv = vec(u, 'uAccInv');
      const core = vec(u, 'uCoreW'), M = [vec(u, 'uM0'), vec(u, 'uM1'), vec(u, 'uM2')];
      const thr = num(u, 'uThr'), knee = num(u, 'uKnee'), mode = num(u, 'uMode'), am = num(u, 'uAlphaMode'), only = num(u, 'uGlowOnly');
      return perPixel(w, h, (x, y, uu, vv) => {
        const s = fetchTexel(src, x, y);
        const t = tent(acc, uu, vv, inv), T = bright(s, thr, knee);
        const gp = [t[0] + core[0]! * T[0], t[1] + core[1]! * T[1], t[2] + core[2]! * T[2]];
        const g = M.map((r) => Math.max(r[0]! * gp[0]! + r[1]! * gp[1]! + r[2]! * gp[2]!, 0));
        let r: number[];
        if (mode < 0.5) r = [s[0]! + g[0]!, s[1]! + g[1]!, s[2]! + g[2]!];
        else if (mode < 1.5) r = [0, 1, 2].map((i) => s[i]! + g[i]! * (1 - Math.min(Math.max(s[i]!, 0), 1)));
        else r = [0, 1, 2].map((i) => Math.max(s[i]!, g[i]!));
        const cov = Math.min(Math.max(maxC(g), 0), 1);
        let a = am > 0.5 ? s[3]! + (1 - s[3]!) * cov : s[3]!;
        if (only > 0.5) { r = g; a = am > 0.5 ? cov : 0; }
        return [r[0]!, r[1]!, r[2]!, a];
      });
    }
    case 'gOldBright': {
      const thr = num(u, 'uThr'), tint = vec(u, 'uTint');
      const ol = (c: number[]) => LUMA709[0] * c[0]! + LUMA709[1] * c[1]! + LUMA709[2] * c[2]!;
      return perPixel(w, h, (_x, _y, uu, vv) => {
        const c = sampleUv(src, uu, vv);
        const t = Math.min(Math.max((ol(c) - thr) / 0.25, 0), 1), k = t * t * (3 - 2 * t);
        return [c[0] * k * tint[0]!, c[1] * k * tint[1]!, c[2] * k * tint[2]!, ol([c[0] * k, c[1] * k, c[2] * k])];
      });
    }
    case 'gOldBlur': {
      const dir = vec(u, 'uDir'), r = num(u, 'uRadius');
      return perPixel(w, h, (_x, _y, uu, vv) => {
        const acc = [0, 0, 0, 0]; let ws = 0;
        for (let i = -8; i <= 8; i++) {
          const f = i / 8, wt = Math.exp(-f * f * 2), p = sampleUv(src, uu + (dir[0]! * f * r) / w, vv + (dir[1]! * f * r) / h);
          for (let c = 0; c < 4; c++) acc[c]! += p[c]! * wt;
          ws += wt;
        }
        return acc.map((x) => x / ws);
      });
    }
    case 'gOldMix': {
      const glow = tex[ps.inputs.glow!]!, I = num(u, 'uIntensity'), mode = num(u, 'uMode');
      return perPixel(w, h, (x, y, uu, vv) => {
        const s = fetchTexel(src, x, y), gg = sampleUv(glow, uu, vv), g = [gg[0] * I, gg[1] * I, gg[2] * I];
        const c = [0, 1, 2].map((i) => (mode < 0.5 ? s[i]! + g[i]! : mode < 1.5 ? s[i]! + g[i]! - s[i]! * Math.min(Math.max(g[i]!, 0), 1) : Math.max(s[i]!, g[i]!)));
        return [c[0]!, c[1]!, c[2]!, s[3]!];
      });
    }
    case 'gBlur3': {
      const off = vec(u, 'uOff'), a = num(u, 'uA');
      return perPixel(w, h, (_x, _y, uu, vv) => {
        const c = sampleUv(src, uu, vv), pl = sampleUv(src, uu + off[0]!, vv + off[1]!), mi = sampleUv(src, uu - off[0]!, vv - off[1]!);
        return [0, 1, 2].map((i) => (1 - 2 * a) * c[i]! + a * (pl[i]! + mi[i]!)).concat([1]);
      });
    }
    case 'gStreak':
    case 'gStreakSum': {
      const off = vec(u, 'uOff'), wb = num(u, 'uWb'), g = num(u, 'uG'), base = tex[ps.inputs.base!]!, acc = ps.shader === 'gStreakSum' ? tex[ps.inputs.acc!]! : null;
      return perPixel(w, h, (_x, _y, uu, vv) => {
        const c = sampleUv(src, uu, vv), pl = sampleUv(src, uu + off[0]!, vv + off[1]!), mi = sampleUv(src, uu - off[0]!, vv - off[1]!), bb = sampleUv(base, uu, vv);
        const ac = acc ? sampleUv(acc, uu, vv) : [0, 0, 0, 0];
        return [0, 1, 2].map((i) => ac[i]! + wb * bb[i]! + g * (0.5 * c[i]! + 0.25 * (pl[i]! + mi[i]!))).concat([1]);
      });
    }
    case 'gSweep': {
      const dir = vec(u, 'uDir'), col = vec(u, 'uColor'), S = num(u, 'uS'), half = num(u, 'uHalf'), soft = num(u, 'uSoft'), mode = num(u, 'uMode'), mask = num(u, 'uMask'), sc = num(u, 'uScale');
      const ss = (e0: number, e1: number, x: number) => { const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1); return t * t * (3 - 2 * t); };
      return perPixel(w, h, (x, y) => {
        const s = fetchTexel(src, x, y);
        const t = (((x + 0.5 - 0.5 * w) / sc) * dir[0]! + ((y + 0.5 - 0.5 * h) / sc) * dir[1]!) - S;
        const inner = Math.min(half * (1 - soft), half - 1e-3), band = 1 - ss(inner, half, Math.abs(t)), k = band * (mask > 0.5 ? s[3]! : 1);
        const add = [col[0]! * k, col[1]! * k, col[2]! * k];
        if (mode < 0.5) return [s[0]! + add[0]!, s[1]! + add[1]!, s[2]! + add[2]!, s[3]!];
        const rh = Math.max(half * soft, 0.5 / sc), v = 1 - ss(-rh, rh, t);
        return [s[0]! * v + add[0]!, s[1]! * v + add[1]!, s[2]! * v + add[2]!, s[3]! * v];
      });
    }
    case 'gFlash': {
      const C = vec(u, 'uColor'), T = vec(u, 'uTarget'), I = num(u, 'uI'), mode = num(u, 'uMode'), mask = num(u, 'uMask');
      return perPixel(w, h, (x, y) => {
        const s = fetchTexel(src, x, y), m = mask > 0.5 ? s[3]! : 1;
        const cl = (v: number) => Math.min(Math.max(v, 0), 1), k = cl(I) * m;
        const r = [0, 1, 2].map((i) => (mode < 0.5 ? s[i]! + C[i]! * m : mode < 1.5 ? s[i]! + C[i]! * m * (1 - cl(s[i]!)) : s[i]! + (T[i]! - s[i]!) * k));
        return [r[0]!, r[1]!, r[2]!, s[3]!];
      });
    }
    default:
      return runExtra(ps, tex);
  }
}

/** Проходы других эффектов регистрируются сюда (cpu-extra.ts), чтобы этот файл не разрастался. */
export const EXTRA_CPU: Record<string, (ps: PassDesc, tex: Record<string, Tex>) => Tex> = {};
function runExtra(ps: PassDesc, tex: Record<string, Tex>): Tex {
  const f = EXTRA_CPU[ps.shader];
  if (!f) throw new Error(`нет CPU-реализации прохода ${ps.shader}`);
  return f(ps, tex);
}
export { perPixel, sampleUv, LUMA709 };
export type { Tex };

/**
 * Выполнить план. inputs: id → изображение (строка 0 — верхняя, как везде в прототипе). Возвращает 'out'; keep — id → копия
 * промежуточных текстур (в их собственных размерах).
 */
export function runPlanCpu(plan: PassDesc[], inputs: Record<string, Img>, keep?: Record<string, Img>): Img {
  const tex: Record<string, Tex> = {};
  for (const [k, v] of Object.entries(inputs)) tex[k] = flipRows(v);
  for (const ps of plan) {
    tex[ps.output] = runPass(ps, tex);
    if (keep) keep[ps.output] = flipRows(tex[ps.output]!);
  }
  return flipRows(tex.out!);
}
