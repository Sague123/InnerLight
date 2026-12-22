/**
 * Эталонная CPU-реализация проходов (float64 арифметика, хранение float32 — как цель RGBA32F). Написана независимо от GLSL:
 * те же формулы, но на целочисленных индексах, явной билинейной выборке и встроенных Math.sin/cos/exp (в GLSL — свои полиномы).
 * Тесты сравнивают с GLSL попиксельно.
 *
 * Внутри все текстуры хранятся «снизу вверх» (строка 0 — нижняя, как в GL); ввод/вывод переворачиваются на границе `runPlanCpu`.
 */
import type { Img } from './image.js';
import type { PassDesc, Uniform } from './plan.js';

export interface Tex { w: number; h: number; data: Float32Array }
type V4 = [number, number, number, number];

export const flipRows = (a: Img | Tex): Tex => { const o = new Float32Array(a.data.length); const rs = a.w * 4; for (let y = 0; y < a.h; y++) o.set(a.data.subarray((a.h - 1 - y) * rs, (a.h - y) * rs), y * rs); return { w: a.w, h: a.h, data: o }; };
export const toTex = (img: Img): Tex => flipRows(img);

const num = (u: Record<string, Uniform>, k: string): number => u[k] as number;
const vec = (u: Record<string, Uniform>, k: string): number[] => u[k] as number[];
const mod = (x: number, m: number): number => x - m * Math.floor(x / m);
const clamp = (x: number, a: number, b: number): number => Math.min(Math.max(x, a), b);
const ss = (e0: number, e1: number, x: number): number => { const t = clamp((x - e0) / Math.max(e1 - e0, 1e-6), 0, 1); return t * t * (3 - 2 * t); };

/** Индекс тексела: wrap (плитка) — по модулю, иначе зажим к краю. */
const idx = (i: number, n: number, wrap: boolean): number => (wrap ? mod(i, n) : clamp(i, 0, n - 1));
/** Билинейная выборка по целым индексам; cx, cy — в текселях (центры — полуцелые). */
export function bilinear(t: Tex, cx: number, cy: number, wrap = false): V4 {
  const x = cx - 0.5, y = cy - 0.5, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const at = (ix: number, iy: number): V4 => { const o = (idx(iy, t.h, wrap) * t.w + idx(ix, t.w, wrap)) * 4; return [t.data[o]!, t.data[o + 1]!, t.data[o + 2]!, t.data[o + 3]!]; };
  const a = at(x0, y0), b = at(x0 + 1, y0), c = at(x0, y0 + 1), d = at(x0 + 1, y0 + 1);
  return [0, 1, 2, 3].map((i) => (a[i]! * (1 - fx) + b[i]! * fx) * (1 - fy) + (c[i]! * (1 - fx) + d[i]! * fx) * fy) as V4;
}

/* ───────────── шум: перестановка mod 289, 3D градиентный шум с двумя независимыми полями ───────────── */
const perm = (x: number): number => { const m = mod(Math.round(x), 289); return ((34 * m + 1) * m) % 289; };
/** Хэш клетки решётки → два градиента (по три компоненты в [−1, 1]). */
function gradients(ix: number, iy: number, iz: number, seed: number[]): [number[], number[]] {
  const h = perm(perm(perm(ix + seed[0]!) + iy + 7 * seed[1]!) + iz);
  const g = (k: number[]) => k.map((a) => perm(h + a) / 144 - 1);
  return [g([31, 97, 211]), g([53, 139, 251])];
}
const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);
/** (nx, ny) — два независимых поля градиентного шума в точке p. */
export function noise2(p: [number, number, number], seed: number[]): [number, number] {
  const i = p.map(Math.floor) as [number, number, number], f = p.map((v, k) => v - i[k]!);
  const u = f.map(fade);
  const corner = (dx: number, dy: number, dz: number): [number, number] => {
    const [g1, g2] = gradients(i[0] + dx, i[1] + dy, i[2] + dz, seed);
    const d = [f[0]! - dx, f[1]! - dy, f[2]! - dz];
    return [g1[0]! * d[0]! + g1[1]! * d[1]! + g1[2]! * d[2]!, g2[0]! * d[0]! + g2[1]! * d[1]! + g2[2]! * d[2]!];
  };
  const lerp = (a: [number, number], b: [number, number], t: number): [number, number] => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const x00 = lerp(corner(0, 0, 0), corner(1, 0, 0), u[0]!), x10 = lerp(corner(0, 1, 0), corner(1, 1, 0), u[0]!);
  const x01 = lerp(corner(0, 0, 1), corner(1, 0, 1), u[0]!), x11 = lerp(corner(0, 1, 1), corner(1, 1, 1), u[0]!);
  return lerp(lerp(x00, x10, u[1]!), lerp(x01, x11, u[1]!), u[2]!);
}

