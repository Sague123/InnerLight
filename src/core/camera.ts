/**
 * Поза камеры из рассчитанного слоя-камеры: куда смотрит, где стоит, угол обзора.
 * Толчок вперёд (push) и ручная тряска считаются здесь, детерминированно от времени и сида,
 * чтобы превью, экспорт и замеры Claude видели одну и ту же камеру.
 */
import { noise1, strHash, type LayerFrame } from './evaluate.js';

export type Vec3 = [number, number, number];

export interface CameraPose {
  position: Vec3;
  /** Точка, на которую смотрит камера. */
  target: Vec3;
  /** Крен, градусы. */
  roll: number;
  fov: number;
  aperture: number;
  focusDistance: number;
}

const v3 = (x: unknown, d: Vec3): Vec3 => (Array.isArray(x) && x.length === 3 ? [Number(x[0]), Number(x[1]), Number(x[2])] : d);
const num = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const norm = (a: Vec3): Vec3 => { const l = len(a) || 1; return scale(a, 1 / l); };

/** Направление взгляда из поворота (градусы, порядок YXZ как у камеры в three.js). */
function forwardFromRotation(rot: Vec3): Vec3 {
  const [rx, ry] = [(rot[0] * Math.PI) / 180, (rot[1] * Math.PI) / 180];
  return [-Math.sin(ry) * Math.cos(rx), Math.sin(rx), -Math.cos(ry) * Math.cos(rx)];
}

export function cameraPose(layer: LayerFrame | undefined, t: number, seed: number): CameraPose {
  const p = layer?.params ?? {};
  let position = v3(p.position, [0, 0, 5]);
  const useTarget = p.useTarget !== false;
  let target = useTarget ? v3(p.target, [0, 0, 0]) : add(position, forwardFromRotation(v3(p.rotation, [0, 0, 0])));
  const fwd = norm(sub(target, position));
  // толчок вперёд: камера и цель едут вдоль взгляда
  const push = num(p.push, 0);
  if (push) { position = add(position, scale(fwd, push)); target = add(target, scale(fwd, push)); }
  // ручная камера: быстрая тряска + медленный дрейф, по осям — разный шум
  const amp = num(p.handheldAmp, 0), freq = num(p.handheldFreq, 0.8), drift = num(p.handheldDrift, 0);
  let roll = num(p.roll, 0);
  if (amp || drift) {
    const s = seed + strHash(layer?.salt?.split('/').pop() ?? layer?.id ?? 'cam');
    const shake = (axis: number) => amp * 0.1 * noise1(t * freq * 4, s + axis * 101) + drift * 0.3 * noise1(t * 0.15, s + axis * 977);
    const off: Vec3 = [shake(0), shake(1), shake(2) * 0.5];
    position = add(position, off);
    target = add(target, scale(off, 0.6)); // взгляд догоняет тряску не полностью — как у оператора
    roll += amp * 1.5 * noise1(t * freq * 2, s + 333);
  }
  return {
    position, target, roll,
    fov: num(p.fov, 35),
    aperture: num(p.aperture, 0),
    focusDistance: num(p.focusDistance, len(sub(target, position))),
  };
}
