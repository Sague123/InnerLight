/**
 * Временная часть Shake и Zoom Punch: чистые функции «параметры + время → поза». Ни Math.random, ни Date.now, ни чтения часов:
 * вся зависимость от времени — аргумент `time` (секунды), поэтому кадр = функция от t и не зависит от FPS и порядка рендера.
 * Поза → uniform-ы шейдера `mWarp` (plan.ts). Единицы позы: смещение — px@1080 (вправо / вверх, как vUv), угол — градусы
 * ПРОТИВ часовой, масштаб — натуральный логарифм (lnS), чтобы поза интерполировалась линейно и без перекосов.
 */
import { normalizeParams, type ParamValues } from './params.js';

export interface Pose { tx: number; ty: number; rot: number; lnS: number }
export const IDENTITY: Pose = { tx: 0, ty: 0, rot: 0, lnS: 0 };

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const smooth = (x: number): number => { const t = Math.min(Math.max(x, 0), 1); return t * t * (3 - 2 * t); };

/** Целочисленный хэш → [−1, 1]. Math.imul — результат одинаков на любой платформе и в любом порядке вызовов. */
export function hash1(i: number, seed: number, ch: number): number {
  let h = Math.imul(i | 0, 0x27d4eb2d) ^ Math.imul(seed | 0, 0x165667b1) ^ Math.imul(ch | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return ((h >>> 0) / 4294967295) * 2 - 1;
}
const fade = (x: number): number => x * x * x * (x * (x * 6 - 15) + 10);

/** Гладкий шум значений (квинтическое сглаживание: непрерывны значение, скорость и ускорение), |n| ≤ 1. */
export function noise1(x: number, seed: number, ch: number): number {
  const i = Math.floor(x), f = x - i;
  return lerp(hash1(i, seed, ch), hash1(i + 1, seed, ch), fade(f));
}

/**
 * Октавный шум, |v| ≤ 1: три октавы с весами ρ^k, ρ = 0.6·(1 − плавность). Плавность 1 → ρ = 0, остаётся одна октава.
 * Каждая октава сдвинута по времени и по сиду, чтобы не совпадали узлы.
 */
export function fbm(x: number, seed: number, ch: number, smoothness: number): number {
  const rho = 0.6 * (1 - Math.min(Math.max(smoothness, 0), 1));
  let sum = 0, norm = 0;
  for (let k = 0; k < 3; k++) {
    const a = Math.pow(rho, k);
    if (a === 0) continue;
    sum += a * noise1(x * Math.pow(2, k) + k * 31.7, seed + k * 7919, ch);
    norm += a;
  }
  return sum / norm;
}

/** Огибающая удара: до удара 0; атака — S-кривая; потом e^(−(age−attack)/decay). attack = 0: в кадре события сразу 1. */
export function impactEnvelope(age: number, attack: number, decay: number): number {
  if (age < 0) return 0;
  if (attack > 0 && age < attack) return smooth(age / attack);
  return Math.exp(-(age - attack) / Math.max(decay, 1e-6));
}

/** Коэффициент демпфирования пружины по овершуту o (доля проскока): ζ = −ln o / √(π² + ln² o); o ≈ 0 → критическое (ζ = 1). */
export function dampingForOvershoot(o: number): number {
  if (!(o > 1e-3)) return 1;
  const l = Math.log(Math.min(o, 0.95));
  return Math.min(1, -l / Math.sqrt(Math.PI * Math.PI + l * l));
}

/**
 * Кривая «удара» p(age) ∈ [−o, 1]: 0 до удара, S-образный подъём к 1 за `attack`, затем пружина с единичным начальным
 * смещением и нулевой скоростью (C¹ в точке пика). Постоянная времени огибающей — `decay`; первый проскок за ноль ровно −o.
 */
export function punchCurve(age: number, attack: number, decay: number, overshoot: number): number {
  if (age < 0) return 0;
  if (attack > 0 && age < attack) return smooth(age / attack);
  if (attack === 0 && age === 0) return 1;
  const tau = age - attack, sig = 1 / Math.max(decay, 1e-6), z = dampingForOvershoot(overshoot);
  if (z >= 1) return (1 + sig * tau) * Math.exp(-sig * tau);
  const wd = (sig / z) * Math.sqrt(1 - z * z);
  return Math.exp(-sig * tau) * (Math.cos(wd * tau) + (sig / wd) * Math.sin(wd * tau));
}
/** Минимум кривой (глубина первого проскока): −o при ζ < 1, иначе 0. */
export const punchMin = (overshoot: number): number => (dampingForOvershoot(overshoot) < 1 ? -Math.min(overshoot, 0.95) : 0);

export const axisWeights = (balance: number): [number, number] => [Math.min(1, 1 - balance), Math.min(1, 1 + balance)];

/** Поза Shake в момент `time` (для continuous — координата шума, для impact — секунды с удара). Смещение ≤ amount·вес оси, поворот ≤ rotation. */
export function shakePose(input: Partial<ParamValues>, time: number): Pose {
  const p = normalizeParams('shake', input);
  const amount = p.amount as number, rot = p.rotation as number, f = p.frequency as number, sm = p.smoothness as number, seed = p.seed as number;
  const [wx, wy] = axisWeights(p.balance as number);
  const sample = (ch: number): number => {
    if (p.mode === 'impact') {
      const env = impactEnvelope(time, p.attack as number, p.decay as number);
      if (env === 0) return 0;
      const sign = hash1(0, seed, 10 + ch) >= 0 ? 1 : -1;
      return env * (sm * sign * Math.cos(2 * Math.PI * f * time) + (1 - sm) * fbm(time * f, seed, ch, 0.5));
    }
    return fbm(time * f, seed, ch, sm);
  };
  return { tx: amount * wx * sample(0), ty: amount * wy * sample(1), rot: rot * sample(2), lnS: 0 };
}

/** Поза Zoom Punch в момент `time` (секунды с удара) и масштаб 1 + сила·p. */
export function punchPose(input: Partial<ParamValues>, time: number): Pose {
  const p = normalizeParams('zoomPunch', input);
  const k = punchCurve(time, p.attack as number, p.decay as number, p.overshoot as number);
  return { tx: 0, ty: 0, rot: (p.rotation as number) * k, lnS: Math.log(Math.max(1e-3, 1 + (p.strength as number) * k)) };
}

/**
 * Наименьший масштаб S0 ≥ 1 вокруг pivot, при котором кадр W×H закрыт содержимым во всех позах `poses`
 * (проверяются 4 угла кадра; поворот перебирается по сетке между крайними значениями). Поза: out = pivot + s·R(θ)·(p − pivot) + t.
 */
export function coverScale(W: number, H: number, pivot: [number, number], poses: { tx: number; ty: number; theta: number; s: number }[]): number {
  let need = 1;
  for (const ps of poses) {
    const c = Math.cos(ps.theta), sn = Math.sin(ps.theta);
    for (const [cx, cy] of [[0.5, 0.5], [W - 0.5, 0.5], [0.5, H - 0.5], [W - 0.5, H - 0.5]] as const) {   // центры угловых пикселей: прозрачности нет, пока они берутся из [0.5, W−0.5]
      const ux = cx - pivot[0] - ps.tx, uy = cy - pivot[1] - ps.ty;
      const dx = (c * ux + sn * uy) / ps.s, dy = (-sn * ux + c * uy) / ps.s;
      need = Math.max(need, dx > 0 ? dx / (W - 0.5 - pivot[0]) : -dx / (pivot[0] - 0.5), dy > 0 ? dy / (H - 0.5 - pivot[1]) : -dy / (pivot[1] - 0.5));
    }
  }
  return need === 1 ? 1 : need * 1.0005;
}

/** Масштаб overscan для Shake: пиковые смещения (px кадра) и пиковый поворот перебираются целиком. */
export function shakeOverscan(W: number, H: number, ax: number, ay: number, rotDeg: number): number {
  const poses: { tx: number; ty: number; theta: number; s: number }[] = [];
  const steps = 16;
  for (let i = 0; i <= steps; i++) {
    const th = ((rotDeg * Math.PI) / 180) * (2 * i / steps - 1);
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) poses.push({ tx: sx * ax, ty: sy * ay, theta: th, s: 1 });
  }
  return coverScale(W, H, [W / 2, H / 2], poses);
}

/** Масштаб overscan для Zoom Punch: самые «дальние» позы кривой — пик (1) и самый глубокий проскок (punchMin). */
export function punchOverscan(W: number, H: number, pivot: [number, number], strength: number, rotDeg: number, overshoot: number): number {
  const poses: { tx: number; ty: number; theta: number; s: number }[] = [];
  for (const k of [1, 0.5, punchMin(overshoot), punchMin(overshoot) / 2, 0]) poses.push({ tx: 0, ty: 0, theta: (rotDeg * k * Math.PI) / 180, s: Math.max(1e-3, 1 + strength * k) });
  return coverScale(W, H, pivot, poses);
}
