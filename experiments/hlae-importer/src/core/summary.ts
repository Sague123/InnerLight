/** Сводка камеры для превью: путь сверху (сцена X/Z), длина пути, диапазон FOV, проверка скачков. */
import type { CamTrack } from './cam.ts';
import { toSceneCamera, type WorldTransform } from './coords.ts';
import { dist, type Vec3 } from './math.ts';

export interface CameraSummary {
  frames: number;
  fps: number;
  /** Путь камеры сверху: [x, z] сцены (метры), не больше maxPoints точек. */
  path: [number, number][];
  /** Направление взгляда на тех же точках (единичное, [x, z]). */
  look: [number, number][];
  length: number;
  /** Вертикальный FOV, градусы. */
  fov: { min: number; max: number };
  hfov: { min: number; max: number };
  first: Vec3;
  last: Vec3;
  /** Самый большой скачок позиции за кадр, м — для поиска склеек/телепортов. */
  maxStep: { meters: number; frame: number };
}

export function cameraSummary(track: CamTrack, world: WorldTransform, maxPoints = 400): CameraSummary {
  const n = track.frameCount;
  const every = Math.max(1, Math.ceil(n / maxPoints));
  const pathPts: [number, number][] = [], look: [number, number][] = [];
  let length = 0, prev: Vec3 | null = null, maxStep = { meters: 0, frame: 0 };
  let fmin = Infinity, fmax = -Infinity, hmin = Infinity, hmax = -Infinity;
  let first: Vec3 = [0, 0, 0], last: Vec3 = [0, 0, 0];
  for (let k = 0; k < n; k++) {
    const s = track.at(k)!;
    const c = toSceneCamera(s.camera, track.aspect, world);
    if (k === 0) first = c.position;
    last = c.position;
    if (prev) { const d = dist(prev, c.position); length += d; if (d > maxStep.meters) maxStep = { meters: d, frame: k }; }
    prev = c.position;
    fmin = Math.min(fmin, c.fov); fmax = Math.max(fmax, c.fov);
    hmin = Math.min(hmin, s.camera.hfov); hmax = Math.max(hmax, s.camera.hfov);
    if (k % every === 0 || k === n - 1) {
      pathPts.push([c.position[0], c.position[2]]);
      const t = c.layer.target, d = [t[0] - c.position[0], t[2] - c.position[2]], l = Math.hypot(d[0]!, d[1]!) || 1;
      look.push([d[0]! / l, d[1]! / l]);
    }
  }
  return { frames: n, fps: track.fps, path: pathPts, look, length, fov: { min: fmin, max: fmax }, hfov: { min: hmin, max: hmax }, first, last, maxStep };
}
