/**
 * Системы координат.
 *
 * Source / CS2 (то, что пишет HLAE): правая система, X — вперёд, Y — влево, Z — вверх; единица — «юнит» движка
 * (≈ 1 дюйм: рост игрока CS ≈ 72 юнита). Углы камеры — QAngle (pitch, yaw, roll) в градусах:
 * pitch > 0 — взгляд вниз, yaw — поворот вокруг Z против часовой (вид сверху), roll — крен вокруг взгляда.
 * Поворот камеры = Rz(yaw) · Ry(pitch) · Rx(roll) над локальными осями (X — взгляд, Y — влево, Z — вверх).
 *
 * InnerLight / three.js: правая система, Y — вверх, камера смотрит в −Z, X — вправо; единица сцены — метр.
 * Переход: three = s · M · (source − origin), где M: x = −Y_src, y = Z_src, z = −X_src (det = +1, без отражения).
 * Камера с yaw = 0, pitch = 0 смотрит вдоль +X_src, то есть в −Z сцены — как камера three.js по умолчанию.
 */
import { add, cross, DEG, dot, mulMV, norm, quatFromBasis, rotate, scale, sub, type Mat3, type Quat, type Vec3 } from './math.js';

export interface WorldTransform {
  /** Метров в одном юните Source. По умолчанию 0.0254 (дюйм). */
  metersPerUnit: number;
  /** Точка Source, которая становится началом координат сцены (чтобы take на краю карты не уезжал на сотни метров). */
  origin: Vec3;
}
export const DEFAULT_WORLD: WorldTransform = { metersPerUnit: 0.0254, origin: [0, 0, 0] };

/** M — матрица поворота Source → three (столбцы: куда идут оси X, Y, Z Source). */
const M: Mat3 = [[0, 0, -1], [-1, 0, 0], [0, 1, 0]];
const MT = (v: Vec3): Vec3 => [-v[2], -v[0], v[1]]; // обратная (транспонированная) к M

export const sourceDirToThree = (v: Vec3): Vec3 => mulMV(M, v);
export const threeDirToSource = (v: Vec3): Vec3 => MT(v);
export const sourceToThree = (p: Vec3, w: WorldTransform = DEFAULT_WORLD): Vec3 => scale(mulMV(M, sub(p, w.origin)), w.metersPerUnit);
export const threeToSource = (p: Vec3, w: WorldTransform = DEFAULT_WORLD): Vec3 => add(MT(scale(p, 1 / w.metersPerUnit)), w.origin);

/** Базис камеры Source по углам (как AngleVectors в Source SDK). */
export function sourceBasis(pitch: number, yaw: number, roll: number): { forward: Vec3; right: Vec3; up: Vec3 } {
  const sp = Math.sin(pitch * DEG), cp = Math.cos(pitch * DEG);
  const sy = Math.sin(yaw * DEG), cy = Math.cos(yaw * DEG);
  const sr = Math.sin(roll * DEG), cr = Math.cos(roll * DEG);
  return {
    forward: [cp * cy, cp * sy, -sp],
    right: [-sr * sp * cy + cr * sy, -sr * sp * sy - cr * cy, -sr * cp],
    up: [cr * sp * cy + sr * sy, cr * sp * sy - sr * cy, cr * cp],
  };
}

/* ───────────── Угол обзора ───────────── */

/** Горизонтальный FOV → вертикальный при соотношении сторон aspect = w / h (градусы). */
export const hfovToVfov = (h: number, aspect: number) => (2 * Math.atan(Math.tan((h * DEG) / 2) / aspect)) / DEG;
export const vfovToHfov = (v: number, aspect: number) => (2 * Math.atan(Math.tan((v * DEG) / 2) * aspect)) / DEG;
/**
 * FOV движка (задан для 4:3, как `fov_cs_debug`/`fov` в Source) → настоящий горизонтальный FOV кадра aspect.
 * Та же формула, что «alienSwarm»-масштабирование FOV в HLAE: tan(h/2) = (aspect / (4/3)) · tan(f/2).
 */
export const engine4x3ToHfov = (f: number, aspect: number) => (2 * Math.atan((aspect / (4 / 3)) * Math.tan((f * DEG) / 2))) / DEG;

/* ───────────── Камера ───────────── */

/** Поза камеры Source: позиция в юнитах, углы в градусах, горизонтальный FOV кадра (уже для его aspect). */
export interface SourceCamera {
  position: Vec3;
  pitch: number;
  yaw: number;
  roll: number;
  hfov: number;
}

