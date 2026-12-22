/**
 * Эталонная CPU-реализация проходов (float64 арифметика, хранение float32 — как цель RGBA32F). Написана независимо от GLSL:
 * те же формулы, но на целочисленных индексах и явной билинейной выборке. Тесты сравнивают с GLSL попиксельно.
 *
 * Внутри все текстуры хранятся «снизу вверх» (строка 0 — нижняя, как в GL): фаза сжатия ×2 на нечётных размерах зависит
 * от начала координат, поэтому ввод/вывод переворачиваются на границе `runPlanCpu`.
 */
import type { Img } from './image.js';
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

const num = (u: Record<string, Uniform>, k: string): number => u[k] as number;
const vec = (u: Record<string, Uniform>, k: string): number[] => u[k] as number[];

function perPixel(w: number, h: number, f: (x: number, y: number, u: number, v: number) => number[]): Tex {
  const data = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(f(x, y, (x + 0.5) / w, (y + 0.5) / h), (y * w + x) * 4);
  return { w, h, data };
}

const smoothstep = (e0: number, e1: number, x: number): number => { const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1); return t * t * (3 - 2 * t); };
/** Вес профиля окна (дубль shutter.profileWeight — намеренно независимая запись, как GLSL). */
function profileW(profile: number, s: number): number { const u = 2 * s - 1; return profile < 0.5 ? 1 : profile < 1.5 ? 1 - Math.abs(u) : Math.exp(-4.5 * u * u); }
/** Бокс-покрытие: билинейная выборка с нулевым дополнением за границей. */
const cov = (x: number, W: number): number => Math.min(Math.max(x + 0.5, 0), 1) * Math.min(Math.max(W + 0.5 - x, 0), 1);
const fold = (x: number, W: number): number => W - Math.abs((((x % (2 * W)) + 2 * W) % (2 * W)) - W);

/** Один пиксель прохода пути поз (x, y — индексы цели снизу вверх): формулы те же, что в glsl.ts (mWarp), записаны независимо. */
export function warpPixel(ps: PassDesc, src: Tex, x: number, y: number): number[] {
  const u = ps.uniforms, [w, h] = ps.size;
  const A = vec(u, 'uA'), C = vec(u, 'uC'), B = vec(u, 'uB'), pv = vec(u, 'uPivot');
  const N = num(u, 'uN'), prof = num(u, 'uProfile'), jitOn = num(u, 'uJit') > 0.5, edge = num(u, 'uEdge'), inner = num(u, 'uInner');
  const qx = x + 0.5, qy = y + 0.5;
  const k = inner > 0 ? smoothstep(0, inner, Math.hypot(qx - pv[0]!, qy - pv[1]!)) : 1;
  const jit = jitOn && N > 1.5 ? ((x * 387 + y * 601) % 1024) / 1024 : 0.5;
  const acc = [0, 0, 0, 0];
  let ws = 0;
  for (let i = 0; i < N; i++) {
    const s = (i + jit) / N;
    const a = (1 - s) * (1 - 2 * s), c = 4 * s * (1 - s), b = s * (2 * s - 1);
    const Q = [0, 1, 2, 3].map((j) => A[j]! * a + C[j]! * c + B[j]! * b);
    const P = [k * Q[0]!, k * Q[1]!, k * Q[2]!, 1 + k * (Q[3]! - 1)];
    const S = P[3]!, ct = Math.cos(P[2]!), st = Math.sin(P[2]!);
    const ux = qx - pv[0]! - P[0]!, uy = qy - pv[1]! - P[1]!;
    let px = pv[0]! + (ct * ux + st * uy) / S, py = pv[1]! + (-st * ux + ct * uy) / S;
    const wt = profileW(prof, s);
    let cv = 1;
    if (edge > 1.5) cv = cov(px, w) * cov(py, h);
    if (edge > 0.5 && edge < 1.5) { px = fold(px, w); py = fold(py, h); }
    const t = bilinear(src, px, py);
    for (let j = 0; j < 4; j++) acc[j]! += wt * cv * t[j]!;
    ws += wt;
  }
  return acc.map((v) => v / ws);
}
const runWarp = (ps: PassDesc, src: Tex): Tex => perPixel(ps.size[0], ps.size[1], (x, y) => warpPixel(ps, src, x, y));

function runPass(ps: PassDesc, tex: Record<string, Tex>): Tex {
  const src = tex[ps.inputs.tex!]!;
  const [w, h] = ps.size;
  switch (ps.shader) {
    case 'mWarp': case 'mWarpHw': return runWarp(ps, src);
    case 'mAccFirst': { const wt = num(ps.uniforms, 'uW'); return perPixel(w, h, (x, y) => fetchTexel(src, x, y).map((v) => v * wt)); }
    case 'mAcc': {
      const wt = num(ps.uniforms, 'uW'), acc = tex[ps.inputs.acc!]!;
      return perPixel(w, h, (x, y) => { const a = fetchTexel(src, x, y), b = fetchTexel(acc, x, y); return [0, 1, 2, 3].map((i) => a[i]! * wt + b[i]!); });
    }
  }
}

export { perPixel, flipRows };
export const toTex = (img: Img): Tex => flipRows(img);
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