/** Фрактальный шум (две оси): нормировка по СКО (корень из суммы квадратов весов октав). Возвращает значения до умножения на uNorm·amp. */
export function turbulence(p: [number, number, number], cx: number, rough: number, seed: number[]): [number, number] {
  let sx = 0, sy = 0, ws = 0, amp = 1, fr = 1;
  for (let o = 0; o < 8; o++) {
    const w = clamp(cx - o, 0, 1) * amp;
    if (w <= 0) break;
    const n = noise2([p[0] * fr + 37.1 * o, p[1] * fr + 19.7 * o, p[2] * fr + 7.3 * o], seed);
    sx += w * n[0]; sy += w * n[1]; ws += w * w; amp *= rough; fr *= 2;
  }
  const k = Math.max(Math.sqrt(ws), 1e-6);
  return [sx / k, sy / k];
}

/** Положение источника для подвыборки q (текселях). Формулы те же, что в glsl.ts, записаны независимо. */
export function srcPosition(ps: PassDesc, tex: Record<string, Tex>, qx: number, qy: number): { p: [number, number] } {
  const u = ps.uniforms, [w, h] = ps.size;
  switch (ps.shader) {
    case 'dTurb': {
      const amp = vec(u, 'uAmp'), off = vec(u, 'uOff'), size = num(u, 'uSize'), seed = vec(u, 'uSeed');
      const n = turbulence([(qx + off[0]!) / size, (qy + off[1]!) / size, num(u, 'uZ')], num(u, 'uCx'), num(u, 'uRough'), seed);
      return { p: [qx - n[0] * num(u, 'uNorm') * amp[0]!, qy - n[1] * num(u, 'uNorm') * amp[1]!] };
    }
    case 'dWave': {
      const dir = vec(u, 'uDir'), org = vec(u, 'uOrigin'), lam = num(u, 'uLam');
      const x0 = ((qx - org[0]!) * dir[0]! + (qy - org[1]!) * dir[1]!) / lam + num(u, 'uPh'), x = x0 - Math.floor(x0);
      const wv = num(u, 'uShape') > 0.5 ? 1 - 4 * Math.abs(mod(x + 0.25, 1) - 0.5) : Math.sin(2 * Math.PI * x);
      const ax = num(u, 'uLong') > 0.5 ? [dir[0]!, dir[1]!] : [-dir[1]!, dir[0]!];
      return { p: [qx - num(u, 'uAmp') * wv * ax[0]!, qy - num(u, 'uAmp') * wv * ax[1]!] };
    }
    case 'dRipple': {
      const c = vec(u, 'uC'), dx = qx - c[0]!, dy = qy - c[1]!, r = Math.hypot(dx, dy), uu = num(u, 'uR') - r, lam = num(u, 'uLam');
      if (uu <= 0) return { p: [qx, qy] };
      const xx = uu / lam, s = Math.sin(2 * Math.PI * (xx - Math.floor(xx)));
      const k = num(u, 'uAmp') * ss(0, num(u, 'uW'), uu) * Math.exp(-num(u, 'uDec') * uu) * ss(0, 0.5 * lam, r) * s;
      return { p: [qx - (k * dx) / Math.max(r, 1e-3), qy - (k * dy) / Math.max(r, 1e-3)] };
    }
    case 'dBulge': {
      const c = vec(u, 'uC'), dx = qx - c[0]!, dy = qy - c[1]!, r = Math.hypot(dx, dy), R = num(u, 'uR');
      if (r >= R) return { p: [qx, qy] };
      const t = 1 - r / R, m = 1 - num(u, 'uS') * t * t;
      return { p: [c[0]! + dx * m, c[1]! + dy * m] };
    }
    case 'dTwirl': {
      const c = vec(u, 'uC'), dx = qx - c[0]!, dy = qy - c[1]!, r = Math.hypot(dx, dy), R = num(u, 'uR');
      if (r >= R) return { p: [qx, qy] };
      const t = 1 - r / R, th = num(u, 'uAng') * t * t, ct = Math.cos(th), st = Math.sin(th);
      return { p: [c[0]! + ct * dx + st * dy, c[1]! + -st * dx + ct * dy] };
    }
    case 'dMap': {
      const map = tex[ps.inputs.map!]!, mr = vec(u, 'uMapRes'), fit = num(u, 'uFit'), mid = num(u, 'uMid'), amp = vec(u, 'uAmp');
      let mx = qx, my = qy, cov = 1;
      if (fit < 0.5) { mx = (qx / w) * mr[0]!; my = (qy / h) * mr[1]!; }
      else if (fit < 1.5) {
        mx = qx - (w - mr[0]!) * 0.5; my = qy - (h - mr[1]!) * 0.5;
        cov = clamp(mx + 0.5, 0, 1) * clamp(mr[0]! + 0.5 - mx, 0, 1) * clamp(my + 0.5, 0, 1) * clamp(mr[1]! + 0.5 - my, 0, 1);
      }
      const m = bilinear(map, mx, my, fit > 1.5);
      const chan = (code: number): number => {
        const a = m[3];
        switch (code) {
          case 0: return m[0] + mid * (1 - a);
          case 1: return m[1] + mid * (1 - a);
          case 2: return m[2] + mid * (1 - a);
          case 3: return a;
          case 4: return 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2] + mid * (1 - a);
          default: return mid;
        }
      };
      const vx = mid + cov * (clamp(chan(num(u, 'uChX')), 0, 1) - mid), vy = mid + cov * (clamp(chan(num(u, 'uChY')), 0, 1) - mid);
      return { p: [qx - 2 * (vx - mid) * amp[0]!, qy - 2 * (vy - mid) * amp[1]!] };
    }
  }
}