/** Камера InnerLight/three.js. */
export interface SceneCamera {
  /** Позиция, метры. */
  position: Vec3;
  /** Поворот камеры three.js (локальная −Z — взгляд). */
  quaternion: Quat;
  /** Вертикальный FOV, градусы (как PerspectiveCamera.fov и параметр fov слоя «Камера»). */
  fov: number;
  aspect: number;
  /** Параметры слоя «Камера» InnerLight (lookAt с up = +Y, затем rotateZ(roll)), дающие ту же ориентацию. */
  layer: { position: Vec3; target: Vec3; roll: number; fov: number };
  /** Взгляд почти вертикален: lookAt с up = +Y неустойчив, лучше задавать поворот кватернионом. */
  nearVertical: boolean;
}

export function toSceneCamera(cam: SourceCamera, aspect: number, w: WorldTransform = DEFAULT_WORLD, targetDistance = 1): SceneCamera {
  const b = sourceBasis(cam.pitch, cam.yaw, cam.roll);
  const right = sourceDirToThree(b.right), up = sourceDirToThree(b.up), fwd = sourceDirToThree(b.forward);
  const back = scale(fwd, -1);
  const quaternion = quatFromBasis([right, up, back]);
  const position = sourceToThree(cam.position, w);
  const target = add(position, scale(fwd, targetDistance));
  // как Object3D.lookAt у камеры: z = back, x = up × z, y = z × x; затем rotateZ(roll)
  const nearVertical = Math.abs(fwd[1]) > 0.9999;
  const x0 = norm(cross([0, 1, 0], back));
  const y0 = cross(back, x0);
  const roll = Math.atan2(dot(right, y0), dot(right, x0)) / DEG;
  const fov = hfovToVfov(cam.hfov, aspect);
  return { position, quaternion, fov, aspect, layer: { position, target, roll, fov }, nearVertical };
}

/* ───────────── Проекция ───────────── */

export interface Viewport { w: number; h: number }
/** Точка в пикселях: (0, 0) — левый верхний угол кадра, центр пикселя i — i + 0.5. depth — расстояние вдоль взгляда. */
export interface PixelPoint { x: number; y: number; depth: number }

/** Проекция точки сцены (метры) камерой three.js-соглашения. null — точка за камерой. */
export function projectScene(cam: Pick<SceneCamera, 'position' | 'quaternion' | 'fov'>, p: Vec3, vp: Viewport): PixelPoint | null {
  const [qx, qy, qz, qw] = cam.quaternion;
  const local = rotate([-qx, -qy, -qz, qw], sub(p, cam.position));
  if (local[2] >= 0) return null;
  const ty = Math.tan((cam.fov * DEG) / 2), tx = ty * (vp.w / vp.h);
  const nx = local[0] / -local[2] / tx, ny = local[1] / -local[2] / ty;
  return { x: ((nx + 1) / 2) * vp.w, y: ((1 - ny) / 2) * vp.h, depth: -local[2] };
}

/** Та же проекция, посчитанная независимо в Source: по базису AngleVectors и горизонтальному FOV. Для сверки. */
export function projectSource(cam: SourceCamera, p: Vec3, vp: Viewport): PixelPoint | null {
  const b = sourceBasis(cam.pitch, cam.yaw, cam.roll);
  const d = sub(p, cam.position);
  const z = dot(d, b.forward);
  if (z <= 0) return null;
  const tx = Math.tan((cam.hfov * DEG) / 2), ty = tx / (vp.w / vp.h);
  const nx = dot(d, b.right) / z / tx, ny = dot(d, b.up) / z / ty;
  return { x: ((nx + 1) / 2) * vp.w, y: ((1 - ny) / 2) * vp.h, depth: z };
}

/** Луч через пиксель в Source: направление с единичной проекцией на взгляд (dot(dir, forward) = 1). */
export function pixelRaySource(cam: SourceCamera, px: number, py: number, vp: Viewport): Vec3 {
  const b = sourceBasis(cam.pitch, cam.yaw, cam.roll);
  const tx = Math.tan((cam.hfov * DEG) / 2), ty = tx / (vp.w / vp.h);
  const nx = (px / vp.w) * 2 - 1, ny = 1 - (py / vp.h) * 2;
  return add(add(b.forward, scale(b.right, nx * tx)), scale(b.up, ny * ty));
}