/** Один пиксель прохода (x, y — индексы цели снизу вверх). */
export function distortPixel(ps: PassDesc, tex: Record<string, Tex>, x: number, y: number): V4 {
  const u = ps.uniforms, [w, h] = ps.size, edge = num(u, 'uEdge'), aa = num(u, 'uAA'), src = tex[ps.inputs.tex!]!;
  const acc: V4 = [0, 0, 0, 0];
  let cnt = 0;
  for (let j = 0; j < aa; j++) for (let i = 0; i < aa; i++) {
    const ox = (i + 0.5) / aa - 0.5, oy = (j + 0.5) / aa - 0.5;
    let { p: [px, py] } = srcPosition(ps, tex, x + 0.5 + ox, y + 0.5 + oy);
    let cv = 1;
    if (edge > 1.5 && edge < 2.5) cv = clamp(px + 0.5, 0, 1) * clamp(w + 0.5 - px, 0, 1) * clamp(py + 0.5, 0, 1) * clamp(h + 0.5 - py, 0, 1);
    if (edge > 0.5 && edge < 1.5) { px = w - Math.abs(mod(px, 2 * w) - w); py = h - Math.abs(mod(py, 2 * h) - h); }
    if (edge > 2.5) { px = mod(px, w); py = mod(py, h); }
    const t = bilinear(src, px, py, edge > 2.5);
    for (let k = 0; k < 4; k++) acc[k]! += cv * t[k]!;
    cnt++;
  }
  return acc.map((v) => v / cnt) as V4;
}

function runPass(ps: PassDesc, tex: Record<string, Tex>): Tex {
  const [w, h] = ps.size, data = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(distortPixel(ps, tex, x, y), (y * w + x) * 4);
  return { w, h, data };
}

/** Выполнить план. inputs: id → изображение (строка 0 — верхняя). Возвращает 'out'; keep — копии промежуточных. */
export function runPlanCpu(plan: PassDesc[], inputs: Record<string, Img>, keep?: Record<string, Img>): Img {
  const tex: Record<string, Tex> = {};
  for (const [k, v] of Object.entries(inputs)) tex[k] = flipRows(v);
  for (const ps of plan) {
    tex[ps.output] = runPass(ps, tex);
    if (keep) keep[ps.output] = flipRows(tex[ps.output]!);
  }
  return flipRows(tex.out!);
}
